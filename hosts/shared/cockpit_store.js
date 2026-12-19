"use strict";

/**
 * cockpit_store.js — 自定义驾驶舱（我的工作台）纯数据模块（第 215 轮 / Phase 0）。
 *
 * 信息架构（见 harness/reports/2026-12-19-workspace-cockpit-design.md）：
 *   航道 Track（长期事项）× 卡片 Widget（声明式看板格）× 视图 View（布局子集）。
 *
 * 本模块只做纯数据：schema 归一 / 校验 / 视图取卡 / span 归一 / 纯函数 mutate /
 * 原子读写。不碰网络、不碰 DOM；写坏文件回退空态并保留原文件。
 *
 * schema v1：
 *   { version:1, views:[{id,name,icon}], widgets:[{id,type,title,span,views,trackId,source,hidden,items,tiles}],
 *     tracks:[{id,title,goal,status,milestones,logs,next_check,budget}], retros:[{id,text,tags,trackId,confirmed}] }
 */

const fs = require("fs");
const path = require("path");

const SCHEMA_VERSION = 1;

const VIEW_IDS = ["all", "invest", "content", "track", "learn"];

/** 12 列 bento 允许的占宽：4=1/3, 6=1/2, 8=2/3, 12=全宽。 */
const SPANS = [4, 6, 8, 12];
const DEFAULT_SPAN = 6;

/** 内置卡片类型注册表的键（渲染层按 type 找适配器；未接入类型在卡内显示诚实空态）。 */
const WIDGET_TYPES = [
  "track",
  "metric",
  "timeline",
  "watchlist",
  "heat",
  "ops-funnel",
  "decide",
  "learn",
  "sources",
  "link",
];

const TRACK_STATES = ["active", "watching", "decided", "paused"];

function emptyCockpit() {
  return { version: SCHEMA_VERSION, views: [], widgets: [], tracks: [], retros: [] };
}

function normalizeSpan(v) {
  const n = Number(v);
  if (SPANS.includes(n)) return n;
  return DEFAULT_SPAN;
}

function idList(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  for (const x of arr) {
    const s = String(x || "").trim();
    if (s && !seen.has(s)) seen.add(s);
  }
  return [...seen];
}

function normalizeWidget(raw, index) {
  const w = raw && typeof raw === "object" ? raw : {};
  const type = String(w.type || "").trim();
  return {
    id: String(w.id || `w-${index + 1}`).trim(),
    type: WIDGET_TYPES.includes(type) ? type : "link",
    title: String(w.title || "").trim(),
    span: normalizeSpan(w.span),
    views: idList(w.views),
    trackId: w.trackId ? String(w.trackId).trim() : null,
    source: w.source && typeof w.source === "object" ? w.source : { kind: "manual" },
    hidden: Boolean(w.hidden),
    items: Array.isArray(w.items) ? w.items : [],
    tiles: Array.isArray(w.tiles) ? w.tiles : [],
  };
}

function normalizeTrack(raw) {
  const t = raw && typeof raw === "object" ? raw : {};
  const status = TRACK_STATES.includes(String(t.status)) ? String(t.status) : "active";
  return {
    id: String(t.id || "").trim(),
    title: String(t.title || "").trim(),
    goal: String(t.goal || "").trim(),
    status,
    milestones: Array.isArray(t.milestones) ? t.milestones : [],
    logs: Array.isArray(t.logs) ? t.logs : [],
    next_check: t.next_check ? String(t.next_check).trim() : null,
    budget: String(t.budget || "").trim(),
  };
}

function normalizeCockpit(raw) {
  const out = emptyCockpit();
  if (!raw || typeof raw !== "object") return out;
  out.views = Array.isArray(raw.views)
    ? raw.views.map((v, i) => ({
        id: String((v && v.id) || VIEW_IDS[i] || `view-${i + 1}`).trim(),
        name: String((v && v.name) || "").trim(),
        icon: String((v && v.icon) || "grid").trim(),
      }))
    : [];
  out.widgets = Array.isArray(raw.widgets) ? raw.widgets.map(normalizeWidget) : [];
  out.tracks = Array.isArray(raw.tracks) ? raw.tracks.map(normalizeTrack) : [];
  out.retros = Array.isArray(raw.retros) ? raw.retros : [];
  return out;
}

/** 结构校验：返回 { ok, errors[] }；不抛异常，界面拿到空态即可。 */
function validateCockpit(c) {
  const errors = [];
  if (!c || typeof c !== "object") {
    errors.push("cockpit_not_object");
    return { ok: false, errors };
  }
  for (const key of ["views", "widgets", "tracks", "retros"]) {
    if (!Array.isArray(c[key])) errors.push(`missing_${key}`);
  }
  const ids = new Set();
  for (const w of c.widgets || []) {
    if (!w.id) errors.push("widget_missing_id");
    if (ids.has(w.id)) errors.push(`duplicate_widget_${w.id}`);
    ids.add(w.id);
    if (!SPANS.includes(w.span)) errors.push(`bad_span_${w.id}`);
  }
  return { ok: errors.length === 0, errors };
}

