"use strict";

/**
 * Plugin manifest v1 — 外部能力先声明，再授权，最后才启用。
 *
 * 设计口径：
 *   - manifest 是数据，不是代码；安装只复制目录，不执行任何东西。
 *   - 路径必须是插件目录内的相对路径，`../` / 绝对路径 / symlink 都拒绝。
 *   - hook 要执行命令，就必须显式申请 `shell`；mcp server 要启动进程，
 *     就必须显式申请 `mcp`。权限不靠“默认给”。
 *   - 安装 ≠ 启用；启用前必须把声明的权限逐项授予。
 *   - 不做插件市场，不做远程下载，不碰签名；先让本机安装/卸载/授权可审计。
 */

const fs = require("fs");
const path = require("path");
const pluginTools = require("./plugin_tools");

const VERSION = 1;
const MAX_MANIFEST = 256 * 1024;
const ID_RE = /^[a-z0-9][a-z0-9._-]{2,79}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const PERMISSIONS = new Set(["fs.read", "fs.write", "network", "shell", "mcp", "secrets"]);
/* 助理包 v1（第 126 轮）：在插件清单上多一段可选的 assistant。
   它只描述「这个助理是谁、怎么说话、跑什么周期、露哪些卡片」，
   不引入任何可执行字段 —— 执行仍然只能走 hooks / mcpServers 并显式授权。 */
const ASSISTANT_FIELDS = new Set(["job", "style", "greeting", "cards", "routines"]);
const ASSISTANT_CARDS = new Set(["artifact", "approval", "issue", "report"]);
const ROUTINE_FIELDS = new Set(["id", "title", "cron", "prompt"]);

function nowIso() { return new Date().toISOString(); }

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return null; }
}

function inside(root, rel) {
  const s = String(rel || "").trim();
  if (!s) return { ok: false, error: "empty_path" };
  if (s.startsWith("/") || /^[A-Za-z]:[\\/]/.test(s)) return { ok: false, error: "absolute_path", path: s };
  const norm = path.posix.normalize(s.replace(/\\/g, "/"));
  if (norm === ".." || norm.startsWith("../") || norm.includes("/../")) {
    return { ok: false, error: "path_escape", path: s };
  }
  const full = path.resolve(root, norm);
  const rootFull = path.resolve(root);
  if (full !== rootFull && !full.startsWith(rootFull + path.sep)) {
    return { ok: false, error: "path_escape", path: s };
  }
  return { ok: true, rel: norm, full };
}

