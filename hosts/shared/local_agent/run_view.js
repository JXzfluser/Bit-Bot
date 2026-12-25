"use strict";

/**
 * run_view.js — 第 330 轮：把一次外援运行整理成「工作过程」面板的数据。
 *
 * 消费方是桌面端对话行：`{ engine, steps:[{name,status,summary}], files:[{path,kind,diff}] }`。
 * 迟到一步才做这层归一，是为了让群聊 / 单聊 / 落库三方共用一个形状，
 * 且体积封顶（步骤 24 条、文件 8 个、摘要 160 字、diff 4000 字），
 * 不把 CLI 的整段工具输出塞进 sessions.json。
 */

const MAX_STEPS = 24;
const MAX_FILES = 8;
const MAX_NAME = 60;
const MAX_SUMMARY = 160;
const MAX_DIFF = 4000;
const STEP_STATUSES = Object.freeze(["pending", "ok", "fail", "running", "done", "error", "blocked"]);
const FILE_KINDS = Object.freeze(["add", "edit", "delete"]);

function str(v, max) {
  const s = typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function statusOf(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "ok";
  if (STEP_STATUSES.includes(s)) return s === "done" ? "ok" : s === "running" ? "pending" : s === "error" ? "fail" : s;
  if (s === "success" || s === "completed") return "ok";
  if (s === "failed" || s === "failure") return "fail";
  return "ok";
}

/* 引擎给的输出摘要常是一段 JSON（Pi 的 tool result 就是 {"content":"wrote 1 file"}）：
   面板是给人看的，能取到其中的一句人话就取那句，取不到就原样留着。 */
function humanSummary(raw) {
  const s = str(raw, MAX_SUMMARY);
  if (!s || (s.charAt(0) !== "{" && s.charAt(0) !== "[")) return s;
  try {
    const o = JSON.parse(s);
    const pick = (v) => (typeof v === "string" && v.trim() ? v.trim() : "");
    const inner = pick(o.content) || pick(o.text) || pick(o.message) || pick(o.result) || pick(o.output);
    return inner ? str(inner, MAX_SUMMARY) : s;
  } catch (_) {
    return s;
  }
}

function stepOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = str(raw.name || raw.text, MAX_NAME);
  const summary = humanSummary(raw.summary);
  if (!name && !summary) return null;
  return {
    kind: String(raw.kind || "tool") === "plan" ? "plan" : "tool",
    name: name || summary,
    status: statusOf(raw.status),
    summary: name ? summary : "",
  };
}

function fileOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const p = str(raw.path, 200);
  if (!p) return null;
  return {
    path: p,
    kind: FILE_KINDS.includes(raw.kind) ? raw.kind : "edit",
    diff: str(raw.diff, MAX_DIFF),
  };
}

/**
 * @param {{engine?:string, worklog?:Array, changedFiles?:Array}} input
 * @returns {{engine:string, steps:Array, files:Array, stepCount:number, fileCount:number}|null}
 */
function buildRunView(input) {
  const i = input || {};
  const steps = [];
  for (const raw of Array.isArray(i.worklog) ? i.worklog : []) {
    const st = stepOf(raw);
    if (st) steps.push(st);
    if (steps.length >= MAX_STEPS) break;
  }
  const files = [];
  for (const raw of Array.isArray(i.changedFiles) ? i.changedFiles : []) {
    const f = fileOf(raw);
    if (f) files.push(f);
    if (files.length >= MAX_FILES) break;
  }
  if (!steps.length && !files.length) return null;
  return {
    engine: str(i.engine, 24),
    /* 第 333 轮：带上这一轮的工作目录 —— 面板上「撤销这个文件」要知道在哪里撤。 */
    cwd: str(i.cwd, 300),
    steps,
    files,
    stepCount: steps.length,
    fileCount: files.length,
  };
}

/* 把一次运行挂到一条转录 / 消息行上（群聊与单聊共用）。
   只为「真的有步骤或文件」的回合挂字段：普通 Bot 不生成空壳，
   引擎失败但留下步骤时也照样能看到它试过什么。 */
function attachRunView(row, carrier) {
  const view = carrier && carrier.local_agent_run;
  if (!row || !view || typeof view !== "object") return row;
  const steps = Array.isArray(view.steps) ? view.steps.length : 0;
  const files = Array.isArray(view.files) ? view.files.length : 0;
  if (!steps && !files) return row;
  row.local_agent_run = view;
  return row;
}

/* 被权限挡住的操作（第 334 轮）：群聊与单聊共用一个形状。
   引擎 headless 下不会停下来问，只把没执行成的操作报回来 —— 这是唯一可信的「被挡」证据，
   所以只做归一与封顶，不猜、不补、不把「可能没执行」写成「已拒绝」。 */
const MAX_PERM_ITEMS = 6;
const MAX_PERM_CMD = 240;
const MAX_PERM_TOOL = 40;

function buildPermissionView(engine, requests, scope) {
  const list = Array.isArray(requests) ? requests : [];
  const items = [];
  for (const r of list) {
    if (items.length >= MAX_PERM_ITEMS) break;
    if (!r || typeof r !== "object") continue;
    items.push({
      tool: str(r.tool, MAX_PERM_TOOL) || "tool",
      command: str(r.command, MAX_PERM_CMD),
    });
  }
  if (!items.length) return null;
  return { engine: str(engine, 24), scope: str(scope, 24), items };
}

/* 与 attachRunView 同一条纪律：没有就不挂，不画空壳卡。 */
function attachPermission(row, carrier) {
  const view = carrier && carrier.local_agent_permission;
  if (!row || !view || typeof view !== "object") return row;
  const items = Array.isArray(view.items) ? view.items : [];
  if (!items.length) return row;
  row.local_agent_permission = view;
  return row;
}

module.exports = {
  buildRunView,
  attachRunView,
  buildPermissionView,
  attachPermission,
  MAX_STEPS,
  MAX_FILES,
  MAX_SUMMARY,
  MAX_DIFF,
  MAX_PERM_ITEMS,
};
