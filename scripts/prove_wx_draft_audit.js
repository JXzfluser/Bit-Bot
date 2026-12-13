"use strict";

/**
 * prove_wx_draft_audit.js — 草稿箱体检：哪几篇现在能发、哪几篇先修。
 *
 * 这条门禁挡的不是「算法对不对」，是**对人的交代**：
 *   · 判断必须说得出理由（缺图 / 摘要半句 / 标题看不出结果），能被人复核；
 *   · 本机没有对照稿就报 unknown，不许拿「看起来差不多」的标题硬配；
 *   · 只读——这个模块一旦偷偷写账号，人点发表前的最后一道体检就成了风险源。
 */

const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
const audit = require(path.join(ROOT, "hosts/shared/wechat_draft_audit.js"));

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass += 1;
    console.log("ok", name);
  } else {
    fail += 1;
    console.error("FAIL", name, detail == null ? "" : detail);
  }
};

/* ---------- W-100: 摘要坏句的四种形态 ---------- */

{
  check("W-100 前导空格 → 报出来", /空格/.test(audit.digestIssue(" 先说结论 草稿箱里堆着 9 篇")));
  check("W-100b 拿小标题当正文 → 报出来", /小标题/.test(audit.digestIssue("先说结论：这条链路能跑完")));
  /* 这条是真实产出过的那句：写到「关：写完」就被切了，没有句末标点。 */
  check(
    "W-100c 顶到截断位还没句号 → 报半句",
    /半句/.test(
      audit.digestIssue(
        "草稿箱里堆着 9 篇等发表的稿子，其中 5 篇一张图都没有。这不是排版偷懒，是流程里少了一道必须过的关：写完"
      )
    )
  );
  check("W-100d 太短 → 报太短", /太短/.test(audit.digestIssue("短句")));
  check("W-100e 没有摘要 → 报没有", /没有摘要/.test(audit.digestIssue("")));
  check("W-100f 正常整句 → 不报", audit.digestIssue("草稿箱里躺着 9 篇等发表的稿子，5 篇一张图都没有。") === "");
}

/* ---------- W-101…: 三种判断 ---------- */

const articles = [
  {
    id: "a-ready",
    title: "我毙掉 2 篇 AI 稿，改出 3 条审稿规矩",
    cards: 1,
    digest: "两周里我毙掉 2 篇 AI 稿，最后留下 3 条能复用的审稿规矩。",
    warns: [],
  },
  {
    id: "a-nocard",
    title: "一张图看懂我们的 Agent 怎么跑完一件事",
    cards: 0,
    digest: "这条链路能跑完一件事，靠的是每一步都真的返回了结果。",
    warns: [],
  },
  {
    id: "a-title",
    title: "2 次回滚后，我为什么还留着这版 Skill",
    cards: 2,
    digest: "两次回滚之后我还留着这版 Skill，因为它改的是判断不是词。",
    warns: ["title_not_result"],
  },
];

const items = [
  { media_id: "m1", title: "我毙掉 2 篇 AI 稿，改出 3 条审稿规矩", digest: "两周里我毙掉 2 篇 AI 稿，最后留下 3 条能复用的审稿规矩。" },
  { media_id: "m2", title: "一张图看懂我们的 Agent 怎么跑完一件事", digest: "这条链路能跑完一件事，靠的是每一步都真的返回了结果。" },
  { media_id: "m3", title: "2 次回滚后，我为什么还留着这版 Skill", digest: " 先说结论 两次回滚之后我还留着" },
  { media_id: "m4", title: "后台里手写的这一篇", digest: "没有摘要" },
];

{
  const v = audit.auditDrafts(items, articles);
  const byTitle = new Map(v.rows.map((r) => [r.title, r]));
  check("W-101 有图 + 摘要成句 + 无标题告警 → ready", byTitle.get("我毙掉 2 篇 AI 稿，改出 3 条审稿规矩").verdict === "ready");
  check("W-102 缺图 → needs_fix 且说「一张图都没有」", byTitle.get("一张图看懂我们的 Agent 怎么跑完一件事").issues.indexOf("一张图都没有") >= 0);
  check("W-103 标题告警 → needs_fix 且说清是哪条", byTitle.get("2 次回滚后，我为什么还留着这版 Skill").issues.indexOf("标题看不出结果") >= 0);
  check(
    "W-104 账号里的摘要优先（后台那份是坏的就要报坏）",
    byTitle.get("2 次回滚后，我为什么还留着这版 Skill").issues.some((i) => i.indexOf("摘要") === 0),
    JSON.stringify(byTitle.get("2 次回滚后，我为什么还留着这版 Skill").issues)
  );
  check("W-105 本机没有对照稿 → unknown，不硬配", byTitle.get("后台里手写的这一篇").verdict === "unknown");
  check("W-106 计数与行一致", v.ready === 1 && v.needs_fix === 2 && v.unknown === 1, JSON.stringify({ ready: v.ready, fix: v.needs_fix, unknown: v.unknown }));
  check("W-107 小结只讲要做的动作", v.summary.length >= 1 && /现在就能发/.test(v.summary[0]), JSON.stringify(v.summary));
}

/* ---------- W-108: 只读 ---------- */

{
  const src = fs.readFileSync(path.join(ROOT, "hosts/shared/wechat_draft_audit.js"), "utf8");
  check("W-108 体检模块没有任何写账号的调用", !/draftUpdate|addDraft|updateDraft|delDraft|freepublish/i.test(src));
  const cli = fs.readFileSync(path.join(ROOT, "scripts/wx.js"), "utf8");
  check("W-109 CLI 有 drafts --check 入口", /a\.check \|\| a\.audit/.test(cli));
}

console.log(`\nprove_wx_draft_audit: ${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
