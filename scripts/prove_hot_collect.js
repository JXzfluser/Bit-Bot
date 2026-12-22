#!/usr/bin/env node
"use strict";

/**
 * prove_hot_collect — 热点采集适配（第 261 轮）：sources.json → RSS/JSON 源 → events.json。
 *
 * 契约：
 *   HC-01 归一化键：标题归一（全角转半角 / 小写 / 去空白标点）、URL 去查询与尾斜杠。
 *   HC-02 读源配置：缺文件 no_sources；坏 JSON bad_config；缺名 / 非 http(s) / 重复地址被丢；合法源读出 kind/tier。
 *   HC-03 增删源：add 幂等（同地址不重复）、拒坏地址；remove 按名或地址删、找不到如实 false。
 *   HC-04 解析：RSS 2.0 / Atom / JSON 数组 / {items} / {events（含 participants）} 都能出条目；空文本 []。
 *   HC-05 确定性归并：同归一化标题跨源 → 一个事件两组参与者；不同标题 → 两个事件；显式 event 键可把不同标题归一件；
 *        同 source + 同 url + 同刻去重；缺时间按抓取时间记；未来时间钳到抓取时间。
 *   HC-06 合并窗口：并集；48 小时外参与者丢；没参与者的事件丢；同 source 同刻 editorial 优先 signal。
 *   HC-07 collectHot 主流程：没配源不联网；两源同题 → ok / state ok / qualified 1 / 写 events.json；
 *        cockpit_sources.collectHot 能读出热榜条目（第 260 轮源与第 261 轮采集对上）。
 *   HC-08 一个源坏不拖垮：健康度记录失败源；全部失败 → ok:false code all_failed 且不覆盖既有 events.json。
 *   HC-09 干跑不写盘；重复采集幂等（同事件不重复加参与者）；坏 events.json 能被重建为合法文件。
 *   HC-10 JSON 预聚簇 {events:[{participants}]}：保留各自来源与 kind，source 配置名不覆盖参与者自带的。
 *   HC-11 CLI 端到端：本地 HTTP 服务发 RSS → hot.js add/sources/collect/top 全链路（真走 httpGetText）。
 *   HC-12 接线契约：cockpit_methods / ipc/cockpit / preload / runtime_parity BINDINGS / cockpit.js 抓取条 / 三语 7 键。
 *   HC-13 第 286 轮：预聚簇热点条目 JSON（{items:[{title, sourceNames, latestAt, links.original}]}，AIHOT hot-topics 形状）展开参与者；httpGetText 支持 gzip 响应。
 *   HC-14 第 287 轮：热榜条目点击 → 「热点详情」抽屉（renderHotDetailDrawer / hotItem / links.open / 来源清单 / 三语 6 键 / token-only 样式）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { execFile } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const hc = require("../hosts/shared/hot_collect");
const cs = require("../hosts/shared/cockpit_sources");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

async function main() {
const H = 3600 * 1000;
const AT = Date.parse("2026-12-20T12:00:00Z");
const NOW = Date.now(); // 采集主流程用真实时刻（第 260 轮 hot 源读盘时按 Date.now() 算窗口）
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "hot-collect-"));
let tmpN = 0;
const newRoot = () => { tmpN += 1; const r = path.join(tmpBase, "r" + tmpN); fs.mkdirSync(r, { recursive: true }); return r; };
const writeSources = (root, obj) => {
  const p = hc.hotPaths(root).sources;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, typeof obj === "string" ? obj : JSON.stringify(obj));
};
const readEvents = (root) => JSON.parse(fs.readFileSync(hc.hotPaths(root).events, "utf8"));

/* HC-01 */
check(hc.normKey("  GPT-6 发布！ ") === "gpt6发布", "HC-01 标题归一：去空白/标点、全角转半角、小写", hc.normKey("  GPT-6 发布！ "));
check(hc.normKey("ＡＢＣ　Ｄ") === "abcd", "HC-01 全角字母与全角空格归一", hc.normKey("ＡＢＣ　Ｄ"));
check(hc.normUrl("HTTPS://Example.com/a/?x=1#top") === "https://example.com/a", "HC-01 URL 去查询/锚点/尾斜杠、小写", hc.normUrl("HTTPS://Example.com/a/?x=1#top"));

