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

/* C-06 默认起步舱 */
const seed = cockpit.defaultSeed();
check(seed.views.length === 5, "C-06 五个视图", seed.views.length);
check(seed.widgets.length === 4, "C-06 四张起步卡", seed.widgets.length);
check(seed.tracks.length === 1, "C-06 一条示例航道", seed.tracks.length);
check(seed.widgets.every((w) => cockpit.SPANS.includes(w.span)), "C-06 span 都在允许集");

/* C-08 空盘首改以种子为底：不丢种子卡（回归 215 真机复验发现的种子未落盘问题） */
let base = cockpit.defaultSeed();
base = cockpit.setSpan(base, "w-track", 8);
base = cockpit.upsertWidget(base, { id: "w-x", type: "link", views: ["all"], span: 4 });
check(base.widgets.length === 5, "C-08 种子卡保留 + 新增卡", base.widgets.map((w) => w.id));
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
check(/iconButton\("plus",\s*17,\s*T\("wbAddCard"\),\s*"cp-icon-btn-primary"\)/.test(COCKPIT_JS), "C-10 主 CTA 为圆形图标按钮");
check(/iconButton\(state\.editing \? "check" : "layout"/.test(COCKPIT_JS), "C-10 编辑布局为图标按钮（切换勾选态）");
check(COCKPIT_JS.indexOf('cp-btn-ghost') === -1 && COCKPIT_JS.indexOf('cp-btn-danger') === -1, "C-10 已移除顶栏/卡片文字按钮类");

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
  "wbTplTrack", "wbTplMetric", "wbTplTimeline", "wbTplWatchlist", "wbTplHeat", "wbTplOpsFunnel",
  "wbTplDecide", "wbTplLearn", "wbTplSources", "wbTplLink",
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

console.log(`prove_cockpit: PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);
