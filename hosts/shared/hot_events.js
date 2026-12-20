"use strict";

/**
 * hot_events.js — 热点事件热榜纯模块（第 260 轮）。
 *
 * 口径对齐 AIHOT（github.com/KKKKhazix/AIHOT · packages/backend/src/events/hot.ts，
 * rule = heat-v1-48h-halflife24h），只借算法、不依赖对方服务：
 *   - 热度按「事件」算，不按文章算：48 小时窗口内，每个独立来源只算一次，
 *     重复抓取不多算；按来源时间（不是抓取时间）放入窗口；
 *   - 每条证据随时间衰减：0.5 ^ (age_hours / 24)（24 小时半衰期）；
 *   - 入榜条件：窗口内独立来源 >= 2 且至少 1 个编辑精选来源（editorial）；
 *   - 趋势对比 6 小时前（那 6 小时前也有自己的 48 小时窗口）：
 *     之前没有 → new；涨幅 > 10% → up；跌幅 > 10% → down；其余 flat；
 *   - 徽章：surge（近 6 小时新增来源 >= 3 且占一半以上）/ new（首次报道 < 6 小时）/ rising（未 surge 且涨幅 > 15%）。
 *
 * 纯数据纯函数：不联网、不写盘、不 spawn、不依赖 Electron。
 * 输入事件形状（都宽松归一化）：
 *   { id?, title, url?, participants: [{ source, at|publishedAt, kind?: "editorial"|"signal", tier? }] }
 */

const HEAT_WINDOW_HOURS = 48;
const HALF_LIFE_HOURS = 24;
const MIN_PARTICIPANTS = 2;
const MIN_EDITORIAL = 1;
const TREND_LOOKBACK_HOURS = 6;
const HOT_RULE_VERSION = "heat-v1-48h-halflife24h";
const HOUR_MS = 3600 * 1000;

function toMs(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const t = Date.parse(String(v == null ? "" : v));
  return Number.isFinite(t) ? t : NaN;
}

function normParticipant(p) {
  if (!p || typeof p !== "object") return null;
  const source = String(p.source != null ? p.source : p.name != null ? p.name : "").trim();
  const at = toMs(p.at != null ? p.at : p.publishedAt);
  if (!source || !Number.isFinite(at)) return null;
  return {
    source,
    at,
    kind: p.kind === "signal" ? "signal" : "editorial",
    tier: String(p.tier || ""),
  };
}

/** 宽松归一化：缺标题 / 坏数据的返回 null；参与者只留 source + 可解析时间。 */
function normalizeEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = String(raw.title || "").trim();
  if (!title) return null;
  const url = String(raw.url || "").trim();
  const id = String(raw.id || url || title).trim();
  const list = [];
  for (const p of Array.isArray(raw.participants) ? raw.participants : []) {
    const np = normParticipant(p);
    if (np) list.push(np);
  }
  return { id, title, url, participants: list };
}

/**
 * 窗口内的独立来源：同一来源只算一次，取该来源在窗口里最新的一条证据时间；
 * 同一时间既有 editorial 又有 signal 时按 editorial 记。窗口 = (atMs - 48h, atMs]。
 */
function activeSources(participants, atMs) {
  const since = atMs - HEAT_WINDOW_HOURS * HOUR_MS;
  const bySource = new Map();
  for (const p of Array.isArray(participants) ? participants : []) {
    if (!p || !Number.isFinite(p.at)) continue;
    if (p.at > atMs || p.at < since) continue;
    const cur = bySource.get(p.source);
    if (!cur) {
      bySource.set(p.source, { source: p.source, at: p.at, kind: p.kind === "signal" ? "signal" : "editorial", tier: p.tier || "" });
      continue;
    }
    const newer = p.at > cur.at;
    const sameTimeEditorial = p.at === cur.at && p.kind !== "signal" && cur.kind === "signal";
    if (newer || sameTimeEditorial) {
      cur.at = p.at;
      cur.kind = p.kind === "signal" ? "signal" : "editorial";
      cur.tier = p.tier || "";
    }
  }
  return [...bySource.values()];
}

/** 时刻 atMs 的原始热度：窗口内每个独立来源贡献 0.5 ^ (age_h / 24)。 */
function heatAt(participants, atMs) {
  let sum = 0;
  for (const p of activeSources(participants, atMs)) {
    const ageH = (atMs - p.at) / HOUR_MS;
    sum += Math.pow(0.5, ageH / HALF_LIFE_HOURS);
  }
  return sum;
}

/** 展示用热度：一位小数（AIHOT heatIndex）。 */
function heatIndex(heat) {
  return Math.round(heat * 100) / 10;
}

/** 趋势：对比 6 小时前的热度（各自用 48 小时窗口）。 */
function trendOf(participants, atMs) {
  const prevAt = atMs - TREND_LOOKBACK_HOURS * HOUR_MS;
  const cur = heatAt(participants, atMs);
  const prev = heatAt(participants, prevAt);
  if (prev <= 0) return { trend: "new", pct: null };
  const pct = (cur - prev) / prev;
  const trend = pct > 0.1 ? "up" : pct < -0.1 ? "down" : "flat";
  return { trend, pct: Math.round(pct * 1000) / 10 };
}

