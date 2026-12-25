"use strict";

/**
 * ipc/usage.js — 用量周视图 + 语音落盘 IPC 域。
 *
 * 第 155 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */
const fs = require("fs");
const path = require("path");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const surface = ctx.surface;
  const DATA_ROOT = ctx.dataRoot;

ipcMain.handle("bitbot:usage:week", async () => {
  try {
    return { ok: true, usage: surface.weekView() };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:voice:ingest", async (_e, payload) => {
  // Wave G: store the real recording on Host disk; no STT in sandbox → transcript stays null (never faked).
  try {
    const b64 = String((payload && payload.wav_b64) || "");
    if (!b64) return { ok: false, error: "empty wav", residual: "empty_recording" };
    const dir = path.join(DATA_ROOT, "desktop", "voice");
    fs.mkdirSync(dir, { recursive: true });
    const wavPath = path.join(dir, "voice-" + Date.now().toString(36) + ".wav");
    fs.writeFileSync(wavPath, Buffer.from(b64, "base64"));
    return {
      ok: true,
      wav_path: wavPath,
      bytes: fs.statSync(wavPath).size,
      transcript: null,
      residual: "no_stt",
      pretend_transcript: false,
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), residual: "voice_error" };
  }
});
}

module.exports = { register };
