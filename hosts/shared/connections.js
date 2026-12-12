"use strict";
/**
 * 连接（connections）——「一个账号，本机一次授权，多个 Bot 共用」。
 *
 * 为什么单独一层：凭证属于**账号**，不属于某个 Bot。以前把 AppID/AppSecret
 * 塞进 Bot 的能力配置里，结果换一个 Bot 就要重填一遍，还会出现「同一个号
 * 两个 Bot 各存一套密钥」。现在：连接应用里配一次，Bot 只声明用哪个连接。
 *
 * 落盘（都在 DATA_ROOT 下，跟其它桌面数据同源）：
 *   desktop/connections.json          连接本身（不含任何密钥）
 *   desktop/connection-secrets.json   密钥（0600，只给后四位回显）
 */
const fs = require("fs");
const path = require("path");

/** 内置连接定义：id 稳定，schema 决定界面画什么。 */
const CONNECTION_SEED = [
  {
    id: "wechat_mp",
    name: "微信公众号",
    kind: "mp",
    tool: "wechat_mp",
    icon: "公",
    desc: "认证号可进草稿箱、群发；未认证号只能生成内容，发布这一步会如实报错。",
    docs: "https://mp.weixin.qq.com/",
    schema: [
      {
        key: "appid",
        label: "AppID",
        type: "text",
        required: true,
        help: "公众号后台 → 设置与开发 → 基本配置",
      },
      {
        key: "secret",
        label: "AppSecret",
        type: "secret",
        required: true,
        help: "只回显后四位；原文不回界面",
      },
      {
        key: "dry_run",
        label: "只干跑，不真的调微信",
        type: "boolean",
        default: true,
        help: "打开时只组装请求，不发出",
      },
      {
        key: "group_confirm",
        label: "群发前必须我确认",
        type: "boolean",
        default: true,
        help: "关掉也仍然会问一次，这是产品底线",
      },
    ],
  },
];

function connPath(dataRoot) {
  return path.join(dataRoot, "desktop", "connections.json");
}
function secretPath(dataRoot) {
  return path.join(dataRoot, "desktop", "connection-secrets.json");
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : fallback;
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, value, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
  if (mode) {
    try {
      fs.chmodSync(file, mode);
    } catch (_) {
      /* 非 POSIX 忽略 */
    }
  }
}

function readAll(dataRoot) {
  const doc = readJson(connPath(dataRoot), { version: 1, items: {} });
  if (!doc.items || typeof doc.items !== "object") doc.items = {};
  doc.version = doc.version || 1;
  return doc;
}

function readSecrets(dataRoot) {
  return readJson(secretPath(dataRoot), {});
}

function maskSecret(v) {
  const s = String(v || "");
  return s ? "••••" + s.slice(-4) : "";
}

function defOf(id) {
  return CONNECTION_SEED.find((c) => c.id === id) || null;
}

/** 一个连接对外长什么样：配置 + 「密钥有没有」+ 后四位，不含原文。 */
function publicOne(dataRoot, id) {
  const def = defOf(id);
  if (!def) return null;
  const rec = readAll(dataRoot).items[id] || {};
  const bag = readSecrets(dataRoot)[id] || {};
  const cfg = Object.assign({}, rec.config || {});
  for (const f of def.schema) {
    if (cfg[f.key] !== undefined) continue;
    if (f.type === "boolean") cfg[f.key] = f.default === undefined ? false : Boolean(f.default);
    else cfg[f.key] = "";
  }
  const secret = String(bag.secret || bag.app_secret || "");
  const appid = String(cfg.appid || "");
  const connected = Boolean(appid && secret);
  return {
    id: def.id,
    name: def.name,
    kind: def.kind,
    tool: def.tool,
    icon: def.icon,
    desc: def.desc,
    docs: def.docs,
    schema: def.schema,
    config: Object.assign(cfg, {
      secret_set: Boolean(secret),
      secret_hint: maskSecret(secret),
    }),
    connected,
    /* 「连着」和「能用」不是一回事：干跑开着就永远不算真连着。 */
    live: connected && cfg.dry_run !== true,
    updated_at: rec.updated_at || "",
  };
}

