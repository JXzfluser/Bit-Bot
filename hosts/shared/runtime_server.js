"use strict";

/**
 * Bit Bot 运行时 HTTP 面 —— 服务端主进程，不依赖 Electron。
 *
 * 为什么要有它：桌面壳（Electron）现在同时是「界面」和「宿主」，所以它只能待在
 * 有 GUI 的机器上，搬服务器就得 xvfb。这一层把「宿主」抽出来：数据层、内核、
 * 定时守护都住在这里，Electron / 浏览器 / 手机都只是客户端。
 *
 * 设计口径：
 *   - 与 Electron **共用同一份** sessions / product_surface，不抄业务逻辑；
 *   - 默认只绑 127.0.0.1，鉴权用共享 token（BITBOT_RUNTIME_TOKEN），常量时间比较；
 *   - 没有 token 就拒绝启动（除非显式 BITBOT_RUNTIME_ALLOW_ANON=1，用于本机调试）；
 *   - 方法表是白名单，未知方法一律 404，不做「反射式」调用；
 *   - 本文件先只开只读方法：写侧要等单写者仲裁落地（阶段 2），
 *     否则两个进程写同一份 data/ 只会把偶发问题换个地方偶发。
 *
 * 启：
 *   BITBOT_RUNTIME_TOKEN=$(openssl rand -hex 32) node hosts/shared/runtime_server.js
 * 验：
 *   curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:18768/healthz
 */

const http = require("http");
const path = require("path");
const crypto = require("crypto");

const REPO_ROOT = path.resolve(__dirname, "../..");
const DATA_ROOT = process.env.BITBOT_DATA_ROOT
  ? path.resolve(process.env.BITBOT_DATA_ROOT)
  : path.join(REPO_ROOT, "data");

const PORT = Number(process.env.BITBOT_RUNTIME_PORT || 18768);
const HOST = String(process.env.BITBOT_RUNTIME_HOST || "127.0.0.1");
const TOKEN = String(process.env.BITBOT_RUNTIME_TOKEN || "").trim();
const ALLOW_ANON = String(process.env.BITBOT_RUNTIME_ALLOW_ANON || "") === "1";
const MAX_BODY = 8 * 1024 * 1024;

/* ---- 数据层：与桌面宿主同一份实现 ---------------------------------- */

function loadStores() {
  const { getSessionStore } = require("../desktop/sessions");
  const { createProductSurface } = require("../desktop/product_surface");
  const sessions = getSessionStore(REPO_ROOT, { dataRoot: DATA_ROOT });
  const surface = createProductSurface(REPO_ROOT, { dataRoot: DATA_ROOT, sessions });
  return { sessions, surface };
}

/* ---- 方法表 --------------------------------------------------------- */

/**
 * 每个方法都只是把桌面宿主里同名 IPC 的**同一段逻辑**搬过来：
 * 桌面侧 `ipcMain.handle("bitbot:rooms:list", …)` 调的就是 surface.roomsStoreStatus()，
 * 这里调的是同一个函数。运输层不同，业务实现只有一份。
 */
function buildMethods({ sessions, surface }) {
  const ok = (payload) => ({ ok: true, ...payload });

  const methods = new Map();

  methods.set("sessions.list", {
    write: false,
    run: async () => sessions.list(),
  });

  methods.set("sessions.get", {
    write: false,
    run: async (id) => sessions.get(String(id || "")),
  });

  methods.set("bots.list", {
    write: false,
    run: async () => {
      try {
        return surface.listBotsView();
      } catch (err) {
        return {
          ok: false,
          error: String((err && err.message) || err),
          bots: [],
          hidden_bots: [],
        };
      }
    },
  });

  methods.set("rooms.list", {
    write: false,
    run: async () => {
      try {
        // 坏掉的 rooms.json 不能报成「一个群都没有」——读不到就说读不到。
        const st = surface.roomsStoreStatus();
        if (!st || !st.ok) {
          return {
            ok: false,
            error: (st && st.error) || "rooms_store_unreadable",
            rooms: { version: 1, rooms: [] },
          };
        }
        return ok({ rooms: st.rooms });
      } catch (err) {
        return {
          ok: false,
          error: String((err && err.message) || err),
          rooms: { version: 1, rooms: [] },
        };
      }
    },
  });

  methods.set("tasks.list", {
    write: false,
    run: async () => {
      try {
        return ok({ tasks: surface.listTasks() });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), tasks: [] };
      }
    },
  });

  methods.set("settings.get", {
    write: false,
    run: async () => {
      try {
        // 桌面侧还会并上 nativeTheme.themeSource —— 那是 Electron 的叶子能力，
        // 服务端没有主题概念，如实缺省而不是编一个值出来。
        return ok({ settings: surface.getSettings(), theme_source: null });
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    },
  });

  return methods;
}

