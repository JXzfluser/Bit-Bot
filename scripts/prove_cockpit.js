#!/usr/bin/env node
"use strict";

/**
 * prove_cockpit — 自定义驾驶舱纯数据层 + 三语键（第 215 轮 / Phase 0）。
 *
 * 契约：
 *   C-01 归一化：数组 coerce；坏 span → 6；未知类型 → link；id 保留。
 *   C-02 校验：合法 seed ok；缺数组/坏 span 报错。
 *   C-03 视图取卡：隐藏排除；视图子集过滤。
 *   C-04 mutate：upsert 新增/去重；remove；setSpan 归一；setHidden；appendWidgetToView 去重；不改入参。
 *   C-05 读写往返：缺文件 → 空舱；坏 JSON → 空舱且原文件保留；save 后 load 一致。
 *   C-06 默认起步舱：5 视图 / 4 卡 / 1 航道；span 都在允许集。
 *   C-07 三语键：wb* 键 zh-CN / zh-TW / en 齐全；en 词条无中文。
 *   C-08 空盘首改以种子为底（种子卡不丢）。
 *   C-09/C-10 共享图标注册表契约 + 驾驶舱图标优先（第 216 轮）。
 *   C-11 视图增删（自定义视图）：upsertView / removeView（all 与最后一个不可删、专属卡随视图移除）。
 *   C-12 整舱模板：结构合法、套用生成视图+卡片+航道、同模板套两次不冲突、客户端镜像一致。
 *   C-13 卡片内容 / 航道日志 / applyAction 单一 reducer。
 *   C-14 十类卡全有渲染器与编辑表单；两处写入口都走 applyAction 无重复 switch。
 *   C-15 编辑内容等图标都在共享注册表；无航道绑定的 track 卡仍诚实占位。
 *   C-16 数据源注册表（第 218 轮）：studio 现采真实只读快照；失败不抛、诚实 ok:false；新源可注册。
 *   C-17 studio 源接线：种子内容卡 + 公众号运营模板接 studio；其它模板仍手动；两处 read 都带快照。
 *   C-18 客户端源卡契约：studio 只读、源脚注 + 详情抽屉、失败如实、航道状态胶囊、段控视图图标。
 *   C-19 关闭真隐藏：close() 去 is-open、未开时 display:none（不盖住输入框）。
 *   C-20 工作台场景化 + 拖拽排序（第 251 轮）：五视图非空、视图内顺序落盘、旧种子升级、拖拽/快速委托契约。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const cockpit = require("../hosts/shared/cockpit_store");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-"));
const dataRoot = path.join(tmp, "data");

/* C-01 归一化 */
const raw = {
  views: [{ id: "all", name: "总览", icon: "grid" }],
  widgets: [
    { id: "w1", type: "track", title: "A", span: 99, views: ["all", "all"], items: "x" },
    { id: "w2", type: "nope", title: "B", views: ["invest"] },
  ],
  tracks: [{ id: "t1", title: "T", status: "watching" }],
  retros: [],
};
const n = cockpit.normalizeCockpit(raw);
check(n.widgets[0].span === 6, "C-01 坏 span 归一为默认 6", n.widgets[0].span);
check(n.widgets[0].views.length === 1, "C-01 视图子集去重", n.widgets[0].views);
check(n.widgets[0].items.length === 0, "C-01 非数组 items 归一为空", n.widgets[0].items);
check(n.widgets[1].type === "link", "C-01 未知类型兜底为 link", n.widgets[1].type);
check(n.tracks[0].status === "watching", "C-01 航道状态保留");

/* C-02 校验 */
const good = cockpit.defaultSeed();
check(cockpit.validateCockpit(good).ok, "C-02 默认 seed 校验通过", cockpit.validateCockpit(good).errors);
const broken = { views: "x", widgets: [{ id: "x", span: 3 }], tracks: [], retros: [] };
const v = cockpit.validateCockpit(broken);
check(!v.ok && v.errors.includes("missing_views") && v.errors.includes("bad_span_x"), "C-02 缺视图/坏 span 报错", v.errors);

/* C-03 视图取卡 */
const c = cockpit.normalizeCockpit({
  views: [{ id: "all" }, { id: "track" }],
  widgets: [
    { id: "a", type: "decide", views: ["all"] },
    { id: "b", type: "track", views: ["track"] },
    { id: "c", type: "learn", views: ["all"], hidden: true },
  ],
});
check(cockpit.widgetsForView(c, "all").map((w) => w.id).join() === "a", "C-03 总览只见 a", cockpit.widgetsForView(c, "all").map((w) => w.id));
check(cockpit.widgetsForView(c, "track").map((w) => w.id).join() === "b", "C-03 追踪只见 b");
check(!cockpit.widgetsForView(c, "all").some((w) => w.id === "c"), "C-03 隐藏卡不进网格");

/* C-04 mutate 纯函数 */
const before = JSON.stringify(c);
let m = cockpit.upsertWidget(c, { id: "d", type: "metric", views: ["all"], span: 8 });
check(m.widgets.some((w) => w.id === "d"), "C-04 upsert 新增卡");
m = cockpit.upsertWidget(m, { id: "d", type: "metric", views: ["all"], span: 8 });
check(m.widgets.filter((w) => w.id === "d").length === 1, "C-04 upsert 同 id 去重");
m = cockpit.setSpan(m, "d", 3);
check(m.widgets.find((w) => w.id === "d").span === 6, "C-04 setSpan 坏值归一 6");
m = cockpit.setSpan(m, "d", 12);
check(m.widgets.find((w) => w.id === "d").span === 12, "C-04 setSpan 12 生效");
m = cockpit.setHidden(m, "d", true);
check(m.widgets.find((w) => w.id === "d").hidden === true, "C-04 setHidden 隐藏");
m = cockpit.appendWidgetToView(m, "b", "all");
check(m.widgets.find((w) => w.id === "b").views.includes("all"), "C-04 追加视图子集");
m = cockpit.appendWidgetToView(m, "b", "all");
check(m.widgets.find((w) => w.id === "b").views.filter((x) => x === "all").length === 1, "C-04 追加去重");
m = cockpit.removeWidget(m, "d");
check(!m.widgets.some((w) => w.id === "d"), "C-04 removeWidget 移除");
check(JSON.stringify(c) === before, "C-04 mutate 不改入参");

/* C-05 读写往返 */
check(cockpit.loadCockpit(dataRoot).widgets.length === 0, "C-05 缺文件回空舱");
fs.mkdirSync(path.join(dataRoot, "desktop"), { recursive: true });
fs.writeFileSync(path.join(dataRoot, "desktop", "cockpit.json"), "{ bad json");
const badLoad = cockpit.loadCockpit(dataRoot);
check(badLoad.widgets.length === 0, "C-05 坏 JSON 回空舱");
check(fs.existsSync(path.join(dataRoot, "desktop", "cockpit.json")), "C-05 坏文件保留不删");
const saved = cockpit.saveCockpit(dataRoot, good);
const reloaded = cockpit.loadCockpit(dataRoot);
check(JSON.stringify(saved) === JSON.stringify(reloaded), "C-05 save/load 往返一致");

