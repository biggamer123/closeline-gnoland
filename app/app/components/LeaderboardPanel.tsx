"use client";

import { useEffect, useState } from "react";
import { leaderboard, realmUrl, stats, type PlayerJSON } from "@/lib/gno";

type Stats = Awaited<ReturnType<typeof stats>>;
const short = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`;
const usd = (units: number) => `${units < 0 ? "−" : "+"}$${Math.abs(units / 1e6).toFixed(2)}`;

/**
 * Profit per player, straight from the realm's own records: no indexer. The realm adds a
 * position's result to its owner's record when the market settles.
 */
export function LeaderboardPanel({ me }: { me: string | null }) {
  const [rows, setRows] = useState<PlayerJSON[] | null>(null);
  const [s, setS] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      Promise.all([leaderboard(50), stats()])
        .then(([r, st]) => {
          if (cancelled) return;
          setRows(r);
          setS(st);
        })
        .catch((e) => !cancelled && setError(String(e)));
    load();
    const id = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  if (error) return <p className="mb-10 text-sm text-no">Couldn&apos;t load the leaderboard.</p>;
  if (!rows) return <p className="mb-10 text-sm text-muted">Loading the leaderboard…</p>;
  const myRank = me ? rows.findIndex((r) => r.addr === me) : -1;

  return (
    <section className="mb-10">
      <h2 className="font-display text-2xl font-semibold">Leaderboard</h2>
      <p className="mb-4 text-sm text-muted">
        Profit on settled tickets, in test dollars: payouts plus sales minus money in. The realm keeps these numbers itself as markets settle ({" "}
        <a className="underline" href={realmUrl("leaderboard")} target="_blank" rel="noreferrer">
          see it on gnoweb
        </a>
        ). House wallets (the bot that opens and balances markets) are left out.
      </p>
      {s && (
        <div className="mb-4 grid grid-cols-2 gap-3 text-center sm:grid-cols-4">
          {[
            ["Players", s.players],
            ["Trades", s.trades],
            ["Volume", `$${(s.volume / 1e6).toFixed(0)}`],
            ["Markets settled", `${s.markets - s.open}`],
          ].map(([label, value]) => (
            <div key={label as string} className="rounded-xl bg-surface-2 px-3 py-2">
              <div className="text-xs text-muted">{label}</div>
              <div className="font-display text-lg font-semibold">{value}</div>
            </div>
          ))}
        </div>
      )}
      {myRank >= 0 && (
        <p className="mb-3 text-sm">
          You&apos;re <span className="font-medium">#{myRank + 1}</span> of {rows.length}.
        </p>
      )}
      {rows.length === 0 && <p className="text-sm text-muted">No settled tickets yet.</p>}
      {rows.length > 0 && (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted">
            <tr>
              <th className="py-1 font-normal">#</th>
              <th className="py-1 font-normal">Player</th>
              <th className="py-1 text-right font-normal">Profit</th>
              <th className="py-1 text-right font-normal">Won</th>
              <th className="py-1 text-right font-normal">Trades</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.slice(0, 25).map((r, i) => (
              <tr key={r.addr} className={r.addr === me ? "bg-yes/10" : ""}>
                <td className="py-1">{i + 1}</td>
                <td className="py-1 font-mono">
                  {short(r.addr)}
                  {r.addr === me && <span className="ml-2 font-sans text-xs text-yes">you</span>}
                </td>
                <td className={`py-1 text-right font-mono ${r.realized >= 0 ? "text-up" : "text-no"}`}>{usd(r.realized)}</td>
                <td className="py-1 text-right">
                  {r.wins}/{r.settled}
                </td>
                <td className="py-1 text-right">{r.trades}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
