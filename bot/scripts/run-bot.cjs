"use strict";

// The always-on Closeline bot for Gno.land:
//   every 10 s   post prices to the Gno price log when they are due (see src/reporter.cjs)
//   every 20 s   call Settle on any group of markets past its deadline (the realm decides)
//   every 10 min open the next rounds: weekly and daily price ladders, daily and weekly
//                volatility strikes
//   every 60 s   keeper: nudge price pools more than 5 points from fair, GNOT first
//   web          launch-your-own, chance history, gas for new players (src/web.cjs, when PORT is set)
// Locally:  NETWORK=local node bot/scripts/run-bot.cjs
// Server:   NETWORK=onyx with ADMIN_MNEMONIC, REPORTER_MNEMONIC, KEEPER_MNEMONIC, GAS_MNEMONIC,
//           DATA_DIR and PORT set

const S = require("@closeline/shared");
const { listOpen } = require("../src/markets.cjs");
const { reportTick } = require("../src/reporter.cjs");
const { settleTick } = require("../src/settle.cjs");
const { planRound, planVolRound, openPlanned } = require("../src/rounds.cjs");
const { keeperTick } = require("../src/keeper.cjs");
const { startWeb } = require("../src/web.cjs");
const history = require("../src/history.cjs");
const { addressOf, balanceUgnot } = require("../src/gno.cjs");
const { PORT, NETWORK, REALM, LEGACY_REALMS } = require("../src/config.cjs");

const MIN_ADMIN_GNOT = 15; // stop opening markets below this (each locks about 1 GNOT of storage)
const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace("T", " "), ...a);

let markets = [];
let legacy = new Map(); // v1 realm -> its markets still waiting to settle
let lastTickOk = 0;

async function refresh() {
  markets = await listOpen();
  for (const pkg of LEGACY_REALMS) legacy.set(pkg, await listOpen(pkg).catch(() => legacy.get(pkg) || []));
}

const allOpen = () => [markets, ...legacy.values()].flat();

async function openRounds(now) {
  const admin = await addressOf("admin");
  const gnot = (await balanceUgnot(admin)) / 1e6;
  if (gnot < MIN_ADMIN_GNOT) {
    log(`rounds: not opening anything, the house wallet has ${gnot.toFixed(1)} GNOT (top it up from the faucet)`);
    return;
  }
  // Price ladders: skip an asset whose ladder for that deadline is already open.
  for (const kind of ["weekly", "daily"]) {
    for (const a of S.ASSETS.filter((x) => x.rounds.includes(kind))) {
      const { markets: planned, skipped } = await planRound({ kind, assetIds: [a.id], now });
      if (!planned.length) {
        for (const s of skipped) if (!/too close|closed/.test(s.reason)) log(`${kind} ${a.id}: not opened (${s.reason})`);
        continue;
      }
      const have = markets.filter((m) => m.kind === "above" && m.asset === a.id && m.deadline === planned[0].deadline).length;
      if (have >= 3) continue;
      log(`${kind} ${a.id}: opening ${planned.length} levels for ${planned[0].label}`);
      await openPlanned(planned, markets, log);
    }
  }
  // Volatility strikes: one set per asset and period.
  for (const kind of ["daily", "weekly"]) {
    for (const a of S.ASSETS.filter((x) => x.volMarkets.includes(kind))) {
      const { markets: planned, skipped } = await planVolRound({ kind, assetIds: [a.id], now });
      for (const s of skipped) log(`vol ${kind} ${a.id}: not opened (${s.reason})`);
      if (!planned.length) continue;
      if (markets.some((m) => m.kind === "vol" && m.asset === a.id && m.deadline === planned[0].deadline)) continue;
      log(`vol ${kind} ${a.id}: opening ${planned.length} strikes, ${planned[0].label}`);
      await openPlanned(planned, markets, log);
    }
  }
}

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    log(`stopping (${signal})`);
    process.exit(0);
  });
}

const loop = (name, everyMs, fn, firstDelayMs = 0) => {
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error(`${name} took over 4 minutes`)), 240_000))]);
    } catch (e) {
      log(`${name} error: ${e.message || e}`);
    } finally {
      busy = false;
    }
  };
  setTimeout(() => {
    run();
    setInterval(run, everyMs);
  }, firstDelayMs);
};

(async () => {
  const state = {
    get markets() {
      return markets;
    },
    get lastTickOk() {
      return lastTickOk;
    },
    refresh,
  };
  await refresh();
  log(`Closeline bot on ${NETWORK} (${REALM}). ${markets.length} open markets.`);
  if (PORT) startWeb({ port: PORT, state, log });

  loop("prices", 10_000, async () => {
    await reportTick(allOpen(), log); // v1 markets still need their settlement prices
  });
  loop("main", 20_000, async () => {
    await refresh();
    history.record(markets);
    let n = await settleTick(markets, log, { realm: REALM });
    for (const [pkg, ms] of legacy) n += await settleTick(ms, log, { realm: pkg });
    if (n) await refresh();
    lastTickOk = Date.now();
  });
  if (process.env.ROUNDS_OFF !== "1") loop("rounds", 10 * 60_000, () => openRounds(Date.now()), 5_000);
  if (process.env.KEEPER_OFF !== "1") loop("keeper", 60_000, () => keeperTick(markets, log), 30_000);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
