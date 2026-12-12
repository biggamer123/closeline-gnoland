"use strict";

// One Gno RPC client over a list of endpoints for the same chain: Gno's official RPC first,
// community RPCs as a backup. The official Onyx RPC has been going quiet for minutes to an
// hour at a time while the chain keeps producing blocks (gnolang/gno#6604), so:
//   - a request that times out or gets a gateway error marks that endpoint down for 3 minutes;
//     reads are retried on the next endpoint straight away
//   - before an endpoint is used (and once a minute while in use) it is checked: the right
//     chain id, not catching up, a latest block under 2 minutes old
//   - the official endpoint is tried again as soon as its 3 minutes are up
//   - a transaction is never re-sent automatically, since it may have landed; the next one
//     goes to whichever endpoint is up
// Transactions are signed before they are sent, so a backup RPC can delay one but not change
// it, and settlement happens inside the realm whatever RPC carried the call.
// With a single endpoint this is a plain client: no checks, no switching.

const DOWN_MS = 3 * 60e3;
const RECHECK_MS = 60e3;
const READ_TIMEOUT_MS = 15_000;
const SEND_TIMEOUT_MS = 45_000;
const STATUS_TIMEOUT_MS = 8_000;
const MAX_BLOCK_AGE_SECS = 120;
const SENDS = new Set(["sendTransaction"]);

/** True for failures of the endpoint itself (timeouts, gateway errors, dropped connections). */
function transient(e) {
  const s = `${e?.message || e} ${e?.code || ""}`;
  return /rpc timeout|rpc unavailable|request timeout|timed out|Bad status on response: 5\d\d|status code 5\d\d|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|Failed to fetch|NetworkError|Network Error|Load failed/i.test(s);
}

function withTimeout(p, ms, what) {
  let t;
  const timer = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(`rpc timeout: ${what} took over ${ms / 1000}s`)), ms);
  });
  return Promise.race([p, timer]).finally(() => clearTimeout(t));
}

/** Check an endpoint is serving `chainId` and keeping up. Returns its latest height. */
async function checkStatus(url, chainId, fetchImpl, nowMs) {
  const r = await withTimeout(
    fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "status", params: ["0"] }) }), // heightGte 0: answer now
    STATUS_TIMEOUT_MS,
    "status",
  );
  if (!r.ok) throw new Error(`Bad status on response: ${r.status}`);
  const s = (await r.json())?.result;
  if (!s?.node_info) throw new Error("rpc unavailable: no status");
  if (s.node_info.network !== chainId) throw new Error(`rpc unavailable: serves ${s.node_info.network}, not ${chainId}`);
  if (s.sync_info.catching_up) throw new Error("rpc unavailable: node is catching up");
  const age = nowMs / 1000 - Date.parse(s.sync_info.latest_block_time) / 1000;
  if (age > MAX_BLOCK_AGE_SECS) throw new Error(`rpc unavailable: latest block is ${Math.round(age)}s old`);
  return Number(s.sync_info.latest_block_height);
}

/**
 * createRpcPool({ urls, chainId, createProvider, fetchImpl?, now?, onSwitch?, readTimeoutMs?, sendTimeoutMs? })
 * `provider` stands in for a GnoJSONRPCProvider (connect wallets to it); `current()` is the
 * endpoint in use; `onSwitch(fromUrl, toUrl, why)` is called when it changes.
 * @param {{ urls: string[], chainId: string, createProvider: (url: string) => any,
 *   fetchImpl?: (url: string, init?: any) => Promise<any>, now?: () => number,
 *   onSwitch?: (from: string, to: string, why: string) => void,
 *   readTimeoutMs?: number, sendTimeoutMs?: number }} opts
 */
function createRpcPool({ urls, chainId, createProvider, fetchImpl = (...a) => globalThis.fetch(...a), now = Date.now, onSwitch = () => {}, readTimeoutMs = READ_TIMEOUT_MS, sendTimeoutMs = SEND_TIMEOUT_MS }) {
  const eps = [...new Set(urls.filter(Boolean))].map((url) => ({ url, providerP: null, downUntil: 0, checkedAt: 0, checkP: null }));
  if (!eps.length) throw new Error("no RPC endpoints");
  let current = eps[0];
  let lastWhy = "";

  // Connecting can hang too (an RPC that accepts the connection and never answers), so it gets
  // the same time limit, and a failed or stuck connection is dropped so a later call starts fresh.
  const providerOf = (ep) =>
    (ep.providerP ??= withTimeout(
      Promise.resolve().then(() => createProvider(ep.url)),
      readTimeoutMs,
      "connect",
    ).catch((e) => {
      ep.providerP = null;
      throw e;
    }));

  function use(ep, why) {
    if (current === ep) return;
    const from = current;
    current = ep;
    onSwitch(from.url, ep.url, why);
  }

  function markDown(ep, e) {
    ep.downUntil = now() + DOWN_MS;
    ep.checkedAt = 0;
    lastWhy = String(e?.message || e).slice(0, 160);
  }

  async function healthy(ep) {
    const t = now();
    if (t - ep.checkedAt < RECHECK_MS) return true;
    try {
      await (ep.checkP ??= checkStatus(ep.url, chainId, fetchImpl, t).finally(() => (ep.checkP = null)));
      ep.checkedAt = now();
      return true;
    } catch (e) {
      markDown(ep, e);
      return false;
    }
  }

  async function pick(tried) {
    if (eps.length === 1) return tried.has(eps[0]) ? null : eps[0];
    for (const ep of eps) {
      if (tried.has(ep) || ep.downUntil > now()) continue;
      if (await healthy(ep)) return ep;
    }
    // Everything looks down: try whichever has been down longest rather than give up.
    return eps.filter((ep) => !tried.has(ep)).sort((a, b) => a.downUntil - b.downUntil)[0] || null;
  }

  async function run(method, args) {
    const tried = new Set();
    const send = SENDS.has(method);
    let lastErr;
    for (;;) {
      const ep = await pick(tried);
      if (!ep) throw lastErr;
      tried.add(ep);
      try {
        const p = await providerOf(ep);
        if (typeof p[method] !== "function") throw new TypeError(`provider has no ${String(method)}()`);
        const out = await withTimeout(Promise.resolve(p[method](...args)), send ? sendTimeoutMs : readTimeoutMs, String(method));
        use(ep, ep === eps[0] ? "it answers again" : lastWhy); // current() is whichever endpoint last answered
        return out;
      } catch (e) {
        if (eps.length === 1 || !transient(e)) throw e;
        markDown(ep, e);
        lastErr = e;
        if (send) throw e; // never re-send: it may have landed
      }
    }
  }

  // Every method call on `provider` goes through run(); `then` is left undefined so the
  // object isn't mistaken for a promise when awaited.
  const provider = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop === "then" || typeof prop === "symbol") return undefined;
        return (...args) => run(prop, args);
      },
    },
  );

  return { provider, run, current: () => current.url, endpoints: eps.map((e) => e.url) };
}

/** Parse a comma or space separated list of RPC URLs. */
const parseUrls = (s) => String(s || "").split(/[\s,]+/).map((u) => u.trim()).filter(Boolean);

module.exports = { createRpcPool, parseUrls, transient, checkStatus, DOWN_MS, RECHECK_MS };
