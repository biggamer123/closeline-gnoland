"use strict";

// Liquidity tiers. A tier sets which levels may be offered, how long the
// settlement average runs and how big each pool is.
const TIERS = {
  A: { minChance: 0.03, maxChance: 0.97, windowMins: 15, poolUsd: 60 },
  B: { minChance: 0.05, maxChance: 0.95, windowMins: 30, poolUsd: 40 },
  C: { minChance: 0.10, maxChance: 0.90, windowMins: 60, poolUsd: 30 },
};

// Daily and weekend-gap markets use smaller pools whatever the tier.
const SHORT_ROUND_POOL_USD = 30;

// Max levels opened per round.
// Each market locks about 1 GNOT of storage deposit on Gno.land, so ladders are kept short
// (GNOT, the headline market, sets its own longer ladders in assets.js).
const MAX_LEVELS = { weekly: 5, daily: 3, weekendGap: 3 };

// Listing rules: an asset that fails any of these gets no new markets.
const LISTING = {
  minHistoryDays: 30,
  // Pyth confidence band as a share of price. Wider means the price is not trustworthy.
  maxConfidenceRatio: { A: 0.002, B: 0.005, C: 0.01 },
};

// The keeper and market creation pause when the price is older than this.
const MAX_PRICE_AGE_SECS = 60;

// Keeper limits.
const KEEPER = {
  driftPoints: 0.03, // act when a pool is more than 3 points from fair
  maxSpendPerHourUsd: 150,
  slippageBps: 100,
};

// pm-AMM program limits.
const PM_AMM = {
  minInitialPriceBps: 100,
  maxInitialPriceBps: 9900,
  minDurationSecs: 300,
  maxNameBytes: 64,
  feeRate: 0.02,
};

function tierOf(tier) {
  const t = TIERS[tier];
  if (!t) throw new Error(`Unknown tier ${tier}`);
  return t;
}

/** True when a fair chance is allowed for this tier (no penny long-shots, no near-certainties). */
function chanceAllowed(chance, tier) {
  const t = tierOf(tier);
  return chance >= t.minChance && chance <= t.maxChance;
}

/**
 * True when a price reading is fresh and tight enough to act on. `asset` is an asset (its own
 * maxConfidenceRatio wins over its tier's) or a tier name.
 */
function priceUsable({ publishTime, price, conf }, asset, nowSecs = Date.now() / 1000) {
  if (!(price > 0)) return { ok: false, reason: "no price" };
  const age = nowSecs - publishTime;
  if (age > MAX_PRICE_AGE_SECS) return { ok: false, reason: `price is ${Math.round(age)}s old` };
  const ratio = conf / price;
  const max = typeof asset === "object" ? (asset.maxConfidenceRatio ?? LISTING.maxConfidenceRatio[asset.tier]) : LISTING.maxConfidenceRatio[asset];
  if (ratio > max) return { ok: false, reason: `confidence band ${(ratio * 100).toFixed(2)}% is too wide` };
  return { ok: true };
}

module.exports = {
  TIERS,
  SHORT_ROUND_POOL_USD,
  MAX_LEVELS,
  LISTING,
  MAX_PRICE_AGE_SECS,
  KEEPER,
  PM_AMM,
  tierOf,
  chanceAllowed,
  priceUsable,
};
