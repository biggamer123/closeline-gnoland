"use strict";

// Settlement rule v4 in JavaScript must agree with the realm (gno/r/closeline/settle.gno).

const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../rule");

const prices = (from, to, every, p = 9_000_000_000_000) => {
  const out = [];
  for (let t = from; t <= to; t += every) out.push({ t, p, s: 3 });
  return out;
};

test("coverage: the gap limit is min(2 minutes, a quarter of the window)", () => {
  assert.equal(R.coverage([0, 100, 200, 300, 400, 500, 600, 700, 800, 900], 0, 900).ok, true);
  assert.equal(R.coverage([0, 20, 40], 0, 900).ok, false); // stops early
  assert.equal(R.coverage([0, 30, 60, 90, 120], 0, 120).limit, 30);
});

test("the scheduled window is used when it is covered", () => {
  const log = prices(1000 - 900, 1000, 20);
  const plan = R.planAbove({ deadline: 1000, windowSecs: 900, now: 2000, prices: (a, b) => log.filter((x) => x.t >= a && x.t <= b) });
  assert.equal(plan.how, "scheduled");
  assert.equal(plan.prices.length, 46);
});

test("a gap moves settlement to the next full window, and four gaps make it void", () => {
  const log = [...prices(100, 500, 20), ...prices(1010, 1900, 20, 8_000_000_000_000)];
  const at = (a, b) => log.filter((x) => x.t >= a && x.t <= b);
  assert.equal(R.planAbove({ deadline: 1000, windowSecs: 900, now: 1100, prices: at }), null); // next window still open
  const plan = R.planAbove({ deadline: 1000, windowSecs: 900, now: 1900 + 90, prices: at });
  assert.equal(plan.how, "next window 1");
  assert.equal(plan.average, 8_000_000_000_000);
  const none = R.planAbove({ deadline: 1000, windowSecs: 900, now: 99999, prices: () => [] });
  assert.equal(none.how, "void");
});

test("realized volatility from hourly boundaries", () => {
  // ±1% every hour for 8 hours: ln(1.01)·√(8766) ≈ 93% a year (the realm's test gets the same).
  const log = [];
  for (let i = 0; i <= 8; i++) for (let k = 0; k < 3; k++) log.push({ t: 3600 * i - 200 + k * 60, p: i % 2 ? 101_000_000 : 100_000_000, s: 1 });
  const plan = R.planVol({ start: 0, deadline: 8 * 3600, bucketSecs: 3600, avgSecs: 300, prices: log });
  assert.equal(plan.how, "scheduled");
  assert.ok(plan.realizedBps > 9200 && plan.realizedBps < 9400, String(plan.realizedBps));
});

test("receipt text is byte for byte what the realm hashes", async () => {
  const r = { kind: "above", asset: "BTC", deadline: 1000, windowStart: 100, windowEnd: 1000, how: "scheduled", prices: [[100, 5, 3]], average: 5, markets: [{ id: 7, result: "YES" }] };
  const text = R.receiptText(r);
  assert.equal(text, "closeline:v4\nkind=above asset=BTC deadline=1000 window=100-1000 how=scheduled\np 100 5 3\naverage=5\nm 7 YES\n");
  assert.equal((await R.sha256Hex(text)).length, 64);
});
