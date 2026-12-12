"use client";

import { useEffect, useState } from "react";
import { fetchQuote, type Quote } from "@/lib/burner";

const VIA: Record<string, string> = { "pyth-onchain": "Pyth", "pyth-pro": "Pyth Pro", jupiter: "Jupiter", nasdaq: "Nasdaq" };
const viaName = (v: string) => VIA[v] ?? (v.startsWith("kraken") ? "Kraken" : v);

/**
 * The asset's live price, as the next order would carry it: signed by the Closeline price
 * signer, with its age. If no fresh price can be had, trading on the market is paused (the
 * realm refuses orders without one), and this says so.
 */
export function LiveQuote({ assetId }: { assetId: string }) {
  const [q, setQ] = useState<Quote | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetchQuote(assetId)
        .then((x) => {
          if (cancelled) return;
          setQ(x);
          setErr(null);
        })
        .catch((e) => !cancelled && setErr(e instanceof Error ? e.message : String(e)));
    load();
    const id = setInterval(() => !document.hidden && load(), 15_000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      cancelled = true;
      clearInterval(id);
      clearInterval(tick);
    };
  }, [assetId]);

  if (err && !q) {
    return (
      <p className="mt-3 rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-300" role="status">
        ⚠ No fresh price for this asset right now, so trading here is paused. Orders need a price signed in the last 90 seconds.
      </p>
    );
  }
  if (!q) return null;
  const age = Math.max(0, Math.round(now / 1000 - q.publishTime));
  const stale = age > 60;
  return (
    <p className={`mt-3 text-xs ${stale ? "text-amber-300" : "text-muted"}`} role="status">
      <span className={`mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle ${stale ? "bg-amber-400" : "bg-up"}`} />
      Live price {q.price.toPrecision(6)} from {viaName(q.source)} · {age}s old{stale ? " (refreshing)" : ""} · signed by the Closeline price signer and checked by the realm on every order
    </p>
  );
}
