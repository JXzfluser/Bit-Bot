"use strict";

/**
 * llm_workbuddy_gateway.js — 第 294 轮：把 WorkBuddy 里已接入的 BitBot 模型，
 * 反向作为「WorkBuddy 可用模型」暴露进 BitBot 自己的对话模型选择器。
 *
 * 用户原话：「WorkBuddy 显示接入了，为什么对话框没有出现相关的模型呢」。
 *
 * 数据来源只有一个：第 267 轮 BitBot 自己写进 ~/.workbuddy/models.json 的条目
 * （vendor === "bitbot" / 名字以 "BitBot · " 开头）。这些条目全都指向本机
 * BitBot 网关（http://127.0.0.1:<port>/v1/chat/completions），带的是网关专用 key。
 * 所以本模块只合成一个虚拟 provider（id = workbuddy-gateway）：
 *   - base_url / api_key 从 models.json 的 BitBot 条目读取（只接受回环地址）；
 *   - models 是条目 id（default/cheap/quality 等路由别名 + 各供应商模型）；
 *   - 不读也不解密 WorkBuddy 的账号凭据（$wbEncrypted），不调用 WorkBuddy 私有接口；
 *   - 虚拟 provider 不写回 providers.json（调用方落盘时必须剥掉），也不对移动端
 *     暴露（移动宿主不持有模型 key，沿用 mobileHost 边界）。
 *
 * 纯数据 + 只读文件；不碰网络、不落盘。
 */

const fs = require("fs");
const wbModels = require("./llm_workbuddy_models");

const PROVIDER_ID = "workbuddy-gateway";
const PROVIDER_LABEL = "WorkBuddy 可用模型";
const ALIAS_ORDER = Object.freeze(["default", "cheap", "quality"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function isLoopbackChatUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return LOOPBACK_HOSTS.has(String(u.hostname || "").toLowerCase());
  } catch (_) {
    return false;
  }
}

/** http://127.0.0.1:60770/v1/chat/completions → http://127.0.0.1:60770/v1 */
function baseUrlOfChatUrl(raw) {
  const u = String(raw || "").trim().replace(/\/+$/, "");
  if (!u) return "";
  return u.replace(/\/chat\/completions$/i, "").replace(/\/+$/, "");
}

function isBitbotCustomEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (String(entry.vendor || "").toLowerCase() === "bitbot") return true;
  if (typeof entry.name === "string" && entry.name.startsWith("BitBot · ")) return true;
  return false;
}

function orderModels(ids) {
  const seen = new Set();
  const clean = [];
  for (const raw of ids || []) {
    const id = String(raw || "").trim();
    if (!id || id.includes("::") || seen.has(id)) continue;
    seen.add(id);
    clean.push(id);
  }
  const head = ALIAS_ORDER.filter((a) => seen.has(a));
  const tail = clean.filter((a) => !ALIAS_ORDER.includes(a));
  return head.concat(tail);
}

/**
 * 读 WorkBuddy models.json 里的 BitBot 条目，合成虚拟 provider；不可用时返回 null。
 * 永远不返回/打印 api_key 到日志（只随 provider 对象交给 Host 内部解析）。
 */
function readProvider(ctx) {
  const env = (ctx && ctx.env) || process.env;
  if (String((env && env.BITBOT_MOBILE_HOST) || "") === "1") return null;
  const file = wbModels.modelsPath(ctx);
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (_) {
    return null;
  }
  const parsed = wbModels.parseDoc(text);
  if (!parsed.ok) return null;
  const entries = (parsed.models || []).filter((e) => isBitbotCustomEntry(e) && isLoopbackChatUrl(e.url));
  if (!entries.length) return null;
  const media = entries.find((e) => String(e.apiKey || "").trim() && baseUrlOfChatUrl(e.url));
  if (!media) return null;
  const base_url = baseUrlOfChatUrl(media.url);
  const api_key = String(media.apiKey || "").trim();
  const sameBase = entries.filter((e) => baseUrlOfChatUrl(e.url) === base_url);
  const models = orderModels(sameBase.map((e) => e.id || e.model));
  if (!base_url || !api_key || !models.length) return null;
  return {
    id: PROVIDER_ID,
    label: PROVIDER_LABEL,
    base_url,
    model: models[0],
    models,
    api_key,
    env_key: "",
    env_base: "",
    env_model: "",
    adapter_kind: "openai_compatible",
    /* 与内置目录契约一致：每行都声明思考开关，默认关（不往请求体加字段）。 */
    thinking: { enabled: false, mode: "enable_thinking" },
    gateway: false,
    custom: true,
    workbuddy_gateway: true,
    virtual: true,
    updated_at: new Date().toISOString(),
  };
}

/** 从已读的 catalog 里剥掉虚拟 provider 与任何附带明文 key 的行（写盘前的保险）。 */
function withoutVirtual(catalog) {
  const raw = catalog && typeof catalog === "object" ? catalog : {};
  const providers = (Array.isArray(raw.providers) ? raw.providers : [])
    .filter((p) => p && String(p.id || "").toLowerCase() !== PROVIDER_ID && !p.workbuddy_gateway)
    .map((p) => {
      if (!p || !Object.prototype.hasOwnProperty.call(p, "api_key")) return p;
      const copy = Object.assign({}, p);
      delete copy.api_key;
      return copy;
    });
  return Object.assign({}, raw, { providers });
}

/** 把虚拟 provider 合并进目录（已有用户手写同名行时以虚拟行为准，避免重复）。 */
function mergeIntoCatalog(catalog, provider) {
  const base = withoutVirtual(catalog);
  if (!provider) return base;
  base.providers = (base.providers || []).concat([provider]);
  return base;
}

module.exports = {
  PROVIDER_ID,
  PROVIDER_LABEL,
  ALIAS_ORDER,
  isLoopbackChatUrl,
  baseUrlOfChatUrl,
  isBitbotCustomEntry,
  orderModels,
  readProvider,
  withoutVirtual,
  mergeIntoCatalog,
};