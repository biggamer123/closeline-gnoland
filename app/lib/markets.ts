// Closeline's markets on Gno.land, read from the realm (MarketsJSON), turned into what
// the UI shows. The pool price is recomputed in the browser with the realm's own pm-AMM
// maths (shared/amm.js), so it moves with time between refreshes.

// CommonJS packages shared with the bot.
import * as shared from "@closeline/shared";
import * as amm from "@closeline/shared/amm";
import { markets as fetchMarkets, type MarketJSON } from "./gno";

export interface Ticket {
  /** Market id as a string: the key used everywhere in the UI. */
  key: string;
  id: number;
  m: MarketJSON;
  kind: "above" | "vol";
  name: string;
  assetId: string;
  assetName: string;
  short: string;
  /** above: the price level. vol: the strike, as a yearly volatility in percent. */
  level: number;
  strikePct: number;
  deadlineLabel: string;
  /** When trading stops (unix seconds). */
  endTs: number;
  deadline: number;
  /** Chance of YES, from the pool (0..1). */
  chanceAbove: number;
  secondsLeft: number;
  resolved: boolean;
  winner: "yes" | "no" | "void" | null;
  house: boolean;
}

type SharedAsset = { id: string; name: string; short: string };
const ASSETS: SharedAsset[] = (shared as unknown as { ASSETS: SharedAsset[] }).ASSETS;
const BY_ID = new Map(ASSETS.map((a) => [a.id, a]));

export function toTicket(m: MarketJSON, nowS = Date.now() / 1000): Ticket {
  const a = BY_ID.get(m.asset) ?? { id: m.asset, name: m.asset, short: m.asset };
  const resolved = m.status === "settled";
  return {
    key: String(m.id),
    id: m.id,
    m,
    kind: m.kind,
    name: m.name,
    assetId: a.id,
    assetName: a.name,
    short: a.short,
    level: m.kind === "vol" ? m.strikeBps / 100 : m.level / 1e8,
    strikePct: m.strikeBps / 100,
    deadlineLabel: m.label,
    endTs: m.tradingEnd,
    deadline: m.deadline,
    chanceAbove: resolved ? m.chance : amm.chance(m, Math.floor(nowS)),
    secondsLeft: Math.max(0, m.tradingEnd - nowS),
    resolved,
    winner: resolved ? (m.result === "YES" ? "yes" : m.result === "NO" ? "no" : "void") : null,
    house: m.house,
  };
}

/** Open markets (and those waiting to settle), plus those settled in the last two days. */
export async function fetchTickets(): Promise<Ticket[]> {
  const nowS = Date.now() / 1000;
  const [open, recent] = await Promise.all([fetchMarkets("open"), fetchMarkets("settled", nowS - 2 * 86400)]);
  const seen = new Set<number>();
  const out: Ticket[] = [];
  for (const m of [...open, ...recent]) {
    if (seen.has(m.id) || m.round === "test") continue;
    seen.add(m.id);
    out.push(toTicket(m, nowS));
  }
  return out.sort((a, b) => a.endTs - b.endTs || a.level - b.level);
}

/** Groups tickets into rounds: one kind, asset and deadline. */
export function groupRounds(tickets: Ticket[]) {
  const map = new Map<string, Ticket[]>();
  for (const t of tickets) {
    const key = `${t.kind}|${t.assetId}|${t.deadline}|${t.m.start}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(t);
  }
  return [...map.entries()].map(([key, ts]) => ({
    key,
    kind: ts[0].kind,
    assetId: ts[0].assetId,
    assetName: ts[0].assetName,
    short: ts[0].short,
    deadlineLabel: ts[0].deadlineLabel,
    tickets: ts.sort((a, b) => a.level - b.level),
  }));
}

export function formatLeft(secs: number) {
  if (secs <= 0) return "trading closed";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d ? `${d}d ${h}h left` : h ? `${h}h ${m}m left` : `${m}m left`;
}
