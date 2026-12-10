"use strict";

// Launch-your-own market: anyone picks an asset, a level and a deadline, and the house opens
// it at the fair chance with its own money. On Gno the realm settles every market from the
// price log, so whoever launches a market can't decide its result. Rules:
//   - only listed assets with a fresh, trustworthy price
//   - deadlines the bot already runs, or any whole hour from about an hour to 7 days ahead,
//     as long as the asset's price feed is open then
//   - only levels whose fair chance is inside the tier's limits
//   - rate limits per visitor and per day

const S = require("@closeline/shared");
const { latestPrices } = require("./feeds/prices.cjs");
const { sigmaFor } = require("./feeds/vol.cjs");
const { openPlanned, exists } = require("./rounds.cjs");

const LIMITS = { perVisitorPerHour: 3, perDay: 40, seedUsd: 20, minLeadSecs: 1200, maxCustomDays: 7 };
const visitorLog = new Map();
let dayKey = "";
let dayCount = 0;

function allowedDeadlines(asset, now, markets) {
  const tier = S.tierOf(asset.tier);
  const out = new Map();
  const add = (ms, kind) => {
    if ((ms - tier.windowMins * 60e3 - now) / 1000 >= LIMITS.minLeadSecs && !out.has(ms) && S.isFeedOpen(asset, ms - 60e3)) out.set(ms, { ms, label: S.nyLabel(ms), kind });
  };
  if (asset.rounds.includes("daily")) add(S.nextDailyDeadline(now, { weekdaysOnly: asset.homeMarket === "US_EQUITY" }), "daily");
  add(S.nextWeeklyDeadline(now), "weekly");
  for (const m of markets) if (m.kind === "above" && m.asset === asset.id && m.status === "open") add(m.deadline * 1000, "round");
  return [...out.values()].sort((a, b) => a.ms - b.ms);
}

function customDeadline(asset, ms, now) {
  const tier = S.tierOf(asset.tier);
  if (!Number.isFinite(ms) || ms % 3600e3 !== 0) throw new Error("Custom deadlines are on the hour.");
  const start = ms - tier.windowMins * 60e3;
  if ((start - now) / 1000 < LIMITS.minLeadSecs) throw new Error("That deadline is too soon. Pick one at least an hour away.");
  if (ms > now + LIMITS.maxCustomDays * 86400e3) throw new Error("Deadlines can be at most 7 days away.");
  if (!S.isFeedOpen(asset, start) || !S.isFeedOpen(asset, ms - 60e3)) throw new Error(`${asset.short}'s price feed is closed at that time, so it couldn't settle. Pick another time.`);
  return { ms, label: S.nyLabel(ms), kind: "custom" };
}

function levelForChance(price, sigma, years, chance) {
  const v = sigma * Math.sqrt(years);
  const f = (ln) => S.fairChance({ price, level: Math.exp(ln), sigma, years });
  return Math.exp(S.bisect(f, chance, Math.log(price) - 10 * v, Math.log(price) + 10 * v, false));
}

async function preview(assetId, markets, now = Date.now(), customMs = null) {
  const a = S.getAsset(assetId);
  const p = (await latestPrices([a]))[a.id];
  if (!p || p.error) throw new Error(`${a.short} has no usable price right now (${p?.error || "no price"})`);
  const usable = S.priceUsable(p, a.tier, now / 1000);
  if (!usable.ok) throw new Error(`${a.short} price isn't usable right now (${usable.reason})`);
  const vol = await sigmaFor(a);
  const sigma = S.sigmaNow(a, vol.sigma, now);
  const tier = S.tierOf(a.tier);
  const list = allowedDeadlines(a, now, markets);
  let customError = null;
  if (customMs != null && !list.some((d) => d.ms === customMs)) {
    try {
      list.push(customDeadline(a, customMs, now));
    } catch (e) {
      customError = e.message;
    }
  }
  const deadlines = list.map((d) => {
    const years = S.yearsBetween(now, d.ms);
    return { ...d, minLevel: S.roundLevel(levelForChance(p.price, sigma, years, tier.maxChance)), maxLevel: S.roundLevel(levelForChance(p.price, sigma, years, tier.minChance)) };
  });
  return {
    asset: a.id, name: a.name, short: a.short, tier: a.tier, price: p.price, priceVia: p.via, sigma, sigmaSource: vol.source,
    limits: { minChance: tier.minChance, maxChance: tier.maxChance }, seedUsd: LIMITS.seedUsd,
    custom: { minHours: 1, maxDays: LIMITS.maxCustomDays }, customError, deadlines,
  };
}

function checkRate(visitor, now) {
  const today = new Date(now).toISOString().slice(0, 10);
  if (today !== dayKey) {
    dayKey = today;
    dayCount = 0;
  }
  if (dayCount >= LIMITS.perDay) throw new Error("Today's launch limit is reached. Try again tomorrow.");
  const recent = (visitorLog.get(visitor) || []).filter((t) => t > now - 3600e3);
  if (recent.length >= LIMITS.perVisitorPerHour) throw new Error("You can launch 3 markets an hour. Try again later.");
  return () => {
    recent.push(now);
    visitorLog.set(visitor, recent);
    dayCount++;
  };
}

/** Opens one market for { asset, level, deadlineMs }. Returns { status, market }. */
async function launch({ asset: assetId, level: rawLevel, deadlineMs }, visitor, markets, log) {
  const now = Date.now();
  const a = S.getAsset(String(assetId || "").toUpperCase());
  const pv = await preview(a.id, markets, now, Number(deadlineMs));
  if (pv.customError) throw new Error(pv.customError);
  const d = pv.deadlines.find((x) => x.ms === Number(deadlineMs));
  if (!d) throw new Error("That deadline isn't available.");
  const level = S.roundLevel(Number(rawLevel));
  if (!(level > 0)) throw new Error("Enter a price level.");
  if (level < d.minLevel || level > d.maxLevel) {
    throw new Error(`Pick a level between ${d.minLevel} and ${d.maxLevel}. Outside that, the chance is under ${pv.limits.minChance * 100}% or over ${pv.limits.maxChance * 100}%.`);
  }
  const chance = S.fairChance({ price: pv.price, level, sigma: pv.sigma, years: S.yearsBetween(now, d.ms) });
  if (!S.chanceAllowed(chance, a.tier)) throw new Error("That level is too likely or too unlikely to offer.");
  const tier = S.tierOf(a.tier);
  const planned = {
    kind: "above", round: `custom-${new Date(d.ms).toISOString().slice(0, 10)}`, asset: a.id, level, levelE8: Math.round(level * 1e8),
    deadline: Math.round(d.ms / 1000), windowSecs: tier.windowMins * 60, priceBps: S.toBps(chance), fairChance: chance,
    seed: LIMITS.seedUsd * 1_000_000, label: d.label, sigmaBps: Math.round(pv.sigma * 10_000), sigmaSource: pv.sigmaSource.slice(0, 60),
  };
  const existing = markets.find((m) => exists(planned, [m]));
  if (existing) return { status: "exists", market: existing };
  const commit = checkRate(visitor, now);
  const res = await openPlanned([planned], markets, log);
  if (!res.opened.length) throw new Error(`Couldn't open the market: ${res.failed[0]?.error || "unknown error"}`);
  commit();
  log(`launched on request: ${a.id} ≥ ${level} · ${d.label}`);
  return { status: "opened", market: res.opened[0] };
}

module.exports = { preview, launch, allowedDeadlines, LIMITS };
