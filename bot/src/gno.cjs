"use strict";

// Talking to Gno.land: read-only queries of the realms, and transactions signed by the
// bot's wallets (admin opens markets, reporter posts prices, keeper trades, gas tops up
// new players). Each wallet sends one transaction at a time, so sequence numbers never clash.

const { GnoWallet, GnoJSONRPCProvider } = require("@gnolang/gno-js-client");
const { TransactionEndpoint } = require("@gnolang/tm2-js-client");
const { createRpcPool } = require("@closeline/shared/rpc");
const { RPCS, CHAIN_ID, REALM, FEED, mnemonic } = require("./config.cjs");

// Official RPC first, community RPCs for the same chain while it is down (see shared/rpc.js).
const pool = createRpcPool({
  urls: RPCS,
  chainId: CHAIN_ID,
  createProvider: (url) => GnoJSONRPCProvider.create(url),
  onSwitch: (from, to, why) => console.log(new Date().toISOString().slice(0, 19).replace("T", " "), `rpc: now using ${to} (was ${from}${why ? `: ${why}` : ""})`),
});
const provider = async () => pool.provider;
const rpcInUse = () => pool.current();

/** Evaluate an expression in a realm and return the string it returns. */
async function evalString(pkgPath, expr) {
  const res = await (await provider()).evaluateExpressionJSON(pkgPath, expr);
  const v = res?.results?.[0]?.V?.value;
  if (typeof v !== "string") throw new Error(`unexpected reply to ${expr}`);
  return v;
}

/** Evaluate an expression that returns JSON text. */
async function evalJSON(pkgPath, expr) {
  return JSON.parse(await evalString(pkgPath, expr));
}

const realm = (expr) => evalJSON(REALM, expr);
const feed = (expr) => evalJSON(FEED, expr);

const wallets = new Map(); // role -> { wallet, queue }

async function walletFor(role) {
  if (wallets.has(role)) return wallets.get(role);
  const m = mnemonic(role);
  if (!m) throw new Error(`no key for ${role} (set ${role.toUpperCase()}_MNEMONIC)`);
  const wallet = await GnoWallet.fromMnemonic(m);
  wallet.connect(await provider());
  const entry = { wallet, address: await wallet.getAddress(), queue: Promise.resolve() };
  wallets.set(role, entry);
  return entry;
}

async function addressOf(role) {
  return (await walletFor(role)).address;
}

/** Decode the return value of a call: "(42 int64)\n" → "42", ("text" string) → text. */
function decodeReturn(b64) {
  if (!b64) return "";
  const raw = Buffer.from(b64, "base64").toString("utf8").trim();
  const m = /^\((.*) [\w.*\[\]]+\)$/s.exec(raw.split("\n")[0]);
  if (!m) return raw;
  const v = m[1];
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  return v;
}

function explain(e) {
  const msg = e?.log || e?.message || String(e);
  // Realm panics come back as long VM logs; keep the useful line.
  const m = /closeline: [^\n"]+|feed: [^\n"]+/.exec(msg);
  if (m) return m[0];
  // gnokey-style errors start with a "--= Error =--" banner; the reason is on the "Data:" line.
  const lines = msg.split("\n").map((l) => l.trim()).filter((l) => l && !/^--=.*=--$/.test(l));
  const data = lines.find((l) => l.startsWith("Data:")) || lines[0] || msg;
  return data.replace(/^Data:\s*/, "").slice(0, 300);
}

/**
 * Call a crossing function of a realm as `role`. Returns { value, gasUsed, height }.
 * gasWanted defaults to 60M (most calls use 10–20M); maxDeposit caps the storage deposit.
 */
async function call(role, pkgPath, fn, args, { gasWanted = 60_000_000, maxDepositUgnot = 20_000_000, sendUgnot = 0 } = {}) {
  const w = await walletFor(role);
  const run = async () => {
    const fee = { gas_fee: `${Math.ceil(gasWanted / 1000)}ugnot`, gas_wanted: BigInt(gasWanted) };
    const res = await w.wallet.callMethod(
      pkgPath,
      fn,
      args.map(String),
      TransactionEndpoint.BROADCAST_TX_COMMIT,
      sendUgnot ? new Map([["ugnot", sendUgnot]]) : undefined,
      new Map([["ugnot", maxDepositUgnot]]),
      fee,
    );
    const err = res?.check_tx?.ResponseBase?.Error || res?.deliver_tx?.ResponseBase?.Error;
    if (err) {
      const log = res.deliver_tx?.ResponseBase?.Log || res.check_tx?.ResponseBase?.Log || JSON.stringify(err);
      const e = new Error(log);
      e.log = log;
      throw e;
    }
    return { value: decodeReturn(res.deliver_tx?.ResponseBase?.Data), gasUsed: Number(res.deliver_tx?.GasUsed || 0), height: Number(res.height || 0) };
  };
  const p = w.queue.then(run, run);
  w.queue = p.catch(() => {});
  return p;
}

/** Send ugnot from a role's wallet. */
async function send(role, to, ugnot) {
  const w = await walletFor(role);
  const run = () => w.wallet.transferFunds(to, new Map([["ugnot", ugnot]]), TransactionEndpoint.BROADCAST_TX_COMMIT, { gas_fee: "3000ugnot", gas_wanted: 3_000_000n });
  const p = w.queue.then(run, run);
  w.queue = p.catch(() => {});
  return p;
}

async function balanceUgnot(address) {
  return Number(await (await provider()).getBalance(address, "ugnot"));
}

module.exports = { provider, rpcInUse, evalString, evalJSON, realm, feed, call, send, walletFor, addressOf, balanceUgnot, explain, REALM, FEED };
