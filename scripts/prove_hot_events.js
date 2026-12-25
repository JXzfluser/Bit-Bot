#!/usr/bin/env node
"use strict";

/**
 * prove_hot_events — 热点事件热榜纯模块 + hot 数据源 + 内容视图「AI 热点」卡（第 260 轮）。
 *
 * 口径来源：AIHOT（github.com/KKKKhazix/AIHOT）的 events/hot.ts —— 只借算法，不依赖对方服务：
 *   heat-v1-48h-halflife24h：48 小时窗口、24 小时半衰期、每个独立来源只算一次、
 *   入榜需 >= 2 个独立来源且 >= 1 个编辑精选来源、趋势对比 6 小时前。
 *
 * 契约：
 *   H-01 归一化：缺标题/坏数据返回 null；参与者缺 source 或坏时间被丢；publishedAt 别名可用。
 *   H-02 热度公式：24h 半衰期（1 → 0.5 → 0.25）；48h 外/未来不计；同源重复只算最新一条；多源求和。
 *   H-03 独立来源：同源去重；同一时刻 editorial 优先于 signal。
 *   H-04 入榜门槛：单源过滤；全 signal 过滤；含 editorial 且 >= 2 源保留。
 *   H-05 展示热度：一位小数（heatIndex）。
 *   H-06 趋势：之前没有 → new；涨 > 10% → up；跌 > 10% → down；±10% 内 → flat。
 *   H-07 徽章：new / surge / rising 口径。
 *   H-08 热榜：按热度降序、并列看最近时间、再按 id；排名连续；空/坏输入不抛；limit 生效。
 *   H-09 hot 数据源：无文件 → ok:true + warn + 人话（不含路径）；空文件 → warn；合法 → ok + 条目；
 *       坏 JSON → fail；{events:[]} 也可读；collectAll 收得到 hot。
 *   H-10 驾驶舱：源白名单含 hot；默认种子 10 卡且内容视图含 w-aihot（heat/hot）；order 一致；
 *       第 251 轮场景种子升级到 10 卡；自定义过的舱不覆盖；热点追踪模板 heat 卡接 hot 源。
 *   H-11 客户端契约：cockpit.js HOT_TYPES/hotModel/ctx.model/详情/hot 源脚注；三语键齐全且 en 无中文。
 *   H-12 纯模块：hot_events.js 不 require 任何东西（不联网、不写盘、不依赖 Electron）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
const he = require("../hosts/shared/hot_events");
const cs = require("../hosts/shared/cockpit_sources");
const store = require("../hosts/shared/cockpit_store");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };
const near = (a, b, eps) => Math.abs(Number(a) - Number(b)) <= (eps == null ? 1e-6 : eps);

const H = 3600 * 1000;
const AT = Date.parse("2026-12-20T12:00:00Z");

/* H-01 归一化 */
check(he.normalizeEvent(null) === null && he.normalizeEvent({ participants: [] }) === null, "H-01 空/缺标题返回 null");
const ev0 = he.normalizeEvent({
  title: "  模型发布  ",
  url: "https://example.com/a",
  participants: [
    { source: "s1", publishedAt: new Date(AT - H).toISOString() },
    { name: "s2", at: AT - 2 * H, kind: "signal", tier: "T1_5" },
    { source: "", at: AT },
    { source: "s3", at: "not-a-date" },
    null,
  ],
});
check(ev0 && ev0.title === "模型发布" && ev0.id === "https://example.com/a", "H-01 标题 trim、id 回落 url");
check(ev0.participants.length === 2 && ev0.participants[0].at === AT - H && ev0.participants[0].kind === "editorial", "H-01 坏参与者被丢、publishedAt 别名可用");
check(ev0.participants[1].source === "s2" && ev0.participants[1].kind === "signal" && ev0.participants[1].tier === "T1_5", "H-01 name 回落 source、kind/tier 保留");
check(he.toMs(AT) === AT && Number.isNaN(he.toMs("x")), "H-01 toMs 数字/坏字符串");

