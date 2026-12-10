"use strict";

// The pm-AMM as the Gno realm runs it (gno/p/pmamm and gno/r/closeline/market.gno),
// in JavaScript, so the app and the keeper can quote a trade before sending it.
//
// A market from MarketsJSON() carries x, y (pool YES and NO tickets, in units),
// l0 and lastAccrual. Liquidity decays as L = L0·√(tradingEnd − t); the realm shrinks
// the pool by the same factor before every trade, which leaves the price unchanged.

const { Phi, phi } = require("./math");

const ONE = 1_000_000; // one test dollar, and one ticket
const FEE_BPS = 200;
const Z_CLAMP = 5.9;

const G = (u) => u * Phi(u) + phi(u); // y / L on the curve
const H = (u) => G(u) - u; // x / L on the curve

/** u with G(u) = t (t > 0): Newton inside a bisection bracket, as the realm does. */
function solveG(t) {
  let lo = t > 0.4 ? t - 0.4 : -40;
  let hi = t;
  let u = hi - 0.2;
  if (u < lo) u = (lo + hi) / 2;
  for (let i = 0; i < 100; i++) {
    const p = Phi(u);
    const f = u * p + phi(u) - t;
    if (f > 0) hi = u;
    else lo = u;
    let next = u - f / p;
    if (!(next > lo && next < hi)) next = (lo + hi) / 2;
    if (Math.abs(next - u) <= 1e-13 * Math.max(1, Math.abs(u))) return next;
    u = next;
  }
  return u;
}
const solveH = (t) => -solveG(t);
const clampZ = (z) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));

/** Liquidity at unix second t. */
function liquidity(m, t) {
  const tt = Math.min(t, m.tradingEnd);
  return m.l0 * Math.sqrt(Math.max(m.tradingEnd - tt, 1));
}

/** The pool as the realm will see it at unix second t (after accrual). */
function poolAt(m, t = Math.floor(Date.now() / 1000)) {
  const tt = Math.min(t, m.tradingEnd);
  const l = liquidity(m, tt);
  if (tt <= m.lastAccrual) return { x: m.x, y: m.y, l };
  const scale = l / liquidity(m, m.lastAccrual);
  return { x: Math.floor(m.x * scale), y: Math.floor(m.y * scale), l };
}

/** Price of a YES ticket (0..1). */
function chance(m, t) {
  if (m.status === "settled") return m.result === "YES" ? 1 : m.result === "NO" ? 0 : 0.5;
  const p = poolAt(m, t);
  return p.l > 0 ? Phi((p.y - p.x) / p.l) : 0.5;
}

/** Tickets a buy of `amount` units returns. side "yes" | "no". */
function quoteBuy(m, side, amount, t) {
  const { x, y, l } = poolAt(m, t);
  const fee = Math.floor((amount * FEE_BPS) / 10_000);
  const net = amount - fee;
  let fromPool;
  if (side === "yes") fromPool = Math.min(Math.floor(x - l * H(solveG((y + net) / l))), x);
  else fromPool = Math.min(Math.floor(y - l * G(solveH((x + net) / l))), y);
  fromPool = Math.max(fromPool, 0);
  const out = net + fromPool;
  const after = side === "yes" ? { x: x - fromPool, y: y + net } : { x: x + net, y: y - fromPool };
  return { out, fee, avgPrice: amount > 0 ? amount / out : 0, chanceAfter: Phi((after.y - after.x) / l) };
}

/** Dollars (units) selling `amount` tickets returns. */
function quoteSell(m, side, amount, t) {
  const { x, y, l } = poolAt(m, t);
  let c;
  if (side === "yes") c = Math.min(Math.floor(y - l * G(clampZ((y - x - amount) / l))), y);
  else c = Math.min(Math.floor(x - l * H(clampZ((y - x + amount) / l))), x);
  c = Math.max(Math.min(c, amount), 0);
  const fee = Math.floor((c * FEE_BPS) / 10_000);
  const after = side === "yes" ? { x: x + amount - c, y: y - c } : { x: x - c, y: y + amount - c };
  return { out: c - fee, fee, chanceAfter: Phi((after.y - after.x) / l) };
}

/** minOut for a quote with a slippage tolerance (default 1%). */
const minOut = (q, slippageBps = 100) => Math.floor((q.out * (10_000 - slippageBps)) / 10_000);

/** Smallest buy (units, ≤ maxAmount) that moves the YES price to `target`. */
function amountToReach(m, side, target, maxAmount, t) {
  const raises = side === "yes";
  const reached = (amt) => {
    const c = quoteBuy(m, side, amt, t).chanceAfter;
    return raises ? c >= target : c <= target;
  };
  const max = Math.floor(maxAmount);
  if (max <= 0) return { amount: 0, reaches: false };
  if (!reached(max)) return { amount: max, reaches: false };
  let lo = 0;
  let hi = max;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (reached(mid)) hi = mid;
    else lo = mid;
  }
  return { amount: hi, reaches: true };
}

/** Dollars (units) needed to receive at least `tickets` from a buy, or null if over maxIn. */
function amountForTickets(m, side, tickets, maxIn, t) {
  if (tickets <= 0) return 0;
  const max = Math.floor(maxIn);
  if (quoteBuy(m, side, max, t).out < tickets) return null;
  let lo = 0;
  let hi = max;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (quoteBuy(m, side, mid, t).out >= tickets) hi = mid;
    else lo = mid;
  }
  return hi;
}

module.exports = { ONE, FEE_BPS, G, H, solveG, solveH, liquidity, poolAt, chance, quoteBuy, quoteSell, minOut, amountToReach, amountForTickets };
