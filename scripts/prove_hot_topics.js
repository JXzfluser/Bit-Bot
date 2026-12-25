#!/usr/bin/env node
"use strict";

/**
 * prove_hot_topics — 第 262 轮：热榜条目 → 选题池（source:"hot"）。
 *
 * 纯模块 + 静态接线：临时 dataRoot，不碰真账号、不联网。
 * 判据：
 *   HT-01 planNext 把成形热点折成 hot 候选：题面/evidence/why/heat/hot 快照齐全，kind 留空
 *   HT-02 persist 写回 topics.json 带 source/heat/hot/evidence/plan_at；第二次幂等不新增
 *   HT-03 addHotTopic 单条入池：命中 → added；重复 → dup；未知 → not_found；缺参 → missing；不立稿
 *   HT-04 接线：IPC hotTopic、CLI hotadd、cockpit wx.run({action:"hotTopic"})、三语 4 键
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const REPO = path.resolve(__dirname, "..");
const { createWechatInsight } = require(path.join(REPO, "hosts/shared/wechat_insight"));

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
console.log("hot topics proof");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-hot-topics-"));
  const wxmp = path.join(root, "wechat-mp");
  const articles = path.join(wxmp, "articles");
  fs.mkdirSync(articles, { recursive: true });
  const hotDir = path.join(wxmp, "hot");
  fs.mkdirSync(hotDir, { recursive: true });

  const now = Date.now();
  const iso = (hAgo) => new Date(now - hAgo * 3600 * 1000).toISOString();
  const events = {
    schema: "bitbot.hot.events/v1",
    updated_at: iso(0),
    sources: [{ name: "媒体甲", ok: true, count: 1 }, { name: "媒体乙", ok: true, count: 1 }],
    events: [
      {
        id: "ev-qualified",
        title: "某大模型发布新版本",
        url: "https://example.com/llv",
        participants: [
          { source: "媒体甲", at: iso(2), kind: "editorial", tier: "t1" },
          { source: "媒体乙", at: iso(1), kind: "editorial" },
        ],
      },
      {
        id: "ev-qualified-2",
        title: "开源模型生态出现新动向",
        url: "https://example.com/oss",
        participants: [
          { source: "媒体甲", at: iso(3), kind: "editorial" },
          { source: "媒体乙", at: iso(2), kind: "editorial" },
        ],
      },
      {
        id: "ev-single",
        title: "只有一家在说的小道消息",
        participants: [{ source: "媒体甲", at: iso(1), kind: "signal" }],
      },
    ],
  };
  fs.writeFileSync(path.join(hotDir, "events.json"), JSON.stringify(events));

  const insight = createWechatInsight({ dataRoot: root, mp: null });

  /* HT-01 planNext 热点候选 */
  {
    const r = insight.planNext({ n: 5 });
    const hot = r.plan.find((x) => x.source === "hot");
    if (r.ok && hot && hot.hot_id === "ev-qualified" &&
      hot.title === "某大模型发布新版本" &&
      hot.kind === "" &&
      Array.isArray(hot.evidence) && hot.evidence.length >= 1 &&
      Array.isArray(hot.why) && hot.why.length >= 3 &&
      Number(hot.heat) > 0 &&
      hot.hot && hot.hot.id === "ev-qualified" && Array.isArray(hot.hot.sources) &&
      Number(hot.hot.participants) >= 2) {
      ok("HT-01 planNext 出 hot 候选：题面/evidence/why/heat/hot 快照齐全，kind 留空");
    } else bad("HT-01", JSON.stringify(r.plan.map((x) => [x.source, x.title, x.kind, x.heat])));
    const singleIn = r.plan.some((x) => x.source === "hot" && x.title === "只有一家在说的小道消息");
    if (!singleIn) ok("HT-01b 单来源信号不进候选（48h 窗口成形门槛）");
    else bad("HT-01b", "single-source event leaked into plan");
  }

  /* HT-02 persist 写回 + 幂等 */
  {
    const r1 = insight.planNext({ n: 5, persist: true });
    const topics = JSON.parse(fs.readFileSync(path.join(wxmp, "topics.json"), "utf8"));
    const t = topics.find((x) => x.source === "hot");
    if (r1.ok && t && t.title === "某大模型发布新版本" && t.evidence.length >= 1 && t.why.length >= 3 &&
      Number(t.heat) > 0 && t.hot && t.hot.id === "ev-qualified" && t.plan_at && !t.article_id) {
      ok("HT-02 persist 写回 topics.json：source/heat/hot 快照/evidence/plan_at 齐全，不立稿");
    } else bad("HT-02", JSON.stringify(topics.map((x) => [x.source, x.title, x.heat])));

    const r2 = insight.planNext({ n: 5, persist: true });
    const topics2 = JSON.parse(fs.readFileSync(path.join(wxmp, "topics.json"), "utf8"));
    if (r2.persisted.length === 0 && topics2.length === topics.length) {
      ok("HT-02b 重复写回幂等：第二次不新增 hot 题，池条数不变");
    } else bad("HT-02b", JSON.stringify({ persisted: r2.persisted.length, n1: topics.length, n2: topics2.length }));
  }

  /* HT-03 addHotTopic 单条入池：单独一个空 dataRoot，避开 HT-02 已落池的题。 */
  {
    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-hot-topics2-"));
    const wxmp2 = path.join(root2, "wechat-mp");
    const articles2 = path.join(wxmp2, "articles");
    fs.mkdirSync(articles2, { recursive: true });
    const hotDir2 = path.join(wxmp2, "hot");
    fs.mkdirSync(hotDir2, { recursive: true });
    const events2 = {
      schema: "bitbot.hot.events/v1",
      updated_at: iso(0),
      sources: [{ name: "媒体甲", ok: true, count: 1 }, { name: "媒体乙", ok: true, count: 1 }],
      events: [
        {
          id: "ev-qualified-3",
          title: "智能体工具链又上新台阶",
          url: "https://example.com/agent",
          participants: [
            { source: "媒体甲", at: iso(4), kind: "editorial" },
            { source: "媒体乙", at: iso(3), kind: "editorial" },
          ],
        },
        {
          id: "ev-single",
          title: "只有一家在说的小道消息",
          participants: [{ source: "媒体甲", at: iso(1), kind: "signal" }],
        },
      ],
    };
    fs.writeFileSync(path.join(hotDir2, "events.json"), JSON.stringify(events2));
    const insight2 = createWechatInsight({ dataRoot: root2, mp: null });

    const add = insight2.addHotTopic({ id: "ev-qualified-3" });
    if (add.ok && add.added === true && add.topic && add.topic.source === "hot" &&
      add.topic.hot && add.topic.hot.id === "ev-qualified-3" && add.topic.evidence.length >= 1 &&
      add.topic.plan_at) {
      ok("HT-03 addHotTopic 命中 → added:true，topic 带 hot 快照/evidence/plan_at");
    } else bad("HT-03", JSON.stringify(add));

    const dup = insight2.addHotTopic({ id: "ev-qualified-3" });
    if (dup.ok && dup.added === false && dup.reason === "dup" && dup.title === "智能体工具链又上新台阶") {
      ok("HT-03b 池内已有同标题 → added:false reason:dup（幂等不重复入池）");
    } else bad("HT-03b", JSON.stringify(dup));

    const miss = insight2.addHotTopic({ id: "ev-not-exist" });
    if (miss.ok === false && miss.code === "not_found") ok("HT-03c 热榜找不到 → ok:false code:not_found");
    else bad("HT-03c", JSON.stringify(miss));

    const none = insight2.addHotTopic({ id: "" });
    if (none.ok === false && none.code === "missing") ok("HT-03d 缺 id/标题 → ok:false code:missing");
    else bad("HT-03d", JSON.stringify(none));

    const single = insight2.addHotTopic({ id: "ev-single" });
    if (single.ok === false && single.code === "not_found") ok("HT-03e 单来源事件未成形 → not_found");
    else bad("HT-03e", JSON.stringify(single));

    if (fs.readdirSync(articles2).length === 0) ok("HT-03f 入池不自动立稿（articles 目录为空）");
    else bad("HT-03f", String(fs.readdirSync(articles2).length));
  }

  /* HT-04 静态接线 + 三语契约 */
  {
    const ipcSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/ipc/wx.js"), "utf8");
    if (/action === "hotTopic"/.test(ipcSrc)) ok("HT-04 IPC wx:run 已接 hotTopic");
    else bad("HT-04", "ipc/wx.js hotTopic missing");

    const cliSrc = fs.readFileSync(path.join(REPO, "scripts/wx.js"), "utf8");
    if (/cmd === "hotadd"/.test(cliSrc)) ok("HT-04b CLI 暴露 hotadd 子命令");
    else bad("HT-04b", "wx.js hotadd missing");

    const cockSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/features/cockpit.js"), "utf8");
    if (/window\.bitbot\.wx\.run\(\{ action: "hotTopic"/.test(cockSrc)) ok("HT-04c 热点卡按钮走 wx.run({action:\"hotTopic\"})");
    else bad("HT-04c", "cockpit.js hotTopic run missing");

    const dictSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/i18n_dict.js"), "utf8");
    const sandbox = { window: {} };
    new Function("window", dictSrc)(sandbox.window);
    const dict = sandbox.window.__bitbotI18nDict || {};
    const keys = ["wbHotAddTopic", "wbHotAdded", "wbHotAddDup", "wbHotAddFail"];
    const missing = [];
    for (const loc of ["zh-CN", "zh-TW", "en"]) for (const k of keys) if (!dict[loc][k]) missing.push(loc + ":" + k);
    if (missing.length === 0) ok("HT-04d 三语 4 键齐全");
    else bad("HT-04d", missing.join(","));
    const CJK = /[一-鿿]/;
    const cjk = keys.filter((k) => CJK.test(dict.en[k] || ""));
    if (cjk.length === 0) ok("HT-04e en 词条无中文");
    else bad("HT-04e", cjk.join(","));
  }

  console.log(`prove_hot_topics pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error("prove_hot_topics crashed: " + String((err && err.stack) || err));
  process.exit(1);
});
