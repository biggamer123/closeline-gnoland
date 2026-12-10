"use strict";

// The JavaScript pm-AMM must quote exactly what the Gno realm fills. These cases are the
// same reference cases gno/p/pmamm/pmamm_test.gno checks (from @pm-amm/sdk 0.2.0), plus
// the properties a fair pool must have.

const test = require("node:test");
const assert = require("node:assert/strict");
const amm = require("../amm");

const near = (got, want, tol, msg) => assert.ok(Math.abs(got - want) <= tol * Math.max(1, Math.abs(want)), `${msg}: got ${got}, want ${want}`);

test("matches the reference pm-AMM SDK", () => {
  const cases = [
    [100e6, 60e6, 80e6, 5e6, 92766716.24466772, 61064204.7869052],
    [40e6, 90e6, 50e6, 1e6, 40296811.19879658, 83481308.04658833],
    [10e6, 10e6, 25e6, 20e6, 28403589.897247292, 28403589.897247292],
    [500e6, 200e6, 300e6, 50e6, 506212165.9593226, 245925638.5525038],
  ];
  for (const [x, y, L, d, yes, no] of cases) {
    near(d + (x - L * amm.H(amm.solveG((y + d) / L))), yes, 2e-6, "buy YES");
    near(d + (y - L * amm.G(amm.solveH((x + d) / L))), no, 2e-6, "buy NO");
  }
});

// A market as MarketsJSON returns it: 60 test dollars opened at 40%, a day of trading left.
function market(price = 0.4, seed = 60e6, secsLeft = 86400) {
  const u = (() => {
    let lo = -8;
    let hi = 8;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      if (require("../math").Phi(mid) < price) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  })();
  const l = seed / Math.max(amm.H(u), amm.G(u));
  const now = 1_800_000_000;
  return { m: { x: Math.floor(l * amm.H(u)), y: Math.floor(l * amm.G(u)), l0: l / Math.sqrt(secsLeft), lastAccrual: now, tradingEnd: now + secsLeft, status: "open" }, now };
}

test("the pool's price is the opening chance", () => {
  const { m, now } = market(0.4);
  near(amm.chance(m, now), 0.4, 1e-6, "chance");
});

test("liquidity decay leaves the price unchanged", () => {
  const { m, now } = market(0.3);
  near(amm.chance(m, now + 43200), amm.chance(m, now), 1e-6, "price half a day later");
});

test("buying and selling straight back never makes money", () => {
  const { m, now } = market(0.55);
  for (const side of ["yes", "no"]) {
    for (const amount of [10_000, 1e6, 20e6]) {
      const q = amm.quoteBuy(m, side, amount, now);
      const after = side === "yes" ? { ...m, x: m.x - (q.out - (amount - q.fee)), y: m.y + (amount - q.fee) } : { ...m, y: m.y - (q.out - (amount - q.fee)), x: m.x + (amount - q.fee) };
      const back = amm.quoteSell(after, side, q.out, now);
      assert.ok(back.out <= amount, `${side} $${amount / 1e6}: paid ${amount}, got back ${back.out}`);
    }
  }
});

test("bigger trades get worse average prices, and amountToReach hits its target", () => {
  const { m, now } = market(0.5);
  assert.ok(amm.quoteBuy(m, "yes", 1e6, now).avgPrice < amm.quoteBuy(m, "yes", 30e6, now).avgPrice);
  const r = amm.amountToReach(m, "yes", 0.6, 100e6, now);
  assert.ok(r.reaches);
  assert.ok(amm.quoteBuy(m, "yes", r.amount, now).chanceAfter >= 0.6);
  assert.ok(amm.quoteBuy(m, "yes", r.amount - 1, now).chanceAfter < 0.6);
});