/* HC-02 */
const r1 = newRoot();
check(hc.readSources(r1).code === "no_sources" && !hc.readSources(r1).ok, "HC-02 没配置 → no_sources");
writeSources(r1, "{ not json");
check(hc.readSources(r1).code === "bad_config", "HC-02 坏 JSON → bad_config");
writeSources(r1, [{ name: "", url: "https://a.com/f" }, { name: "只有名" }, { name: "坏地址", url: "ftp://x" }, { name: "好源", url: "https://a.com/feed.xml", kind: "signal", tier: "T1_5" }, { name: "重复", url: "https://a.com/feed.xml" }]);
const rs1 = hc.readSources(r1);
check(rs1.ok && rs1.sources.length === 1 && rs1.sources[0].name === "好源" && rs1.sources[0].kind === "signal" && rs1.sources[0].tier === "T1_5", "HC-02 只留合法源并保留 kind/tier", JSON.stringify(rs1));
check(rs1.dropped.length === 4, "HC-02 不合法条目进 dropped 明细", rs1.dropped.join(" | "));
writeSources(r1, []);
check(hc.readSources(r1).code === "bad_config", "HC-02 空配置 → bad_config");
writeSources(r1, { schema: "x", sources: [{ name: "对象形", url: "https://b.com/rss" }] });
check(hc.readSources(r1).ok && hc.readSources(r1).sources[0].kind === "editorial", "HC-02 {sources:[]} 形状可读、kind 默认 editorial");

/* HC-03 */
const r2 = newRoot();
check(hc.addSource(r2, { name: "", url: "https://a.com/f" }).ok === false, "HC-03 add 缺名拒绝");
check(hc.addSource(r2, { name: "A", url: "notaurl" }).ok === false, "HC-03 add 坏地址拒绝");
const a1 = hc.addSource(r2, { name: "A", url: "https://a.com/f", kind: "signal" });
const a2 = hc.addSource(r2, { name: "A2", url: "https://a.com/f" });
check(a1.ok && a1.added === true && a2.ok && a2.added === false && a2.sources.length === 1, "HC-03 add 落盘且同地址幂等");
const a3 = hc.addSource(r2, { name: "B", url: "https://b.com/f" });
check(a3.ok && a3.added && a3.sources.length === 2, "HC-03 第二个源加入");
const rm1 = hc.removeSource(r2, "A");
check(rm1.ok && rm1.removed && rm1.sources.length === 1 && rm1.sources[0].name === "B", "HC-03 remove 按名删");
check(hc.removeSource(r2, "不存在").removed === false, "HC-03 remove 找不到如实 false");

/* HC-04 解析 */
const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>
<item><title>GPT-6 发布</title><link>https://news.example.com/a</link><pubDate>Sun, 20 Dec 2026 10:00:00 GMT</pubDate></item>
<item><title>另一件事</title><link>https://news.example.com/b</link><description>desc</description></item>
</channel></rss>`;
const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
<entry><title>GPT-6 发布</title><link href="https://atom.example.com/x"/><updated>2026-12-20T09:00:00Z</updated></entry>
</feed>`;
const cfgA = { name: "量子位", kind: "editorial", tier: "T1" };
const rssItems = hc.parseHotPayload(RSS, cfgA);
check(rssItems.length === 2 && rssItems[0].title === "GPT-6 发布" && rssItems[0].source === "量子位" && rssItems[0].kind === "editorial" && rssItems[0].tier === "T1", "HC-04 RSS 出条目带来源/kind/tier", JSON.stringify(rssItems[0]));
check(rssItems[0].at && Number.isFinite(Date.parse(rssItems[0].at)) && rssItems[1].at === "", "HC-04 RSS 发布时间解析；没时间的留空", JSON.stringify(rssItems.map((x) => x.at)));
const atomItems = hc.parseHotPayload(ATOM, { name: "机器之心", kind: "signal" });
check(atomItems.length === 1 && atomItems[0].url === "https://atom.example.com/x" && atomItems[0].kind === "signal", "HC-04 Atom 出条目", JSON.stringify(atomItems[0]));
const jsonArr = hc.parseHotPayload(JSON.stringify([{ title: "JSON 事", url: "https://j.com/1", publishedAt: "2026-12-20T08:00:00Z" }]), cfgA);
check(jsonArr.length === 1 && jsonArr[0].title === "JSON 事" && Date.parse(jsonArr[0].at) === Date.parse("2026-12-20T08:00:00Z"), "HC-04 JSON 数组 + publishedAt 别名");
const jsonItems = hc.parseHotPayload(JSON.stringify({ items: [{ title: "列表事", link: "https://j.com/2", at: AT - H }] }), cfgA);
check(jsonItems.length === 1 && jsonItems[0].url === "https://j.com/2" && Number.isFinite(Date.parse(jsonItems[0].at)), "HC-04 {items} 形状 + link/at 别名");
const jsonEvents = hc.parseHotPayload(JSON.stringify({ events: [
  { id: "e1", title: "预聚簇事件", url: "https://j.com/e", participants: [{ source: "甲", at: "2026-12-20T10:00:00Z", kind: "editorial" }, { source: "乙", at: "2026-12-20T11:00:00Z", kind: "signal" }] },
  { id: "e2", title: "无参与者事件", url: "https://j.com/e2", at: "2026-12-20T10:00:00Z" },
] }), cfgA);
check(jsonEvents.length === 3 && jsonEvents[0].source === "甲" && jsonEvents[1].source === "乙" && jsonEvents[1].kind === "signal" && jsonEvents[2].source === "量子位", "HC-04 {events} 预聚簇：参与者保留自带来源/kind，缺参与者回落配置源", JSON.stringify(jsonEvents.map((x) => x.source + ":" + x.kind)));
check(hc.parseHotPayload("", cfgA).length === 0 && hc.parseHotPayload("<html>不是 feed</html>", cfgA).length === 0, "HC-04 空/非 feed → []");

