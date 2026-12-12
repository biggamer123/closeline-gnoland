"use strict";

// The bot's small public web API (CORS open, JSON only). Markets, receipts and the
// leaderboard are read straight from the realm by the app; the bot only serves:
//   GET  /health                is the bot ticking?
//   GET  /history/<id>          a market's chance over time
//   GET  /launch/preview?asset=[&deadlineMs=]
//   POST /launch                { asset, level, deadlineMs } → opens that market
//   POST /gas                   { address } → a little test GNOT for a new player's fees
//   GET  /price?asset=          a fresh price signed for an order (see src/signer.cjs)

const http = require("node:http");
const history = require("./history.cjs");
const { preview, launch } = require("./launch.cjs");
const signer = require("./signer.cjs");
const { send, balanceUgnot, explain, rpcInUse } = require("./gno.cjs");

// The endpoint is public: small grants and an hourly cap keep the gas wallet from being drained.
const GAS = { grantUgnot: 2_000_000, onlyBelowUgnot: 500_000, perHour: 10 };
const granted = new Map(); // address -> time
let hourStart = Date.now();
let grantsThisHour = 0;

function startWeb({ port, state, log }) {
  const send_ = (res, code, body) => {
    res.writeHead(code, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
    });
    res.end(JSON.stringify(body));
  };
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      let data = "";
      req.on("data", (c) => {
        data += c;
        if (data.length > 4096) reject(new Error("body too large"));
      });
      req.on("end", () => resolve(data));
      req.on("error", reject);
    });
  let launching = false;

  http
    .createServer(async (req, res) => {
      try {
        if (req.method === "OPTIONS") return send_(res, 204, {});
        const url = new URL(req.url, "http://x");
        if (url.pathname === "/health") {
          const ok = Date.now() - state.lastTickOk < 5 * 60_000;
          return send_(res, ok ? 200 : 503, { ok, lastTickOk: new Date(state.lastTickOk).toISOString(), open: state.markets.length, rpc: rpcInUse() });
        }
        if (url.pathname === "/price" && req.method === "GET") {
          try {
            return send_(res, 200, await signer.quote(String(url.searchParams.get("asset") || "").toUpperCase()));
          } catch (e) {
            return send_(res, 503, { error: e.message });
          }
        }
        let m = /^\/history\/(\d+)$/.exec(url.pathname);
        if (m) return send_(res, 200, history.read(m[1]) || []);

        if (url.pathname === "/launch/preview" && req.method === "GET") {
          try {
            const customMs = url.searchParams.get("deadlineMs") ? Number(url.searchParams.get("deadlineMs")) : null;
            return send_(res, 200, await preview(String(url.searchParams.get("asset") || "").toUpperCase(), state.markets, Date.now(), customMs));
          } catch (e) {
            return send_(res, 400, { error: e.message });
          }
        }
        if (url.pathname === "/launch" && req.method === "POST") {
          if (launching) return send_(res, 429, { error: "Another market is being launched. Try again in a few seconds." });
          let body;
          try {
            body = JSON.parse(await readBody(req));
          } catch {
            return send_(res, 400, { error: "bad request" });
          }
          const visitor = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "?").split(",")[0].trim();
          launching = true;
          try {
            const r = await launch(body, visitor, state.markets, log);
            await state.refresh();
            return send_(res, 200, { status: r.status, id: r.market.id });
          } catch (e) {
            return send_(res, 400, { error: e.message });
          } finally {
            launching = false;
          }
        }
        if (url.pathname === "/gas" && req.method === "POST") {
          let address;
          try {
            address = String(JSON.parse(await readBody(req)).address || "");
          } catch {
            return send_(res, 400, { ok: false, reason: "bad request" });
          }
          if (!/^g1[02-9ac-hj-np-z]{38}$/.test(address)) return send_(res, 400, { ok: false, reason: "bad address" });
          const now = Date.now();
          if (now - hourStart > 3600e3) {
            hourStart = now;
            grantsThisHour = 0;
          }
          if ((granted.get(address) ?? 0) > now - 3600e3) return send_(res, 429, { ok: false, reason: "already topped up this hour" });
          if (grantsThisHour >= GAS.perHour) return send_(res, 429, { ok: false, reason: "busy, try again later" });
          const bal = await balanceUgnot(address).catch(() => 0);
          if (bal >= GAS.onlyBelowUgnot) return send_(res, 200, { ok: true, ugnot: 0, reason: "already has enough GNOT" });
          granted.set(address, now);
          grantsThisHour++;
          try {
            await send("gas", address, GAS.grantUgnot);
            return send_(res, 200, { ok: true, ugnot: GAS.grantUgnot });
          } catch (e) {
            granted.delete(address);
            grantsThisHour--;
            return send_(res, 500, { ok: false, reason: explain(e) });
          }
        }
        send_(res, 404, { error: "not found" });
      } catch (e) {
        send_(res, 500, { error: e.message });
      }
    })
    .listen(port, () => log(`web: listening on ${port}`));
}

module.exports = { startWeb };
