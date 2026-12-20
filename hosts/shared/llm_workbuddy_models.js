"use strict";

/**
 * llm_workbuddy_models.js — 第 267 轮：让 WorkBuddy 用上 BitBot 的模型（Magpie 同款接入）。
 *
 * 为什么有它（用户原话）：「为什么没有把 workbuddy 的模型接入呢」。
 * Magpie 对 WorkBuddy 的接入方向是「把模型写进 WorkBuddy 自己的模型选择器」：
 *   - WorkBuddy（腾讯 CodeBuddy 桌面应用）从 ~/.workbuddy/models.json 读取自定义模型
 *     （设置了 $WORKBUDDY_CONFIG_DIR 时在那个目录），格式是 OpenAI chat completions；
 *   - 文件可以是模型数组，也可以是 {"models":[…],"availableModels":[…]} 对象；
 *   - 写进去的每个模型指向 BitBot 网关的 /v1/chat/completions，带一把网关专用 key。
 * 参考：usemagpie.ai/docs/zh/workbuddy。
 *
 * 诚实边界：
 *   - WorkBuddy 自带的账号模型（积分/套餐）登录凭据在 ~/.workbuddy/auth 里是 $wbEncrypted
 *     加密信封、没有公开兼容端点，本模块**不读也不解密**它；
 *   - 只增删 vendor === "bitbot" / 指向本网关 origin 的条目，其它条目与字段原样保留
 *     （local:true 本地模型、用户自己填的自定义模型、模型开关、回复上限、思考强度等）；
 *   - 写前备份 models.json.bitbot.bak，原子写；坏 JSON 不覆盖，如实报 invalid_json；
 *   - WorkBuddy 5.6 只在启动时监视已存在的 models.json，重写后需要重启 WorkBuddy 才读到
 *     （界面如实提示，不假装已生效）。
 *
 * 纯数据 + 纯函数 + 可注入 ctx 的文件读写；不碰网络、不碰凭据、不依赖 Electron。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const VENDOR = "bitbot";
const NAME_PREFIX = "BitBot · ";
const ALIAS_NAMES = Object.freeze({
  default: "BitBot · 默认路由",
  cheap: "BitBot · 省钱路由",
  quality: "BitBot · 高质量路由",
});
const ALIAS_IDS = Object.freeze(["default", "cheap", "quality"]);
const MAX_MODELS = 40;
const BACKUP_SUFFIX = ".bitbot.bak";
const LINK_FILE = "workbuddy_link.json";

function homeOf(ctx) {
  return String((ctx && ctx.home) || os.homedir() || "");
}

function configDir(ctx) {
  const env = (ctx && ctx.env) || process.env;
  const override = String((env && env.WORKBUDDY_CONFIG_DIR) || "").trim();
  if (override) return override;
  return path.join(homeOf(ctx), ".workbuddy");
}

function modelsPath(ctx) {
  return path.join(configDir(ctx), "models.json");
}

function normalizeOrigin(raw) {
  return String(raw || "").trim().replace(/\/+$/, "").replace(/\/v1$/i, "").replace(/\/+$/, "");
}

function chatUrl(origin) {
  const o = normalizeOrigin(origin);
  return o ? o + "/v1/chat/completions" : "";
}

/** 解析现有 models.json 文本：空 / 空白 → 空对象；数组 → array 形态；对象 → object 形态。 */
function parseDoc(rawText) {
  const text = String(rawText == null ? "" : rawText);
  if (!text.trim()) return { ok: true, form: "object", doc: {}, models: [] };
  let data;
  try {
    data = JSON.parse(text);
  } catch (_) {
    return { ok: false, error_code: "invalid_json", error: "models.json is not valid JSON", form: "", doc: null, models: [] };
  }
  if (Array.isArray(data)) {
    return { ok: true, form: "array", doc: data, models: data };
  }
  if (data && typeof data === "object") {
    const models = Array.isArray(data.models) ? data.models : [];
    return { ok: true, form: "object", doc: data, models };
  }
  return { ok: false, error_code: "invalid_shape", error: "models.json must be an array or object", form: "", doc: null, models: [] };
}

/** 是否 BitBot 写的条目：vendor=bitbot，或 url 指向本网关 origin 的 /v1/…，或名字带 BitBot · 前缀。 */
function isBitbotEntry(entry, origin) {
  if (!entry || typeof entry !== "object") return false;
  if (String(entry.vendor || "").toLowerCase() === VENDOR) return true;
  const o = normalizeOrigin(origin);
  if (o && typeof entry.url === "string") {
    const u = entry.url.trim();
    if (u.startsWith(o + "/v1/") || u === o + "/v1") return true;
  }
  if (typeof entry.name === "string" && entry.name.startsWith(NAME_PREFIX)) return true;
  return false;
}

