"use strict";

/**
 * space_sync_layout — GitHub 私有仓作为「用户数据面」的路径契约（ADR 0018）。
 *
 * 为什么需要它：数据面走 GitHub 而不是服务端数据库后，多端会不会在 git 上打架，
 * 不再靠纪律，而靠**路径级单写者**这条结构性约束：
 *
 *   1. 每个路径只有一个逻辑写者（某台设备、@owner 或 @compactor）；
 *   2. 跨端没有任何"共享的可写文件"——每台设备只追加自己的事件片段；
 *   3. 快照 / 收件箱命令 / 产物是不可变的：写一次（存在即不可再改），
 *      新版本换新文件名（新 epoch / 新 rev），所以 `pull --rebase` 永不产生内容冲突；
 *   4. 合并 = 读所有事件片段，按 (lamport, device_id, seq) 全序去重折叠。
 *
 * 本模块是纯数据/纯函数：不联网、不读写文件、不依赖 Electron。
 * 落盘与 git 操作在后续切片（sync 客户端）里，不在这里。
 */

const SPACE_SCHEMA = 1;
const GITHUB_REPO_DEFAULT_NAME = "bitbot-space";

/** 角色写者：空间属主（改 space.json / 会话 meta）与压缩者（写快照）。 */
const OWNER = "@owner";
const COMPACTOR = "@compactor";

/** 标识符白名单：小写字母数字开头，其后可含 _ -，最长 64。挡路径穿越与大写歧义。 */
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** 扩展名白名单（产物文件）；不合法一律拒绝。 */
const EXT_RE = /^[a-z0-9]{1,8}$/;

function isSafeId(id) {
  return typeof id === "string" && ID_RE.test(id);
}

function needId(id, what) {
  if (!isSafeId(id)) throw new Error("unsafe_id:" + what);
  return id;
}

function deviceWriter(deviceId) {
  needId(deviceId, "device");
  return "device:" + deviceId;
}

/* ---- 路径构造（唯一入口，禁止调用方手拼字符串） ------------------------- */

function spaceFile() {
  return "space.json";
}

function sessionMeta(sessionId) {
  return "sessions/" + needId(sessionId, "session") + "/meta.json";
}

/** 每设备独占的追加事件片段；写者 = 该设备，只追加不改写。 */
function eventsSegment(sessionId, deviceId) {
  return "sessions/" + needId(sessionId, "session") + "/events/" + needId(deviceId, "device") + ".ndjson";
}

/** 折叠快照：epoch 从 1 起，六位零填充；新快照换新文件，旧快照不改。 */
function snapshot(sessionId, epoch) {
  const n = Number(epoch);
  if (!Number.isInteger(n) || n < 1 || n > 999999) throw new Error("bad_epoch");
  return "sessions/" + needId(sessionId, "session") + "/snapshots/" + String(n).padStart(6, "0") + ".json";
}

/** 发给 target 设备的一条命令（发消息 / 审批 / 取消…）；写者 = 发起设备，一次性文件。 */
function inboxCommand(targetDeviceId, fromDeviceId, seq) {
  const n = Number(seq);
  if (!Number.isInteger(n) || n < 0) throw new Error("bad_seq");
  return "inbox/" + needId(targetDeviceId, "target") + "/from-" + needId(fromDeviceId, "from") + "-" + n + ".json";
}

/** 产物文件：按设备分目录，rev 递增；不可变。 */
function artifact(sessionId, deviceId, artifactId, rev, ext) {
  const n = Number(rev);
  if (!Number.isInteger(n) || n < 1) throw new Error("bad_rev");
  const e = String(ext || "").toLowerCase();
  if (!EXT_RE.test(e)) throw new Error("bad_ext");
  return (
    "sessions/" +
    needId(sessionId, "session") +
    "/artifacts/" +
    needId(deviceId, "device") +
    "/" +
    needId(artifactId, "artifact") +
    "/" +
    String(n) +
    "." +
    e
  );
}

/* ---- 路径解析：谁是写者 / 是否不可变 ------------------------------------ */

const RE_META = /^sessions\/([^/]+)\/meta\.json$/;
const RE_EVENTS = /^sessions\/([^/]+)\/events\/([^/]+)\.ndjson$/;
const RE_SNAPSHOT = /^sessions\/([^/]+)\/snapshots\/(\d{6})\.json$/;
const RE_INBOX = /^inbox\/([^/]+)\/from-([^/]+)-(\d+)\.json$/;
const RE_ARTIFACT = /^sessions\/([^/]+)\/artifacts\/([^/]+)\/([^/]+)\/(\d+)\.([a-z0-9]{1,8})$/;

/** 返回该路径的逻辑写者；不认识的路径返回 null（不认识 = 不许写）。 */
function writerOf(relPath) {
  const p = String(relPath || "");
  if (p === "space.json") return OWNER;
  let m = RE_META.exec(p);
  if (m && isSafeId(m[1])) return OWNER;
  m = RE_EVENTS.exec(p);
  if (m && isSafeId(m[1]) && isSafeId(m[2])) return deviceWriter(m[2]);
  m = RE_SNAPSHOT.exec(p);
  if (m && isSafeId(m[1])) return COMPACTOR;
  m = RE_INBOX.exec(p);
  if (m && isSafeId(m[1]) && isSafeId(m[2])) return deviceWriter(m[2]);
  m = RE_ARTIFACT.exec(p);
  if (m && isSafeId(m[1]) && isSafeId(m[2]) && isSafeId(m[3])) return deviceWriter(m[2]);
  return null;
}

