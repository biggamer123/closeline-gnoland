// Typed access to the shared pricing code (a CommonJS package also used by the bot).
import * as shared from "@closeline/shared";

export type Asset = {
  id: string;
  name: string;
  short: string;
  tier: string;
  pyth?: { symbol: string };
  pythPro?: { id: number; symbol: string };
  jupiter?: { mint: string };
  kraken?: { pair: string };
  nasdaq?: { symbol: string };
  volMarkets?: string[];
  vol?: { history?: { kind: string; pair?: string } };
};

type Shared = {
  fairChance(a: { price: number; level: number; sigma: number; years: number }): number;
  yearsBetween(fromMs: number, toMs: number): number;
  roundLevel(x: number): number;
  nyLabel(ms: number): string;
  nyParts(ms: number): { y: number; m: number; d: number; hh: number; mm: number; weekday: number };
  nyTime(y: number, m: number, d: number, hh?: number, mm?: number): number;
  addDays(date: { y: number; m: number; d: number }, days: number): { y: number; m: number; d: number };
  isFeedOpen(asset: Asset, ms: number): boolean;
  settlementWindow(deadlineMs: number, windowMins: number): { start: number; marketEndMs: number };
  getAsset(id: string): Asset;
  TIERS: Record<string, { windowMins: number; minChance: number; maxChance: number }>;
  MAX_PRICE_AGE_SECS: number;
  ASSETS: Asset[];
  bigMove(a: { chanceAboveUpper: number; chanceAboveLower: number }): { cost: number; costWithFee: number; winChance: number; payout: number; multiple: number };
  staysCalm(a: { chanceAboveUpper: number; chanceAboveLower: number }): { cost: number; costWithFee: number; insideChance: number; winIfInside: number; lossIfOutside: number };
  typicalMove(a: { sigma: number; years: number }): number;
  dailySwingPct(sigma: number): number;
  SOURCE_NAME: string[];
};

const S = shared as unknown as Shared;

export const fairChance = S.fairChance;
export const yearsBetween = S.yearsBetween;
export const roundLevel = S.roundLevel;
export const nyLabel = S.nyLabel;
export const nyParts = S.nyParts;
export const nyTime = S.nyTime;
export const addDays = S.addDays;
export const isFeedOpen = S.isFeedOpen;
export const settlementWindow = S.settlementWindow;
export const TIERS = S.TIERS;
export const getAsset = S.getAsset;
export const ASSETS = S.ASSETS;
export const bigMove = S.bigMove;
export const staysCalm = S.staysCalm;
export const typicalMove = S.typicalMove;
export const dailySwingPct = S.dailySwingPct;
export const SOURCE_NAME = S.SOURCE_NAME;

/** Where an asset's prices come from, in the order the reporter tries them. */
export function priceSource(a: Asset) {
  const list: string[] = [];
  if (a.pyth) list.push(`Pyth ${a.pyth.symbol}`);
  if (a.pythPro) list.push(`Pyth Pro ${a.pythPro.symbol}`);
  if (a.kraken) list.push(`Kraken ${a.kraken.pair}`);
  if (a.jupiter) list.push(`Jupiter's price for the ${a.short} token`);
  if (a.nasdaq) list.push(`Nasdaq's last sale for ${a.nasdaq.symbol}`);
  return list.length > 1 ? `${list[0]} (then ${list.slice(1).join(", then ")})` : list[0];
}

/** The exact rule a price market settles by, in plain words (rule v4, run by the realm). */
export function settlementRule(assetId: string, level: number, tradingEndsMs: number, deadlineLabel: string, windowSecs: number) {
  const a = S.getAsset(assetId);
  const windowMins = Math.round(windowSecs / 60);
  tradingEndsMs = Math.round(tradingEndsMs / 60_000) * 60_000;
  return {
    stops: nyLabel(tradingEndsMs),
    text:
      `Trading stops at ${nyLabel(tradingEndsMs)}. The result is the average of every price in Closeline's public price log published in the next ${windowMins} minutes, ending ${deadlineLabel}. ` +
      `The reporter posts ${priceSource(a)} prices, and the log keeps one only if it lands within 60 seconds of its publish time. ` +
      `At or above ${level}, YES tickets pay $1; otherwise NO tickets do. The realm itself settles it: anyone can call Settle 90 seconds after the window closes, and every holder is paid in that transaction. ` +
      `If the prices have a gap over 2 minutes, the next full ${windowMins}-minute window counts instead; if four in a row have gaps, every ticket pays 50¢.`,
  };
}

// Volatility in everyday terms. The realm settles on yearly realized volatility (the options
// convention), but a strike like "70% a year" means little to most people, so the app leads
// with the typical daily move it stands for: 70% a year ≈ 3.7% a day (÷ √365).

/** "3.7%": the typical daily move a yearly volatility (in percent) stands for. */
export const dayMove = (yearlyPct: number) => `${S.dailySwingPct(yearlyPct / 100).toFixed(1)}%`;

/** "Sat Dec 12, 4:00 PM" from unix seconds. */
const when = (s: number) => nyLabel(s * 1000).replace(/^(\w{3}), /, "$1 ").replace(/ ET$/, "");

/** The period a volatility market measures: "24 hours · Sat Dec 12, 4:00 PM → Sun Dec 13, 4:00 PM ET". */
export function volPeriod(startS: number, deadlineS: number) {
  const hours = Math.round((deadlineS - startS) / 3600);
  const span = hours < 48 ? `${hours} hours` : hours % 24 === 0 ? `${hours / 24} days` : `about ${Math.round(hours / 24)} days`;
  return `${span} · ${when(startS)} → ${when(deadlineS)} ET`;
}

/** The rule a volatility market settles by. */
export function volRule(assetId: string, strikePct: number, startS: number, deadlineS: number, tradingEndS: number) {
  const a = S.getAsset(assetId);
  return (
    `YES pays $1 if ${a.name} swings at least ${dayMove(strikePct)} on a typical day between ${nyLabel(startS * 1000)} and ${nyLabel(deadlineS * 1000)}; otherwise NO pays $1. ` +
    `Which way it moves doesn't matter: it can end where it started and still settle YES. ` +
    `The realm takes one price every hour (the average of the price log in the 5 minutes before the hour) and combines every hourly move, up or down: ` +
    `√(sum of squared hourly log returns ÷ days spanned) is the typical daily move. In options terms that is realized volatility, and the line is ${strikePct}% a year. ` +
    `Trading stops at ${nyLabel(tradingEndS * 1000)}. Prices come from ${priceSource(a)}. If under 90% of the hourly prices exist, every ticket pays 50¢.`
  );
}

/** Largest single trade, so one trade can't move a small pool too far. */
export const MAX_TRADE_USD = 100;

/** The bot's public API: chance history, launch-your-own and test GNOT for new players. */
export const BOT_URL = process.env.NEXT_PUBLIC_BOT_URL || "http://localhost:8787";
