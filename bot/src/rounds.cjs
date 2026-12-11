"use strict";

// Plans and opens rounds on Gno.land.
//   price rounds   for each asset, a ladder of "average ends at or above this level?" markets,
//                  each opened at its fair chance (lognormal, with the asset's volatility)
//   vol rounds     for SOL, BTC, JUP and OpenAI: "realized volatility at or above X% a year?"
//                  at three strikes (calmer, usual, wilder), measured from hourly prices
// The house wallet (admin) seeds every pool with test dollars.

const S = require("@closeline/shared");
const { latestPrices } = require("./feeds/prices.cjs");
const { sigmaFor } = require("./feeds/vol.cjs");
const { call, REALM, explain } = require("./gno.cjs");

const ONE = 1_000_000;
const MIN_LEAD_SECS = 900; // trading must stay open at least 15 minutes after opening
const VOL_POOL_USD = { daily: 30, weekly: 40 };
const VOL_AVG_SECS = 300; // each hourly boundary price is the average of the 5 minutes before it
const VOL_LIMITS = { minChance: 0.05, maxChance: 0.95 };

const isoDay = (ms) => {
  const p = S.nyParts(ms);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
};

// A round that would close soon after opening isn't worth its storage deposit: take the next.
const MIN_ROUND_HOURS = { weekly: 20, daily: 3 };

function deadlineFor(asset, kind, now) {
  const next = (t) =>
    kind === "weekly" ? S.nextWeeklyDeadline(t) : kind === "daily" ? S.nextDailyDeadline(t, { weekdaysOnly: asset.homeMarket === "US_EQUITY" }) : null;
  if (!next(now)) throw new Error(`unknown round kind ${kind}`);
  const d = next(now);
  return d - now < MIN_ROUND_HOURS[kind] * 3600e3 ? next(d) : d;
}

async function priceAndVol(a, now) {
  const p = (await latestPrices([a]))[a.id];
  if (!p || p.error) return { error: p?.error || "no price" };
  const usable = S.priceUsable(p, a.tier, now / 1000);
  if (!usable.ok) return { error: usable.reason };
  const vol = await sigmaFor(a);
  return { p, vol, sigma: S.sigmaNow(a, vol.sigma, now) };
}

/** The price markets a round would open. Nothing is sent. */
async function planRound({ kind, assetIds, now = Date.now(), deadlineMs, windowSecs: windowOverride, minLeadSecs = MIN_LEAD_SECS }) {
  const assets = S.ASSETS.filter((a) => (deadlineMs || a.rounds.includes(kind)) && (!assetIds || assetIds.includes(a.id)));
  const markets = [];
  const skipped = [];
  for (const a of assets) {
    const deadline = deadlineMs ?? deadlineFor(a, kind, now);
    const tier = S.tierOf(a.tier);
    const windowSecs = windowOverride ?? tier.windowMins * 60;
    if ((deadline - now) / 1000 - windowSecs < minLeadSecs) {
      skipped.push({ asset: a.id, reason: "too close to the deadline" });
      continue;
    }
    if (!S.isFeedOpen(a, deadline - windowSecs * 1000) || !S.isFeedOpen(a, deadline - 60e3)) {
      skipped.push({ asset: a.id, reason: "its price feed is closed at the deadline" });
      continue;
    }
    const pv = await priceAndVol(a, now);
    if (pv.error) {
      skipped.push({ asset: a.id, reason: pv.error });
      continue;
    }
    const years = S.yearsBetween(now, deadline);
    const step = S.stepFor(a, pv.sigma, years);
    const maxLevels = a.maxLevels?.[kind] ?? (kind === "weekly" ? S.MAX_LEVELS.weekly : S.MAX_LEVELS.daily);
    const levels = S.grid({ price: pv.p.price, sigma: pv.sigma, years, tier: a.tier, step, maxLevels });
    for (const l of levels) {
      markets.push({
        kind: "above",
        round: `${kind}-${isoDay(deadline)}`,
        asset: a.id,
        level: l.level,
        levelE8: Math.round(l.level * 1e8),
        deadline: Math.round(deadline / 1000),
        windowSecs,
        priceBps: S.toBps(l.chance),
        fairChance: l.chance,
        seed: (kind === "weekly" ? tier.poolUsd : S.SHORT_ROUND_POOL_USD) * ONE,
        label: S.nyLabel(deadline),
        sigmaBps: Math.round(pv.sigma * 10_000),
        sigmaSource: pv.vol.source.slice(0, 60),
      });
    }
  }
  return { markets, skipped };
}

