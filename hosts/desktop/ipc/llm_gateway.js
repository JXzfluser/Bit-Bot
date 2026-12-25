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
 *                                                      |"workbuddyAccount"|"workbuddyAuthStatus"
 *                                                      |"workbuddyAuthStart"|"workbuddyAuthPoll"|"workbuddySignOut"}
 *   bitbot:llm:accounts  无 action → 账号会话清单；action {op:"refresh"|"reset", id}
 * 所有回包只含密钥尾 4 位；新建 key 的明文只在 createKey 那一次回包里出现。
 *
 * 第 298 轮方向纠正：删除 workbuddyStatus / workbuddyLink / workbuddyUnlink，
 * BitBot 不再把本机网关模型写进 ~/.workbuddy/models.json；只保留只读的
 * workbuddyAccount（返回 WorkBuddy 客户端自带的内置模型清单，不碰登录凭据）。
 */

const llmGateway = require("../../shared/llm_gateway");
const llmAccounts = require("../../shared/llm_accounts");
const llmLocalSources = require("../../shared/llm_local_sources");
const llmAgentPresets = require("../../shared/llm_agent_presets");
const llmAgentRoutes = require("../../shared/llm_agent_routes");
const llmWorkbuddyAccount = require("../../shared/llm_workbuddy_account");
const llmWorkbuddyCloud = require("../../shared/llm_workbuddy_cloud");

let gateway = null;
let gatewayRoot = "";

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
  // 提前登记桌面网关实例，供外援 Bot 的模型桥复用同一个 127.0.0.1 服务。
  try { llmGateway.setSharedGateway(ensureGateway(ctx)); } catch (_) {}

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
      /* 第 298 轮：只读 WorkBuddy 客户端内置模型清单（不写 ~/.workbuddy/models.json，不读加密凭据）。 */
      if (action.op === "workbuddyAccount") {
        return llmWorkbuddyAccount.readStatus({ env: (ctx && ctx.env) || process.env });
      }
      /* 第 299 轮：WorkBuddy 官方账号授权（浏览器 OAuth）。凭证只存 BitBot data/llm/workbuddy-auth.json，
         返回给渲染层的内容永远不含 access/refresh token。 */
      if (action.op === "workbuddyAuthStatus") {
        return llmWorkbuddyCloud.status(ctx.dataRoot);
      }
      if (action.op === "workbuddyAuthStart") {
        try {
          return await llmWorkbuddyCloud.startAuth();
        } catch (err) {
          return { ok: false, error: String((err && err.message) || err), error_code: "workbuddy_auth_start_failed" };
        }
      }
      if (action.op === "workbuddyAuthPoll") {
        try {
          return await llmWorkbuddyCloud.pollAuth(ctx.dataRoot, action.state);
        } catch (err) {
          return { ok: false, error: String((err && err.message) || err), error_code: "workbuddy_auth_poll_failed" };
        }
      }
      if (action.op === "workbuddySignOut") {
        try {
          llmWorkbuddyCloud.signOut(ctx.dataRoot);
          return { ok: true };
        } catch (err) {
          return { ok: false, error: String((err && err.message) || err) };
        }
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
