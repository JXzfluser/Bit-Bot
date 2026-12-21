"use strict";

/**
 * llm_catalog_store.js — 第 294 轮：providers.json 读取/种子/基础合并抽离出 host_ffi。
 *
 * 为什么从 host_ffi.js 外移：ADR 0016 架构棘轮规定巨型文件只许下降；第 294 轮
 * 要把 WorkBuddy 可用模型合成虚拟 provider 接进目录，顺带把目录文件读取这段
 * 纯数据逻辑抽成独立模块（host_ffi 净减行，基线同步收紧）。
 *
 * 语义与原 host_ffi.loadLlmProviders 完全一致：
 *   - 文件不存在 → 写种子（version 1 / deepseek / 内置 DEFAULT_LLM_PROVIDERS）；
 *   - 坏 JSON / 空 providers → 回内置目录；
 *   - 已淘汰 provider（RETIRED_LLM_PROVIDER_IDS，如 openrouter）读取时过滤；
 *   - 内置 provider 保证在场（用户同名条目优先）；
 *   - 最后合并 WorkBuddy 可用模型虚拟 provider（只在内存，不写回文件）。
 */

const fs = require("fs");
const path = require("path");
const wbGw = require("./llm_workbuddy_gateway");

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
  const stored = loadStored(dir, defaults, o.retiredIds);
  const wb = wbGw.readProvider(o.wbCtx);
  return wbGw.mergeIntoCatalog(stored, wb);
}

module.exports = { load, loadStored };