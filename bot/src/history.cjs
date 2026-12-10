"use strict";

// The chance of every open market over time, for the app's charts. One point every 2 minutes.

const fs = require("node:fs");
const path = require("node:path");
const amm = require("@closeline/shared/amm");
const { DATA_DIR } = require("./config.cjs");

const EVERY_MS = 2 * 60_000;
const MAX_POINTS = 3000;
let lastRecord = 0;

const dir = () => {
  const d = path.join(DATA_DIR, "history");
  fs.mkdirSync(d, { recursive: true });
  return d;
};

function read(id) {
  if (!/^\d{1,8}$/.test(String(id))) return null;
  const file = path.join(dir(), `${id}.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
}

function record(markets, now = Date.now()) {
  if (now - lastRecord < EVERY_MS) return;
  lastRecord = now;
  for (const m of markets) {
    if (m.status !== "open" || now / 1000 > m.tradingEnd) continue;
    const file = path.join(dir(), `${m.id}.json`);
    const pts = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
    pts.push({ t: now, p: Math.round(amm.chance(m, Math.floor(now / 1000)) * 10000) / 10000 });
    fs.writeFileSync(file, JSON.stringify(pts.slice(-MAX_POINTS)));
  }
}

module.exports = { read, record };
