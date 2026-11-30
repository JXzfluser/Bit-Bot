"use strict";

/**
 * CodeTask v0 — “写代码”不是一句聊天，是一条可审计的状态机。
 *
 * 状态：inspect → plan → patch → test → fix* → diff_review → done | failed
 * 约束：
 *   - 只有 test 报告 pass 才能进 diff_review；
 *   - 只有 diff_review 才能 done；
 *   - fix 最多 3 次；第 4 次明确拒绝，不假装还能修；
 *   - 每次状态变化都写历史（谁、何时、证据），不是只存最后状态。
 *
 * 真正“写”的动作由 fs_write/apply_patch 完成，本模块只做门与账。
 */

const fs = require("fs");
const path = require("path");

const VERSION = 1;
const MAX_FIXES = 3;
const MAX_HISTORY = 200;

const STATES = ["inspect", "plan", "patch", "test", "fix", "diff_review", "done", "failed"];

function nowIso() { return new Date().toISOString(); }

function safeId(value, fallback) {
  const id = String(value || "").trim().replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return id || fallback;
}

function rootOf(dataRoot) { return path.join(String(dataRoot || "."), "code_tasks"); }

function fileOf(dataRoot, id) { return path.join(rootOf(dataRoot), safeId(id, "task") + ".json"); }

function readTask(dataRoot, id) {
  try {
    const raw = fs.readFileSync(fileOf(dataRoot, id), "utf8");
    const task = JSON.parse(raw);
    if (!task || task.version !== VERSION) return null;
    return task;
  } catch (_) {
    return null;
  }
}

function writeTask(dataRoot, task) {
  const file = fileOf(dataRoot, task.task_id);
  const tmp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(task, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return file;
}

function transitionAllowed(from, to) {
  if (to === "failed") return from !== "done" && from !== "failed";
  if (from === "inspect") return to === "plan";
  if (from === "plan") return to === "patch";
  if (from === "patch") return to === "test";
  if (from === "test") return to === "fix" || to === "diff_review";
  if (from === "fix") return to === "test";
  if (from === "diff_review") return to === "done";
  return false;
}

function startTask(dataRoot, opts) {
  if (!dataRoot) return { ok: false, error: "data_root_required" };
  const o = opts || {};
  const taskId = safeId(o.task_id || o.taskId || "code-" + Date.now().toString(36), "code-task");
  const existing = readTask(dataRoot, taskId);
  if (existing && existing.state !== "done" && existing.state !== "failed") {
    return { ok: true, task: existing, existing: true };
  }
  const at = nowIso();
  const task = {
    version: VERSION,
    task_id: taskId,
    goal: String(o.goal || "").slice(0, 2000),
    bot_id: String(o.bot_id || o.botId || ""),
    workspace_id: String(o.workspace_id || o.workspaceId || "default"),
    room_id: String(o.room_id || o.roomId || ""),
    task_sig: String(o.task_sig || o.taskSig || ""),
    state: "inspect",
    fix_count: 0,
    last_test: null,
    diff_reviewed: false,
    created_at: at,
    updated_at: at,
    history: [{ at, from: "", to: "inspect", actor: String(o.actor || "bot"), note: "task created", evidence: null }],
  };
  try {
    const file = writeTask(dataRoot, task);
    return { ok: true, task, file, existing: false };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function advanceTask(dataRoot, id, opts) {
  const o = opts || {};
  const to = String(o.to || "").trim();
  if (!STATES.includes(to)) return { ok: false, error: "unknown_state", to };
  const task = readTask(dataRoot, id);
  if (!task) return { ok: false, error: "task_not_found" };
  if (task.state === "done" || task.state === "failed") {
    return { ok: false, error: "task_closed", state: task.state };
  }
  if (to === "done" && !task.diff_reviewed) {
    return { ok: false, error: "diff_not_reviewed", state: task.state };
  }
  if (to === "diff_review" && !(task.last_test && task.last_test.ok === true)) {
    return { ok: false, error: "tests_not_green", state: task.state };
  }
  if (to === "fix" && task.fix_count >= MAX_FIXES) {
    return { ok: false, error: "fix_limit_reached", fix_count: task.fix_count };
  }
  if (!transitionAllowed(task.state, to)) {
    return { ok: false, error: "illegal_transition", from: task.state, to };
  }
  const from = task.state;
  const at = nowIso();
  if (to === "fix") task.fix_count += 1;
  if (to === "test" && o.test_result) {
    task.last_test = {
      ok: o.test_result.ok === true,
      command: String(o.test_result.command || ""),
      exit_code: Number(o.test_result.exit_code || 0) || 0,
      at,
      summary: String(o.test_result.summary || "").slice(0, 500),
    };
  }
  if (to === "diff_review") task.diff_reviewed = true;
  task.state = to;
  task.updated_at = at;
  task.history.push({
    at,
    from,
    to,
    actor: String(o.actor || "bot"),
    note: String(o.note || "").slice(0, 500),
    evidence: o.evidence == null ? null : o.evidence,
  });
  if (task.history.length > MAX_HISTORY) task.history = task.history.slice(-MAX_HISTORY);
  try {
    const file = writeTask(dataRoot, task);
    return { ok: true, task, file };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function statusTask(dataRoot, id) {
  const task = readTask(dataRoot, id);
  if (!task) return { ok: false, error: "task_not_found" };
  return { ok: true, task };
}

module.exports = {
  VERSION,
  MAX_FIXES,
  STATES,
  transitionAllowed,
  startTask,
  advanceTask,
  statusTask,
  readTask,
};