/* HC-05 归并 */
const items5 = [
  { title: "GPT-6 发布！", url: "https://a.com/1", at: "2026-12-20T10:00:00Z", source: "A", kind: "editorial", tier: "T1" },
  { title: "gpt6  发布", url: "https://b.com/9", at: "2026-12-20T11:00:00Z", source: "B", kind: "signal", tier: "" },
  { title: "另一件事", url: "https://a.com/2", at: "2026-12-20T10:30:00Z", source: "A", kind: "editorial", tier: "" },
];
const c5 = hc.clusterItems(items5, { nowMs: AT });
const ev5 = c5.find((e) => /GPT-6/.test(e.title));
check(c5.length === 2 && ev5 && ev5.participants.length === 2 && ev5.participants.map((p) => p.source).join(",") === "A,B", "HC-05 同归一标题跨源 → 一个事件两组参与者", JSON.stringify(c5.map((e) => e.title + ":" + e.participants.length)));
check(ev5.id.startsWith("ev-") && ev5.id.length === 13 && ev5.id === hc.clusterItems(items5, { nowMs: AT + 5 * H }).find((e) => /GPT-6/.test(e.title)).id, "HC-05 事件 id 确定性（与抓取时刻无关）");
const dup5 = hc.clusterItems([
  { title: "同源重复", url: "https://a.com/x?utm=1", at: "2026-12-20T10:00:00Z", source: "A" },
  { title: "同源重复", url: "https://a.com/x", at: "2026-12-20T10:00:00Z", source: "A" },
], { nowMs: AT });
check(dup5.length === 1 && dup5[0].participants.length === 1, "HC-05 同源 + 同归一 URL + 同刻去重", JSON.stringify(dup5[0].participants));
const explicit = hc.clusterItems([
  { title: "标题甲", url: "https://a.com/1", at: "2026-12-20T10:00:00Z", source: "A", event: "同一个事" },
  { title: "标题乙", url: "https://b.com/2", at: "2026-12-20T10:10:00Z", source: "B", event: "同一个事" },
], { nowMs: AT });
check(explicit.length === 1 && explicit[0].participants.length === 2, "HC-05 显式 event 键把不同标题归同一事件");
const noTime = hc.clusterItems([{ title: "没时间", url: "https://a.com/n", source: "A" }], { nowMs: AT });
check(noTime.length === 1 && Date.parse(noTime[0].participants[0].at) === AT, "HC-05 缺时间按抓取时间记");
const future = hc.clusterItems([{ title: "未来时间", url: "https://a.com/f", at: AT + 10 * H, source: "A" }], { nowMs: AT });
check(future.length === 1 && Date.parse(future[0].participants[0].at) === AT, "HC-05 未来时间钳到抓取时间（不被 48h 窗口误丢）");
const noSource = hc.clusterItems([{ title: "无来源", url: "https://a.com/n" }], { nowMs: AT });
check(noSource.length === 0, "HC-05 缺来源的条目不造事件");

