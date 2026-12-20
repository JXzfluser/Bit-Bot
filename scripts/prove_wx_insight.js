#!/usr/bin/env node
"use strict";

/**
 * prove_wx_insight — 历史数据 → 诊断 → 下一篇计划 这条回路真的能跑。
 *
 * 用临时 dataRoot + 假 mp 客户端，不碰真账号、不发网络请求。
 * 判据：
 *   A 导入路径（未认证号拿不到接口时唯一活路）能读 CSV/JSON
 *   B 接口失败要落「诊断」，且不能冲掉已导入的历史
 *   C 接口成功时按标题把阅读数并进发布列表
 *   D 诊断出的数必须和样本对得上（阅读中位数、带图对比）
 *   E 计划要给「依据」，池子空也不许编题
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const REPO = path.resolve(__dirname, "..");
const { createWechatInsight } = require(path.join(REPO, "hosts/shared/wechat_insight"));
const { sha1Text } = require(path.join(REPO, "hosts/shared/wechat_readiness"));

let pass = 0;
let fail = 0;
const ok = (m) => {
  pass++;
  console.log("  ✓ " + m);
};
const bad = (m, d) => {
  fail++;
  console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 240) : ""));
};

(async () => {
console.log("wx insight proof");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-insight-"));
const wxmp = path.join(root, "wechat-mp");
const articles = path.join(wxmp, "articles");
fs.mkdirSync(articles, { recursive: true });

function mkArticle(id, props) {
  const dir = path.join(articles, id);
  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  const p = props || {};
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({
    id,
    title: p.title || id,
    kind: p.kind || "结果拆解",
    stage: p.stage || "publish",
    created_at: "2026-12-10T00:00:00.000Z",
    updated_at: "2026-12-11T00:00:00.000Z",
  }));
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
    title: p.title || id,
    digest: p.digest === false ? "" : "一句话说明",
    cards: p.cards ? Array.from({ length: p.cards }, (_, i) => "cards/c" + i + ".png") : [],
  }));
  const draft = p.ready ? "# " + (p.title || id) + "\n\n正文段落，够过审稿。" : "";
  fs.writeFileSync(path.join(dir, "review.json"), JSON.stringify({
    stats: { chars: p.chars || 900, tables: p.tables || 0, lists: p.lists || 4 },
    humanness: { score: p.humanness || 86 },
    blockers: [],
    warns: p.warn ? [{ code: "title_not_result", level: "warn" }] : [],
    ok: p.ready === true,
    draft_sha1: p.ready === true ? sha1Text(draft) : undefined,
  }));
  if (p.ready) {
    fs.writeFileSync(path.join(dir, "draft.md"), draft);
    fs.writeFileSync(path.join(dir, "article.html"), "<p>正文</p>");
    fs.writeFileSync(path.join(dir, "publish.json"), JSON.stringify({ mode: "draft", media_id: "m-" + id }));
  }
}
mkArticle("a-with-cards", { title: "带图的那篇", cards: 4, ready: true });
mkArticle("a-no-cards", { title: "没配图的那篇", cards: 0, warn: true });
mkArticle("a-waiting", { title: "还在等的那篇", cards: 0, stage: "design" });

fs.writeFileSync(path.join(wxmp, "topics.json"), JSON.stringify([
  { id: "t1", title: "低分题", kind: "实测", score: 3, evidence: "harness/reports/x.md" },
  { id: "t2", title: "高分题", kind: "结果拆解", score: 5, evidence: "harness/reports/y.md" },
  { id: "t3", title: "已挂稿的题", kind: "实测", score: 5, article_id: "a-with-cards" },
]));

/* ---- A 导入路径 ---- */
const csv = path.join(root, "export.csv");
fs.writeFileSync(csv, [
  "标题,发布时间,阅读量,分享",
  "带图的那篇,2026-12-01,320,12",
  "没配图的那篇,2026-12-05,120,3",
  "一篇没在本机的旧稿,2026-11-20,88,1",
].join("\n"));

