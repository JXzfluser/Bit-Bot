"use strict";

/**
 * LOOP 库（第 346 轮）—— 把「跑通过一次」的流程固化成一个版本化的 LOOP 对象。
 *
 * 存在哪：<dataRoot>/loops/definitions/<id>.json
 *   { id, versions: [ { version, savedAt, definition } ], updatedAt }
 *   —— 一条 LOOP 一个文件，每次保存追加一个版本（只增不改历史），取最新版跑。
 *   （规划文档里写的是 data/loops/<id>.json；因为 loops/ 下已经有 runs/ 与 requirements.json，
 *    这里放进 definitions/ 子目录，避免和它们混在一起。）
 *
 * 固化来源：一条 status="done" 的 run —— 用它当时用的那条定义（内置模板或库里旧版本），
 * 把节点原样搬过来，记下 base（执行者家族）与 source.fromRunId（从哪条 run 来的）。
 * 「成功」只认 run 自己的状态，不看人觉得它成没成：waiting / failed 的 run 一律拒。
 *
 * 校验仍然走 definition.validateDefinition；库里的定义执行前还会再校验一次（改坏了就如实报错）。
 */

const fs = require("fs");
const path = require("path");

const definitionModule = require("./definition");
const templates = require("./templates");
const { createRunStore } = require("./run_store");

const VERSION = 1;
const ID_RE = /^[a-z0-9][a-z0-9._-]{1,59}$/;

function nowIso(now) {
  return new Date(typeof now === "function" ? now() : Date.now()).toISOString();
}

function defsDir(dataRoot) {
  return path.join(String(dataRoot || ""), "loops", "definitions");
}

function defFile(dataRoot, id) {
  return path.join(defsDir(dataRoot), String(id) + ".json");
}

function readDoc(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.versions)) return null;
    return raw;
  } catch (_) {
    return null;
  }
}

function writeAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid + "-" + Date.now().toString(36);
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

function lastVersion(doc) {
  const vs = (doc && doc.versions) || [];
  let max = 0;
  for (const v of vs) max = Math.max(max, Number(v && v.version) || 0);
  return max;
}

function latestDefinition(doc) {
  const vs = (doc && doc.versions) || [];
  if (!vs.length) return null;
  let best = vs[0];
  for (const v of vs) if ((Number(v.version) || 0) > (Number(best.version) || 0)) best = v;
  return best && best.definition ? best.definition : null;
}