/* ---- HTTP ----------------------------------------------------------- */

function timingSafeEqual(a, b) {
  const x = Buffer.from(String(a || ""), "utf8");
  const y = Buffer.from(String(b || ""), "utf8");
  if (x.length !== y.length) return false;
  try {
    return crypto.timingSafeEqual(x, y);
  } catch (_) {
    return false;
  }
}

function authorized(req) {
  if (ALLOW_ANON && !TOKEN) return true;
  const header = String(req.headers.authorization || "");
  const m = /^Bearer\s+(.+)$/i.exec(header);
  if (!m) return false;
  return timingSafeEqual(m[1].trim(), TOKEN);
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": body.length,
    "cache-control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function createRuntimeServer(opts = {}) {
  const stores = opts.stores || loadStores();
  const methods = buildMethods(stores);
  const startedAt = Date.now();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;

    if (p === "/healthz" && (req.method === "GET" || req.method === "HEAD")) {
      // 健康检查不鉴权：systemd / 探针要能在没有 token 的情况下判活。
      // 只回计数与版本，不回任何业务数据。
      return sendJson(res, 200, {
        ok: true,
        schema: 1,
        pid: process.pid,
        uptime_ms: Date.now() - startedAt,
        data_root: DATA_ROOT,
        methods: methods.size,
        auth: TOKEN ? "bearer" : "anon",
      });
    }

    if (p === "/methods" && req.method === "GET") {
      if (!authorized(req)) return sendJson(res, 401, { ok: false, error: "unauthorized" });
      return sendJson(res, 200, {
        ok: true,
        methods: [...methods.entries()].map(([name, m]) => ({ name, write: Boolean(m.write) })),
      });
    }

    if (p === "/rpc" && req.method === "POST") {
      if (!authorized(req)) return sendJson(res, 401, { ok: false, error: "unauthorized" });
      let payload = null;
      try {
        payload = JSON.parse(await readBody(req));
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: String((err && err.message) || err) });
      }
      const method = String((payload && payload.method) || "");
      const args = Array.isArray(payload && payload.args) ? payload.args : [];
      const hit = methods.get(method);
      if (!hit) {
        return sendJson(res, 404, { ok: false, error: "unknown_method", method });
      }
      try {
        const result = await hit.run(...args);
        return sendJson(res, 200, { ok: true, method, result });
      } catch (err) {
        // 异常要说出口，不吞成空结果 —— 这正是这一轮在修的那类问题。
        return sendJson(res, 200, {
          ok: false,
          method,
          error: String((err && err.message) || err),
        });
      }
    }

    return sendJson(res, 404, { ok: false, error: "not_found", path: p });
  });

  return {
    server,
    methods,
    stores,
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(PORT, HOST, () => {
          server.removeListener("error", reject);
          resolve({ host: HOST, port: PORT });
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

module.exports = { createRuntimeServer, loadStores, DATA_ROOT, REPO_ROOT };

if (require.main === module) {
  if (!TOKEN && !ALLOW_ANON) {
    process.stderr.write(
      "[runtime] 拒绝启动：BITBOT_RUNTIME_TOKEN 未设置。\n" +
        "  生成一把：export BITBOT_RUNTIME_TOKEN=$(openssl rand -hex 32)\n" +
        "  本机调试可显式放开：BITBOT_RUNTIME_ALLOW_ANON=1\n",
    );
    process.exit(2);
  }
  const app = createRuntimeServer();
  app
    .listen()
    .then(({ host, port }) => {
      process.stderr.write(
        `[runtime] listening http://${host}:${port}  data=${DATA_ROOT}  methods=${app.methods.size}\n`,
      );
    })
    .catch((err) => {
      process.stderr.write(`[runtime] 启动失败：${(err && err.message) || err}\n`);
      process.exit(1);
    });

  const stop = () => {
    app.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