function parseManifest(raw, opts) {
  const o = opts || {};
  let doc = raw;
  if (typeof raw === "string") {
    if (Buffer.byteLength(raw, "utf8") > MAX_MANIFEST) return { ok: false, error: "manifest_too_large" };
    try { doc = JSON.parse(raw); } catch (_) { return { ok: false, error: "manifest_not_json" }; }
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { ok: false, error: "manifest_not_object" };
  const id = String(doc.id || "").trim();
  if (!ID_RE.test(id)) return { ok: false, error: "bad_id", id };
  const name = String(doc.name || "").trim();
  if (!name) return { ok: false, error: "missing_name" };
  const version = String(doc.version || "").trim();
  if (!VERSION_RE.test(version)) return { ok: false, error: "bad_version", version };
  const description = String(doc.description || "").slice(0, 2000);

  const list = (v) => Array.isArray(v) ? v : [];
  const skills = [];
  for (const p of list(doc.skills)) {
    const r = inside(o.root || ".", p);
    if (!r.ok) return { ok: false, error: "bad_skill_path", reason: r.error, path: r.path };
    if (skills.includes(r.rel)) return { ok: false, error: "duplicate_skill", path: r.rel };
    skills.push(r.rel);
  }
  const agents = [];
  for (const p of list(doc.agents)) {
    const r = inside(o.root || ".", p);
    if (!r.ok) return { ok: false, error: "bad_agent_path", reason: r.error, path: r.path };
    if (agents.includes(r.rel)) return { ok: false, error: "duplicate_agent", path: r.rel };
    agents.push(r.rel);
  }
  const hooks = [];
  for (const h of list(doc.hooks)) {
    if (!h || typeof h !== "object") return { ok: false, error: "bad_hook" };
    const event = String(h.event || "").trim();
    const command = String(h.command || "").trim();
    if (!/^[a-z][a-z0-9_.-]{1,60}$/.test(event)) return { ok: false, error: "bad_hook_event", event };
    if (!command) return { ok: false, error: "bad_hook_command" };
    hooks.push({ event, command });
  }
  const mcpServers = [];
  const servers = doc.mcpServers;
  if (servers != null) {
    if (typeof servers !== "object" || Array.isArray(servers)) return { ok: false, error: "bad_mcp_servers" };
    for (const [key, s] of Object.entries(servers)) {
      if (!/^[A-Za-z0-9._-]{1,60}$/.test(key)) return { ok: false, error: "bad_mcp_name", name: key };
      if (!s || typeof s !== "object") return { ok: false, error: "bad_mcp_server", name: key };
      const command = String(s.command || "").trim();
      if (!command) return { ok: false, error: "bad_mcp_command", name: key };
      const args = list(s.args).map((a) => String(a));
      if (args.length > 64) return { ok: false, error: "too_many_mcp_args", name: key };
      const env = {};
      if (s.env != null) {
        if (typeof s.env !== "object" || Array.isArray(s.env)) return { ok: false, error: "bad_mcp_env", name: key };
        for (const [k, v] of Object.entries(s.env)) {
          if (!/^[A-Z][A-Z0-9_]{1,80}$/.test(k)) return { ok: false, error: "bad_mcp_env_key", key: k };
          env[k] = String(v).slice(0, 400);
        }
      }
      mcpServers.push({ name: key, command, args, env });
    }
  }
  /* DeepSeek / OpenAI 兼容的 function tools 声明（可选）。只做 schema 归一化与校验，
     不执行任何东西；真正执行仍走 mcpServers / hooks 并受权限约束。 */
  let tools = [];
  let toolHandlers = [];
  if (doc.tools != null) {
    const tr = pluginTools.parseTools(doc.tools);
    if (!tr.ok) return tr;
    tools = tr.tools;
    toolHandlers = tr.handlers || [];
  }
  const permissions = [];
  for (const p of list(doc.permissions)) {
    const s = String(p || "").trim();
    if (!PERMISSIONS.has(s)) return { ok: false, error: "unknown_permission", permission: s };
    if (!permissions.includes(s)) permissions.push(s);
  }
  if (hooks.length && !permissions.includes("shell")) return { ok: false, error: "hook_requires_shell" };
  if (mcpServers.length && !permissions.includes("mcp")) return { ok: false, error: "mcp_requires_permission" };
  for (const th of toolHandlers) {
    const h = th && th.handler;
    if (!h) continue;
    if (h.type === "http" && !permissions.includes("network")) {
      return { ok: false, error: "tool_requires_network", name: th.name };
    }
    if (h.type === "mcp") {
      if (!permissions.includes("mcp")) return { ok: false, error: "tool_requires_mcp", name: th.name };
      if (!mcpServers.some((s) => s.name === h.server)) {
        return { ok: false, error: "unknown_mcp_server", name: th.name, server: h.server };
      }
    }
  }
  if ((skills.length || agents.length) && !permissions.includes("fs.read")) {
    return { ok: false, error: "skill_requires_fs_read" };
  }
  const evals = [];
  for (const p of list(doc.evals)) {
    const r = inside(o.root || ".", p);
    if (!r.ok) return { ok: false, error: "bad_eval_path", reason: r.error, path: r.path };
    if (evals.includes(r.rel)) return { ok: false, error: "duplicate_eval", path: r.rel };
    evals.push(r.rel);
  }
  let assistant = null;
  if (doc.assistant != null) {
    const a = doc.assistant;
    if (typeof a !== "object" || Array.isArray(a)) return { ok: false, error: "bad_assistant" };
    for (const k of Object.keys(a)) {
      if (!ASSISTANT_FIELDS.has(k)) return { ok: false, error: "unknown_assistant_field", field: k };
    }
    const job = String(a.job || "").trim();
    if (!job) return { ok: false, error: "assistant_job_required" };
    if (job.length > 120) return { ok: false, error: "assistant_job_too_long" };
    const style = String(a.style || "").trim();
    if (style.length > 600) return { ok: false, error: "assistant_style_too_long" };
    const greeting = String(a.greeting || "").trim();
    if (greeting.length > 300) return { ok: false, error: "assistant_greeting_too_long" };
    const cards = [];
    for (const c of list(a.cards)) {
      const s = String(c || "").trim();
      if (!ASSISTANT_CARDS.has(s)) return { ok: false, error: "unknown_assistant_card", card: s };
      if (!cards.includes(s)) cards.push(s);
    }
    const routines = [];
    for (const r0 of list(a.routines)) {
      if (!r0 || typeof r0 !== "object" || Array.isArray(r0)) return { ok: false, error: "bad_assistant_routine" };
      for (const k of Object.keys(r0)) {
        if (!ROUTINE_FIELDS.has(k)) return { ok: false, error: "unknown_assistant_routine_field", field: k };
      }
      const id = String(r0.id || "").trim();
      if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) return { ok: false, error: "bad_routine_id", id };
      if (routines.some((x) => x.id === id)) return { ok: false, error: "duplicate_routine_id", id };
      const title = String(r0.title || "").trim();
      if (!title) return { ok: false, error: "routine_title_required", id };
      const cron = String(r0.cron || "").trim();
      const parts = cron.split(/\s+/);
      if (parts.length !== 5 || parts.some((p) => !/^[0-9*\/,\-]+$/.test(p))) {
        return { ok: false, error: "bad_routine_cron", id, cron };
      }
      const prompt = String(r0.prompt || "").trim();
      if (!prompt) return { ok: false, error: "routine_prompt_required", id };
      if (prompt.length > 800) return { ok: false, error: "routine_prompt_too_long", id };
      routines.push({ id, title, cron, prompt });
    }
    assistant = { job, style, greeting, cards, routines };
  }

  return {
    ok: true,
    manifest: {
      version: VERSION,
      id,
      name,
      version,
      description,
      skills,
      agents,
      hooks,
      mcpServers,
      tools,
      toolHandlers,
      permissions,
      evals,
      assistant,
    },
  };
}