function list(dataRoot) {
  return CONNECTION_SEED.map((c) => publicOne(dataRoot, c.id));
}

function get(dataRoot, id) {
  const def = defOf(String(id || ""));
  if (!def) return null;
  return publicOne(dataRoot, def.id);
}

/** 只接受 schema 声明过的键；不存在的一个都不写。 */
function save(dataRoot, id, patch) {
  const def = defOf(String(id || ""));
  if (!def) return { ok: false, error: "unknown_connection: " + id };
  const known = new Map(def.schema.map((f) => [f.key, f]));
  const doc = readAll(dataRoot);
  const rec = doc.items[def.id] || { config: {} };
  const next = Object.assign({}, rec.config || {});
  const applied = [];
  for (const [k, v] of Object.entries(patch || {})) {
    const field = known.get(k);
    if (!field) continue;
    if (field.type === "secret") continue; // 密钥走 setSecret，不进明文账本
    if (field.type === "boolean") next[k] = Boolean(v);
    else next[k] = v === null || v === undefined ? "" : String(v).trim();
    applied.push(k);
  }
  doc.items[def.id] = { config: next, updated_at: new Date().toISOString() };
  writeJson(connPath(dataRoot), doc);
  return { ok: true, applied, connection: publicOne(dataRoot, def.id) };
}

/** 写一把密钥。空串 = 删除。 */
function setSecret(dataRoot, id, key, value) {
  const def = defOf(String(id || ""));
  if (!def) return { ok: false, error: "unknown_connection" };
  const allowed = new Set(def.schema.filter((f) => f.type === "secret").map((f) => f.key));
  const k = String(key || "").trim();
  if (!allowed.has(k)) return { ok: false, error: "key_not_allowed: " + k };
  const all = readSecrets(dataRoot);
  const bag = all[def.id] || {};
  const v = String(value == null ? "" : value).trim();
  if (v) bag[k] = v;
  else delete bag[k];
  if (Object.keys(bag).length) all[def.id] = bag;
  else delete all[def.id];
  writeJson(secretPath(dataRoot), all, 0o600);
  return { ok: true, connection: publicOne(dataRoot, def.id) };
}

/** 工具执行时用的真实参数：连接优先，缺了回落进程环境。 */
function resolvedWechat(dataRoot, env) {
  const e = env || process.env;
  const pub = publicOne(dataRoot, "wechat_mp");
  const cfg = (pub && pub.config) || {};
  const bag = readSecrets(dataRoot).wechat_mp || {};
  const secret = String(bag.secret || bag.app_secret || "");
  return {
    appid: String(cfg.appid || e.BITBOT_WX_MP_APPID || "").trim(),
    secret: String(secret || e.BITBOT_WX_MP_SECRET || "").trim(),
    api_base: String(e.BITBOT_WX_MP_API_BASE || "").trim() || "https://api.weixin.qq.com",
    dry_run: cfg.dry_run === undefined ? String(e.BITBOT_WX_MP_DRY_RUN || "") !== "0" : Boolean(cfg.dry_run),
    group_confirm: cfg.group_confirm === undefined ? true : Boolean(cfg.group_confirm),
  };
}

/** 回合里给模型看的一段话（不含密钥原文）。 */
function promptBlock(dataRoot, toolId) {
  const pub = publicOne(dataRoot, String(toolId || ""));
  if (!pub) return "";
  const c = pub.config || {};
  const lines = ["【连接】" + pub.name + "：" + (pub.connected ? (pub.live ? "已连接（真跑）" : "已连接（干跑）") : "未连接")];
  if (!pub.connected) lines.push("凭证没配：发布/取数会返回 no_credentials，此时只能做本地选题、成稿、审稿、排版。");
  if (pub.connected && c.dry_run === true) lines.push("干跑开着：所有接口只组请求不发出，不许说「已发布」。");
  return lines.join("\n");
}

module.exports = {
  CONNECTION_SEED,
  list,
  get,
  save,
  setSecret,
  publicOne,
  resolvedWechat,
  promptBlock,
  maskSecret,
};