const ins = createWechatInsight({ dataRoot: root, mp: null });
{
  const r = ins.importHistory(csv);
  const h = ins.readHistory();
  if (r.ok && r.total === 3 && r.with_read === 3 && h.published.length === 3 && h.source.indexOf("import:") === 0) {
    ok("A1 CSV 导入：3 篇、3 条阅读、来源记成 import");
  } else bad("A1", JSON.stringify({ r, n: h.published.length, src: h.source }));
}

{
  const jsonFile = path.join(root, "export.json");
  fs.writeFileSync(jsonFile, JSON.stringify([{ title: "JSON 稿", at: "2026-12-08", read: 210 }]));
  const r = createWechatInsight({ dataRoot: root, mp: null }).importHistory(jsonFile);
  if (r.ok && r.total === 1 && r.with_read === 1) ok("A2 JSON 导入可用");
  else bad("A2", JSON.stringify(r));
  /* 恢复 CSV 版本供后续判据用 */
  createWechatInsight({ dataRoot: root, mp: null }).importHistory(csv);
}

/* ---- B 接口失败：落诊断、不冲掉导入 ---- */
{
  const stub = { freepublishList: async () => ({ ok: false, code: 48001, hint: "未认证订阅号不支持发布接口" }) };
  const r = await createWechatInsight({ dataRoot: root, mp: stub }).syncHistory({ days: 30 });
  const h = ins.readHistory();
  if (!r.ok && r.code === 48001 && /history --import/.test(r.fallback || "")) ok("B1 接口 48001 如实报错并给导入兜底");
  else bad("B1", JSON.stringify(r));
  if (h.published.length === 3 && h.api_diagnosis && h.api_diagnosis.code === 48001) ok("B2 诊断落盘且没冲掉已导入的 3 篇");
  else bad("B2", JSON.stringify({ n: h.published.length, d: h.api_diagnosis }));
}

/* ---- C 接口成功：按标题并阅读数 ---- */
{
  const stub = {
    freepublishList: async () => ({
      ok: true,
      total: 2,
      items: [
        { media_id: "m1", update_time: 1796000000, content: { news_item: [{ title: "带图的那篇 " }] } },
        { media_id: "m2", update_time: 1795900000, content: { news_item: [{ title: "没配图的那篇" }] } },
      ],
    }),
    articleTotal: async () => ({
      ok: true,
      list: [
        { detail: [{ title: "带图的那篇", int_page_read_count: 300, share_count: 11 }] },
        { detail: [{ title: "没配图的那篇", int_page_read_count: 100, share_count: 2 }] },
      ],
    }),
  };
  const r = await createWechatInsight({ dataRoot: root, mp: stub }).syncHistory({ days: 30 });
  const h = ins.readHistory();
  const byTitle = new Map(h.published.map((p) => [p.title, p]));
  const a = byTitle.get("带图的那篇");
  if (r.ok && /freepublish/.test(h.source) && a && a.read === 300 && a.share === 11) ok("C1 接口成功：标题归一化后阅读数并入（尾部空格也能对上）");
  else bad("C1", JSON.stringify({ ok: r.ok, src: h.source, read: a && a.read, share: a && a.share }));
  if (h.api_diagnosis === undefined || h.api_diagnosis === null) ok("C2 成功后不带过期诊断");
  else bad("C2", JSON.stringify(h.api_diagnosis));
}

/* ---- D 诊断数与样本对得上 ---- */
{
  const d = ins.computeInsight();
  const good =
    d.history.published === 2 &&
    d.history.with_read === 2 &&
    d.reads.median === 200 &&
    d.formats.with_cards.avg_read === 300 &&
    d.formats.no_cards.avg_read === 100 &&
    d.local.waiting_without_cards === 2 &&
    d.local.ready === 1 &&
    d.local.not_ready === 2 &&
    d.local.title_warn === 1 &&
    d.notes.length >= 2;
  if (good) ok("D1 诊断：中位数 200、带图均 300 vs 不带图 100、待发无图 2、可推箱 1 / 在稿未就绪 2、标题告警 1");
  else bad("D1", JSON.stringify({ h: d.history, r: d.reads, f: d.formats, l: d.local, notes: d.notes.length }));

  const text = ins.formatInsight(d);
  if (/阅读中位数 200/.test(text) && /没配图/.test(text)) ok("D2 人话版包含关键数，不甩 JSON");
  else bad("D2", text);
}