/** 从标题 / 现有 id 生成一个能当文件名的库 id（不合法就回空串，让调用方决定）。 */
function slugify(text) {
  const s = String(text || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
  return ID_RE.test(s) ? s : "";
}

function listLoopDefs(dataRoot) {
  const dir = defsDir(dataRoot);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch (_) { names = []; }
  const rows = [];
  for (const n of names) {
    const doc = readDoc(path.join(dir, n));
    if (!doc || !doc.id) continue;
    const latest = latestDefinition(doc);
    if (!latest) continue;
    rows.push({
      id: String(doc.id),
      title: String(latest.title || doc.id),
      version: Number(latest.version) || 0,
      versions: lastVersion(doc),
      base: String(latest.base || latest.id || ""),
      nodeCount: (latest.nodes || []).length,
      sourceRunId: (latest.source && latest.source.fromRunId) || "",
      updatedAt: String(doc.updatedAt || ""),
    });
  }
  rows.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  return rows;
}

/** 取一条库 LOOP 的最新版（已归一；没经过校验，调用方执行前用 validateDefinition 再验一次）。 */
function getLoopDef(dataRoot, id) {
  if (!id || !ID_RE.test(String(id))) return null;
  const doc = readDoc(defFile(dataRoot, id));
  const latest = latestDefinition(doc);
  if (!latest) return null;
  return definitionModule.normalizeDefinition(latest);
}

/** 取某一版（回看历史 / 回滚用）。 */
function getLoopDefVersion(dataRoot, id, version) {
  const doc = readDoc(defFile(dataRoot, String(id || "")));
  const hit = ((doc && doc.versions) || []).find((v) => Number(v.version) === Number(version));
  return hit ? definitionModule.normalizeDefinition(hit.definition) : null;
}

/**
 * 存一条 LOOP 定义到库里（校验通过才写；同一 id 每次 +1 版本）。
 * @returns {{ok:true, definition:object} | {ok:false, error:string, errors?:string[]}}
 */
function saveLoopDef(opts) {
  const o = opts || {};
  const dataRoot = o.dataRoot;
  const raw = o.definition;
  const checked = definitionModule.validateDefinition(raw);
  if (!checked.ok) return { ok: false, error: "invalid_definition", errors: checked.errors };
  const id = String(raw.id || "").trim();
  if (!ID_RE.test(id)) return { ok: false, error: "bad_loop_id", hint: "id 只能用小写字母 / 数字 / . _ -，长度 2–60" };
  const file = defFile(dataRoot, id);
  const doc = readDoc(file) || { id, versions: [] };
  /* 普通保存：每次 +1；固化时传 minVersion（接在源版本后面：内置 v1 → 固化 v2），取两者大的 */
  const nextVersion = Math.max(lastVersion(doc) + 1, Number(o.minVersion) || 0);
  const at = nowIso(o.now);
  const def = definitionModule.normalizeDefinition(Object.assign({}, raw, { version: nextVersion }));
  doc.id = id;
  doc.versions = (doc.versions || []).concat([{ version: nextVersion, savedAt: at, definition: def }]);
  doc.updatedAt = at;
  writeAtomic(file, doc);
  return { ok: true, definition: def };
}

/**
 * 解析一条 LOOP：先查库（库版本可以改 / 可以升版），库里没有再回内置模板。
 * 找不到回 null。
 */
function resolveDefinition(dataRoot, id) {
  const key = String(id || "").trim();
  if (!key) return null;
  const fromLib = getLoopDef(dataRoot, key);
  if (fromLib) return fromLib;
  return templates.getTemplate(key);
}

/**
 * 把一条跑成功的 run 固化成一个版本化 LOOP。
 * @param {object} opts { dataRoot, runId, id?, title?, now }
 * @returns {{ok:true, definition:object} | {ok:false, error:string}}
 */
function promoteRunToLoop(opts) {
  const o = opts || {};
  const dataRoot = o.dataRoot;
  const runId = String(o.runId || "");
  if (!runId) return { ok: false, error: "runId_required" };
  const run = createRunStore(dataRoot).load(runId);
  if (!run) return { ok: false, error: "run_not_found" };
  if (run.status !== "done") return { ok: false, error: "run_not_done", status: String(run.status || "") };
  const sourceDef = resolveDefinition(dataRoot, run.loopId);
  if (!sourceDef) return { ok: false, error: "loop_not_found", hint: "这条 run 用的流程不在库里也不在内置列表里：" + String(run.loopId || "") };
  const wantId = String(o.id || "").trim() || String(sourceDef.id || "").trim();
  if (!ID_RE.test(wantId)) return { ok: false, error: "bad_loop_id", hint: "id 只能用小写字母 / 数字 / . _ -，长度 2–60" };
  const existing = readDoc(defFile(dataRoot, wantId));
  const base = String(sourceDef.base || sourceDef.id || "");
  const at = nowIso(o.now);
  const draft = Object.assign({}, sourceDef, {
    id: wantId,
    title: String(o.title || sourceDef.title || wantId).slice(0, 160),
    base,
    source: { fromRunId: runId, savedAt: at },
  });
  /* 库里没有过就接在源版本号后面（内置 v1 → 固化后 v2）；有过就 +1 */
  const minVersion = existing ? lastVersion(existing) + 1 : (Number(sourceDef.version) || 1) + 1;
  const saved = saveLoopDef({ dataRoot, definition: draft, now: o.now, minVersion });
  if (!saved.ok) return saved;
  return { ok: true, definition: saved.definition, promotedFrom: runId, base };
}

/** 第 349 轮：哪些 run 已经固化过 —— 按**所有版本**的 source.fromRunId 算（老版本也算，
 *  否则同一条流程再固化一次之后，先前固化过的 run 又会冒回「可固化」列表）。 */
function promotedRunIds(dataRoot) {
  const dir = defsDir(dataRoot);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch (_) { names = []; }
  const set = new Set();
  for (const n of names) {
    const doc = readDoc(path.join(dir, n));
    if (!doc) continue;
    for (const v of doc.versions || []) {
      const from = v && v.definition && v.definition.source && v.definition.source.fromRunId;
      if (from) set.add(String(from));
    }
  }
  return set;
}

module.exports = {
  listLoopDefs,
  getLoopDef,
  getLoopDefVersion,
  saveLoopDef,
  resolveDefinition,
  promoteRunToLoop,
  promotedRunIds,
  slugify,
  defsDir,
  defFile,
  VERSION,
};