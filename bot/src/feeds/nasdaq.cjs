"use strict";

// Nasdaq's public quote API: real-time last sale and bid/ask for US-listed funds, no key.
// Used for VOO when Pyth Pro has no price (its trial key ends on 14 December 2026).
// Only during US regular hours: the bot never posts it outside them.

async function nasdaqQuote(symbol, assetclass = "etf") {
  const res = await fetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/info?assetclass=${assetclass}`, {
    headers: { "user-agent": "Mozilla/5.0 (closeline bot)", accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Nasdaq ${res.status}`);
  const d = (await res.json())?.data?.primaryData;
  const num = (s) => Number(String(s || "").replace(/[$,]/g, ""));
  const price = num(d?.lastSalePrice);
  const bid = num(d?.bidPrice);
  const ask = num(d?.askPrice);
  if (!(price > 0) || !d?.isRealTime) throw new Error("Nasdaq: no real-time price");
  return { price, conf: bid > 0 && ask > bid ? (ask - bid) / 2 : 0, publishTime: Math.floor(Date.now() / 1000) };
}

module.exports = { nasdaqQuote };
