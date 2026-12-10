"use strict";

// Settlement is the realm's job: anyone may call Settle once a window has closed, and the
// realm applies rule v4 to the public price log. The bot just calls it promptly for every
// group of markets past its deadline (one call settles the whole group).

const { groups } = require("./markets.cjs");
const { call, REALM, explain } = require("./gno.cjs");

const SETTLE_DELAY_SECS = 90;
const RETRY_MS = 60_000;
const tried = new Map(); // group key -> last attempt (ms)

async function settleTick(openMarkets, log, nowMs = Date.now()) {
  const nowS = nowMs / 1000;
  let settled = 0;
  for (const [key, ms] of groups(openMarkets)) {
    const m = ms[0];
    if (nowS < m.deadline + SETTLE_DELAY_SECS) continue;
    if ((tried.get(key) ?? 0) > nowMs - RETRY_MS) continue;
    tried.set(key, nowMs);
    try {
      const res = await call("admin", REALM, "Settle", [m.id], { gasWanted: 150_000_000, maxDepositUgnot: 30_000_000 });
      log(`settled ${m.asset} ${m.kind} (${ms.length} market${ms.length > 1 ? "s" : ""}, deadline ${new Date(m.deadline * 1000).toISOString()}): receipt #${res.value}, gas ${res.gasUsed}`);
      settled++;
    } catch (e) {
      const why = explain(e);
      if (!/not yet/.test(why)) log(`settle ${m.asset} #${m.id} failed: ${why}`);
    }
  }
  return settled;
}

module.exports = { settleTick };
