"use strict";

// The RPC pool against fake endpoints: official first, a backup when it times out or answers
// 502, back to official once it recovers, no re-sent transactions, and checks that refuse an
// endpoint on the wrong chain, catching up, or with an old latest block.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createRpcPool, DOWN_MS } = require("../rpc");

const A = "https://official.example";
const B = "https://backup.example";

function world({ now = 1_800_000_000_000 } = {}) {
  const w = {
    now,
    status: { [A]: { network: "onyx-1", catchingUp: false, ageSecs: 3 }, [B]: { network: "onyx-1", catchingUp: false, ageSecs: 3 } },
    fail: {}, // url -> Error thrown by provider calls
    calls: [], // "url method"
    switches: [],
  };
  w.fetchImpl = async (url, init) => {
    assert.deepEqual(JSON.parse(init.body).params, ["0"], "TM2's status call takes heightGte");
    const s = w.status[url];
    if (s.httpStatus) return { ok: false, status: s.httpStatus };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          node_info: { network: s.network },
          sync_info: { catching_up: s.catchingUp, latest_block_height: "100", latest_block_time: new Date(w.now - s.ageSecs * 1000).toISOString() },
        },
      }),
    };
  };
  w.createProvider = (url) => ({
    getBalance: async () => {
      w.calls.push(`${url} getBalance`);
      if (w.fail[url]) throw w.fail[url];
      return url === A ? 1 : 2;
    },
    sendTransaction: async () => {
      w.calls.push(`${url} sendTransaction`);
      if (w.fail[url]) throw w.fail[url];
      return "ok";
    },
  });
  w.pool = (urls = [A, B]) =>
    createRpcPool({ urls, chainId: "onyx-1", createProvider: w.createProvider, fetchImpl: w.fetchImpl, now: () => w.now, onSwitch: (f, t) => w.switches.push(`${f} -> ${t}`) });
  return w;
}

test("uses the official RPC while it is healthy", async () => {
  const w = world();
  const p = w.pool();
  assert.equal(await p.provider.getBalance("g1x"), 1);
  assert.equal(p.current(), A);
  assert.deepEqual(w.switches, []);
});

test("a 502 moves reads to the backup at once, and back once the official RPC recovers", async () => {
  const w = world();
  const p = w.pool();
  await p.provider.getBalance("g1x");
  w.fail[A] = new Error("Bad status on response: 502");
  assert.equal(await p.provider.getBalance("g1x"), 2, "same call, answered by the backup");
  assert.equal(p.current(), B);
  delete w.fail[A];
  w.now += 60e3;
  assert.equal(await p.provider.getBalance("g1x"), 2, "official stays down for 3 minutes");
  w.now += DOWN_MS;
  assert.equal(await p.provider.getBalance("g1x"), 1, "then it is tried again");
  assert.deepEqual(w.switches, [`${A} -> ${B}`, `${B} -> ${A}`]);
});

test("a request that hangs times out and is answered by the backup", async () => {
  const w = world();
  const p = createRpcPool({
    urls: [A, B],
    chainId: "onyx-1",
    createProvider: (url) => ({ getBalance: () => (url === A ? new Promise(() => {}) : Promise.resolve(2)) }),
    fetchImpl: w.fetchImpl,
    now: () => w.now,
    readTimeoutMs: 50,
  });
  assert.equal(await p.provider.getBalance("g1x"), 2);
  assert.equal(p.current(), B);
});

test("an RPC that hangs while connecting times out too, and is retried fresh later", async () => {
  const w = world();
  let connects = 0;
  const p = createRpcPool({
    urls: [A, B],
    chainId: "onyx-1",
    createProvider: (url) => {
      if (url === A) {
        connects++;
        return connects === 1 ? new Promise(() => {}) : { getBalance: async () => 1 };
      }
      return { getBalance: async () => 2 };
    },
    fetchImpl: w.fetchImpl,
    now: () => w.now,
    readTimeoutMs: 50,
  });
  assert.equal(await p.provider.getBalance("g1x"), 2, "the backup answers while the official connect hangs");
  w.now += DOWN_MS + 1;
  assert.equal(await p.provider.getBalance("g1x"), 1, "the stuck connection was dropped, so the official RPC reconnects");
  assert.equal(connects, 2);
});

test("an endpoint on the wrong chain, catching up, or behind is skipped", async () => {
  for (const bad of [{ network: "test5" }, { catchingUp: true }, { ageSecs: 600 }, { httpStatus: 502 }]) {
    const w = world();
    Object.assign(w.status[A], bad);
    const p = w.pool();
    assert.equal(await p.provider.getBalance("g1x"), 2, JSON.stringify(bad));
    assert.equal(p.current(), B);
    assert.deepEqual(w.calls, [`${B} getBalance`], "the bad endpoint gets no requests");
  }
});

test("a transaction is never re-sent, but the next one goes to the backup", async () => {
  const w = world();
  const p = w.pool();
  w.fail[A] = new Error("rpc timeout: sendTransaction took over 45s");
  await assert.rejects(p.provider.sendTransaction("tx1"), /rpc timeout/);
  assert.deepEqual(w.calls, [`${A} sendTransaction`]);
  assert.equal(await p.provider.sendTransaction("tx2"), "ok");
  assert.deepEqual(w.calls, [`${A} sendTransaction`, `${B} sendTransaction`]);
});

test("realm errors are passed through, not treated as an outage", async () => {
  const w = world();
  const p = w.pool();
  w.fail[A] = new Error("closeline: market is closed");
  await assert.rejects(p.provider.getBalance("g1x"), /market is closed/);
  assert.equal(p.current(), A);
  assert.deepEqual(w.calls, [`${A} getBalance`]);
});

test("when every endpoint is down it still tries, and reports the last error", async () => {
  const w = world();
  const p = w.pool();
  w.fail[A] = new Error("Bad status on response: 502");
  w.fail[B] = new Error("Bad status on response: 504");
  await assert.rejects(p.provider.getBalance("g1x"), /504/);
  delete w.fail[B];
  assert.equal(await p.provider.getBalance("g1x"), 2, "tries the one down longest instead of giving up");
  assert.equal(p.current(), B, "current() follows whichever endpoint answered");
});

test("a single endpoint is a plain client: no checks, errors passed through", async () => {
  const w = world();
  w.status[A].ageSecs = 99_999; // a quiet local chain must still work
  const p = w.pool([A]);
  assert.equal(await p.provider.getBalance("g1x"), 1);
  w.fail[A] = new Error("Bad status on response: 502");
  await assert.rejects(p.provider.getBalance("g1x"), /502/);
});
