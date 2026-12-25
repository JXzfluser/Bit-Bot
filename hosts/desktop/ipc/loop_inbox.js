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
 *
 * 第 352 轮（起流程接真模型回合）：要模型的流程（wechat-content，needs === "model"）在桌面
 * 起 / 续批时注入 modelTurn —— hosts/shared/loop/model_turn.js，走本机模型网关（llm_gateway 共享实例，
 * 与「外援 Bot 跟随项目模型」同一条路，进程内临时 key、用完吊销）。
 *   - start：先问一句网关能不能用（preflight），不行就如实回 model_gateway_unavailable + hint，
 *     不把「要模型」说成「这条不能跑」；
 *   - answer：要模型才用得上（打回 / 从写稿那步重跑才会再调一次模型），不需要模型的流程不受影响。
 */

function msgOf(err) {
  return String((err && err.message) || err || "loop_inbox_failed");
}

/** 要模型的流程才造 modelTurn（造出来只是包一层，真起网关是在 preflight / 调用时）。 */
function makeModelTurn(dataRoot) {
  try {
    const llmGateway = require("../../shared/llm_gateway");
    const { createModelTurn } = require("../../shared/loop/model_turn");
    return createModelTurn({ dataRoot, gateway: () => llmGateway.getSharedGateway() });
  } catch (_) {
    return null;
  }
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
        modelTurn: makeModelTurn(dataRoot) || undefined,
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
      const loopId = p.loopId || "platform-check";
      let modelTurn;
      try {
        const def = require("../../shared/loop/library").resolveDefinition(dataRoot, loopId);
        if (def && inbox.needsOf(def, dataRoot) === "model") {
          const mt = makeModelTurn(dataRoot);
          if (!mt) return { ok: false, error: "model_turn_unavailable", hint: "这条流程要模型写稿，当前入口没接上模型回合" };
          const pre = await mt.preflight();
          if (!pre.ok) return { ok: false, error: "model_gateway_unavailable", hint: String(pre.message || "本机模型网关没就绪：先去「模型中心」配好模型") };
          modelTurn = mt;
        }
      } catch (_) { /* 解析不出定义就交给 startLoopRun 如实报 unknown_loop */ }
      return await inbox.startLoopRun({
        dataRoot,
        loopId,
        title: p.title,
        input: p.input,
        source: "desktop",
        ...(modelTurn ? { modelTurn } : {}),
      });
    } catch (err) {
      return { ok: false, error: msgOf(err) };
    }
  });
}

module.exports = { register };