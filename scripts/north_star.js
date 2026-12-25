#!/usr/bin/env node
"use strict";

/**
 * 北极星周账本：把「Bot 驱动的内容团队」从感觉变成一张可复核的表。
 *
 * 只读 data/，不写选题池、不改文章状态、不碰公众号。
 *
 * 用法：
 *   node scripts/north_star.js
 *   node scripts/north_star.js --days 7
 *   node scripts/north_star.js --json
 *   node scripts/north_star.js --write
 */

const fs = require("fs");
const path = require("path");
const { createWechatPipeline } = require("../hosts/shared/wechat_pipeline");
const { createGoalStore, goalBudgetStatus } = require("../hosts/shared/goal_store");
const {
  sha1Text,
  isReadyRecord,
  readinessIssue,
  ISSUE_LABELS,
  inspectArticle,
} = require("../hosts/shared/wechat_readiness");
const { humanBoardView, publishHandoffTitle, feltLoopView } = require("../hosts/shared/wechat_human_board");

const ROOT = path.resolve(__dirname, "..");
const DATA_ROOT = process.env.BITBOT_DATA_ROOT
  ? path.resolve(process.env.BITBOT_DATA_ROOT)
  : path.join(ROOT, "data");
const REPORT_DIR = path.join(ROOT, "harness", "reports");

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function ymd(ms) {
  const d = new Date(ms);
  const p2 = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

/** 本地时区的周一 00:00，而不是 UTC 周一。 */
function weekStart(nowMs) {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  const offset = (d.getDay() + 6) % 7; // 周一=0，周日=6
  d.setDate(d.getDate() - offset);
  return d.getTime();
}

function inWindow(value, start, end) {
  const t = Date.parse(value || "");
  return Number.isFinite(t) && t >= start && t <= end;
}

function countTransitions(articles, stages, start, end) {
  const ids = new Set();
  for (const a of articles) {
    for (const h of a.history || []) {
      if (stages.includes(h.stage) && inWindow(h.at, start, end)) {
        ids.add(a.id);
        break;
      }
    }
  }
  return ids.size;
}

function loadTopics(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch (_) {
    return [];
  }
}

function main() {
  const days = Math.max(1, Math.min(90, Number(arg("days", 7)) || 7));
  const wantJson = process.argv.includes("--json");
  const write = process.argv.includes("--write");
  const nowMs = Date.now();
  const start = weekStart(nowMs);
  const end = nowMs;
  const weekFrom = ymd(start);
  const weekTo = ymd(start + 6 * 86400000);

  const pipeline = createWechatPipeline({ dataRoot: DATA_ROOT });
  const articles = pipeline.listArticles();
  const topics = loadTopics(pipeline.paths.topicsFile);
  const funnel = pipeline.funnel({ days });
  const goals = createGoalStore({ dataRoot: DATA_ROOT }).list({ include_done: false }).goals;

  const checks = new Map(articles.map((a) => [a.id, inspectArticle(pipeline, a)]));
  const readyNow = articles.filter((a) => checks.get(a.id).ready);
  const notReady = articles
    .filter((a) => ["design", "publish"].includes(a.stage) && !checks.get(a.id).ready)
    .map((a) => ({
      id: a.id,
      title: a.title,
      stage: a.stage,
      issue: checks.get(a.id).issue,
    }));
  const publishedNow = articles.filter((a) => ["track", "retro"].includes(a.stage));
  const readyThisWeek = countTransitions(readyNow, ["design", "publish"], start, end);
  const publishedThisWeek = countTransitions(articles, ["track", "retro"], start, end);
  const createdThisWeek = articles.filter((a) => inWindow(a.created_at, start, end)).length;
  const readyTopics = topics.filter((t) => Boolean(t.evidence) && Boolean(t.kind));
  const topicsLinked = topics.filter((t) => Boolean(t.article_id));
  const topicsOrphan = topics.filter((t) => !t.article_id);
  const titleCounts = new Map();
  for (const a of articles) {
    const key = String(a.title || "").trim();
    if (!key) continue;
    titleCounts.set(key, (titleCounts.get(key) || 0) + 1);
  }
  const duplicateTitles = [...titleCounts.entries()]
    .filter(([, n]) => n > 1)
    .map(([title, n]) => ({ title, n }));
  const board = typeof pipeline.statusBoard === "function" ? pipeline.statusBoard() : { ok: false };
  const readsN = funnel && funnel.reads ? Number(funnel.reads.n) || 0 : 0;
  const feltNorth = { published_this_week: publishedThisWeek, reads_n: readsN };
  const handoffView = humanBoardView(board, feltNorth);
  const felt = feltLoopView(board, feltNorth);
  const copyTitle = publishHandoffTitle(board) || handoffView.copy_title || felt.copy_title || "";
  const publishHandoff = {
    need_you: Array.isArray(handoffView.need_you) ? handoffView.need_you.length : 0,
    copy_title: copyTitle,
    you_do: handoffView.you_do || felt.you_do || "",
    track_hint: copyTitle
      ? `发表后：node scripts/wx.js track --title ${JSON.stringify(copyTitle)} --read <n> --share <n> --comment <n> --followers <n>`
      : "发表后：node scripts/wx.js track --id <id> --read <n> …",
    topics_linked: topicsLinked.length,
    topics_orphan: topicsOrphan.length,
    duplicate_title_groups: duplicateTitles.length,
    felt_level: felt.level,
    felt_level_label: felt.level_label,
    primary_cta: felt.primary_cta,
    noise_line: felt.noise_line || "",
  };

  const blockedGoals = goals.filter((g) => g.state === "blocked");
  const openGoals = goals.filter((g) => g.state === "open");
  const topGoal = blockedGoals[0] || openGoals[0] || null;
  const goalBudgets = goals.map((g) => ({ goal: g, budget: goalBudgetStatus(g) }));
  const exhaustedGoals = goalBudgets.filter((x) => x.budget.exhausted).map((x) => x.goal);

  const gaps = [];
  if (!topics.length) gaps.push("选题池为 0：Bot 没有带证据的题可挑，内容链路第一步就停住。");
  else if (!readyTopics.length) gaps.push(`选题池有 ${topics.length} 条，但没有一条同时具备 kind + evidence，不能进 Brief。`);
  if (topicsOrphan.length) gaps.push(`选题池 ${topicsOrphan.length} 条尚未挂 article_id（交接度量缺口）。`);
  if (duplicateTitles.length) gaps.push(`稿件标题重复 ${duplicateTitles.length} 组，草稿箱去重后仍需盯标题碰撞。`);
  if (notReady.length) {
    const detail = notReady
      .map((a) => `《${a.title}》${ISSUE_LABELS[a.issue] || a.issue}`)
      .join("；");
    gaps.push(`${notReady.length} 篇停在 design/publish 但不能算待发：${detail}。`);
  }
  if (!readyThisWeek) gaps.push("本周没有新稿推进到「待发」（design/publish 且当前审稿匹配）。");
  if (!publishedThisWeek) gaps.push("本周没有新稿进入「已发/跟踪」（track/retro）。");
  if (blockedGoals.length) gaps.push(`${blockedGoals.length} 条目标 blocked，最大卡点：${blockedGoals[0].blocker || "未写原因"}`);
  if (exhaustedGoals.length) {
    gaps.push(`${exhaustedGoals.length} 条目标预算耗尽（${exhaustedGoals.map((g) => g.title).join("；")}）：调度器已停派，需要人加预算或收成 done。`);
  }
  if (!funnel.reads || !funnel.reads.n) gaps.push("没有阅读回填样本，价值侧仍无法判断。");
  gaps.push("人工分钟/篇没有记录，反指标暂时只能用人工点击/填写次数替代。");

  const result = {
    ok: true,
    generated_at: iso(nowMs),
    week: { from: weekFrom, to: weekTo },
    north_star: {
      ready_this_week: readyThisWeek,
      published_this_week: publishedThisWeek,
      created_this_week: createdThisWeek,
      ready_now: readyNow.length,
      published_now: publishedNow.length,
      target_ready_per_week: 1,
    },
    publish_handoff: publishHandoff,
    felt_loop: felt,
    content: {
      topics_total: topics.length,
      topics_ready: readyTopics.length,
      topics_linked: topicsLinked.length,
      topics_orphan: topicsOrphan.length,
      duplicate_title_groups: duplicateTitles.length,
      duplicate_titles: duplicateTitles,
      articles_total: articles.length,
      funnel,
    },
    readiness: {
      ready: readyNow.map((a) => ({ id: a.id, title: a.title, stage: a.stage })),
      not_ready: notReady,
    },
    goals: {
      total: goals.length,
      open: openGoals.length,
      blocked: blockedGoals.length,
      budget_exhausted: exhaustedGoals.length,
      top: topGoal
        ? {
            id: topGoal.id,
            title: topGoal.title,
            state: topGoal.state,
            due: topGoal.due,
            success: topGoal.success,
            next_action: topGoal.next_action,
            blocker: topGoal.blocker,
            budget: topGoal.budget,
            budget_state: goalBudgetStatus(topGoal),
          }
        : null,
      rows: goals.map((g) => ({
        id: g.id,
        title: g.title,
        state: g.state,
        due: g.due,
        next_action: g.next_action,
        blocker: g.blocker,
        budget: g.budget,
        budget_state: goalBudgetStatus(g),
      })),
    },
    articles: articles.map((a) => ({
      id: a.id,
      title: a.title,
      stage: a.stage,
      created_at: a.created_at,
      updated_at: a.updated_at,
      ready: checks.get(a.id).ready,
      readiness_issue: checks.get(a.id).issue || null,
    })),
    gaps,
  };

  if (wantJson) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const lines = [];
  lines.push(`# 北极星周账本 ${weekFrom} ~ ${weekTo}`);
  lines.push("");
  lines.push(`> 生成于 ${result.generated_at}；只读 data/，不改选题池、文章状态或公众号。`);
  lines.push("");
  lines.push("## 一句话");
  lines.push("");
  lines.push(`本周待发 ${readyThisWeek} 篇、已发 ${publishedThisWeek} 篇；选题池 ${topics.length} 条（可进 Brief ${readyTopics.length} 条）；${blockedGoals.length} 条目标 blocked。`);
  lines.push("");
  lines.push("## 指标");
  lines.push("");
  lines.push("| 指标 | 本周 | 当前存量 | 说明 |");
  lines.push("| --- | ---: | ---: | --- |");
  lines.push(`| 本机可推箱（machine_ready） | ${readyThisWeek} | ${readyNow.length} | design/publish + 审稿匹配 + HTML，未撤箱 |`);
  lines.push(`| 进入已发/跟踪 | ${publishedThisWeek} | ${publishedNow.length} | track/retro |`);
  lines.push(`| 新建稿 | ${createdThisWeek} | ${articles.length} | 按 created_at |`);
  lines.push(`| 选题池 | — | ${topics.length} | 可进 Brief：${readyTopics.length} |`);
  lines.push(`| 阅读样本 | — | ${funnel.reads ? funnel.reads.n : 0} | 中位数：${funnel.reads ? funnel.reads.median : 0} |`);
  lines.push(`| 选题已挂稿 | — | ${topicsLinked.length}/${topics.length} | orphan ${topicsOrphan.length}；标题重复组 ${duplicateTitles.length} |`);
  lines.push(`| 草稿箱等人（human_draft_box） | — | ${publishHandoff.need_you} | 微信侧仍有稿，等人点发表 |`);
  lines.push("");
  lines.push("## 可感环（L1→L2→L3）");
  lines.push("");
  lines.push(`- 当前：${felt.level_label}`);
  lines.push(`- 主 CTA：${felt.primary_cta}`);
  if (felt.noise_line) lines.push(`- 噪声：${felt.noise_line}`);
  lines.push(`- 下一解锁：${felt.next_unlock}`);
  lines.push("");
  lines.push("## 人发交接");
  lines.push("");
  lines.push(`- human_draft_box：${publishHandoff.need_you} 篇`);
  lines.push(`- machine_ready 存量：${readyNow.length} 篇`);
  lines.push(`- 优先标题：${copyTitle ? `「${copyTitle}」` : "（无）"}`);
  if (publishHandoff.you_do) lines.push(`- 你要做的：${publishHandoff.you_do}`);
  lines.push(`- 回填命令：\`${publishHandoff.track_hint}\``);
  lines.push("");
  lines.push("## 待发核验");
  lines.push("");
  if (!notReady.length) {
    lines.push("- 没有 design/publish 阶段的未核验稿。");
  } else {
    lines.push("这些稿阶段看起来靠前，但不能算待发：");
    lines.push("");
    lines.push("| 稿 | 阶段 | 卡点 |");
    lines.push("| --- | --- | --- |");
    for (const a of notReady) {
      lines.push(`| ${a.title || a.id} | ${a.stage} | ${ISSUE_LABELS[a.issue] || a.issue} |`);
    }
  }
  lines.push("");
  lines.push("## 目标");
  lines.push("");
  if (!goals.length) {
    lines.push("- 没有未完成目标。");
  } else {
    for (const g of goals) {
      const bs = goalBudgetStatus(g);
      const turnLabel = g.budget.turns ? `轮次 ${bs.turns.used}/${bs.turns.limit}` : "轮次不限";
      const minLabel = g.budget.minutes ? `分钟 ${bs.minutes.used}/${bs.minutes.limit}` : "分钟不计";
      lines.push(
        `- **${g.title}**：${g.state}${g.due ? `，截止 ${g.due}` : ""}；预算 ${turnLabel}、${minLabel}` +
          (bs.exhausted ? "（已耗尽，调度器停派，等人拍板）" : ""),
      );
      if (g.blocker) lines.push(`  - 卡点：${g.blocker}`);
      if (g.next_action) lines.push(`  - 下一步：${g.next_action}`);
    }
  }
  lines.push("");
  lines.push(`## 最近 ${days} 天漏斗（按新建稿）`);
  lines.push("");
  lines.push(`- ${funnel.summary}`);
  for (const step of funnel.steps) {
    lines.push(`- ${step.label}：${step.n}${step.rate === null ? "" : `（转化 ${step.rate}%）`}`);
  }
  lines.push("");
  lines.push("## 全部稿件");
  lines.push("");
  if (!articles.length) {
    lines.push("- 没有稿。");
  } else {
    lines.push("| 稿 | 阶段 | 待发 | 创建 | 更新 |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const a of articles) {
      const check = checks.get(a.id);
      const readyLabel = check.ready ? "是" : `否（${ISSUE_LABELS[check.issue] || check.issue}）`;
      lines.push(`| ${a.title || a.id} | ${a.stage} | ${readyLabel} | ${String(a.created_at).slice(0, 10)} | ${String(a.updated_at).slice(0, 10)} |`);
    }
  }
  lines.push("");
  lines.push("## 缺口");
  lines.push("");
  for (const g of gaps) lines.push(`- ${g}`);
  lines.push("");
  lines.push("## 下一步");
  lines.push("");
  const removedOnly = notReady.filter((a) => a.issue === "draft_box_removed");
  const otherNotReady = notReady.filter((a) => a.issue !== "draft_box_removed");
  if (otherNotReady.length) {
    lines.push(`- 先处理 ${otherNotReady.length} 篇“阶段到了 design/publish 但审稿/排版未齐”的稿：重审到与 draft 一致，或回退阶段；不要把 design 当成待发。`);
  }
  if (removedOnly.length) {
    lines.push(`- ${removedOnly.length} 篇已从微信草稿箱移除：保持不催发；勿再 publishDraft 同名副本。`);
  }
  if (copyTitle && !publishedThisWeek) {
    lines.push(`- 人闸最小动作：公众号后台草稿箱搜索「${copyTitle}」→ 点发表 → 回来跑 track --title。`);
  }
  if (!topics.length) {
    lines.push("- 先补 3 条带一手证据的选题进池；没有题，后面的稿/审/排版都不会发生。");
  } else if (blockedGoals.length && publishedThisWeek) {
    lines.push("- 先解除 blocked 目标的最小卡点，再派下一轮 goal_tick。");
  } else if (!blockedGoals.length && readyNow.length === 0) {
    lines.push("- 让 Bot 从选题池挑一条立稿，推进到 design/publish，再记一次本周闭环。");
  }
  lines.push("");

  const markdown = lines.join("\n");
  if (write) {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    fs.writeFileSync(path.join(REPORT_DIR, "north-star-latest.md"), markdown, "utf8");
    fs.writeFileSync(path.join(REPORT_DIR, "north-star-latest.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
    console.log(markdown);
    console.log(`\n已写入：harness/reports/north-star-latest.md`);
    console.log(`已写入：harness/reports/north-star-latest.json`);
    return;
  }
  console.log(markdown);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error("north_star 失败：" + String((err && err.stack) || err));
    process.exit(2);
  }
}

module.exports = {
  weekStart,
  countTransitions,
  sha1Text,
  isReadyRecord,
  readinessIssue,
};
