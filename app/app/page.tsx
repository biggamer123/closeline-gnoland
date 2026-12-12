"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import * as amm from "@closeline/shared/amm";
import { useBurnerWallet } from "@/lib/useBurnerWallet";
import { fetchTickets, groupRounds, type Ticket } from "@/lib/markets";
import { explainTx, fetchQuote, quoteArgs } from "@/lib/burner";
import { CHAIN_ID, market as fetchMarket, onBackupRpc, positions as fetchPositions, realmUrl, rpcInUse, subscribeRpc, txUrl, type PositionJSON } from "@/lib/gno";
import { AssetBadge } from "./components/AssetBadge";
import { BigChart } from "./components/BigChart";
import { CATEGORIES, categoryOf, countdown, shortDeadline, type Category } from "@/lib/ui";
import { LaunchPanel } from "./components/LaunchPanel";
import { ProtectPanel } from "./components/ProtectPanel";
import { VolatilityPanel } from "./components/VolatilityPanel";
import { LeaderboardPanel } from "./components/LeaderboardPanel";
import { ReceiptsPanel } from "./components/ReceiptsPanel";
import { MoreToDo, TabBar, type View } from "./components/AppTabs";
import { ModelVsPool } from "./components/ModelVsPool";
import { LiveQuote } from "./components/LiveQuote";
import { Intro } from "./components/Intro";
import { MAX_TRADE_USD, dayMove, settlementRule, volPeriod, volRule } from "@/lib/pricing";

type Side = "above" | "below";
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const cents = (x: number) => `${Math.round(x * 100)}¢`;
const nowS = () => Math.floor(Date.now() / 1000);
const ammSide = (s: Side) => (s === "above" ? "yes" : "no");

/** "BTC ≥ 95,000" or "BTC swings ≥ 3.7%/day". */
const shortName = (t: Ticket) => (t.kind === "vol" ? `${t.short} swings ≥ ${dayMove(t.strikePct)}/day` : `${t.short} ≥ ${t.level}`);

