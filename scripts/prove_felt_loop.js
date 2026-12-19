#!/usr/bin/env node
"use strict";

/**
 * prove_felt_loop — L1/L2/L3 可感环（不进内核、不替人发表）
 */

const fs = require("fs");
const path = require("path");
const { readUiSource } = require("./lib_ui_source");

const REPO = path.resolve(__dirname, "..");
const {
  feltLoopView,
  workbenchStripCopy,
  humanBoardView,
  shortTitle,
} = require(path.join(REPO, "hosts/shared/wechat_human_board.js"));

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

console.log("Felt productivity loop proof");

{
  const f = feltLoopView({ ok: false });
  if (f.level === 1 && /板/.test(f.level_label)) ok("F1 board 未就绪 → L1");
  else bad("F1", JSON.stringify(f));
}

{
  const f = feltLoopView({
    ok: true,
    bot_doing: [{ id: "x", title: "写稿中", status: "draft" }],
    need_you: [],
  });
  if (f.level === 1 && /推进/.test(f.level_label) && !f.copy_title) ok("F2 机器推进 → L1");
  else bad("F2", JSON.stringify(f));
}

{
  const f = feltLoopView({
    ok: true,
    need_you: [
      { id: "a", title: "一张图看懂我们的 Agent 怎么跑完一件事" },
      { id: "b", title: "第二篇" },
      { id: "c", title: "第三篇" },
    ],
  });
  if (
    f.level === 2 &&
    f.waiting === 3 &&
    f.others_waiting === 2 &&
    /先别动/.test(f.noise_line) &&
    /发这一篇/.test(f.welcome_cta) &&
    /一张图/.test(f.copy_title) &&
    !/第二篇/.test(f.strip_detail)
  ) {
    ok("F3 L2 只推一篇 + noise");
  } else bad("F3", JSON.stringify(f));
}

{
  const f = feltLoopView(
    { ok: true, need_you: [{ id: "a", title: "还在箱" }] },
    { published_this_week: 1, reads_n: 0 },
  );
  if (f.level === 3 && /回填|价值/.test(f.level_label)) ok("F4 本周已发 → L3 优先于在箱");
  else bad("F4", JSON.stringify(f));
}

{
  const f = feltLoopView(
    { ok: true, need_you: [] },
    { published_this_week: 0, reads_n: 12 },
  );
  if (f.level === 3) ok("F5 有阅读样本 → L3");
  else bad("F5", JSON.stringify(f));
}

{
  const s = shortTitle("一张图看懂我们的 Agent 怎么跑完一件事", 14);
  if (s.length <= 14 && /…$/.test(s)) ok("F6 shortTitle 截断");
  else bad("F6", s);
}

{
  const copy = workbenchStripCopy({
    ok: true,
    need_you: [{ id: "a", title: "优先稿" }, { id: "b", title: "噪声稿" }],
  });
  if (
    copy.level === 2 &&
    copy.copyTitle === "优先稿" &&
    /优先稿/.test(copy.detail || "") &&
    !/噪声稿/.test(copy.detail || "") &&
    /先别动/.test(copy.noiseLine || copy.detail || "")
  ) {
    ok("F7 strip detail 不列噪声标题（只噪声线）");
  } else bad("F7", JSON.stringify(copy));
}

{
  const view = humanBoardView({
    ok: true,
    need_you: [
      { id: "a", title: "优先", media_id: "SECRET" },
      { id: "b", title: "其余" },
    ],
  });
  const blob = JSON.stringify(view);
  if (
    view.ok &&
    view.felt_loop &&
    view.felt_loop.level === 2 &&
    /先别动/.test(view.text) &&
    /其余/.test(view.text) &&
    !/SECRET/.test(blob)
  ) {
    ok("F8 humanBoardView 带 felt_loop + 噪声列表无 media_id");
  } else bad("F8", blob.slice(0, 320));
}

{
  const html = /* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，断言读 index.html + 外置词典。 */
readUiSource(REPO);
  const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");
  const ex = fs.readFileSync(path.join(REPO, "examples/L1-L2-L3.md"), "utf8");
  const gloss = fs.readFileSync(path.join(REPO, "GLOSSARY.md"), "utf8");
  if (
    /wb-level/.test(html) &&
    /复制 · 发这一篇/.test(html) &&
    /feltLoopView/.test(html) &&
    /wb-level-2/.test(css) &&
    /L1 → L2 → L3/.test(ex) &&
    /felt_loop/.test(gloss)
  ) {
    ok("F9 surface + examples + glossary 对齐");
  } else bad("F9", "missing surface wiring");
}

{
  const ns = fs.readFileSync(path.join(REPO, "scripts/north_star.js"), "utf8");
  if (/feltLoopView/.test(ns) && /felt_loop/.test(ns) && /可感环/.test(ns)) ok("F10 north_star 写 felt_loop");
  else bad("F10", "north_star missing felt");
}

/* 板自己带 north 之后，只拿 board 调也要判得到 L3：
   条子和欢迎卡都是这么调的 —— 少了这条回落，人发完点一下，界面还停在 L2。 */
{
  const f = feltLoopView({
    ok: true,
    need_you: [],
    bot_doing: [],
    done: [{ id: "a", title: "刚发的那篇" }],
    north: { published_this_week: 1, reads_n: 0, latest_published: { id: "a", title: "刚发的那篇" } },
  });
  if (f.level === 3 && f.needs_reads && /待回填/.test(f.level_label) && !/已有阅读回填/.test(f.strip_headline)) {
    ok("F11 只给 board：本周已发 → L3，且说「待回填」不说「已有回填」");
  } else bad("F11", JSON.stringify({ level: f.level, label: f.level_label, head: f.strip_headline }));
}

{
  const f = feltLoopView({
    ok: true,
    need_you: [],
    bot_doing: [],
    done: [{ id: "a" }],
    north: { published_this_week: 1, reads_n: 12 },
  });
  if (f.level === 3 && !f.needs_reads && /已回填阅读/.test(f.level_label) && /阅读回填/.test(f.strip_headline)) {
    ok("F12 有阅读样本：L3 换「已回填阅读」，不再要数字");
  } else bad("F12", JSON.stringify({ level: f.level, label: f.level_label, head: f.strip_headline }));
}

console.log(`prove_felt_loop pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
