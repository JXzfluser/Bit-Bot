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

/* ===== 第 214 轮：模型池 + 优先规则（Magpie 式「账号池 → 统一模型池 → 有序回退」） =====
 * 上面是「目录投影成一张路由表」；这一段往前再走一步：把多个账号/供应商下的模型
 * 汇成一个池子，并让用户把「主选 → 备用 1 → 备用 2」的优先顺序持久化下来。
 * 数据文件：<DATA_ROOT>/llm/routing.json
 *   { version: 1, updated_at, profiles: { default: [key...], cheap: [...], quality: [...] } }
 *   key = "<provider_id>::<model>"（与 providers.json 顺序解耦，删一家供应商不串位）。
 * 纯数据逻辑，不碰网络；跨家回退的执行仍在 host_ffi.llmFallbackConfigs。
 */
const fs = require("fs");
const path = require("path");

const ROUTING_VERSION = 1;
const PROFILE_IDS = ["default", "cheap", "quality"];

function modelKey(provider, model) {
  return String(provider || "").trim().toLowerCase() + "::" + String(model || "").trim();
}

function emptyRouting() {
  return { version: ROUTING_VERSION, updated_at: 0, profiles: { default: [], cheap: [], quality: [] } };
}

function normalizeRouting(raw) {
  const out = emptyRouting();
  if (!raw || typeof raw !== "object") return out;
  out.updated_at = Number(raw.updated_at) || 0;
  const src = raw.profiles && typeof raw.profiles === "object" ? raw.profiles : {};
  for (const p of PROFILE_IDS) {
    const arr = Array.isArray(src[p]) ? src[p] : [];
    const seen = new Set();
    out.profiles[p] = arr.map((k) => String(k || "").trim()).filter((k) => {
      if (!k || !k.includes("::") || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  return out;
}

function routingPath(dataRoot) {
  const root = String(dataRoot || process.env.BITBOT_DATA_ROOT || path.resolve(process.cwd(), "data"));
  return path.join(root, "llm", "routing.json");
}

function loadRouting(dataRoot) {
  try {
    return normalizeRouting(JSON.parse(fs.readFileSync(routingPath(dataRoot), "utf8")));
  } catch (_) {
    return emptyRouting();
  }
}

/** 原子写：临时文件 + rename，写一半不会把规则文件写坏。 */
function saveRouting(dataRoot, routing) {
  const next = normalizeRouting(routing);
  next.updated_at = Date.now();
  const file = routingPath(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file);
  return next;
}

/** catalog（listLlmCatalog 回显）→ 统一模型池。providers 的 models/model + routes 额外模型都进池。 */
function poolFromCatalog(catalog) {
  const providers = catalog && Array.isArray(catalog.providers) ? catalog.providers : [];
  const active = (catalog && catalog.active) || {};
  const activeProvider = String(active.provider_id || "").toLowerCase();
  const activeModel = String(active.model || "");
  const routes = catalog && catalog.routes && Array.isArray(catalog.routes.routes) ? catalog.routes.routes : [];
  const routeByKey = new Map();
  for (const r of routes) if (r && r.provider && r.model) routeByKey.set(modelKey(r.provider, r.model), r);
  const out = [];
  const seen = new Set();
  const push = (p, m) => {
    if (!p || !p.id || !m) return;
    const key = modelKey(p.id, m);
    if (seen.has(key)) return;
    seen.add(key);
    const providerId = String(p.id).toLowerCase();
    const r = routeByKey.get(key);
    out.push({
      key: key,
      provider_id: providerId,
      label: p.label || p.id,
      model: String(m),
      signed_in: Boolean(p.key_configured || p.active),
      requires_login: Boolean(p.auth_mode === "workbuddy_account" || p.requires_public_config),
      current: (providerId === activeProvider && String(m) === activeModel) || Boolean(r && r.current),
      gateway: Boolean(p.gateway),
      source: (r && r.source) || "catalog",
    });
  };
  for (const p of providers) {
    if (!p || !p.id) continue;
    if (p.gateway && !(Array.isArray(p.models) && p.models.length) && !p.model) continue;
    const models = Array.isArray(p.models) && p.models.length ? p.models : (p.model ? [p.model] : []);
    for (const m of models) push(p, m);
  }
  for (const r of routes) {
    if (!r || !r.provider || !r.model) continue;
    const key = modelKey(r.provider, r.model);
    if (seen.has(key)) continue;
    seen.add(key);
    const providerId = String(r.provider).toLowerCase();
    out.push({
      key: key,
      provider_id: providerId,
      label: r.label || r.provider,
      model: String(r.model),
      signed_in: Boolean(r.key_configured || r.active),
      requires_login: false,
      current: Boolean(r.current),
      gateway: Boolean(r.gateway),
      source: r.source || "catalog",
    });
  }
  /* 当前正在用的模型必须钉进池子：目录/清单可能不含它（平台改名、下架），
     缺了它界面会把「正在用的」显示成可切换，状态与事实不符。 */
  const activeKey = modelKey(active.provider_id, active.model);
  if (active.provider_id && active.model && !seen.has(activeKey)) {
    const ap = providers.find((p) => String(p.id).toLowerCase() === activeKey.split("::")[0]);
    out.unshift({
      key: activeKey,
      provider_id: String(active.provider_id).toLowerCase(),
      label: (ap && ap.label) || active.provider_id,
      model: String(active.model),
      signed_in: Boolean(active.key_configured || active.active || (ap && (ap.key_configured || ap.active))),
      requires_login: false,
      current: true,
      gateway: false,
      source: "catalog",
    });
  } else if (active.provider_id && active.model) {
    const cur = out.find((e) => e.key === activeKey);
    if (cur) cur.current = true;
  }
  return out;
}

/**
 * 计算某个档位的回退链：current(primary) → 规则里已登录的模型(backup) → 其余已登录模型(auto)。
 * 未登录的不进链（不把没钥匙的账号排成「备用」）；不在池里的 key 静默跳过。
 */
function planChain(routing, pool, opts) {
  const profile = PROFILE_IDS.includes(opts && opts.profile) ? opts.profile : "default";
  const byKey = new Map((pool || []).map((e) => [e.key, e]));
  const ordered = [];
  const seen = new Set();
  const add = (key, role) => {
    if (seen.has(key)) return;
    const e = byKey.get(key);
    if (!e) return;
    if (role !== "primary" && !e.signed_in) return;
    seen.add(key);
    ordered.push(Object.assign({}, e, { role: role }));
  };
  for (const e of pool || []) if (e.current) add(e.key, "primary");
  const rules = routing && routing.profiles && Array.isArray(routing.profiles[profile]) ? routing.profiles[profile] : [];
  for (const k of rules) add(k, ordered.length ? "backup" : "primary");
  for (const e of pool || []) if (e.signed_in) add(e.key, "auto");
  return ordered;
}

/** 纯函数改规则：add / remove / move(up|down) / reset；返回新对象不改入参。 */
function mutateRouting(routing, action) {
  const r = normalizeRouting(JSON.parse(JSON.stringify(routing || {})));
  const a = action || {};
  const profile = PROFILE_IDS.includes(a.profile) ? a.profile : "default";
  const list = r.profiles[profile];
  const key = String(a.key || "").trim();
  if (a.op === "add") {
    if (key.includes("::") && !list.includes(key)) list.push(key);
  } else if (a.op === "remove") {
    r.profiles[profile] = list.filter((k) => k !== key);
  } else if (a.op === "move") {
    const i = list.indexOf(key);
    const j = a.dir === "up" ? i - 1 : i + 1;
    if (i >= 0 && j >= 0 && j < list.length) {
      const t = list[i];
      list[i] = list[j];
      list[j] = t;
    }
  } else if (a.op === "reset") {
    r.profiles[profile] = [];
  }
  return r;
}

module.exports = {
  buildLlmRoutes,
  routesFromCatalog,
  BUILTIN,
  ROUTING_VERSION,
  PROFILE_IDS,
  modelKey,
  emptyRouting,
  normalizeRouting,
  routingPath,
  loadRouting,
  saveRouting,
  poolFromCatalog,
  planChain,
  mutateRouting,
};