/* H-02 热度公式 */
const p1 = [{ source: "a", at: AT, kind: "editorial" }];
check(near(he.heatAt(p1, AT), 1), "H-02 刚发生 1 个来源 = 1.0", he.heatAt(p1, AT));
check(near(he.heatAt([{ source: "a", at: AT - 24 * H, kind: "editorial" }], AT), 0.5), "H-02 24 小时前半衰为 0.5");
check(near(he.heatAt([{ source: "a", at: AT - 48 * H, kind: "editorial" }], AT), 0.25), "H-02 48 小时边界仍计 0.25");
check(he.heatAt([{ source: "a", at: AT - 49 * H, kind: "editorial" }], AT) === 0, "H-02 超过 48 小时不计");
check(he.heatAt([{ source: "a", at: AT + H, kind: "editorial" }], AT) === 0, "H-02 未来时间不计");
const dup = [
  { source: "a", at: AT - H, kind: "editorial" },
  { source: "a", at: AT - 10 * H, kind: "editorial" },
];
check(near(he.heatAt(dup, AT), Math.pow(0.5, 1 / 24)), "H-02 同源重复只算最新一条（重复抓取不多算）", he.heatAt(dup, AT));
const two = [
  { source: "a", at: AT - 2 * H, kind: "editorial" },
  { source: "b", at: AT - 1 * H, kind: "editorial" },
];
check(near(he.heatAt(two, AT), Math.pow(0.5, 2 / 24) + Math.pow(0.5, 1 / 24)), "H-02 两源求和");

/* H-03 独立来源 */
const act = he.activeSources([
  { source: "a", at: AT - 3 * H, kind: "signal" },
  { source: "a", at: AT - 3 * H, kind: "editorial" },
  { source: "a", at: AT - 5 * H, kind: "signal" },
], AT);
check(act.length === 1 && act[0].at === AT - 3 * H && act[0].kind === "editorial", "H-03 同源同刻 editorial 优先、取最新时间", JSON.stringify(act));

/* H-04 入榜门槛 */
const evSingle = { id: "s", title: "单源", participants: [{ source: "a", at: AT - H, kind: "editorial" }] };
const evAllSignal = { id: "g", title: "全是信号", participants: [{ source: "a", at: AT - H, kind: "signal" }, { source: "b", at: AT - H, kind: "signal" }] };
const evOk = { id: "o", title: "两源成形", participants: [{ source: "a", at: AT - H, kind: "editorial" }, { source: "b", at: AT - 2 * H, kind: "signal" }] };
const r4 = he.rankHot([evSingle, evAllSignal, evOk], AT);
check(r4.entries.length === 1 && r4.entries[0].id === "o", "H-04 单源 / 全 signal 过滤，含 editorial 且 >= 2 源入榜", r4.entries.map((e) => e.id).join(","));
check(r4.candidates === 1, "H-04 candidates 只数入榜候选");
const oldOnly = he.rankHot([{ id: "z", title: "过期", participants: [{ source: "a", at: AT - 60 * H, kind: "editorial" }, { source: "b", at: AT - 60 * H, kind: "editorial" }] }], AT);
check(oldOnly.entries.length === 0, "H-04 窗口外的来源不计入参与者（过期事件不入榜）");

/* H-05 展示热度 */
check(he.heatIndex(1) === 10 && he.heatIndex(0.25) === 2.5 && he.heatIndex(1.915) === 19.2, "H-05 heatIndex 一位小数（10× 量表）");

/* H-06 趋势 */
const tNew = he.trendOf(evOk.participants, AT);
check(tNew.trend === "new" && tNew.pct === null, "H-06 6 小时前热度为 0 → new", JSON.stringify(tNew));
const upParts = [
  { source: "s1", at: AT - 12 * H, kind: "editorial" },
  { source: "s2", at: AT - 12 * H, kind: "editorial" },
  { source: "s3", at: AT - H, kind: "editorial" },
];
const tUp = he.trendOf(upParts, AT);
check(tUp.trend === "up" && tUp.pct > 10, "H-06 6 小时前有底、现在多一个新源 → up", JSON.stringify(tUp));
const tDown = he.trendOf([{ source: "s1", at: AT - 12 * H, kind: "editorial" }, { source: "s2", at: AT - 12 * H, kind: "editorial" }], AT);
check(tDown.trend === "down" && tDown.pct < -10, "H-06 只有衰减没有新证据 → down", JSON.stringify(tDown));
const flatParts = [];
for (let i = 0; i < 20; i++) flatParts.push({ source: "old-" + i, at: AT - 47.9 * H, kind: "editorial" });
flatParts.push({ source: "fresh", at: AT - 1 * H, kind: "editorial" });
const tFlat = he.trendOf(flatParts, AT);
check(tFlat.trend === "flat" && Math.abs(tFlat.pct) <= 10, "H-06 新来一个源刚好抵消衰减 → flat", JSON.stringify(tFlat));

