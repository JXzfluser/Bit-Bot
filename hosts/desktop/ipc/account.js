"use strict";

/**
 * ipc/account.js — 本地 account profile 读写 IPC 域（GP-74）。
 *
 * 第 157 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 * 依赖 ctx：ipcMain、ffi、surface。
 *
 * Account panel reads/writes the LOCAL profile only (same shared-Host path the
 * kernel effects use; single durable store, never a fake identity).
 * 第 158 轮把 `privacy:status`（§8.5，读 account 状态判断隐私模式）也收进本域。
 */
const { computePrivacyStatus } = require("../../shared/privacy_status");

async function runAccountEffect(ffi, kind, command) {
  try {
    const results = await ffi.executeHostEffects(
      [{ kind, command }],
      { sessionId: "account-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === kind);
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return {
      ok: Boolean(hit && hit.ok),
      refused: Boolean(payload.refused),
      payload,
      error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
    };
  } catch (err) {
    return {
      ok: false,
      payload: {},
      error: String(err && err.message ? err.message : err),
    };
  }
}

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const ffi = ctx.ffi;
  const surface = ctx.surface;

  ipcMain.handle("bitbot:account:status", async () =>
    runAccountEffect(ffi, "account_status", "whoami"),
  );
  ipcMain.handle("bitbot:account:signIn", async (_e, label) =>
    runAccountEffect(ffi, "account_sign_in", String(label || "").trim().replace(/ /g, "+")),
  );
  /* 「我的邮箱」:登记/改一个本地 profile 的收件地址。
     不走 effect —— 这是**用户自己填的地址**,不是模型产生的意图,
     让模型去产生"设置邮箱"这种 intent 反而多一条能被别人触发的路。 */
  ipcMain.handle("bitbot:account:setEmail", async (_e, payload) => {
    try {
      const label = String((payload && payload.label) || "").trim();
      const email = String((payload && payload.email) || "").trim();
      return surface.accountSetEmail(label, email);
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });
  ipcMain.handle("bitbot:account:signOut", async () =>
    runAccountEffect(ffi, "account_sign_out", "local"),
  );
  ipcMain.handle("bitbot:account:switch", async (_e, label) =>
    runAccountEffect(ffi, "account_switch", String(label || "").trim().replace(/ /g, "+")),
  );

  /**
   * GP-106/107 — §8.5 Privacy Mode. Read-only: the real switch lives in the
   * account provider. We report what we can actually observe and say
   * "unavailable · managed by account" otherwise (never a fake "on").
   */
  ipcMain.handle("bitbot:privacy:status", async () => {
    let account = {};
    try {
      const st = await runAccountEffect(ffi, "account_status", "whoami");
      const payload = (st && st.payload) || {};
      account = payload.active || {};
      // The local profile has no provider-issued privacy claim, so nothing here
      // can mark the status verified; `privacy_verified` stays undefined.
    } catch (_) {
      account = {};
    }
    return computePrivacyStatus({ env: process.env, account });
  });
}

module.exports = { register, runAccountEffect };
