"use strict";

/**
 * ipc/autostart.js — 开机自启（登录项）读写 IPC 域。
 *
 * 第 155 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */
const fs = require("fs");
const path = require("path");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const app = ctx.app;
  const AUTOSTART_ENABLED = ctx.autostartEnabled;
  const applyLoginItem = ctx.applyLoginItem;

ipcMain.handle("bitbot:autostart:get", async () => {
  const settings = app.getLoginItemSettings();
  return {
    ok: true,
    openAtLogin: Boolean(settings.openAtLogin),
    wasOpenedAtLogin: Boolean(settings.wasOpenedAtLogin),
    configured: AUTOSTART_ENABLED,
  };
});

ipcMain.handle("bitbot:autostart:set", async (_e, enabled) => {
  return applyLoginItem(Boolean(enabled));
});
}

module.exports = { register };