/* C-06 默认起步舱（第 251 轮：五视图按场景配好 9 张卡 + 两条示例航道） */
const seed = cockpit.defaultSeed();
check(seed.views.length === 5, "C-06 五个视图", seed.views.length);
check(seed.widgets.length === 10, "C-06 十张场景起步卡（第 260 轮加 AI 热点卡 w-aihot）", seed.widgets.length);
check(seed.tracks.length === 2, "C-06 两条示例航道", seed.tracks.length);
check(seed.widgets.every((w) => cockpit.SPANS.includes(w.span)), "C-06 span 都在允许集");
const emptyViews = seed.views.filter((v) => cockpit.widgetsForView(seed, v.id).length === 0).map((v) => v.id);
check(emptyViews.length === 0, "C-06 五个视图都有场景卡片（投资不再空）", emptyViews.join(","));
check(seed.views.every((v) => Array.isArray(v.order) && v.order.join() === cockpit.widgetsForView(seed, v.id).map((w) => w.id).join()), "C-06 视图 order 与可见卡片一致");

/* C-08 空盘首改以种子为底：不丢种子卡（回归 215 真机复验发现的种子未落盘问题） */
let base = cockpit.defaultSeed();
base = cockpit.setSpan(base, "w-track", 8);
base = cockpit.upsertWidget(base, { id: "w-x", type: "link", views: ["all"], span: 4 });
check(base.widgets.length === 11, "C-08 种子卡保留 + 新增卡", base.widgets.map((w) => w.id));
check(base.widgets.find((w) => w.id === "w-track").span === 8, "C-08 改宽生效");

