"use strict";

/**
 * Bot 能力包（ability binding）。
 *
 * 为什么需要：模板不能只是一句 job 描述。一个「公众号运营」Bot 要真的能干活，
 * 创建时必须同时带走三样东西 —— 作业手册（prompt）、工具绑定（tools）、
 * 配置项（config，含密钥）。这三样跟着 **Bot** 走，不跟着某个页面走：
 * 换账号只改配置，换人只改 prompt，工具不用重新接。
 *
 * 落在哪：`<DATA_ROOT>/desktop/bot-abilities.json`
 *   - 非密配置（appid / dry_run / group_confirm）明文；
 *   - 密钥单独落 `<DATA_ROOT>/desktop/bot-secrets.json`，权限 0600，
 *     **只允许回显后四位**（与 .env.local 的密钥一样，界面永远拿不到原文）。
 *
 * 边界：本文件只做存取与合并，不判断「发成功」。真正的接口调用在
 * hosts/shared/wechat_mp.js。
 */

const fs = require("fs");
const path = require("path");

function abilitiesPath(dataRoot) {
  return path.join(String(dataRoot || ""), "desktop", "bot-abilities.json");
}

function secretsPath(dataRoot) {
  return path.join(String(dataRoot || ""), "desktop", "bot-secrets.json");
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return raw && typeof raw === "object" ? raw : fallback;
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
    try { fs.chmodSync(file, mode); } catch (_) { /* 非 POSIX 忽略 */ }
  }
}

function readAll(dataRoot) {
  const doc = readJson(abilitiesPath(dataRoot), { version: 1, bots: {} });
  if (!doc.bots || typeof doc.bots !== "object") doc.bots = {};
  doc.version = doc.version || 1;
  return doc;
}

function list(dataRoot) {
  return readAll(dataRoot).bots;
}

function get(dataRoot, botId) {
  const id = String(botId || "").trim();
  if (!id) return null;
  return readAll(dataRoot).bots[id] || null;
}

function readSecrets(dataRoot) {
  return readJson(secretsPath(dataRoot), {});
}

function maskSecret(v) {
  const s = String(v || "");
  if (!s) return "";
  return "••••" + s.slice(-4);
}

/** 界面看到的配置：密钥只给「有没有 + 后四位」。 */
function publicConfig(dataRoot, botId) {
  const rec = get(dataRoot, botId);
  if (!rec) return null;
  const bag = readSecrets(dataRoot)[String(botId)] || {};
  const secret = bag.secret || bag.wechat_app_secret || "";
  const cfg = Object.assign({}, rec.config || {});
  return {
    bot_id: String(botId),
    template_id: rec.template_id || "",
    tools: Array.isArray(rec.tools) ? rec.tools.slice() : [],
    skills: Array.isArray(rec.skills) ? rec.skills.slice() : [],
    schema: Array.isArray(rec.schema) ? rec.schema : [],
    config: Object.assign(cfg, {
      secret_set: Boolean(secret),
      secret_hint: maskSecret(secret),
      appid_hint: cfg.appid ? String(cfg.appid) : "",
    }),
    prompt_chars: String(rec.prompt || "").length,
    updated_at: rec.updated_at || "",
  };
}

/** 创建 Bot 时把模板带的能力落位。默认值来自 schema.default。 */
function applyTemplate(dataRoot, botId, tpl, opts) {
  const id = String(botId || "").trim();
  if (!id || !tpl) return { ok: false, error: "bad_args" };
  const ab = (tpl && tpl.abilities) || {};
  const schema = Array.isArray(ab.config) ? ab.config : [];
  const config = {};
  for (const f of schema) {
    if (!f || !f.key) continue;
    if (f.type === "boolean") config[f.key] = f.default === undefined ? false : Boolean(f.default);
    else if (f.default !== undefined) config[f.key] = f.default;
    else config[f.key] = "";
  }
  const doc = readAll(dataRoot);
  doc.bots[id] = {
    template_id: String(tpl.id || ""),
    prompt: String(tpl.prompt || ""),
    tools: Array.isArray(ab.tools) ? ab.tools.slice() : [],
    skills: Array.isArray(ab.skills) ? ab.skills.slice() : [],
    schema,
    config,
    created_at: (doc.bots[id] && doc.bots[id].created_at) || new Date().toISOString(),
    updated_at: new Date().toISOString(),
    created_by: String((opts && opts.by) || "template"),
  };
  writeJson(abilitiesPath(dataRoot), doc);
  return { ok: true, abilities: publicConfig(dataRoot, id) };
}

/**
 * 保存配置。只接受 schema 里声明过的键 —— 手写一个别的键进来不会落盘，
 * 免得「配置项」变成一锅粥。
 */