/* HC-06 合并窗口 */
const existing6 = [
  { id: "ev-old", title: "老事件", url: "", participants: [{ source: "A", at: new Date(AT - 50 * H).toISOString(), kind: "editorial" }] },
  { id: "ev-live", title: "活事件", url: "", participants: [{ source: "A", at: new Date(AT - 10 * H).toISOString(), kind: "signal" }] },
  { id: "ev-half", title: "半活事件", url: "", participants: [
    { source: "A", at: new Date(AT - 60 * H).toISOString(), kind: "editorial" },
    { source: "B", at: new Date(AT - 2 * H).toISOString(), kind: "editorial" },
  ] },
];
const incoming6 = [
  { id: "ev-live", title: "活事件", url: "https://x.com/1", participants: [{ source: "A", at: new Date(AT - 10 * H).toISOString(), kind: "editorial" }, { source: "C", at: new Date(AT - 1 * H).toISOString(), kind: "editorial" }] },
];
const m6 = hc.mergeEvents(existing6, incoming6, { nowMs: AT });
const live6 = m6.find((e) => e.id === "ev-live");
check(!m6.some((e) => e.id === "ev-old"), "HC-06 窗口外的事件（无在窗参与者）丢掉");
const half6 = m6.find((e) => e.id === "ev-half");
check(half6 && half6.participants.length === 1 && half6.participants[0].source === "B", "HC-06 事件只保留窗口内参与者（60h 前的 A 丢掉）", JSON.stringify(half6));
check(live6 && live6.participants.length === 2 && live6.url === "https://x.com/1", "HC-06 同 id 合参与者、同 source 同刻 editorial 优先 signal", JSON.stringify(live6));
check(m6[0].id === "ev-live" || m6[0].id === "ev-half", "HC-06 按最近报道时间倒序", m6.map((e) => e.id).join(","));
const editorialWins = hc.mergeEvents([], [{ id: "e", title: "T", participants: [{ source: "A", at: AT - H, kind: "signal" }, { source: "A", at: AT - H, kind: "editorial" }] }], { nowMs: AT });
check(editorialWins[0].participants.length === 1 && editorialWins[0].participants[0].kind === "editorial", "HC-06 同 source 同刻 editorial 优先");

/* HC-07 collectHot 主流程（注入 fetchText，不联网） */
const r7 = newRoot();
let fetchCalls = 0;
const noSrcRes = await hc.collectHot({ dataRoot: r7, nowMs: AT, fetchText: async () => { fetchCalls++; return { ok: true, text: RSS }; } });
check(noSrcRes.ok === false && noSrcRes.code === "no_sources" && fetchCalls === 0, "HC-07 没配源时绝不联网");
writeSources(r7, [
  { name: "量子位", url: "https://a.example.com/rss", kind: "editorial", tier: "T1" },
  { name: "机器之心", url: "https://b.example.com/atom", kind: "signal", tier: "T1_5" },
]);
const rssAtNow = RSS.replace("Sun, 20 Dec 2026 10:00:00 GMT", new Date(NOW - H).toUTCString()).replace(/<item><title>另一件事[\s\S]*?<\/item>/, "");
const atomAtNow = ATOM.replace("2026-12-20T09:00:00Z", new Date(NOW - 2 * H).toISOString());
const fetch7 = async (url) => (url.includes("a.example.com") ? { ok: true, text: rssAtNow } : { ok: true, text: atomAtNow });
const res7 = await hc.collectHot({ dataRoot: r7, nowMs: NOW, fetchText: fetch7 });
check(res7.ok === true && res7.state === "ok" && res7.events === 1 && res7.qualified === 1 && res7.written === true, "HC-07 两源同题 → 1 个事件、1 个成形、已写盘", JSON.stringify(res7));
check(res7.sources.length === 2 && res7.sources.every((s) => s.ok && s.count >= 1), "HC-07 逐源健康度：都成功且条数对");
const ev7 = readEvents(r7);
check(ev7.schema === "bitbot.hot.events/v1" && ev7.updated_at === new Date(NOW).toISOString() && ev7.events.length === 1, "HC-07 events.json 带 schema / updated_at / events", JSON.stringify(Object.keys(ev7)));
check(ev7.events[0].participants.length === 2 && ev7.events[0].participants.map((p) => p.source).sort().join(",") === "机器之心,量子位", "HC-07 事件两个独立来源", JSON.stringify(ev7.events[0].participants));
const snap7 = cs.collectAll(r7, ["hot"]).hot;
check(snap7.ok === true && snap7.state === "ok" && snap7.data.entries.length === 1 && snap7.data.entries[0].participants === 2 && snap7.data.entries[0].rank === 1, "HC-07 第 260 轮 hot 源直接读出热榜（采集与源对上）", JSON.stringify(snap7).slice(0, 240));