/** The period of a volatility round: from the next whole hour to the deadline. */
function volPeriod(a, kind, now) {
  const start = Math.ceil((now + 10 * 60e3) / 3600e3) * 3600e3;
  let deadline = deadlineFor(a, kind === "weekly" ? "weekly" : "daily", start);
  const minHours = kind === "weekly" ? 48 : 6;
  if (deadline - start < minHours * 3600e3) deadline = deadlineFor(a, kind === "weekly" ? "weekly" : "daily", deadline);
  return { start, deadline };
}

/** The volatility markets a round would open. */
async function planVolRound({ kind, assetIds, now = Date.now() }) {
  const assets = S.ASSETS.filter((a) => a.volMarkets.includes(kind) && (!assetIds || assetIds.includes(a.id)));
  const markets = [];
  const skipped = [];
  for (const a of assets) {
    const pv = await priceAndVol(a, now);
    if (pv.error) {
      skipped.push({ asset: a.id, reason: pv.error });
      continue;
    }
    const { start, deadline } = volPeriod(a, kind, now);
    const nu = S.VOL_NU[kind];
    for (const strikeBps of S.volStrikes(pv.sigma)) {
      const chance = S.volChance({ expected: pv.sigma, strike: strikeBps / 10_000, nu });
      if (chance < VOL_LIMITS.minChance || chance > VOL_LIMITS.maxChance) continue;
      markets.push({
        kind: "vol",
        round: `vol-${kind}-${isoDay(deadline)}`,
        asset: a.id,
        strikeBps,
        start: Math.round(start / 1000),
        deadline: Math.round(deadline / 1000),
        bucketSecs: 3600,
        avgSecs: VOL_AVG_SECS,
        priceBps: S.toBps(chance),
        fairChance: chance,
        seed: VOL_POOL_USD[kind] * ONE,
        label: kind === "weekly" ? `week to ${S.nyLabel(deadline).replace(/,? \d+:\d+\s?[AP]M ET$/, "")}` : `day to ${S.nyLabel(deadline)}`,
        sigmaBps: Math.round(pv.sigma * 10_000),
        sigmaSource: pv.vol.source.slice(0, 60),
      });
    }
  }
  return { markets, skipped };
}

/** True when an equivalent market is already open. */
function exists(p, open) {
  return open.some((m) =>
    m.kind === p.kind && m.asset === p.asset && m.deadline === p.deadline &&
    (p.kind === "vol" ? m.strikeBps === p.strikeBps && m.start === p.start : m.level === p.levelE8),
  );
}

/** Opens planned markets that aren't open yet. Returns { opened, existing, failed }. */
async function openPlanned(planned, open, log) {
  const out = { opened: [], existing: [], failed: [] };
  for (const p of planned) {
    if (exists(p, open)) {
      out.existing.push(p);
      continue;
    }
    try {
      const res =
        p.kind === "vol"
          ? await call("admin", REALM, "OpenVol", [p.asset, p.strikeBps, p.start, p.deadline, p.bucketSecs, p.avgSecs, p.priceBps, p.seed, p.round, p.label, p.sigmaBps, p.sigmaSource], { gasWanted: 30_000_000 })
          : await call("admin", REALM, "OpenAbove", [p.asset, p.levelE8, p.deadline, p.windowSecs, p.priceBps, p.seed, p.round, p.label, p.sigmaBps, p.sigmaSource], { gasWanted: 30_000_000 });
      const id = Number(res.value);
      out.opened.push({ ...p, id });
      open.push({ ...p, id, level: p.levelE8, status: "open" });
      log(`opened #${id} ${p.kind === "vol" ? `${p.asset} vol ≥ ${p.strikeBps / 100}%` : `${p.asset} ≥ ${p.level}`} · ${p.label} at ${(p.fairChance * 100).toFixed(1)}%`);
    } catch (e) {
      out.failed.push({ ...p, error: explain(e) });
      log(`FAILED to open ${p.asset} ${p.kind}: ${explain(e)}`);
    }
  }
  return out;
}

module.exports = { planRound, planVolRound, openPlanned, volPeriod, exists };