export default function TradePage() {
  const wallet = useBurnerWallet({ storageKey: "closeline-gno-burner" });
  const backupRpc = useSyncExternalStore(subscribeRpc, onBackupRpc, () => false);
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [roundKey, setRoundKey] = useState<string | null>(null);
  const [levelIdx, setLevelIdx] = useState(0);
  const [side, setSide] = useState<Side>("above");
  const [amount, setAmount] = useState("5");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string; tx?: string } | null>(null);
  const [holdings, setHoldings] = useState<Map<number, PositionJSON>>(new Map());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [view, setView] = useState<View>("trade");

  const openApp = useCallback((v?: View) => {
    if (v) setView(v);
    try {
      localStorage.setItem("closeline:introSeen", "1");
    } catch {}
    requestAnimationFrame(() => document.getElementById("app")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, []);
  // Every visit opens at the top of the intro, including returning visitors and reloads
  // (the browser would otherwise restore the last scroll position). A link with a #hash
  // still goes to that section.
  useEffect(() => {
    try {
      if ("scrollRestoration" in history) history.scrollRestoration = "manual";
      if (!window.location.hash) window.scrollTo(0, 0);
    } catch {}
  }, []);
  const [hintsOff, setHintsOff] = useState(true);
  useEffect(() => {
    try {
      setHintsOff(localStorage.getItem("closeline:hints") === "off");
    } catch {}
  }, []);
  const keepLevel = useRef(false);

  const load = useCallback(async () => {
    try {
      // A slow or stalled testnet RPC can hang a request; give up after 20 s and say why.
      setTickets(await Promise.race([fetchTickets(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the testnet RPC did not answer within 20 seconds")), 20_000))]));
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loadHoldings = useCallback(async () => {
    if (!wallet.address) return;
    try {
      const rows = await fetchPositions(wallet.address);
      setHoldings(new Map(rows.map((r) => [r.id, r])));
    } catch {}
  }, [wallet.address]);

  useEffect(() => {
    load();
    const id = setInterval(() => {
      if (!document.hidden) load();
    }, 30_000);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    loadHoldings();
  }, [loadHoldings, tickets]);

  const rounds = useMemo(() => groupRounds(tickets ?? []), [tickets]);
  const openRounds = rounds.filter((r) => r.tickets.some((t) => t.secondsLeft > 0 && !t.resolved));
  const round = openRounds.find((r) => r.key === roundKey) ?? openRounds.find((r) => r.kind === "above") ?? openRounds[0] ?? null;
  const levels = round?.tickets ?? [];
  const ticket = levels[Math.min(levelIdx, levels.length - 1)];

  useEffect(() => {
    if (!focusKey || !tickets) return;
    const t = tickets.find((x) => x.key === focusKey);
    if (!t) return;
    const r = groupRounds(tickets).find((g) => g.tickets.some((x) => x.key === focusKey));
    if (!r) return;
    keepLevel.current = true;
    setRoundKey(r.key);
    setLevelIdx(r.tickets.findIndex((x) => x.key === focusKey));
    setFocusKey(null);
  }, [focusKey, tickets]);

  useEffect(() => {
    if (!round) return;
    if (keepLevel.current) {
      keepLevel.current = false;
      return;
    }
    const i = round.tickets.reduce((best, t, j) => (Math.abs(t.chanceAbove - 0.5) < Math.abs(round.tickets[best].chanceAbove - 0.5) ? j : best), 0);
    setLevelIdx(i);
  }, [round?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const amountNum = Number(amount);
  const overCap = amountNum > MAX_TRADE_USD;
  const quote = useMemo(() => {
    if (!ticket || !(amountNum > 0) || amountNum > MAX_TRADE_USD || ticket.secondsLeft <= 0) return null;
    try {
      return amm.quoteBuy(ticket.m, ammSide(side), Math.floor(amountNum * 1e6), nowS() + 5);
    } catch {
      return null;
    }
  }, [ticket, side, amountNum]);

  async function buy() {
    if (!wallet.wallet || !ticket || !quote) return;
    setBusy(true);
    setNotice(null);
    try {
      const fresh = await fetchMarket(ticket.id);
      const units = Math.floor(amountNum * 1e6);
      const q = amm.quoteBuy(fresh, ammSide(side), units, nowS() + 5);
      const before = side === "above" ? amm.chance(fresh, nowS()) : 1 - amm.chance(fresh, nowS());
      const signed = await fetchQuote(ticket.assetId);
      const res = await wallet.call("Buy", [ticket.id, ammSide(side), units, amm.minOut(q, 100), ...quoteArgs(signed)]);
      const after = side === "above" ? q.chanceAfter : 1 - q.chanceAfter;
      setNotice({ kind: "ok", text: `Bought ${(Number(res.value) / 1e6 || q.out / 1e6).toFixed(2)} tickets. Your trade moved the chance from ${pct(before)} to ${pct(after)}.`, tx: res.hash });
      wallet.refresh();
      await load();
    } catch (e) {
      setNotice({ kind: "err", text: explainTx(e) });
    } finally {
      setBusy(false);
    }
  }

  /** Sell tickets back to the pool at today's price. */
  async function cashOut(t: Ticket, s: Side, raw: number) {
    if (!wallet.wallet) return;
    setBusy(true);
    setNotice(null);
    try {
      const fresh = await fetchMarket(t.id);
      const q = amm.quoteSell(fresh, ammSide(s), raw, nowS() + 5);
      const signed = await fetchQuote(t.assetId);
      const res = await wallet.call("Sell", [t.id, ammSide(s), raw, amm.minOut(q, 100), ...quoteArgs(signed)]);
      setNotice({ kind: "ok", text: `Cashed out ${(raw / 1e6).toFixed(2)} tickets for $${(Number(res.value) / 1e6 || q.out / 1e6).toFixed(2)}.`, tx: res.hash });
      wallet.refresh();
      await load();
    } catch (e) {
      setNotice({ kind: "err", text: explainTx(e) });
    } finally {
      setBusy(false);
    }
  }

  const byId = useMemo(() => new Map((tickets ?? []).map((t) => [t.id, t])), [tickets]);
  const myTickets = [...holdings.values()].flatMap((p) => {
    const t = byId.get(p.id);
    if (!t) return [];
    const rows: { t: Ticket; side: Side; qty: number; raw: number; payout: number }[] = [];
    if (p.yes > 0) rows.push({ t, side: "above", qty: p.yes / 1e6, raw: p.yes, payout: p.payout });
    if (p.no > 0) rows.push({ t, side: "below", qty: p.no / 1e6, raw: p.no, payout: p.payout });
    return rows;
  });

  const price = ticket ? (side === "above" ? ticket.chanceAbove : 1 - ticket.chanceAbove) : 0;

  const [category, setCategory] = useState<Category>("All");
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const secsLeft = (t: Ticket) => (now ? t.endTs - now / 1000 : t.secondsLeft);
  const inCategory = (assetId: string) => category === "All" || (category === "GNOT" ? assetId === "GNOT" : categoryOf(assetId) === category);
  const live = (tickets ?? []).filter((t) => !t.resolved && secsLeft(t) > 0 && inCategory(t.assetId));
  const trending = [...live].sort((a, b) => b.m.trades - a.m.trades || Math.abs(a.chanceAbove - 0.5) - Math.abs(b.chanceAbove - 0.5)).slice(0, 7);
  const closingSoon = openRounds
    .filter((r) => inCategory(r.assetId))
    .map((r) => ({ r, atm: r.tickets.filter((t) => !t.resolved && secsLeft(t) > 0).reduce<Ticket | null>((best, t) => (!best || Math.abs(t.chanceAbove - 0.5) < Math.abs(best.chanceAbove - 0.5) ? t : best), null) }))
    .filter((x) => x.atm)
    .sort((a, b) => a.atm!.endTs - b.atm!.endTs)
    .slice(0, 6);
  useEffect(() => {
    if (round && !inCategory(round.assetId)) {
      const first = openRounds.find((r) => inCategory(r.assetId));
      if (first) setRoundKey(first.key);
    }
  }, [category]); // eslint-disable-line react-hooks/exhaustive-deps

  const autoFeatured = useRef(false);
  useEffect(() => {
    if (autoFeatured.current || !trending.length) return;
    autoFeatured.current = true;
    // GNOT is the headline: start on its market closest to even odds, if one is open.
    const gnot = live.filter((t) => t.assetId === "GNOT" && t.kind === "above").sort((a, b) => Math.abs(a.chanceAbove - 0.5) - Math.abs(b.chanceAbove - 0.5))[0];
    setFocusKey((gnot ?? trending[0]).key);
  }, [trending.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (t: Ticket, s?: Side) => {
    setFocusKey(t.key);
    if (s) setSide(s);
    setView("trade");
    document.getElementById("app")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const isVol = ticket?.kind === "vol";
  const yesLabel = ticket ? (isVol ? `Swings ≥ ${dayMove(ticket.strikePct)} a day` : `At or above ${ticket.level}`) : "";
  const noLabel = ticket ? (isVol ? `Calmer than ${dayMove(ticket.strikePct)} a day` : `Below ${ticket.level}`) : "";

  return (
    <div className="min-h-screen">
      <Intro
        onOpenApp={openApp}
        onPick={(id, s) => {
          setFocusKey(id);
          setSide(s);
          setView("trade");
          requestAnimationFrame(() => document.getElementById("app")?.scrollIntoView({ behavior: "smooth", block: "start" }));
        }}
      />
      <header id="app" className="sticky top-0 z-10 border-b border-line bg-background/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-5 py-3">
          <button onClick={() => setView("trade")} className="flex items-center gap-2" aria-label="Closeline home">
            <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
              <rect width="28" height="28" rx="8" fill="#1a252d" />
              <path d="M5 18 L11 12 L15 15 L23 7" fill="none" stroke="#4d8dff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              <line x1="5" y1="21.5" x2="23" y2="21.5" stroke="#ff5c63" strokeWidth="2" strokeLinecap="round" strokeDasharray="2 3" />
            </svg>
            <span className="font-display text-xl font-semibold">closeline</span>
          </button>
          <TabBar view={view} onPick={setView} wide />
          <div className="ml-auto flex items-center gap-2">
            <span
              className={`hidden shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs md:flex ${backupRpc ? "border-amber-400/40 text-amber-200" : "border-up/40 text-up"}`}
              title={
                backupRpc
                  ? `Gno.land testnet: test money only. Gno's official RPC isn't answering, so this page is using a community RPC for the same chain (${rpcInUse()}). Every trade still lands on ${CHAIN_ID}.`
                  : "Gno.land testnet: test money only"
              }
            >
              <span className={`h-1.5 w-1.5 rounded-full ${backupRpc ? "bg-amber-300" : "bg-up"}`} />
              {CHAIN_ID === "onyx-1" ? "Onyx testnet" : CHAIN_ID}
              {backupRpc && " · backup RPC"}
            </span>
            <span className="shrink-0 rounded-full border border-line px-3 py-1.5 text-sm" title={wallet.address ?? undefined}>
              {wallet.status === "ready" && wallet.balances ? (
                <>
                  <span className="font-display font-semibold">${wallet.balances.dollars.toFixed(2)}</span> <span className="text-muted">test dollars</span>
                </>
              ) : wallet.status === "funding" ? (
                "Getting test money…"
              ) : wallet.status === "error" ? (
                <span title={wallet.error ?? undefined}>No test money yet</span>
              ) : (
                "Loading wallet…"
              )}
            </span>
            <span className="hidden rounded-full bg-surface-2 px-3 py-1.5 font-mono text-xs text-muted sm:inline xl:hidden">
              {wallet.address ? `${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}` : "…"}
            </span>
          </div>
        </div>
        <TabBar view={view} onPick={setView} />
      </header>

      <main className="mx-auto max-w-6xl px-5 py-6">
        {notice && (
          <div className={`mb-5 rounded-xl border px-4 py-3 text-sm ${notice.kind === "ok" ? "border-up/40 bg-up/10 text-up" : "border-no/40 bg-no/10 text-no"}`}>
            {notice.text}{" "}
            {notice.tx && (
              <a className="underline" href={txUrl(notice.tx)} target="_blank" rel="noreferrer">
                View transaction
              </a>
            )}
          </div>
        )}
        {wallet.status === "error" && wallet.error && <p className="mb-4 text-sm text-amber-400">{wallet.error}</p>}

        {view === "trade" && !hintsOff && (
          <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl border border-line bg-surface p-4 text-sm">
            <span className="font-display text-base font-semibold">New here?</span>
            {["Pick a market and a price level", "Tap Yes or No: the price is the chance", "Spend some test dollars (they're free)", "Right at the deadline? Each ticket pays $1, paid automatically"].map((t, i) => (
              <span key={t} className="flex items-center gap-2 text-muted">
                <span className="font-display flex h-6 w-6 items-center justify-center rounded-full bg-yes text-xs font-semibold text-white">{i + 1}</span>
                {t}
              </span>
            ))}
            <button
              onClick={() => {
                setHintsOff(true);
                try {
                  localStorage.setItem("closeline:hints", "off");
                } catch {}
              }}
              className="ml-auto rounded-full border border-line px-3 py-1 text-xs text-muted hover:text-foreground"
            >
              Got it
            </button>
          </div>
        )}

        {view === "trade" && (
          <>
            <MoreToDo onPick={setView} />
            <div className="mb-5 flex gap-1 overflow-x-auto">
              {CATEGORIES.map((c) => (
                <button key={c} onClick={() => setCategory(c)} className={`font-display rounded-full px-4 py-1.5 text-[15px] ${category === c ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`}>
                  {c}
                </button>
              ))}
            </div>

            {loadError && (
              <div className="mb-4 rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-200" role="status">
                ⚠ Gno.land&apos;s testnet (Onyx) isn&apos;t answering right now, so markets can&apos;t load. Nothing is lost: positions and settlement live on-chain, and this page retries every 30
                seconds.{" "}
                <a className="underline" href="https://status.gno.land" target="_blank" rel="noreferrer">
                  Network status
                </a>
                <span className="mt-1 block text-xs opacity-70">Details: {loadError}</span>
              </div>
            )}
            {!tickets && !loadError && <p className="text-sm text-muted">Loading markets from Gno.land…</p>}
            {tickets && live.length === 0 && <p className="text-sm text-muted">No open markets in this category right now.</p>}

            {round && ticket && inCategory(round.assetId) && (
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
                <section className="min-w-0 rounded-3xl border border-line bg-surface p-5 sm:p-6">
                  <div className="mb-4 flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <AssetBadge assetId={round.assetId} size={44} />
                      <div>
                        <h1 className="font-display text-2xl font-semibold leading-tight sm:text-[28px]">
                          {isVol ? `${round.assetName} swings ${side === "above" ? "at least" : "less than"} ${dayMove(ticket.strikePct)} a day?` : `${round.assetName} ${side === "above" ? "at or above" : "below"} ${ticket.level}?`}
                        </h1>
                        <p className="text-sm text-muted">
                          {isVol ? `Volatility · ${volPeriod(ticket.m.start, ticket.deadline)}` : `${categoryOf(round.assetId)} · ends ${round.deadlineLabel}`}
                        </p>
                      </div>
                    </div>
                    <MarketStatus t={ticket} secsLeft={secsLeft(ticket)} />
                  </div>

                  <div className="scroll-thin mb-5 flex gap-2 overflow-x-auto pb-1">
                    {levels.map((t, i) => (
                      <button key={t.key} onClick={() => setLevelIdx(i)} className={`shrink-0 rounded-xl border px-3 py-1.5 text-left ${i === levelIdx ? "border-yes bg-yes/10" : "border-line hover:border-muted"}`}>
                        <div className="font-mono text-sm">{t.kind === "vol" ? `${dayMove(t.strikePct)}/day` : t.level}</div>
                        <div className="text-[11px] text-muted">
                          {(t.chanceAbove * 100).toFixed(0)}% {t.kind === "vol" ? "yes" : "above"}
                        </div>
                      </button>
                    ))}
                  </div>

                  <div className="grid gap-6 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
                    <div>
                      {(
                        [
                          ["above", yesLabel, "Yes", ticket.chanceAbove, "yes"],
                          ["below", noLabel, "No", 1 - ticket.chanceAbove, "no"],
                        ] as const
                      ).map(([s, label, tag, p, color]) => (
                        <div key={s} className="flex items-center justify-between border-b border-line py-3 last:border-b-0">
                          <div>
                            <div className="font-display text-lg">{label}</div>
                            <div className="text-xs text-muted">
                              {tag} pays $1 · {(p * 100).toFixed(1)}% chance
                            </div>
                          </div>
                          <button
                            onClick={() => setSide(s)}
                            className={`font-display min-w-[84px] rounded-full border-2 px-4 py-2 text-lg font-semibold ${
                              color === "yes" ? (side === s ? "border-yes bg-yes text-white" : "border-yes text-yes hover:bg-yes/10") : side === s ? "border-no bg-no text-white" : "border-no text-no hover:bg-no/10"
                            }`}
                          >
                            {cents(p)}
                          </button>
                        </div>
                      ))}

                      {!ticket.resolved && ticket.secondsLeft > 0 && <LiveQuote assetId={ticket.assetId} />}
                      {!ticket.resolved && ticket.secondsLeft > 0 && !isVol && <ModelVsPool assetId={ticket.assetId} level={ticket.level} deadline={ticket.deadline} poolChance={ticket.chanceAbove} />}
                      {isVol && (
                        <p className="mt-3 text-xs text-muted">
                          Up or down both count: every hourly move adds to the swing, so it can end where it started and still settle YES. {round.assetName} is expected to move about{" "}
                          {dayMove(ticket.m.sigmaBps / 100)} a day ({ticket.m.sigmaSource}). In options terms this line is {ticket.strikePct}% a year (realized volatility). Opened at{" "}
                          {(ticket.m.openChanceBps / 100).toFixed(1)}%.
                        </p>
                      )}

                      <div className="mt-4 rounded-2xl bg-surface-2 p-4">
                        <div className="mb-2 flex items-center gap-2">
                          <span className="text-sm text-muted">Spend</span>
                          <div className="flex items-center rounded-lg border border-line bg-background px-2">
                            <span className="text-muted">$</span>
                            <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} className="w-20 bg-transparent px-1 py-1.5 font-mono outline-none" inputMode="decimal" aria-label="Amount in dollars" />
                          </div>
                          {[5, 10, 25].map((v) => (
                            <button key={v} onClick={() => setAmount(String(v))} className="rounded-md border border-line px-2 py-1 text-xs text-muted hover:text-foreground">
                              ${v}
                            </button>
                          ))}
                        </div>
                        <button
                          onClick={buy}
                          disabled={busy || !quote || wallet.status !== "ready"}
                          className={`font-display w-full rounded-xl py-3 text-base font-semibold text-white disabled:opacity-40 ${side === "above" ? "bg-yes" : "bg-no"}`}
                        >
                          {busy ? "Working…" : `Buy ${side === "above" ? "Yes" : "No"} at ${cents(price)}`}
                        </button>
                        {overCap && <p className="mt-2 text-xs text-amber-400">One trade can be at most ${MAX_TRADE_USD}, so a single trade can&apos;t push a small pool too far.</p>}
                        {quote && (
                          <p className="mt-2 text-xs text-muted">
                            About {(quote.out / 1e6).toFixed(2)} tickets at {cents((amountNum * 1e6) / quote.out)} each (2% fee included). Pays ${(quote.out / 1e6).toFixed(2)} if right. Most you can lose: ${amountNum.toFixed(2)}.
                          </p>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="mb-2 flex gap-4 text-sm">
                        <span className="flex items-center gap-1.5">
                          <span className="h-2 w-2 rounded-full bg-yes" />
                          Yes {(ticket.chanceAbove * 100).toFixed(1)}%
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="h-2 w-2 rounded-full bg-no" />
                          No {((1 - ticket.chanceAbove) * 100).toFixed(1)}%
                        </span>
                      </div>
                      <BigChart marketPda={ticket.key} chanceNow={ticket.chanceAbove} />
                      <div className="mt-3 flex gap-5 text-sm text-muted">
                        <span>{ticket.m.trades ? `${ticket.m.trades} trades` : "No trades yet"}</span>
                        {ticket.m.volume > 0 && <span>${(ticket.m.volume / 1e6).toFixed(0)} volume</span>}
                        <span>${(ticket.m.sets / 1e6).toFixed(0)} held for winners</span>
                      </div>
                    </div>
                  </div>

                  <details className="mt-5 border-t border-line pt-4 text-sm text-muted">
                    <summary className="cursor-pointer select-none text-foreground">Rules and settlement</summary>
                    <p className="mt-2">{isVol ? volRule(ticket.assetId, ticket.strikePct, ticket.m.start, ticket.deadline, ticket.endTs) : settlementRule(ticket.assetId, ticket.level, ticket.endTs * 1000, ticket.deadlineLabel, ticket.m.windowSecs).text}</p>
                    <p className="mt-1">
                      This market on gnoweb:{" "}
                      <a className="underline" href={realmUrl(`m/${ticket.id}`)} target="_blank" rel="noreferrer">
                        market #{ticket.id}
                      </a>
                      .
                    </p>
                  </details>
                </section>

                <aside className="rounded-3xl border border-line bg-surface p-3">
                  <h2 className="font-display px-3 pb-2 pt-2 text-lg font-semibold">Trending</h2>
                  <ol>
                    {trending.map((t, i) => (
                      <li key={t.key}>
                        <button onClick={() => pick(t)} className={`flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left ${t.key === ticket.key ? "bg-surface-2" : "hover:bg-surface-2/60"}`}>
                          <span className="w-4 text-sm text-muted">{i + 1}</span>
                          <AssetBadge assetId={t.assetId} size={30} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{shortName(t)}</span>
                            <span className="block truncate text-xs text-muted">
                              {shortDeadline(t.deadlineLabel)} · {t.m.trades ? `${t.m.trades} trades` : "new"}
                            </span>
                          </span>
                          <span className="font-display text-xl font-semibold">{Math.round(t.chanceAbove * 100)}%</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                </aside>
              </div>
            )}

            {closingSoon.length > 0 && (
              <section className="mt-10">
                <h2 className="font-display mb-4 text-2xl font-semibold">Closing soon</h2>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {closingSoon.map(({ r, atm }) => (
                    <div key={r.key} className="rounded-3xl border border-line bg-surface p-5">
                      <div className="mb-4 flex items-center gap-3">
                        <AssetBadge assetId={r.assetId} />
                        <div className="min-w-0 flex-1">
                          <div className="font-display truncate text-lg font-semibold">{r.kind === "vol" ? `${r.short} volatility` : r.short}</div>
                          <div className="text-xs text-muted">{r.kind === "vol" ? volPeriod(atm!.m.start, atm!.deadline).replace(/ · .*→ /, " · to ") : `ends ${shortDeadline(r.deadlineLabel)}`}</div>
                        </div>
                        <span className="text-sm text-up">{countdown(secsLeft(atm!))}</span>
                      </div>
                      <div className="mb-3 text-sm text-muted">
                        {r.kind === "vol" ? (
                          <>
                            Swings at least <span className="font-mono text-foreground">{dayMove(atm!.strikePct)}</span> a day?
                            <span className="mt-0.5 block text-xs">Up or down both count · usually about {dayMove(atm!.m.sigmaBps / 100)} a day</span>
                          </>
                        ) : (
                          <>
                            Ends at or above <span className="font-mono text-foreground">{atm!.level}</span>?
                          </>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button onClick={() => pick(atm!, "above")} className="rounded-xl bg-yes/15 py-2.5 text-yes hover:bg-yes/25">
                          <span className="font-display font-semibold">Yes {cents(atm!.chanceAbove)}</span>
                        </button>
                        <button onClick={() => pick(atm!, "below")} className="rounded-xl bg-no/15 py-2.5 text-no hover:bg-no/25">
                          <span className="font-display font-semibold">No {cents(1 - atm!.chanceAbove)}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {view === "vol" && tickets && (
          <div className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
            <VolatilityPanel
              tickets={tickets}
              call={wallet.wallet ? wallet.call : null}
              reload={async () => {
                wallet.refresh();
                await load();
              }}
              onNotice={setNotice}
              onPick={pick}
            />
          </div>
        )}

        {view === "receipts" && (
          <div className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
            <ReceiptsPanel />
          </div>
        )}

        {view === "leaders" && (
          <div className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
            <LeaderboardPanel me={wallet.address} />
          </div>
        )}

        {view === "protect" && tickets && (
          <div className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
            <ProtectPanel
              tickets={tickets}
              call={wallet.wallet ? wallet.call : null}
              reload={async () => {
                wallet.refresh();
                await load();
              }}
              onNotice={setNotice}
            />
          </div>
        )}

        {view === "launch" && (
          <div className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
            <LaunchPanel
              onLaunched={async (id, name, status, launchSide) => {
                setSide(launchSide);
                setView("trade");
                setNotice({ kind: "ok", text: status === "exists" ? `"${name}" already exists, so here it is.` : `Your market is live: "${name}". Buy the first tickets.` });
                await load();
                setFocusKey(id);
                document.getElementById("app")?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            />
          </div>
        )}

        <section className="mt-10">
          <h2 className="font-display mb-4 text-2xl font-semibold">Your tickets</h2>
          {myTickets.length === 0 && <p className="text-sm text-muted">None yet. Pick a market above and buy your first tickets.</p>}
          <div className="divide-y divide-line overflow-hidden rounded-3xl border border-line bg-surface">
            {myTickets.map(({ t, side: s, qty, raw, payout }) => {
              const won = t.resolved && ((s === "above" && t.winner === "yes") || (s === "below" && t.winner === "no"));
              const value = t.resolved ? (t.winner === "void" ? qty / 2 : won ? qty : 0) : qty * (s === "above" ? t.chanceAbove : 1 - t.chanceAbove);
              return (
                <div key={`${t.key}-${s}`} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <AssetBadge assetId={t.assetId} size={30} />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      {qty.toFixed(2)} × {t.kind === "vol" ? `${t.short} swings ${s === "above" ? "≥" : "<"} ${dayMove(t.strikePct)}/day` : `${t.short} ${s === "above" ? "≥" : "<"} ${t.level}`}
                    </div>
                    <div className="text-xs text-muted">{t.deadlineLabel}</div>
                  </div>
                  <span className="font-display text-lg font-semibold">${value.toFixed(2)}</span>
                  {t.resolved && <span className="text-xs text-muted">{t.winner === "void" ? "void: paid 50¢ a ticket" : won ? `won · paid automatically${payout ? ` ($${(payout / 1e6).toFixed(2)})` : ""}` : "lost"}</span>}
                  {t.resolved && t.m.receipt > 0 && (
                    <a className="text-xs text-muted underline" href={realmUrl(`r/${t.m.receipt}`)} target="_blank" rel="noreferrer">
                      receipt #{t.m.receipt}
                    </a>
                  )}
                  {won && (
                    <a
                      className="rounded-full border border-line px-3 py-1 text-xs"
                      target="_blank"
                      rel="noreferrer"
                      href={`https://x.com/intent/post?text=${encodeURIComponent(`I called ${shortName(t)} on Closeline (on @_gnoland) and it paid $1 a ticket, settled by the realm itself: ${typeof window !== "undefined" ? window.location.origin : ""}`)}`}
                    >
                      Share
                    </a>
                  )}
                  {!t.resolved && secsLeft(t) > 0 && (
                    <button onClick={() => cashOut(t, s, raw)} disabled={busy} className="rounded-full border border-line px-3 py-1 text-xs hover:border-muted">
                      Cash out
                    </button>
                  )}
                  {!t.resolved && secsLeft(t) <= 0 && <span className="text-xs text-muted">settling</span>}
                </div>
              );
            })}
          </div>
        </section>

        <footer className="mt-12 border-t border-line pt-4 text-xs text-muted">
          Unaudited hackathon prototype on the Gno.land testnet (onyx-1), using test money only. Markets, pools, settlement and receipts live in the{" "}
          <a className="underline" href={realmUrl()} target="_blank" rel="noreferrer">
            Closeline realm
          </a>
          ; prices come from Pyth, Kraken, Jupiter and Nasdaq through a public price log. ·{" "}
          <button className="underline" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>
            What is Closeline? See the intro
          </button>
        </footer>
      </main>
    </div>
  );
}


/** A market's state in words and colour: open, trading stopped (settling), settled or void. */
function MarketStatus({ t, secsLeft }: { t: Ticket; secsLeft: number }) {
  const [label, tone] = t.resolved
    ? t.winner === "void"
      ? ["Void · every ticket paid 50¢", "text-amber-300 border-amber-400/40"]
      : [`Settled · ${t.winner === "yes" ? "YES" : "NO"} won`, "text-muted border-line"]
    : secsLeft > 0
      ? [`Open · trading stops in ${countdown(secsLeft)}`, "text-up border-up/40"]
      : ["Trading stopped · settling after the window", "text-amber-300 border-amber-400/40"];
  return (
    <span className={`flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${tone}`} role="status">
      <span aria-hidden="true">{t.resolved ? "✓" : secsLeft > 0 ? "●" : "◷"}</span>
      {label}
    </span>
  );
}
