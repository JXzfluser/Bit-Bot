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
const { createGoalStore } = require("../hosts/shared/goal_store");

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

  const readyNow = articles.filter((a) => ["design", "publish"].includes(a.stage));
  const publishedNow = articles.filter((a) => ["track", "retro"].includes(a.stage));
  const readyThisWeek = countTransitions(articles, ["design", "publish"], start, end);
  const publishedThisWeek = countTransitions(articles, ["track", "retro"], start, end);
  const createdThisWeek = articles.filter((a) => inWindow(a.created_at, start, end)).length;
  const readyTopics = topics.filter((t) => Boolean(t.evidence) && Boolean(t.kind));

  const blockedGoals = goals.filter((g) => g.state === "blocked");
  const openGoals = goals.filter((g) => g.state === "open");
  const topGoal = blockedGoals[0] || openGoals[0] || null;

  const gaps = [];
  if (!topics.length) gaps.push("选题池为 0：Bot 没有带证据的题可挑，内容链路第一步就停住。");
  else if (!readyTopics.length) gaps.push(`选题池有 ${topics.length} 条，但没有一条同时具备 kind + evidence，不能进 Brief。`);
  if (!readyThisWeek) gaps.push("本周没有新稿推进到「待发」（design/publish）。");
  if (!publishedThisWeek) gaps.push("本周没有新稿进入「已发/跟踪」（track/retro）。");
  if (blockedGoals.length) gaps.push(`${blockedGoals.length} 条目标 blocked，最大卡点：${blockedGoals[0].blocker || "未写原因"}`);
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
    content: {
      topics_total: topics.length,
      topics_ready: readyTopics.length,
      articles_total: articles.length,
      funnel,
    },
    goals: {
      total: goals.length,
      open: openGoals.length,
      blocked: blockedGoals.length,
      top: topGoal
        ? {
            id: topGoal.id,
            title: topGoal.title,
            state: topGoal.state,
            due: topGoal.due,
            success: topGoal.success,
            next_action: topGoal.next_action,
            blocker: topGoal.blocker,
          }
        : null,
    },
    articles: articles.map((a) => ({
      id: a.id,
      title: a.title,
      stage: a.stage,
      created_at: a.created_at,
      updated_at: a.updated_at,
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
  lines.push(`| 推进到待发 | ${readyThisWeek} | ${readyNow.length} | design/publish，等人审批 |`);
  lines.push(`| 进入已发/跟踪 | ${publishedThisWeek} | ${publishedNow.length} | track/retro |`);
  lines.push(`| 新建稿 | ${createdThisWeek} | ${articles.length} | 按 created_at |`);
  lines.push(`| 选题池 | — | ${topics.length} | 可进 Brief：${readyTopics.length} |`);
  lines.push(`| 阅读样本 | — | ${funnel.reads ? funnel.reads.n : 0} | 中位数：${funnel.reads ? funnel.reads.median : 0} |`);
  lines.push("");
  lines.push("## 目标");
  lines.push("");
  if (!goals.length) {
    lines.push("- 没有未完成目标。");
  } else {
    for (const g of goals) {
      lines.push(`- **${g.title}**：${g.state}${g.due ? `，截止 ${g.due}` : ""}；预算 ${g.budget.turns_used}/${g.budget.turns} 轮`);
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
    lines.push("| 稿 | 阶段 | 创建 | 更新 |");
    lines.push("| --- | --- | --- | --- |");
    for (const a of articles) {
      lines.push(`| ${a.title || a.id} | ${a.stage} | ${String(a.created_at).slice(0, 10)} | ${String(a.updated_at).slice(0, 10)} |`);
    }
  }
  lines.push("");
  lines.push("## 缺口");
  lines.push("");
  for (const g of gaps) lines.push(`- ${g}`);
  lines.push("");
  lines.push("## 下一步");
  lines.push("");
  if (!topics.length) {
    lines.push("- 先补 3 条带一手证据的选题进池；没有题，后面的稿/审/排版都不会发生。");
  } else if (blockedGoals.length) {
    lines.push("- 先解除 blocked 目标的最小卡点，再派下一轮 goal_tick。");
  } else {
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

module.exports = { weekStart, countTransitions };
