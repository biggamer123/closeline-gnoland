"use strict";

// Settlement rule v4 in JavaScript: the same rule gno/r/closeline/settle.gno runs on-chain.
// Verify (in the app and bot/scripts/verify.cjs) rebuilds a receipt from the public price
// log with this code and checks it against what the realm stored.

const RULE_VERSION = 4;
const SETTLE_DELAY_SECS = 90;
const MAX_GAP_SECS = 120;
const MAX_EXTRA_WINDOWS = 4;
const MIN_PRICES = 3;
const VOL_MIN_COVERAGE = 0.9;
const SECS_PER_YEAR = 365.25 * 24 * 3600;

/** Coverage of [start, end] by publish times (seconds), as the realm checks it. */
function coverage(times, start, end) {
  const limit = Math.min(MAX_GAP_SECS, Math.trunc((end - start) / 4));
  let prev = start;
  let largest = 0;
  for (const t0 of times) {
    const t = Math.min(Math.max(t0, start), end);
    if (t - prev > largest) largest = t - prev;
    prev = t;
  }
  if (end - prev > largest) largest = end - prev;
  return { ok: times.length >= MIN_PRICES && largest <= limit, largest, limit, count: times.length, text: `${times.length} prices, largest gap ${largest}s (limit ${limit}s)` };
}

/** Integer mean of prices ×1e8, truncated like the realm's int64 division. */
function averageE8(pricesE8) {
  const sum = pricesE8.reduce((s, p) => s + BigInt(p), 0n);
  return Number(sum / BigInt(pricesE8.length));
}

/**
 * The "above" rule. prices(start, end) returns [{ t, p, s }] published in [start, end].
 * Returns { how, start, end, prices, average } or { how: "void" } or null (wait).
 */
function planAbove({ deadline, windowSecs, now, prices }) {
  for (let k = 0; k <= MAX_EXTRA_WINDOWS; k++) {
    const start = k === 0 ? deadline - windowSecs : deadline + (k - 1) * windowSecs;
    const end = k === 0 ? deadline : deadline + k * windowSecs;
    if (now < end + SETTLE_DELAY_SECS) return null;
    const ps = prices(start, end);
    if (coverage(ps.map((x) => x.t), start, end).ok) {
      return { how: k === 0 ? "scheduled" : `next window ${k}`, start, end, prices: ps, average: averageE8(ps.map((x) => x.p)) };
    }
  }
  return { how: "void", start: deadline - windowSecs, end: deadline, prices: [] };
}

/** The volatility rule over all prices published in [start − avgSecs, deadline]. */
function planVol({ start, deadline, bucketSecs, avgSecs, prices }) {
  const n = Math.trunc((deadline - start) / bucketSecs);
  const boundaries = [];
  let present = 0;
  for (let i = 0; i <= n; i++) {
    const t = start + i * bucketSecs;
    const ps = prices.filter((x) => x.t >= t - avgSecs && x.t <= t);
    const b = { t, p: 0, n: ps.length };
    if (ps.length) {
      b.p = averageE8(ps.map((x) => x.p));
      present++;
    }
    boundaries.push(b);
  }
  const need = Math.ceil(VOL_MIN_COVERAGE * (n + 1));
  if (!boundaries[0].p || !boundaries[n].p || present < need) return { how: "void", boundaries, realizedBps: 0 };
  let sumSq = 0;
  let span = 0;
  let last = null;
  for (const b of boundaries) {
    if (!b.p) continue;
    if (last) {
      const r = Math.log(b.p / last.p);
      sumSq += r * r;
      span += b.t - last.t;
    }
    last = b;
  }
  const rv = Math.sqrt(sumSq / (span / SECS_PER_YEAR));
  return { how: "scheduled", boundaries, realizedBps: Math.floor(rv * 10_000) };
}

