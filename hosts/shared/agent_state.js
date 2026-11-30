"use strict";

/**
 * AgentState v0 — Bot Graph 的最小落地。
 *
 * 它回答的不是「这个 Bot 说过什么」，而是「这个 Bot 现在是谁、在哪、在干什么、
 * 有没有没处理的事」。聊天记录是事件流；AgentState 是可查询的当前态。
 *
 * 设计约束：
 *   - 每个 Bot 一个目录：data/agents/<bot_id>/state.json；A/B 物理隔离。
 *   - 只存运行态，不复制 bots.json 的完整定义；profile 只是快照，不是源。
 *   - inbox 是「待处理」而不是聊天记录：有 id、有状态、有上限，可被认领。
 *   - 写入先写临时文件再 rename；半截 JSON 不算状态。
 */

const fs = require("fs");
const path = require("path");
const { scrubDeep } = require("./p0_security");

const VERSION = 2;
const INBOX_MAX = 100;
const TEXT_MAX = 1000;
const LIST_MAX = 20;
const STATUSES = new Set(["idle", "working", "waiting", "error", "offline"]);

function nowIso() {
  return new Date().toISOString();
}

function safeId(botId) {
  const id = String(botId || "").trim().replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return id || "bot";
}

function agentDir(dataRoot, botId) {
  return path.join(String(dataRoot || ""), "agents", safeId(botId));
}

function statePath(dataRoot, botId) {
  return path.join(agentDir(dataRoot, botId), "state.json");
}

function defaultState(botId) {
  const id = String(botId || "").trim();
  return {
    version: VERSION,
    bot_id: id,
    status: "idle",
    profile: { name: "", role: "", job: "" },
    role_contract: "",
    model: { provider: "", name: "" },
    goals: [],
    routines: [],
    permissions: { tools: [], allowed_rooms: [], can_write: false },
    station: { workspace_id: "", root: "", mode: "rw" },
    inbox: [],
    current: null,
    workspace_id: "",
    last_active_at: "",
    last_error: "",
    updated_at: "",
  };
}

function safeText(value, max) {
  if (value == null) return "";
  const text = String(value);
  const clipped = text.length > max ? text.slice(0, max) + "…" : text;
  try {
    return scrubDeep(clipped);
  } catch (_) {
    return clipped;
  }
}

function normalizeInboxItem(item) {
  const o = item || {};
  const at = String(o.at || "").trim() || nowIso();
  return {
    id: safeText(o.id || "", 120) || "inbox-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8),
    at,
    from: safeText(o.from || "", 80),
    room_id: safeText(o.room_id || o.roomId || "", 120),
    task_sig: safeText(o.task_sig || o.taskSig || "", 160),
    text: safeText(o.text || o.body || "", TEXT_MAX),
    state: ["unread", "claimed", "done", "failed"].includes(String(o.state || ""))
      ? String(o.state)
      : "unread",
  };
}

function stringList(value, max, itemMax) {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => safeText(v, itemMax).trim())
    .filter(Boolean)
    .slice(0, max);
}

function normalizeGoal(item, index) {
  const o = item || {};
  return {
    id: safeText(o.id || "goal-" + index, 80),
    text: safeText(o.text || o.title || "", 240),
    state: ["open", "done", "blocked"].includes(String(o.state || "")) ? String(o.state) : "open",
  };
}

function normalizeRoutine(item, index) {
  const o = item || {};
  return {
    id: safeText(o.id || "routine-" + index, 80),
    cron: safeText(o.cron || "", 80),
    prompt: safeText(o.prompt || o.text || "", 240),
    enabled: o.enabled !== false,
  };
}