/** 某视图下可见卡片：未隐藏 && 视图子集包含该视图。 */
function widgetsForView(c, viewId) {
  const vid = String(viewId || "all");
  return (c.widgets || []).filter((w) => !w.hidden && w.views.includes(vid));
}

function trackById(c, trackId) {
  const tid = String(trackId || "");
  return (c.tracks || []).find((t) => t.id === tid) || null;
}

function cockpitPath(dataRoot) {
  const root = String(dataRoot || process.env.BITBOT_DATA_ROOT || path.resolve(process.cwd(), "data"));
  return path.join(root, "desktop", "cockpit.json");
}

function loadCockpit(dataRoot) {
  try {
    return normalizeCockpit(JSON.parse(fs.readFileSync(cockpitPath(dataRoot), "utf8")));
  } catch (_) {
    /* 缺文件 / 坏 JSON：回空态，原文件保留不删。 */
    return emptyCockpit();
  }
}

/** 原子写：临时文件 + rename，写一半不会把 cockpit.json 写坏。 */
function saveCockpit(dataRoot, cockpit) {
  const next = normalizeCockpit(cockpit);
  next.version = SCHEMA_VERSION;
  const file = cockpitPath(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file);
  return next;
}

/* ---------------- 纯函数 mutate（不改入参） ---------------- */

function clone(c) {
  return normalizeCockpit(c);
}

function upsertWidget(c, widget) {
  const next = clone(c);
  const w = normalizeWidget(widget, (next.widgets.length || 1) - 1);
  const idx = next.widgets.findIndex((x) => x.id === w.id);
  if (idx >= 0) next.widgets[idx] = w;
  else next.widgets.push(w);
  return next;
}

function removeWidget(c, widgetId) {
  const next = clone(c);
  next.widgets = next.widgets.filter((w) => w.id !== String(widgetId));
  return next;
}

function setSpan(c, widgetId, span) {
  const next = clone(c);
  const w = next.widgets.find((x) => x.id === String(widgetId));
  if (w) w.span = normalizeSpan(span);
  return next;
}

function setHidden(c, widgetId, hidden) {
  const next = clone(c);
  const w = next.widgets.find((x) => x.id === String(widgetId));
  if (w) w.hidden = Boolean(hidden);
  return next;
}

/** 把卡片加入某视图子集（重复加入去重）。 */
function appendWidgetToView(c, widgetId, viewId) {
  const next = clone(c);
  const w = next.widgets.find((x) => x.id === String(widgetId));
  if (w && !w.views.includes(String(viewId))) w.views.push(String(viewId));
  return next;
}

/** 默认起步舱：五个视图 + 四类占位卡 + 一条示例航道；不含伪造的行情/余额数字。 */
function defaultSeed() {
  return normalizeCockpit({
    version: SCHEMA_VERSION,
    views: [
      { id: "all", name: "总览", icon: "grid" },
      { id: "invest", name: "投资", icon: "chart" },
      { id: "content", name: "内容", icon: "pen" },
      { id: "track", name: "追踪", icon: "radar" },
      { id: "learn", name: "经验", icon: "book" },
    ],
    widgets: [
      { id: "w-decide", type: "decide", span: 6, views: ["all", "content"], source: { kind: "manual" }, items: [] },
      { id: "w-track", type: "track", span: 6, views: ["all", "track"], trackId: "track-ai-embodied", source: { kind: "manual" }, items: [] },
      { id: "w-metric", type: "metric", span: 6, views: ["all", "content"], source: { kind: "manual" }, tiles: [] },
      { id: "w-learn", type: "learn", span: 6, views: ["all", "learn"], source: { kind: "manual" }, items: [] },
    ],
    tracks: [
      {
        id: "track-ai-embodied",
        title: "AI 热点追踪",
        goal: "跟到可写成稿的明确结果（新品 / 融资 / 政策），最长 14 天。",
        status: "active",
        milestones: [
          { label: "立项", state: "done" },
          { label: "持续观察", state: "now" },
          { label: "信号确认", state: "todo" },
          { label: "出结论", state: "todo" },
        ],
        logs: [],
        next_check: null,
        budget: "14 天 / 12 次巡检",
      },
    ],
    retros: [],
  });
}

module.exports = {
  SCHEMA_VERSION,
  VIEW_IDS,
  SPANS,
  DEFAULT_SPAN,
  WIDGET_TYPES,
  emptyCockpit,
  normalizeCockpit,
  validateCockpit,
  widgetsForView,
  trackById,
  normalizeSpan,
  loadCockpit,
  saveCockpit,
  upsertWidget,
  removeWidget,
  setSpan,
  setHidden,
  appendWidgetToView,
  defaultSeed,
};