/* H-07 徽章 */
check(he.badgesOf(evOk.participants, AT).includes("new"), "H-07 首次报道 < 6 小时 → new");
check(he.badgesOf(upParts, AT).includes("rising") && !he.badgesOf(upParts, AT).includes("surge"), "H-07 涨幅 > 15% 且未 surge → rising", he.badgesOf(upParts, AT).join(","));
const surgeParts = [
  { source: "a", at: AT - 20 * H, kind: "editorial" },
  { source: "b", at: AT - 2 * H, kind: "editorial" },
  { source: "c", at: AT - 1 * H, kind: "editorial" },
  { source: "d", at: AT - 3 * H, kind: "editorial" },
];
const bSurge = he.badgesOf(surgeParts, AT);
check(bSurge.includes("surge") && !bSurge.includes("new") && !bSurge.includes("rising"), "H-07 近 6 小时 >= 3 源且过半 → surge（不再叠 rising/new）", bSurge.join(","));
check(he.badgesOf([], AT).length === 0, "H-07 空参与者不抛、无徽章");

/* H-08 热榜排序 */
const rankEvents = [
  { id: "low", title: "低", participants: [{ source: "a", at: AT - 40 * H, kind: "editorial" }, { source: "b", at: AT - 40 * H, kind: "editorial" }] },
  { id: "high", title: "高", participants: [{ source: "a", at: AT - H, kind: "editorial" }, { source: "b", at: AT - H, kind: "signal" }] },
  { id: "mid", title: "中", participants: [{ source: "c", at: AT - 6 * H, kind: "editorial" }, { source: "d", at: AT - 6 * H, kind: "editorial" }] },
];
const ranked = he.rankHot(rankEvents, AT);
check(ranked.entries.map((e) => e.id).join(",") === "high,mid,low", "H-08 按热度降序", ranked.entries.map((e) => e.id + ":" + e.heat).join(" | "));
check(ranked.entries.map((e) => e.rank).join(",") === "1,2,3", "H-08 排名连续从 1 开始");
check(ranked.rule === "heat-v1-48h-halflife24h" && ranked.window_hours === 48 && ranked.half_life_hours === 24, "H-08 规则版本/窗口/半衰期随结果返回");
const first = ranked.entries[0];
check(first.title === "高" && first.url === "" && Array.isArray(first.source_names) && first.source_names.length === 2 && first.participants === 2 && first.editorial === 1, "H-08 条目字段齐全");
check(typeof first.first_at === "string" && typeof first.latest_at === "string" && Array.isArray(first.badges), "H-08 时间 ISO / 徽章数组");
check(he.rankHot(rankEvents, AT, { limit: 2 }).entries.length === 2 && he.rankHot(rankEvents, AT, { limit: 2 }).candidates === 3, "H-08 limit 截断条目但 candidates 不截");
check(he.rankHot(null, AT).entries.length === 0 && he.rankHot([{ title: "" }, null, 5], AT).entries.length === 0, "H-08 空/坏输入不抛，返回空榜");
const tieA = { id: "a", title: "A", participants: [{ source: "a", at: AT - 5 * H, kind: "editorial" }, { source: "b", at: AT - 5 * H, kind: "editorial" }] };
const tieB = { id: "b", title: "B", participants: [{ source: "c", at: AT - 5 * H, kind: "editorial" }, { source: "d", at: AT - 4 * H, kind: "editorial" }] };
const tie = he.rankHot([tieA, tieB], AT);
check(tie.entries[0].id === "b", "H-08 热度并列时最近报道时间新的在前", tie.entries.map((e) => e.id + ":" + e.heat + ":" + e.latest_at).join(" | "));