/** 徽章：surge / new / rising（口径见文件头）。 */
function badgesOf(participants, atMs) {
  const list = Array.isArray(participants) ? participants : [];
  if (!list.length) return [];
  const active = activeSources(list, atMs);
  const firstAt = Math.min(...list.map((p) => p.at));
  const recent6h = active.filter((p) => atMs - p.at <= TREND_LOOKBACK_HOURS * HOUR_MS).length;
  const isNew = atMs - firstAt < TREND_LOOKBACK_HOURS * HOUR_MS;
  const surge = recent6h >= 3 && active.length > 0 && recent6h / active.length >= 0.5;
  const { pct } = trendOf(list, atMs);
  const out = [];
  if (surge) out.push("surge");
  if (isNew) out.push("new");
  if (!surge && pct !== null && pct > 0.15) out.push("rising");
  return out;
}

/**
 * 热榜：过滤入榜条件 → 按热度降序（并列看最近报道时间，再按 id）→ 编排名。
 * 返回 { rule, at, window_hours, half_life_hours, min_participants, candidates, entries[] }。
 * 空输入 / 坏输入不抛，返回 entries: []（界面走诚实空态）。
 */
function rankHot(events, atMs, opts) {
  const at = Number.isFinite(Number(atMs)) ? Number(atMs) : Date.now();
  const limit = opts && Number(opts.limit) > 0 ? Math.floor(Number(opts.limit)) : 0;
  const rows = [];
  for (const raw of Array.isArray(events) ? events : []) {
    const ev = normalizeEvent(raw);
    if (!ev || !ev.participants.length) continue;
    const active = activeSources(ev.participants, at);
    const editorial = active.filter((p) => p.kind === "editorial");
    if (active.length < MIN_PARTICIPANTS || editorial.length < MIN_EDITORIAL) continue;
    const heatRaw = heatAt(ev.participants, at);
    const { trend, pct } = trendOf(ev.participants, at);
    const times = ev.participants.map((p) => p.at);
    rows.push({
      id: ev.id,
      title: ev.title,
      url: ev.url,
      heat: heatIndex(heatRaw),
      heat_raw: Math.round(heatRaw * 1000) / 1000,
      trend,
      trend_pct: pct,
      badges: badgesOf(ev.participants, at),
      participants: active.length,
      editorial: editorial.length,
      source_names: active.map((p) => p.source),
      first_at: new Date(Math.min(...times)).toISOString(),
      latest_at: new Date(Math.max(...times)).toISOString(),
    });
  }
  rows.sort((a, b) => b.heat - a.heat || b.latest_at.localeCompare(a.latest_at) || a.id.localeCompare(b.id));
  const entries = rows.map((r, i) => Object.assign({ rank: i + 1 }, r));
  return {
    rule: HOT_RULE_VERSION,
    at: new Date(at).toISOString(),
    window_hours: HEAT_WINDOW_HOURS,
    half_life_hours: HALF_LIFE_HOURS,
    min_participants: MIN_PARTICIPANTS,
    candidates: rows.length,
    entries: limit ? entries.slice(0, limit) : entries,
  };
}

/**
 * 今日热点摘要（第 263 轮）：确定性摘要句的「事实部分」，不调模型、不写观点、不读时钟。
 * 输入 rankHot(…).entries（已按热度降序）；空 / 坏输入返 count 0 + lead null（界面据此不占位）。
 * 返回 { count, lead, trends }：
 *   count   成形事件数（本次入榜）
 *   lead    最热那一条的快照 {id,title,heat,participants,trend}；没有成形事件时为 null
 *   trends  趋势分布 {new,up,down,flat}，四项之和恒等于 count
 * 纯函数：只数输入里的既有事实，不改入参、不联网、不写盘。
 */
function digestHot(entries) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && typeof e === "object" && String(e.title || "").trim());
  const trends = { new: 0, up: 0, down: 0, flat: 0 };
  for (const e of list) trends[["new", "up", "down", "flat"].includes(e.trend) ? e.trend : "flat"] += 1;
  const first = list[0] || null;
  const lead = first ? {
    id: String(first.id || ""),
    title: String(first.title).trim(),
    heat: Number.isFinite(Number(first.heat)) ? Number(first.heat) : 0,
    participants: Number(first.participants) || 0,
    trend: ["new", "up", "down", "flat"].includes(first.trend) ? first.trend : "flat",
  } : null;
  return { count: list.length, lead, trends };
}

module.exports = {
  HEAT_WINDOW_HOURS,
  HALF_LIFE_HOURS,
  MIN_PARTICIPANTS,
  MIN_EDITORIAL,
  TREND_LOOKBACK_HOURS,
  HOT_RULE_VERSION,
  toMs,
  normalizeEvent,
  activeSources,
  heatAt,
  heatIndex,
  trendOf,
  badgesOf,
  rankHot,
  digestHot,
};