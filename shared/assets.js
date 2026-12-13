"use strict";

// One entry per asset. Adding an asset is one more entry here.
//
// Pyth feed ids were checked against Pyth Benchmarks' feed list on 2026-12-02.
// pythPro ids are Pyth Pro (Lazer) ids from https://pyth.dourolabs.app/v1/symbols, checked
// 2026-12-07; they need PYTH_API_KEY and only work for feeds the key's plan covers.
// vol.source says where the starting volatility comes from:
//   "fred"          an implied-volatility index from FRED (VIX, GVZ), in percent
//   "deribit-dvol"  Deribit's DVOL index for the currency, in percent
//   "realized"      the asset's own past daily moves
// vol.fallback is a yearly volatility used until live data is available.
//
// volMarkets lists the volatility rounds the bot opens for the asset ("daily", "weekly").
// They need prices around the clock, so assets whose feed closes at night or at the weekend
// (VOO, gold, EUR/USD, NVDAx's home market) have none; their volatility bets are the
// Big move and Stays calm bundles built from price tickets.
//
// homeMarket marks assets whose underlying only trades in exchange hours.
// While that market is shut, sigma is multiplied by offHoursVolMult.

const ASSETS = [
  {
    // Gno.land's own token, the headline market. Kraken lists GNOT/USD (checked 2026-12-10,
    // 0.07% spread). The mid of the best bid and ask is used: the book is always current,
    // while the last trade can be minutes old.
    id: "GNOT",
    name: "Gno.land (GNOT)",
    short: "GNOT",
    type: "crypto",
    tier: "B",
    // GNOT's book can thin out: on 13 Dec the half-spread ran 0.95–1.86% (median 1.22%), so
    // tier B's 0.5% limit stopped GNOT prices and new GNOT rounds. GNOT accepts up to 2.5%;
    // the price log's limit for GNOT matches (25,000 ppm). Settlement averages the mid over a
    // whole window, so a wide spread makes it less precise but doesn't bias it one way.
    maxConfidenceRatio: 0.025,
    kraken: { pair: "GNOTUSD", mid: true },
    vol: { source: "realized", history: { kind: "kraken", pair: "GNOTUSD" }, fallback: 1.2 },
    coingecko: "gno-land",
    gridStepPct: 5,
    rounds: ["daily", "weekly"],
    volMarkets: ["daily", "weekly"],
    maxLevels: { weekly: 7, daily: 5 },
    homeMarket: null,
  },
  {
    id: "SOL",
    name: "Solana",
    short: "SOL",
    type: "crypto",
    tier: "A",
    pyth: { feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", symbol: "Crypto.SOL/USD" },
    pythPro: { id: 6, symbol: "Crypto.SOL/USD" },
    // Used when the free Pyth feed is too old to post (it updates about once a minute).
    kraken: { pair: "SOLUSD" },
    vol: { source: "realized", history: { kind: "kraken", pair: "SOLUSD" }, fallback: 0.7 },
    gridStepPct: 5,
    rounds: ["daily", "weekly"],
    volMarkets: ["weekly"],
    homeMarket: null,
  },
  {
    // Vanguard's S&P 500 fund. Priced from Pyth Pro (the free on-chain S&P feeds are stale).
    id: "VOO",
    name: "VOO (S&P 500 fund)",
    short: "VOO",
    type: "index-fund",
    tier: "A",
    pythPro: { id: 1472, symbol: "Equity.US.VOO/USD" },
    // Nasdaq's public quote (real-time last sale and bid/ask), used when Pyth Pro has no price.
    nasdaq: { symbol: "VOO", assetclass: "etf" },
    vol: { source: "fred", series: "VIXCLS", fallback: 0.16 },
    gridStepPct: 1,
    rounds: ["weekly"],
    homeMarket: "US_EQUITY",
    offHoursVolMult: 1.5,
  },
  {
    id: "BTC",
    name: "Bitcoin",
    short: "BTC",
    type: "crypto",
    tier: "A",
    pyth: { feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", symbol: "Crypto.BTC/USD" },
    pythPro: { id: 1, symbol: "Crypto.BTC/USD" },
    // Used when neither Pyth source has a fresh price (for example, the Pyth Pro trial has ended).
    kraken: { pair: "XBTUSD" },
    vol: { source: "deribit-dvol", currency: "BTC", fallback: 0.5 },
    gridStepPct: 2.5,
    rounds: ["weekly"],
    volMarkets: ["daily", "weekly"],
    homeMarket: null,
  },
  {
    id: "XAU",
    name: "Gold",
    short: "Gold",
    type: "metal",
    tier: "A",
    pyth: { feedId: "765d2ba906dbc32ca17cc11f5310a89e9ee1f6420508c63861f2f8ba4ee34bb2", symbol: "Metal.XAU/USD" },
    pythPro: { id: 346, symbol: "Metal.XAU/USD" },
    vol: { source: "fred", series: "GVZCLS", fallback: 0.18 },
    gridStepPct: 1,
    rounds: ["weekly"],
    homeMarket: null,
  },
  {
    id: "EURUSD",
    name: "EUR/USD",
    short: "EUR/USD",
    type: "fx",
    tier: "A",
    pyth: { feedId: "a995d00bb36a63cef7fd2c287dc105fc8f3d93779f062f09551b0af3e81ec30b", symbol: "FX.EUR/USD" },
    pythPro: { id: 327, symbol: "FX.EUR/USD" },
    kraken: { pair: "EURUSD" },
    vol: { source: "realized", history: { kind: "fred", series: "DEXUSEU" }, fallback: 0.07 },
    gridStepPct: 0.5,
    rounds: ["weekly"],
    homeMarket: null,
  },
  {
    id: "JUP",
    name: "Jupiter",
    short: "JUP",
    type: "solana-token",
    tier: "B",
    pyth: { feedId: "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996", symbol: "Crypto.JUP/USD" },
    kraken: { pair: "JUPUSD" },
    vol: { source: "realized", history: { kind: "kraken", pair: "JUPUSD" }, fallback: 0.95 },
    gridStepPct: 5,
    rounds: ["weekly"],
    volMarkets: ["weekly"],
    homeMarket: null,
  },
  {
    id: "NVDAX",
    name: "NVDAx (tokenized Nvidia)",
    short: "NVDAx",
    type: "tokenized-stock",
    tier: "B",
    // The xStocks NVDAx token on Solana, priced from Jupiter (its free Pyth account is stale and
    // the Pyth Pro trial doesn't cover it). Verified token, about $2.3M liquidity on 2026-12-07.
    jupiter: { mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", minLiquidityUsd: 250_000 },
    // No free price history yet: uses the fallback volatility.
    vol: { source: "realized", history: { kind: "pyth-benchmarks" }, fallback: 0.5 },
    gridStepPct: 2.5,
    rounds: ["weekly"],
    homeMarket: "US_EQUITY",
    offHoursVolMult: 1.5,
  },
  {
    id: "OPENAI",
    name: "OpenAI (PreStocks pre-IPO token)",
    short: "OpenAI",
    type: "pre-ipo",
    tier: "C",
    // Priced from Jupiter's price API, which quotes the token per display unit (the same
    // as PreStocks and CoinGecko). Raw pool prices differ: the token uses a Token-2022
    // display multiplier, so pool prices are not used.
    jupiter: { mint: "PreweJYECqtQwBtpxHL171nL2K6umo692gTm7Q3rpgF", minLiquidityUsd: 250_000 },
    vol: { source: "realized", history: { kind: "coingecko", id: "openai-prestocks-2" }, fallback: 1.2 },
    gridStepPct: 5,
    rounds: ["weekly"],
    volMarkets: ["weekly"],
    homeMarket: null,
  },
];

for (const a of ASSETS) a.volMarkets ??= [];

// The code each price source has in the Gno price log (gno/r/feed).
const SOURCE_CODE = { "pyth-onchain": 1, "pyth-pro": 2, kraken: 3, jupiter: 4, nasdaq: 5 };
const SOURCE_NAME = ["", "Pyth (on-chain feed on Solana)", "Pyth Pro", "Kraken ticker", "Jupiter price API", "Nasdaq last sale"];

/** The source code for a price's `via` ("kraken XBTUSD" → 3). */
function sourceCode(via = "") {
  const key = Object.keys(SOURCE_CODE).find((k) => via === k || via.startsWith(k));
  return key ? SOURCE_CODE[key] : 0;
}

const BY_ID = Object.fromEntries(ASSETS.map((a) => [a.id, a]));

function getAsset(id) {
  const a = BY_ID[id];
  if (!a) throw new Error(`Unknown asset ${id}`);
  return a;
}

module.exports = { ASSETS, getAsset, SOURCE_CODE, SOURCE_NAME, sourceCode };
