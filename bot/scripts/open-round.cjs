"use strict";

// Plan (and optionally open) one round by hand.
//   node bot/scripts/open-round.cjs --kind weekly|daily|vol-daily|vol-weekly [--assets BTC,SOL] [--dry-run]
//   node bot/scripts/open-round.cjs --kind test --assets BTC [--minutes 20]
//     a short market to watch a whole settlement: trading 20 minutes, then a 2-minute window

const S = require("@closeline/shared");
const { planRound, planVolRound, openPlanned } = require("../src/rounds.cjs");
const { listOpen } = require("../src/markets.cjs");

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const dry = process.argv.includes("--dry-run");
const kind = arg("kind", "weekly");
const assetIds = arg("assets") ? arg("assets").split(",") : undefined;
const log = (...a) => console.log(...a);

(async () => {
  const now = Date.now();
  let plan;
  if (kind === "test") {
    const minutes = Number(arg("minutes", "20"));
    const deadline = Math.ceil((now + (minutes + 2) * 60e3) / 60e3) * 60e3;
    plan = await planRound({ kind: "daily", assetIds: assetIds || ["BTC"], now, deadlineMs: deadline, windowSecs: 120, minLeadSecs: 300 });
    plan.markets = plan.markets.slice(0, 3).map((m) => ({ ...m, round: "test", seed: 20_000_000, label: `test ${new Date(deadline).toISOString().slice(11, 16)} UTC` }));
  } else if (kind.startsWith("vol-")) {
    plan = await planVolRound({ kind: kind.slice(4), assetIds, now });
  } else {
    plan = await planRound({ kind, assetIds, now });
  }
  for (const s of plan.skipped) log(`skip ${s.asset}: ${s.reason}`);
  for (const m of plan.markets) {
    log(`${m.asset} ${m.kind === "vol" ? `vol ≥ ${m.strikeBps / 100}%` : `≥ ${m.level}`} · ${m.label} · ${(m.fairChance * 100).toFixed(1)}% · pool $${m.seed / 1e6}`);
  }
  if (dry || !plan.markets.length) return;
  const res = await openPlanned(plan.markets, await listOpen(), log);
  log(`opened ${res.opened.length}, already open ${res.existing.length}, failed ${res.failed.length}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
