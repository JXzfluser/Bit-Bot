"use strict";

/**
 * ipc/links.js — 外链打开 / 审计路径 IPC 域（GP-94）。
 *
 * 第 159 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 * 依赖 ctx：ipcMain、links（createLinkOpen 实例；main.js 的 window-open / will-navigate
 * 拦截也用同一个实例，所以实例仍在 main.js 创建并注入）。
 */

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const links = ctx.links;
  if (!links || typeof links.open !== "function") {
    throw new Error("ipc/links.js: register(ctx) 缺 links 实例");
  }

  ipcMain.handle("bitbot:links:open", async (_e, payload) => {
    const p = payload || {};
    return links.open(p.url, { source: p.source || "renderer-link", sessionId: p.sessionId });
  });

  ipcMain.handle("bitbot:links:auditPath", async () => ({ ok: true, path: links.auditPath }));
}

module.exports = { register };