/* ---- E 计划：带依据、不编题 ---- */
{
  const p = ins.planNext({ n: 3 });
  const first = p.plan[0] || {};
  const clean = p.plan.every((x) => x.title && Array.isArray(x.why) && x.why.length && Array.isArray(x.evidence));
  if (clean && p.plan.length >= 1 && first.source === "topic_pool" && first.topic_id === "t2") {
    ok("E1 选题池按 score 排序，已挂稿的题不重复出现，每条都带 why/evidence");
  } else bad("E1", JSON.stringify(p.plan.map((x) => [x.source, x.topic_id, x.title])));
  if (/带图均值更高/.test((p.rules || []).join(""))) ok("E2 形态规则引用真实对比数");
  else bad("E2", JSON.stringify(p.rules));
  /* 口径收口：plan 规则行只把 machine_ready 叫「可推箱」，未就绪单列，不与北极星打架。 */
  const rulesText = (p.rules || []).join(" ");
  if (/可推箱 1 篇/.test(rulesText) && /2 篇在稿未就绪/.test(rulesText)) ok("E2b plan 规则行区分可推箱 1 / 在稿未就绪 2");
  else bad("E2b", rulesText);
  if (!/等发表/.test(rulesText)) ok("E2c 规则行不再用笼统的「等发表」");
  else bad("E2c", rulesText);
}

{
  /* 空池子：只许给「缺口题」，且缺口必须指回真实数字 */
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-insight-empty-"));
  fs.mkdirSync(path.join(empty, "wechat-mp", "articles"), { recursive: true });
  const p = createWechatInsight({ dataRoot: empty, mp: null }).planNext({ n: 3 });
  const allGap = p.plan.every((x) => x.source === "gap");
  const noFabrication = p.plan.every((x) => String(x.why.join(" ")).match(/\d/));
  if (p.ok && allGap && noFabrication && p.plan.length >= 1) ok("E3 无数据时只给缺口题，且理由里必须有数字");
  else bad("E3", JSON.stringify(p.plan));
  if (p.history_ready === false) ok("E4 没历史就明说 history_ready=false");
  else bad("E4", String(p.history_ready));
}

