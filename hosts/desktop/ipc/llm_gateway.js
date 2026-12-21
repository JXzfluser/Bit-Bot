"use strict";

/**
 * ipc/llm_gateway.js — 标准协议出口 + 多账号会话保持 IPC 域（第 227 轮）。
 *
 * 为什么单独成域：模型接入的「出口」和「账号会话」只在桌面主进程里才成立 ——
 *   - 网关只绑 127.0.0.1 回环，密钥哈希存在 <DATA_ROOT>/llm/gateway.json；
 *   - 账号会话读的是桌面本机 .env.local / 本机登录态（与第 220 轮 localSources 同源）。
 * 所以这条通道跟 llmLocalSources 一样归桌面壳，不桥到远程运行时（服务端不持有本机凭据）。
 *
 * 通道：
 *   bitbot:llm:gateway   无 action → 网关状态；action {op:"start"|"stop"|"createKey"|"revokeKey"|"agentPresets"
 *                                                      |"workbuddyStatus"|"workbuddyLink"|"workbuddyUnlink"}
 *   bitbot:llm:accounts  无 action → 账号会话清单；action {op:"refresh"|"reset", id}
 * 所有回包只含密钥尾 4 位；新建 key 的明文只在 createKey 那一次回包里出现。
 * 第 267 轮：workbuddyLink/Unlink/Status 把本机网关的模型写进/移出 WorkBuddy 的
 * ~/.workbuddy/models.json（Magpie 同款）；gateway 专用 key 明文只写进该文件，不回包、不落日志。
 */

const http = require("http");
const llmGateway = require("../../shared/llm_gateway");
const llmAccounts = require("../../shared/llm_accounts");
const llmLocalSources = require("../../shared/llm_local_sources");
const llmAgentPresets = require("../../shared/llm_agent_presets");
const llmAgentRoutes = require("../../shared/llm_agent_routes");
const llmWorkbuddyModels = require("../../shared/llm_workbuddy_models");
const llmWorkbuddyAccount = require("../../shared/llm_workbuddy_account");

let gateway = null;
let gatewayRoot = "";

/** 用刚签发的网关 key 拉一次本机 /v1/models（127.0.0.1 回环，不走代理）。 */
function fetchGatewayModels(baseUrl, key) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(String(baseUrl || "").replace(/\/+$/, "") + "/models");
    } catch (_) {
      resolve({ ok: false, error: "invalid_gateway_url" });
      return;
    }
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: "GET", headers: { Authorization: "Bearer " + String(key || ""), Accept: "application/json" }, timeout: 5000 },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => { body += c; if (body.length > 2 * 1024 * 1024) req.destroy(); });
        res.on("end", () => {
          if (res.statusCode !== 200) { resolve({ ok: false, error: "gateway_http_" + res.statusCode }); return; }
          try {
            const j = JSON.parse(body);
            resolve({ ok: true, models: Array.isArray(j && j.data) ? j.data : [] });
          } catch (_) {
            resolve({ ok: false, error: "gateway_bad_json" });
          }
        });
      }
    );
    req.on("timeout", () => { try { req.destroy(); } catch (_) { /* ignore */ } resolve({ ok: false, error: "gateway_timeout" }); });
    req.on("error", (e) => resolve({ ok: false, error: String((e && e.code) || (e && e.message) || e) }));
    req.end();
  });
}

function originOf(url) {
  return llmWorkbuddyModels.normalizeOrigin(url);
}

function wbPickup(ctx) {
  try {
    const env = (ctx && ctx.env) || process.env;
    const p = llmWorkbuddyAccount.readPickedUp(llmWorkbuddyAccount.workbuddyHome(env, {}));
    return { picked_up: Boolean(p.picked_up), picked_count: Number(p.picked_count) || 0, picked_at: p.picked_at || null, picked_custom: Boolean(p.picked_custom) };
  } catch (_) {
    return { picked_up: false, picked_count: 0, picked_at: null, picked_custom: false };
  }
}

function workbuddyOrigin(ctx, gw) {
  const link = llmWorkbuddyModels.loadLink(ctx.dataRoot);
  if (link && link.origin) return link.origin;
  const st = gw && typeof gw.status === "function" ? gw.status() : null;
  return originOf(st && st.url);
}

function sourceOfProvider(p) {
  const id = String((p && p.id) || "").toLowerCase();
  const hit = llmLocalSources.SOURCES.find((s) => s.provider_id === id);
  return hit ? hit.id : "catalog";
}

