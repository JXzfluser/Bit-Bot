"use strict";

/**
 * llm_router.js — 核心服务内置模型路由表（第 208 轮）。
 *
 * 不启进程、不占端口、不发网络请求：把 provider 目录声明 + 本机 6h 模型
 * 缓存聚合成统一的 `provider/model` 路由表，供 listLlmCatalog 同步回显。
 *
 * 为什么不再需要 Magpie 那样的外部网关：
 *   MoonBit 内核只发一个 llm_chat effect（带 provider/model）；账号、密钥、
 *   协议转换、流式解析与跨供应商回退都在 Host FFI 这一层 —— 也就是核心
 *   服务自己。路由表只是这份能力对界面的一次同步投影，不存在「网关没启动」
 *   这种状态。外部网关退化为可选补充：只有它真的给过模型清单才纳入。
 */

const BUILTIN = "core_host_ffi";

/**
 * @param {Array} providers  listLlmCatalog 里已归一化的 provider 行
 * @param {Object} active    当前 resolveLlmConfig 结果
 * @param {Function} readCache 同步读 6h 模型缓存（host_ffi.llmReadModelsCache）
 */
function buildLlmRoutes(providers, active, readCache) {
  const list = Array.isArray(providers) ? providers : [];
  const a = active || {};
  const routes = [];
  const seen = new Set();
  const sources = { catalog: 0, cache: 0, live: 0 };

  for (const p of list) {
    const id = String((p && p.id) || "").trim();
    if (!id) continue;
    const cached = typeof readCache === "function" ? readCache(id) : null;
    const cacheModels = cached && Array.isArray(cached.models) ? cached.models : [];
    /* 可选外部网关不进内置路由表：没给过清单就一行都不占，界面上不会
       凭空出现一家永远「未连接」的 provider。 */
    if (p.gateway && !cacheModels.length) continue;

    let ids = cacheModels.length ? cacheModels.slice() : (Array.isArray(p.models) ? p.models.slice() : []);
    const source = cacheModels.length
      ? (cached && cached.stale ? "cache_stale" : "cache")
      : "catalog";
    if (!ids.length && p.model) ids = [p.model];
    /* 实时/缓存清单可能不含当前正在用的模型（平台下架、清单改名等）。
       当前模型必须钉在路由表里，否则界面会把它显示成「可切换」，
       而内核其实已经在用它 —— 状态与事实不符。 */
    if (p.active && a.model && !ids.includes(String(a.model))) ids.unshift(String(a.model));

    for (const raw of ids) {
      const model = String(raw || "").trim();
      const key = id + "/" + model;
      if (!model || seen.has(key)) continue;
      seen.add(key);
      const current = id === String(a.provider_id || "") && model === String(a.model || "");
      /* 补进来的当前项来自目录声明，不冒充缓存/实时清单。 */
      const rowSource = current && cacheModels.length && !cacheModels.includes(model) ? "catalog" : source;
      routes.push({
        provider: id,
        label: p.label || id,
        model: model,
        source: rowSource,
        key_configured: Boolean(p.key_configured),
        active: Boolean(p.active),
        gateway: Boolean(p.gateway),
        current: current,
      });
      if (rowSource === "catalog") sources.catalog++;
      else sources.cache++;
    }
  }

  /* 当前路由钉在最上面：打开模型中心第一眼先确认「现在走哪条」。 */
  routes.sort((x, y) => (y.current ? 1 : 0) - (x.current ? 1 : 0));
  return {
    ok: true,
    builtin: BUILTIN,
    routes: routes,
    active_route: routes.find((r) => r.current) || null,
    sources: sources,
    pretend_ready: false,
  };
}

/** 渲染层兜底：老版本 Host 没回显 routes 时，用目录声明就地汇总。 */
function routesFromCatalog(cat) {
  const a = (cat && cat.active) || {};
  const out = [];
  for (const p of (cat && cat.providers) || []) {
    if (!p || (p.gateway && !(p.models || []).length)) continue;
    const ids = (Array.isArray(p.models) && p.models.length ? p.models : [p.model]).filter(Boolean);
    for (const m of ids) out.push({
      provider: p.id, label: p.label || p.id, model: String(m),
      source: "catalog", key_configured: Boolean(p.key_configured),
      active: Boolean(p.active), gateway: Boolean(p.gateway),
      current: p.id === a.provider_id && String(m) === String(a.model || ""),
    });
  }
  out.sort((x, y) => (y.current ? 1 : 0) - (x.current ? 1 : 0));
  return { ok: true, builtin: BUILTIN, routes: out, active_route: out.find((r) => r.current) || null, sources: { catalog: out.length }, pretend_ready: false };
}

module.exports = { buildLlmRoutes, routesFromCatalog, BUILTIN };