function saveConfig(dataRoot, botId, patch) {
  const id = String(botId || "").trim();
  const rec = get(dataRoot, id);
  if (!rec) return { ok: false, error: "no_abilities" };
  const schema = Array.isArray(rec.schema) ? rec.schema : [];
  const known = new Set(schema.map((f) => f && f.key).filter(Boolean));
  const incoming = patch && typeof patch === "object" ? patch : {};
  const next = Object.assign({}, rec.config || {});
  const applied = [];
  for (const [k, v] of Object.entries(incoming)) {
    if (!known.has(k)) continue;
    const field = schema.find((f) => f && f.key === k) || {};
    if (field.type === "boolean") next[k] = Boolean(v);
    else next[k] = v === null || v === undefined ? "" : String(v).trim();
    applied.push(k);
  }
  const doc = readAll(dataRoot);
  doc.bots[id] = Object.assign({}, rec, { config: next, updated_at: new Date().toISOString() });
  writeJson(abilitiesPath(dataRoot), doc);
  return { ok: true, applied, config: publicConfig(dataRoot, id) };
}

/** 写一把密钥。空串 = 删除。 */
function setSecret(dataRoot, botId, key, value) {
  const id = String(botId || "").trim();
  if (!id) return { ok: false, error: "bad_bot" };
  const rec = get(dataRoot, id);
  if (!rec) return { ok: false, error: "no_abilities" };
  const allowed = new Set(
    (Array.isArray(rec.schema) ? rec.schema : [])
      .filter((f) => f && f.type === "secret")
      .map((f) => String(f.key || "")),
  );
  const k = String(key || "").trim();
  if (!allowed.has(k)) return { ok: false, error: "key_not_allowed: " + k };
  const all = readSecrets(dataRoot);
  const mine = Object.assign({}, all[id] || {});
  const v = String(value == null ? "" : value).trim();
  if (v) mine[k] = v;
  else delete mine[k];
  all[id] = mine;
  writeJson(secretsPath(dataRoot), all, 0o600);
  return { ok: true, config: publicConfig(dataRoot, id) };
}

/**
 * 工具执行时用的解析后配置：Bot 自己的值优先，缺了才回落全局 env。
 * `dry_run` 默认 true —— 没配过的账号不能因为「忘了关」就真发。
 */
function resolvedWechat(dataRoot, botId, env) {
  const e = env || process.env;
  const rec = get(dataRoot, botId);
  const cfg = (rec && rec.config) || {};
  /* 键名必须和 schema 里的 secret 字段一致；旧账本里的 wechat_app_secret 继续兜底。 */
  const bag = readSecrets(dataRoot)[String(botId)] || {};
  const secret = bag.secret || bag.wechat_app_secret || "";
  return {
    appid: String(cfg.appid || e.BITBOT_WX_MP_APPID || "").trim(),
    secret: String(secret || e.BITBOT_WX_MP_SECRET || "").trim(),
    api_base: String(e.BITBOT_WX_MP_API_BASE || "").trim() || "https://api.weixin.qq.com",
    dry_run: cfg.dry_run === undefined ? String(e.BITBOT_WX_MP_DRY_RUN || "") !== "0" : Boolean(cfg.dry_run),
    group_confirm: cfg.group_confirm === undefined ? true : Boolean(cfg.group_confirm),
  };
}

/** 回合里给模型看的能力说明（不含密钥原文）。 */
function promptBlock(dataRoot, botId) {
  const rec = get(dataRoot, botId);
  if (!rec) return "";
  const cfg = publicConfig(dataRoot, botId);
  const lines = [];
  /* 手册（prompt）由 bot.prompt 负责注入，这里不重复一份。 */
  if (Array.isArray(rec.tools) && rec.tools.length) {
    lines.push("【可用工具】" + rec.tools.join("、") + "（每个动作都真实执行并返回结果；ok=false 就是没成）");
  }
  if (cfg && cfg.schema && cfg.schema.length) {
    const shown = cfg.schema.map((f) => {
      if (f.type === "secret") return f.label + "：" + (cfg.config.secret_set ? "已配置（" + cfg.config.secret_hint + "）" : "未配置");
      const v = cfg.config[f.key];
      return f.label + "：" + (f.type === "boolean" ? (v ? "开" : "关") : (v || "未填"));
    });
    lines.push("【当前配置】" + shown.join("；"));
    if (!cfg.config.secret_set) {
      lines.push("凭证不全会导致发布/取数不可用：如实说明缺哪一项，不要假装发成功。");
    }
  }
  /* 第 301 轮：公众号 Bot 每回合都能看到最新运营数据快照；写稿/选题必须结合，没数据不许编。 */
  if (Array.isArray(rec.tools) && rec.tools.includes("wechat_mp")) {
    try {
      const block = require("./wechat_ops").promptBlock(dataRoot);
      if (block) lines.push(block);
    } catch (_) { /* 快照失败不挡回合 */ }
  }
  return lines.join("\n");
}

module.exports = {
  abilitiesPath,
  secretsPath,
  list,
  get,
  publicConfig,
  applyTemplate,
  saveConfig,
  setSecret,
  resolvedWechat,
  promptBlock,
  maskSecret,
};
