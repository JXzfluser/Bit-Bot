"use strict";

/**
 * ipc/index.js — 主进程 IPC 域装配器（第 154 轮）。
 *
 * 为什么有它：main.js 原先内联了 165 个 ipcMain.handle，新增/改动一个域只能往
 * 7k 行的文件里塞。现在每个 IPC 域一个文件（ipc/<domain>.js，导出 register(ctx)），
 * 本文件按文件名排序自动装配——新增域不用改加载清单，删文件即下线（热插拔）。
 *
 * ctx 字段（按需取用，别改约定名）：
 *   ipcMain         Electron ipcMain
 *   dataRoot        resolveDataRoot() 的结果（DATA_ROOT）
 *   repoRoot        REPO_ROOT
 *   upsertEnvLocal  upsertDesktopEnvLocal(patch) —— 写 .env.local 并同步 process.env
 *   fs / path       Node 内建（方便 stub）
 *
 * 纪律：
 *   - 域文件只注册 handler，不 require main.js，也不依赖 main.js 的局部状态（都走 ctx）。
 *   - 重复注册同一个通道是 bug：Electron 会抛 "second handler"，装配期就暴露。
 *   - 新增域同时要把通道加进 preload.js 的 API 面，并在 prove_runtime_parity 账本里
 *     补上对应运行时 method（只增不减）。
 */

const fs = require("fs");
const path = require("path");

function listDomains() {
  return fs
    .readdirSync(__dirname)
    .filter((f) => f.endsWith(".js") && f !== "index.js")
    .sort();
}

function registerAll(ctx, opts) {
  const only = opts && Array.isArray(opts.only) ? new Set(opts.only) : null;
  const registered = [];
  for (const name of listDomains()) {
    if (only && !only.has(name)) continue;
    const mod = require(path.join(__dirname, name));
    if (!mod || typeof mod.register !== "function") {
      throw new Error(`ipc domain ${name} must export register(ctx)`);
    }
    mod.register(ctx);
    registered.push(name);
  }
  return registered;
}

module.exports = { registerAll, listDomains };