function normalizeState(botId, raw) {
  const base = defaultState(botId);
  if (!raw || typeof raw !== "object") return base;
  const status = String(raw.status || "").trim();
  const inbox = Array.isArray(raw.inbox)
    ? raw.inbox.map(normalizeInboxItem).slice(-INBOX_MAX)
    : [];
  return {
    ...base,
    status: STATUSES.has(status) ? status : "idle",
    profile: {
      name: safeText((raw.profile && raw.profile.name) || "", 80),
      role: safeText((raw.profile && raw.profile.role) || "", 80),
      job: safeText((raw.profile && raw.profile.job) || "", 120),
    },
    role_contract: safeText(raw.role_contract || "", 400),
    model: {
      provider: safeText((raw.model && raw.model.provider) || "", 80),
      name: safeText((raw.model && raw.model.name) || "", 120),
    },
    goals: Array.isArray(raw.goals) ? raw.goals.map(normalizeGoal).slice(-LIST_MAX) : [],
    routines: Array.isArray(raw.routines) ? raw.routines.map(normalizeRoutine).slice(-LIST_MAX) : [],
    permissions: {
      tools: stringList((raw.permissions && raw.permissions.tools) || [], 32, 80),
      allowed_rooms: stringList((raw.permissions && raw.permissions.allowed_rooms) || [], 32, 120),
      can_write: Boolean(raw.permissions && raw.permissions.can_write),
    },
    station: {
      workspace_id: safeText((raw.station && raw.station.workspace_id) || raw.workspace_id || "", 160),
      root: safeText((raw.station && raw.station.root) || "", 400),
      mode: (raw.station && raw.station.mode) === "ro" ? "ro" : "rw",
    },
    inbox,
    current: raw.current && typeof raw.current === "object" ? {
      room_id: safeText(raw.current.room_id || "", 120),
      task_sig: safeText(raw.current.task_sig || "", 160),
      since: safeText(raw.current.since || "", 80),
      action_id: safeText(raw.current.action_id || "", 120),
    } : null,
    workspace_id: safeText((raw.station && raw.station.workspace_id) || raw.workspace_id || "", 160),
    last_active_at: safeText(raw.last_active_at || "", 80),
    last_error: safeText(raw.last_error || "", 200),
    updated_at: safeText(raw.updated_at || "", 80),
  };
}

function loadState(dataRoot, botId) {
  if (!dataRoot) return defaultState(botId);
  try {
    const file = statePath(dataRoot, botId);
    if (!fs.existsSync(file)) return defaultState(botId);
    return normalizeState(botId, JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (_) {
    return defaultState(botId);
  }
}

function saveState(dataRoot, botId, state) {
  if (!dataRoot) return { ok: false, error: "data_root_required" };
  const normalized = normalizeState(botId, state);
  normalized.updated_at = nowIso();
  try {
    const dir = agentDir(dataRoot, botId);
    fs.mkdirSync(dir, { recursive: true });
    const file = statePath(dataRoot, botId);
    const tmp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
    fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2), "utf8");
    fs.renameSync(tmp, file);
    return { ok: true, state: normalized, path: file };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

/**
 * 合并当前态。status 转出 working/waiting 时默认清掉 current，
 * 避免“已经 idle 了还挂着上一件事”的脏状态。
 */
function setStatus(dataRoot, botId, patch) {
  const o = patch || {};
  const current = loadState(dataRoot, botId);
  const next = { ...current, ...o };
  if (o.status && !["working", "waiting"].includes(String(o.status))) {
    next.current = null;
  }
  if (o.current === null) next.current = null;
  if (o.status) next.status = String(o.status);
  if (o.last_active_at === undefined && o.status) next.last_active_at = nowIso();
  if (!o.last_error && next.status !== "error") next.last_error = "";
  return saveState(dataRoot, botId, next);
}

function pushInbox(dataRoot, botId, item) {
  const current = loadState(dataRoot, botId);
  const row = normalizeInboxItem(item);
  const found = current.inbox.find((x) => x.id === row.id);
  if (found) Object.assign(found, row);
  else current.inbox.push(row);
  if (current.inbox.length > INBOX_MAX) current.inbox = current.inbox.slice(-INBOX_MAX);
  const saved = saveState(dataRoot, botId, current);
  return saved.ok ? { ...saved, item: row } : saved;
}

function claimInbox(dataRoot, botId, itemId) {
  const current = loadState(dataRoot, botId);
  const row = current.inbox.find((x) => x.id === String(itemId || ""));
  if (!row) return { ok: false, error: "inbox_item_not_found" };
  row.state = "claimed";
  const saved = saveState(dataRoot, botId, current);
  return saved.ok ? { ...saved, item: row } : saved;
}

function listStates(dataRoot) {
  if (!dataRoot) return [];
  const dir = path.join(String(dataRoot), "agents");
  let names;
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d && d.isDirectory() && d.name !== "activity")
      .map((d) => d.name);
  } catch (_) {
    return [];
  }
  return names
    .map((name) => {
      const file = path.join(dir, name, "state.json");
      try {
        if (!fs.existsSync(file)) return null;
        return normalizeState(name, JSON.parse(fs.readFileSync(file, "utf8")));
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean);
}

function summarizeStates(states) {
  const list = Array.isArray(states) ? states : [];
  const byStatus = {};
  let unread = 0;
  for (const s of list) {
    const status = String((s && s.status) || "idle");
    byStatus[status] = (byStatus[status] || 0) + 1;
    unread += ((s && s.inbox) || []).filter((i) => i && i.state === "unread").length;
  }
  return { total: list.length, by_status: byStatus, unread };
}

module.exports = {
  VERSION,
  statePath,
  defaultState,
  loadState,
  saveState,
  setStatus,
  pushInbox,
  claimInbox,
  listStates,
  summarizeStates,
};
