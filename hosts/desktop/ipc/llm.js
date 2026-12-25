"use strict";

/**
 * ipc/llm.js — 大模型供应商配置 / 模型目录 / 采样参数 / 连通性测试 IPC 域。
 *
 * 第 155 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */

const llmQuota = require("../../shared/llm_quota");
const llmRouter = require("../../shared/llm_router");
const llmLocalSources = require("../../shared/llm_local_sources");
const llmLocalTools = require("../../shared/llm_local_tools");
const fs = require("fs");
const path = require("path");
const os = require("os");

/** 本机服务探测：短超时 GET，失败一律 null（不抛、不编）。 */
async function fetchJsonShort(url, timeoutMs) {
  return fetchJsonShortOpts(url, { method: "GET" }, timeoutMs);
}

/** 本机服务 POST（Ollama /api/show 之类）；短超时，失败一律 null（不抛、不编）。 */
async function fetchJsonPost(url, body, timeoutMs) {
  return fetchJsonShortOpts(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  }, timeoutMs);
}

async function fetchJsonShortOpts(url, init, timeoutMs) {
  try {
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch (_) { /* ignore */ } }, timeoutMs || 900) : null;
    const res = await fetch(url, Object.assign({}, init, {
      headers: Object.assign({ Accept: "application/json" }, (init && init.headers) || {}),
      signal: ctl ? ctl.signal : undefined,
    }));
    if (timer) clearTimeout(timer);
    if (!res || !res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  }
}

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const ffi = ctx.ffi;
  const app = ctx.app;
  const DESKTOP_ENV_LOCAL = ctx.desktopEnvLocal;

ipcMain.handle("bitbot:llm:status", async () => {
  try {
    const cfg = ffi.resolveLlmConfig();
    return {
      ok: true,
      provider_id: cfg.provider_id,
      label: cfg.label,
      model: cfg.model,
      base_url: cfg.base_url,
      temperature: cfg.temperature,
      max_tokens: cfg.max_tokens || 0,
      thinking: cfg.thinking || null,
      key_configured: Boolean(cfg.key_configured),
      key_source: cfg.key_source,
      env_local_hint: app.isPackaged ? DESKTOP_ENV_LOCAL : "hosts/desktop/.env.local",
      pretend_ready: false,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      pretend_ready: false,
    };
  }
});

/**
 * 列出一家 provider 能聊的模型。
 * 为什么要这条 IPC：/v1/models 是每个 OpenAI 兼容端点都有的能力，但以前界面
 * 只有目录里那一个 model 字段 ⇒ 用户以为「就一个模型」。
 * force=true 是界面上的「刷新」，绕过 6 小时缓存。
 */
ipcMain.handle("bitbot:llm:models", async (_e, payload) => {
  const provider = String((payload && payload.provider) || "").trim();
  const force = Boolean(payload && payload.force);
  try {
    if (typeof ffi.llmProviderModels !== "function") {
      return { ok: false, provider_id: provider, models: [], residual: "host_too_old" };
    }
    return await ffi.llmProviderModels(provider, { force });
  } catch (err) {
    return {
      ok: false,
      provider_id: provider,
      models: [],
      residual: String((err && err.message) || err),
    };
  }
});

ipcMain.handle("bitbot:llm:catalog", async () => {
  try {
    if (typeof ffi.listLlmCatalog === "function") {
      return ffi.listLlmCatalog();
    }
    const cfg = ffi.resolveLlmConfig();
    return {
      ok: true,
      active: {
        provider_id: cfg.provider_id,
        label: cfg.label,
        model: cfg.model,
        thinking: cfg.thinking || null,
        key_configured: Boolean(cfg.key_configured),
      },
      providers: [],
      pretend_ready: false,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      pretend_ready: false,
    };
  }
});

/** 账号与额度：每家供应商的登录态（有没有密钥）+ 向供应商余额接口查到的当前额度。 */
ipcMain.handle("bitbot:llm:quota", async () => {
  try {
    const cat = ffi.listLlmCatalog();
    const cfg = ffi.resolveLlmConfig();
    return await llmQuota.listQuota((cat && cat.providers) || [], cfg || {});
  } catch (err) {
    return { ok: false, items: [], error: String((err && err.message) || err) };
  }
});

/** 模型池 + 优先规则：账号池 → 统一模型池 → 分档位回退链。
 *  payload.action（可选）= { op: "add"|"remove"|"move"|"reset", profile, key, dir }，改完原子落盘 routing.json。 */
ipcMain.handle("bitbot:llm:router", async (_e, payload) => {
  try {
    const cat = typeof ffi.listLlmCatalog === "function" ? ffi.listLlmCatalog() : { active: ffi.resolveLlmConfig(), providers: [] };
    let routing = llmRouter.loadRouting(ctx.dataRoot);
    if (payload && payload.action) {
      routing = llmRouter.saveRouting(ctx.dataRoot, llmRouter.mutateRouting(routing, payload.action));
    }
    const pool = llmRouter.poolFromCatalog(cat);
    const profiles = {};
    for (const p of llmRouter.PROFILE_IDS) {
      profiles[p] = llmRouter.planChain(routing, pool, { profile: p });
    }
    return { ok: true, routing, pool, profiles, active: cat.active || {} };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      routing: llmRouter.emptyRouting(),
      pool: [],
      profiles: {},
    };
  }
});

