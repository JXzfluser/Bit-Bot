#!/usr/bin/env node
"use strict";

/**
 * prove_hot_digest — 第 263 轮：内容视图「今日 AI 热点摘要」确定性摘要块（不调模型，有数据才出、无数据不占位）。
 *
 * 判据：
 *   HD-01 digestHot 纯函数：空 / 坏输入 → count 0 + lead null；只数事实（count / 趋势分布 / 最热一条快照）；
 *         未知趋势记 flat；缺标题的条目不进摘要；不改入参。
 *   HD-02 确定性：同一输入两次结果完全一致；不读时钟、不用随机数；与 rankHot 出榜结果对得上。
 *   HD-03 collectHot 快照带 digest：空数据 → count 0；成形事件 → digest 与 entries 对账；坏 JSON → fail。
 *   HD-04 客户端契约：hotModel 带 digest；renderHeat 空态 return 之后才出摘要；CSS 只用 token；三语 7 键齐全。
 *   HD-05 行为：从 cockpit.js 抽出 hotDigest 真跑——没摘要 / count 0 / 缺 lead → null（不占位）；
 *         有数据 → 折成句子，只列非零的趋势；不碰模型 / 网络。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const he = require("../hosts/shared/hot_events");
const cs = require("../hosts/shared/cockpit_sources");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const COCKPIT_JS = read("hosts/desktop/features/cockpit.js");
const COCKPIT_CSS = read("hosts/desktop/features/cockpit.css");

/* HD-01 digestHot 纯函数 */
const dEmpty = he.digestHot([]);
check(dEmpty.count === 0 && dEmpty.lead === null && dEmpty.trends.new === 0 && dEmpty.trends.up === 0 && dEmpty.trends.down === 0 && dEmpty.trends.flat === 0, "HD-01 空输入 → count 0 + lead null + 趋势全 0", JSON.stringify(dEmpty));
check(he.digestHot(null).count === 0 && he.digestHot(undefined).lead === null && he.digestHot("x").count === 0, "HD-01 坏输入（null/undefined/字符串）不抛、返空摘要");
const H = 3600 * 1000;
const AT = Date.parse("2026-12-20T12:00:00Z");
const evs = [
  { id: "e1", title: "模型 A 发布", participants: [
    { source: "s1", at: AT - 1 * H, kind: "editorial" },
    { source: "s2", at: AT - 2 * H, kind: "signal" },
  ] },
  { id: "e2", title: "模型 B 开源", participants: [
    { source: "s3", at: AT - 20 * H, kind: "editorial" },
    { source: "s4", at: AT - 21 * H, kind: "signal" },
  ] },
  { id: "e3", title: "单源不进榜", participants: [{ source: "s1", at: AT - 1 * H, kind: "editorial" }] },
];
const ranked = he.rankHot(evs, AT);
const before = JSON.stringify(ranked.entries);
const dg = he.digestHot(ranked.entries);
check(dg.count === ranked.entries.length && dg.count === 2, "HD-01 只数成形热榜条数（单源事件不计）", dg.count);
check(dg.lead && dg.lead.id === ranked.entries[0].id && dg.lead.title === ranked.entries[0].title && dg.lead.heat === ranked.entries[0].heat && dg.lead.participants === ranked.entries[0].participants && dg.lead.trend === ranked.entries[0].trend, "HD-01 lead = 最热那一条的快照（id/title/heat/participants/trend）", JSON.stringify(dg.lead));
check(dg.trends.new + dg.trends.up + dg.trends.down + dg.trends.flat === dg.count, "HD-01 趋势分布四项之和 = count", JSON.stringify(dg.trends));
check(JSON.stringify(ranked.entries) === before, "HD-01 不改入参");
const dgBad = he.digestHot([
  { id: "x1", title: "  ", heat: 5, trend: "up" },
  null,
  { id: "x2", title: "未知趋势", heat: 3.5, participants: 2, trend: "weird" },
  { id: "x3", title: "正常", heat: "7.2", participants: "3", trend: "down" },
]);
check(dgBad.count === 2 && dgBad.trends.flat === 1 && dgBad.trends.down === 1, "HD-01 缺标题条目不进摘要；未知趋势记 flat", JSON.stringify(dgBad));
check(dgBad.lead && dgBad.lead.id === "x2" && dgBad.lead.heat === 3.5 && dgBad.lead.participants === 2, "HD-01 lead 取数组第一条（rankHot 已按热度降序）；坏 heat 归 0、坏 participants 归 0");

