"use strict";

/**
 * llm_catalog_store.js — providers.json 读取/种子/基础合并（第 294 轮从 host_ffi 外移）。
 *
 * 语义：
 *   - 文件不存在 → 写种子（version 1 / deepseek / 内置 DEFAULT_LLM_PROVIDERS）；
 *   - 坏 JSON / 空 providers → 回内置目录；
 *   - 已淘汰 provider（RETIRED_LLM_PROVIDER_IDS，如 openrouter）读取时过滤；
 *   - 内置 provider 保证在场（用户同名条目优先）。
 *
 * 第 298 轮纠正：不再把 BitBot 模型写进 WorkBuddy 再合成 workbuddy-gateway
 * 虚拟 provider；目录只包含 BitBot 自己能调用且有密钥/授权的供应商。
 */

const fs = require("fs");
const path = require("path");

function loadStored(dir, defaults, retiredIds) {
  const file = path.join(dir, "providers.json");
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(file)) {
    const seed = { version: 1, default_provider: "deepseek", providers: defaults };
    fs.writeFileSync(file, JSON.stringify(seed, null, 2));
    return seed;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || !Array.isArray(raw.providers) || !raw.providers.length) {
      return { version: 1, default_provider: "deepseek", providers: defaults };
    }
    const retired = new Set((retiredIds || []).map((x) => String(x || "").toLowerCase()));
    const kept = raw.providers.filter((x) => x && x.id && !retired.has(String(x.id).toLowerCase()));
    const merged = kept.length ? kept.slice() : defaults.slice();
    for (const def of defaults) {
      if (!merged.some((x) => x && x.id === def.id)) merged.push(def);
    }
    return Object.assign({}, raw, { providers: merged });
  } catch (_) {
    return { version: 1, default_provider: "deepseek", providers: defaults };
  }
}

function load(opts) {
  const o = opts || {};
  const dir = String(o.dir || "");
  const defaults = Array.isArray(o.defaults) ? o.defaults : [];
  return loadStored(dir, defaults, o.retiredIds);
}

module.exports = { load, loadStored };