"use strict";

// Talking to Gno.land: read-only queries of the realms, and transactions signed by the
// bot's wallets (admin opens markets, reporter posts prices, keeper trades, gas tops up
// new players). Each wallet sends one transaction at a time, so sequence numbers never clash.

const { GnoWallet, GnoJSONRPCProvider, MsgCall, fundsToCoins, decodeTxMessages } = require("@gnolang/gno-js-client");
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
 * Call a crossing function of a realm as `role`. Returns { value, gasUsed, gasWanted, height }.
 * gasWanted defaults to 60M (most calls use 10–20M); maxDeposit caps the storage deposit.
 *
 * With `simulate: true` the call is first run as a free simulation and sent with the gas it
 * used plus a margin (`gasMargin`, default 25%), capped at `maxGas`. Fees are paid on the
 * gas limit, used or not, and a call that runs out of gas still pays, so a fixed guess either
 * overpays or fails every time (a Settle that needed 117M against an 80M limit failed for
 * 15 hours). If the simulation fails (the realm panics: "not yet", "already settled"), nothing
 * is sent and the error is thrown.
 */
async function call(role, pkgPath, fn, args, { gasWanted = 60_000_000, maxDepositUgnot = 20_000_000, sendUgnot = 0, simulate = false, gasMargin = 1.25, maxGas = 1_000_000_000 } = {}) {
  const w = await walletFor(role);
  const run = async () => {
    if (simulate) {
      const used = await simulateGas(w, pkgPath, fn, args, { maxDepositUgnot, sendUgnot, maxGas });
      gasWanted = Math.min(Math.ceil(used * gasMargin) + 100_000, maxGas);
    }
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
    return { value: decodeReturn(res.deliver_tx?.ResponseBase?.Data), gasUsed: Number(res.deliver_tx?.GasUsed || 0), gasWanted, height: Number(res.height || 0) };
  };
  const p = w.queue.then(run, run);
  w.queue = p.catch(() => {});
  return p;
}

/** Gas a call would use as `role`, from a free simulation (nothing is sent). */
async function estimate(role, pkgPath, fn, args, { maxDepositUgnot = 20_000_000, sendUgnot = 0, maxGas = 1_000_000_000 } = {}) {
  const w = await walletFor(role);
  const run = () => simulateGas(w, pkgPath, fn, args, { maxDepositUgnot, sendUgnot, maxGas });
  const p = w.queue.then(run, run);
  w.queue = p.catch(() => {});
  return p;
}

/** Gas a call would use, from a free simulation. Throws the realm's error if it would fail. */
async function simulateGas(w, pkgPath, fn, args, { maxDepositUgnot, sendUgnot, maxGas }) {
  const msg = {
    caller: w.address,
    send: fundsToCoins(sendUgnot ? new Map([["ugnot", sendUgnot]]) : undefined),
    max_deposit: fundsToCoins(new Map([["ugnot", maxDepositUgnot]])),
    pkg_path: pkgPath,
    func: fn,
    args: args.map(String),
  };
  // No memo field: the simulate endpoint rejects the empty memo's encoding as non-canonical.
  const tx = { messages: [{ type_url: "/vm.m_call", value: MsgCall.encode(msg).finish() }], fee: { gas_wanted: BigInt(maxGas), gas_fee: `${Math.ceil(maxGas / 1000)}ugnot` }, signatures: [] };
  const signed = await w.wallet.signTransaction(tx, decodeTxMessages);
  const res = await w.wallet.simulateTx(signed);
  if (res?.ResponseBase?.Error) {
    const log = res.ResponseBase.Log || JSON.stringify(res.ResponseBase.Error);
    const e = new Error(log);
    e.log = log;
    throw e;
  }
  const used = Number(res?.GasUsed ?? res?.gas_used ?? res?.gasUsed ?? 0);
  if (!(used > 0)) throw new Error("simulation returned no gas figure");
  return used;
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

module.exports = { provider, rpcInUse, estimate, evalString, evalJSON, realm, feed, call, send, walletFor, addressOf, balanceUgnot, explain, REALM, FEED };
