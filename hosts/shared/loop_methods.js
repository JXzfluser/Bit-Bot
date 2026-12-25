"use strict";

/**
 * loop_methods.js — LOOP 收件箱的运行时方法（第 345 轮）。
 *
 * 与 wechat_remote_methods.js / cockpit_methods.js 同一个约定：一个域一个模块，
 * 由 runtime_server.js 一行注册；桌面 IPC（hosts/desktop/ipc/loop_inbox.js）与
 * 远程 / 手机走同一份实现（hosts/shared/loop/inbox_service.js）。
 *
 * 方法：
 *   loop.inbox.list    只读：今天需要你决定什么（停住的审批 / 失败的 run / 被挡的目标）
 *   loop.inbox.answer  写：人对一个停在 gate 的 run 做决定（approve / send_back / rerun_from）
 *   loop.inbox.start   写：起一条流程（内置或库里的）
 *   loop.promote       写：把一条跑成功的 run 固化成一个版本化 LOOP（第 346 轮）
 *
 * 远程调用没法带桌面端的 modelTurn：wechat-content 这类要模型的流程会如实回
 * model_turn_unavailable，不假装跑过。
 */

function register(methods, dataRoot) {
  methods.set("loop.inbox.list", {
    write: false,
    run: async (payload) => {
      const inbox = require("./loop/inbox_service");
      return inbox.listInbox({ dataRoot, limit: payload && payload.limit });
    },
  });

  methods.set("loop.inbox.answer", {
    write: true,
    run: async (payload) => {
      const inbox = require("./loop/inbox_service");
      const p = payload || {};
      return inbox.answerGate({
        dataRoot,
        runId: p.runId,
        action: p.action,
        goto: p.goto,
        node: p.node,
        note: p.note,
      });
    },
  });

  methods.set("loop.promote", {
    write: true,
    run: async (payload) => {
      const inbox = require("./loop/inbox_service");
      const p = payload || {};
      return inbox.promoteRun({ dataRoot, runId: p.runId, id: p.id, title: p.title });
    },
  });

  methods.set("loop.inbox.start", {
    write: true,
    run: async (payload) => {
      const inbox = require("./loop/inbox_service");
      const p = payload || {};
      return inbox.startLoopRun({
        dataRoot,
        loopId: p.loopId || "platform-check",
        title: p.title,
        input: p.input,
        source: "remote",
      });
    },
  });
}

module.exports = { register };