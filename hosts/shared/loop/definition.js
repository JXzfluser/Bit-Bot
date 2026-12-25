"use strict";

/**
 * LOOP 定义（第 342 轮）—— 把「一次交付怎么走」从代码里拿出来，变成可校验、可版本、可复制的对象。
 *
 * 来源（对齐 LoopForge 的 LOOP）：一条交付 = Agent 节点 + Script 节点 + Human gate 节点，
 * 失败可回到指定步骤，人工可打回指定步骤。本文件只做校验与归一，不执行、不碰 IO。
 *
 * 边界：
 *   342 轮 v1 只支持顺序节点 + on_fail.goto + human_gate.send_back；
 *   348 轮补上当时明确报「还不支持」的两件：节点级条件路由 `next`（见 routing.js）与 sub_loop 子流程节点。
 */

const localAgentBot = require("../local_agent_bot");

const NODE_TYPES = Object.freeze(["agent", "script", "human_gate", "sub_loop"]);
const MAX_NODES = 40;

/* 第 347 轮（角色 = 外援 Bot）：agent 节点可选声明用哪个本机外援执行（engine / permission / modelSource / model / cwd），
   枚举与 local_agent_bot 同源，避免两处漂移。 */
const AGENT_ENGINES = localAgentBot.ENGINE_IDS;
const AGENT_PERMISSIONS = localAgentBot.PERMISSION_IDS;
const AGENT_MODEL_SOURCES = localAgentBot.MODEL_SOURCE_IDS;

/* 第 348 轮（条件路由）：next 里能比较的字段与算子，与 routing.js 同源，避免两处枚举漂移。 */
const routing = require("./routing");
const ROUTE_OPS = routing.ROUTE_OPS;
const ROUTE_FIELDS = Object.freeze(["status", "attempts", "decisions", "text", "title", "error"]);

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

/**
 * 校验节点级条件路由（第 348 轮）。
 *   next: [{ when?: {node, field, op, value}, goto }]
 * —— goto 必须存在；省掉 when = 默认分支；field 只认 status/attempts/decisions/text/title/error 与 input.<键>/output.<键>；
 *    human_gate 上不许写 next（批准 / 打回本身已是分流，两套混着会说不清谁优先）。
 */
function validateRoutes(n, at, ids, errors) {
  if (n.next === undefined) return;
  if (n.type === "human_gate") { errors.push(at + " 是 human_gate：批准 / 打回已经能分流，不要再写 next"); return; }
  if (!Array.isArray(n.next)) { errors.push(at + " 的 next 必须是数组"); return; }
  if (!n.next.length) { errors.push(at + " 的 next 是空数组（不分岔就别写）"); return; }
  n.next.forEach((r, i) => {
    const rt = at + " 的第 " + (i + 1) + " 条 next";
    if (!r || typeof r !== "object" || Array.isArray(r)) { errors.push(rt + " 不是对象"); return; }
    if (!isNonEmptyString(r.goto)) errors.push(rt + " 缺少 goto");
    else if (!ids.has(r.goto)) errors.push(rt + " 的 goto 指向不存在的节点：" + r.goto);
    const w = r.when;
    if (w === undefined) return;
    if (!w || typeof w !== "object" || Array.isArray(w)) { errors.push(rt + " 的 when 不是对象"); return; }
    if (!isNonEmptyString(w.node)) errors.push(rt + " 的 when 缺少 node（写 \"$self\" 表示本节点）");
    else if (String(w.node) !== "$self" && !ids.has(String(w.node))) errors.push(rt + " 的 when.node 指向不存在的节点：" + w.node);
    const field = String(w.field || "").trim();
    const okField = ROUTE_FIELDS.includes(field) || field.startsWith("input.") || field.startsWith("output.");
    if (!field) errors.push(rt + " 的 when 缺少 field");
    else if (!okField) errors.push(rt + " 的 when.field 不认识：" + field + "（可用 status / attempts / decisions / text / title / error / input.<键> / output.<键>）");
    const op = String(w.op || "").trim();
    if (!ROUTE_OPS.includes(op)) errors.push(rt + " 的 when.op 不认识：" + String(w.op || "") + "（支持 " + ROUTE_OPS.join(" / ") + "）");
    if (op !== "exists" && w.value === undefined) errors.push(rt + " 的 when.op=" + op + " 需要 value");
  });
}

