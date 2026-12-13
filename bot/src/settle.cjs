"use strict";

// Settlement is the realm's job: anyone may call Settle once a window has closed, and the
// realm applies rule v4 to the public price log. The bot calls it promptly for every group
// of markets past its deadline (one call settles the whole group).
//
// A Settle call that is too early fails but still pays its gas, so the bot first runs the
// same rule in JavaScript against the log (a free read) and sends Settle only when the rule
// has an answer: a complete window, or every allowed window tried (void).
//
// Gas: a group's Settle can cost anything from ~20M to 100M+ (it pays every holder and reads
// every price in the windows it checks), so each call is simulated first (free) and sent with
// what it used plus 25%. A failed attempt backs off: 1, 2, 4 … up to 30 minutes.

const rule = require("@closeline/shared/rule");
const { groups } = require("./markets.cjs");
const { call, feed, explain } = require("./gno.cjs");

const RETRY_MS = 60_000;
const MAX_RETRY_MS = 30 * 60_000;
const tried = new Map(); // group key -> { at: last attempt (ms), fails }

/** True when the realm would settle this group now (it would not panic with "not yet"). */
async function ready(m, nowS) {
  if (nowS < m.deadline + rule.SETTLE_DELAY_SECS + 5) return false;
  if (m.kind === "vol") return true; // the volatility rule never waits past the deadline
  const w = m.windowSecs;
  const log = await feed(`SamplesJSON("${m.asset}", ${m.deadline - w}, ${m.deadline + rule.MAX_EXTRA_WINDOWS * w})`);
  // A few seconds of margin: the block time can trail this clock.
  const plan = rule.planAbove({ deadline: m.deadline, windowSecs: w, now: nowS - 10, prices: (a, b) => log.filter((x) => x.t >= a && x.t <= b) });
  return plan != null;
}

async function settleTick(openMarkets, log, { realm, nowMs = Date.now() }) {
  const nowS = nowMs / 1000;
  let settled = 0;
  for (const [key, ms] of groups(openMarkets)) {
    const m = ms[0];
    const k = `${realm}|${key}`;
    const last = tried.get(k);
    if (last && nowMs - last.at < Math.min(RETRY_MS * 2 ** Math.max(last.fails - 1, 0), MAX_RETRY_MS)) continue;
    try {
      if (!(await ready(m, nowS))) continue;
    } catch (e) {
      log(`settle ${m.asset} #${m.id}: couldn't read the price log (${explain(e)})`);
      continue;
    }
    const fails = last?.fails ?? 0;
    tried.set(k, { at: nowMs, fails });
    try {
      const res = await call("admin", realm, "Settle", [m.id], { simulate: true, maxDepositUgnot: 30_000_000 });
      log(`settled ${m.asset} ${m.kind} (${ms.length} market${ms.length > 1 ? "s" : ""}, deadline ${new Date(m.deadline * 1000).toISOString()}) on ${realm.split("/").pop()}: receipt #${res.value}, gas ${res.gasUsed} of ${res.gasWanted}`);
      settled++;
    } catch (e) {
      tried.set(k, { at: nowMs, fails: fails + 1 });
      const wait = Math.min(RETRY_MS * 2 ** fails, MAX_RETRY_MS) / 60_000;
      log(`settle ${m.asset} #${m.id} failed (${explain(e)}); next try in ${wait} min`);
    }
  }
  return settled;
}

module.exports = { settleTick, ready };
