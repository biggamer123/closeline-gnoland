"use strict";

// Settlement is the realm's job: anyone may call Settle once a window has closed, and the
// realm applies rule v4 to the public price log. The bot calls it promptly for every group
// of markets past its deadline (one call settles the whole group).
//
// A Settle call that is too early fails but still pays its gas, so the bot first runs the
// same rule in JavaScript against the log (a free read) and sends Settle only when the rule
// has an answer: a complete window, or every allowed window tried (void).

const rule = require("@closeline/shared/rule");
const { groups } = require("./markets.cjs");
const { call, feed, explain } = require("./gno.cjs");

const RETRY_MS = 60_000;
const SETTLE_GAS = 80_000_000;
const tried = new Map(); // group key -> last attempt (ms)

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
    if ((tried.get(`${realm}|${key}`) ?? 0) > nowMs - RETRY_MS) continue;
    try {
      if (!(await ready(m, nowS))) continue;
    } catch (e) {
      log(`settle ${m.asset} #${m.id}: couldn't read the price log (${explain(e)})`);
      continue;
    }
    tried.set(`${realm}|${key}`, nowMs);
    try {
      const res = await call("admin", realm, "Settle", [m.id], { gasWanted: SETTLE_GAS, maxDepositUgnot: 30_000_000 });
      log(`settled ${m.asset} ${m.kind} (${ms.length} market${ms.length > 1 ? "s" : ""}, deadline ${new Date(m.deadline * 1000).toISOString()}) on ${realm.split("/").pop()}: receipt #${res.value}, gas ${res.gasUsed}`);
      settled++;
    } catch (e) {
      log(`settle ${m.asset} #${m.id} failed: ${explain(e)}`);
    }
  }
  return settled;
}

module.exports = { settleTick, ready };