/**
 * 校验一条 LOOP 定义。
 * @returns {{ok:boolean, errors:string[]}}
 */
function validateDefinition(def) {
  const errors = [];
  if (!def || typeof def !== "object" || Array.isArray(def)) {
    return { ok: false, errors: ["LOOP 定义不是对象"] };
  }
  if (!isNonEmptyString(def.id)) errors.push("缺少 id");
  if (!isNonEmptyString(def.title)) errors.push("缺少标题 title");
  const nodes = Array.isArray(def.nodes) ? def.nodes : [];
  if (!nodes.length) errors.push("至少需要一个节点");
  if (nodes.length > MAX_NODES) errors.push(`节点太多（上限 ${MAX_NODES}）`);
  const ids = new Set();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i] || {};
    const at = `节点 #${i + 1}${isNonEmptyString(n.id) ? "(" + n.id + ")" : ""}`;
    if (!isNonEmptyString(n.id)) { errors.push(at + " 缺少 id"); continue; }
    if (ids.has(n.id)) errors.push(at + " id 重复");
    ids.add(n.id);
    if (!NODE_TYPES.includes(n.type)) { errors.push(at + " 类型不认识：" + String(n.type || "")); continue; }
    if (n.type === "sub_loop") {
      /* 第 348 轮：子流程只认「库或内置列表里有的 LOOP id」；递归 / 深度在运行时挡（定义层看不到别的文件）。 */
      if (!isNonEmptyString(n.loop)) errors.push(at + " 是 sub_loop，缺少 loop（要跑哪条流程的 id）");
      if (n.input !== undefined && (typeof n.input !== "object" || n.input === null || Array.isArray(n.input))) errors.push(at + " 的 input 必须是对象");
    }
    if (n.type === "agent") {
      /* 有 engine 就走外援执行（role 可省，默认用节点 id 当角色名）；没 engine 就必须给 role 找内置执行者 */
      if (!isNonEmptyString(n.engine) && !isNonEmptyString(n.role)) errors.push(at + " 是 agent，缺少 role（或声明 engine 用外援执行）");
      if (n.engine !== undefined) {
        const eng = String(n.engine || "").trim().toLowerCase();
        if (!AGENT_ENGINES.includes(eng)) errors.push(at + " 的 engine 不认识：" + String(n.engine || "") + "（支持 " + AGENT_ENGINES.join(" / ") + "）");
      }
      if (n.permission !== undefined && !AGENT_PERMISSIONS.includes(String(n.permission || "").trim())) {
        errors.push(at + " 的 permission 非法：" + String(n.permission || "") + "（支持 " + AGENT_PERMISSIONS.join(" / ") + "）");
      }
      if (n.modelSource !== undefined && !AGENT_MODEL_SOURCES.includes(String(n.modelSource || "").trim())) {
        errors.push(at + " 的 modelSource 非法：" + String(n.modelSource || "") + "（支持 " + AGENT_MODEL_SOURCES.join(" / ") + "）");
      }
      if (String(n.modelSource || "").trim() === "model" && !isNonEmptyString(n.model)) errors.push(at + " 声明了 modelSource=model，缺少 model");
      if (n.cwd !== undefined && typeof n.cwd !== "string") errors.push(at + " 的 cwd 必须是字符串");
    }
    if (n.type === "script" && !isNonEmptyString(n.run)) errors.push(at + " 是 script，缺少 run（脚本名）");
    const fail = n.on_fail || n.onFail;
    if (fail && (!isNonEmptyString(fail.goto))) errors.push(at + " 的 on_fail 缺少 goto");
  }
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i] || {};
    const at = `节点 #${i + 1}${isNonEmptyString(n.id) ? "(" + n.id + ")" : ""}`;
    const fail = n.on_fail || n.onFail;
    if (fail && isNonEmptyString(fail.goto) && !ids.has(fail.goto)) errors.push(at + " 的 on_fail.goto 指向不存在的节点：" + fail.goto);
    validateRoutes(n, at, ids, errors);
    if (isNonEmptyString(n.send_back) && !ids.has(n.send_back)) errors.push(at + " 的 send_back 指向不存在的节点：" + n.send_back);
    if (n.max_attempts !== undefined) {
      const m = Number(n.max_attempts);
      if (!Number.isInteger(m) || m < 1 || m > 20) errors.push(at + " 的 max_attempts 必须是 1–20 的整数");
    }
    if (n.max_rounds !== undefined) {
      const m = Number(n.max_rounds);
      if (!Number.isInteger(m) || m < 1 || m > 20) errors.push(at + " 的 max_rounds 必须是 1–20 的整数");
    }
  }
  return { ok: errors.length === 0, errors };
}