/* H-09 hot 数据源 */
check(cs.listSources().includes("hot") && cs.listSources().includes("studio"), "H-09 注册表含 hot 与 studio", cs.listSources().join(","));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hot-events-"));
const dataRoot = path.join(tmp, "data");
const emptyHot = cs.collectAll(dataRoot, ["hot"]).hot || {};
check(emptyHot.ok === true && emptyHot.state === "warn" && Array.isArray(emptyHot.data.entries) && emptyHot.data.entries.length === 0, "H-09 无文件 → ok:true + warn + 空条目", JSON.stringify(emptyHot).slice(0, 200));
check(emptyHot.error && !/[/\\]/.test(String(emptyHot.error)), "H-09 空态文案是人话、不回显路径", emptyHot.error);
const hotFile = cs.hotFilePath(dataRoot);
check(hotFile.endsWith(path.join("wechat-mp", "hot", "events.json")), "H-09 热点源文件路径在 <dataRoot>/wechat-mp/hot/events.json");
fs.mkdirSync(path.dirname(hotFile), { recursive: true });
fs.writeFileSync(hotFile, JSON.stringify([]));
const emptyArr = cs.collectAll(dataRoot, ["hot"]).hot || {};
check(emptyArr.ok === true && emptyArr.state === "warn" && /还没有热点数据/.test(String(emptyArr.error)), "H-09 空数组 → warn + 未接入提示", emptyArr.error);
const nowMs = Date.now();
const eventsFile = [
  { id: "e1", title: "事件一", url: "https://example.com/e1", participants: [
    { source: "src-a", at: new Date(nowMs - 3600e3).toISOString(), kind: "editorial" },
    { source: "src-b", at: new Date(nowMs - 7200e3).toISOString(), kind: "signal" },
  ] },
  { id: "e2", title: "单源不入榜", participants: [{ source: "src-a", at: new Date(nowMs - 3600e3).toISOString(), kind: "editorial" }] },
];
fs.writeFileSync(hotFile, JSON.stringify({ events: eventsFile }));
const gotHot = cs.collectAll(dataRoot, ["hot"]).hot || {};
check(gotHot.ok === true && gotHot.state === "ok" && gotHot.error === null, "H-09 合法 {events:[]} 文件 → ok");
check(gotHot.data.entries.length === 1 && gotHot.data.entries[0].id === "e1" && gotHot.data.entries[0].heat > 0, "H-09 读数含真热榜条目", JSON.stringify(gotHot.data && gotHot.data.entries));
check(gotHot.data.counts.events === 2 && gotHot.data.counts.qualified === 1, "H-09 counts 对账（2 条候选、1 条成形）", JSON.stringify(gotHot.data.counts));
fs.writeFileSync(hotFile, "{ bad json");
const badHot = cs.collectAll(dataRoot, ["hot"]).hot || {};
check(badHot.ok === false && badHot.state === "fail", "H-09 坏 JSON → fail 不抛");
const allSrc = cs.collectAll(dataRoot);
check("hot" in allSrc && "studio" in allSrc, "H-09 collectAll 不指定 kinds 也采到 hot");
check(cs.collectAll(null, ["hot"]).hot.ok === false, "H-09 缺 dataRoot 如实 fail");

