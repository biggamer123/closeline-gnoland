"use client";

import { useEffect, useMemo, useState } from "react";
import * as amm from "@closeline/shared/amm";
import type { Ticket } from "@/lib/markets";
import { fetchQuote, quoteArgs, type CallResult } from "@/lib/burner";
import { latestPrices } from "@/lib/gno";
import { MAX_TRADE_USD, bigMove, dayMove, staysCalm, typicalMove, volPeriod, volRule, yearsBetween } from "@/lib/pricing";
import { AssetBadge } from "./AssetBadge";

type Style = "big" | "calm";
type Notice = { kind: "ok" | "err"; text: string; tx?: string };
const chip = (on: boolean) => `rounded-full border px-3 py-1 text-sm ${on ? "border-yes bg-yes/10 text-foreground" : "border-line text-muted hover:text-foreground"}`;
const cents = (x: number) => `${Math.round(x * 100)}¢`;
const nowS = () => Math.floor(Date.now() / 1000);

/**
 * Bets on how much a price moves, not which way.
 *   Big move    YES on a level above today's price + NO on a level below: pays if the price
 *               ends outside the range, either way. Like buying a strangle.
 *   Stays calm  YES on the lower level + NO on the upper: pays $2 a pair inside the range and
 *               $1 outside. Like selling one.
 *   Volatility markets settle on realized volatility itself, measured hour by hour.
 */
