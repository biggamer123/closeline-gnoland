"use strict";

// The reporter: reads prices off-chain and posts them to the Gno price log (r/.../feed).
// It posts often only when a market needs it, to keep gas and storage low:
//   every 20 s   an asset with a settlement window open (or a later window, while unsettled)
//   every 90 s   in the 5 minutes before a volatility market's hourly boundary
//   every 30 min otherwise, so the log's latest price stays useful to other realms
// Each post's gas limit is sized to its batch (about 1M plus 4M per price on onyx-1), because
// gas fees are paid on the limit, not on what is used.
// Only fresh prices (≤ 40 s old) with a tight enough band are sent; the realm checks again.

const S = require("@closeline/shared");
const { latestPrices } = require("./feeds/prices.cjs");
const { call, FEED, explain } = require("./gno.cjs");

const HOT_SECS = 20;
const WARM_SECS = 90;
const IDLE_SECS = 1800;
const MAX_AGE_SECS = 40;
const CHUNK_SECS = 6 * 3600; // the feed stores prices in one chunk per asset per six hours (UTC)
const MAX_SCALE = 3;
const MAX_GAS = 150_000_000;
const gas = { chunk: -1, scale: 1 }; // headroom learned from out-of-gas posts, per chunk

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
  // Each post re-stores the asset's current six-hour chunk, so gas can creep up as a chunk
  // fills. A post that runs out of gas would fail the same way on every retry (and its fee is
  // still paid), so later posts get 25% more headroom; it resets when a new chunk starts.
  const chunk = Math.floor(nowS / CHUNK_SECS);
  if (chunk !== gas.chunk) Object.assign(gas, { chunk, scale: 1 });
  const gasWanted = Math.min(Math.round((6_000_000 + 4_500_000 * entries.length) * gas.scale), MAX_GAS);
  try {
    const res = await call("reporter", FEED, "Post", [entries.map((e) => e.line).join(";")], { gasWanted, maxDepositUgnot: 5_000_000 });
    for (const e of entries) last.set(e.id, { atMs: nowMs, publishTime: e.pub });
    if (/skipped/.test(res.value)) log(`prices: ${res.value}`);
    return res.value;
  } catch (e) {
    const why = explain(e);
    log(`prices: post failed (${why})`);
    if (/exceeds tx's gas wanted/.test(`${why} ${e?.message || ""}`) && gas.scale < MAX_SCALE) {
      gas.scale = Math.min(gas.scale * 1.25, MAX_SCALE);
      log(`prices: out of gas at ${gasWanted / 1e6}M; next posts get ${gas.scale.toFixed(2)}× until the next chunk`);
    }
    return null;
  }
}

module.exports = { reportTick, cadence, HOT_SECS, WARM_SECS, IDLE_SECS };