/* H-10 驾驶舱 store */
check(store.WIDGET_SOURCE_KINDS.includes("hot"), "H-10 卡片源白名单含 hot", store.WIDGET_SOURCE_KINDS.join(","));
const seed = store.defaultSeed();
check(seed.widgets.length === 10, "H-10 默认种子 10 张卡", seed.widgets.length);
const aihot = seed.widgets.find((w) => w.id === "w-aihot");
check(aihot && aihot.type === "heat" && aihot.source.kind === "hot" && aihot.views.join() === "all,content" && aihot.span === 4, "H-10 第 288 轮：w-aihot 进总览 + 内容（heat 卡 / hot 源 / 宽 4）");
const contentView = seed.views.find((v) => v.id === "content");
check(contentView.order.join(",") === "w-ops,w-decide,w-metric,w-aihot,w-learn,w-sources", "H-10 内容视图卡片顺序：先生产指标，再 AI 热点", contentView.order.join(","));
check(contentView.order.join() === store.widgetsForView(seed, "content").map((w) => w.id).join(), "H-10 内容视图 order 与可见卡一致");
check(store.widgetsForView(seed, "all").map((w) => w.id).join(",") === "w-track,w-decide,w-watchlist,w-ops,w-aihot,w-stock-track,w-learn,w-sources", "H-10 第 288 轮：默认总览也出 AI 热点卡（排在运营漏斗 w-ops 之后）", store.widgetsForView(seed, "all").map((w) => w.id).join(","));
const hotTpl = store.applyTemplate(store.defaultSeed(), "hot");
const tplHeat = hotTpl.cockpit.widgets.find((w) => w.views.includes(hotTpl.viewId) && w.type === "heat");
check(tplHeat && tplHeat.source.kind === "hot", "H-10 热点追踪整舱模板的 heat 卡接 hot 源", tplHeat && JSON.stringify(tplHeat.source));
const wchatTpl = store.applyTemplate(store.defaultSeed(), "wechat");
check(wchatTpl.cockpit.widgets.filter((w) => w.views.includes(wchatTpl.viewId)).every((w) => w.source.kind === "studio"), "H-10 公众号运营模板仍全部接 studio 源");
/* 第 251 轮场景种子（9 卡、无 w-aihot）→ 首次读取升级到 10 卡；动过就不覆盖 */
const seed251 = JSON.parse(JSON.stringify(store.defaultSeed()));
seed251.widgets = seed251.widgets.filter((w) => w.id !== "w-aihot");
seed251.views.find((v) => v.id === "content").order = ["w-ops", "w-decide", "w-metric", "w-learn", "w-sources"];
seed251.views.find((v) => v.id === "all").order = ["w-track", "w-decide", "w-watchlist", "w-ops", "w-stock-track", "w-learn", "w-sources"];
check(store.isSceneSeed251(seed251) === true && store.isSceneSeed251(store.defaultSeed()) === false, "H-10 能识别第 251 轮场景种子，不误判新种子");
const upRoot = path.join(tmp, "up251");
fs.mkdirSync(path.join(upRoot, "desktop"), { recursive: true });
fs.writeFileSync(path.join(upRoot, "desktop", "cockpit.json"), JSON.stringify(seed251));
const up = store.loadOrSeed(upRoot);
check(up.upgraded === true && up.cockpit.widgets.length === 10 && up.cockpit.widgets.some((w) => w.id === "w-aihot"), "H-10 251 场景种子升级并带出 AI 热点卡");
const seed251Edited = JSON.parse(JSON.stringify(seed251));
seed251Edited.views.find((v) => v.id === "all").order = ["w-learn", "w-track", "w-decide", "w-watchlist", "w-ops", "w-stock-track", "w-sources"];
check(store.isSceneSeed251(seed251Edited) === false, "H-10 改过顺序的舱不认作默认种子（不覆盖用户自定义）");
const keepRoot = path.join(tmp, "keep");
fs.mkdirSync(path.join(keepRoot, "desktop"), { recursive: true });
fs.writeFileSync(path.join(keepRoot, "desktop", "cockpit.json"), JSON.stringify(seed251Edited));
const kept = store.loadOrSeed(keepRoot);
check(kept.upgraded === false && kept.cockpit.widgets.length === 9, "H-10 用户自定义舱保持原样");
/* 第 288 轮：第 260 轮默认种子（10 卡，w-aihot 只在内容）→ 未自定义的舱升级到「总览也出 AI 热点」；改过的舱不覆盖 */
const seed260 = JSON.parse(JSON.stringify(store.defaultSeed()));
seed260.views.find((v) => v.id === "all").order = ["w-track", "w-decide", "w-watchlist", "w-ops", "w-stock-track", "w-learn", "w-sources"];
seed260.widgets.find((w) => w.id === "w-aihot").views = ["content"];
check(store.isSceneSeed260(seed260) === true && store.isSceneSeed260(store.defaultSeed()) === false, "H-10 第 288 轮：能识别第 260 轮默认种子，不误判新种子");
const up260Root = path.join(tmp, "up260");
fs.mkdirSync(path.join(up260Root, "desktop"), { recursive: true });
fs.writeFileSync(path.join(up260Root, "desktop", "cockpit.json"), JSON.stringify(seed260));
const up260 = store.loadOrSeed(up260Root);
check(up260.upgraded === true && store.widgetsForView(up260.cockpit, "all").some((w) => w.id === "w-aihot") && up260.cockpit.widgets.find((w) => w.id === "w-aihot").views.join() === "all,content", "H-10 第 288 轮：260 场景种子升级并把 AI 热点卡带进总览");
const seed260Edited = JSON.parse(JSON.stringify(seed260));
seed260Edited.views.find((v) => v.id === "all").order = ["w-learn", "w-track", "w-decide", "w-watchlist", "w-ops", "w-stock-track", "w-sources"];
check(store.isSceneSeed260(seed260Edited) === false, "H-10 第 288 轮：改过顺序的 260 舱不认作默认种子");
const keep260Root = path.join(tmp, "keep260");
fs.mkdirSync(path.join(keep260Root, "desktop"), { recursive: true });
fs.writeFileSync(path.join(keep260Root, "desktop", "cockpit.json"), JSON.stringify(seed260Edited));
const kept260 = store.loadOrSeed(keep260Root);
check(kept260.upgraded === false && !kept260.cockpit.widgets.find((w) => w.id === "w-aihot").views.includes("all"), "H-10 第 288 轮：用户自定义舱不被 260 升级覆盖");