/** The receipt's canonical text, byte for byte as Receipt.Text() in settle.gno. */
function receiptText(r) {
  let s = `closeline:v${RULE_VERSION}\nkind=${r.kind} asset=${r.asset} deadline=${r.deadline} window=${r.windowStart}-${r.windowEnd} how=${r.how}\n`;
  for (const [t, p, src] of r.prices || []) s += `p ${t} ${p} ${src}\n`;
  for (const [t, p, n] of r.boundaries || []) s += `b ${t} ${p} ${n}\n`;
  s += r.kind === "vol" ? `realized=${r.realizedBps}\n` : `average=${r.average}\n`;
  for (const m of r.markets || []) s += `m ${m.id} ${m.result}\n`;
  return s;
}

async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Checks a receipt (ReceiptJSON) against the public price log.
 * logPrices: [{ t, p, s }] for the asset, covering the receipt's window (and, for an
 * "above" receipt that moved windows, the scheduled window and every window up to it).
 * Returns [{ name, ok, detail }].
 */
async function verifyReceipt(r, logPrices) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  const text = receiptText(r);
  const hash = await sha256Hex(text);
  add("Fingerprint matches the receipt", hash === r.hash, `SHA-256 ${hash.slice(0, 16)}…`);
  add("Receipt text matches the realm's", !r.text || r.text === text, r.text ? "rebuilt byte for byte" : "no text to compare");
  const inRange = (a, b) => logPrices.filter((x) => x.t >= a && x.t <= b);
  if (r.kind === "vol") {
    const plan = planVol({ start: r.windowStart, deadline: r.windowEnd, bucketSecs: r.bucketSecs, avgSecs: r.windowSecs, prices: logPrices });
    const same = plan.boundaries.length === r.boundaries.length && plan.boundaries.every((b, i) => b.p === r.boundaries[i][1] && b.n === r.boundaries[i][2]);
    add("Boundary prices rebuild from the price log", same, `${plan.boundaries.length} boundaries`);
    add("Realized volatility follows from them", plan.how === r.how && Math.abs(plan.realizedBps - r.realizedBps) <= 1, `${(plan.realizedBps / 100).toFixed(2)}% a year`);
    for (const m of r.markets) {
      const want = r.how === "void" ? "VOID" : r.realizedBps >= m.strikeBps ? "YES" : "NO";
      add(`Market #${m.id} result`, want === m.result, `${m.result} (strike ${(m.strikeBps / 100).toFixed(2)}%)`);
    }
    return checks;
  }
  const plan = planAbove({ deadline: r.deadline, windowSecs: r.windowSecs, now: Infinity, prices: inRange });
  add("Window follows the rule", plan.how === r.how && plan.start === r.windowStart, `${plan.how}, ${new Date(plan.start * 1000).toISOString()} to ${new Date(plan.end * 1000).toISOString()}`);
  const logged = inRange(r.windowStart, r.windowEnd);
  const same = logged.length === r.prices.length && logged.every((x, i) => x.t === r.prices[i][0] && x.p === r.prices[i][1] && x.s === r.prices[i][2]);
  add("Every price in the window is in the receipt, and nothing else", same, `${logged.length} prices in the log, ${r.prices.length} in the receipt`);
  const cov = coverage(r.prices.map((x) => x[0]), r.windowStart, r.windowEnd);
  add("Prices cover the window (no long gaps)", r.how === "void" || cov.ok, cov.text);
  if (r.how !== "void") {
    const avg = averageE8(r.prices.map((x) => x[1]));
    add("Average is the mean of the prices", avg === r.average, (avg / 1e8).toString());
  }
  for (const m of r.markets) {
    const want = r.how === "void" ? "VOID" : r.average >= m.level ? "YES" : "NO";
    add(`Market #${m.id} result`, want === m.result, `${m.result} (level ${m.level / 1e8})`);
  }
  return checks;
}

module.exports = { RULE_VERSION, SETTLE_DELAY_SECS, MAX_GAP_SECS, MAX_EXTRA_WINDOWS, MIN_PRICES, coverage, averageE8, planAbove, planVol, receiptText, sha256Hex, verifyReceipt };
