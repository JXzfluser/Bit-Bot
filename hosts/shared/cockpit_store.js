"use strict";

/**
 * cockpit_store.js — 自定义驾驶舱（我的工作台）纯数据模块（第 215 轮 Phase 0 / 第 217 轮 Phase 1a / 第 218 轮 Phase 1b 数据源声明）。
 *
 * 信息架构（见 harness/reports/2026-12-19-workspace-cockpit-design.md）：
 *   航道 Track（长期事项）× 卡片 Widget（声明式看板格）× 视图 View（布局子集）。
 *
 * 本模块只做纯数据：schema 归一 / 校验 / 视图取卡 / span 归一 / 纯函数 mutate /
 * 视图增删（自定义视图）/ 整舱模板 / 卡片内容与航道日志 / 原子读写 / applyAction 单一写入口。
 * 数据源采集在 cockpit_sources.js（SourceRegistry）；本模块只在 source 里声明 kind。
 * 不碰网络、不碰 DOM；写坏文件回退空态并保留原文件。
 *
 * schema v1（向后兼容）：
 *   { version:1, views:[{id,name,icon,template,order}], widgets:[{id,type,title,span,views,trackId,source,hidden,items,tiles}],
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

/**
 * 卡片数据源种类（第 218 轮；第 260 轮加 hot）：manual 手动记录 / studio 公众号只读源 /
 * hot 热点事件热榜只读源（cockpit_sources.js）/ registry 数据源健康（读注册表本身的读数）。
 * 新源 = 往 cockpit_sources.registerSource 加一项。
 */
const WIDGET_SOURCE_KINDS = ["manual", "studio", "hot", "registry"];

/**
 * 整舱模板（第 217 轮）：把一个领域的「视图 + 预设卡片 + 预设航道」打包成一次点击。
 * 新增领域 = 往这里加一项，不改壳与其它卡；标题/说明文案走三语键 wbCockpit<Id> / wbCockpit<Id>Desc。
 */
const COCKPIT_TEMPLATES = [
  {
    id: "stock",
    icon: "trend-up",
    track: {
      title: "A 股复盘",
      goal: "每天收盘后记录观察，直到形成一条可写稿、可执行的结论。",
      milestones: [
        { label: "立项", state: "done" },
        { label: "持续观察", state: "now" },
        { label: "信号确认", state: "todo" },
        { label: "出结论", state: "todo" },
      ],
      budget: "20 个交易日 / 每日 1 次",
    },
    widgets: [
      { type: "watchlist", span: 6 },
      { type: "track", span: 6, bind: "track" },
    ],
  },
  {
    id: "hot",
    icon: "flame",
    track: {
      title: "热点追踪",
      goal: "跟到可写成稿的明确结果（新品 / 融资 / 政策），最长 14 天。",
      milestones: [
        { label: "立项", state: "done" },
        { label: "持续观察", state: "now" },
        { label: "信号确认", state: "todo" },
        { label: "出结论", state: "todo" },
      ],
      budget: "14 天 / 12 次巡检",
    },
    widgets: [
      { type: "heat", span: 6, source: "hot" },
      { type: "track", span: 6, bind: "track" },
      { type: "timeline", span: 12, bind: "track" },
    ],
  },
  {
    id: "wechat",
    icon: "file-text",
    track: {
      title: "公众号运营",
      goal: "本周把选题推进到待发：从选题到回填都留在同一条航道。",
      milestones: [
        { label: "选题", state: "done" },
        { label: "写稿", state: "now" },
        { label: "审稿", state: "todo" },
        { label: "发布", state: "todo" },
        { label: "回填", state: "todo" },
      ],
      budget: "每周 2 篇",
    },
    widgets: [
      { type: "ops-funnel", span: 12, source: "studio" },
      { type: "decide", span: 6, source: "studio" },
      { type: "metric", span: 6, source: "studio" },
    ],
  },
  {
    id: "study",
    icon: "book",
    track: {
      title: "学习研究",
      goal: "围绕一个主题连续研究，最后沉淀成一条可复用的经验。",
      milestones: [
        { label: "定题", state: "done" },
        { label: "收集资料", state: "now" },
        { label: "整理", state: "todo" },
        { label: "成文", state: "todo" },
      ],
      budget: "10 天",
    },
    widgets: [
      { type: "track", span: 6, bind: "track" },
      { type: "learn", span: 6 },
    ],
  },
];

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
        icon: String((v && v.icon) || "layout-grid").trim(),
        template: String((v && v.template) || "").trim(),
        /* 第 251 轮：视图内卡片顺序（拖拽排序落盘）；空数组 = 沿用 widgets 全局顺序。 */
        order: idList(v && v.order),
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

