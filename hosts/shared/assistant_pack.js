"use strict";

/**
 * 助理包 v1（第 126 轮）：把「插件清单 + 助理段」合成用户能直接看懂的一层。
 *
 * 口径：
 *   - 助理包 = 一个目录（带 bitbot.plugin.json），兼容 plugin_manifest v1；
 *     多一段可选的 `assistant`（job / style / greeting / cards / routines）和 `evals`。
 *   - 内置助理包只读、始终可用；用户装的包沿用 plugin_manifest 的安装/授权/启停/卸载。
 *   - 权限必须翻成白话再给用户看（「它要做什么」），而不是 fs.read / mcp 这种内部词。
 *   - 本模块只读清单与目录，不执行任何包里的代码。
 */

const fs = require("fs");
const path = require("path");
const pm = require("./plugin_manifest");

const BUILTIN_DIR = path.join(__dirname, "assistant_packs");

const PERMISSION_LABELS = {
  "fs.read": "读你的文件",
  "fs.write": "改你的文件",
  network: "联网",
  shell: "在本机运行命令",
  mcp: "连接外部服务",
  secrets: "使用你保存的密钥",
};

function describePermissions(perms) {
  const out = [];
  for (const p of Array.isArray(perms) ? perms : []) {
    const s = String(p || "").trim();
    if (!s) continue;
    const label = PERMISSION_LABELS[s];
    out.push(label || s);
  }
  return out;
}

function summarize(manifest, opts) {
  const o = opts || {};
  const m = manifest || {};
  const perms = Array.isArray(m.permissions) ? m.permissions.slice() : [];
  return {
    id: String(m.id || ""),
    name: String(m.name || ""),
    version: String(m.version || ""),
    description: String(m.description || ""),
    builtin: o.builtin === true,
    enabled: o.enabled != null ? Boolean(o.enabled) : o.builtin === true,
    permissions: perms,
    permission_labels: describePermissions(perms),
    skills: Array.isArray(m.skills) ? m.skills.slice() : [],
    evals: Array.isArray(m.evals) ? m.evals.slice() : [],
    assistant: m.assistant || null,
  };
}

/** 扫描内置助理包目录；坏包不拖垮整张列表，带 error 返回，调用方可展示。 */
function loadBuiltinPacks(dir) {
  const root = dir || BUILTIN_DIR;
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const packDir = path.join(root, ent.name);
    const file = path.join(packDir, "bitbot.plugin.json");
    let raw = "";
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (_) {
      continue;
    }
    const parsed = pm.parseManifest(raw, { root: packDir });
    if (!parsed.ok) {
      out.push({
        id: "invalid:" + ent.name,
        name: ent.name,
        version: "",
        description: "",
        builtin: true,
        enabled: false,
        permissions: [],
        permission_labels: [],
        skills: [],
        evals: [],
        assistant: null,
        error: parsed.error,
      });
      continue;
    }
    out.push(summarize(parsed.manifest, { builtin: true }));
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** 内置 + 用户装的合并视图（内置在前）。 */
function listPacks(dataRoot, opts) {
  const o = opts || {};
  const builtin = loadBuiltinPacks(o.builtinDir);
  let installed = [];
  if (dataRoot) {
    const r = pm.listPlugins(dataRoot);
    if (r && r.ok) {
      installed = (r.plugins || []).map((p) =>
        summarize(
          {
            id: p.id,
            name: p.name,
            version: p.version,
            description: p.description || "",
            permissions: p.permissions,
            assistant: p.assistant || null,
          },
          { builtin: false, enabled: Boolean(p.enabled) }
        )
      );
    }
  }
  const seen = new Set(builtin.map((p) => p.id));
  const merged = builtin.concat(installed.filter((p) => !seen.has(p.id)));
  return {
    ok: true,
    version: 1,
    packs: merged,
    builtin_count: builtin.length,
    installed_count: installed.length,
  };
}

module.exports = {
  BUILTIN_DIR,
  PERMISSION_LABELS,
  describePermissions,
  summarize,
  loadBuiltinPacks,
  listPacks,
};
