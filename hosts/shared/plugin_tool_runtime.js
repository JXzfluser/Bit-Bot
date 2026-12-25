"use strict";

/**
 * plugin_tool_runtime.js — 已启用插件的 tools[] 运行时适配器（P0.1 第一切片）。
 *
 * 能力边界：
 *   - 只读取 <dataRoot>/plugins/<id>/install.json 里 enabled=true 且所有声明权限都已授权的插件；
 *   - 只为带显式执行器的 tools 暴露可执行工具（声明-only 的工具不送给模型）：
 *       handler.type === "http" → POST JSON 到 handler.url；
 *       handler.type === "mcp"  → 启动插件声明的 stdio MCP server 调 tools/call；
 *   - 调用前不信任模型参数：只把 JSON 对象交给执行器，超时/错误如实回给模型；
 *   - 每次调用写一条 plugin audit（action:"tool_call"，不记录参数与响应正文）；
 *   - 真正执行发生在 Host 侧，模型只看到 tool result 文本。
 */

const fs = require("fs");
const path = require("path");
const pluginManifest = require("./plugin_manifest");
const pluginMcpClient = require("./plugin_mcp_client");

const MAX_BODY_CHARS = 20000;
const DEFAULT_TIMEOUT_MS = 20000;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return null; }
}

function activePlugins(dataRoot) {
  const root = path.join(String(dataRoot || "."), "plugins");
  if (!dataRoot || !fs.existsSync(root)) return [];
  const out = [];
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const rec = readJson(path.join(root, ent.name, "install.json"));
    if (!rec || rec.enabled !== true) continue;
    const m = rec.manifest || {};
    const perms = Array.isArray(m.permissions) ? m.permissions : [];
    const granted = Array.isArray(rec.granted) ? rec.granted : [];
    if (!perms.every((p) => granted.includes(p))) continue;
    out.push(rec);
  }
  return out;
}

function listActiveTools(dataRoot) {
  const rows = [];
  for (const rec of activePlugins(dataRoot)) {
    const m = rec.manifest || {};
    const tools = Array.isArray(m.tools) ? m.tools : [];
    const handlers = Array.isArray(m.toolHandlers) ? m.toolHandlers : [];
    const servers = Array.isArray(m.mcpServers) ? m.mcpServers : [];
    const byName = new Map(handlers.map((h) => [h && h.name, h && h.handler]));
    const disabled = new Set(Array.isArray(rec.disabled_tools) ? rec.disabled_tools.map(String) : []);
    for (const tool of tools) {
      const fn = tool && tool.function;
      if (!fn || tool.type !== "function") continue;
      if (disabled.has(fn.name)) continue;
      const handler = byName.get(fn.name);
      if (!handler) continue;
      let mcpServer = null;
      if (handler.type === "http") {
        if (!handler.url) continue;
      } else if (handler.type === "mcp") {
        mcpServer = servers.find((s) => s && s.name === handler.server) || null;
        if (!mcpServer || !handler.tool) continue;
      } else {
        continue;
      }
      rows.push({ plugin_id: rec.id, name: fn.name, tool, handler, mcpServer });
    }
  }
  return { ok: true, tools: rows };
}

/** 送给内核 argv 的 --seed-tool 参数对；格式：name::description::schema_json。 */
function seedArgsFromTools(rows) {
  const args = [];
  for (const row of rows || []) {
    const fn = row && row.tool && row.tool.function;
    if (!fn || !fn.name) continue;
    const desc = String(fn.description || "").replace(/::/g, ": ").trim();
    const schema = JSON.stringify(fn.parameters && typeof fn.parameters === "object" ? fn.parameters : { type: "object", properties: {} });
    args.push("--seed-tool", fn.name + "::" + desc + "::" + schema);
  }
  return args;
}

function seedArgs(dataRoot) {
  return seedArgsFromTools(listActiveTools(dataRoot).tools);
}

function schemaTools(dataRoot) {
  return listActiveTools(dataRoot).tools.map((row) => row.tool);
}

async function execute(dataRoot, name, args) {
  const hit = listActiveTools(dataRoot).tools.find((row) => row.name === String(name || ""));
  if (!hit) return { handled: false, output: "" };
  const h = hit.handler || {};
  const started = Date.now();
  const payload = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  const timeoutMs = Math.max(1000, Math.min(Number(h.timeout_ms) || DEFAULT_TIMEOUT_MS, 60000));
  let status = 0;
  let ok = false;
  let output;
  if (h.type === "mcp") {
    const s = hit.mcpServer || {};
    const cwd = path.join(String(dataRoot || "."), "plugins", hit.plugin_id);
    const r = await pluginMcpClient.callTool({
      command: s.command,
      args: s.args,
      env: s.env,
      cwd: fs.existsSync(cwd) ? cwd : undefined,
      server: h.server,
      tool: h.tool,
      arguments: payload,
      timeoutMs,
    });
    status = Number(r.status) || 0;
    ok = r.ok === true;
    const err = r.error ? { error: r.error, message: r.message || "" } : {};
    output = JSON.stringify({
      ok,
      status,
      body: String(r.body || ""),
      truncated: r.truncated === true,
      transport: "mcp",
      ...err,
    });
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = Object.assign({ "Content-Type": "application/json" }, h.headers || {});
      const res = await fetch(String(h.url), {
        method: String(h.method || "POST").toUpperCase(),
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      status = res.status;
      let text = "";
      try { text = await res.text(); } catch (_) { text = ""; }
      const truncated = text.length > MAX_BODY_CHARS;
      const body = truncated ? text.slice(0, MAX_BODY_CHARS) : text;
      ok = res.ok;
      output = JSON.stringify({ ok, status, body, truncated });
    } catch (err) {
      const aborted = err && (err.name === "AbortError" || /abort/i.test(String(err.message || "")));
      output = JSON.stringify({
        ok: false,
        status,
        error: aborted ? "tool_timeout" : "tool_request_failed",
        message: String((err && err.message) || err).slice(0, 300),
      });
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    pluginManifest.recordAudit(dataRoot, {
      action: "tool_call",
      id: hit.plugin_id,
      tool: hit.name,
      ok,
      status,
      ms: Date.now() - started,
    });
  } catch (_) { /* 审计失败不影响调用结果 */ }
  return { handled: true, output };
}

module.exports = {
  MAX_BODY_CHARS,
  listActiveTools,
  schemaTools,
  seedArgsFromTools,
  seedArgs,
  execute,
};
