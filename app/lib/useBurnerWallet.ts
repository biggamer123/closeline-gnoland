"use client";
/**
 * React hook: a funded testnet burner wallet that signs Closeline calls.
 *
 *   const { address, call, balances, status, error, refresh } = useBurnerWallet();
 *   await call("Buy", [id, "yes", 5_000_000, minOut]);
 *
 * New wallets get test GNOT for fees from the Closeline bot, then $100 of test dollars
 * from the realm's Faucet. See burner.ts for the TESTNET-ONLY caveat.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GnoWallet } from "@gnolang/gno-js-client";
import { askForGas, callRealm, getBalances, importKey, loadOrCreateKey, resetKey, walletFromKey, type Balances } from "./burner";

export type BurnerStatus = "loading" | "funding" | "ready" | "error";

const LOW = { gnot: 1, dollars: 25 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useBurnerWallet(opts: { storageKey?: string } = {}) {
  const { storageKey } = opts;
  const [key, setKey] = useState<string | null>(null);
  const [wallet, setWallet] = useState<GnoWallet | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [status, setStatus] = useState<BurnerStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => setKey(loadOrCreateKey(storageKey)), [storageKey]);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    walletFromKey(key).then(async (w) => {
      if (cancelled) return;
      setWallet(w);
      setAddress(await w.getAddress());
    });
    return () => {
      cancelled = true;
    };
  }, [key]);

  /** Sign and send one call (calls from this wallet go one at a time). */
  const call = useCallback(
    (fn: string, args: (string | number)[], gasWanted?: number) => {
      if (!wallet) return Promise.reject(new Error("wallet not ready"));
      const run = () => callRealm(wallet, fn, args, gasWanted);
      const p = queue.current.then(run, run);
      queue.current = p.catch(() => {});
      return p;
    },
    [wallet],
  );

  const refresh = useCallback(async () => {
    if (!address) return null;
    const b = await getBalances(address);
    setBalances(b);
    if (b.gnot > 0 && b.dollars > 0) {
      setError(null);
      setStatus("ready");
    }
    return b;
  }, [address]);

  // Fund on first load: test GNOT for fees, then test dollars from the realm's faucet.
  useEffect(() => {
    if (!address || !wallet) return;
    let cancelled = false;
    (async () => {
      setStatus("funding");
      let b = await getBalances(address);
      if (b.gnot < LOW.gnot) {
        const g = await askForGas(address);
        if (!g.ok && b.gnot === 0) {
          if (!cancelled) {
            setBalances(b);
            setError(`No test GNOT for fees yet (${g.reason || "the bot is busy"}).`);
            setStatus("error");
          }
          return;
        }
        for (let i = 0; i < 10 && b.gnot < 0.1; i++) {
          await sleep(1500);
          b = await getBalances(address);
        }
      }
      if (b.dollars < LOW.dollars && b.faucetFrom <= Date.now() / 1000 && b.gnot > 0) {
        try {
          await callRealm(wallet, "Faucet", [], 30_000_000);
          b = await getBalances(address);
        } catch {
          // already funded this hour: keep whatever balance there is
        }
      }
      if (cancelled) return;
      setBalances(b);
      if (b.gnot > 0 && b.dollars > 0) {
        setError(null);
        setStatus("ready");
      } else {
        setError(b.gnot > 0 ? "No test dollars yet. The faucet refills hourly." : "No test GNOT for fees yet.");
        setStatus("error");
      }
    })().catch((e) => {
      if (!cancelled) {
        setError(e instanceof Error ? e.message : String(e));
        setStatus("error");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [address, wallet]);

  return useMemo(
    () => ({
      address,
      wallet,
      call,
      balances,
      status,
      error,
      refresh,
      exportKey: () => key,
      importKey: (hex: string) => setKey(importKey(hex, storageKey)),
      reset: () => {
        resetKey(storageKey);
        setKey(loadOrCreateKey(storageKey));
      },
    }),
    [address, wallet, call, balances, status, error, refresh, key, storageKey],
  );
}

export type Burner = ReturnType<typeof useBurnerWallet>;
