"use strict";

/**
 * 渲染层自定义协议 `bitbot://`（ADR 0016 P1 / ESM 第一步）。
 *
 * 为什么不再用 loadFile：`file://` 的 origin 是 null，Chromium 会拦掉
 * `<script type="module">` 的 import（CORS: origin 'null'）。要让渲染层能按
 * 原生 ESM 拆模块、又不引入打包链（保留「改完刷新即见」），页面基址必须是
 * 一个 standard + secure 的自定义 scheme —— 同源、相对路径照常解析
 * （`../shared/...` 也能到）。
 *
 * 根目录取 __dirname 的父目录：
 *   开发态   __dirname = hosts/desktop      ⇒ 根 = hosts/（desktop/ 与 shared/ 同在）
 *   打包之后 __dirname = app.asar/desktop   ⇒ 根 = app.asar/（desktop/ 与 shared/ 平铺）
 * 两种形态 URL 都是 `bitbot://app/desktop/<file>`，页面里的相对引用一个字不用改。
 *
 * 旧 file:// 下的 localStorage（机器表缓存等）会因换源而失效 —— 都是缓存，可重建。
 */

const fs = require("fs");
const path = require("path");
const { protocol } = require("electron");

const APP_SCHEME = "bitbot";
const APP_SERVE_ROOT = path.resolve(__dirname, "..");
const APP_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

/* 必须在 app ready 之前登记（Electron 只在 ready 前收特权声明）。 */
try {
  protocol.registerSchemesAsPrivileged([{
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  }]);
} catch (_) { /* 重复登记（热重载/测试）不致命 */ }

/** 页面地址：`bitbot://app/desktop/<file>`（file 是相对 hosts/desktop 的文件名）。 */
function urlFor(file) {
  return `${APP_SCHEME}://app/desktop/${file}`;
}

function serveAppFile(request) {
  try {
    const u = new URL(request.url);
    const rel = decodeURIComponent(u.pathname || "/");
    const full = path.normalize(path.join(APP_SERVE_ROOT, rel));
    const root = APP_SERVE_ROOT.endsWith(path.sep) ? APP_SERVE_ROOT : APP_SERVE_ROOT + path.sep;
    if (!full.startsWith(root)) return new Response("forbidden", { status: 403 });
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return new Response("not found", { status: 404 });
    const body = fs.readFileSync(full);
    return new Response(body, {
      headers: {
        "content-type": APP_MIME[path.extname(full).toLowerCase()] || "application/octet-stream",
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    return new Response("error: " + (err && err.message), { status: 500 });
  }
}

/** ready 之后调一次：把请求接到静态文件上。 */
function attach() {
  protocol.handle(APP_SCHEME, serveAppFile);
}

module.exports = { APP_SCHEME, urlFor, attach };