/* HD-02 确定性 */
const a1 = JSON.stringify(he.digestHot(ranked.entries));
const a2 = JSON.stringify(he.digestHot(JSON.parse(JSON.stringify(ranked.entries))));
check(a1 === a2, "HD-02 同一输入两次结果完全一致（不读时钟、不用随机数）");
const HOT_SRC = read("hosts/shared/hot_events.js");
const digestFn = (HOT_SRC.match(/function digestHot\(entries\) \{[\s\S]*?\n\}\n/) || [""])[0];
check(digestFn.length > 100, "HD-02 能定位 digestHot 函数体");
check(!/Date\.now|new Date|Math\.random/.test(digestFn), "HD-02 digestHot 不读时钟、不用随机数", digestFn.slice(0, 160));
check(!/require\(|fetch\(|https?:|child_process|electron/.test(digestFn), "HD-02 digestHot 不 require、不联网、不依赖 Electron");
check(typeof he.digestHot === "function" && Object.keys(he).includes("digestHot"), "HD-02 导出 digestHot");

/* HD-03 collectHot 快照带 digest */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hot-digest-"));
const emptyRoot = path.join(tmp, "empty");
const r0 = cs.collectHot(emptyRoot);
check(r0.ok === true && r0.state === "warn" && r0.data.digest && r0.data.digest.count === 0 && r0.data.digest.lead === null, "HD-03 没数据：快照 digest.count = 0 + lead null", JSON.stringify(r0.data && r0.data.digest));
check(r0.data.window_hours === he.HEAT_WINDOW_HOURS, "HD-03 快照带 window_hours（摘要句的「近 {h} 小时」不写死）", r0.data.window_hours);
const liveRoot = path.join(tmp, "live");
const file = cs.hotFilePath(liveRoot);
fs.mkdirSync(path.dirname(file), { recursive: true });
const now = Date.now();
fs.writeFileSync(file, JSON.stringify({ events: [
  { id: "n1", title: "今天的热点", url: "https://example.com/n1", participants: [
    { source: "a", at: new Date(now - 1 * H).toISOString(), kind: "editorial" },
    { source: "b", at: new Date(now - 2 * H).toISOString(), kind: "signal" },
  ] },
  { id: "n2", title: "昨天的热点", url: "https://example.com/n2", participants: [
    { source: "c", at: new Date(now - 20 * H).toISOString(), kind: "editorial" },
    { source: "d", at: new Date(now - 22 * H).toISOString(), kind: "signal" },
  ] },
  { id: "n3", title: "单源不进榜", participants: [{ source: "a", at: new Date(now - H).toISOString(), kind: "editorial" }] },
] }));
const r1 = cs.collectHot(liveRoot);
const dd = r1.data && r1.data.digest;
check(r1.ok === true && r1.state === "ok" && dd && dd.count === r1.data.entries.length && dd.count === 2, "HD-03 成形事件：digest.count = entries.length", JSON.stringify(dd));
check(dd.lead && dd.lead.id === r1.data.entries[0].id && dd.lead.title === r1.data.entries[0].title && dd.lead.heat === r1.data.entries[0].heat && dd.lead.trend === r1.data.entries[0].trend, "HD-03 digest.lead 与热榜第一名一致", JSON.stringify(dd.lead));
check(dd.trends.new + dd.trends.up + dd.trends.down + dd.trends.flat === dd.count, "HD-03 趋势分布与 entries 对账");
fs.writeFileSync(file, "{ bad json");
const rBad = cs.collectHot(liveRoot);
check(rBad.ok === false && rBad.state === "fail" && rBad.data === null, "HD-03 坏 JSON → fail、没有摘要（不编数据）");

/* HD-04 客户端契约 + 三语 */
check(/function hotDigest\(d\) \{/.test(COCKPIT_JS) && /function renderHotDigest\(body, dg\) \{/.test(COCKPIT_JS), "HD-04 cockpit.js 有 hotDigest / renderHotDigest");
check(/return \{\s*digest: hotDigest\(d\),\s*items:/.test(COCKPIT_JS), "HD-04 hotModel 带出 digest");
check(COCKPIT_JS.includes('if (ctx && ctx.model && ctx.model.digest) renderHotDigest(body, ctx.model.digest);'), "HD-04 renderHeat 调 renderHotDigest");
const heatFn = COCKPIT_JS.slice(COCKPIT_JS.indexOf("function renderHeat(w, body, ctx) {"));
const emptyReturn = heatFn.indexOf("if (!items.length) {");
const digestCall = heatFn.indexOf("renderHotDigest(body, ctx.model.digest)");
check(emptyReturn > 0 && digestCall > emptyReturn && heatFn.slice(emptyReturn, digestCall).includes("return;"), "HD-04 空态 return 在摘要调用之前（无数据不占位）", `empty@${emptyReturn} digest@${digestCall}`);
check(/cp-hot-digest/.test(COCKPIT_CSS) && /\.cp-hot-digest-lead \{/.test(COCKPIT_CSS) && /\.cp-hot-digest-note \{/.test(COCKPIT_CSS), "HD-04 cockpit.css 有摘要块样式");
const digestCss = (COCKPIT_CSS.match(/\.cp-hot-digest[^{]*\{[^}]*\}/g) || []).join("\n");
check(digestCss.length > 100 && !/#[0-9a-fA-F]{3,8}\b|rgba?\(|!important/.test(digestCss) && /var\(--ark-/.test(digestCss), "HD-04 摘要样式只用 token（无裸色值 / !important）", digestCss.slice(0, 160));

const I18N = path.resolve(ROOT, "hosts/desktop/i18n_dict.js");
const sb = { window: {} };
new Function("window", fs.readFileSync(I18N, "utf8"))(sb.window);
const dict = sb.window.__bitbotI18nDict || {};
const KEYS = ["wbHotDigestTitle", "wbHotDigestAsOf", "wbHotDigestLead", "wbHotDigestNew", "wbHotDigestUp", "wbHotDigestDown", "wbHotDigestNote"];
const missing = [];
for (const loc of ["zh-CN", "zh-TW", "en"]) for (const k of KEYS) if (!dict[loc] || !(k in dict[loc])) missing.push(loc + ":" + k);
check(missing.length === 0, "HD-04 摘要三语 7 键齐全", missing.join(","));
const CJK = /[一-鿿]/;
const enCjk = KEYS.filter((k) => dict.en && CJK.test(String(dict.en[k] || "")));
check(enCjk.length === 0, "HD-04 en 词条无中文", enCjk.join(","));
check(KEYS.every((k) => COCKPIT_JS.includes('"' + k + '"') || COCKPIT_JS.includes("T(\"" + k + "\"")), "HD-04 7 个键都在 cockpit.js 里被引用");
const leadVars = ["{h}", "{n}", "{title}", "{heat}", "{src}", "{trend}"];
check(["zh-CN", "zh-TW", "en"].every((loc) => leadVars.every((v) => String((dict[loc] || {}).wbHotDigestLead || "").includes(v))), "HD-04 摘要主句三语占位符齐全（h/n/title/heat/src/trend）");
check(String(dict["zh-TW"].wbHotDigestLead).includes("熱度") && String(dict["zh-CN"].wbHotDigestLead).includes("热度"), "HD-04 zh-TW 用繁体（熱度）");
const html = read("hosts/desktop/index.html");
check(/cockpit\.css\?v=20261230c/.test(html) && /features\/index\.js\?v=20261220b/.test(html), "HD-04 index.html 版本号已 bump（cockpit.css 20261230c / features/index.js 20261220b）");

/* HD-05 行为：抽出 hotDigest 真跑 */
function extractFn(src, name) {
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
const hotDigestSrc = extractFn(COCKPIT_JS, "hotDigest");
check(hotDigestSrc.length > 100, "HD-05 能从 cockpit.js 抽出 hotDigest 函数体");
const TREND_KEYS = { new: "wbHotTrendNew", up: "wbHotTrendUp", down: "wbHotTrendDown", flat: "wbHotTrendFlat" };
const T = (key, params) => key + (params ? JSON.stringify(params) : "");
const fmtClock = (iso) => { const d = new Date(String(iso || "")); return isNaN(d.getTime()) ? "" : "12:00"; };
let hotDigestClient = null;
try {
  hotDigestClient = new Function("T", "fmtClock", "HOT_TREND_KEYS", hotDigestSrc + "\nreturn hotDigest;")(T, fmtClock, TREND_KEYS);
} catch (err) {
  check(false, "HD-05 hotDigest 可在沙箱里求值", err && err.message);
}
if (typeof hotDigestClient === "function") {
  ok("HD-05 hotDigest 可在沙箱里求值");
  check(hotDigestClient({}) === null && hotDigestClient({ entries: [{}] }) === null, "HD-05 没摘要 → null（摘要块不占位）");
  check(hotDigestClient({ digest: { count: 0, lead: null, trends: { new: 0, up: 0, down: 0, flat: 0 } } }) === null, "HD-05 count 0 → null（无数据不占位）");
  check(hotDigestClient({ digest: { count: 3, lead: null } }) === null, "HD-05 缺 lead → null（不编最热一条）");
  const dgClient = hotDigestClient({
    at: "2026-12-20T12:00:00.000Z",
    window_hours: 48,
    digest: { count: 2, lead: { id: "e1", title: "模型 A 发布", heat: 19.2, participants: 2, trend: "new" }, trends: { new: 1, up: 0, down: 1, flat: 0 } },
  });
  check(dgClient && dgClient.asOf === "12:00", "HD-05 有数据 → 出摘要，带截至时间", JSON.stringify(dgClient));
  check(dgClient && dgClient.lead.indexOf("wbHotDigestLead") === 0 && dgClient.lead.includes("模型 A 发布") && dgClient.lead.includes('"h":48') && dgClient.lead.includes('"n":2') && dgClient.lead.includes('"src":2') && dgClient.lead.includes("wbHotTrendNew"), "HD-05 主句带入窗口/条数/题面/来源数/趋势词", dgClient && dgClient.lead);
  check(dgClient && dgClient.moves.includes("wbHotDigestNew") && dgClient.moves.includes("wbHotDigestDown") && !dgClient.moves.includes("wbHotDigestUp"), "HD-05 趋势行只列非零项（新进榜 + 回落；不出现上升）", dgClient && dgClient.moves);
  const dgOnlyFlat = hotDigestClient({ digest: { count: 1, lead: { title: "X", heat: 1, participants: 2, trend: "flat" }, trends: { new: 0, up: 0, down: 0, flat: 1 } } });
  check(dgOnlyFlat && dgOnlyFlat.moves === "" && dgOnlyFlat.lead.includes("wbHotTrendFlat"), "HD-05 全平稳时趋势行为空（只留主句），趋势词回落平稳", JSON.stringify(dgOnlyFlat));
  check(dgClient && !/llm|fetch|bitbot|http/i.test(hotDigestSrc), "HD-05 摘要只折句子：不调模型、不发请求", (hotDigestSrc.match(/llm|fetch|bitbot|http/i) || [""])[0]);
}

console.log(`prove_hot_digest: PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);