/* HC-08 部分失败 / 全部失败不覆盖 */
const r8 = newRoot();
writeSources(r8, [{ name: "好的源", url: "https://ok.example.com/rss" }, { name: "坏的源", url: "https://bad.example.com/rss" }]);
const res8 = await hc.collectHot({
  dataRoot: r8, nowMs: NOW,
  fetchText: async (url) => (url.includes("ok.example.com") ? { ok: true, text: rssAtNow } : { ok: false, error: "timeout" }),
});
check(res8.ok === true && res8.sources.find((s) => s.name === "坏的源").ok === false && res8.sources.find((s) => s.name === "坏的源").error === "抓取超时", "HC-08 一个源超时：另一个照常，坏源记人话", JSON.stringify(res8.sources));
check(res8.state === "warn" && res8.qualified === 0 && res8.events >= 1, "HC-08 只有单源 → 抓到事件但未成形 → warn", JSON.stringify({ state: res8.state, events: res8.events }));
const goodFile = fs.readFileSync(hc.hotPaths(r8).events, "utf8");
writeSources(r8, [{ name: "全坏", url: "https://dead.example.com/rss" }]);
const res8b = await hc.collectHot({ dataRoot: r8, nowMs: NOW, fetchText: async () => ({ ok: false, error: "http_503" }) });
check(res8b.ok === false && res8b.code === "all_failed" && res8b.written === false, "HC-08 全部失败 → ok:false / all_failed / 未写盘", JSON.stringify(res8b));
check(fs.readFileSync(hc.hotPaths(r8).events, "utf8") === goodFile, "HC-08 全部失败不覆盖既有 events.json");
check(res8b.sources[0].error === "源地址返回 503", "HC-08 HTTP 状态转人话", res8b.sources[0].error);

/* HC-09 干跑 / 幂等 / 坏文件重建 */
const r9 = newRoot();
writeSources(r9, [{ name: "量子位", url: "https://a.example.com/rss" }, { name: "机器之心", url: "https://b.example.com/atom" }]);
const dry9 = await hc.collectHot({ dataRoot: r9, nowMs: NOW, dryRun: true, fetchText: fetch7 });
check(dry9.ok && dry9.qualified === 1 && dry9.written === false && !fs.existsSync(hc.hotPaths(r9).events), "HC-09 干跑不写盘");
await hc.collectHot({ dataRoot: r9, nowMs: NOW, fetchText: fetch7 });
const again9 = await hc.collectHot({ dataRoot: r9, nowMs: NOW + 10 * 60 * 1000, fetchText: fetch7 });
const ev9 = readEvents(r9);
check(again9.ok && ev9.events.length === 1 && ev9.events[0].participants.length === 2, "HC-09 重复采集幂等：还是 1 个事件 2 个参与者（不重复加）", JSON.stringify({ ev: ev9.events.length, p: ev9.events[0].participants.length }));
fs.writeFileSync(hc.hotPaths(r9).events, "{ broken");
const rebuild9 = await hc.collectHot({ dataRoot: r9, nowMs: NOW, fetchText: fetch7 });
check(rebuild9.ok && rebuild9.prev_ok === false && readEvents(r9).events.length === 1, "HC-09 坏的 events.json 被本次采集重建为合法文件", JSON.stringify({ prev_ok: rebuild9.prev_ok }));
const r9b = newRoot();
writeSources(r9b, [{ name: "同题不同地址", url: "https://c.example.com/json" }]);
const json9 = await hc.collectHot({ dataRoot: r9b, nowMs: NOW, fetchText: async () => ({ ok: true, text: JSON.stringify({ events: [{ id: "ev-json", title: "预聚簇事", participants: [{ source: "甲", at: new Date(NOW - H).toISOString(), kind: "editorial" }, { source: "乙", at: new Date(NOW - 2 * H).toISOString(), kind: "signal" }] }] }) }) });
check(json9.ok && json9.qualified === 1 && readEvents(r9b).events[0].participants.map((p) => p.source).sort().join(",") === "乙,甲", "HC-10 JSON 预聚簇源直接成形（两个自带来源）", JSON.stringify(json9));