/** 某视图下可见卡片：未隐藏 && 视图子集包含该视图；按 view.order 排序，未列出的追加在后。 */
function widgetsForView(c, viewId) {
  const vid = String(viewId || "all");
  const visible = (c.widgets || []).filter((w) => !w.hidden && w.views.includes(vid));
  const v = (c.views || []).find((x) => x.id === vid);
  const order = v && Array.isArray(v.order) ? v.order : [];
  if (!order.length) return visible;
  const byId = new Map(visible.map((w) => [w.id, w]));
  const out = [];
  for (const id of order) {
    if (byId.has(id)) { out.push(byId.get(id)); byId.delete(id); }
  }
  for (const w of visible) if (byId.has(w.id)) out.push(w);
  return out;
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

/* ---------------- 视图增删（第 217 轮：自定义视图） ---------------- */

function nextViewId(c) {
  const ids = new Set(((c && c.views) || []).map((v) => v.id));
  let n = ((c && c.views) || []).length + 1;
  while (ids.has(`view-custom-${n}`)) n++;
  return `view-custom-${n}`;
}

/** 视图内卡片排序（第 251 轮拖拽落盘）：只收该视图可见卡片 id，未知/重复 id 忽略，漏掉的追加在后。 */
function setViewOrder(c, viewId, orderedIds) {
  const next = clone(c);
  const vid = String(viewId || "");
  const v = next.views.find((x) => x.id === vid);
  if (!v) return next;
  const visible = next.widgets.filter((w) => !w.hidden && w.views.includes(vid)).map((w) => w.id);
  const seen = new Set();
  const order = [];
  for (const raw of Array.isArray(orderedIds) ? orderedIds : []) {
    const id = String(raw || "");
    if (visible.includes(id) && !seen.has(id)) { seen.add(id); order.push(id); }
  }
  for (const id of visible) if (!seen.has(id)) order.push(id);
  v.order = order;
  return next;
}

/** 新增或改名/换图标：view.id 缺省由调用方（或 applyAction）生成。 */
function upsertView(c, view) {
  const next = clone(c);
  const v = view && typeof view === "object" ? view : {};
  const id = String(v.id || "").trim();
  if (!id) return next;
  const idx = next.views.findIndex((x) => x.id === id);
  if (idx >= 0) {
    if (v.name != null) next.views[idx].name = String(v.name).trim();
    if (v.icon != null) next.views[idx].icon = String(v.icon).trim() || "layout-grid";
    if (v.template != null) next.views[idx].template = String(v.template).trim();
  } else {
    next.views.push({
      id,
      name: String(v.name || "").trim(),
      icon: String(v.icon || "layout-grid").trim(),
      template: String(v.template || "").trim(),
      order: [],
    });
  }
  return next;
}

/**
 * 删除视图：id="all"（总览）与最后一个视图不可删；
 * 只属于该视图的卡片随视图一起移除，同时属于别的视图的卡片只摘掉这个视图子集。
 */
function removeView(c, viewId) {
  const vid = String(viewId || "");
  const next = clone(c);
  if (!vid || vid === "all") return next;
  if (next.views.length <= 1 || !next.views.some((v) => v.id === vid)) return next;
  next.views = next.views.filter((v) => v.id !== vid);
  next.widgets = next.widgets.filter((w) => {
    if (!w.views.includes(vid)) return true;
    w.views = w.views.filter((x) => x !== vid);
    return w.views.length > 0;
  });
  return next;
}

/* ---------------- 整舱模板（第 217 轮） ---------------- */

/**
 * 套用整舱模板：新建一个视图（template 标记，标题走三语）+ 预设卡片 +（可选）预设航道。
 * 同一模板可套多次：id 递增 view-<tpl>-N / track-<tpl>-N，互不冲突。
 * 纯函数：不改入参；未知模板返回 null。
 */
function applyTemplate(c, templateId) {
  const tpl = COCKPIT_TEMPLATES.find((t) => t.id === String(templateId || ""));
  if (!tpl) return null;
  const next = clone(c);
  let n = 1;
  while (
    next.views.some((v) => v.id === `view-${tpl.id}-${n}`) ||
    next.tracks.some((t) => t.id === `track-${tpl.id}-${n}`)
  ) n++;
  const viewId = `view-${tpl.id}-${n}`;
  next.views.push({ id: viewId, name: "", icon: tpl.icon, template: tpl.id, order: [] });
  let trackId = null;
  if (tpl.track) {
    trackId = `track-${tpl.id}-${n}`;
    next.tracks.push({
      id: trackId,
      title: tpl.track.title,
      goal: tpl.track.goal,
      status: "active",
      milestones: tpl.track.milestones.map((m) => ({ label: m.label, state: m.state })),
      logs: [],
      next_check: null,
      budget: tpl.track.budget,
    });
  }
  const createdIds = [];
  tpl.widgets.forEach((w, i) => {
    createdIds.push(`w-${tpl.id}-${i + 1}-${n}`);
    next.widgets.push({
      id: `w-${tpl.id}-${i + 1}-${n}`,
      type: w.type,
      title: "",
      span: w.span,
      views: [viewId],
      trackId: w.bind === "track" ? trackId : null,
      /* 第 218 轮：模板卡可声明数据源（"studio" = 公众号只读源）；第 260 轮加 "hot" = 热点热榜源。缺省手动记录。 */
      source: { kind: w.source === "studio" || w.source === "hot" ? w.source : "manual" },
      hidden: false,
      items: [],
      tiles: [],
    });
  });
  next.views.find((v) => v.id === viewId).order = createdIds;
  return { cockpit: normalizeCockpit(next), viewId, trackId };
}

/* ---------------- 卡片内容 / 航道进展（手动记录，第 217 轮） ---------------- */

function setWidgetItems(c, widgetId, items) {
  const next = clone(c);
  const w = next.widgets.find((x) => x.id === String(widgetId));
  if (w) w.items = Array.isArray(items) ? items : [];
  return next;
}

function setWidgetTiles(c, widgetId, tiles) {
  const next = clone(c);
  const w = next.widgets.find((x) => x.id === String(widgetId));
  if (w) w.tiles = Array.isArray(tiles) ? tiles : [];
  return next;
}

function normalizeLog(log) {
  const l = log && typeof log === "object" ? log : {};
  return { at: String(l.at || "").trim(), text: String(l.text || "").trim() };
}

function setTrackLogs(c, trackId, logs) {
  const next = clone(c);
  const t = next.tracks.find((x) => x.id === String(trackId));
  if (t) t.logs = (Array.isArray(logs) ? logs : []).map(normalizeLog).filter((l) => l.at || l.text);
  return next;
}

function appendTrackLog(c, trackId, log) {
  const next = clone(c);
  const t = next.tracks.find((x) => x.id === String(trackId));
  const l = normalizeLog(log);
  if (t && (l.at || l.text)) t.logs.push(l);
  return next;
}

function setTrackStatus(c, trackId, status) {
  const next = clone(c);
  const t = next.tracks.find((x) => x.id === String(trackId));
  if (t && TRACK_STATES.includes(String(status))) t.status = String(status);
  return next;
}

/**
 * applyAction —— 驾驶舱写入的唯一 reducer（第 217 轮）。
 * 主进程 IPC（bitbot:cockpit:save）与运行时方法（cockpit.save）都只调这里，避免两处 switch 漂移。
 * 返回 { ok, cockpit, error?, viewId?, error? }；不改入参。
 */
function applyAction(c, action) {
  if (!action || typeof action !== "object") return { ok: false, error: "unknown_action", cockpit: c };
  const op = String(action.op || "");
  switch (op) {
    case "upsertWidget":
      return { ok: true, cockpit: upsertWidget(c, action.widget) };
    case "removeWidget":
      return { ok: true, cockpit: removeWidget(c, action.id) };
    case "setSpan":
      return { ok: true, cockpit: setSpan(c, action.id, action.span) };
    case "setHidden":
      return { ok: true, cockpit: setHidden(c, action.id, action.hidden) };
    case "appendWidgetToView":
      return { ok: true, cockpit: appendWidgetToView(c, action.id, action.viewId) };
    case "upsertView": {
      const v = Object.assign({}, action.view || {});
      if (!String(v.id || "").trim()) v.id = nextViewId(c);
      return { ok: true, cockpit: upsertView(c, v), viewId: String(v.id).trim() };
    }
    case "removeView":
      return { ok: true, cockpit: removeView(c, action.id) };
    case "setViewOrder":
      return { ok: true, cockpit: setViewOrder(c, action.viewId, action.order), viewId: String(action.viewId || "") };
    case "applyTemplate": {
      const r = applyTemplate(c, action.templateId);
      if (!r) return { ok: false, error: "unknown_template", cockpit: c };
      return { ok: true, cockpit: r.cockpit, viewId: r.viewId, trackId: r.trackId };
    }
    case "setWidgetItems":
      return { ok: true, cockpit: setWidgetItems(c, action.id, action.items) };
    case "setWidgetTiles":
      return { ok: true, cockpit: setWidgetTiles(c, action.id, action.tiles) };
    case "setTrackLogs":
      return { ok: true, cockpit: setTrackLogs(c, action.trackId, action.logs) };
    case "appendTrackLog":
      return { ok: true, cockpit: appendTrackLog(c, action.trackId, action.log) };
    case "setTrackStatus":
      return { ok: true, cockpit: setTrackStatus(c, action.trackId, action.status) };
    default:
      return { ok: false, error: "unknown_action", cockpit: c };
  }
}

/** 默认起步舱：五个视图 + 按场景配好的 10 张卡 + 两条示例航道；不含伪造的行情/余额数字。 */
function defaultSeed() {
  const views = [
    { id: "all", name: "总览", icon: "layout-grid", order: ["w-track", "w-decide", "w-watchlist", "w-ops", "w-aihot", "w-stock-track", "w-learn", "w-sources"] },
    { id: "invest", name: "投资", icon: "trend-up", order: ["w-watchlist", "w-stock-track", "w-sources", "w-learn"] },
    { id: "content", name: "内容", icon: "file-text", order: ["w-ops", "w-decide", "w-metric", "w-aihot", "w-learn", "w-sources"] },
    { id: "track", name: "追踪", icon: "target", order: ["w-track", "w-decide", "w-timeline", "w-sources"] },
    { id: "learn", name: "经验", icon: "book", order: ["w-learn", "w-track", "w-sources"] },
  ];
  const widgets = [
    /* 第 218 轮：内容视图的三张卡接公众号只读源（studio），无数据时按真读数显示 0 / 空。 */
    { id: "w-decide", type: "decide", span: 4, views: ["all", "content", "track"], source: { kind: "studio" }, items: [] },
    { id: "w-track", type: "track", span: 8, views: ["all", "track", "learn"], trackId: "track-ai-embodied", source: { kind: "manual" }, items: [] },
    { id: "w-metric", type: "metric", span: 4, views: ["content"], source: { kind: "studio" }, tiles: [] },
    { id: "w-ops", type: "ops-funnel", span: 4, views: ["all", "content"], source: { kind: "studio" }, tiles: [], items: [] },
    /* 第 260 轮：内容视图加「AI 热点」卡（热点事件热榜，只读 hot 源；热度口径对齐 AIHOT，见 hot_events.js）。
       第 288 轮：用户反馈默认工作台落在「总览」却看不到 AI 热点，改为总览 + 内容都出（总览里排在运营漏斗之后）。 */
    { id: "w-aihot", type: "heat", span: 4, views: ["all", "content"], source: { kind: "hot" }, items: [] },
    { id: "w-watchlist", type: "watchlist", span: 4, views: ["all", "invest"], source: { kind: "manual" }, items: [] },
    { id: "w-stock-track", type: "track", span: 4, views: ["all", "invest"], trackId: "track-stock", source: { kind: "manual" }, items: [] },
    { id: "w-learn", type: "learn", span: 8, views: ["all", "invest", "content", "learn"], source: { kind: "manual" }, items: [] },
    { id: "w-sources", type: "sources", span: 4, views: ["all", "invest", "content", "track", "learn"], source: { kind: "registry" }, items: [] },
    { id: "w-timeline", type: "timeline", span: 12, views: ["track"], trackId: "track-ai-embodied", source: { kind: "manual" }, items: [] },
  ];
  const tracks = [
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
    {
      id: "track-stock",
      title: "A股短线复盘",
      goal: "每天收盘后记录观察，直到形成一条可写稿、可执行的结论。",
      status: "watching",
      milestones: [
        { label: "建仓纪律", state: "done" },
        { label: "连续复盘", state: "now" },
        { label: "月度复盘", state: "todo" },
      ],
      logs: [],
      next_check: null,
      budget: "20 个交易日 / 每日 1 次",
    },
  ];
  return normalizeCockpit({ version: SCHEMA_VERSION, views, widgets, tracks, retros: [] });
}

/** 第 250 轮旧版默认种子（未改过的 4 卡 + 5 视图）：第 251 轮首次读取时自动升级为新场景种子。 */
function isLegacySeed(c) {
  if (!c || typeof c !== "object") return false;
  const views = Array.isArray(c.views) ? c.views : [];
  const widgets = Array.isArray(c.widgets) ? c.widgets : [];
  const tracks = Array.isArray(c.tracks) ? c.tracks : [];
  if (views.map((v) => v.id).join(",") !== "all,invest,content,track,learn") return false;
  if (views.some((v) => Array.isArray(v.order) && v.order.length)) return false;
  if (widgets.map((w) => w.id).join(",") !== "w-decide,w-track,w-metric,w-learn") return false;
  if (tracks.length !== 1 || tracks[0].id !== "track-ai-embodied") return false;
  return true;
}

/** 第 251 轮场景种子（9 卡）的指纹：只有完全没动过它的舱才升级到第 260 轮新种子（多了 AI 热点卡 w-aihot）。 */
const SCENE_SEED_251 = {
  viewOrders: {
    all: "w-track,w-decide,w-watchlist,w-ops,w-stock-track,w-learn,w-sources",
    invest: "w-watchlist,w-stock-track,w-sources,w-learn",
    content: "w-ops,w-decide,w-metric,w-learn,w-sources",
    track: "w-track,w-decide,w-timeline,w-sources",
    learn: "w-learn,w-track,w-sources",
  },
  widgetIds: "w-decide,w-track,w-metric,w-ops,w-watchlist,w-stock-track,w-learn,w-sources,w-timeline",
};

/** 第 260 轮：识别「第 251 轮默认场景种子」—— 视图顺序 / 卡片 id 列表 / 航道 id 全与当轮默认一致才算未自定义。 */
function isSceneSeed251(c) {
  if (!c || typeof c !== "object") return false;
  const views = Array.isArray(c.views) ? c.views : [];
  const widgets = Array.isArray(c.widgets) ? c.widgets : [];
  const tracks = Array.isArray(c.tracks) ? c.tracks : [];
  if (views.map((v) => v.id).join(",") !== "all,invest,content,track,learn") return false;
  for (const v of views) {
    if (!Array.isArray(v.order) || v.order.join(",") !== (SCENE_SEED_251.viewOrders[v.id] || "")) return false;
  }
  if (widgets.map((w) => w.id).join(",") !== SCENE_SEED_251.widgetIds) return false;
  if (tracks.map((t) => t.id).join(",") !== "track-ai-embodied,track-stock") return false;
  return true;
}

/** 第 288 轮：第 260 轮默认种子（10 卡，w-aihot 只在内容视图）的指纹：完全没动过的舱升级到「总览也出 AI 热点」的新种子。 */
const SCENE_SEED_260 = {
  viewOrders: {
    all: "w-track,w-decide,w-watchlist,w-ops,w-stock-track,w-learn,w-sources",
    invest: "w-watchlist,w-stock-track,w-sources,w-learn",
    content: "w-ops,w-decide,w-metric,w-aihot,w-learn,w-sources",
    track: "w-track,w-decide,w-timeline,w-sources",
    learn: "w-learn,w-track,w-sources",
  },
  widgetIds: "w-decide,w-track,w-metric,w-ops,w-aihot,w-watchlist,w-stock-track,w-learn,w-sources,w-timeline",
};

/** 第 288 轮：识别「第 260 轮默认种子」（10 卡、总览无 w-aihot、视图顺序/卡片顺序/航道全一致才算未自定义）。 */
function isSceneSeed260(c) {
  if (!c || typeof c !== "object") return false;
  const views = Array.isArray(c.views) ? c.views : [];
  const widgets = Array.isArray(c.widgets) ? c.widgets : [];
  const tracks = Array.isArray(c.tracks) ? c.tracks : [];
  if (views.map((v) => v.id).join(",") !== "all,invest,content,track,learn") return false;
  for (const v of views) {
    if (!Array.isArray(v.order) || v.order.join(",") !== (SCENE_SEED_260.viewOrders[v.id] || "")) return false;
  }
  if (widgets.map((w) => w.id).join(",") !== SCENE_SEED_260.widgetIds) return false;
  if (tracks.map((t) => t.id).join(",") !== "track-ai-embodied,track-stock") return false;
  return true;
}

/** 读取给界面用的驾驶舱：缺文件/空舱 → seed；旧版默认种子 / 第 251 轮 / 第 260 轮场景种子 → 新 seed（仅当完全未自定义）。 */
function loadOrSeed(dataRoot) {
  const c = loadCockpit(dataRoot);
  const empty = !c.views.length && !c.widgets.length;
  const upgraded = !empty && (isLegacySeed(c) || isSceneSeed251(c) || isSceneSeed260(c));
  if (empty || upgraded) return { cockpit: defaultSeed(), seeded: empty, upgraded };
  return { cockpit: c, seeded: false, upgraded: false };
}

module.exports = {
  SCHEMA_VERSION,
  VIEW_IDS,
  SPANS,
  DEFAULT_SPAN,
  WIDGET_TYPES,
  TRACK_STATES,
  WIDGET_SOURCE_KINDS,
  COCKPIT_TEMPLATES,
  emptyCockpit,
  normalizeCockpit,
  validateCockpit,
  widgetsForView,
  setViewOrder,
  trackById,
  normalizeSpan,
  loadCockpit,
  loadOrSeed,
  isLegacySeed,
  isSceneSeed251,
  isSceneSeed260,
  saveCockpit,
  upsertWidget,
  removeWidget,
  setSpan,
  setHidden,
  appendWidgetToView,
  nextViewId,
  upsertView,
  removeView,
  applyTemplate,
  setWidgetItems,
  setWidgetTiles,
  setTrackLogs,
  appendTrackLog,
  setTrackStatus,
  applyAction,
  defaultSeed,
};
