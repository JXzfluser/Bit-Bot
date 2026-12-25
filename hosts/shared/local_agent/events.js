"use strict";

/**
 * events.js — 第 226 轮：本地 Agent 事件归一化与聚合（Phase 1 切片 B1）。
 *
 * 背景（设计文档 2026-12-19-local-agent-bots-design.md §4）：
 *   各引擎（Claude Code / Pi / Codex / OpenCode）的 headless JSON 输出形状不同，
 *   adapter 先翻译成原始记录，本模块再统一归一成同一套 BitBot 事件，
 *   供 runner 聚合、对话正文 / 工作过程折叠 / 文件变更卡 / 审批卡消费。
 *
 * 边界：纯数据 + 纯函数；不写盘、不联网、不 spawn、不依赖 Electron；
 * 不做进程管理、不做审批裁决（那些在 runner / 宿主审批卡切片）。
 */

const EVENT_TYPES = Object.freeze([
  "run.started",
  "text.delta",
  "tool.start",
  "tool.end",
  "plan.update",
  "permission.request",
  "file.change",
  "run.finished",
  "run.error",
]);

const FILE_KINDS = Object.freeze(["add", "edit", "delete"]);
const TOOL_STATUSES = Object.freeze(["ok", "fail"]);
const PERMISSION_OPTION_IDS = Object.freeze(["allow_once", "allow_always", "deny"]);

function cleanStr(v) {
  return typeof v === "string" ? v.trim() : "";
}

function cleanArray(v) {
  return Array.isArray(v) ? v : [];
}

/**
 * 归一一条原始事件；类型未知 / 非对象 / 空记录返回 null（聚合时丢弃）。
 * `seq` 保留原始序号，缺省用数组下标，保证工作过程顺序可追溯。
 */
function normalizeEvent(raw, index) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const type = cleanStr(raw.type);
  if (!EVENT_TYPES.includes(type)) return null;
  const ev = { type, seq: Number.isInteger(raw.seq) ? raw.seq : index };

  switch (type) {
    case "run.started":
      ev.engine = cleanStr(raw.engine);
      ev.cwd = cleanStr(raw.cwd);
      ev.model = cleanStr(raw.model);
      break;
    case "text.delta":
      ev.text = cleanStr(raw.text);
      break;
    case "tool.start":
      ev.name = cleanStr(raw.name);
      ev.inputSummary = cleanStr(raw.inputSummary);
      break;
    case "tool.end":
      ev.name = cleanStr(raw.name);
      ev.status = TOOL_STATUSES.includes(raw.status) ? raw.status : "fail";
      ev.outputSummary = cleanStr(raw.outputSummary);
      break;
    case "plan.update":
      ev.items = cleanArray(raw.items).map((item) => ({
        text: cleanStr(item && item.text),
        state: cleanStr(item && item.state),
      }));
      break;
    case "permission.request":
      ev.id = cleanStr(raw.id);
      ev.tool = cleanStr(raw.tool);
      ev.command = cleanStr(raw.command);
      ev.scope = cleanStr(raw.scope);
      ev.options = cleanArray(raw.options)
        .map(cleanStr)
        .filter((opt) => PERMISSION_OPTION_IDS.includes(opt));
      if (ev.options.length === 0) ev.options = ["allow_once", "deny"]; // 全非法回落默认两档
      break;
    case "file.change":
      ev.path = cleanStr(raw.path);
      ev.kind = FILE_KINDS.includes(raw.kind) ? raw.kind : "edit";
      ev.diff = cleanStr(raw.diff);
      break;
    case "run.finished":
      ev.exitCode = Number.isInteger(raw.exitCode) ? raw.exitCode : 0;
      ev.finalText = cleanStr(raw.finalText);
      ev.engineSessionId = cleanStr(raw.engineSessionId);
      ev.usage =
        raw.usage && typeof raw.usage === "object" && !Array.isArray(raw.usage)
          ? { tokens: raw.usage.tokens, costUsd: raw.usage.costUsd }
          : {};
      break;
    case "run.error":
      ev.code = cleanStr(raw.code) || "unknown";
      ev.message = cleanStr(raw.message) || "未知错误";
      break;
  }
  return ev;
}

/**
 * 聚合归一后的事件为 runner 结果契约。
 * 输出字段：
 *   finalText         正文（finished.finalText 优先，否则取流式 delta 拼接）
 *   changedFiles      文件变更 [{ path, kind, diff }]，按路径去重，后者覆盖前者
 *   worklog           工作过程步骤 [{ kind: "tool"|"plan", name, status, summary }]
 *   permissionRequests 待裁决权限请求 [{ id, tool, command, scope, options }]
 *   usage             { tokens, costUsd? }
 *   exitCode          退出码（无 finished 事件时为 null）
 *   engineSessionId   引擎会话 id（续聊用）
 *   error             { code, message } | null
 *   events            归一后的事件列表
 *   eventCount        归一事件条数
 */
function aggregate(rawEvents) {
  const events = cleanArray(rawEvents)
    .map((raw, i) => normalizeEvent(raw, i))
    .filter((ev) => ev !== null);

  let deltaText = "";
  let finalText = "";
  let exitCode = null;
  let engineSessionId = "";
  let usage = {};
  let error = null;
  const changedFiles = new Map();
  const worklog = [];
  const pendingTools = [];
  const permissionRequests = [];
  const seenPermissionIds = new Set();

  for (const ev of events) {
    switch (ev.type) {
      case "text.delta":
        if (ev.text) deltaText += ev.text;
        break;
      case "tool.start":
        pendingTools.push({ name: ev.name, summary: ev.inputSummary });
        worklog.push({ kind: "tool", name: ev.name, status: "pending", summary: ev.inputSummary });
        break;
      case "tool.end": {
        const idx = pendingTools.findIndex((p) => p.name === ev.name);
        const target = worklog.find(
          (step) => step.kind === "tool" && step.name === ev.name && step.status === "pending",
        );
        if (idx >= 0) pendingTools.splice(idx, 1);
        if (target) {
          target.status = ev.status;
          target.summary = ev.outputSummary || target.summary;
        } else {
          worklog.push({ kind: "tool", name: ev.name, status: ev.status, summary: ev.outputSummary });
        }
        break;
      }
      case "plan.update":
        for (const item of ev.items) {
          if (!item.text) continue;
          worklog.push({ kind: "plan", name: item.text, status: item.state, summary: "" });
        }
        break;
      case "permission.request":
        if (!ev.id || seenPermissionIds.has(ev.id)) break;
        seenPermissionIds.add(ev.id);
        permissionRequests.push({
          id: ev.id,
          tool: ev.tool,
          command: ev.command,
          scope: ev.scope,
          options: ev.options,
        });
        break;
      case "file.change":
        if (!ev.path) break;
        changedFiles.set(ev.path, { path: ev.path, kind: ev.kind, diff: ev.diff });
        break;
      case "run.finished":
        exitCode = ev.exitCode;
        finalText = ev.finalText;
        engineSessionId = ev.engineSessionId;
        usage = ev.usage || {};
        break;
      case "run.error":
        error = { code: ev.code, message: ev.message };
        break;
    }
  }

  return {
    finalText: finalText || deltaText,
    changedFiles: Array.from(changedFiles.values()),
    worklog,
    permissionRequests,
    usage,
    exitCode,
    engineSessionId,
    error,
    events,
    eventCount: events.length,
  };
}

module.exports = {
  EVENT_TYPES,
  FILE_KINDS,
  TOOL_STATUSES,
  PERMISSION_OPTION_IDS,
  normalizeEvent,
  aggregate,
};
