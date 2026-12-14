/**
 * Burner wallets for Closeline on the Gno.land testnet: players trade in one tap, with no
 * wallet extension and no testnet setup.
 *
 * On first load a private key is made in the browser (localStorage). The Closeline bot
 * sends it a little test GNOT for fees (POST /gas), and the realm's Faucet gives it $100
 * of test dollars. Every trade is then a MsgCall signed in the browser, with no popups.
 *
 * TESTNET ONLY: the key lives in localStorage. Never use this pattern with real funds.
 */
import { GnoWallet } from "@gnolang/gno-js-client";
import { TransactionEndpoint } from "@gnolang/tm2-js-client";
import { REALM, account, gnotBalance, provider } from "./gno";
import { BOT_URL } from "./pricing";

const DEFAULT_KEY = "closeline-gno-burner";

const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => Uint8Array.from(h.match(/.{2}/g)!.map((x) => parseInt(x, 16)));

/** The saved key (hex), or a new one. Browser only. */
export function loadOrCreateKey(storageKey = DEFAULT_KEY): string {
  const saved = localStorage.getItem(storageKey);
  if (saved && /^[0-9a-f]{64}$/.test(saved)) return saved;
  const key = toHex(crypto.getRandomValues(new Uint8Array(32)));
  localStorage.setItem(storageKey, key);
  return key;
}

export function importKey(hex: string, storageKey = DEFAULT_KEY): string {
  const k = hex.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(k)) throw new Error("A key is 64 hex characters.");
  localStorage.setItem(storageKey, k);
  return k;
}

export function resetKey(storageKey = DEFAULT_KEY) {
  localStorage.removeItem(storageKey);
}

export async function walletFromKey(hex: string): Promise<GnoWallet> {
  const w = await GnoWallet.fromPrivateKey(fromHex(hex));
  w.connect(await provider());
  return w;
}

export interface Balances {
  gnot: number; // GNOT
  dollars: number; // test dollars
  faucetFrom: number; // unix seconds when the faucet can be used again
}

export async function getBalances(address: string): Promise<Balances> {
  const [ugnot, acc] = await Promise.all([gnotBalance(address).catch(() => 0), account(address).catch(() => ({ dollars: 0, faucetFrom: 0 }))]);
  return { gnot: ugnot / 1e6, dollars: acc.dollars / 1e6, faucetFrom: acc.faucetFrom };
}

/** Ask the Closeline bot for a little test GNOT (for fees and storage). Never throws. */
export async function askForGas(address: string): Promise<{ ok: boolean; reason?: string }> {
  try {
    const r = await fetch(`${BOT_URL}/gas`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
    const b = await r.json();
    return { ok: Boolean(b.ok), reason: b.reason };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

export interface CallResult {
  hash: string;
  value: string;
}

/** Explain a failed transaction in one line (realm panics carry "closeline: ..."). */
export function explainTx(e: unknown): string {
  // The Gno client puts the chain's reason in `log` and only a generic line in `message`
  // ("unknown error: /abci.StringError"), so read both.
  const log = e && typeof e === "object" && typeof (e as { log?: unknown }).log === "string" ? (e as { log: string }).log : "";
  const head = e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e);
  const msg = `${head}\n${log}`;
  const m = /closeline: [^\n"\\]+|feed: [^\n"\\]+/.exec(msg);
  if (m) return m[0].replace(/^closeline: /, "");
  if (/insufficient funds|insufficient coins|InsufficientFunds/i.test(msg)) return "Not enough test GNOT for the fee. Wait a moment for a top-up and try again.";
  if (/out of gas|exceeds tx's gas wanted/i.test(msg)) return "The transaction ran out of gas. Please try again.";
  // Otherwise the most useful line of the chain's log ("Data: …" in gnokey-style logs), if any.
  const lines = log.split("\n").map((l) => l.trim()).filter((l) => l && !/^--=.*=--$/.test(l));
  const data = lines.find((l) => l.startsWith("Data:"));
  return (data ? data.replace(/^Data:\s*/, "") : lines[0] || head.split("\n")[0]).slice(0, 200);
}

const decodeReturn = (b64?: string | null) => {
  if (!b64) return "";
  const raw = atob(b64).trim().split("\n")[0];
  const m = /^\((.*) [\w.*[\]]+\)$/.exec(raw);
  return m ? m[1].replace(/^"|"$/g, "") : raw;
};

/** Call a crossing function of the Closeline realm. */
export async function callRealm(w: GnoWallet, fn: string, args: (string | number)[], gasWanted = 30_000_000): Promise<CallResult> {
  const res = (await w.callMethod(
    REALM,
    fn,
    args.map(String),
    TransactionEndpoint.BROADCAST_TX_COMMIT,
    undefined,
    new Map([["ugnot", 3_000_000]]), // storage deposit cap: 3 GNOT
    { gas_fee: `${Math.ceil(gasWanted / 1000)}ugnot`, gas_wanted: BigInt(gasWanted) },
  )) as unknown as {
    hash?: string;
    check_tx?: { ResponseBase?: { Error?: unknown; Log?: string } };
    deliver_tx?: { ResponseBase?: { Error?: unknown; Log?: string; Data?: string } };
  };
  const err = res?.check_tx?.ResponseBase?.Error || res?.deliver_tx?.ResponseBase?.Error;
  if (err) throw new Error(res.deliver_tx?.ResponseBase?.Log || res.check_tx?.ResponseBase?.Log || "transaction failed");
  return { hash: res.hash || "", value: decodeReturn(res.deliver_tx?.ResponseBase?.Data) };
}

export interface Quote {
  asset: string;
  price: number;
  priceE8: number;
  publishTime: number;
  sig: string;
  source: string;
}

/**
 * The asset's price, signed by the Closeline bot seconds ago. Every order carries one: the
 * realm checks it and refuses a trade that would profit from a pool lagging the market.
 */
export async function fetchQuote(asset: string): Promise<Quote> {
  const r = await fetch(`${BOT_URL}/price?asset=${encodeURIComponent(asset)}`, { cache: "no-store" });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b.error ? `Prices unavailable right now: ${b.error}` : "Prices unavailable right now. Try again in a minute.");
  return b as Quote;
}

/** The three order arguments a signed quote adds: price ×1e8, publish time, signature. */
export const quoteArgs = (q: Quote) => [q.priceE8, q.publishTime, q.sig];