function pluginRoot(dataRoot, id) {
  return path.join(String(dataRoot || "."), "plugins", id);
}

function installPlugin(dataRoot, sourceDir, opts) {
  const o = opts || {};
  if (!dataRoot) return { ok: false, error: "data_root_required" };
  const src = path.resolve(String(sourceDir || ""));
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) return { ok: false, error: "source_not_directory" };
  const file = path.join(src, "bitbot.plugin.json");
  if (!fs.existsSync(file)) return { ok: false, error: "manifest_missing" };
  const parsed = parseManifest(fs.readFileSync(file, "utf8"), { root: src });
  if (!parsed.ok) return parsed;
  const m = parsed.manifest;
  if (fs.existsSync(pluginRoot(dataRoot, m.id)) && !o.force) {
    return { ok: false, error: "already_installed", id: m.id };
  }
  const dest = pluginRoot(dataRoot, m.id);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  try {
    fs.cpSync(src, tmp, { recursive: true, dereference: false });
    // Reject symlinks that point outside the plugin: copied dirs must stay self-contained.
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isSymbolicLink()) {
          const target = fs.realpathSync(full);
          if (target !== src && !target.startsWith(src + path.sep)) throw new Error("symlink_escape:" + ent.name);
        } else if (ent.isDirectory()) walk(full);
      }
    };
    walk(tmp);
    if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
  } catch (err) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: String((err && err.message) || err) };
  }
  const record = {
    version: VERSION,
    id: m.id,
    source: src,
    installed_at: nowIso(),
    enabled: false,
    granted: [],
    disabled_tools: [],
    manifest: m,
  };
  writeRecord(dataRoot, record);
  writeAudit(dataRoot, { action: "install", id: m.id, name: m.name, ok: true });
  return { ok: true, plugin: record };
}

