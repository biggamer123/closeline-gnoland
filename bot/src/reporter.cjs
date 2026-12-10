"use strict";

// The reporter: reads prices off-chain and posts them to the Gno price log (r/.../feed).
// It posts often only when a market needs it, to keep gas and storage low:
//   every 20 s   an asset with a settlement window open (or a later window, while unsettled)
//   every 40 s   in the 5 minutes before a volatility market's hourly boundary
//   every 5 min  otherwise, so the log's latest price stays useful to other realms
// Only fresh prices (≤ 40 s old) with a tight enough band are sent; the realm checks again.

const S = require("@closeline/shared");
const { latestPrices } = require("./feeds/prices.cjs");
const { call, FEED, explain } = require("./gno.cjs");

const HOT_SECS = 20;
const WARM_SECS = 40;
const IDLE_SECS = 300;
const MAX_AGE_SECS = 40;

const last = new Map(); // asset id -> { atMs, publishTime }

/** How often this asset should be posted right now, in seconds. */
function cadence(asset, markets, nowS) {
  let interval = IDLE_SECS;
  for (const m of markets) {
    if (m.asset !== asset.id || m.status !== "open") continue;
    if (m.kind === "above") {
      // The scheduled window, and the extra windows the rule may move to while unsettled.
      if (nowS >= m.deadline - m.windowSecs - 60 && nowS <= m.deadline + 4 * m.windowSecs) return HOT_SECS;
    } else if (nowS >= m.start - m.windowSecs - 60 && nowS <= m.deadline) {
      const next = m.start + Math.max(0, Math.ceil((nowS - m.start) / m.bucketSecs)) * m.bucketSecs;
      if (next - nowS <= m.windowSecs + 30) interval = Math.min(interval, WARM_SECS);
    }
  }
  return interval;
}

/** One reporting pass. Returns the realm's reply, or null if nothing was due. */
async function reportTick(markets, log, nowMs = Date.now()) {
  const nowS = nowMs / 1000;
  const due = S.ASSETS.filter((a) => {
    if (!S.isFeedOpen(a, nowMs)) return false;
    const l = last.get(a.id);
    return !l || nowMs - l.atMs >= cadence(a, markets, nowS) * 1000 - 2000;
  });
  if (!due.length) return null;
  const prices = await latestPrices(due, { maxAgeSecs: MAX_AGE_SECS });
  const entries = [];
  for (const a of due) {
    const p = prices[a.id];
    if (!p || p.error) continue;
    const ok = S.priceUsable(p, a.tier, nowS);
    if (!ok.ok) continue;
    const pub = Math.floor(p.publishTime);
    if (pub <= (last.get(a.id)?.publishTime ?? 0)) continue; // the source hasn't moved on yet
    const code = S.sourceCode(p.via);
    if (!code) continue;
    entries.push({ id: a.id, pub, line: `${a.id}|${Math.round(p.price * 1e8)}|${Math.round((p.conf || 0) * 1e8)}|${pub}|${code}` });
  }
  if (!entries.length) return null;
  try {
    // Appending to a price chunk is cheap; starting a new six-hour chunk for several assets
    // costs more. Gas fees are paid on the limit, so try a low limit first and raise it once.
    const batch = [entries.map((e) => e.line).join(";")];
    let res;
    try {
      res = await call("reporter", FEED, "Post", batch, { gasWanted: 25_000_000, maxDepositUgnot: 5_000_000 });
    } catch (e) {
      if (!/exceeds tx's gas wanted|out of gas/i.test(explain(e))) throw e;
      res = await call("reporter", FEED, "Post", batch, { gasWanted: 120_000_000, maxDepositUgnot: 10_000_000 });
    }
    for (const e of entries) last.set(e.id, { atMs: nowMs, publishTime: e.pub });
    if (/skipped/.test(res.value)) log(`prices: ${res.value}`);
    return res.value;
  } catch (e) {
    log(`prices: post failed (${explain(e)})`);
    return null;
  }
}

module.exports = { reportTick, cadence, HOT_SECS, WARM_SECS, IDLE_SECS };
