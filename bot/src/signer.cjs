"use strict";

// Signed price quotes for orders (see gno/r/closeline2/quote.gno). The app asks the bot for
// the asset's price just before a trade; the bot fetches it fresh, signs
//   closeline-price|<chain id>|<asset>|<price×1e8>|<publish time>
// with its ed25519 key, and the order carries price, time and signature to the realm, which
// checks them and compares the pool with the fair chance at that price.
// The key comes from SIGNER_KEY (hex of a PKCS#8 DER key) or keys/signer.key.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const S = require("@closeline/shared");
const { latestPrices } = require("./feeds/prices.cjs");
const { CHAIN_ID, ROOT } = require("./config.cjs");

const QUOTE_MAX_AGE_SECS = 60; // the realm accepts 90; leave room for the trip to the chain
const CACHE_MS = 2000;

let key = null;
function privateKey() {
  if (key) return key;
  const hex = process.env.SIGNER_KEY || (fs.existsSync(path.join(ROOT, "keys", "signer.key")) ? fs.readFileSync(path.join(ROOT, "keys", "signer.key"), "utf8").trim() : "");
  if (!hex) throw new Error("no price signer key (set SIGNER_KEY)");
  key = crypto.createPrivateKey({ key: Buffer.from(hex, "hex"), format: "der", type: "pkcs8" });
  return key;
}

function publicKeyHex() {
  return crypto.createPublicKey(privateKey()).export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
}

const message = (asset, priceE8, publishTime) => `closeline-price|${CHAIN_ID}|${asset}|${priceE8}|${publishTime}`;

function sign(asset, priceE8, publishTime) {
  return crypto.sign(null, Buffer.from(message(asset, priceE8, publishTime)), privateKey()).toString("hex");
}

const cache = new Map(); // asset -> { at, quote }

/** A fresh signed quote for an asset, or throws with a plain reason. */
async function quote(assetId) {
  const a = S.getAsset(assetId);
  const hit = cache.get(a.id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.quote;
  // Prefer a price under 20 s old from any source; fall back to the oldest the realm accepts.
  let p = (await latestPrices([a], { maxAgeSecs: 20 }))[a.id];
  if (!p || p.error) p = (await latestPrices([a], { maxAgeSecs: QUOTE_MAX_AGE_SECS }))[a.id];
  if (!p || p.error) throw new Error(`${a.short} has no fresh price right now${p?.error ? ` (${p.error})` : ""}`);
  const priceE8 = Math.round(p.price * 1e8);
  const publishTime = Math.floor(p.publishTime);
  const q = { asset: a.id, price: p.price, priceE8, publishTime, source: p.via, sig: sign(a.id, priceE8, publishTime), signer: publicKeyHex() };
  cache.set(a.id, { at: Date.now(), quote: q });
  return q;
}

module.exports = { quote, sign, message, publicKeyHex };
