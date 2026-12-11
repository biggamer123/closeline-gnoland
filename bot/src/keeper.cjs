"use strict";

// The keeper keeps each price pool near its fair chance, so new traders don't walk into
// stale prices. It trades only when a pool is more than 5 points from fair (at most 6 times an hour), buys the cheap
// side just far enough to reach fair (sized with the same pm-AMM maths the realm runs),
// and has hard limits: $25 a trade, $150 an hour, never in the last 10 minutes of trading,
// never toward prices under 2% or over 98%. Its wallet is a house wallet, so it is left out
// of the leaderboard. Volatility pools are left to traders: part of their answer is already
// known mid-period, which a simple model would misprice.

const S = require("@closeline/shared");
const amm = require("@closeline/shared/amm");
const { latestPrices } = require("./feeds/prices.cjs");
const { sigmaFor } = require("./feeds/vol.cjs");
const { call, REALM, explain } = require("./gno.cjs");

// Every keeper trade costs gas (about 0.025 GNOT), so it acts only on clear drifts, a few times an hour.
const LIMITS = { driftPoints: 0.05, maxTradeUsd: 25, maxPerHourUsd: 150, maxTradesPerHour: 6, quietSecs: 600, minPrice: 0.02, maxPrice: 0.98 };
const spent = []; // [{ t, usd }]
const sigmaCache = new Map(); // asset -> { sigma, at }

async function sigmaOf(a) {
  const c = sigmaCache.get(a.id);
  if (c && Date.now() - c.at < 3600e3) return c.sigma;
  const v = await sigmaFor(a);
  sigmaCache.set(a.id, { sigma: v.sigma, at: Date.now() });
  return v.sigma;
}

async function keeperTick(openMarkets, log, nowMs = Date.now()) {
  const nowS = Math.floor(nowMs / 1000);
  const live = openMarkets.filter((m) => m.kind === "above" && m.status === "open" && nowS < m.tradingEnd - LIMITS.quietSecs);
  if (!live.length) return 0;
  const assets = [...new Set(live.map((m) => m.asset))].map(S.getAsset);
  const prices = await latestPrices(assets);
  let trades = 0;
  for (const m of live) {
    const hourSpend = spent.filter((s) => s.t > nowMs - 3600e3).reduce((t, s) => t + s.usd, 0);
    if (hourSpend >= LIMITS.maxPerHourUsd || spent.filter((s) => s.t > nowMs - 3600e3).length >= LIMITS.maxTradesPerHour) break;
    const a = S.getAsset(m.asset);
    const p = prices[a.id];
    if (!p || p.error || !S.priceUsable(p, a.tier, nowS).ok) continue;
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
    const q = amm.quoteBuy(m, side, amount, nowS + 5);
    try {
      // House wallets are exempt from the signed-price lock: the keeper is what lifts it.
      await call("keeper", REALM, "Buy", [m.id, side, amount, amm.minOut(q), 0, 0, ""], { gasWanted: 25_000_000, maxDepositUgnot: 2_000_000 });
      spent.push({ t: nowMs, usd: amount / amm.ONE });
      trades++;
      log(`keeper: #${m.id} ${m.asset} ≥ ${m.level / 1e8} was ${(pool * 100).toFixed(1)}%, fair ${(target * 100).toFixed(1)}%: bought $${(amount / amm.ONE).toFixed(2)} ${side.toUpperCase()}`);
    } catch (e) {
      log(`keeper: #${m.id} failed (${explain(e)})`);
    }
  }
  return trades;
}

module.exports = { keeperTick, LIMITS };
