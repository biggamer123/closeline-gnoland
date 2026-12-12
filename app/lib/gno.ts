// Reading Closeline's realms on Gno.land from the browser. Every number the app shows
// comes from the realm itself (MarketsJSON, PositionsJSON, ReceiptsJSON, LeaderboardJSON)
// or the public price log (r/.../feed).

import { GnoJSONRPCProvider } from "@gnolang/gno-js-client";
import { createRpcPool } from "@closeline/shared/rpc";

export const NS = "g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7";
// v2: every order carries a signed price (see gno/r/closeline2/quote.gno).
export const REALM = `gno.land/r/${NS}/closeline2`;
export const FEED = `gno.land/r/${NS}/feed`;
export const RPC = process.env.NEXT_PUBLIC_GNO_RPC || "https://rpc.onyx.testnets.gno.land:443";
export const CHAIN_ID = process.env.NEXT_PUBLIC_GNO_CHAIN_ID || "onyx-1";
/** gnoweb, where anyone can read the realms' pages. */
export const GNOWEB = process.env.NEXT_PUBLIC_GNOWEB || "https://onyx.testnets.gno.land";
export const realmUrl = (path = "") => `${GNOWEB}/r/${NS}/closeline2${path ? `:${path}` : ""}`;
export const feedUrl = (path = "") => `${GNOWEB}/r/${NS}/feed${path ? `:${path}` : ""}`;
/** The block explorer page of a transaction. */
export const txUrl = (hash: string) => `https://gnoscan.io/transactions/details?txhash=${encodeURIComponent(hash)}&chainId=${CHAIN_ID}`;

// Community RPCs for the same chain, used only while the official one is down (it has been
// going quiet for minutes to an hour at a time: gnolang/gno#6604). Every transaction still
// lands on the same chain and shows on gnoweb; see shared/rpc.js for the switching rules.
const BACKUPS: Record<string, string[]> = { "onyx-1": ["https://rpc.onyx-1.gno.aviaone.com:443"] };
/** NEXT_PUBLIC_GNO_RPCS (comma separated) replaces the whole list. */
export const RPCS: string[] = process.env.NEXT_PUBLIC_GNO_RPCS
  ? process.env.NEXT_PUBLIC_GNO_RPCS.split(/[\s,]+/).filter(Boolean)
  : [RPC, ...(BACKUPS[CHAIN_ID] ?? [])];

const rpcListeners = new Set<() => void>();
const pool = createRpcPool({
  urls: RPCS,
  chainId: CHAIN_ID,
  createProvider: (url: string) => GnoJSONRPCProvider.create(url),
  // Short enough to fail over well inside the page's 20-second load limit.
  readTimeoutMs: 8_000,
  onSwitch: (from: string, to: string, why: string) => {
    console.info(`Gno RPC: now using ${to} (was ${from}${why ? `: ${why}` : ""})`);
    rpcListeners.forEach((f) => f());
  },
});
/** A client that reads and sends through whichever RPC is up; connect wallets to it. */
export const provider = async () => pool.provider as unknown as GnoJSONRPCProvider;
/** The RPC in use right now. */
export const rpcInUse = (): string => pool.current();
/** True while a backup RPC stands in for the official one. */
export const onBackupRpc = () => pool.current() !== RPCS[0];
export function subscribeRpc(f: () => void) {
  rpcListeners.add(f);
  return () => {
    rpcListeners.delete(f);
  };
}

/** Evaluate an expression in a realm that returns a string, and return the string. */
export async function evalString(pkgPath: string, expr: string): Promise<string> {
  const res = await (await provider()).evaluateExpressionJSON(pkgPath, expr);
  const v = (res as { results?: { V?: { value?: unknown } }[] })?.results?.[0]?.V?.value;
  if (typeof v !== "string") throw new Error(`unexpected reply to ${expr}`);
  return v;
}

export async function evalJSON<T>(pkgPath: string, expr: string): Promise<T> {
  return JSON.parse(await evalString(pkgPath, expr)) as T;
}

/** A market exactly as MarketsJSON returns it. Amounts in units (1e6 = $1), prices ×1e8. */
export interface MarketJSON {
  id: number;
  kind: "above" | "vol";
  asset: string;
  round: string;
  label: string;
  name: string;
  level: number;
  strikeBps: number;
  deadline: number;
  windowSecs: number;
  start: number;
  bucketSecs: number;
  tradingEnd: number;
  creator: string;
  house: boolean;
  openedAt: number;
  seed: number;
  openChanceBps: number;
  sigmaBps: number;
  sigmaSource: string;
  x: number;
  y: number;
  l0: number;
  lastAccrual: number;
  chance: number;
  sets: number;
  fees: number;
  volume: number;
  trades: number;
  holders: number;
  status: "open" | "settled";
  result: "" | "YES" | "NO" | "VOID";
  receipt: number;
}

export interface PositionJSON {
  id: number;
  yes: number;
  no: number;
  spent: number;
  received: number;
  payout: number;
}

export interface ReceiptJSON {
  id: number;
  kind: "above" | "vol";
  asset: string;
  deadline: number;
  windowSecs: number;
  bucketSecs: number;
  windowStart: number;
  windowEnd: number;
  how: string;
  detail: string;
  average: number;
  realizedBps: number;
  hash: string;
  settledAt: number;
  settledBy: string;
  height: number;
  priceCount: number;
  markets: { id: number; name: string; level: number; strikeBps: number; result: string }[];
  prices?: [number, number, number][];
  boundaries?: [number, number, number][];
  text?: string;
}

export interface PlayerJSON {
  addr: string;
  trades: number;
  volume: number;
  settled: number;
  wins: number;
  realized: number;
}

export const markets = (which: "open" | "all" | "settled", since = 0) => evalJSON<MarketJSON[]>(REALM, `MarketsJSON("${which}", ${Math.floor(since)})`);
export const positions = (addr: string) => evalJSON<PositionJSON[]>(REALM, `PositionsJSON("${addr}")`);
export const receipts = (limit = 60) => evalJSON<ReceiptJSON[]>(REALM, `ReceiptsJSON(${limit})`);
export const receipt = (id: number) => evalJSON<ReceiptJSON>(REALM, `ReceiptJSON(${id})`);
export const leaderboard = (limit = 50) => evalJSON<PlayerJSON[]>(REALM, `LeaderboardJSON(${limit})`);
export const stats = () => evalJSON<{ markets: number; open: number; receipts: number; players: number; trades: number; volume: number; paused: boolean; now: number }>(REALM, "StatsJSON()");
/** Prices in the public log: [{ t, p, c, s }] (publish time, price ×1e8, band ppm, source code). */
export const logPrices = (asset: string, from: number, to: number) => evalJSON<{ t: number; p: number; c: number; s: number }[]>(FEED, `SamplesJSON("${asset}", ${Math.floor(from)}, ${Math.floor(to)})`);
export const latestPrices = () => evalJSON<Record<string, { name: string; t: number; p: number; c: number; s: number; kept: number }>>(FEED, "LatestJSON()");

/** Test dollar balance (units) of an address, and when it can next use the faucet. */
export const account = (addr: string) => evalJSON<{ dollars: number; faucetFrom: number; house: boolean }>(REALM, `AccountJSON("${addr}")`);

/** GNOT balance (ugnot) of an address. */
export async function gnotBalance(addr: string): Promise<number> {
  return Number(await (await provider()).getBalance(addr, "ugnot"));
}

/** One market, fresh from the realm. */
export const market = (id: number) => evalJSON<MarketJSON>(REALM, `MarketJSON(${id})`);