/* ---- G 复盘回流：retro 结论进候选 + planNext 写回 topics.json（第 259 轮） ---- */
{
  const retroDir = path.join(articles, "a-with-cards");
  fs.writeFileSync(path.join(retroDir, "retro.json"), JSON.stringify({
    article_id: "a-with-cards",
    at: "2026-12-12T00:00:00.000Z",
    verdict: "partial",
    conclusion: "部分指标过线：没过的项对照下一篇改，过线的做法保留。",
    metrics: { read: 320, share: 12, comment: 2, followers: 1 },
    meta: { title: "带图的那篇", kind: "判断复盘", cards: 4 },
    keep: ["审稿通过"],
    change: ["48 小时阅读未到线"],
    evidence: ["metrics.json", "review.json", "meta.json"],
  }));

  const before = JSON.parse(fs.readFileSync(path.join(wxmp, "topics.json"), "utf8"));
  const beforeCount = before.length;
  const g = createWechatInsight({ dataRoot: root, mp: null });
  const g1 = g.planNext({ n: 5, persist: true });
  const after = JSON.parse(fs.readFileSync(path.join(wxmp, "topics.json"), "utf8"));

  const retroItem = g1.plan.find((x) => x.source === "retro");
  const retroTopic = after.find((t) => t.source === "retro");
  if (g1.ok && retroItem && /复盘《带图的那篇》/.test(retroItem.title) &&
    Array.isArray(retroItem.evidence) && /retro\.json$/.test(retroItem.evidence[0]) &&
    retroTopic && retroTopic.title === retroItem.title && retroTopic.plan_at) {
    ok("G1 复盘结论生成 retro 候选并写回 topics.json（带 evidence 与 plan_at）");
  } else bad("G1", JSON.stringify({ plan: g1.plan.map((x) => [x.source, x.title]), topics: after.map((t) => [t.source, t.title]) }));

  if (g1.persisted.length === after.length - beforeCount &&
    g1.skipped_dup === g1.plan.length - g1.persisted.length) {
    ok("G2 新候选落池、池内已存在题计入跳过，条数对得上");
  } else bad("G2", JSON.stringify({ persisted: g1.persisted.length, plan: g1.plan.length, skipped: g1.skipped_dup, after: after.length, before: beforeCount }));

  const g2 = g.planNext({ n: 5, persist: true });
  const after2 = JSON.parse(fs.readFileSync(path.join(wxmp, "topics.json"), "utf8"));
  if (g2.persisted.length === 0 && g2.skipped_dup === g2.plan.length && after2.length === after.length) {
    ok("G3 重复写回幂等：第二次不新增候选，重复项计入 skipped_dup");
  } else bad("G3", JSON.stringify({ persisted: g2.persisted.length, skipped: g2.skipped_dup, plan: g2.plan.length, after2: after2.length }));

  if (fs.readdirSync(articles).length === 3) ok("G4 写回选题池不自动立稿（articles 仍是 3 篇）");
  else bad("G4", String(fs.readdirSync(articles).length));
}

/* ---- F 接线：模型能真的调到这三步（结构 + schema 两侧都钉住） ---- */
{
  const ffiSrc = fs.readFileSync(path.join(REPO, "hosts/shared/host_ffi.js"), "utf8");
  const mbSrc = fs.readFileSync(path.join(REPO, "cmd/desktop_turn/agent_loop_product_tools.mbt"), "utf8");
  const hasBranch = /action === "history" \|\| action === "insight" \|\| action === "plan"/.test(ffiSrc);
  const hasReq = /require\("\.\/wechat_insight"\)/.test(ffiSrc);
  if (hasBranch && hasReq) ok("F1 host_ffi 的分发里有 history/insight/plan，且引的是同一个模块");
  else bad("F1", JSON.stringify({ hasBranch, hasReq }));

  const enumOk = ["\\\"history\\\"", "\\\"insight\\\"", "\\\"plan\\\""].every((k) => mbSrc.indexOf(k) >= 0);
  if (enumOk) ok("F2 工具 schema 的 action 枚举已含 history/insight/plan（模型点得到）");
  else bad("F2", "schema enum missing");

  const wxSrc = fs.readFileSync(path.join(REPO, "scripts/wx.js"), "utf8");
  if (/cmd === "history"/.test(wxSrc) && /cmd === "insight"/.test(wxSrc) && /cmd === "plan"/.test(wxSrc) && /cmd === "retro"/.test(wxSrc) && /importHistory/.test(wxSrc)) {
    ok("F3 CLI 子命令都在（history/insight/plan/retro，人也能不经模型直接跑）");
  } else bad("F3", "wx.js subcommands missing");

  /* 桌面 IPC 通道同样把 plan/retro 暴露给前端（第 259 轮）。 */
  const ipcSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/ipc/wx.js"), "utf8");
  if (/action === "plan" \|\| action === "nextPlan"/.test(ipcSrc) && /action === "retro"/.test(ipcSrc)) {
    ok("F4 IPC wx:run 通道已接 plan/nextPlan 与 retro");
  } else bad("F4", "ipc/wx.js plan/retro missing");
}

console.log(`prove_wx_insight pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error("prove_wx_insight crashed: " + String((err && err.stack) || err));
  process.exit(1);
});
