"use strict";

// Jupiter Price API v3 (no key needed for light use: about one request every 2 seconds).
// Used for assets with no Pyth feed, such as PreStocks pre-IPO tokens.

const URL_BASE = "https://api.jup.ag/price/v3";

// The reporter, round opener, keeper and order signer all ask for prices, so requests go out
// one at a time at most every 2.1 s, an answer is reused for 5 s, and a 429 is retried once.
const GAP_MS = 2_100;
const CACHE_MS = 5_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cache = new Map(); // sorted mints -> { at, out }
let lastAt = 0;
let queue = Promise.resolve();

/** Prices by mint: { [mint]: { price, liquidity, publishTime } }. Mints with no reliable price are left out. */
async function jupiterPrices(mints) {
  const key = [...mints].sort().join(",");
  const run = async () => {
    const c = cache.get(key);
    if (c && Date.now() - c.at < CACHE_MS) return c.out;
    for (let attempt = 0; ; attempt++) {
      const wait = lastAt + GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastAt = Date.now();
      const res = await fetch(`${URL_BASE}?ids=${mints.join(",")}`, { signal: AbortSignal.timeout(15_000) });
      if (res.status === 429 && attempt === 0) {
        await sleep(2_500);
        continue;
      }
      if (!res.ok) throw new Error(`Jupiter ${res.status}`);
      const body = await res.json();
      const now = Math.floor(Date.now() / 1000);
      const out = {};
      for (const mint of mints) {
        const p = body[mint];
        if (p && p.usdPrice > 0) out[mint] = { price: p.usdPrice, liquidity: p.liquidity ?? 0, publishTime: now };
      }
      cache.set(key, { at: Date.now(), out });
      return out;
    }
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

module.exports = { jupiterPrices };
