"use strict";

// Closeline markets as the realm reports them (MarketsJSON), plus small helpers.

const { evalJSON, REALM } = require("./gno.cjs");

/** Markets not yet settled (including ones past their deadline, waiting for Settle). */
const listOpen = (pkg = REALM) => evalJSON(pkg, 'MarketsJSON("open", 0)');

/** Every market whose deadline is at or after `sinceSecs`. */
const listSince = (sinceSecs, pkg = REALM) => evalJSON(pkg, `MarketsJSON("all", ${Math.floor(sinceSecs)})`);

/** Markets that settle together: same kind, asset, deadline and rule. */
const groupKey = (m) => `${m.kind}|${m.asset}|${m.deadline}|${m.windowSecs}|${m.start}|${m.bucketSecs}`;

function groups(markets) {
  const out = new Map();
  for (const m of markets) {
    const k = groupKey(m);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(m);
  }
  return out;
}

module.exports = { listOpen, listSince, groupKey, groups };
