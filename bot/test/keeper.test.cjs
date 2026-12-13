"use strict";

// The keeper's money rules, run against a fake chain: GNOT pools go first, a low wallet is kept
// for GNOT, an empty wallet pauses the keeper, and one failed trade ends the pass.

const test = require("node:test");
const assert = require("node:assert/strict");
const { keeperTick, FUNDS, state } = require("../src/keeper.cjs");

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const nowS = NOW / 1000;

// A pool sitting at 50% while the price says YES is near certain, so the keeper wants to buy YES.
function market(id, asset) {
  const tradingEnd = nowS + 86_400;
  const l0 = 1_000_000;
  const l = l0 * Math.sqrt(tradingEnd - nowS);
  const r = Math.floor(l * 0.3989422804);
  return { id, asset, kind: "above", status: "open", level: 2e8, sigmaBps: 8000, tradingEnd, deadline: tradingEnd, l0, x: r, y: r, lastAccrual: nowS };
}

function fakeChain({ balance = 50e6, fail } = {}) {
  const io = {
    nowS,
    bought: [],
    priceCalls: 0,
    latestPrices: async (assets) => {
      io.priceCalls++;
      return Object.fromEntries(assets.map((a) => [a.id, { price: 3, conf: 0.0001, publishTime: io.nowS - 5 }]));
    },
    balance: async () => balance,
    buy: async (args) => {
      io.bought.push(args[0]);
      if (fail) throw new Error(fail);
    },
  };
  return io;
}

// One keeper pass at `ms`, with prices 5 s old at that moment.
function tick(io, log, ms) {
  io.nowS = Math.floor(ms / 1000);
  return keeperTick(markets, log, ms, io);
}

function fresh() {
  state.spent.length = 0;
  state.tries.length = 0;
  state.pausedUntil = 0;
  const lines = [];
  return { lines, log: (l) => lines.push(l) };
}

const markets = [market(1, "SOL"), market(2, "GNOT"), market(3, "BTC"), market(4, "GNOT")];

test("GNOT pools are re-priced first, then the rest", async () => {
  const { log } = fresh();
  const io = fakeChain();
  const n = await tick(io, log, NOW);
  assert.equal(n, 4);
  assert.deepEqual(io.bought, [2, 4, 1, 3]);
});

test("below the reserve, only GNOT pools are re-priced", async () => {
  const { log } = fresh();
  const io = fakeChain({ balance: FUNDS.reserveUgnot - 1 });
  await tick(io, log, NOW);
  assert.deepEqual(io.bought, [2, 4]);
});

test("a wallet that can't pay for a trade pauses the keeper for 30 minutes", async () => {
  const { lines, log } = fresh();
  const io = fakeChain({ balance: FUNDS.tradeUgnot - 1 });
  assert.equal(await tick(io, log, NOW), 0);
  assert.deepEqual(io.bought, []);
  assert.match(lines.join("\n"), new RegExp(`paused 30 min \\(wallet has ${((FUNDS.tradeUgnot - 1) / 1e6).toFixed(2)} GNOT`));
  await tick(io, log, NOW + 29 * 60e3);
  assert.equal(io.priceCalls, 1, "no work at all while paused");
  await tick(io, log, NOW + 31 * 60e3);
  assert.equal(io.priceCalls, 2, "tries again after the pause");
});

test("a pass that has spent its estimate ends without pausing; the next pass reads the real balance", async () => {
  const { lines, log } = fresh();
  const io = fakeChain({ balance: 5e6 }); // room for two worst-case trades
  await tick(io, log, NOW);
  assert.deepEqual(io.bought, [2, 4], "two GNOT trades, then the pass ends");
  assert.doesNotMatch(lines.join("\n"), /paused/, "an estimate never pauses the keeper");
  await tick(io, log, NOW + 60e3);
  assert.equal(io.bought.length, 4, "the next minute it trades again");
});

test("an out-of-funds error from the chain stops the pass and pauses", async () => {
  const { lines, log } = fresh();
  const io = fakeChain({ fail: "std.InsufficientFundsError{abciError:std.abciError{}}" });
  await tick(io, log, NOW);
  assert.deepEqual(io.bought, [2], "one try, not one per market");
  assert.match(lines.join("\n"), /paused 30 min \(out of GNOT/);
  await tick(io, log, NOW + 60e3);
  assert.deepEqual(io.bought, [2]);
});

test("any other failure ends the pass, and failed tries count toward the hourly cap", async () => {
  const { lines, log } = fresh();
  const io = fakeChain({ fail: "Bad status on response: 502" });
  for (let i = 0; i < 10; i++) await tick(io, log, NOW + i * 60e3);
  assert.equal(io.bought.length, 6, "6 tries an hour, failed or not");
  assert.doesNotMatch(lines.join("\n"), /paused/);
  await tick(io, log, NOW + 61 * 60e3);
  assert.equal(io.bought.length, 7, "the cap resets after an hour");
});
