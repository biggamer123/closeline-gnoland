"use client";

// The long part of the intro, built around GNOT, Gno.land's own token: GNOT live with its
// open markets, the problem told plainly (a perp against a ticket), dated numbers, how
// Closeline compares, live proof from the realm, objections answered, and every source.
// Every figure has a date and a source; the live ones are read from the realm, the price
// log, CoinGecko and the Closeline bot.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { feedUrl, latestPrices, markets as fetchMarkets, realmUrl, stats as fetchStats, type MarketJSON } from "@/lib/gno";
import * as amm from "@closeline/shared/amm";
import { BOT_URL } from "@/lib/pricing";
import { AssetBadge } from "./AssetBadge";
import { BLUE, CORAL, GREEN, INK, Reveal, ScrollWords, useInView, useTween } from "./IntroKit";

type Side = "above" | "below";
export type PickMarket = (id: string, side: Side) => void;

// Figures checked on 10 December 2026, shown when a live source is unavailable.
const AS_OF = "10 Dec 2026";
const STATIC = {
  price: 0.0435,
  change24: 15.5,
  marketCap: 14_602_347,
  circulating: 335_527_818,
  totalSupply: 1_333_000_222,
  krakenTrades24h: 88,
  realizedVol30d: 1.2,
  builds: 482,
  hackers: 693,
};
const SRC = {
  coingecko: { name: "CoinGecko", url: "https://www.coingecko.com/en/coins/gno-land" },
  kraken: { name: "Kraken GNOT/USD", url: "https://api.kraken.com/0/public/Ticker?pair=GNOTUSD" },
  krakenOhlc: { name: "Kraken GNOT/USD daily closes", url: "https://api.kraken.com/0/public/OHLC?pair=GNOTUSD&interval=1440" },
  dorahacks: { name: "DoraHacks, Gnome Tavern builds", url: "https://dorahacks.io/hackathon/gnome-tavern/build" },
  gnoNetworks: { name: "Gno.land docs, networks", url: "https://docs.gno.land/resources/gnoland-networks" },
  realm: { name: "The Closeline realm", url: realmUrl() },
  feed: { name: "The Closeline price log", url: feedUrl() },
};