/* 第 132 轮：动作审计账本（只读可查）。安装 / 授权 / 启用 / 停用 / 卸载都落一条
   JSONL，界面只做最近动作展示；审计写失败不阻塞主操作，读失败也不抛给界面。 */
const AUDIT_FILE = "audit.jsonl";
const AUDIT_CAP = 200;

function auditPath(dataRoot) { return path.join(String(dataRoot || "."), "plugins", AUDIT_FILE); }

function writeAudit(dataRoot, entry) {
  try {
    if (!dataRoot) return;
    const file = auditPath(dataRoot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const row = Object.assign({ at: nowIso() }, entry);
    let rows = fs.existsSync(file)
      ? fs.readFileSync(file, "utf8").split(/\n/).filter(Boolean)
      : [];
    rows.push(JSON.stringify(row));
    if (rows.length > AUDIT_CAP) rows = rows.slice(rows.length - AUDIT_CAP);
    fs.writeFileSync(file, rows.join("\n") + "\n", "utf8");
  } catch (_) { /* 审计失败不影响主流程 */ }
}

function readAudit(dataRoot, limit) {
  const n = Math.max(1, Math.min(Number(limit) || 20, 100));
  try {
    const file = auditPath(dataRoot);
    if (!fs.existsSync(file)) return { ok: true, events: [] };
    const rows = fs.readFileSync(file, "utf8")
      .split(/\n/).filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch (_) { return null; } })
      .filter(Boolean);
    return { ok: true, events: rows.slice(-n).reverse() };
  } catch (err) {
    return { ok: false, events: [], error: String((err && err.message) || err) };
  }
}

function recordPath(dataRoot, id) { return path.join(pluginRoot(dataRoot, id), "install.json"); }

function writeRecord(dataRoot, record) {
  const file = recordPath(dataRoot, record.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return file;
}

function readRecord(dataRoot, id) {
  const rec = readJson(recordPath(dataRoot, id));
  if (!rec || rec.version !== VERSION) return null;
  return rec;
}

function disabledToolsOf(rec) {
  return Array.isArray(rec && rec.disabled_tools) ? rec.disabled_tools.map(String) : [];
}

function listPlugins(dataRoot) {
  const root = path.join(String(dataRoot || "."), "plugins");
  if (!fs.existsSync(root)) return { ok: true, plugins: [] };
  const out = [];
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const rec = readRecord(dataRoot, ent.name);
    if (rec) {
      const disabled = new Set(disabledToolsOf(rec));
      const handlers = Array.isArray(rec.manifest.toolHandlers) ? rec.manifest.toolHandlers : [];
      const byTool = new Map(handlers.map((h) => [h && h.name, h && h.handler]));
      out.push({
        id: rec.id,
        name: rec.manifest.name,
        version: rec.manifest.version,
        description: rec.manifest.description || "",
        enabled: rec.enabled,
        granted: rec.granted,
        permissions: rec.manifest.permissions,
        tools: pluginTools.summarizeTools(rec.manifest.tools).map((t) => {
          const h = byTool.get(t.name);
          return Object.assign(t, {
            executable: Boolean(h && (h.type === "http" || h.type === "mcp")),
            transport: h && (h.type === "http" || h.type === "mcp") ? h.type : "",
            enabled: !disabled.has(t.name),
          });
        }),
        assistant: rec.manifest.assistant || null,
      });
    }
  }
  return { ok: true, plugins: out.sort((a, b) => a.id.localeCompare(b.id)) };
}

