"use strict";

/**
 * llm_agent_routes.js — 第 258 轮：每个本机 Coding Agent 从统一模型池选哪一个模型（Magpie 式 Agents 页的数据层）。
 *
 * Magpie 的做法是「每个 Agent 一行，自己挑一个模型，网关在中间做协议转译与故障转移」。
 * 这里只做那一个选择：<DATA_ROOT>/llm/agent_routes.json
 *
 *   { "version": 1, "updated_at": 0,
 *     "agents": { "claude": { "model": "default", "updated_at": 0 }, "codex": { "model": "qwen::qwen-max" } } }
 *
 * 取值只允许两种：
 *   - 路由档位：default / cheap / quality（走 routing.json 的有序回退链，推荐）；
 *   - 池内具体模型：`<provider_id>::<model>`（与 llm_router 的池 key 同形）。
 * 没选过 / 坏值 → 回 "default"，不编造、不继承别家 Agent 的选择。
 * 纯数据 + 原子落盘；不碰网络、不读用户 Agent 配置、不存密钥。
 */

const fs = require("fs");
const path = require("path");

const AGENT_ROUTES_VERSION = 1;
const AGENT_IDS = Object.freeze(["claude", "codex", "pi", "opencode"]);
const ALIASES = Object.freeze(["default", "cheap", "quality"]);
const DEFAULT_MODEL = "default";

function routesPath(dataRoot) {
  const root = String(dataRoot || process.env.BITBOT_DATA_ROOT || path.resolve(process.cwd(), "data"));
  return path.join(root, "llm", "agent_routes.json");
}

/** 合法模型：三档别名，或 池 key（provider::model，provider 小写字母数字 . _ -，model 不含冒号/空白）。 */
function normalizeModel(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (ALIASES.includes(s)) return s;
  if (s.length > 160) return "";
  if (!/^[a-z0-9][a-z0-9_.-]{0,47}::[^\s:][^\s]{0,120}$/i.test(s)) return "";
  return s;
}

function isValidModel(raw) {
  return Boolean(normalizeModel(raw));
}

function normalizeAgentId(raw) {
  const id = String(raw || "").trim().toLowerCase();
  return AGENT_IDS.includes(id) ? id : "";
}

function emptyDoc() {
  return { version: AGENT_ROUTES_VERSION, updated_at: 0, agents: {} };
}

function normalizeDoc(raw) {
  const out = emptyDoc();
  const src = raw && typeof raw === "object" && raw.agents && typeof raw.agents === "object" ? raw.agents : {};
  for (const [k, v] of Object.entries(src)) {
    const id = normalizeAgentId(k);
    if (!id) continue;
    const rec = v && typeof v === "object" ? v : {};
    const model = normalizeModel(rec.model) || DEFAULT_MODEL;
    out.agents[id] = { model, updated_at: Number(rec.updated_at) || 0 };
  }
  out.updated_at = Number(raw && raw.updated_at) || 0;
  return out;
}

function loadRoutes(dataRoot) {
  try {
    return normalizeDoc(JSON.parse(fs.readFileSync(routesPath(dataRoot), "utf8")));
  } catch (_) {
    return emptyDoc();
  }
}

function saveRoutes(dataRoot, doc) {
  const next = normalizeDoc(doc);
  next.updated_at = Date.now();
  const file = routesPath(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file);
  return next;
}

/** 某 Agent 生效的模型：没选过 → default（路由默认档）。 */
function modelFor(doc, agentId) {
  const id = normalizeAgentId(agentId);
  if (!id) return DEFAULT_MODEL;
  const rec = doc && doc.agents && doc.agents[id];
  return (rec && normalizeModel(rec.model)) || DEFAULT_MODEL;
}

/** 四个 Agent 的当前模型表；永远四个 key 齐全（没选过给 default），渲染层不用猜。 */
function modelsFor(doc) {
  const out = {};
  for (const id of AGENT_IDS) out[id] = modelFor(doc, id);
  return out;
}

/** 改一个 Agent 的选择：返回 { ok, doc } 或 { ok:false, error_code }；不改入参。 */
function setRoute(doc, agentId, model) {
  const id = normalizeAgentId(agentId);
  if (!id) return { ok: false, error_code: "unknown_agent" };
  const m = normalizeModel(model);
  if (!m) return { ok: false, error_code: "invalid_model" };
  const base = normalizeDoc(doc);
  const next = {
    version: AGENT_ROUTES_VERSION,
    updated_at: base.updated_at,
    agents: Object.assign({}, base.agents),
  };
  next.agents[id] = { model: m, updated_at: Date.now() };
  return { ok: true, doc: next };
}

/** 恢复成「跟随默认档」。 */
function resetRoute(doc, agentId) {
  const id = normalizeAgentId(agentId);
  if (!id) return { ok: false, error_code: "unknown_agent" };
  const base = normalizeDoc(doc);
  const agents = Object.assign({}, base.agents);
  delete agents[id];
  return { ok: true, doc: { version: AGENT_ROUTES_VERSION, updated_at: base.updated_at, agents } };
}

module.exports = {
  AGENT_ROUTES_VERSION,
  AGENT_IDS,
  ALIASES,
  DEFAULT_MODEL,
  routesPath,
  normalizeModel,
  isValidModel,
  normalizeAgentId,
  emptyDoc,
  normalizeDoc,
  loadRoutes,
  saveRoutes,
  modelFor,
  modelsFor,
  setRoute,
  resetRoute,
};