/* H-11 客户端契约 + 三语 */
const COCKPIT_JS = fs.readFileSync(path.join(ROOT, "hosts", "desktop", "features", "cockpit.js"), "utf8");
check(/const HOT_TYPES = \["heat"\];/.test(COCKPIT_JS), "H-11 客户端声明可吃 hot 源的卡种");
check(COCKPIT_JS.includes("function hotModel(w)") && COCKPIT_JS.includes('const e = srcEntry("hot");'), "H-11 hotModel 读 hot 源快照");
check(/const SOURCE_KEYS = \{[^}]*hot: "wbSrcHot"/.test(COCKPIT_JS) && /\["manual", "studio", "hot", "registry"\]\.includes\(k\)/.test(COCKPIT_JS), "H-11 srcKind/SOURCE_KEYS 认 hot");
check(COCKPIT_JS.includes("const hotCapable = kind === \"hot\" && HOT_TYPES.includes(w.type);"), "H-11 卡片渲染识别 hotCapable");
check(COCKPIT_JS.includes("hotCapable ? hotModel(w) : null") && COCKPIT_JS.includes("if (hotCapable && !ctx.model)"), "H-11 hot 源喂给卡片模型；没读数走诚实空态");
check(/function renderHeat\(w, body, ctx\) \{\s*const items = ctx && ctx\.model \? \(ctx\.model\.items \|\| \[\]\)/.test(COCKPIT_JS), "H-11 heat 卡吃 ctx.model（读源），手动卡无 model 时照旧读 w.items");
check(COCKPIT_JS.includes("studioCapable || hotCapable || kind === \"registry\"") && COCKPIT_JS.includes('if (kind === "hot") {'), "H-11 热点卡有源脚注与详情抽屉行");
check(COCKPIT_JS.includes("wbHotHeat") && COCKPIT_JS.includes("wbHotSources") && COCKPIT_JS.includes("wbHotTrend"), "H-11 热点卡文案走 i18n 键（不拼中文）");
const I18N = path.resolve(ROOT, "hosts", "desktop", "i18n_dict.js");
const sb = { window: {} };
new Function("window", fs.readFileSync(I18N, "utf8"))(sb.window);
const dict = sb.window.__bitbotI18nDict || {};
const HOT_KEYS = ["wbSrcHot", "wbHotEmpty", "wbHotHeat", "wbHotSources", "wbHotTrendNew", "wbHotTrendUp", "wbHotTrendDown", "wbHotTrendFlat"];
const missing = [];
for (const loc of ["zh-CN", "zh-TW", "en"]) for (const k of HOT_KEYS) if (!dict[loc] || !(k in dict[loc])) missing.push(loc + ":" + k);
check(missing.length === 0, "H-11 热点卡三语键齐全", missing.join(","));
const CJK = /[一-鿿]/;
const enCjk = HOT_KEYS.filter((k) => dict.en && CJK.test(String(dict.en[k] || "")));
check(enCjk.length === 0, "H-11 en 词条无中文", enCjk.join(","));
check(String(dict["zh-TW"].wbHotHeat).includes("熱度") && String(dict["zh-CN"].wbHotHeat).includes("热度"), "H-11 zh-TW 用繁体（熱度）");

/* H-12 纯模块 */
const HOT_SRC = fs.readFileSync(path.join(ROOT, "hosts", "shared", "hot_events.js"), "utf8");
check(!/\brequire\s*\(/.test(HOT_SRC), "H-12 hot_events.js 不 require 任何模块（纯函数）");
check(!/\b(?:fetch|http|https|child_process|electron)\b/.test(HOT_SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")), "H-12 不联网、不 spawn、不依赖 Electron");

console.log(`prove_hot_events: PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);