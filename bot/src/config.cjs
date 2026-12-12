"use strict";

const fs = require("node:fs");
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", "..", ".env"), quiet: true });
const { PublicKey } = require("@solana/web3.js");

const ROOT = path.join(__dirname, "..", "..");
const NETWORK = process.env.NETWORK || "onyx";
const NETWORKS = {
  local: { rpc: "http://127.0.0.1:26657", chainId: "dev", web: "http://127.0.0.1:8888" },
  // Backups are community RPCs for the same chain, used only while the official one is down.
  onyx: { rpc: "https://rpc.onyx.testnets.gno.land:443", backups: ["https://rpc.onyx-1.gno.aviaone.com:443"], chainId: "onyx-1", web: "https://onyx.testnets.gno.land" },
};
const NET = NETWORKS[NETWORK];
if (!NET) throw new Error(`unknown NETWORK ${NETWORK}`);

// The deployer's address namespace: gno.land/{p,r}/<NS>/...
const NS = "g1cme0uz73ppf59x8ndfzys94z4aqg5fv20j7lc7";

/** A role's mnemonic: from <ROLE>_MNEMONIC, else keys/<role>.mnemonic (git-ignored). */
function mnemonic(role) {
  const env = process.env[`${role.toUpperCase()}_MNEMONIC`];
  if (env) return env.trim();
  const file = path.join(ROOT, "keys", `${role}.mnemonic`);
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
  return null;
}

module.exports = {
  ROOT,
  NETWORK,
  RPC: process.env.GNO_RPC || NET.rpc,
  // GNO_RPCS (comma separated) replaces the whole list; GNO_RPC replaces only the first.
  RPCS: process.env.GNO_RPCS ? process.env.GNO_RPCS.split(/[\s,]+/).filter(Boolean) : [process.env.GNO_RPC || NET.rpc, ...(NET.backups || [])],
  CHAIN_ID: NET.chainId,
  WEB: NET.web,
  NS,
  // v2: every order carries a signed price and the realm refuses trades on a stale pool.
  REALM: `gno.land/r/${NS}/closeline2`,
  // v1 markets keep settling until the last one is done; nothing new opens there.
  LEGACY_REALMS: [`gno.land/r/${NS}/closeline`],
  FEED: `gno.land/r/${NS}/feed`,
  mnemonic,
  // On a server, point DATA_DIR at a persistent volume (chance history lives here).
  DATA_DIR: process.env.DATA_DIR || path.join(ROOT, "data"),
  PORT: process.env.PORT ? Number(process.env.PORT) : null,

  // Pyth's sponsored price accounts are read from Solana mainnet (free, no key).
  MAINNET_RPC: process.env.MAINNET_RPC || "https://api.mainnet-beta.solana.com",
  PYTH_PUSH_ORACLE: new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT"),
  PYTH_API_KEY: process.env.PYTH_API_KEY || "",
};