function isAliasEntry(item) {
  if (!item || typeof item !== "object") return false;
  if (ALIAS_IDS.includes(String(item.routing_profile || ""))) return true;
  return !item.provider_id && ALIAS_IDS.includes(String(item.id || ""));
}

function aliasId(item) {
  return String(item.routing_profile || item.id || "");
}

/** 网关 /v1/models 回包 data[] → WorkBuddy models.json 条目（只造数据，不写盘）。 */
function buildEntries(gatewayModels, opts) {
  const o = opts || {};
  const url = chatUrl(o.origin);
  const apiKey = String(o.apiKey || "");
  const list = Array.isArray(gatewayModels) ? gatewayModels : [];
  const seen = new Set();
  const out = [];
  const push = (entry) => {
    if (!entry || !entry.id || seen.has(entry.id)) return;
    if (out.length >= MAX_MODELS) return;
    seen.add(entry.id);
    out.push(entry);
  };
  /* 路由档位先写（default / cheap / quality），排在选择器最上面。 */
  for (const id of ALIAS_IDS) {
    const hit = list.find((m) => m && isAliasEntry(m) && aliasId(m) === id);
    if (!hit) continue;
    push({
      id,
      name: ALIAS_NAMES[id],
      vendor: VENDOR,
      apiKey,
      url,
      maxOutputTokens: 8192,
      supportsToolCall: true,
      supportsImages: false,
      supportsReasoning: false,
    });
  }
  /* 再写池内具体模型：id 用网关 /v1/models 的 `<provider>/<model>` 形式，网关按前缀路由。 */
  for (const m of list) {
    if (!m || typeof m !== "object" || isAliasEntry(m)) continue;
    const id = String(m.id || "").trim();
    if (!id || id.includes("::")) continue;
    const owner = String(m.owned_by || m.provider_id || "").trim();
    const model = String(m.model || "").trim();
    const label = owner && model ? NAME_PREFIX + owner + " · " + model : NAME_PREFIX + id;
    push({
      id,
      name: label,
      vendor: VENDOR,
      apiKey,
      url,
      maxOutputTokens: 8192,
      supportsToolCall: true,
      supportsImages: false,
      supportsReasoning: false,
    });
  }
  return out;
}

function countBitbot(parsed, origin) {
  if (!parsed || !parsed.ok) return 0;
  return (parsed.models || []).filter((e) => isBitbotEntry(e, origin)).length;
}

/** 合并：保留所有非 BitBot 条目与其它字段，替换掉旧的 BitBot 条目；形态跟原文件一致。 */
function mergeDoc(parsed, entries, origin) {
  const next = Array.isArray(entries) ? entries.slice() : [];
  if (parsed.form === "array") {
    const keep = (Array.isArray(parsed.doc) ? parsed.doc : []).filter((e) => !isBitbotEntry(e, origin));
    return keep.concat(next);
  }
  const doc = Object.assign({}, parsed.doc && typeof parsed.doc === "object" ? parsed.doc : {});
  const keep = (Array.isArray(doc.models) ? doc.models : []).filter((e) => !isBitbotEntry(e, origin));
  doc.models = keep.concat(next);
  if (Array.isArray(doc.availableModels)) {
    doc.availableModels = doc.availableModels.filter((e) => !isBitbotEntry(e, origin));
  }
  return doc;
}

/** 取消接入：只拿掉 BitBot 条目；对象形态保持对象（空也还是 {} + models:[]）。 */
function removeFromDoc(parsed, origin) {
  if (parsed.form === "array") {
    return (Array.isArray(parsed.doc) ? parsed.doc : []).filter((e) => !isBitbotEntry(e, origin));
  }
  const doc = Object.assign({}, parsed.doc && typeof parsed.doc === "object" ? parsed.doc : {});
  if (Array.isArray(doc.models)) doc.models = doc.models.filter((e) => !isBitbotEntry(e, origin));
  if (Array.isArray(doc.availableModels)) doc.availableModels = doc.availableModels.filter((e) => !isBitbotEntry(e, origin));
  return doc;
}

function serializeDoc(doc) {
  return JSON.stringify(doc, null, 2) + "\n";
}

function readFileSafe(file) {
  try {
    if (!fs.existsSync(file)) return { exists: false, text: "" };
    return { exists: true, text: fs.readFileSync(file, "utf8") };
  } catch (_) {
    return { exists: true, text: "", unreadable: true };
  }
}

function writeAtomicWithBackup(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backedUp = false;
  if (fs.existsSync(file)) {
    try {
      fs.copyFileSync(file, file + BACKUP_SUFFIX);
      backedUp = true;
    } catch (_) { /* 备份失败不挡写入 */ }
  }
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return backedUp;
}

