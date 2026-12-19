"use strict";

/**
 * ipc/llm.js — 大模型供应商配置 / 模型目录 / 采样参数 / 连通性测试 IPC 域。
 *
 * 第 155 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */

const llmQuota = require("../../shared/llm_quota");
const llmRouter = require("../../shared/llm_router");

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