/** 按工具单独开关：只写 install.json 的 disabled_tools，不改插件级 enabled/授权。 */
function setToolEnabled(dataRoot, id, tool, enabled) {
  const rec = readRecord(dataRoot, id);
  const name = String(tool || "").trim();
  if (!rec) return { ok: false, error: "plugin_not_found" };
  const tools = pluginTools.summarizeTools(rec.manifest.tools || []);
  if (!tools.some((t) => t.name === name)) return { ok: false, error: "tool_not_found", tool: name };
  const disabled = new Set(disabledToolsOf(rec));
  if (enabled) disabled.delete(name);
  else disabled.add(name);
  rec.disabled_tools = Array.from(disabled).sort();
  writeRecord(dataRoot, rec);
  writeAudit(dataRoot, { action: "tool_toggle", id: rec.id, name: rec.manifest.name, tool: name, enabled: Boolean(enabled), ok: true });
  return { ok: true, id: rec.id, tool: name, enabled: Boolean(enabled), disabled_tools: rec.disabled_tools };
}

function grantPermissions(dataRoot, id, permissions) {
  const rec = readRecord(dataRoot, id);
  if (!rec) { writeAudit(dataRoot, { action: "grant", id: String(id || ""), ok: false, error: "plugin_not_found" }); return { ok: false, error: "plugin_not_found" }; }
  for (const p of Array.isArray(permissions) ? permissions : []) {
    const s = String(p || "").trim();
    if (!rec.manifest.permissions.includes(s)) {
      writeAudit(dataRoot, { action: "grant", id: rec.id, name: rec.manifest.name, ok: false, error: "permission_not_declared", permission: s });
      return { ok: false, error: "permission_not_declared", permission: s };
    }
    if (!rec.granted.includes(s)) rec.granted.push(s);
  }
  writeRecord(dataRoot, rec);
  writeAudit(dataRoot, { action: "grant", id: rec.id, name: rec.manifest.name, permissions: rec.granted, ok: true });
  return { ok: true, plugin: { id: rec.id, granted: rec.granted, enabled: rec.enabled } };
}

function setEnabled(dataRoot, id, enabled) {
  const rec = readRecord(dataRoot, id);
  const action = enabled ? "enable" : "disable";
  if (!rec) { writeAudit(dataRoot, { action, id: String(id || ""), ok: false, error: "plugin_not_found" }); return { ok: false, error: "plugin_not_found" }; }
  if (enabled) {
    for (const p of rec.manifest.permissions) {
      if (!rec.granted.includes(p)) {
        writeAudit(dataRoot, { action, id: rec.id, name: rec.manifest.name, ok: false, error: "permissions_not_granted", missing: p });
        return { ok: false, error: "permissions_not_granted", missing: p };
      }
    }
  }
  rec.enabled = Boolean(enabled);
  writeRecord(dataRoot, rec);
  writeAudit(dataRoot, { action, id: rec.id, name: rec.manifest.name, ok: true });
  return { ok: true, plugin: { id: rec.id, enabled: rec.enabled, granted: rec.granted } };
}

function uninstallPlugin(dataRoot, id) {
  const rec = readRecord(dataRoot, id);
  if (!rec) { writeAudit(dataRoot, { action: "uninstall", id: String(id || ""), ok: false, error: "plugin_not_found" }); return { ok: false, error: "plugin_not_found" }; }
  fs.rmSync(pluginRoot(dataRoot, id), { recursive: true, force: true });
  writeAudit(dataRoot, { action: "uninstall", id: rec.id, name: rec.manifest.name, ok: true });
  return { ok: true, id };
}

module.exports = {
  VERSION,
  PERMISSIONS,
  parseManifest,
  installPlugin,
  listPlugins,
  setToolEnabled,
  grantPermissions,
  setEnabled,
  uninstallPlugin,
  readRecord,
  readAudit,
  recordAudit: writeAudit,
};