/**
 * 本机账号 / 本机模型「授权接入」（第 220 轮，Magpie 式）。
 *   payload 无 action             → 探测全部来源（文件型同步 + 本机服务异步探活）
 *   payload.action = { op: "link", source, label }   → 读本机明文凭据/本机服务，写 provider + .env.local + local_links.json
 *   payload.action = { op: "unlink", source }        → 移出 provider、清 .env.local 里的那把 key、删链接记录
 * 诚实边界：加密信封 / 应用沙箱 Cookie / 没装 → 只回状态，不写任何东西。
 */
ipcMain.handle("bitbot:llm:localSources", async (_e, payload) => {
  const localCtx = () => ({ home: os.homedir(), env: process.env, platform: process.platform, dataRoot: ctx.dataRoot });
  const probeLocal = async () => {
    const list = llmLocalSources.probeAll(localCtx());
    const caps = llmLocalTools.loadCaps(ctx.dataRoot);
    for (const item of list) {
      if (item.kind === "service") {
        const svc = item.service;
        delete item.service;
        if (!svc) { item.state = "not_found"; continue; }
        item.base_url = svc.base_url;
        const json = await fetchJsonShort(svc.url, 900);
        const models = json ? llmLocalSources.parseServiceModels(item.id, json) : [];
        if (!models.length) { item.state = "down"; continue; }
        item.models = models;
        item.model = models[0];
        item.state = item.link ? "linked" : "available";
        /* 第 265 轮：linked 服务对比「接入时记下的清单」与当前清单，出 stale 差异；
           服务 down 时上面已 continue，available 时没有 link 记录，都不算 stale。 */
        if (item.link) {
          const diff = llmLocalSources.diffModels(item.link.models || [], item.models);
          item.stale = diff.stale;
          item.stale_added = diff.added;
          item.stale_removed = diff.removed;
        }
      }
      /* 第 264 轮：如实标出哪些本地模型「不支持工具调用」（纯对话）——
         一半来自 wire 撞过 400 后记下的缓存（model_caps.json），Ollama 另用
         /api/show 的 capabilities 直接问出来，不必等第一次失败才告诉用户。 */
      const src = llmLocalSources.sourceById(item.id) || {};
      const noTools = (Array.isArray(item.models) ? item.models : []).filter((m) =>
        llmLocalTools.isToolsDisabled(caps, src.provider_id, m),
      );
      if (item.id === "ollama" && item.models && item.models.length && item.base_url) {
        const root = String(item.base_url).replace(/\/+$/, "").replace(/\/v1$/, "");
        for (const m of item.models.slice(0, 8)) {
          if (noTools.includes(m)) continue;
          const show = await fetchJsonPost(root + "/api/show", { name: m }, 900);
          if (llmLocalSources.showSupportsTools(show) === false) noTools.push(m);
        }
      }
      item.no_tools = noTools;
    }
    return list;
  };
  try {
    const p = payload && typeof payload === "object" ? payload : {};
    const action = p.action || null;
    const links = llmLocalSources.loadLinks(ctx.dataRoot);
    const provPath = path.join(ctx.dataRoot, "llm", "providers.json");
    if (action && action.op === "link") {
      const id = String(action.source || "").trim().toLowerCase();
      const src = llmLocalSources.sourceById(id);
      if (!src) return { ok: false, error_code: "unknown_source", sources: await probeLocal() };
      const probed = (await probeLocal()).find((x) => x.id === id) || {};
      // 探测列表不回传明文 api_key（会进渲染层）；接入这一步才在本进程里现读
      let credential = probed;
      if (src.kind === "credential") {
        const raw = llmLocalSources.probeCredential(id, localCtx()) || {};
        credential = Object.assign({}, raw, {
          base_url: raw.base_url || probed.base_url || "",
          model: raw.model || probed.model || "",
          models: probed.models && probed.models.length ? probed.models : (raw.model ? [raw.model] : []),
        });
      }
      const built = llmLocalSources.buildProvider(id, credential, { label: p.label || (action && action.label) || id, models: credential.models, model: p.model || (action && action.model) });
      if (!built.ok) return { ok: false, error_code: built.error_code, sources: await probeLocal() };
      const prov = built.provider;
      if (typeof ffi.upsertLlmProvider !== "function") return { ok: false, error_code: "host_too_old", sources: await probeLocal() };
      const upserted = ffi.upsertLlmProvider({ id: prov.id, label: prov.label, base_url: prov.base_url, model: prov.model, models: prov.models });
      if (!upserted || upserted.ok === false) {
        return { ok: false, error_code: "upsert_failed", error: (upserted && upserted.error) || "", sources: await probeLocal() };
      }
      try { if (typeof ctx.upsertEnvLocal === "function") ctx.upsertEnvLocal({ [prov.env_key]: prov.api_key }); } catch (_) { /* 落环境失败不假装已接入 */ }
      links.links[id] = {
        source: id, provider_id: prov.id, linked_at: Date.now(), account: probed.account || "",
        base_url: prov.base_url, model: prov.model, models: prov.models,
      };
      llmLocalSources.saveLinks(ctx.dataRoot, links);
      return { ok: true, source: id, provider: prov, sources: await probeLocal() };
    }
    if (action && action.op === "sync") {
      const id = String(action.source || "").trim().toLowerCase();
      const src = llmLocalSources.sourceById(id);
      if (!src) return { ok: false, error_code: "unknown_source", sources: await probeLocal() };
      const probed = (await probeLocal()).find((x) => x.id === id) || {};
      if (!Array.isArray(probed.models) || !probed.models.length) {
        return { ok: false, error_code: "no_models", sources: await probeLocal() };
      }
      /* 只刷新模型清单：保留既有 provider 的 label / env_key，不重置密钥。 */
      let prevLabel = probed.label || id;
      try {
        const prevCat = JSON.parse(fs.readFileSync(provPath, "utf8"));
        const prev = (prevCat && Array.isArray(prevCat.providers) ? prevCat.providers : [])
          .find((x) => String((x && x.id) || "").toLowerCase() === src.provider_id);
        if (prev && prev.label) prevLabel = prev.label;
      } catch (_) { /* 目录文件缺失/损坏：标签退回 id，不写环境密钥 */ }
      if (typeof ffi.upsertLlmProvider !== "function") return { ok: false, error_code: "host_too_old", sources: await probeLocal() };
      const upserted = ffi.upsertLlmProvider({
        id: src.provider_id, label: prevLabel, base_url: probed.base_url || "",
        model: probed.model, models: probed.models,
      });
      if (!upserted || upserted.ok === false) {
        return { ok: false, error_code: "upsert_failed", error: (upserted && upserted.error) || "", sources: await probeLocal() };
      }
      if (links.links[id]) {
        links.links[id].models = probed.models;
        links.links[id].model = probed.model;
        links.links[id].base_url = probed.base_url || links.links[id].base_url;
        llmLocalSources.saveLinks(ctx.dataRoot, links);
      }
      return { ok: true, source: id, sources: await probeLocal() };
    }
    if (action && action.op === "unlink") {
      const id = String(action.source || "").trim().toLowerCase();
      const src = llmLocalSources.sourceById(id);
      if (!src) return { ok: false, error_code: "unknown_source", sources: await probeLocal() };
      try {
        if (fs.existsSync(provPath)) {
          const cat = JSON.parse(fs.readFileSync(provPath, "utf8"));
          if (cat && Array.isArray(cat.providers)) {
            const next = cat.providers.filter((x) => String((x && x.id) || "").toLowerCase() !== src.provider_id);
            if (next.length && next.length !== cat.providers.length) {
              fs.writeFileSync(provPath, JSON.stringify(Object.assign({}, cat, { providers: next }), null, 2));
            }
          }
        }
      } catch (_) { /* 目录文件坏了：env 与链接记录仍要清 */ }
      try { if (typeof ctx.upsertEnvLocal === "function") ctx.upsertEnvLocal({ [src.env_key]: "" }); } catch (_) { /* ignore */ }
      if (links.links[id]) {
        delete links.links[id];
        llmLocalSources.saveLinks(ctx.dataRoot, links);
      }
      return { ok: true, source: id, sources: await probeLocal() };
    }
    return { ok: true, sources: await probeLocal() };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), sources: [] };
  }
});

/** 保存自定义 OpenAI 兼容端点到 providers.json（可出现在模型切换菜单）。 */
ipcMain.handle("bitbot:llm:upsertProvider", async (_e, payload) => {
  try {
    if (typeof ffi.upsertLlmProvider !== "function") {
      return { ok: false, error: "host_too_old" };
    }
    return ffi.upsertLlmProvider(payload || {});
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** 持久化 temperature / max_tokens 到 active.json。 */
ipcMain.handle("bitbot:llm:saveSampling", async (_e, payload) => {
  try {
    if (typeof ffi.saveLlmSampling !== "function") {
      return { ok: false, error: "host_too_old" };
    }
    return ffi.saveLlmSampling(payload || {});
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** 测连通：GET {base}/models（通用 OpenAI 兼容）。 */
ipcMain.handle("bitbot:llm:test", async (_e, payload) => {
  try {
    if (typeof ffi.testLlmConnection !== "function") {
      return { ok: false, error: "host_too_old" };
    }
    return await ffi.testLlmConnection(payload || {});
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});
}

module.exports = { register };
