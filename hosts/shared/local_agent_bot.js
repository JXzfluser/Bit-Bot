"use strict";

/**
 * local_agent_bot.js — 第 225 轮：本地 Agent Bot 的规格模型（Phase 1 切片 A）。
 *
 * 背景（用户原话）：
 *   「新建 Bot 按正常就是一个 agent，应该可以让和选择本地有的一些 agent 去用，
 *    比如 opencode、pi、codex、claude code 等主流 agent……需要适配当前项目的模型，
 *    方便用户后续迭代需求用 bot 去进行开发。」
 *
 * 定位：这是 `bots.json` 里「外援执行手」Bot 的**白名单规格**归一化与校验层，
 * 纯数据 + 纯函数，不依赖 Electron，不写盘、不联网、不 spawn 进程。
 * Phase 0 的本机探测（local_agents_probe.js）回答「装没装、什么版本」；
 * 本模块回答「这条 Bot 记录声明了哪个引擎、什么权限、模型从哪来」。
 *
 * 字段（白名单，多余字段不进规格；记录上原有字段本模块不改动）：
 *   kind         "host"（内置 BitBot，默认）| "local_agent"（本地外援）
 *   engine       claude | pi | codex | opencode（与探测模块 ENGINES 对齐）
 *   cwd          工作目录，可选；空串 = 运行时回落到仓库根目录
 *   permission   plan（只读方案）| workspace（可改本仓，默认）| ask（每步都问）
 *   modelSource  project（跟随项目模型，默认）| follow（Agent 本机配置/额度）| model（指定模型）
 *   model        指定模型名；仅 modelSource === "model" 时保留，其余一律清空
 *
 * 边界（延续 Phase 0）：
 *   - 不读取 Agent 本机配置目录里的 token / 登录态；
 *   - 不做执行、审批、spawn；那些是后续 runner / IPC 切片的事；
 *   - 旧记录没有这些字段时按 host 处理，不破坏既有 Bot。
 */

const probe = require("./local_agents_probe");

const KIND_HOST = "host";
const KIND_LOCAL_AGENT = "local_agent";

/** 引擎 id 与探测模块一一对应，避免两处枚举漂移。 */
const ENGINE_IDS = Object.freeze(probe.ENGINES.map((e) => e.id));

/** 权限三档；默认中间档「可改本仓，危险动作问」。 */
const PERMISSIONS = Object.freeze([
  { id: "plan", label: "只读方案" },
  { id: "workspace", label: "可改本仓" },
  { id: "ask", label: "每步都问" },
]);
const PERMISSION_IDS = Object.freeze(PERMISSIONS.map((p) => p.id));
const DEFAULT_PERMISSION = "workspace";

/** 模型来源三档；默认跟随项目模型（model_bridge 后续切片注入）。 */
const MODEL_SOURCES = Object.freeze([
  { id: "project", label: "跟随项目模型" },
  { id: "follow", label: "Agent 本机配置/额度" },
  { id: "model", label: "指定模型" },
]);
const MODEL_SOURCE_IDS = Object.freeze(MODEL_SOURCES.map((s) => s.id));
const DEFAULT_MODEL_SOURCE = "project";

function cleanStr(v) {
  return typeof v === "string" ? v.trim() : "";
}

function pickEnum(value, allowed, fallback) {
  const k = cleanStr(value);
  return allowed.includes(k) ? k : fallback;
}

/**
 * 把一条 Bot 记录（或表单输入）归一化成白名单规格。
 * 非法枚举回落默认值；非法 engine 原样保留小写串，交给 validate 报错，
 * 不在这里偷偷改成默认引擎（避免静默换引擎）。
 */
function normalizeSpec(input) {
  const src = input && typeof input === "object" ? input : {};
  const rawKind = cleanStr(src.kind);
  const kind = rawKind === KIND_LOCAL_AGENT ? KIND_LOCAL_AGENT : KIND_HOST;
  const engine = cleanStr(src.engine).toLowerCase();
  const permission = pickEnum(src.permission, PERMISSION_IDS, DEFAULT_PERMISSION);
  const modelSource = pickEnum(src.modelSource, MODEL_SOURCE_IDS, DEFAULT_MODEL_SOURCE);
  const cwd = cleanStr(src.cwd);
  const model = modelSource === "model" ? cleanStr(src.model) : "";
  return { kind, engine, cwd, permission, modelSource, model };
}

/** 读任意 Bot 记录的规格；旧记录缺字段时安全回落 host 规格。 */
function botSpec(bot) {
  return normalizeSpec(bot);
}

/** 是不是本地外援 Bot（host 记录一律 false）。 */
function isLocalAgentBot(bot) {
  return botSpec(bot).kind === KIND_LOCAL_AGENT;
}

/**
 * 校验规格。返回 `{ ok, errors: [] }`；host 规格无约束。
 * 校验只做结构与枚举判断，不触达本机环境。
 */
function validateLocalAgentBot(spec) {
  const errors = [];
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    return { ok: false, errors: ["spec 为空或类型错误"] };
  }
  if (spec.kind !== KIND_LOCAL_AGENT) {
    return { ok: true, errors };
  }
  if (!spec.engine) {
    errors.push("engine 缺失");
  } else if (!ENGINE_IDS.includes(spec.engine)) {
    errors.push("engine 未知: " + spec.engine);
  }
  if (!PERMISSION_IDS.includes(spec.permission)) {
    errors.push("permission 非法: " + spec.permission);
  }
  if (!MODEL_SOURCE_IDS.includes(spec.modelSource)) {
    errors.push("modelSource 非法: " + spec.modelSource);
  }
  if (spec.modelSource === "model" && !spec.model) {
    errors.push("modelSource=model 时 model 必填");
  }
  return { ok: errors.length === 0, errors };
}

module.exports = {
  KIND_HOST,
  KIND_LOCAL_AGENT,
  ENGINE_IDS,
  PERMISSIONS,
  PERMISSION_IDS,
  DEFAULT_PERMISSION,
  MODEL_SOURCES,
  MODEL_SOURCE_IDS,
  DEFAULT_MODEL_SOURCE,
  normalizeSpec,
  botSpec,
  isLocalAgentBot,
  validateLocalAgentBot,
};