/** 不可变路径：已存在就不可再写（新版本换新文件名）。 */
function isImmutable(relPath) {
  const p = String(relPath || "");
  if (RE_SNAPSHOT.test(p) || RE_INBOX.test(p) || RE_ARTIFACT.test(p)) return true;
  return false;
}

/**
 * canWrite(writer, relPath, { exists })：
 *   - writer 必须是该路径的唯一写者；
 *   - 不可变路径在 exists=true 时不可写；
 *   - 未知路径不可写。
 */
function canWrite(writer, relPath, opts) {
  const exists = Boolean(opts && opts.exists);
  const w = writerOf(relPath);
  if (!w) return false;
  if (w !== String(writer || "")) return false;
  if (exists && isImmutable(relPath)) return false;
  return true;
}

/* ---- 合并：追加日志 → 全序事件 ------------------------------------------ */

function isFiniteNumber(n) {
  return typeof n === "number" && Number.isFinite(n);
}

/**
 * mergeEvents(events) → { events, dropped, duplicates }
 *   - 事件必须有 event_id / device_id(合法) / lamport(数值) / seq(数值)；
 *   - 按 event_id 去重：重复时取「规范 JSON 字典序较小」的那条（与输入顺序无关，确定性）；
 *   - 全序：lamport 升序 → device_id 字典序 → seq 升序（同设备同 seq 同 lamport 时按 event_id 兜底，保证确定性）。
 * 不修改入参。
 */
function mergeEvents(events) {
  const list = Array.isArray(events) ? events : [];
  const seen = new Map();
  let dropped = 0;
  let duplicates = 0;
  for (const ev of list) {
    if (!ev || typeof ev !== "object") { dropped++; continue; }
    const id = ev.event_id;
    if (typeof id !== "string" || !id) { dropped++; continue; }
    if (!isSafeId(ev.device_id)) { dropped++; continue; }
    if (!isFiniteNumber(ev.lamport) || !isFiniteNumber(ev.seq)) { dropped++; continue; }
    if (seen.has(id)) {
      duplicates++;
      const prev = seen.get(id);
      const a = JSON.stringify(prev);
      const b = JSON.stringify(ev);
      if (b < a) seen.set(id, ev);
      continue;
    }
    seen.set(id, ev);
  }
  const out = [...seen.values()].sort((a, b) => {
    if (a.lamport !== b.lamport) return a.lamport - b.lamport;
    if (a.device_id !== b.device_id) return a.device_id < b.device_id ? -1 : 1;
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0;
  });
  return { events: out, dropped, duplicates };
}

/* ---- 秘密护栏：用户数据仓里不允许出现凭据字段 --------------------------- */

const SECRET_KEY_RE = /(^|[_-])(api[_-]?key|secret|token|password|passwd|authorization|cookie|private[_-]?key)($|[_-])/i;

/**
 * scanForSecrets(value) → 命中的字段路径列表（如 "events[0].payload.api_key"）。
 * 只查键名（大小写不敏感、按 _/- 分词），不看值；最多下钻 12 层、2000 个键，防爆栈。
 */
function scanForSecrets(value) {
  const hits = [];
  let budget = 2000;
  const walk = (v, trail, depth) => {
    if (!v || typeof v !== "object" || depth > 12 || budget <= 0) return;
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) walk(v[i], trail + "[" + i + "]", depth + 1);
      return;
    }
    for (const k of Object.keys(v)) {
      if (budget-- <= 0) return;
      const here = trail ? trail + "." + k : k;
      if (SECRET_KEY_RE.test(k)) hits.push(here);
      walk(v[k], here, depth + 1);
    }
  };
  walk(value, "", 0);
  return hits;
}

/* ---- 空间清单（space.json）校验 ----------------------------------------- */

const SPACE_NAME_MAX = 64;

/**
 * validateSpaceManifest(obj) → { ok, errors, manifest }
 *   manifest = { schema, name, space_id, repo, created_at }
 * repo 都是字符串（形如 "owner/bitbot-space"），不校验 GitHub 侧存在性（那是联网校验）。
 */
function validateSpaceManifest(obj) {
  const errors = [];
  const o = obj && typeof obj === "object" ? obj : {};
  if (o.schema !== SPACE_SCHEMA) errors.push("schema");
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!name || name.length > SPACE_NAME_MAX) errors.push("name");
  const spaceId = typeof o.space_id === "string" ? o.space_id : "";
  if (!isSafeId(spaceId)) errors.push("space_id");
  const repo = typeof o.repo === "string" ? o.repo.trim() : "";
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) errors.push("repo");
  const createdAt = typeof o.created_at === "string" ? o.created_at : "";
  if (!createdAt) errors.push("created_at");
  const manifest = { schema: SPACE_SCHEMA, name, space_id: spaceId, repo, created_at: createdAt };
  return { ok: errors.length === 0, errors, manifest };
}

module.exports = {
  SPACE_SCHEMA,
  GITHUB_REPO_DEFAULT_NAME,
  OWNER,
  COMPACTOR,
  SECRET_KEY_RE,
  isSafeId,
  deviceWriter,
  spaceFile,
  sessionMeta,
  eventsSegment,
  snapshot,
  inboxCommand,
  artifact,
  writerOf,
  isImmutable,
  canWrite,
  mergeEvents,
  scanForSecrets,
  validateSpaceManifest,
};