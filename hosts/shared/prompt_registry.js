"use strict";

/**
 * Prompt Registry v0 — 系统提示词也版本化，而不是散在代码字符串里。
 *
 * 口径：
 *   - 每个 prompt 一个文件 data/prompts/<name>.json；
 *   - 版本只追加，active 指向其中一个；
 *   - 没有 eval.pass 的版本不能 promote（rollback 到已评估过的旧版可以）；
 *   - 文本过 p0.scrubSecrets；没有注册表时调用方用 fallback，不阻塞。
 *
 * 诚实边界：
 *   - eval 结果由调用方写入，registry 不会自己判断质量；
 *   - 这里只管“哪一版在生效、为什么换”，不做 A/B 流量分配。
 */

const fs = require("fs");
const path = require("path");
const p0 = require("./p0_security");

const VERSION = 1;
const MAX_TEXT = 8000;

function nowIso() { return new Date().toISOString(); }
function safeName(name) {
  const n = String(name || "").trim().replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return n || "";
}
function fileFor(dataRoot, name) {
  const n = safeName(name);
  if (!n) return "";
  return path.join(String(dataRoot || "."), "prompts", n + ".json");
}
function scrub(text) { try { return p0.scrubSecrets(String(text || "")); } catch (_) { return String(text || ""); } }
function empty(name) { return { version: VERSION, name: safeName(name), active_version: null, versions: [] }; }
function load(dataRoot, name) {
  const file = fileFor(dataRoot, name);
  if (!file) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || raw.version !== VERSION || !Array.isArray(raw.versions)) return empty(name);
    return raw;
  } catch (_) { return empty(name); }
}
function save(dataRoot, store) {
  const file = fileFor(dataRoot, store.name);
  const tmp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

function putVersion(dataRoot, name, opts) {
  const o = opts || {};
  const n = safeName(name);
  if (!n) return { ok: false, error: "name_required" };
  const text = scrub(String(o.text || "")).trim().slice(0, MAX_TEXT);
  if (!text) return { ok: false, error: "text_required" };
  const store = load(dataRoot, n);
  const same = store.versions.find((v) => v && v.text === text);
  if (same) return { ok: true, version: same, reused: true, active: store.active_version === same.id };
  const version = {
    id: "v" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
    text,
    author: String(o.author || "unknown").slice(0, 80),
    note: scrub(String(o.note || "")).slice(0, 200),
    created_at: nowIso(),
    eval: null,
  };
  store.versions.push(version);
  if (!store.active_version) store.active_version = version.id;
  save(dataRoot, store);
  return { ok: true, version, reused: false, active: store.active_version === version.id };
}

function listVersions(dataRoot, name) {
  const store = load(dataRoot, name);
  if (!store) return { ok: false, error: "name_required" };
  return { ok: true, name: store.name, active_version: store.active_version, versions: store.versions };
}

function recordEval(dataRoot, name, versionId, result) {
  const store = load(dataRoot, name);
  if (!store) return { ok: false, error: "name_required" };
  const v = store.versions.find((x) => x && x.id === String(versionId || ""));
  if (!v) return { ok: false, error: "version_not_found", version_id: versionId };
  const r = result || {};
  v.eval = {
    pass: Boolean(r.pass),
    score: Number.isFinite(Number(r.score)) ? Number(r.score) : null,
    cases: Array.isArray(r.cases) ? r.cases.map(String).slice(0, 100) : [],
    at: nowIso(),
    note: scrub(String(r.note || "")).slice(0, 200),
  };
  save(dataRoot, store);
  return { ok: true, version: v };
}

function promote(dataRoot, name, versionId, opts) {
  const o = opts || {};
  const store = load(dataRoot, name);
  if (!store) return { ok: false, error: "name_required" };
  const v = store.versions.find((x) => x && x.id === String(versionId || ""));
  if (!v) return { ok: false, error: "version_not_found", version_id: versionId };
  /* 回滚也不能绕过评估门：能回滚的必须是曾经评估通过的版本。
     否则“回滚”就变成把未验证的文本直接推上生产提示词。 */
  if (!(v.eval && v.eval.pass === true)) {
    return { ok: false, error: "eval_required", version_id: v.id };
  }
  const from = store.active_version;
  store.active_version = v.id;
  save(dataRoot, store);
  return { ok: true, active_version: v.id, previous: from, version: v };
}

function resolvePrompt(dataRoot, name, fallback) {
  const store = load(dataRoot, name);
  if (!store || !store.active_version) return String(fallback == null ? "" : fallback);
  const v = store.versions.find((x) => x && x.id === store.active_version);
  return v && v.text ? v.text : String(fallback == null ? "" : fallback);
}

function getActive(dataRoot, name) {
  const store = load(dataRoot, name);
  if (!store) return { ok: false, error: "name_required", text: null };
  const v = store.versions.find((x) => x && x.id === store.active_version);
  return { ok: true, name: store.name, active_version: store.active_version, version: v || null, text: v ? v.text : null };
}

module.exports = {
  VERSION,
  putVersion,
  listVersions,
  recordEval,
  promote,
  resolvePrompt,
  getActive,
};