/* HC-11 CLI 端到端：本地 HTTP 服务发 RSS */
const r11 = newRoot();
const srv = http.createServer((req, res) => {
  if (req.url === "/a.xml") { res.writeHead(200, { "Content-Type": "application/rss+xml" }); res.end(rssAtNow); return; }
  if (req.url === "/b.xml") { res.writeHead(200, { "Content-Type": "application/atom+xml" }); res.end(atomAtNow); return; }
  res.writeHead(404); res.end("nope");
});
await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
const port = srv.address().port;
const cli = path.join(ROOT, "scripts", "hot.js");
/* 本地 HTTP 服务与 CLI 子进程在同一事件循环里：必须异步等子进程，不能用 execFileSync 把服务堵死。 */
  const run = (args) => new Promise((resolve, reject) => {
    execFile(process.execPath, [cli].concat(args), { encoding: "utf8", timeout: 20000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || (err && err.message) || err)));
      else resolve(stdout);
    });
  });
try {
  await run(["add", "--name", "本地A", "--url", "http://127.0.0.1:" + port + "/a.xml", "--root", r11]);
  await run(["add", "--name", "本地B", "--url", "http://127.0.0.1:" + port + "/b.xml", "--kind", "signal", "--root", r11]);
  const srcOut = await run(["sources", "--root", r11, "--json"]);
  const srcJson = JSON.parse(srcOut);
  check(srcJson.ok && srcJson.sources.length === 2, "HC-11 CLI add/sources：两个本地源");
  const colOut = await run(["collect", "--root", r11, "--json"]);
  const colJson = JSON.parse(colOut);
  check(colJson.ok === true && colJson.events === 1 && colJson.written === true, "HC-11 CLI collect 真走 HTTP 抓取并写 events.json", colOut.slice(0, 240));
  const topOut = await run(["top", "--root", r11, "--json"]);
  const topJson = JSON.parse(topOut);
  check(topJson.entries.length === 1 && topJson.entries[0].participants === 2, "HC-11 CLI top 读出热榜 1 条 2 源", topOut.slice(0, 200));
  const textOut = await run(["top", "--root", r11]);
  check(/1\.\s/.test(textOut) && /源/.test(textOut), "HC-11 CLI top 人读输出含排名与来源数", textOut);
} catch (err) {
  bad("HC-11 CLI 端到端", String((err && err.message) || err));
} finally {
  srv.close();
}