const usd = (x: number, d = 2) => `$${x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const cents = (x: number) => `${Math.round(x * 100)}¢`;
const nowS = () => Math.floor(Date.now() / 1000);

type Live = {
  gnot: { price: number; t: number } | null;
  cg: { usd: number; change24: number; marketCap: number } | null;
  sigma: number | null;
  sigmaSource: string | null;
  gnotMarkets: MarketJSON[];
  open: MarketJSON[];
  stats: Awaited<ReturnType<typeof fetchStats>> | null;
  kept: number;
};

/** Live figures, refreshed every 30 seconds. Any source that fails leaves its value null. */
export function useLive(): Live {
  const [live, setLive] = useState<Live>({ gnot: null, cg: null, sigma: null, sigmaSource: null, gnotMarkets: [], open: [], stats: null, kept: 0 });
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const [latest, open, st, cg, pv] = await Promise.all([
        latestPrices().catch(() => null),
        fetchMarkets("open").catch(() => [] as MarketJSON[]),
        fetchStats().catch(() => null),
        fetch("https://api.coingecko.com/api/v3/simple/price?ids=gno-land&vs_currencies=usd&include_24hr_change=true&include_market_cap=true")
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetch(`${BOT_URL}/launch/preview?asset=GNOT`)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      if (cancelled) return;
      const g = latest?.GNOT;
      const c = cg?.["gno-land"];
      setLive({
        gnot: g && g.kept > 0 ? { price: g.p / 1e8, t: g.t } : null,
        cg: c ? { usd: c.usd, change24: c.usd_24h_change, marketCap: c.usd_market_cap } : null,
        sigma: typeof pv?.sigma === "number" ? pv.sigma : null,
        sigmaSource: pv?.sigmaSource ?? null,
        gnotMarkets: open.filter((m) => m.asset === "GNOT" && m.kind === "above" && m.tradingEnd > nowS()).sort((a, b) => a.deadline - b.deadline || a.level - b.level),
        open,
        stats: st,
        kept: latest ? Object.values(latest).reduce((s, a) => s + (a.kept || 0), 0) : 0,
      });
    };
    load();
    const id = setInterval(() => !document.hidden && load(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);
  return live;
}

function Source({ s, date = AS_OF, live }: { s: { name: string; url: string }; date?: string; live?: boolean }) {
  return (
    <span className="text-xs opacity-60">
      {live ? "live · " : ""}
      <a className="underline underline-offset-2" href={s.url} target="_blank" rel="noreferrer">
        {s.name}
      </a>
      {date ? `, ${date}` : ""}
    </span>
  );
}

function Heading({ kicker, children, light }: { kicker: string; children: ReactNode; light?: boolean }) {
  return (
    <Reveal className="mb-10 text-center">
      <p className="mb-3 text-sm uppercase tracking-[0.18em]" style={{ color: light ? "#4a5a6c" : "#a9b8c4" }}>
        {kicker}
      </p>
      <h2 className="font-display mx-auto max-w-4xl text-4xl font-semibold leading-[1.08] md:text-5xl">{children}</h2>
    </Reveal>
  );
}

// ---------------------------------------------------------------- GNOT, live

export function GnotLive({ live, onPick }: { live: Live; onPick: PickMarket }) {
  const price = live.gnot?.price ?? live.cg?.usd ?? null;
  const shown = useTween(price);
  const change = live.cg?.change24 ?? STATIC.change24;
  const sigma = live.sigma ?? STATIC.realizedVol30d;
  const daily = (sigma / Math.sqrt(365)) * 100;
  const [nearestDeadline] = live.gnotMarkets.map((m) => m.deadline);
  const nearest = live.gnotMarkets.filter((m) => m.deadline === nearestDeadline);
  const age = live.gnot ? Math.max(0, nowS() - live.gnot.t) : null;

  return (
    <section id="gnot" data-tone="light" className="mx-auto max-w-6xl scroll-mt-24 px-5 pb-6 pt-24 md:pt-32">
      <Heading kicker="The headline market" light>
        GNOT, Gno.land&apos;s own token, moves about {daily.toFixed(1)}% on a typical day. Now you can bet on where it ends.
      </Heading>
      <div className="grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
        <Reveal>
          <div className="h-full rounded-[28px] p-6 text-white" style={{ background: INK }}>
            <div className="flex items-center gap-3">
              <AssetBadge assetId="GNOT" size={48} />
              <div>
                <div className="font-display text-2xl font-semibold">Gno.land (GNOT)</div>
                <div className="text-sm text-white/60">Kraken GNOT/USD, mid of the best bid and ask</div>
              </div>
            </div>
            <div className="font-display mt-6 text-6xl font-semibold tracking-tight">{price != null ? `$${shown.toFixed(5)}` : `$${STATIC.price.toFixed(4)}`}</div>
            <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
              <span style={{ color: change >= 0 ? GREEN : CORAL }}>
                {change >= 0 ? "+" : ""}
                {change.toFixed(1)}% in 24 hours
              </span>
              <span className="text-white/70">{(sigma * 100).toFixed(0)}% yearly volatility</span>
              {age != null && <span className="text-white/50">posted on-chain {age < 120 ? `${age}s` : `${Math.round(age / 60)}m`} ago</span>}
            </div>
            <div className="mt-6 grid grid-cols-2 gap-3 text-sm">
              {[
                ["Market cap", usd(live.cg?.marketCap ?? STATIC.marketCap, 0)],
                ["Circulating", `${Math.round((STATIC.circulating / STATIC.totalSupply) * 100)}% of 1.33B`],
                ["Typical day", `±${daily.toFixed(1)}%`],
                ["Trades a day (Kraken)", `~${STATIC.krakenTrades24h}`],
              ].map(([k, v]) => (
                <div key={k} className="rounded-2xl bg-white/[0.06] px-4 py-3">
                  <div className="text-xs text-white/55">{k}</div>
                  <div className="font-display text-lg font-semibold">{v}</div>
                </div>
              ))}
            </div>
            <p className="mt-5 text-xs text-white/50">
              Price {live.gnot ? "from the on-chain price log" : "from CoinGecko"} · volatility {live.sigmaSource ?? "30-day realized, Kraken daily closes"} ·{" "}
              <a className="underline" href={SRC.coingecko.url} target="_blank" rel="noreferrer">
                CoinGecko
              </a>
            </p>
          </div>
        </Reveal>
        <Reveal delay={120}>
          <div className="h-full rounded-[28px] border border-[#d5ddea] bg-white p-6" style={{ color: INK }}>
            <div className="mb-1 font-display text-xl font-semibold">Live terms on GNOT, nearest deadline</div>
            <div className="mb-4 text-sm text-[#4a5a6c]">{nearest[0] ? `${nearest[0].label} · read from the realm just now` : "The next GNOT ladder opens shortly."}</div>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-[#6a7a8c]">
                <tr>
                  <th className="pb-2 font-normal">GNOT ends at or above</th>
                  <th className="pb-2 font-normal">Chance</th>
                  <th className="pb-2 text-right font-normal">Buy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e6ebf3]">
                {nearest.map((m) => {
                  const c = amm.chance(m, nowS());
                  return (
                    <tr key={m.id}>
                      <td className="py-2 font-mono">${(m.level / 1e8).toFixed(5)}</td>
                      <td className="py-2">
                        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[#e6ebf3]">
                          <div className="h-full rounded-full" style={{ width: `${c * 100}%`, background: BLUE }} />
                        </div>
                      </td>
                      <td className="py-2 text-right">
                        <button onClick={() => onPick(String(m.id), "above")} className="mr-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-white" style={{ background: BLUE }}>
                          Yes {cents(c)}
                        </button>
                        <button onClick={() => onPick(String(m.id), "below")} className="rounded-lg border px-2.5 py-1 text-xs font-semibold" style={{ borderColor: CORAL, color: CORAL }}>
                          No {cents(1 - c)}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-4 text-xs text-[#6a7a8c]">Each ticket pays $1 if right. The price is the chance; the most you can lose is what you pay. GNOT also has daily ladders and volatility tickets in the app.</p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the problem, told plainly

const STORY = [
  {
    when: "Thursday, 4:00 PM ET",
    perp: ["You go 10x long", "$100 of margin buys $1,000 of GNOT at $0.0435: about 23,000 GNOT."],
    ticket: ["You buy a ticket", "$10 on YES: “GNOT at or above $0.0445 on Friday at 4 PM.” At 35¢, about 28 tickets."],
  },
  {
    when: "Thursday, 11:40 PM",
    perp: ["A sale hits a thin book", "GNOT/USD trades about 90 times a day. One sale prints $0.0392, down 10%. Your margin is below maintenance."],
    ticket: ["Nothing happens", "Your ticket has no margin to defend. The worst case is still the $10 you paid."],
  },
  {
    when: "Thursday, 11:41 PM",
    perp: ["Liquidated", "The engine closes your position at the wick. $100 gone."],
    ticket: ["Still holding", "Only the average over the last 30 minutes before Friday 4 PM counts."],
  },
  {
    when: "Friday, 3:30 to 4:00 PM",
    perp: ["Nothing left", "GNOT recovers to $0.0451. The position that would have paid is gone."],
    ticket: ["YES", "The 30-minute average is $0.0451, above $0.0445. The realm pays $28 in the settle transaction."],
  },
];

export function ProblemStory() {
  return (
    <section id="problem" data-tone="dark" className="mx-auto max-w-6xl scroll-mt-24 px-5 pb-10 pt-28 md:pt-36">
      <ScrollWords text="A perp can take your whole position on a wick nobody confirms." className="font-display mx-auto max-w-4xl text-center text-4xl font-semibold leading-[1.1] md:text-6xl" dim={0.18} />
      <Reveal className="mt-5 text-center">
        <p className="mx-auto max-w-2xl text-lg text-[#a9b8c4]">GNOT is a young token with a thin book. Here is one day, two ways to bet that it ends higher.</p>
      </Reveal>
      <div className="mt-12 grid gap-3 md:grid-cols-2">
        <div className="text-center text-sm font-semibold uppercase tracking-[0.16em] text-[#ff8a8f]">A 10x perp</div>
        <div className="hidden text-center text-sm font-semibold uppercase tracking-[0.16em] md:block" style={{ color: "#8fb8ff" }}>
          A Closeline ticket
        </div>
      </div>
      <div className="mt-3 space-y-3">
        {STORY.map((s, i) => (
          <Reveal key={s.when} delay={i * 80}>
            <div className="mb-1.5 text-center font-mono text-xs text-[#7f909e]">
              0{i + 1} · {s.when}
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-2xl border border-[#3a2228] bg-[#1a1316] p-4">
                <div className="font-display text-lg font-semibold text-[#ff8a8f]">– {s.perp[0]}</div>
                <p className="mt-1 text-sm text-[#cbb7bb]">{s.perp[1]}</p>
              </div>
              <div className="rounded-2xl border border-[#1f3352] bg-[#111b28] p-4">
                <div className="font-display text-lg font-semibold" style={{ color: "#8fb8ff" }}>
                  ✓ {s.ticket[0]}
                </div>
                <p className="mt-1 text-sm text-[#b8c8da]">{s.ticket[1]}</p>
              </div>
            </div>
          </Reveal>
        ))}
      </div>
      <Reveal className="mt-8">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-3xl p-6 text-center" style={{ background: "#2a1418" }}>
            <div className="font-display text-5xl font-semibold text-[#ff8a8f]">−$100</div>
            <div className="mt-1 text-sm text-[#cbb7bb]">the whole margin of a 10x perp, gone on a 10% wick</div>
          </div>
          <div className="rounded-3xl p-6 text-center" style={{ background: "#10243b" }}>
            <div className="font-display text-5xl font-semibold" style={{ color: GREEN }}>
              +$18
            </div>
            <div className="mt-1 text-sm text-[#b8c8da]">the ticket: $28 paid for $10. Had GNOT stayed down, the loss was $10 and no more.</div>
          </div>
        </div>
        <p className="mt-4 text-center text-xs text-[#7f909e]">
          An illustration at GNOT&apos;s real price and volatility on {AS_OF}, not a forecast. A 10% day is about 1.6 typical days for GNOT. Fees: 2% on the ticket; perp funding left out.
        </p>
      </Reveal>
    </section>
  );
}

// ---------------------------------------------------------------- numbers

function CountUp({ to, decimals = 0, prefix = "", suffix = "" }: { to: number; decimals?: number; prefix?: string; suffix?: string }) {
  const [ref, inView] = useInView<HTMLSpanElement>(0.4);
  const v = useTween(inView ? to : 0, 1400);
  return (
    <span ref={ref}>
      {prefix}
      {v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}
      {suffix}
    </span>
  );
}

export function Numbers({ live }: { live: Live }) {
  const sigma = live.sigma ?? STATIC.realizedVol30d;
  const change = live.cg?.change24 ?? STATIC.change24;
  const items: { n: ReactNode; label: string; src: ReactNode }[] = [
    { n: <CountUp to={sigma * 100} suffix="%" />, label: `GNOT's yearly volatility over the last 30 days: about ${((sigma / Math.sqrt(365)) * 100).toFixed(1)}% on a typical day. Big enough to make a yes-or-no ticket worth pricing.`, src: <Source s={SRC.krakenOhlc} live={live.sigma != null} /> },
    { n: <CountUp to={Math.abs(change)} decimals={1} prefix={change >= 0 ? "+" : "−"} suffix="%" />, label: "GNOT's move in the last 24 hours.", src: <Source s={SRC.coingecko} live={live.cg != null} /> },
    { n: <CountUp to={STATIC.krakenTrades24h} prefix="~" />, label: "trades a day in GNOT/USD on Kraken. One trade can move the last price, so Closeline settles on a 30-minute average of the book's mid price.", src: <Source s={SRC.kraken} /> },
    { n: <CountUp to={(STATIC.circulating / STATIC.totalSupply) * 100} suffix="%" />, label: "of GNOT's 1.33 billion supply is in circulation (335.5 million).", src: <Source s={SRC.coingecko} /> },
    { n: <CountUp to={STATIC.builds} />, label: `builds in the Gnome Tavern hackathon, from ${STATIC.hackers} hackers. In our read about 15 are prediction markets, mostly settled by votes, bonds or an AI. Closeline settles from prices.`, src: <Source s={SRC.dorahacks} /> },
    { n: <CountUp to={live.kept || 0} />, label: "prices kept so far in Closeline's public price log, every one checked by the realm as it landed.", src: <Source s={SRC.feed} date="" live /> },
  ];
  return (
    <section id="numbers" data-tone="dark" className="mx-auto max-w-6xl scroll-mt-24 px-5 pb-10 pt-24 md:pt-32">
      <Heading kicker="The numbers">Why GNOT, and why a ticket.</Heading>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((it, i) => (
          <Reveal key={i} delay={(i % 3) * 100} className="h-full">
            <div className="flex h-full flex-col rounded-[24px] border border-white/10 bg-[#131c22] p-6">
              <div className="font-display text-5xl font-semibold text-white">{it.n}</div>
              <p className="mt-3 flex-1 text-[15px] text-[#b8c6d1]">{it.label}</p>
              <div className="mt-4 text-[#a9b8c4]">{it.src}</div>
            </div>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- comparison

const COMPARE: { row: string; cells: [string, string, string, string] }[] = [
  { row: "Most you can lose", cells: ["What you paid", "Your margin, on any wick", "What you paid", "The premium"] },
  { row: "Who decides the result", cells: ["The realm, from a public price log", "The venue's mark price", "A vote, a bond game or an AI", "The exchange"] },
  { row: "Can liquidate you", cells: ["No", "Yes", "No", "No"] },
  { row: "Open at the weekend", cells: ["Yes", "Yes", "Yes", "No"] },
  { row: "A thin book at the deadline", cells: ["A 30-minute average", "One mark price", "Not about prices", "A closing auction"] },
  { row: "A GNOT market", cells: ["Daily, weekly and volatility", "On a few venues", "Rarely", "No"] },
  { row: "Check the result yourself", cells: ["Yes, rebuilt in your browser", "No", "Read the vote", "No"] },
];

export function Compare() {
  return (
    <section id="compare" data-tone="dark" className="mx-auto max-w-6xl scroll-mt-24 px-5 pb-10 pt-24 md:pt-32">
      <Heading kicker="How it compares">Perps take the position. Closeline caps the loss and settles in public.</Heading>
      <Reveal>
        <div className="overflow-x-auto rounded-[24px] border border-white/10">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="text-left">
                <th className="bg-[#0f171c] p-4 font-normal text-[#7f909e]" />
                {["Closeline on Gno.land", "Perps (Hyperliquid, CEX perps)", "Event markets (voted or bonded)", "Listed options (CBOE)"].map((h, i) => (
                  <th key={h} className="p-4 font-display text-base font-semibold" style={{ background: i === 0 ? "#10243b" : "#0f171c", color: i === 0 ? "#8fb8ff" : "#e7eef3" }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {COMPARE.map((r) => (
                <tr key={r.row} className="border-t border-white/10">
                  <td className="bg-[#0f171c] p-4 text-[#a9b8c4]">{r.row}</td>
                  {r.cells.map((c, i) => (
                    <td key={i} className="p-4" style={{ background: i === 0 ? "#10243b" : "#131c22", color: i === 0 ? "#ffffff" : c === "Yes" && r.row === "Can liquidate you" ? "#ff8a8f" : "#cfd9e1" }}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Reveal>
    </section>
  );
}

// ---------------------------------------------------------------- live proof

export function ProofLive({ live, onOpenApp }: { live: Live; onOpenApp: (v?: "receipts" | "leaders") => void }) {
  const held = live.open.reduce((s, m) => s + m.sets, 0) / 1e6;
  const tiles: [string, ReactNode, string][] = [
    ["Held for winners", usd(held, 0), "test dollars locked in open pools, one per winning ticket"],
    ["Open markets", String(live.stats?.open ?? live.open.length), "price ladders and volatility strikes"],
    ["Settled by the realm", String(live.stats ? live.stats.markets - live.stats.open : 0), "markets, each with a receipt"],
    ["Prices in the log", live.kept.toLocaleString("en-US"), "kept after the realm's checks"],
    ["Players", String(live.stats?.players ?? 0), "addresses that have traded"],
    ["Volume", usd((live.stats?.volume ?? 0) / 1e6, 0), "traded so far"],
  ];
  return (
    <section id="proof" data-tone="light" className="mx-auto max-w-6xl scroll-mt-24 px-5 pb-10 pt-24 md:pt-32">
      <Heading kicker="Live from the realm" light>
        Every promise, on-chain and readable. Check it yourself.
      </Heading>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {tiles.map(([k, v, sub], i) => (
          <Reveal key={k} delay={(i % 3) * 90}>
            <div className="rounded-[22px] bg-white p-5" style={{ color: INK }}>
              <div className="text-sm text-[#6a7a8c]">{k}</div>
              <div className="font-display mt-1 text-4xl font-semibold">{v}</div>
              <div className="mt-1 text-xs text-[#6a7a8c]">{sub}</div>
            </div>
          </Reveal>
        ))}
      </div>
      <Reveal className="mt-6">
        <div className="flex flex-wrap justify-center gap-3 text-sm">
          {[
            ["The realm on gnoweb", realmUrl()],
            ["The price log", feedUrl()],
            ["How settlement works", realmUrl("how")],
          ].map(([label, href]) => (
            <a key={label} href={href} target="_blank" rel="noreferrer" className="rounded-full border border-[#c9d3e2] bg-white px-4 py-2 hover:border-[#8a9ab0]" style={{ color: INK }}>
              {label} ↗
            </a>
          ))}
          <button onClick={() => onOpenApp("receipts")} className="rounded-full px-4 py-2 text-white" style={{ background: INK }}>
            Verify a receipt
          </button>
        </div>
      </Reveal>
    </section>
  );
}

// ---------------------------------------------------------------- objections

const FAQ: [string, string][] = [
  ["Isn't this just another prediction market?", "Most prediction markets ask about events and settle by a vote, a bond game or an AI. Closeline only asks about prices, so the answer is a number: the realm averages the logged prices and compares them with the level. No one argues about it."],
  ["Who decides the result?", "Nobody. Ninety seconds after the window closes, anyone can call Settle. The realm applies rule v4 to prices it already holds, pays every holder in the same transaction and stores a receipt with a SHA-256 fingerprint."],
  ["GNOT's book is thin. Can someone push the price?", "One trade can move the last price, so Closeline doesn't use it. GNOT settles on the mid of the best bid and ask, averaged over the last 30 minutes, and the log refuses prices with a wide band."],
  ["What if the price feed goes down?", "If the prices in the window have a gap over 2 minutes, the next full window counts instead. If four in a row have gaps, every ticket pays 50¢. The realm does this on its own."],
  ["Why test dollars and not GNOT?", "A ticket pays $1 whatever GNOT does, so it is priced in dollars. GNOT pays the fees and the storage on Gno.land. On mainnet the same realm can settle in a stablecoin."],
  ["What is still trusted?", "The reporter chooses which prices to post. It cannot change or back-fill one once posted, each names its source, and Verify compares the average with Kraken. Next: several reporters, with the realm taking the median."],
];

export function Objections() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section id="faq" data-tone="light" className="mx-auto max-w-4xl scroll-mt-24 px-5 pb-10 pt-24 md:pt-32">
      <Heading kicker="What this is not" light>
        The objections we expect, answered first.
      </Heading>
      <div className="divide-y divide-[#d5ddea] rounded-[24px] bg-white" style={{ color: INK }}>
        {FAQ.map(([q, a], i) => (
          <div key={q}>
            <button onClick={() => setOpen(open === i ? null : i)} className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left">
              <span className="font-display text-lg font-semibold">“{q}”</span>
              <span className="text-2xl text-[#6a7a8c]">{open === i ? "−" : "+"}</span>
            </button>
            {open === i && <p className="px-6 pb-5 text-[15px] text-[#4a5a6c]">{a}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- sources

export function Sources() {
  const list = useMemo(() => Object.values(SRC), []);
  return (
    <section data-tone="dark" className="mx-auto max-w-5xl px-5 pb-6 pt-16">
      <Reveal>
        <div className="rounded-[24px] border border-white/10 bg-[#131c22] p-6">
          <div className="font-display text-xl font-semibold text-white">Every figure has a date and a source.</div>
          <p className="mt-1 text-sm text-[#a9b8c4]">Fixed figures were checked on {AS_OF}; the rest are read live. The story above is an illustration, not a forecast.</p>
          <ul className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
            {list.map((s) => (
              <li key={s.url}>
                <a className="text-[#cfe0ff] underline underline-offset-2" href={s.url} target="_blank" rel="noreferrer">
                  {s.name}
                </a>
              </li>
            ))}
          </ul>
        </div>
      </Reveal>
    </section>
  );
}

