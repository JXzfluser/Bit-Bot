"use strict";

/**
 * ipc/computer.js — 电脑使用画面（Computer Use 状态 / 帧 / 接管）IPC 域。
 *
 * 第 155 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */
const fs = require("fs");
const path = require("path");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const surface = ctx.surface;

ipcMain.handle("bitbot:computer:state", async () => {
  try {
    return { ok: true, computer: surface.loadComputer() };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), computer: null };
  }
});

ipcMain.handle("bitbot:computer:frame", async (_e, opts) => {
  try {
    const botId = (opts && opts.bot_id) || "agent-bit";
    const comp = surface.loadComputer();
    const screen = (comp.screens && comp.screens[botId]) || null;
    const framePath = screen && screen.frame_path ? screen.frame_path : null;
    if (!framePath || !fs.existsSync(framePath)) {
      return { ok: false, residual: screen && screen.residual ? screen.residual : "no_frame", frame_path: null, data_url: null };
    }
    const buf = fs.readFileSync(framePath);
    const b64 = buf.toString("base64");
    return { ok: true, frame_path: framePath, data_url: "data:image/png;base64," + b64, at: screen.updated_at || null };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), residual: "frame_error" };
  }
});

ipcMain.handle("bitbot:computer:takeover", async (_e, opts) => {
  try {
    const action = String((opts && opts.action) || "");
    if (action === "begin") return surface.beginTakeover(String(opts.bot_id || "agent-bit"), String(opts.reason || ""));
    if (action === "end") return surface.endTakeover();
    return { ok: false, error: "action must be begin|end" };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});
}

module.exports = { register };
