"use strict";

// The keeper keeps each price pool near its fair chance, so new traders don't walk into
// stale prices and the realm's stale-pool lock lifts. It trades only when a pool is more than
// 5 points from fair, buys the cheap side just far enough to reach fair (sized with the same
// pm-AMM maths the realm runs), and has hard limits: $25 a trade, $150 and 6 tries an hour,
// never in the last 10 minutes of trading, never toward prices under 2% or over 98%. Its
// wallet is a house wallet, so it is left out of the leaderboard. Volatility pools are left to
// traders: part of their answer is already known mid-period, which a simple model would misprice.
//
// Paying for it: GNOT pools come first. Other assets are re-priced only while the wallet holds
// more than a reserve, so a low balance is spent on GNOT. When the wallet can't cover a trade,
// or the chain says it is out of funds, the keeper pauses for 30 minutes rather than retrying
// market after market. Any other failed trade ends that minute's pass. KEEPER_ASSETS=GNOT
// (a comma list) limits it to those assets.

const S = require("@closeline/shared");
const amm = require("@closeline/shared/amm");
const { latestPrices } = require("./feeds/prices.cjs");
const { sigmaFor } = require("./feeds/vol.cjs");
const { call, REALM, explain, addressOf, balanceUgnot } = require("./gno.cjs");

// Every keeper trade costs gas (about 0.025 GNOT), so it acts only on clear drifts, a few times an hour.
const LIMITS = { driftPoints: 0.05, maxTradeUsd: 25, maxPerHourUsd: 150, maxTradesPerHour: 6, quietSecs: 600, minPrice: 0.02, maxPrice: 0.98 };
const MAX_GAS = 60_000_000; // a Buy is simulated first and sent with what it used plus 30%, up to this
const MAX_DEPOSIT_UGNOT = 1_000_000; // a first trade in a market stores a position (about 0.5 GNOT); a Buy needing more fails in simulation, for free
const FUNDS = {
  tradeUgnot: MAX_DEPOSIT_UGNOT + MAX_GAS / 1000, // the most one trade can cost
  reserveUgnot: 10_000_000, // below this, only GNOT pools are re-priced
  pauseMs: 30 * 60e3,
};
const FIRST = "GNOT";
const ONLY = new Set((process.env.KEEPER_ASSETS || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean));

const defaultIo = {
  latestPrices,
  balance: async () => balanceUgnot(await addressOf("keeper")),
  buy: (args) => call("keeper", REALM, "Buy", args, { simulate: true, gasMargin: 1.3, maxGas: MAX_GAS, maxDepositUgnot: MAX_DEPOSIT_UGNOT }),
};

const state = { spent: [], tries: [], pausedUntil: 0 }; // spent: [{ t, usd }]; tries: every trade sent, failed or not
const sigmaCache = new Map(); // asset -> { sigma, at }

async function sigmaOf(a) {
  const c = sigmaCache.get(a.id);
  if (c && Date.now() - c.at < 3600e3) return c.sigma;
  const v = await sigmaFor(a);
  sigmaCache.set(a.id, { sigma: v.sigma, at: Date.now() });
  return v.sigma;
}

const gnot = (u) => (u / 1e6).toFixed(2);

async function keeperTick(openMarkets, log, nowMs = Date.now(), io = defaultIo) {
  if (nowMs < state.pausedUntil) return 0;
  const pause = (why) => {
    state.pausedUntil = nowMs + FUNDS.pauseMs;
    log(`keeper: paused ${FUNDS.pauseMs / 60e3} min (${why})`);
  };
  const nowS = Math.floor(nowMs / 1000);
  const live = openMarkets
    .filter((m) => m.kind === "above" && m.status === "open" && nowS < m.tradingEnd - LIMITS.quietSecs)
    .filter((m) => !ONLY.size || ONLY.has(m.asset))
    .sort((a, b) => (b.asset === FIRST) - (a.asset === FIRST));
  if (!live.length) return 0;
  const assets = [...new Set(live.map((m) => m.asset))].map(S.getAsset);
  const prices = await io.latestPrices(assets);
  let trades = 0;
  let balance = null; // read once, only when there is something to trade
  let spentThisPass = 0; // worst-case cost of this pass's trades, until the next pass reads the balance again
  for (const m of live) {
    const hour = nowMs - 3600e3;
    const hourSpend = state.spent.filter((s) => s.t > hour).reduce((t, s) => t + s.usd, 0);
    if (hourSpend >= LIMITS.maxPerHourUsd || state.tries.filter((t) => t > hour).length >= LIMITS.maxTradesPerHour) break;
    const a = S.getAsset(m.asset);
    const p = prices[a.id];
    if (!p || p.error || !S.priceUsable(p, a, nowS).ok) continue;
    // The market's own volatility, so the keeper aims at the same fair chance the realm checks.
    const sigma = m.sigmaBps > 0 ? m.sigmaBps / 10_000 : S.sigmaNow(a, await sigmaOf(a), nowMs);
    // Fair chance at the deadline; the window average makes the result a little less uncertain.
    const fair = S.fairChance({ price: p.price, level: m.level / 1e8, sigma, years: S.yearsBetween(nowMs, m.deadline * 1000) });
    const target = Math.min(LIMITS.maxPrice, Math.max(LIMITS.minPrice, fair));
    const pool = amm.chance(m, nowS);
    if (Math.abs(pool - target) <= LIMITS.driftPoints) continue;
    const side = pool < target ? "yes" : "no";
    const budget = Math.min(LIMITS.maxTradeUsd, LIMITS.maxPerHourUsd - hourSpend) * amm.ONE;
    const { amount } = amm.amountToReach(m, side, target, budget, nowS + 5);
    if (amount < 10_000) continue;

    if (balance === null) balance = await io.balance();
    if (balance < FUNDS.tradeUgnot) {
      pause(`wallet has ${gnot(balance)} GNOT; a trade can need ${gnot(FUNDS.tradeUgnot)}`);
      break;
    }
    // Only the balance just read can pause the keeper; the worst-case estimate of this pass's
    // spending only ends the pass, and the next pass reads the real balance.
    const left = balance - spentThisPass;
    if (left < FUNDS.tradeUgnot) break;
    if (m.asset !== FIRST && left < FUNDS.reserveUgnot) continue; // keep what's left for GNOT

    const q = amm.quoteBuy(m, side, amount, nowS + 5);
    state.tries.push(nowMs);
    try {
      // House wallets are exempt from the signed-price lock: the keeper is what lifts it.
      await io.buy([m.id, side, amount, amm.minOut(q), 0, 0, ""]);
      spentThisPass += FUNDS.tradeUgnot;
      state.spent.push({ t: nowMs, usd: amount / amm.ONE });
      trades++;
      log(`keeper: #${m.id} ${m.asset} ≥ ${m.level / 1e8} was ${(pool * 100).toFixed(1)}%, fair ${(target * 100).toFixed(1)}%: bought $${(amount / amm.ONE).toFixed(2)} ${side.toUpperCase()}`);
    } catch (e) {
      const why = explain(e);
      log(`keeper: #${m.id} failed (${why})`);
      if (/InsufficientFunds/i.test(`${why} ${e?.message || ""}`)) pause("out of GNOT for gas and storage");
      break; // the next pass tries again, once the chain or the wallet has recovered
    }
  }
  return trades;
}

module.exports = { keeperTick, LIMITS, FUNDS, state };
