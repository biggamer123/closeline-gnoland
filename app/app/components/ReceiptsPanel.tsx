"use client";

import { useEffect, useState } from "react";
import * as rule from "@closeline/shared/rule";
import { logPrices, realmUrl, receipt as fetchReceipt, receipts as fetchReceipts, type ReceiptJSON } from "@/lib/gno";
import { dayMove } from "@/lib/pricing";
import { AssetBadge } from "./AssetBadge";

type Check = { name: string; ok: boolean; detail: string };
const R = rule as unknown as { verifyReceipt(r: ReceiptJSON, log: { t: number; p: number; s: number }[]): Promise<Check[]> };

const when = (s: number) => new Date(s * 1000).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function summary(r: ReceiptJSON) {
  if (r.how === "void") return "void: every ticket paid 50¢";
  if (r.kind === "vol") return `swung about ${dayMove(r.realizedBps / 100)} a day (realized volatility ${(r.realizedBps / 100).toFixed(2)}% a year)`;
  return `average ${(r.average / 1e8).toPrecision(7)} over ${r.priceCount} prices`;
}

/**
 * Every settled market group, with a Verify button that rebuilds the receipt in this browser
 * from the public price log and checks it against what the realm stored.
 */
export function ReceiptsPanel() {
  const [list, setList] = useState<ReceiptJSON[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [checks, setChecks] = useState<Record<number, Check[] | "running" | string>>({});
  const [tamper, setTamper] = useState(false);

  useEffect(() => {
    fetchReceipts(60)
      .then(setList)
      .catch(() => setList([]));
  }, []);

  async function run(id: number) {
    setOpen(id);
    setChecks((c) => ({ ...c, [id]: "running" }));
    try {
      const r = await fetchReceipt(id);
      // The log around the window: for a price market every window the rule could have used,
      // for a volatility market the whole period.
      const from = r.kind === "vol" ? r.windowStart - r.windowSecs : r.deadline - r.windowSecs;
      const log = await logPrices(r.asset, from, Math.max(r.windowEnd, r.deadline));
      const checked = tamper && r.prices?.length ? { ...r, prices: r.prices.map((p, i) => (i === 0 ? ([p[0], Math.round(p[1] * 1.01), p[2]] as [number, number, number]) : p)) } : r;
      setChecks((c) => ({ ...c, [id]: [] }));
      setChecks((c) => ({ ...c, [id]: "running" }));
      const out = await R.verifyReceipt(checked, log.map((x) => ({ t: x.t, p: x.p, s: x.s })));
      setChecks((c) => ({ ...c, [id]: out }));
    } catch (e) {
      setChecks((c) => ({ ...c, [id]: e instanceof Error ? e.message : String(e) }));
    }
  }

  return (
    <div>
      <h2 className="font-display mb-1 text-2xl font-semibold">Receipts</h2>
      <p className="mb-4 max-w-3xl text-sm text-muted">
        On Gno.land the realm settles every market itself, from the public price log, and stores a receipt with every price it used and a SHA-256 fingerprint.
        <strong className="text-foreground"> Verify</strong> rebuilds the receipt in your browser from the price log and checks each step: the fingerprint, the window, every price, the average and each result.{" "}
        <a className="underline" href={realmUrl()} target="_blank" rel="noreferrer">
          Read them on gnoweb too
        </a>
        .
      </p>
      <label className="mb-4 flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" checked={tamper} onChange={(e) => setTamper(e.target.checked)} />
        Tamper demo: raise one price by 1% in the copy being checked (the receipt on-chain is untouched)
      </label>
      {!list && <p className="text-sm text-muted">Loading receipts…</p>}
      {list && list.length === 0 && <p className="text-sm text-muted">No market has settled yet.</p>}
      <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
        {list?.map((r) => {
          const c = checks[r.id];
          return (
            <div key={r.id} className="px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <AssetBadge assetId={r.asset} size={30} />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    Receipt #{r.id} · {r.kind === "vol" ? "volatility" : "price"} · {when(r.deadline)}
                  </div>
                  <div className="text-xs text-muted">
                    {summary(r)} · {r.how} · {r.markets.map((m) => `#${m.id} ${m.result}`).join(", ")}
                  </div>
                </div>
                <a className="text-xs text-muted underline" href={realmUrl(`r/${r.id}`)} target="_blank" rel="noreferrer">
                  gnoweb
                </a>
                <button onClick={() => run(r.id)} className="rounded-full border border-line px-3 py-1 text-xs hover:border-muted">
                  Verify
                </button>
              </div>
              {open === r.id && (
                <div className="mt-3 rounded-xl bg-surface-2 p-3 text-xs">
                  {c === "running" && <p className="text-muted">Checking against the price log…</p>}
                  {typeof c === "string" && c !== "running" && <p className="text-no">{c}</p>}
                  {Array.isArray(c) && (
                    <>
                      <p className={`mb-2 font-medium ${c.every((x) => x.ok) ? "text-up" : "text-no"}`}>
                        {c.every((x) => x.ok) ? "All checks pass." : `${c.filter((x) => !x.ok).length} check(s) failed.`}
                      </p>
                      <ul className="space-y-1">
                        {c.map((x) => (
                          <li key={x.name} className="flex gap-2">
                            <span className={x.ok ? "text-up" : "text-no"}>{x.ok ? "✓" : "✗"}</span>
                            <span>
                              {x.name} <span className="text-muted">({x.detail})</span>
                            </span>
                          </li>
                        ))}
                      </ul>
                      <p className="mt-2 break-all text-muted">
                        Fingerprint {r.hash} · settled at block {r.height} by {r.settledBy.slice(0, 10)}…
                      </p>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