/* C-09 共享图标注册表（第 216 轮）：__arkIcon 可用；驾驶舱用到的图标都在册里 */
const ICONS_PATH = path.resolve(__dirname, "..", "hosts", "desktop", "features", "botark_icons.js");
const iconSandbox = { window: {} };
new Function("window", fs.readFileSync(ICONS_PATH, "utf8"))(iconSandbox.window);
const arkIcon = iconSandbox.window.__arkIcon;
const iconNames = iconSandbox.window.__arkIconNames || [];
check(typeof arkIcon === "function", "C-09 注册表导出 window.__arkIcon");
const svgSample = typeof arkIcon === "function" ? arkIcon("refresh", 16) : "";
check(svgSample.startsWith("<svg") && svgSample.includes('stroke="currentColor"') && svgSample.includes('aria-hidden="true"'), "C-09 __arkIcon 输出统一 svg 外壳");
const COCKPIT_JS = fs.readFileSync(path.resolve(__dirname, "..", "hosts", "desktop", "features", "cockpit.js"), "utf8");
const typeIconBlock = (COCKPIT_JS.match(/const TYPE_ICON = \{([\s\S]*?)\};/) || [])[1] || "";
const typeIconPairs = [...typeIconBlock.matchAll(/([a-z-]+)"?\s*:\s*"([a-z-]+)"/g)].map((m) => ({ type: m[1], icon: m[2] }));
const mappedTypes = typeIconPairs.map((p) => p.type);
const missingTypeIcons = cockpit.WIDGET_TYPES.filter((t) => !mappedTypes.includes(t));
check(missingTypeIcons.length === 0, "C-09 十类卡片都有图标映射", missingTypeIcons.join(","));
const unknownIcons = typeIconPairs.map((p) => p.icon).filter((n) => !iconNames.includes(n));
check(unknownIcons.length === 0, "C-09 类型图标都在注册表里", unknownIcons.join(","));
const directIconCalls = [...COCKPIT_JS.matchAll(/icon\("([a-z-]+)"/g)].map((m) => m[1]);
const unknownCalls = [...new Set(directIconCalls)].filter((n) => !iconNames.includes(n));
check(unknownCalls.length === 0, "C-09 直接调用的图标都在注册表里", unknownCalls.join(","));
check(COCKPIT_JS.indexOf("<svg") === -1, "C-09 cockpit.js 不内联 svg 字符串");

/* C-10 图标优先：顶栏动作走图标按钮（不再把 wbEditLayout/wbAddCard 当按钮文字） */
check(/iconButton\("plus",\s*17,\s*T\("wbAddCard"\)\)/.test(COCKPIT_JS), "C-10 加卡片为圆形图标按钮");
check(!COCKPIT_JS.includes('cp-icon-btn-primary'), "C-10 顶栏不再堆第二颗实心强调色按钮（一屏唯一主 CTA 留给「交给 Bot」/空态 CTA）");
check(/iconButton\(state\.editing \? "check" : "layout"/.test(COCKPIT_JS), "C-10 编辑布局为图标按钮（切换勾选态）");
check(COCKPIT_JS.indexOf('cp-btn-ghost') === -1, "C-10 无幽灵文字按钮类（危险确认用 cp-btn-danger）");

/* C-11 视图增删（第 217 轮：自定义视图）：新增/改名；all 与最后一个视图不可删；专属卡随视图移除、共享卡只摘子集；不改入参 */
let st = cockpit.defaultSeed();
const stBefore = JSON.stringify(st);
st = cockpit.upsertView(st, { id: "view-x", name: "自选研究", icon: "trend-up" });
check(st.views.some((v) => v.id === "view-x" && v.name === "自选研究" && v.icon === "trend-up"), "C-11 upsertView 新增自定义视图");
st = cockpit.upsertView(st, { id: "view-x", name: "改名后" });
check(st.views.find((v) => v.id === "view-x").name === "改名后" && st.views.find((v) => v.id === "view-x").icon === "trend-up", "C-11 upsertView 改名保留图标");
st = cockpit.upsertWidget(st, { id: "w-only-x", type: "link", views: ["view-x"], span: 6 });
st = cockpit.upsertWidget(st, { id: "w-shared-x", type: "link", views: ["view-x", "all"], span: 6 });
const removed = cockpit.removeView(st, "view-x");
check(!removed.views.some((v) => v.id === "view-x"), "C-11 removeView 移除视图");
check(!removed.widgets.some((w) => w.id === "w-only-x"), "C-11 只属于该视图的卡片随视图移除");
check(removed.widgets.find((w) => w.id === "w-shared-x").views.join() === "all", "C-11 共享卡片只摘掉该视图子集");
check(cockpit.removeView(st, "all").views.length === st.views.length, "C-11 总览 all 不可删");
const one = cockpit.normalizeCockpit({ views: [{ id: "all" }], widgets: [], tracks: [], retros: [] });
check(cockpit.removeView(one, "all").views.length === 1, "C-11 最后一个视图不可删");
check(JSON.stringify(st) !== JSON.stringify(removed), "C-11 mutate 不回写入参");
check(stBefore === JSON.stringify(cockpit.defaultSeed()), "C-11 defaultSeed 不受影响");

/* C-12 整舱模板（第 217 轮）：4 个模板结构合法；套用生成新视图 + 预设卡 + 预设航道；同模板套两次 id 不冲突；客户端镜像与 store 一致 */
check(cockpit.COCKPIT_TEMPLATES.length === 4, "C-12 四个整舱模板", cockpit.COCKPIT_TEMPLATES.length);
const badTpl = [];
for (const t of cockpit.COCKPIT_TEMPLATES) {
  if (!t.id || !t.icon) badTpl.push(t.id + ":id/icon");
  for (const w of t.widgets) {
    if (!cockpit.WIDGET_TYPES.includes(w.type)) badTpl.push(t.id + ":type:" + w.type);
    if (!cockpit.SPANS.includes(w.span)) badTpl.push(t.id + ":span:" + w.span);
  }
}
check(badTpl.length === 0, "C-12 模板卡片类型/占宽都合法", badTpl.join(","));
check(cockpit.applyTemplate(cockpit.defaultSeed(), "nope") === null, "C-12 未知模板返回 null");
const seedNow = cockpit.defaultSeed();
const hot1 = cockpit.applyTemplate(seedNow, "hot");
check(hot1 && hot1.viewId === "view-hot-1" && hot1.trackId === "track-hot-1", "C-12 套用热点追踪模板生成视图与航道", hot1 && hot1.viewId);
check(hot1.cockpit.views.find((v) => v.id === hot1.viewId).template === "hot", "C-12 新视图带 template 标记");
const hotWidgets = hot1.cockpit.widgets.filter((w) => w.views.includes(hot1.viewId));
check(hotWidgets.length === 3 && hotWidgets.some((w) => w.type === "heat") && hotWidgets.some((w) => w.type === "timeline" && w.trackId === hot1.trackId), "C-12 模板卡片进新视图且 timeline 绑定航道");
check(hot1.cockpit.tracks.find((t) => t.id === hot1.trackId).milestones.length === 4, "C-12 模板航道带里程碑");
check(cockpit.validateCockpit(hot1.cockpit).ok, "C-12 套用后整舱校验通过", cockpit.validateCockpit(hot1.cockpit).errors);
const hot2 = cockpit.applyTemplate(hot1.cockpit, "hot");
check(hot2.viewId === "view-hot-2" && hot2.trackId === "track-hot-2" && hot2.cockpit.views.length === hot1.cockpit.views.length + 1, "C-12 同模板套两次 id 递增不冲突", hot2.viewId);
check(new Set(hot2.cockpit.widgets.map((w) => w.id)).size === hot2.cockpit.widgets.length, "C-12 套用两次后卡片 id 不重复");
check(seedNow.widgets.length === 10 && seedNow.views.length === 5, "C-12 applyTemplate 不改入参");
const tplBlock = (COCKPIT_JS.match(/const COCKPIT_TPL = \[([\s\S]*?)\];/) || [])[1] || "";
const clientTplIds = [...tplBlock.matchAll(/id:\s*"([a-z-]+)"/g)].map((m) => m[1]).sort().join();
check(clientTplIds === cockpit.COCKPIT_TEMPLATES.map((t) => t.id).sort().join(), "C-12 客户端整舱模板镜像与 store 一致", clientTplIds);

/* C-13 卡片内容 / 航道进展 / applyAction 单一 reducer（第 217 轮） */
let wc = cockpit.defaultSeed();
wc = cockpit.setWidgetItems(wc, "w-learn", [{ text: "一句话经验", tags: ["增长", "选题"] }]);
check(wc.widgets.find((w) => w.id === "w-learn").items.length === 1, "C-13 setWidgetItems 写入");
wc = cockpit.setWidgetTiles(wc, "w-metric", [{ value: "12", label: "篇" }]);
check(wc.widgets.find((w) => w.id === "w-metric").tiles[0].value === "12", "C-13 setWidgetTiles 写入");
wc = cockpit.setTrackLogs(wc, "track-ai-embodied", [{ at: "今天", text: "观察" }, { at: "", text: "" }]);
check(wc.tracks[0].logs.length === 1, "C-13 setTrackLogs 过滤空行");
wc = cockpit.appendTrackLog(wc, "track-ai-embodied", { at: "明天", text: "复核" });
check(wc.tracks[0].logs.length === 2 && wc.tracks[0].logs[1].text === "复核", "C-13 appendTrackLog 追加");
check(cockpit.appendTrackLog(wc, "track-ai-embodied", {}).tracks[0].logs.length === 2, "C-13 appendTrackLog 空日志不追加");
wc = cockpit.setTrackStatus(wc, "track-ai-embodied", "watching");
check(wc.tracks[0].status === "watching", "C-13 setTrackStatus 合法状态生效");
check(cockpit.setTrackStatus(wc, "track-ai-embodied", "bogus").tracks[0].status === "watching", "C-13 setTrackStatus 非法状态被忽略");
const ua = cockpit.applyAction(cockpit.defaultSeed(), { op: "setSpan", id: "w-track", span: 8 });
check(ua.ok && ua.cockpit.widgets.find((w) => w.id === "w-track").span === 8, "C-13 applyAction 分发 setSpan");
const uv = cockpit.applyAction(cockpit.defaultSeed(), { op: "upsertView", view: { name: "新视图" } });
check(uv.ok && uv.viewId === "view-custom-6" && uv.cockpit.views.some((v) => v.id === "view-custom-6"), "C-13 applyAction upsertView 生成 id 并回传", uv.viewId);
const at = cockpit.applyAction(cockpit.defaultSeed(), { op: "applyTemplate", templateId: "stock" });
check(at.ok && at.viewId === "view-stock-1", "C-13 applyAction applyTemplate 回传 viewId");
const unk = cockpit.applyAction(cockpit.defaultSeed(), { op: "bogus" });
check(!unk.ok && unk.error === "unknown_action", "C-13 applyAction 未知 op 报错");
const unt = cockpit.applyAction(cockpit.defaultSeed(), { op: "applyTemplate", templateId: "nope" });
check(!unt.ok && unt.error === "unknown_template", "C-13 applyAction 未知模板报错");

/* C-14 十类卡全部有渲染器与编辑器（不再有「下一阶段接入」占位类型）；写入口已收敛到 applyAction */
const REND_BLOCK = (COCKPIT_JS.match(/const RENDERERS = \{([\s\S]*?)\};/) || [])[1] || "";
const EDIT_BLOCK = (COCKPIT_JS.match(/const EDITORS = \{([\s\S]*?)\n  \};/) || [])[1] || "";
const noRender = cockpit.WIDGET_TYPES.filter((t) => !REND_BLOCK.includes(t));
const noEdit = cockpit.WIDGET_TYPES.filter((t) => !EDIT_BLOCK.includes(t));
check(noRender.length === 0, "C-14 十类卡都有渲染适配器", noRender.join(","));
check(noEdit.length === 0, "C-14 十类卡都有编辑表单", noEdit.join(","));
const IPC_JS = fs.readFileSync(path.resolve(__dirname, "..", "hosts", "desktop", "ipc", "cockpit.js"), "utf8");
const METH_JS = fs.readFileSync(path.resolve(__dirname, "..", "hosts", "shared", "cockpit_methods.js"), "utf8");
check(IPC_JS.includes("applyAction") && !/switch\s*\(\s*op\s*\)/.test(IPC_JS), "C-14 桌面 IPC 走 applyAction 且无重复 switch");
check(METH_JS.includes("applyAction") && !/switch\s*\(\s*op\s*\)/.test(METH_JS), "C-14 运行时方法走 applyAction 且无重复 switch");

check(/field\.op \|\| target\.ed\.op/.test(COCKPIT_JS), "C-14 单字段编辑器沿用 editor 级 op（回归：field.op 缺失导致保存无效）");

/* C-15 模板与内容快捷编辑的图标/新图标都在共享注册表里（扩展不越界） */
const editIcons = [...COCKPIT_JS.matchAll(/iconButton\("([a-z-]+)"/g)].map((m) => m[1]);
check([...new Set(editIcons)].every((n) => iconNames.includes(n)), "C-15 所有 iconButton 图标都在注册表里", editIcons.join(","));
check(COCKPIT_JS.includes('iconButton("pencil"'), "C-15 编辑内容为铅笔图标按钮");
check(COCKPIT_JS.indexOf("wbPlaceholder") !== -1, "C-15 无航道绑定的 track 卡仍诚实占位");

/* C-16 数据源注册表（第 218 轮）：studio 现采真实只读快照；失败不抛；新源可注册不改壳 */
const cockpitSources = require("../hosts/shared/cockpit_sources");
check(cockpitSources.listSources().includes("studio"), "C-16 注册表内置 studio 源", cockpitSources.listSources().join(","));
const emptySrcRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-src-"));
const stSrc = cockpitSources.collectAll(emptySrcRoot, ["studio"]).studio || {};
check(stSrc.ok === true && stSrc.state === "ok" && typeof stSrc.updatedAt === "string", "C-16 空数据根 studio 也诚实 ok（0 篇，不是失败）", stSrc.state);
check(Array.isArray(stSrc.data.need_you) && stSrc.data.need_you.length === 0 && stSrc.data.counts.need_you === 0, "C-16 空数据根读数全 0 / 空列表");
check(typeof stSrc.data.counts.machine_ready === "number" && Array.isArray(stSrc.data.funnel.steps) && typeof stSrc.data.counts.published_week === "number", "C-16 studio 快照含 counts 与 funnel.steps");
const badSrc = cockpitSources.collectAll(null, ["studio"]).studio || {};
check(badSrc.ok === false && badSrc.state === "fail" && /dataRoot/.test(String(badSrc.error)), "C-16 采集失败如实 ok:false + error（不抛）", badSrc.error);
check(cockpitSources.registerSource("fake", { collect: () => ({ ok: true, state: "ok", updatedAt: "2026-12-19T00:00:00Z", data: { x: 1 } }) }) === true, "C-16 registerSource 可注册新源（扩展不改壳）");
const fakeAll = cockpitSources.collectAll(null, ["fake", "nope"]);
check(fakeAll.fake && fakeAll.fake.ok && fakeAll.fake.data.x === 1 && !("nope" in fakeAll), "C-16 collectAll 只采已注册源、未知跳过");
cockpitSources.registerSource("bad", { collect: () => { throw new Error("boom"); } });
check(cockpitSources.collectAll(null, ["bad"]).bad.ok === false, "C-16 采集抛异常被接住成 fail");
check(cockpitSources.registerSource("", { collect: () => ({}) }) === false, "C-16 空 kind / 无 collect 注册被拒");

/* C-17 studio 源接线：种子内容卡 + 公众号运营模板接 studio；其它模板仍手动；两处 read 都带快照 */
const seedSrc = cockpit.defaultSeed();
const seedW = (id) => seedSrc.widgets.find((w) => w.id === id);
check(seedW("w-metric").source.kind === "studio" && seedW("w-decide").source.kind === "studio", "C-17 种子内容卡（指标/待拍板）接 studio 源");
check(seedW("w-track").source.kind === "manual" && seedW("w-learn").source.kind === "manual", "C-17 种子工作卡仍为手动记录");
const wchatTpl = cockpit.applyTemplate(cockpit.defaultSeed(), "wechat");
const wchatW = wchatTpl.cockpit.widgets.filter((w) => w.views.includes(wchatTpl.viewId));
check(wchatW.length === 3 && wchatW.every((w) => w.source.kind === "studio"), "C-17 公众号运营模板三张卡都接 studio 源", wchatW.map((w) => w.source.kind).join());
const stockTpl = cockpit.applyTemplate(cockpit.defaultSeed(), "stock");
check(stockTpl.cockpit.widgets.filter((w) => w.views.includes(stockTpl.viewId)).every((w) => w.source.kind === "manual"), "C-17 股票复盘模板仍手动源");
check(cockpit.WIDGET_SOURCE_KINDS.includes("studio") && cockpit.WIDGET_SOURCE_KINDS.includes("registry"), "C-17 卡片源种类声明在册");
check(IPC_JS.includes("collectAll") && METH_JS.includes("collectAll"), "C-17 桌面 IPC 与运行时 read 都带数据源快照（同一 collectAll）");
check(/return \{ ok: true, cockpit: c, seeded, upgraded, sources \};/.test(IPC_JS) && /return \{ ok: true, cockpit: c, seeded, upgraded, sources \};/.test(METH_JS), "C-17 两处 read 都回传 sources 字段（并回 upgraded）");
check(seedW("w-ops").source.kind === "studio" && seedW("w-sources").source.kind === "registry", "C-17 种子运营漏斗接 studio、数据源卡接 registry");
check(seedW("w-aihot").type === "heat" && seedW("w-aihot").source.kind === "hot" && seedW("w-aihot").views.join() === "all,content", "C-17 第 288 轮：AI 热点卡在总览 + 内容都出（heat / hot 源）");
check(cockpit.WIDGET_SOURCE_KINDS.includes("hot") && cockpitSources.listSources().includes("hot"), "C-17 第 260 轮：卡片源与采集注册表都声明 hot");

/* C-18 客户端源卡契约（第 218 轮）：studio 只读 / 源脚注 + 详情抽屉 / 失败如实 / 航道状态胶囊 / 段控视图图标 */
const CSS_JS = fs.readFileSync(path.resolve(__dirname, "..", "hosts", "desktop", "features", "cockpit.css"), "utf8");
check(/const STUDIO_TYPES = \["metric", "ops-funnel", "decide"\];/.test(COCKPIT_JS), "C-18 客户端声明可吃 studio 源的卡种");
check(COCKPIT_JS.includes("state.sources = r.sources"), "C-18 load 收数据源快照");
check(COCKPIT_JS.includes("function renderSourceFoot") && COCKPIT_JS.includes('kind: "detail"'), "C-18 源卡脚注 + 数据源详情抽屉");
check(COCKPIT_JS.includes('if (srcKind(w) !== "manual") return null;'), "C-18 源卡只读（不给手动编辑入口）");
check(COCKPIT_JS.includes("cp-src-err") && COCKPIT_JS.includes("T(\"wbSrcFail\")"), "C-18 源失败如实显示不冒充空态");
check(/ST_ORDER = \["active", "watching", "decided", "paused"\]/.test(COCKPIT_JS) && COCKPIT_JS.includes('op: "setTrackStatus"'), "C-18 航道状态胶囊接 setTrackStatus，四档顺序与 store 一致");
check(COCKPIT_JS.includes("cp-status-pill") && CSS_JS.includes(".cp-status-pill.is-watching .cp-status-dot"), "C-18 航道状态胶囊样式在册");
check(COCKPIT_JS.includes("cp-seg-ic") && COCKPIT_JS.includes('icon(v.icon || "layout-grid", 14)'), "C-18 段控标签带视图图标");
check(COCKPIT_JS.includes('source: "registry"') && CSS_JS.includes(".cp-src-foot") && CSS_JS.includes(".cp-det-row"), "C-18 数据源健康卡走注册表读数 + 脚注/详情样式在册");

/* C-19 关闭必须真隐藏（第 218 轮门禁回修）：close() 移掉 is-open，未开时外壳 display:none，不遮输入框 */
check(/function open\(\) \{\s*const shell = ensureShell\(\);\s*shell\.classList\.add\("is-open"\)/.test(COCKPIT_JS), "C-19 open() 给外壳加 is-open");
check(COCKPIT_JS.includes('const shell = document.getElementById("cockpit-modal");') && /if \(shell\) shell\.classList\.remove\("is-open"(?:, "is-editing")?\);/.test(COCKPIT_JS), "C-19 close() 去掉外壳 is-open（不再只删 body 类）");
check(/#cockpit-modal\.cockpit-inline:not\(\.is-open\)\s*\{\s*display:\s*none;/.test(CSS_JS), "C-19 未开时 #cockpit-modal display:none，不拦截输入框点击");

/* C-20 工作台场景化 + 拖拽排序（第 251 轮）：store 纯函数 + 旧种子升级 + 客户端契约 */
let ord = cockpit.defaultSeed();
ord = cockpit.applyAction(ord, { op: "setViewOrder", viewId: "all", order: ["w-learn", "w-track"] });
check(ord.ok, "C-20 applyAction setViewOrder 成功");
const ordAll = cockpit.widgetsForView(ord.cockpit, "all").map((w) => w.id);
check(ordAll[0] === "w-learn" && ordAll[1] === "w-track" && ordAll.length === 8, "C-20 拖拽顺序生效，漏掉的卡片追加在后", ordAll.join(","));
const ordBad = cockpit.setViewOrder(cockpit.defaultSeed(), "all", ["w-nope", "w-learn", "w-learn"]);
const ordBadIds = cockpit.widgetsForView(ordBad, "all").map((w) => w.id);
check(ordBadIds[0] === "w-learn" && ordBadIds.length === 8 && new Set(ordBadIds).size === 8, "C-20 未知/重复 id 被忽略", ordBadIds.join(","));
check(JSON.stringify(cockpit.widgetsForView(cockpit.defaultSeed(), "invest").map((w) => w.id)) === JSON.stringify(cockpit.defaultSeed().views[1].order), "C-20 默认投资视图按场景顺序");
const ordUnknownView = cockpit.setViewOrder(cockpit.defaultSeed(), "nope", ["w-learn"]);
check(JSON.stringify(ordUnknownView) === JSON.stringify(cockpit.defaultSeed()), "C-20 未知视图排序不改数据");
const tplOrd = cockpit.applyTemplate(cockpit.defaultSeed(), "wechat");
const tplOrdView = tplOrd.cockpit.views.find((v) => v.id === tplOrd.viewId);
check(tplOrdView.order.length === 3 && tplOrdView.order.join() === tplOrd.cockpit.widgets.filter((w) => w.views.includes(tplOrd.viewId)).map((w) => w.id).join(), "C-20 套用模板时视图 order 写好");

/* 旧版默认种子自动升级（第 251 轮）；用户自定义过的数据不动 */
const legacy = {
  version: 1,
  views: [
    { id: "all", name: "总览", icon: "layout-grid" },
    { id: "invest", name: "投资", icon: "trend-up" },
    { id: "content", name: "内容", icon: "file-text" },
    { id: "track", name: "追踪", icon: "target" },
    { id: "learn", name: "经验", icon: "book" },
  ],
  widgets: [
    { id: "w-decide", type: "decide", span: 6, title: "", views: ["all", "content"], trackId: null, source: { kind: "studio" }, hidden: false, items: [], tiles: [] },
    { id: "w-track", type: "track", span: 6, title: "", views: ["all", "track"], trackId: "track-ai-embodied", source: { kind: "manual" }, hidden: false, items: [], tiles: [] },
    { id: "w-metric", type: "metric", span: 6, title: "", views: ["all", "content"], trackId: null, source: { kind: "studio" }, hidden: false, items: [], tiles: [] },
    { id: "w-learn", type: "learn", span: 6, title: "", views: ["all", "learn"], trackId: null, source: { kind: "manual" }, hidden: false, items: [], tiles: [] },
  ],
  tracks: [{ id: "track-ai-embodied", title: "AI 热点追踪", goal: "g", status: "active", milestones: [], logs: [], next_check: null, budget: "" }],
  retros: [],
};
check(cockpit.isLegacySeed(legacy) === true, "C-20 能识别旧版默认种子");
check(cockpit.isLegacySeed(cockpit.defaultSeed()) === false, "C-20 新版种子不误判为旧种子");
const legacyRoot = path.join(tmp, "legacy");
fs.mkdirSync(path.join(legacyRoot, "desktop"), { recursive: true });
fs.writeFileSync(path.join(legacyRoot, "desktop", "cockpit.json"), JSON.stringify(legacy));
const upgraded = cockpit.loadOrSeed(legacyRoot);
check(upgraded.upgraded === true && upgraded.cockpit.widgets.length === 10 && upgraded.cockpit.tracks.length === 2, "C-20 旧种子首次读取升级为场景种子（第 260 轮：10 卡含 AI 热点）");
const customRoot = path.join(tmp, "custom");
const customCockpit = Object.assign({}, legacy, { views: legacy.views.concat([{ id: "view-mine", name: "我的", icon: "target" }]) });
fs.mkdirSync(path.join(customRoot, "desktop"), { recursive: true });
fs.writeFileSync(path.join(customRoot, "desktop", "cockpit.json"), JSON.stringify(customCockpit));
const kept = cockpit.loadOrSeed(customRoot);
check(kept.upgraded === false && kept.cockpit.views.length === 6 && kept.cockpit.widgets.length === 4, "C-20 用户自定义过的舱不覆盖");
check(IPC_JS.includes("loadOrSeed") && METH_JS.includes("loadOrSeed") && IPC_JS.includes("cockpit.saveCockpit(dataRoot, c)") && METH_JS.includes("cockpit.saveCockpit(dataRoot, c)"), "C-20 两处 read 升级后落盘并共用 loadOrSeed");

/* 客户端契约：拖拽手柄 / 落盘动作 / 编辑态前移后移 / 视图改名 / 一句话交给 Bot */
check(iconNames.includes("grip"), "C-20 共享图标注册表含 grip");
check(/iconButton\("grip",\s*14,\s*T\("wbDragCard"\),\s*"cp-drag-handle"\)/.test(COCKPIT_JS), "C-20 卡片头部有拖拽手柄");
check(COCKPIT_JS.includes('op: "setViewOrder"') && COCKPIT_JS.includes('addEventListener("dragstart"') && COCKPIT_JS.includes('addEventListener("drop"'), "C-20 拖拽事件调 setViewOrder 落盘");
check(COCKPIT_JS.includes("cp-card.drop-before") || CSS_JS.includes(".cp-card.drop-before"), "C-20 拖拽落点指示样式在册");
check(COCKPIT_JS.includes('T("wbMovePrev")') && COCKPIT_JS.includes('T("wbMoveNext")') && COCKPIT_JS.includes("moveCard(w, -1)"), "C-20 编辑态有前移/后移按钮（键盘/点击可达排序）");
check(COCKPIT_JS.includes('wbEditView') && COCKPIT_JS.includes("cp-seg-rename") && COCKPIT_JS.includes("const editId = state.drawer"), "C-20 编辑态可重命名视图");
check(COCKPIT_JS.includes("function renderQuickBar") && COCKPIT_JS.includes("function handToBot") && COCKPIT_JS.includes("cp-quick") && COCKPIT_JS.includes("T(\"wbQuickSend\")"), "C-20 工作台有「一句话交给 Bot」快速委托");
check(CSS_JS.includes(".cp-quick") && CSS_JS.includes(".cp-drag-handle") && CSS_JS.includes("#cockpit-modal.is-editing .cp-card"), "C-20 快速委托 / 拖拽 / 编辑态样式在册");
check(COCKPIT_JS.includes("(track && track.title) || w.title"), "C-20 航道卡标题用航道名（两张航道卡不同名）");

/* C-21 工作台全面优化（第 269 轮）：修复 studioModel 残留分支导致整屏 0 卡；布局/安全/可访问性契约 */
const studioFnSrc = (COCKPIT_JS.match(/function studioModel\(w\) \{[\s\S]*?\n  \}\n/) || [""])[0];
check(studioFnSrc.length > 0, "C-21 能定位 studioModel 函数源码", studioFnSrc.length);
check(!/\bif \(kind === "hot"\)/.test(studioFnSrc) && !/\brows\.push\(/.test(studioFnSrc), "C-21 studioModel 不再引用未定义的 kind/rows（曾导致真机 pageerror 0 卡）");
check(/if \(w\.type === "metric"\)/.test(studioFnSrc) && /if \(w\.type === "ops-funnel"\)/.test(studioFnSrc) && /if \(w\.type === "decide"\)/.test(studioFnSrc), "C-21 studioModel 三种内容卡映射都在");
check(/\.cp-body \{[\s\S]*?max-width:\s*1080px;/.test(CSS_JS) && /\.cp-body \{[\s\S]*?margin:\s*0 auto;/.test(CSS_JS), "C-21 工作台内容列按 Sand 规范居中 max-width 1080");
check(/gap:\s*10px;/.test((CSS_JS.match(/\.cp-grid \{[\s\S]*?\}/) || [""])[0]), "C-21 卡片网格间距 10px");
check(COCKPIT_JS.includes("function switchView") && COCKPIT_JS.includes("body.scrollTop = 0"), "C-21 切视图回到内容顶部");
check(COCKPIT_JS.includes('kind: "confirmDelView"') && COCKPIT_JS.includes("function renderDelViewDrawer") && CSS_JS.includes(".cp-btn-danger"), "C-21 删除视图先弹抽屉二次确认（危险动作有 danger 样式）");
check(COCKPIT_JS.includes("ev.isComposing"), "C-21 快速委托回车发送避开中文输入法组字");
check(COCKPIT_JS.includes('T("wbSrcFailHint")') && !COCKPIT_JS.includes('T("wbSrcFail") + (e && e.error'), "C-21 数据源失败文案说人话，不在卡片里甩原始 error/路径");
check(/\.cp-quick-input:focus \{[\s\S]*?box-shadow: 0 0 0 3px/.test(CSS_JS), "C-21 快速委托输入框聚焦有 accent 环");
check(/width:\s*300px;/.test((CSS_JS.match(/\.cp-drawer \{[\s\S]*?\}/) || [""])[0]), "C-21 右侧抽屉 300px（与 Sand 壳一致）");

/* C-07 三语键 */
const I18N = path.resolve(__dirname, "..", "hosts", "desktop", "i18n_dict.js");
const sandbox = { window: {} };
new Function("window", fs.readFileSync(I18N, "utf8"))(sandbox.window);
const dict = sandbox.window.__bitbotI18nDict || {};
const WB_KEYS = [
  "wbTitle", "wbGreeting", "wbGreetingSub", "wbCapsuleTracks", "wbCapsuleDecide", "wbCapsuleLearn",
  "wbViewAll", "wbViewInvest", "wbViewContent", "wbViewTrack", "wbViewLearn",
  "wbEditLayout", "wbEditDone", "wbAddCard", "wbSpan", "wbSpanNext", "wbHideCard",
  "wbEmptyTitle", "wbEmptyDesc", "wbEmptyCta", "wbPlaceholder",
  "wbTrackGoal", "wbTrackNextCheck", "wbTrackBudget", "wbNoLogs", "wbDecideEmpty", "wbLearnEmpty",
  "wbTplTrack", "wbTplMetric", "wbTplTimeline", "wbTplWatchlist", "wbTplHeat", "wbTplAihot", "wbTplOpsFunnel",
  "wbTplDecide", "wbTplLearn", "wbTplSources", "wbTplLink",
  "wbTplSectionCockpit", "wbTplSectionCards",
  "wbCockpitStock", "wbCockpitStockDesc", "wbCockpitHot", "wbCockpitHotDesc",
  "wbCockpitWechat", "wbCockpitWechatDesc", "wbCockpitStudy", "wbCockpitStudyDesc",
  "wbNewView", "wbViewNamePh", "wbViewIcon", "wbCreateView", "wbDelView",
  "wbEditContent", "wbEditSave", "wbEditCancel", "wbSaveFail",
  "wbPhDecide", "wbPhLearn", "wbPhWatchlist", "wbPhHeat", "wbPhSources", "wbPhLink",
  "wbPhMetric", "wbPhOpsTiles", "wbPhOpsSteps", "wbPhTimeline", "wbPhTrackLogs",
  "wbEmptyMetric", "wbEmptyWatchlist", "wbEmptyHeat", "wbEmptyOps", "wbEmptySources", "wbEmptyLinks", "wbEmptyTimeline",
  "wbDisclaimer", "wbSrcOk", "wbSrcWarn", "wbSrcFail", "wbStepDone", "wbStepNow", "wbStepTodo",
  "wbSrcManual", "wbSrcStudio", "wbSrcHot", "wbSrcRegistry", "wbSrcDetail", "wbSourceDetail", "wbDetailEmpty", "wbRegistryEmpty",
  "wbHotEmpty", "wbHotHeat", "wbHotSources", "wbHotTrendNew", "wbHotTrendUp", "wbHotTrendDown", "wbHotTrendFlat",
  "wbHotAddTopic", "wbHotAdded", "wbHotAddDup", "wbHotAddFail",
  "wbHotDigestTitle", "wbHotDigestAsOf", "wbHotDigestLead", "wbHotDigestNew", "wbHotDigestUp", "wbHotDigestDown", "wbHotDigestNote",
  "wbStudioDecidePill", "wbStudioTileDraftBox", "wbStudioTileReady", "wbStudioTilePublished", "wbStudioTileReads",
  "wbStudioTilePool", "wbStudioFunnel",
  "wbTrackStatus", "wbStActive", "wbStWatching", "wbStDecided", "wbStPaused",
  "wbEditView", "wbDragCard", "wbMovePrev", "wbMoveNext",
  "wbQuickTitle", "wbQuickPh", "wbQuickSend", "wbQuickTrack", "wbQuickReview", "wbQuickHot", "wbQuickLearn",
  "wbDelViewConfirmDesc", "wbDelViewConfirmBtn", "wbSrcFailHint",
];
const CJK = /[一-鿿]/;
let keysMissing = [];
for (const loc of ["zh-CN", "zh-TW", "en"]) {
  for (const k of WB_KEYS) {
    if (!dict[loc] || !(k in dict[loc])) keysMissing.push(loc + ":" + k);
  }
}
check(keysMissing.length === 0, "C-07 wb* 三语齐全", keysMissing.join(","));
const enCjk = WB_KEYS.filter((k) => dict.en && CJK.test(String(dict.en[k] || "")));
check(enCjk.length === 0, "C-07 en 词条无中文", enCjk.join(","));

/* C-22 顶栏拖动带（第 273 轮）：驾驶舱/内容工作台盖在 #v16-chat-head 的 54px drag 区上，
   必须在 ui_ref_shell.css 覆盖层 no-drag 名单里登记；顶栏可点控件显式 no-drag。 */
const REF_SHELL = fs.readFileSync(path.resolve(__dirname, "..", "hosts", "desktop", "ui_ref_shell.css"), "utf8");
const nodragList = (REF_SHELL.match(/:is\(([^)]*)\)\s*\{\s*-webkit-app-region:\s*no-drag;/g) || []).join("\n");
check(/#cockpit-modal/.test(nodragList), "C-22 驾驶舱 #cockpit-modal 已登记覆盖层 no-drag 名单", nodragList);
check(/#studio-modal/.test(nodragList), "C-22 内容工作台 #studio-modal 已登记覆盖层 no-drag 名单", nodragList);
check(/#cockpit-modal\.cockpit-inline \.cp-topbar \{\s*-webkit-app-region:\s*drag;/.test(CSS_JS), "C-22 驾驶舱顶栏空白区保留拖窗落点（drag）");
check(/#cockpit-modal\.cockpit-inline \.cp-topbar :is\([^)]*button[^)]*\)\s*\{\s*-webkit-app-region:\s*no-drag;/.test(CSS_JS), "C-22 驾驶舱顶栏页签/按钮显式 no-drag");
const INDEX_HTML = fs.readFileSync(path.resolve(__dirname, "..", "hosts", "desktop", "index.html"), "utf8");
check(INDEX_HTML.includes("./ui_ref_shell.css?v=20261212u"), "C-22 index.html 引用了新版 ui_ref_shell.css");
check(INDEX_HTML.includes("./features/cockpit.css?v=20261231c"), "C-22 index.html 引用了新版 cockpit.css");

/* C-23 第 285 轮：AI 热点卡加回入口——「加卡片」抽屉里独立「AI 热点」模板绑 hot 源（手动「热点追踪」仍 manual），
   只在当前视图追加一张卡，不动用户已排好的其它卡；hot 源 heat 卡标题走 wbTplAihot。 */
check(COCKPIT_JS.includes('{ type: "heat", key: "wbTplAihot", source: "hot" }'), "C-23 模板表有 AI 热点（heat + hot 源）");
check(COCKPIT_JS.includes('add.addEventListener("click", () => addTemplate(tpl));'), "C-23 抽屉模板行把整条模板传给 addTemplate");
check(COCKPIT_JS.includes('def.source === "registry" || def.source === "hot"') && COCKPIT_JS.includes("source: { kind },"), "C-23 addTemplate 按模板落 registry/hot 源");
check(COCKPIT_JS.includes('views: [state.view],') && COCKPIT_JS.includes('const id = "w-" + type + "-" + Date.now().toString(36);'), "C-23 加卡只进当前视图、新 id 不覆盖既有卡");
check(COCKPIT_JS.includes('srcKind(w) === "hot" && w.type === "heat" ? T("wbTplAihot")'), "C-23 hot 源 heat 卡标题走 wbTplAihot");

/* C-23 行为：从 cockpit.js 抽出 addTemplate 真跑——AI 热点模板落 hot 源、只进当前视图；旧字符串调用与 registry 模板不退化。 */
function extractFnC23(src, name) {
  const start = src.indexOf("function " + name + "(");
  if (start < 0) return "";
  let i = src.indexOf("{", start);
  let depth = 0;
  let inStr = "";
  for (; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (c === "\\") { i++; continue; }
      if (c === inStr) inStr = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { inStr = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return "";
}
const addTplSrc = extractFnC23(COCKPIT_JS, "addTemplate");
check(addTplSrc.length > 100, "C-23 能从 cockpit.js 抽出 addTemplate 函数体");
const tplsC23 = [
  { type: "heat", key: "wbTplHeat" },
  { type: "heat", key: "wbTplAihot", source: "hot" },
  { type: "sources", key: "wbTplSources", source: "registry" },
  { type: "link", key: "wbTplLink" },
];
let addTpl = null;
try {
  addTpl = new Function("TEMPLATES", "saveAction", "state", addTplSrc + "\nreturn addTemplate;")(tplsC23, (a) => callsC23.push(a), { view: "content" });
} catch (err) {
  check(false, "C-23 addTemplate 可在沙箱里求值", err && err.message);
}
var callsC23 = [];
if (typeof addTpl === "function") {
  ok("C-23 addTemplate 可在沙箱里求值");
  addTpl(tplsC23[1]);
  const a = callsC23[0] || {};
  const w = a.widget || {};
  check(a.op === "upsertWidget" && w.type === "heat" && w.source && w.source.kind === "hot", "C-23 点「AI 热点」模板 → heat 卡绑 hot 源", JSON.stringify(a));
  check(Array.isArray(w.views) && w.views.length === 1 && w.views[0] === "content" && /^w-heat-/.test(String(w.id)), "C-23 新卡只进当前视图，id 新起不覆盖既有卡", JSON.stringify(w));
  addTpl("link");
  const b = callsC23[1] || {};
  check(b.widget && b.widget.source && b.widget.source.kind === "manual" && b.widget.type === "link", "C-23 旧字符串调用（link）仍落 manual 源", JSON.stringify(b));
  addTpl(tplsC23[2]);
  const c = callsC23[2] || {};
  check(c.widget && c.widget.source && c.widget.source.kind === "registry", "C-23 数据源健康模板仍落 registry 源", JSON.stringify(c));
  addTpl(tplsC23[0]);
  const d = callsC23[3] || {};
  check(d.widget && d.widget.source && d.widget.source.kind === "manual", "C-23 手动「热点追踪」模板仍是 manual 源（不偷绑 hot）", JSON.stringify(d));
}

/* C-24（第 289 轮）：首次进入项目默认落地就是工作台（首页）——只自动落一次，之后重启不强拉。 */
const homeBlock = COCKPIT_JS.slice(COCKPIT_JS.indexOf("const HOME_SEEN_KEY"), COCKPIT_JS.indexOf("window.__bbCockpit = { open, close"));
check(homeBlock.length > 200 && !homeBlock.includes("window.__bbCockpit"), "C-24 能从 cockpit.js 抽出首次落地代码块");
check(COCKPIT_JS.includes('const HOME_SEEN_KEY = "bb.home.workbench.v1"'), "C-24 localStorage 记首次落地标记键");
check(COCKPIT_JS.includes('typeof window.bitbot.cockpitRead === "function"'), "C-24 等 preload 桥 cockpitRead 就绪再开");
function runHomeC24(store) {
  let opened = 0;
  const fakeLs = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
  };
  const doc = { readyState: "complete", getElementById: (id) => (id === "agents" || id === "main" ? {} : null) };
  const win = { bitbot: { cockpitRead: () => {} } };
  const fn = new Function("localStorage", "document", "window", "state", "open", "setTimeout", homeBlock
    + "\nreturn { scheduleLandHome };");
  const api = fn(fakeLs, doc, win, { open: false }, () => { opened += 1; }, (cb) => cb());
  api.scheduleLandHome();
  return opened;
}
try {
  const storeA = {};
  check(runHomeC24(storeA) === 1 && storeA["bb.home.workbench.v1"] === "1", "C-24 首次进入自动打开工作台一次并落标记", JSON.stringify(storeA));
  check(runHomeC24(storeA) === 0, "C-24 已落过标记后重启不再强拉工作台");
} catch (err) {
  check(false, "C-24 首次落地代码可在沙箱里求值", err && err.message);
}
check(/if \(document\.readyState === "loading"\) document\.addEventListener\("DOMContentLoaded", scheduleLandHome\);\s*else scheduleLandHome\(\);/.test(COCKPIT_JS), "C-24 模块加载/就绪时挂上首次落地");
check(COCKPIT_JS.includes("window.bitbot.bootEnv && window.bitbot.bootEnv.skipHomeLanding"), "C-24 门禁/e2e 可用 skipHomeLanding 跳过自动落地");
check(fs.readFileSync("hosts/desktop/preload.js", "utf8").includes("bootEnv: { skipHomeLanding:") && fs.readFileSync("scripts/electron_env.mjs", "utf8").includes('BITBOT_SKIP_HOME_LANDING: "1"'), "C-24 preload 下发隔离开关且 gateAppEnv 默认跳过");

/* C-25（第 290 轮）：AI 热点卡左侧日历线（仿 AIHOT 日报往期日期栏）——只有真实时间才画，手动卡保持旧样式。 */
check(COCKPIT_JS.includes("at: String(it.latest_at || it.first_at || \"\")\n") || /at: String\(it\.latest_at \|\| it\.first_at \|\| ""\)/.test(COCKPIT_JS), "C-25 热榜条目模型带真实 latest_at/first_at");
check(COCKPIT_JS.includes('const hasCal = items.some((x) => x && x.at);') && COCKPIT_JS.includes('"cp-heat-list" + (hasCal ? " is-cal" : "")'), "C-25 无时间的手动热榜卡不画日历列");
check(COCKPIT_JS.includes('el("span", "cp-heat-cal-d"') && COCKPIT_JS.includes('T("wbDow" + dt.getDay())'), "C-25 日历列渲染日期大字 + 星期小字");
const CSS290 = fs.readFileSync("hosts/desktop/features/cockpit.css", "utf8");
check(/\.cp-heat-cal::before \{[^}]*width: 1px;[^}]*background: var\(--ark-hairline\);/.test(CSS290), "C-25 日历竖线只用 hairline token");
check(/\.cp-heat-list \.cp-heat-row:first-child \.cp-heat-cal::before \{ top: 50%; \}/.test(CSS290) && /\.cp-heat-list \.cp-heat-row:last-child \.cp-heat-cal::before \{ bottom: 50%; \}/.test(CSS290), "C-25 首尾行竖线收半截，不伸出列表");
const I18N290 = fs.readFileSync("hosts/desktop/i18n_dict.js", "utf8");
check((I18N290.match(/wbDow0: /g) || []).length === 3 && (I18N290.match(/wbDow6: /g) || []).length === 3, "C-25 星期键 wbDow0..6 三语齐全");

/* C-26（第 291 轮）：设置回居中弹窗（Sand Dialog）+ Windows 平台外壳修正（菜单栏隐藏、去掉红绿灯留白）。 */
{
  const layoutCss = fs.readFileSync("hosts/desktop/features/botark_chat_layout.css", "utf8");
  const settingsBlock = layoutCss.slice(layoutCss.indexOf("#settings-panel.bb-modal"), layoutCss.indexOf("/* ── 2."));
  check(!settingsBlock.includes("left: calc(var(--ref-rail-w"), "C-26 设置不再是主区整页视图（不再偏移左轨+侧栏）");
  check(settingsBlock.includes("align-items: center !important;") && settingsBlock.includes("justify-content: center !important;") && settingsBlock.includes("background: var(--ark-scrim) !important;"), "C-26 设置弹窗居中 + 遮罩走 --ark-scrim token");
  check(settingsBlock.includes("width: min(920px, calc(100vw - 48px)) !important;") && settingsBlock.includes("border-radius: var(--ark-radius-dialog) !important;") && settingsBlock.includes("box-shadow: var(--ark-shadow-dialog) !important;"), "C-26 设置弹窗 920 宽上限 + 16px 圆角 + shadow-dialog");
  check(fs.readFileSync("hosts/desktop/index.html", "utf8").includes("features/platform_chrome.css?v=20261221a") && fs.readFileSync("hosts/desktop/features/index.js", "utf8").includes('import "./platform_chrome.js"'), "C-26 平台识别模块与样式已接入入口");
  const pcJs = fs.readFileSync("hosts/desktop/features/platform_chrome.js", "utf8");
  check(pcJs.includes('document.documentElement.setAttribute("data-platform", p)') && pcJs.includes('classList.add("is-" + p)'), "C-26 platform_chrome 把平台写进 html/body");
  const pcCss = fs.readFileSync("hosts/desktop/features/platform_chrome.css", "utf8");
  check(pcCss.includes('body.is-win32.grok-ui.ref-surface') && pcCss.includes("#app-rail") && pcCss.includes("#agents .v16-sb-top") && pcCss.includes("padding: 12px 0 12px !important;"), "C-26 Windows/Linux 收回红绿灯顶部安全带");
  const preloadSrc291 = fs.readFileSync("hosts/desktop/preload.js", "utf8");
  check(preloadSrc291.includes("platform: String((typeof process"), "C-26 preload bootEnv 暴露 platform（兼容门禁沙箱无 process）");
  const mainSrc291 = fs.readFileSync("hosts/desktop/main.js", "utf8");
  check(mainSrc291.includes('titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default"'), "C-26 非 macOS 用系统原生标题栏（不套 hiddenInset）");
  check(mainSrc291.includes("autoHideMenuBar: true") && mainSrc291.includes('process.platform === "win32") win.setMenuBarVisibility(false)'), "C-26 Windows 默认隐藏菜单栏");
}

console.log(`prove_cockpit: PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);
