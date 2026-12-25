"use strict";

/**
 * ipc/loop_inbox.js — LOOP 收件箱 IPC 域（第 345 轮）。
 *
 * 三个通道，与运行时方法一一对应（hosts/shared/loop_methods.js），业务都在
 * hosts/shared/loop/inbox_service.js：
 *   bitbot:loop-inbox:list    → loop.inbox.list     只读：今天需要你决定什么
 *   bitbot:loop-inbox:answer  → loop.inbox.answer   写：对一个停在 gate 的 run 做决定
 *   bitbot:loop-inbox:start   → loop.inbox.start    写：起一条流程（内置或库里的）
 *   bitbot:loop-inbox:promote → loop.promote        写：把一条跑成功的 run 固化成一个版本化 LOOP
 *
 * 纪律同 ipc/index.js：只依赖 ctx.ipcMain / ctx.dataRoot，不 require main.js。
 */

function msgOf(err) {
  return String((err && err.message) || err || "loop_inbox_failed");
}

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const dataRoot = ctx.dataRoot;

  ipcMain.handle("bitbot:loop-inbox:list", async (_e, payload) => {
    try {
      const inbox = require("../../shared/loop/inbox_service");
      return inbox.listInbox({ dataRoot, limit: payload && payload.limit });
    } catch (err) {
      return { ok: false, error: msgOf(err) };
    }
  });

  ipcMain.handle("bitbot:loop-inbox:answer", async (_e, payload) => {
    try {
      const inbox = require("../../shared/loop/inbox_service");
      const p = payload || {};
      return await inbox.answerGate({
        dataRoot,
        runId: p.runId,
        action: p.action,
        goto: p.goto,
        node: p.node,
        note: p.note,
      });
    } catch (err) {
      return { ok: false, error: msgOf(err) };
    }
  });

  /* 第 346 轮：把一条跑成功的 run 固化成一个版本化 LOOP（写 <dataRoot>/loops/definitions/<id>.json）。 */
  ipcMain.handle("bitbot:loop-inbox:promote", async (_e, payload) => {
    try {
      const inbox = require("../../shared/loop/inbox_service");
      const p = payload || {};
      return inbox.promoteRun({ dataRoot, runId: p.runId, id: p.id, title: p.title });
    } catch (err) {
      return { ok: false, error: msgOf(err) };
    }
  });

  ipcMain.handle("bitbot:loop-inbox:start", async (_e, payload) => {
    try {
      const inbox = require("../../shared/loop/inbox_service");
      const p = payload || {};
      return await inbox.startLoopRun({
        dataRoot,
        loopId: p.loopId || "platform-check",
        title: p.title,
        input: p.input,
        source: "desktop",
      });
    } catch (err) {
      return { ok: false, error: msgOf(err) };
    }
  });
}

module.exports = { register };