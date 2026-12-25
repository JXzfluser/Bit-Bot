"use strict";

/**
 * LOOP 定义（第 342 轮）—— 把「一次交付怎么走」从代码里拿出来，变成可校验、可版本、可复制的对象。
 *
 * 来源（对齐 LoopForge 的 LOOP）：一条交付 = Agent 节点 + Script 节点 + Human gate 节点，
 * 失败可回到指定步骤，人工可打回指定步骤。本文件只做校验与归一，不执行、不碰 IO。
 *
 * v1 边界：只支持顺序节点 + on_fail.goto + human_gate.send_back；sub_loop 与条件分支留到后面
 * （遇到 sub_loop 明确报「还不支持」，不装作能跑）。
 */

const localAgentBot = require("../local_agent_bot");

const NODE_TYPES = Object.freeze(["agent", "script", "human_gate"]);
const MAX_NODES = 40;

/* 第 347 轮（角色 = 外援 Bot）：agent 节点可选声明用哪个本机外援执行（engine / permission / modelSource / model / cwd），
   枚举与 local_agent_bot 同源，避免两处漂移。 */
const AGENT_ENGINES = localAgentBot.ENGINE_IDS;
const AGENT_PERMISSIONS = localAgentBot.PERMISSION_IDS;
const AGENT_MODEL_SOURCES = localAgentBot.MODEL_SOURCE_IDS;

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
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
    if (n.type === "sub_loop") { errors.push(at + " 是 sub_loop：v1 还不支持子流程"); continue; }
    if (!NODE_TYPES.includes(n.type)) { errors.push(at + " 类型不认识：" + String(n.type || "")); continue; }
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
    if (n.type === "human_gate") { out.send_back = isNonEmptyString(n.send_back) ? n.send_back : ""; out.max_rounds = Number.isInteger(n.max_rounds) ? n.max_rounds : 3; }
    const fail = n.on_fail || n.onFail;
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

module.exports = { NODE_TYPES, MAX_NODES, AGENT_ENGINES, AGENT_PERMISSIONS, AGENT_MODEL_SOURCES, validateDefinition, normalizeDefinition };