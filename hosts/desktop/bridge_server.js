"use strict";

/**
 * Bit Bot local bridge — a very small loopback HTTP surface over the existing
 * Electron preload API. It exists so an external open-source desktop UI
 * (Orkas in this round) can drive the real product core without copying
 * sessions/rooms/tasks logic into a second frontend.
 *
 * Security model:
 *   - 127.0.0.1 only, never 0.0.0.0;
 *   - a random per-launch token in data/desktop/bridge.json (0600);
 *   - only an explicit allow-list of window.bitbot methods can be called;
 *   - never disables contextIsolation or exposes raw ipcRenderer.
 *
 * Start with BITBOT_BRIDGE=1. Off by default so a normal product launch does
 * not open an extra local port.
 */

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const MAX_BODY = 8 * 1024 * 1024;

const ALLOWED = new Map([
  ["turn", "turn"],
  ["sessions.list", "sessions.list"],
  ["sessions.get", "sessions.get"],
  ["sessions.create", "sessions.create"],
  ["bots.list", "bots.list"],
  ["rooms.list", "rooms.list"],
  ["rooms.orchestrate", "rooms.orchestrate"],
  ["tasks.list", "tasks.list"],
  ["readArtifact", "readArtifact"],
  ["openArtifact", "openArtifact"],
  ["settings.get", "settings.get"],
]);

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("body_too_large"), { code: "BODY_TOO_LARGE" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch (err) {
        reject(Object.assign(new Error("invalid_json"), { code: "INVALID_JSON" }));
      }
    });
    req.on("error", reject);
  });
}

function bridgeFilePath(dataRoot) {
  return path.join(dataRoot, "desktop", "bridge.json");
}

function startBitBotBridge({ dataRoot, productVersion, getWindow, log }) {
  if (!dataRoot) throw new Error("bridge: dataRoot is required");
  const token = crypto.randomBytes(32).toString("hex");
  const startedAt = new Date().toISOString();
  let server = null;
  let port = 0;

  function windowOrThrow() {
    const win = getWindow();
    if (!win || win.isDestroyed()) {
      throw Object.assign(new Error("bitbot_window_unavailable"), { code: "WINDOW_UNAVAILABLE" });
    }
    return win;
  }

  function call(method, args) {
    const methodName = ALLOWED.get(method);
    if (!methodName) {
      throw Object.assign(new Error("method_not_allowed"), { code: "METHOD_NOT_ALLOWED" });
    }
    const win = windowOrThrow();
    const argsLiteral = JSON.stringify(Array.isArray(args) ? args : []);
    // The preload API is the product contract. Calling it here keeps session
    // persistence, room fan-out, host effects and artifact checks on the same
    // path the Bit Bot window itself uses.
    const code = `window.bitbot.${methodName}(...${argsLiteral})`;
    return win.webContents.executeJavaScript(code, false);
  }

  async function state() {
    const win = windowOrThrow();
    return win.webContents.executeJavaScript(
      `(async () => {
        const [bots, sessions, rooms, tasks, settings] = await Promise.all([
          window.bitbot.bots.list(),
          window.bitbot.sessions.list(),
          window.bitbot.rooms.list(),
          window.bitbot.tasks.list(),
          window.bitbot.settings.get(),
        ]);
        return { ok: true, bots, sessions, rooms, tasks, settings };
      })()`,
      false,
    );
  }

  function authorized(req) {
    const header = String(req.headers["x-bitbot-token"] || "");
    const a = Buffer.from(header);
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async function handle(req, res) {
    try {
      if (req.method === "GET" && req.url === "/health") {
        return json(res, 200, {
          ok: true,
          service: "bitbot-bridge",
          version: 1,
          product_version: productVersion || "",
          pid: process.pid,
          started_at: startedAt,
        });
      }
      if (!authorized(req)) return json(res, 401, { ok: false, error: "unauthorized" });

      if (req.method === "GET" && req.url === "/state") {
        return json(res, 200, { ok: true, data: await state() });
      }

      if (req.method === "POST" && req.url === "/call") {
        const body = await readBody(req);
        const method = String(body.method || "");
        const args = Array.isArray(body.args) ? body.args : [];
        const result = await call(method, args);
        return json(res, 200, { ok: true, result });
      }

      return json(res, 404, { ok: false, error: "not_found" });
    } catch (err) {
      const code = (err && err.code) || "BRIDGE_ERROR";
      return json(res, 500, {
        ok: false,
        error: code,
        message: String((err && err.message) || err),
      });
    }
  }

  server = http.createServer(handle);
  server.on("error", (err) => {
    if (log) log(`[bridge] error ${err && err.message}`);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      port = server.address().port;
      const file = bridgeFilePath(dataRoot);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        JSON.stringify({
          ok: true,
          service: "bitbot-bridge",
          port,
          token,
          pid: process.pid,
          started_at: startedAt,
          product_version: productVersion || "",
        }, null, 2) + "\n",
        { mode: 0o600 },
      );
      if (log) log(`[bridge] listening 127.0.0.1:${port} token_file=${file}`);
      resolve({
        port,
        token,
        file,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

module.exports = { startBitBotBridge, bridgeFilePath };