/* HC-13 第 286 轮：预聚簇「热点条目」JSON（AIHOT /api/v1/hot-topics 形状）+ gzip 压缩响应 */
const AIHOT_SHAPE = { schemaVersion: 1, count: 2, items: [
  { rank: 1, id: "i1", storyPublicId: "st-1", title: "某模型发布", source: { name: "甲媒体" }, links: { aihot: "https://aihot.news/items/i1", original: "https://ex.com/a", story: "https://aihot.news/story/st-1" }, sourceCount: 2, signalCount: 3, participantCount: 3, sourceNames: ["甲媒体", "乙媒体", "甲媒体"], latestAt: new Date(NOW - H).toISOString() },
  { rank: 2, id: "i2", storyPublicId: "st-2", title: "单源条目", source: { name: "丙媒体" }, links: { original: "https://ex.com/b" }, sourceCount: 1, signalCount: 0, participantCount: 1, sourceNames: ["丙媒体"], latestAt: new Date(NOW - 2 * H).toISOString() },
] };
const aihotItems = hc.parseHotPayload(JSON.stringify(AIHOT_SHAPE), { name: "AIHOT 热榜", kind: "editorial", tier: "T1" });
const aihotEv1 = aihotItems.filter((x) => x.event === "st-1");
check(aihotItems.length === 3 && aihotEv1.length === 2 && aihotEv1.map((x) => x.source).sort().join(",") === "乙媒体,甲媒体", "HC-13 预聚簇 items 展开参与者：sourceNames 去重、事件键取 storyPublicId", JSON.stringify(aihotItems.map((x) => x.source + ":" + x.event)));
const aihotEv2 = aihotItems.filter((x) => x.event === "st-2");
check(aihotItems.every((x) => x.kind === "editorial" && x.tier === "T1") && aihotEv1.every((x) => x.url === "https://ex.com/a") && aihotEv2.length === 1 && aihotEv2[0].url === "https://ex.com/b" && aihotEv1.every((x) => Date.parse(x.at) === NOW - H) && Date.parse(aihotEv2[0].at) === NOW - 2 * H, "HC-13 参与者继承源配置 kind/tier，链接取 links.original、时间取 latestAt", JSON.stringify(aihotItems[0]));
const r13 = newRoot();
writeSources(r13, [{ name: "AIHOT 热榜", url: "https://aihot.example.com/api/v1/hot-topics", kind: "editorial", tier: "T1" }]);
const c13 = await hc.collectHot({ dataRoot: r13, nowMs: NOW, fetchText: async () => ({ ok: true, text: JSON.stringify(AIHOT_SHAPE) }) });
const ev13 = readEvents(r13);
const top13 = ev13.events.find((e) => e.title === "某模型发布");
check(c13.ok && c13.qualified === 1 && ev13.events.length === 2 && top13 && top13.participants.length === 2 && ev13.events.some((e) => e.title === "单源条目"), "HC-13 预聚簇源经 collectHot 直接成形 1 条热榜（≥2 独立来源；单源条目不进榜但留档）", JSON.stringify({ q: c13.qualified, ev: ev13.events.length, p: top13 && top13.participants.length }));
/* 普通 {items:[{标题…}]} 源不受影响（无 sourceNames 仍按文章条目看） */
const plain13 = hc.parseHotPayload(JSON.stringify({ items: [{ title: "普通条目", url: "https://ex.com/n", at: new Date(NOW - H).toISOString() }] }), { name: "普通源", kind: "editorial", tier: "" });
check(plain13.length === 1 && plain13[0].source === "普通源" && plain13[0].event === "", "HC-13 没有 sourceNames 的 items 仍按单条文章解析（不误当预聚簇）", JSON.stringify(plain13));
/* gzip：本地 HTTP 服务发 Content-Encoding: gzip 的 JSON，走真 httpGetText（CLI collect） */
const zlib13 = require("zlib");
const r13b = newRoot();
const srv13 = http.createServer((req, res) => {
  if (req.url === "/hot.json") {
    const body = zlib13.gzipSync(Buffer.from(JSON.stringify(AIHOT_SHAPE)));
    res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
    res.end(body);
    return;
  }
  res.writeHead(404); res.end("nope");
});
await new Promise((resolve) => srv13.listen(0, "127.0.0.1", resolve));
const port13 = srv13.address().port;
try {
  await run(["add", "--name", "本地热榜", "--url", "http://127.0.0.1:" + port13 + "/hot.json", "--root", r13b]);
  const out13 = JSON.parse(await run(["collect", "--root", r13b, "--json"]));
  check(out13.ok === true && out13.qualified === 1 && out13.written === true, "HC-13 CLI collect 真走 httpGetText 能解 gzip 响应并成形热榜", JSON.stringify(out13).slice(0, 240));
} catch (err) {
  bad("HC-13 gzip CLI 端到端", String((err && err.message) || err));
} finally {
  srv13.close();
}

