"use strict";

/**
 * ipc/plugins.js — 插件域：manifest 安装/授权/启用/卸载（plugins:pick / plugins）+ MCP 面板（plugins:list / toolToggle / op）。
 *
 * 第 156 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */

const pluginManifest = require("../../shared/plugin_manifest");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const BrowserWindow = ctx.BrowserWindow;
  const dialog = ctx.dialog;
  const ffi = ctx.ffi;
  const DATA_ROOT = ctx.dataRoot;

/* Plugin manifest v1：安装只复制、启用要授权、卸载可回退。 */
ipcMain.handle("bitbot:plugins:pick", async () => {
  try {
    const win = BrowserWindow.getFocusedWindow() || ctx.getMainWindow();
    const r = await dialog.showOpenDialog(win, {
      title: "选择插件目录",
      properties: ["openDirectory"],
    });
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
    return { ok: true, path: r.filePaths[0] };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("bitbot:plugins", async (_e, payload) => {
  try {
    const p = payload || {};
    const op = String(p.op || "list");
    if (op === "list") return pluginManifest.listPlugins(DATA_ROOT);
    if (op === "install") return pluginManifest.installPlugin(DATA_ROOT, p.source_dir, { force: p.force === true });
    if (op === "grant") return pluginManifest.grantPermissions(DATA_ROOT, p.id, p.permissions || []);
    if (op === "enable") return pluginManifest.setEnabled(DATA_ROOT, p.id, true);
    if (op === "disable") return pluginManifest.setEnabled(DATA_ROOT, p.id, false);
    if (op === "tool") return pluginManifest.setToolEnabled(DATA_ROOT, p.id, p.tool, p.enabled !== false);
    if (op === "uninstall") return pluginManifest.uninstallPlugin(DATA_ROOT, p.id);
    if (op === "audit") return pluginManifest.readAudit(DATA_ROOT, Number(p.limit) || 20);
    return { ok: false, error: "unknown_plugin_op", op };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("bitbot:plugins:list", async (_e, opts) => {
  try {
    const query = String((opts && opts.query) || "");
    const results = await ffi.executeHostEffects(
      [{ kind: "mcp_list_plugins", command: query ? "q=" + query : "q=" }],
      { sessionId: "plugins-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === "mcp_list_plugins");
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return {
      ok: Boolean(hit && hit.ok),
      plugins: Array.isArray(payload.plugins) ? payload.plugins : [],
      count: payload.count != null ? payload.count : null,
      query: payload.query || query || null,
      error: hit && !hit.ok ? hit.error || "host_failed" : undefined,
      pretend_listing: false,
    };
  } catch (err) {
    return {
      ok: false,
      plugins: [],
      error: String(err && err.message ? err.message : err),
      pretend_listing: false,
    };
  }
});
ipcMain.handle("bitbot:plugins:toolToggle", async (_e, opts) => {
  const ns = String((opts && opts.namespace) || "").trim();
  const tool = String((opts && opts.tool) || "").trim();
  const enabled = Boolean(opts && opts.enabled);
  if (!ns || !tool) return { ok: false, error: "namespace+tool required" };
  try {
    const results = await ffi.executeHostEffects(
      [{ kind: "mcp_tool_toggle", command: `${ns}|${tool}|${enabled ? "on" : "off"}` }],
      { sessionId: "plugins-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === "mcp_tool_toggle");
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return {
      ok: Boolean(hit && hit.ok),
      refused: Boolean(payload.refused),
      error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
      namespace: payload.namespace || ns,
      tool: payload.tool || tool,
      enabled: payload.enabled === undefined ? null : Boolean(payload.enabled),
      pretend_toggled: false,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      pretend_toggled: false,
    };
  }
});
/**
 * GP-A2: Add / Uninstall from the Connect apps panel. Same Host raw handlers
 * as the kernel InstallPlugin / UninstallPlugin effects (durable stores,
 * honest refusal for unknown ids; no transcript noise for menu clicks).
 */
ipcMain.handle("bitbot:plugins:op", async (_e, opts) => {
  const action = String((opts && opts.action) || "");
  const pluginId = String((opts && opts.plugin_id) || "").trim();
  if (!pluginId || (action !== "install" && action !== "uninstall")) {
    return { ok: false, error: "action must be install|uninstall with plugin_id" };
  }
  const kind = action === "install" ? "mcp_namespace" : "mcp_uninstall";
  try {
    const results = await ffi.executeHostEffects(
      [{ kind, command: pluginId }],
      { sessionId: "plugins-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === kind);
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return {
      ok: Boolean(hit && hit.ok),
      refused: Boolean(payload.refused),
      error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
      plugin_id: payload.plugin_id || pluginId,
      namespace: payload.namespace || null,
      status: payload.status || null,
      skills: Array.isArray(payload.skills) ? payload.skills : null,
      tools: Array.isArray(payload.tools) ? payload.tools : null,
      pretend_registered: false,
      pretend_uninstalled: false,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
    };
  }
});
}

module.exports = { register };