/** 写入：读现有文件 → 合并 → 备份 → 原子写。返回 { ok, path, count, ids, preserved, backed_up }。 */
function apply(ctx, entries, opts) {
  const o = opts || {};
  const file = modelsPath(ctx);
  const origin = normalizeOrigin(o.origin);
  const read = readFileSafe(file);
  if (read.unreadable) return { ok: false, error_code: "unreadable", error: "models.json is unreadable", path: file };
  const parsed = read.exists ? parseDoc(read.text) : { ok: true, form: "object", doc: {}, models: [] };
  if (!parsed.ok) return { ok: false, error_code: parsed.error_code, error: parsed.error, path: file };
  const next = mergeDoc(parsed, entries, origin);
  const existingOthers = (parsed.models || []).filter((e) => !isBitbotEntry(e, origin)).length;
  const backedUp = writeAtomicWithBackup(file, serializeDoc(next));
  const list = Array.isArray(next) ? next : next.models;
  const ids = (Array.isArray(list) ? list : []).filter((e) => isBitbotEntry(e, origin)).map((e) => String(e.id || ""));
  return { ok: true, path: file, count: ids.length, ids, preserved: existingOthers, backed_up: backedUp };
}

/** 取消接入：拿掉 BitBot 条目并原子写回（有改动才写）。 */
function remove(ctx, opts) {
  const o = opts || {};
  const file = modelsPath(ctx);
  const origin = normalizeOrigin(o.origin);
  const read = readFileSafe(file);
  if (!read.exists) return { ok: true, path: file, removed: 0, existed: false };
  if (read.unreadable) return { ok: false, error_code: "unreadable", error: "models.json is unreadable", path: file };
  const parsed = parseDoc(read.text);
  if (!parsed.ok) return { ok: false, error_code: parsed.error_code, error: parsed.error, path: file };
  const removed = countBitbot(parsed, origin);
  if (!removed) return { ok: true, path: file, removed: 0, existed: true };
  const next = removeFromDoc(parsed, origin);
  writeAtomicWithBackup(file, serializeDoc(next));
  return { ok: true, path: file, removed, existed: true };
}

/** 当前 models.json 的接入状态（只读）。 */
function status(ctx, opts) {
  const o = opts || {};
  const file = modelsPath(ctx);
  const origin = normalizeOrigin(o.origin);
  const read = readFileSafe(file);
  if (!read.exists) return { ok: true, path: file, exists: false, valid: true, linked: false, count: 0, ids: [], total: 0 };
  if (read.unreadable) return { ok: true, path: file, exists: true, valid: false, linked: false, count: 0, ids: [], total: 0 };
  const parsed = parseDoc(read.text);
  if (!parsed.ok) return { ok: true, path: file, exists: true, valid: false, linked: false, count: 0, ids: [], total: 0, error_code: parsed.error_code };
  const mine = (parsed.models || []).filter((e) => isBitbotEntry(e, origin));
  return {
    ok: true,
    path: file,
    exists: true,
    valid: true,
    linked: mine.length > 0,
    count: mine.length,
    ids: mine.map((e) => String(e.id || "")),
    total: (parsed.models || []).length,
  };
}

/* ── 接入链接记录（<DATA_ROOT>/llm/workbuddy_link.json） ─────────────── */

function linkRecordPath(dataRoot) {
  return path.join(String(dataRoot || ""), "llm", LINK_FILE);
}

function loadLink(dataRoot) {
  try {
    const d = JSON.parse(fs.readFileSync(linkRecordPath(dataRoot), "utf8"));
    if (!d || typeof d !== "object" || !d.key_id) return null;
    return {
      version: 1,
      key_id: String(d.key_id || ""),
      key_tail: String(d.key_tail || ""),
      origin: normalizeOrigin(d.origin || ""),
      at: Number(d.at) || 0,
      count: Number(d.count) || 0,
    };
  } catch (_) {
    return null;
  }
}

function saveLink(dataRoot, rec) {
  const file = linkRecordPath(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const doc = {
    version: 1,
    key_id: String((rec && rec.key_id) || ""),
    key_tail: String((rec && rec.key_tail) || ""),
    origin: normalizeOrigin(rec && rec.origin),
    at: Number(rec && rec.at) || Date.now(),
    count: Number(rec && rec.count) || 0,
  };
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2));
  fs.renameSync(tmp, file);
  return doc;
}

function clearLink(dataRoot) {
  try {
    fs.rmSync(linkRecordPath(dataRoot), { force: true });
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = {
  VENDOR,
  NAME_PREFIX,
  ALIAS_NAMES,
  ALIAS_IDS,
  MAX_MODELS,
  BACKUP_SUFFIX,
  configDir,
  modelsPath,
  normalizeOrigin,
  chatUrl,
  parseDoc,
  isBitbotEntry,
  buildEntries,
  countBitbot,
  mergeDoc,
  removeFromDoc,
  serializeDoc,
  apply,
  remove,
  status,
  linkRecordPath,
  loadLink,
  saveLink,
  clearLink,
};