/* HC-12 接线契约 */
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const methods = read("hosts/shared/cockpit_methods.js");
check(/methods\.set\("cockpit\.hotCollect",\s*\{\s*write: true,/.test(methods) && methods.includes('require("./hot_collect")'), "HC-12 运行时方法 cockpit.hotCollect（write:true）在 cockpit_methods");
check(/ipcMain\.handle\("bitbot:cockpit:hotCollect"/.test(read("hosts/desktop/ipc/cockpit.js")), "HC-12 桌面 IPC 通道 bitbot:cockpit:hotCollect");
const preload = read("hosts/desktop/preload.js");
check(preload.includes('"bitbot:cockpit:hotCollect": "cockpit.hotCollect"') && /cockpitHotCollect: \(payload\) => invoke\("bitbot:cockpit:hotCollect"/.test(preload), "HC-12 preload 桥表 + cockpitHotCollect 暴露");
check(/cockpitHotCollect: "cockpit\.hotCollect"/.test(read("scripts/prove_runtime_parity.js")), "HC-12 runtime parity 绑定表登记");
const ui = read("hosts/desktop/features/cockpit.js");
check(ui.includes("async function fetchHot()") && ui.includes("window.bitbot.cockpitHotCollect") && ui.includes("function renderHotBar(card)") && ui.includes("if (hotCapable) renderHotBar(card);"), "HC-12 驾驶舱热点卡有抓取条并调 cockpitHotCollect");
check(ui.includes('wbHotFetch') && ui.includes("wbHotFetching") && ui.includes("wbHotFetchDone") && ui.includes("wbHotFetchDonePartial") && ui.includes("wbHotNoSources") && ui.includes("wbHotBadConfig") && ui.includes("wbHotFetchFail"), "HC-12 抓取条文案全走 i18n 键");
check(!/抓取热点|正在抓取|没抓到/.test(ui.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")), "HC-12 cockpit.js 不硬编码可见中文文案");
const css = read("hosts/desktop/features/cockpit.css");
check(css.includes(".cp-hot-bar") && css.includes(".cp-hot-msg") && !/#[0-9a-fA-F]{3,6}\b|rgba?\(/.test(css.slice(css.indexOf(".cp-hot-bar") - 200, css.indexOf(".cp-hot-msg.cp-src-err") + 80)), "HC-12 抓取条样式只用 token（无裸色值）");
const sb = { window: {} };
new Function("window", read("hosts/desktop/i18n_dict.js"))(sb.window);
const dict = sb.window.__bitbotI18nDict || {};
const HOTB = ["wbHotFetch", "wbHotFetching", "wbHotFetchDone", "wbHotFetchDonePartial", "wbHotNoSources", "wbHotBadConfig", "wbHotFetchFail"];
const miss = [];
for (const loc of ["zh-CN", "zh-TW", "en"]) for (const k of HOTB) if (!dict[loc] || !(k in dict[loc])) miss.push(loc + ":" + k);
check(miss.length === 0, "HC-12 抓取条三语 7 键齐全", miss.join(","));
const CJK = /[一-鿿]/;
check(HOTB.filter((k) => dict.en && CJK.test(String(dict.en[k] || ""))).length === 0, "HC-12 en 词条无中文");
check(/cockpit\.css\?v=20261231c/.test(read("hosts/desktop/index.html")) && /features\/index\.js\?v=20261222b/.test(read("hosts/desktop/index.html")), "HC-12 index.html 版本号已 bump（cockpit.css / features/index.js）");

/* HC-14 第 287 轮：热榜条目点击 → 「热点详情」抽屉（排名/热度/来源清单/打开原文/加入选题池）接线与三语 */
check(ui.includes("function renderHotDetailDrawer") && ui.includes("function hotEntryById") && ui.includes('kind: "hotItem"') && ui.includes("renderHotDetailDrawer(drawer, d.id)") && ui.includes("hotItem: \"wbHotDetailTitle\""), "HC-14 热点详情抽屉：按 id 读真实热榜条目，DRAWER_TITLE 与分发接线齐全");
check(ui.includes('cp-heat-main') && ui.includes('main.addEventListener("click", () => { state.drawer = { kind: "hotItem", id: String(it.id) }; render(); })') && !/cp-heat-row[^]*?row\.addEventListener\("click"/.test(ui), "HC-14 热榜条目整行按钮（.cp-heat-main）点开详情抽屉，+ 加选题池按钮独立不嵌套");
check(ui.includes('window.bitbot.links.open({ url: String(it.url), source: "cockpit-hot" })') && /if \(it\.url\)/.test(ui), "HC-14 打开原文走归壳 links.open（仅当有条目 url），不直接碰 shell");
check(ui.includes("T(\"wbHotDetailRank\"") && ui.includes("T(\"wbHotDetailSources\"") && ui.includes("T(\"wbHotDetailTime\"") && ui.includes("T(\"wbHotDetailOpen\"") && ui.includes("T(\"wbHotDetailGone\"") && ui.includes("source_names"), "HC-14 详情抽屉展示排名/热度/趋势/参与来源清单/更新时间与失效空态，全部走 i18n");
const DET = ["wbHotDetailTitle", "wbHotDetailRank", "wbHotDetailSources", "wbHotDetailTime", "wbHotDetailOpen", "wbHotDetailGone"];
const missDet = [];
for (const loc of ["zh-CN", "zh-TW", "en"]) for (const k of DET) if (!dict[loc] || !(k in dict[loc])) missDet.push(loc + ":" + k);
check(missDet.length === 0, "HC-14 热点详情三语 6 键齐全", missDet.join(","));
check(DET.filter((k) => dict.en && CJK.test(String(dict.en[k] || ""))).length === 0, "HC-14 en 详情词条无中文");
const detCss = css.slice(css.indexOf(".cp-heat-main"), css.indexOf(".cp-hot-det-time") + 160);
check(css.includes(".cp-heat-main") && css.includes(".cp-hot-det-title") && css.includes(".cp-hot-det-srcs") && !/#[0-9a-fA-F]{3,6}\b|rgba?\(/.test(detCss), "HC-14 热点行可点样式 + 详情抽屉样式只用 token（无裸色值）");

  console.log(`prove_hot_collect: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("prove_hot_collect 异常: " + String((err && err.stack) || err));
  process.exit(1);
});