export function VolatilityPanel({
  tickets,
  call,
  reload,
  onNotice,
  onPick,
}: {
  tickets: Ticket[];
  call: ((fn: string, args: (string | number)[], gasWanted?: number) => Promise<CallResult>) | null;
  reload: () => Promise<void>;
  onNotice: (n: Notice) => void;
  onPick: (t: Ticket, side: "above" | "below") => void;
}) {
  const priceTickets = useMemo(() => tickets.filter((t) => t.kind === "above" && !t.resolved && t.secondsLeft > 600), [tickets]);
  const volTickets = useMemo(() => tickets.filter((t) => t.kind === "vol" && !t.resolved), [tickets]);
  const assets = useMemo(() => [...new Map(priceTickets.map((t) => [t.assetId, t])).values()], [priceTickets]);
  const [assetId, setAssetId] = useState<string | null>(null);
  const asset = assets.find((a) => a.assetId === assetId) ?? assets[0] ?? null;
  const deadlines = useMemo(() => [...new Set(priceTickets.filter((t) => t.assetId === asset?.assetId).map((t) => t.deadlineLabel))], [priceTickets, asset]);
  const [deadlineLabel, setDeadlineLabel] = useState<string | null>(null);
  const deadline = deadlines.includes(deadlineLabel ?? "") ? deadlineLabel! : (deadlines.at(-1) ?? null);
  const ladder = useMemo(() => priceTickets.filter((t) => t.assetId === asset?.assetId && t.deadlineLabel === deadline).sort((a, b) => a.level - b.level), [priceTickets, asset, deadline]);
  const [style, setStyle] = useState<Style>("big");
  const [width, setWidth] = useState(1);
  const [spend, setSpend] = useState("10");
  const [busy, setBusy] = useState(false);
  const [price, setPrice] = useState<number | null>(null);

  useEffect(() => {
    if (!asset) return;
    let cancelled = false;
    latestPrices()
      .then((l) => !cancelled && setPrice(l[asset.assetId]?.p ? l[asset.assetId].p / 1e8 : null))
      .catch(() => !cancelled && setPrice(null));
    return () => {
      cancelled = true;
    };
  }, [asset?.assetId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The range: the levels nearest today's price ± width × a typical move until the deadline.
  const range = useMemo(() => {
    if (!ladder.length || price == null) return null;
    const t0 = ladder[0];
    const sigma = t0.m.sigmaBps / 10_000 || 0.5;
    const move = typicalMove({ sigma, years: yearsBetween(Date.now(), t0.deadline * 1000) });
    const nearest = (target: number, pred: (t: Ticket) => boolean) =>
      ladder.filter(pred).reduce<Ticket | null>((best, t) => (!best || Math.abs(Math.log(t.level / target)) < Math.abs(Math.log(best.level / target)) ? t : best), null);
    const lower = nearest(price * (1 - width * move), (t) => t.level < price);
    const upper = nearest(price * (1 + width * move), (t) => t.level > price);
    return lower && upper ? { lower, upper, move } : null;
  }, [ladder, price, width]);

  // Equal numbers of tickets on both legs, as many as the budget buys.
  const plan = useMemo(() => {
    if (!range) return null;
    const budget = Math.round(Number(spend) * 1e6);
    if (!(budget > 0)) return null;
    const at = nowS() + 5;
    const [legA, legB] = style === "big" ? [[range.upper, "yes"], [range.lower, "no"]] as const : [[range.lower, "yes"], [range.upper, "no"]] as const;
    const cost = (n: number) => {
      const a = amm.amountForTickets(legA[0].m, legA[1], n, MAX_TRADE_USD * 1e6, at);
      const b = amm.amountForTickets(legB[0].m, legB[1], n, MAX_TRADE_USD * 1e6, at);
      return a == null || b == null ? null : { a, b, total: a + b };
    };
    let lo = 0;
    let hi = budget * 50;
    for (let i = 0; i < 40; i++) {
      const mid = Math.floor((lo + hi) / 2);
      const c = cost(mid);
      if (c && c.total <= budget) lo = mid;
      else hi = mid;
    }
    const c = lo > 0 ? cost(lo) : null;
    if (!c) return null;
    const pa = { chanceAboveUpper: range.upper.chanceAbove, chanceAboveLower: range.lower.chanceAbove };
    return { tickets: lo, legA, legB, cost: c, model: style === "big" ? bigMove(pa) : staysCalm(pa), at };
  }, [range, spend, style]);

  async function buy() {
    if (!call || !plan) return;
    setBusy(true);
    try {
      const legs = [
        `${plan.legA[0].id}:${plan.legA[1]}:${plan.cost.a}:${amm.minOut(amm.quoteBuy(plan.legA[0].m, plan.legA[1], plan.cost.a, plan.at), 150)}`,
        `${plan.legB[0].id}:${plan.legB[1]}:${plan.cost.b}:${amm.minOut(amm.quoteBuy(plan.legB[0].m, plan.legB[1], plan.cost.b, plan.at), 150)}`,
      ];
      const signed = await fetchQuote(plan.legA[0].assetId);
      const res = await call("BuyBundle", [legs.join(","), style === "big" ? "big-move" : "stays-calm", ...quoteArgs(signed)], 90_000_000);
      onNotice({ kind: "ok", text: `${style === "big" ? "Big move" : "Stays calm"} bought in one transaction: ${(plan.tickets / 1e6).toFixed(2)} tickets on each side for $${(plan.cost.total / 1e6).toFixed(2)}.`, tx: res.hash });
      await reload();
    } catch (e) {
      onNotice({ kind: "err", text: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const volRounds = useMemo(() => {
    const m = new Map<string, Ticket[]>();
    for (const t of volTickets) {
      const k = `${t.assetId}|${t.deadline}|${t.m.start}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(t);
    }
    return [...m.values()].map((ts) => ts.sort((a, b) => a.strikePct - b.strikePct));
  }, [volTickets]);

  const n = plan ? plan.tickets / 1e6 : 0;
  const total = plan ? plan.cost.total / 1e6 : 0;

  return (
    <section className="mb-10">
      <h2 className="font-display text-2xl font-semibold">Bet on how much it moves</h2>
      <p className="mb-5 max-w-3xl text-sm text-muted">
        Not sure which way a price goes, only that it will move a lot (or hardly at all)? These bets pay on the size of the move. They are built from the same $1 tickets, bought in one
        transaction, and each payoff is shown before you buy. Like every ticket, they settle on the average price at the deadline; the most you can lose is what you pay.
      </p>

      {!asset && <p className="text-sm text-muted">No open price markets to build from right now.</p>}
      {asset && (
        <div className="mb-10 rounded-2xl border border-line p-4">
          <div className="mb-3 flex flex-wrap gap-2">
            <button onClick={() => setStyle("big")} className={chip(style === "big")}>
              Big move
            </button>
            <button onClick={() => setStyle("calm")} className={chip(style === "calm")}>
              Stays calm
            </button>
          </div>
          <div className="mb-3 flex flex-wrap gap-2">
            {assets.map((a) => (
              <button key={a.assetId} onClick={() => setAssetId(a.assetId)} className={chip(a.assetId === asset.assetId)}>
                {a.short}
              </button>
            ))}
          </div>
          <div className="mb-3 flex flex-wrap gap-2">
            {deadlines.map((d) => (
              <button key={d} onClick={() => setDeadlineLabel(d)} className={chip(d === deadline)}>
                until {d}
              </button>
            ))}
          </div>
          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">Range</span>
            {[0.5, 1, 1.5].map((w) => (
              <button key={w} onClick={() => setWidth(w)} className={chip(width === w)}>
                ±{w} typical move{w === 1 ? "" : "s"}
              </button>
            ))}
            <span className="ml-3 text-muted">Spend $</span>
            <input value={spend} onChange={(e) => setSpend(e.target.value.replace(/[^\d.]/g, ""))} className="w-20 rounded-lg border border-line bg-transparent px-2 py-1" inputMode="decimal" />
          </div>

          {price == null && <p className="text-sm text-muted">Reading today&apos;s price from the price log…</p>}
          {price != null && !range && <p className="text-sm text-muted">This round has no levels on both sides of today&apos;s price.</p>}
          {range && (
            <div className="text-sm">
              <p className="mb-3">
                {asset.assetName} is at <span className="font-mono">{price?.toPrecision(6)}</span>. A typical move until {deadline} is about {(range.move * 100).toFixed(1)}%. Range:{" "}
                <span className="font-mono">{range.lower.level}</span> to <span className="font-mono">{range.upper.level}</span>.
              </p>
              {plan ? (
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl bg-surface-2 p-3">
                    <div className="text-xs text-muted">You buy</div>
                    <div>
                      {n.toFixed(2)} × YES {plan.legA[1] === "yes" ? "≥" : "<"} {plan.legA[0].level}
                      <br />
                      {n.toFixed(2)} × NO (below {plan.legB[0].level})
                    </div>
                  </div>
                  {style === "big" ? (
                    <>
                      <div className="rounded-xl bg-surface-2 p-3">
                        <div className="text-xs text-muted">Ends outside the range (either way)</div>
                        <div className="font-display text-lg text-up">+${(n - total).toFixed(2)}</div>
                        <div className="text-xs text-muted">pays ${n.toFixed(2)} · pool chance {cents("winChance" in plan.model ? plan.model.winChance : 0)}</div>
                      </div>
                      <div className="rounded-xl bg-surface-2 p-3">
                        <div className="text-xs text-muted">Ends inside it</div>
                        <div className="font-display text-lg text-no">−${total.toFixed(2)}</div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="rounded-xl bg-surface-2 p-3">
                        <div className="text-xs text-muted">Stays inside the range</div>
                        <div className="font-display text-lg text-up">+${(2 * n - total).toFixed(2)}</div>
                        <div className="text-xs text-muted">both legs pay: ${(2 * n).toFixed(2)} · pool chance {cents("insideChance" in plan.model ? plan.model.insideChance : 0)}</div>
                      </div>
                      <div className="rounded-xl bg-surface-2 p-3">
                        <div className="text-xs text-muted">Breaks out of it</div>
                        <div className="font-display text-lg text-no">{n - total >= 0 ? "+" : "−"}${Math.abs(n - total).toFixed(2)}</div>
                        <div className="text-xs text-muted">one leg pays: ${n.toFixed(2)}</div>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <p className="text-muted">Enter an amount the pools can fill (up to ${MAX_TRADE_USD} a leg).</p>
              )}
              <button onClick={buy} disabled={busy || !plan || !call} className="font-display mt-4 rounded-xl bg-yes px-5 py-2.5 font-semibold text-white disabled:opacity-40">
                {busy ? "Working…" : `Buy ${style === "big" ? "Big move" : "Stays calm"} for $${total.toFixed(2)}`}
              </button>
            </div>
          )}
        </div>
      )}

      <h3 className="font-display mb-1 text-xl font-semibold">Volatility markets</h3>
      <p className="mb-4 max-w-3xl text-sm text-muted">
        A ticket on how much the price moves, not which way. Each line is a typical daily move: YES pays $1 if the price swings at least that much on a typical day of the period, counting every hourly move up or down. The realm measures it from one price every hour in the public price log and settles it like any other market.
      </p>
      {volRounds.length === 0 && <p className="text-sm text-muted">No volatility markets are open right now.</p>}
      <div className="grid gap-4 md:grid-cols-2">
        {volRounds.map((ts) => {
          const t0 = ts[0];
          return (
            <div key={t0.key} className="rounded-2xl border border-line p-4">
              <div className="mb-3 flex items-center gap-3">
                <AssetBadge assetId={t0.assetId} size={34} />
                <div>
                  <div className="font-display text-lg font-semibold">How much will {t0.assetName} swing?</div>
                  <div className="text-xs text-muted">{volPeriod(t0.m.start, t0.deadline)}</div>
                  <div className="text-xs text-muted">Usually about {dayMove(t0.m.sigmaBps / 100)} a day</div>
                </div>
              </div>
              {ts.map((t) => (
                <div key={t.key} className="flex items-center justify-between border-t border-line py-2 text-sm">
                  <span>
                    At least {dayMove(t.strikePct)} a day <span className="text-xs text-muted">({t.strikePct}%/yr)</span>
                  </span>
                  <span className="flex gap-2">
                    <button disabled={t.secondsLeft <= 0} onClick={() => onPick(t, "above")} className="rounded-lg bg-yes/15 px-3 py-1 text-yes disabled:opacity-40">
                      Yes {cents(t.chanceAbove)}
                    </button>
                    <button disabled={t.secondsLeft <= 0} onClick={() => onPick(t, "below")} className="rounded-lg bg-no/15 px-3 py-1 text-no disabled:opacity-40">
                      No {cents(1 - t.chanceAbove)}
                    </button>
                  </span>
                </div>
              ))}
              <details className="mt-2 text-xs text-muted">
                <summary className="cursor-pointer">How it settles</summary>
                <p className="mt-1">{volRule(t0.assetId, t0.strikePct, t0.m.start, t0.deadline, t0.endTs)}</p>
              </details>
            </div>
          );
        })}
      </div>
    </section>
  );
}