function ensureGateway(ctx) {
  const root = String(ctx.dataRoot || "");
  if (gateway && gatewayRoot === root) return gateway;
  gatewayRoot = root;
  const ffi = ctx.ffi || {};
  gateway = llmGateway.createGateway({
    dataRoot: root,
    catalog: () => (typeof ffi.listLlmCatalog === "function"
      ? ffi.listLlmCatalog()
      : { ok: false, providers: [], active: {} }),
    authFor: (p) => {
      const envKey = String(process.env[p.key_env || p.env_key || "BITBOT_LLM_API_KEY"] || "").trim();
      let key = envKey;
      if (!key && typeof ffi.resolveLlmConfig === "function") {
        try {
          const cfg = ffi.resolveLlmConfig();
          if (cfg && String(cfg.provider_id || "").toLowerCase() === String(p.id || "").toLowerCase() && cfg.api_key) {
            key = String(cfg.api_key);
          }
        } catch (_) { /* ignore */ }
      }
      return { api_key: key, base_url: p.base_url || "" };
    },
    sourceOf: sourceOfProvider,
  });
  return gateway;
}

function register(ctx) {
  const ipcMain = ctx.ipcMain;

  ipcMain.handle("bitbot:llm:gateway", async (_e, payload) => {
    try {
      const gw = ensureGateway(ctx);
      const p = payload && typeof payload === "object" ? payload : {};
      const action = p.action || null;
      if (!action) return gw.status();
      if (action.op === "start") {
        try {
          return await gw.start(action.port !== undefined ? { port: action.port } : {});
        } catch (err) {
          const code = String((err && err.code) || "start_failed");
          return { ok: false, error: code, error_code: code, status: gw.status() };
        }
      }
      if (action.op === "stop") return await gw.stop();
      if (action.op === "createKey") {
        const created = llmGateway.createKey(ctx.dataRoot, {
          label: action.label,
          rate_limit_per_min: action.rate_limit_per_min,
        });
        return Object.assign({}, created, { status: gw.status() });
      }
      if (action.op === "revokeKey") {
        const r = llmGateway.revokeKey(ctx.dataRoot, action.id);
        return Object.assign({}, r, { status: gw.status() });
      }
      if (action.op === "agentPresets") {
        const st = gw.status();
        if (!st.running || !st.url) return { ok: false, error: "gateway_not_running", error_code: "gateway_not_running", status: st };
        /* 第 258 轮：每个 Agent 用自己在 agent_routes.json 里选的模型（没选过 → default 档）；
           action.model 仍可整体覆盖（兼容老调用方）。 */
        const routesDoc = llmAgentRoutes.loadRoutes(ctx.dataRoot);
        const models = llmAgentRoutes.modelsFor(routesDoc);
        if (action.model) for (const id of llmAgentRoutes.AGENT_IDS) models[id] = String(action.model);
        const built = llmAgentPresets.buildPresets({
          baseUrl: st.url,
          model: "default",
          models: models,
          key: action.key || "",
        });
        if (action.agent) built.presets = (built.presets || []).filter((pr) => pr.id === action.agent);
        return Object.assign({}, built, { status: st, aliases: ["default", "cheap", "quality"], routes: llmAgentRoutes.modelsFor(routesDoc) });
      }
      /* 第 267 轮：WorkBuddy 接入（Magpie 同款）—— 把本机网关的模型写进 ~/.workbuddy/models.json。 */
      /* 第 292 轮：本机 WorkBuddy 账号状态与可用模型清单（只读明文安全字段，不碰加密凭据）。 */
      if (action.op === "workbuddyAccount") {
        return llmWorkbuddyAccount.readStatus({ env: process.env });
      }
      if (action.op === "workbuddyStatus") {
        const st = gw.status();
        const origin = workbuddyOrigin(ctx, gw);
        const link = llmWorkbuddyModels.loadLink(ctx.dataRoot);
        return Object.assign(
          { ok: true, running: Boolean(st.running), gateway_url: st.url || "", link: link ? { key_tail: link.key_tail, at: link.at, count: link.count } : null },
          llmWorkbuddyModels.status(ctx, { origin }),
          wbPickup(ctx)
        );
      }
      if (action.op === "workbuddyLink") {
        const st = gw.status();
        if (!st.running || !st.url) return { ok: false, error: "gateway_not_running", error_code: "gateway_not_running", status: st };
        const origin = originOf(st.url);
        const prev = llmWorkbuddyModels.loadLink(ctx.dataRoot);
        const created = llmGateway.createKey(ctx.dataRoot, { label: "WorkBuddy" });
        const live = await fetchGatewayModels(st.url, created.key);
        if (!live.ok) {
          try { llmGateway.revokeKey(ctx.dataRoot, created.id); } catch (_) { /* ignore */ }
          return { ok: false, error: live.error || "models_fetch_failed", error_code: live.error || "models_fetch_failed", status: gw.status() };
        }
        const entries = llmWorkbuddyModels.buildEntries(live.models, { origin, apiKey: created.key });
        if (!entries.length) {
          try { llmGateway.revokeKey(ctx.dataRoot, created.id); } catch (_) { /* ignore */ }
          return { ok: false, error: "no_models", error_code: "no_models", status: gw.status() };
        }
        const wrote = llmWorkbuddyModels.apply(ctx, entries, { origin });
        if (!wrote.ok) {
          try { llmGateway.revokeKey(ctx.dataRoot, created.id); } catch (_) { /* ignore */ }
          return { ok: false, error: wrote.error || "write_failed", error_code: wrote.error_code || "write_failed", status: gw.status() };
        }
        if (prev && prev.key_id && prev.key_id !== created.id) {
          try { llmGateway.revokeKey(ctx.dataRoot, prev.key_id); } catch (_) { /* ignore */ }
        }
        llmWorkbuddyModels.saveLink(ctx.dataRoot, { key_id: created.id, key_tail: created.key_tail || ("****" + String(created.key || "").slice(-4)), origin, at: Date.now(), count: entries.length });
        return Object.assign(
          { ok: true, running: true, gateway_url: st.url, link: { key_tail: created.key_tail, count: entries.length }, ids: wrote.ids, preserved: wrote.preserved, backed_up: wrote.backed_up },
          llmWorkbuddyModels.status(ctx, { origin }),
          wbPickup(ctx),
          { status: gw.status() }
        );
      }
      if (action.op === "workbuddyUnlink") {
        const origin = workbuddyOrigin(ctx, gw);
        const prev = llmWorkbuddyModels.loadLink(ctx.dataRoot);
        const r = llmWorkbuddyModels.remove(ctx, { origin });
        if (prev && prev.key_id) {
          try { llmGateway.revokeKey(ctx.dataRoot, prev.key_id); } catch (_) { /* ignore */ }
        }
        if (r.ok) llmWorkbuddyModels.clearLink(ctx.dataRoot);
        return Object.assign(
          { ok: Boolean(r.ok), running: Boolean(gw.status().running), gateway_url: gw.status().url || "", link: null, removed: r.removed || 0 },
          r.ok ? {} : { error: r.error || "write_failed", error_code: r.error_code || "write_failed" },
          llmWorkbuddyModels.status(ctx, { origin }),
          wbPickup(ctx),
          { status: gw.status() }
        );
      }
      return { ok: false, error: "unknown_action", error_code: "unknown_action" };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  /* 第 258 轮：Agents 页 —— 每个本机 Coding Agent 从统一模型池选一个模型（Magpie 式）。
     通道：bitbot:llm:agentRoutes
       无 action                → 四个 Agent 的当前模型
       action {op:"set", agent, model}   → 设定并原子落盘（档位 default/cheap/quality 或 池 key provider::model）
       action {op:"reset", agent}        → 恢复跟随默认档
     只落本机 data/llm/agent_routes.json，不写用户 Agent 配置、不存密钥。 */
  ipcMain.handle("bitbot:llm:agentRoutes", async (_e, payload) => {
    try {
      const p = payload && typeof payload === "object" ? payload : {};
      const action = p.action || null;
      let doc = llmAgentRoutes.loadRoutes(ctx.dataRoot);
      if (action && action.op === "set") {
        const r = llmAgentRoutes.setRoute(doc, action.agent, action.model);
        if (!r.ok) return { ok: false, error_code: r.error_code, error: r.error_code, routes: llmAgentRoutes.modelsFor(doc) };
        doc = llmAgentRoutes.saveRoutes(ctx.dataRoot, r.doc);
        return { ok: true, routes: llmAgentRoutes.modelsFor(doc), agents: doc.agents };
      }
      if (action && action.op === "reset") {
        const r = llmAgentRoutes.resetRoute(doc, action.agent);
        if (!r.ok) return { ok: false, error_code: r.error_code, error: r.error_code, routes: llmAgentRoutes.modelsFor(doc) };
        doc = llmAgentRoutes.saveRoutes(ctx.dataRoot, r.doc);
        return { ok: true, routes: llmAgentRoutes.modelsFor(doc), agents: doc.agents };
      }
      if (action) return { ok: false, error_code: "unknown_action", error: "unknown_action", routes: llmAgentRoutes.modelsFor(doc) };
      return { ok: true, routes: llmAgentRoutes.modelsFor(doc), agents: doc.agents };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err), routes: {} };
    }
  });

  ipcMain.handle("bitbot:llm:accounts", async (_e, payload) => {
    try {
      const gw = ensureGateway(ctx);
      const p = payload && typeof payload === "object" ? payload : {};
      const action = p.action || null;
      if (action && action.op === "refresh") return gw.refreshAccounts();
      if (action && action.op === "reset") {
        const id = String(action.id || "").trim().toLowerCase();
        const r = llmAccounts.resetAccount(ctx.dataRoot, id);
        if (!r) return { ok: false, error: "account_not_found", error_code: "account_not_found" };
        return gw.accountsView();
      }
      return gw.accountsView();
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err), accounts: [] };
    }
  });

  /* 上次显式开启过、且还有未吊销 key：启动时自动恢复回环监听（失败不挡启动）。 */
  try {
    const gw = ensureGateway(ctx);
    const cfg = llmGateway.loadConfig(ctx.dataRoot);
    if (cfg.enabled && cfg.keys.some((k) => !k.revoked_at)) {
      Promise.resolve(gw.start({})).catch(() => { /* 端口占用等：界面如实显示未运行 */ });
    }
  } catch (_) { /* ignore */ }
}

module.exports = { register };