/** 校验通过后给出稳定形状（不改入参）。 */
function normalizeDefinition(def) {
  const nodes = (Array.isArray(def && def.nodes) ? def.nodes : []).map((n) => {
    const out = { id: n.id, type: n.type, title: isNonEmptyString(n.title) ? n.title : n.id };
    if (n.type === "agent") {
      out.role = isNonEmptyString(n.role) ? n.role : (isNonEmptyString(n.engine) ? String(n.id) : n.role);
      out.prompt = typeof n.prompt === "string" ? n.prompt : "";
      /* 第 347 轮：外援 Bot 执行（同 local_agent_bot 规格）。engine 小写归一，其余枚举原样只留合法值（非法值校验阶段已拦）。 */
      if (isNonEmptyString(n.engine)) out.engine = String(n.engine).trim().toLowerCase();
      if (n.permission !== undefined) out.permission = String(n.permission).trim();
      if (n.modelSource !== undefined) out.modelSource = String(n.modelSource).trim();
      /* model 只在 modelSource:"model" 时有意义（同 local_agent_bot 规格：其余来源一律清掉，免得误以为指定了模型） */
      if (String(n.modelSource || "").trim() === "model" && isNonEmptyString(n.model)) out.model = String(n.model).trim();
      if (isNonEmptyString(n.cwd)) out.cwd = String(n.cwd).trim();
    }
    if (n.type === "script") out.run = n.run;
    if (n.type === "sub_loop") {
      out.loop = String(n.loop).trim();
      if (n.input && typeof n.input === "object" && !Array.isArray(n.input)) out.input = Object.assign({}, n.input);
    }
    if (n.type === "human_gate") { out.send_back = isNonEmptyString(n.send_back) ? n.send_back : ""; out.max_rounds = Number.isInteger(n.max_rounds) ? n.max_rounds : 3; }
    const fail = n.on_fail || n.onFail;
    /* 第 348 轮：条件路由原样归一（when 只留白名单字段，不把别的东西带进 run 状态） */
    if (Array.isArray(n.next) && n.next.length) {
      out.next = n.next.map((r) => {
        const item = { goto: String(r.goto) };
        const w = r.when;
        if (w && typeof w === "object") {
          const when = { node: String(w.node), field: String(w.field).trim(), op: String(w.op).trim() };
          if (w.value !== undefined) when.value = w.value;
          item.when = when;
        }
        return item;
      });
    }
    if (fail && isNonEmptyString(fail.goto)) out.on_fail = { goto: fail.goto };
    if (Number.isInteger(n.max_attempts)) out.max_attempts = n.max_attempts;
    return out;
  });
  const out = { id: def.id, title: def.title, version: Number.isInteger(def.version) ? def.version : 1, nodes };
  /* 第 346 轮（LOOP 库）：base = 用哪套执行者跑（内置流程被固化成库版本后，id 可能变、执行者仍是原来那套）；
     source = 从哪条成功 run 固化来的（溯源用，不参与执行）。 */
  if (isNonEmptyString(def.base)) out.base = String(def.base).trim();
  if (def.source && typeof def.source === "object" && !Array.isArray(def.source)) {
    const src = {};
    if (isNonEmptyString(def.source.fromRunId)) src.fromRunId = String(def.source.fromRunId);
    if (isNonEmptyString(def.source.savedAt)) src.savedAt = String(def.source.savedAt);
    if (Object.keys(src).length) out.source = src;
  }
  return out;
}

module.exports = { NODE_TYPES, MAX_NODES, AGENT_ENGINES, AGENT_PERMISSIONS, AGENT_MODEL_SOURCES, ROUTE_OPS, ROUTE_FIELDS, validateDefinition, normalizeDefinition };