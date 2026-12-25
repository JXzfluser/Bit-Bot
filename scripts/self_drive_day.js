#!/usr/bin/env node
"use strict";

/**
 * 自驱动日检：边探索边推进，不无脑叠加。
 *
 *   node scripts/self_drive_day.js
 *   node scripts/self_drive_day.js --seed-only
 *   node scripts/self_drive_day.js --tick          # 桌面 runtime 在线时真推 Goal
 *
 * 做的事：
 *   1. 读北极星漏斗（只读）
 *   2. 若没有 open/blocked Goal，按漏斗自动种目标（发布签字 / 下一篇立稿）
 *   3. goal_tick --dry-run（或 --tick 真推）
 *   4. 汇报 worktree 冗余数量（删除用 prune_room_worktrees.js）
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { createGoalStore } = require("../hosts/shared/goal_store");

const ROOT = path.resolve(__dirname, "..");
const DATA = process.env.BITBOT_DATA_ROOT
  ? path.resolve(process.env.BITBOT_DATA_ROOT)
  : path.join(ROOT, "data");

const SEED_ONLY = process.argv.includes("--seed-only");
const DO_TICK = process.argv.includes("--tick");

function runNode(script, args = []) {
  return spawnSync(process.execPath, [path.join(ROOT, script), ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: process.env,
  });
}

function countWorktrees() {
  const base = path.join(DATA, "workspace");
  if (!fs.existsSync(base)) return { rooms: 0, worktrees: 0, samples: [] };
  let worktrees = 0;
  const samples = [];
  for (const room of fs.readdirSync(base)) {
    const work = path.join(base, room, "work");
    if (!fs.existsSync(work)) continue;
    for (const id of fs.readdirSync(work)) {
      const p = path.join(work, id);
      if (!fs.statSync(p).isDirectory()) continue;
      worktrees += 1;
      if (samples.length < 5) samples.push(path.relative(ROOT, p));
    }
  }
  return { rooms: fs.readdirSync(base).length, worktrees, samples };
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return null;
  }
}

function readyArticles() {
  const { createWechatPipeline } = require("../hosts/shared/wechat_pipeline");
  const { inspectArticle } = require("../hosts/shared/wechat_readiness");
  const pipe = createWechatPipeline({ dataRoot: DATA });
  const out = [];
  for (const a of pipe.listArticles()) {
    const check = inspectArticle(pipe, a);
    if (!check.machine_ready && !check.human_draft_box) continue;
    const publish = check.publish || {};
    out.push({
      id: a.id,
      title: a.title || a.id,
      stage: a.stage,
      hasHtml: check.machine_ready || Boolean(String(pipe.readFileOr(a.id, "article.html", "") || "").trim()),
      media_id: publish.media_id || "",
      in_draft_box: Boolean(check.human_draft_box),
      machine_ready: Boolean(check.machine_ready),
    });
  }
  return out;
}

function topics() {
  const file = path.join(DATA, "wechat-mp", "topics.json");
  try {
    const rows = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(rows) ? rows : [];
  } catch (_) {
    return [];
  }
}

function seedGoals(store) {
  const active = store.list({ include_done: false }).goals || [];
  const created = [];
  const ready = readyArticles().filter((a) => a.hasHtml);
  const topicRows = topics().sort((a, b) => (b.score || 0) - (a.score || 0));

  const hasPublishGate = active.some((g) => /发布/.test(g.title));
  const hasNextArticle = active.some((g) => /立下一篇|立稿|选题/.test(g.title));

  if (ready.length > 0 && !hasPublishGate) {
    const titles = ready
      .slice(0, 3)
      .map((a) => a.title)
      .join("；");
    const r = store.add({
      title: "人审并发布 1 篇待发稿，发布后回填阅读",
      success: "north_star 本周「已发/跟踪」≥1，且至少 1 条阅读样本",
      due: new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10),
      budget: { turns: 6, minutes: 60 },
      owner_bot: "bot-27ce3c",
      next_action: "等人在公众号草稿箱选定一篇发布；发布后用 wechat_mp track 回填。",
    });
    if (r.ok && r.goal) {
      store.block(r.goal.id, {
        reason: "发布不可回滚，等人签字。待发：" + titles,
        need: "人在公众号后台发布 1 篇待发稿",
        next_action: "发布完成后通知 Bot 做 track/回填",
        by: "self_drive_day",
      });
      created.push({ kind: "publish_gate", id: r.goal.id });
    }
  }

  /* 草稿箱已有待发时，不再种「立下一篇」——会制造重复 WIP，挡住人发。 */
  const waitingPublish = ready.filter((a) => a.in_draft_box || a.media_id);
  const unlinkedTopics = topicRows.filter((t) => !t.article_id);
  if (waitingPublish.length > 0) {
    /* skip next_article seed */
  } else if (unlinkedTopics.length > 0 && !hasNextArticle) {
    const t = unlinkedTopics[0];
    const r = store.add({
      title: "从选题立下一篇并推到待发：" + t.title,
      success: "该选题对应稿件 stage=design/publish，有排版 HTML，审稿匹配，可进草稿箱",
      due: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10),
      budget: { turns: 16, minutes: 240 },
      owner_bot: "bot-0e5363",
      next_action:
        "用 wechat_mp 从选题 " +
        t.id +
        " 立稿；主笔写初稿 → 审校 review → design 排版；群内可交接事实编辑。",
    });
    if (r.ok && r.goal) created.push({ kind: "next_article", id: r.goal.id, topic: t.id });
  }

  return {
    skipped: created.length === 0,
    reason: created.length === 0 ? "goals_already_cover_funnel" : "",
    created,
    active: store.list({ include_done: false }).goals,
  };
}

function printHumanBoard() {
  try {
    const { createWechatPipeline } = require("../hosts/shared/wechat_pipeline");
    const pipe = createWechatPipeline({ dataRoot: DATA });
    if (typeof pipe.statusBoard !== "function") return;
    const board = pipe.statusBoard();
    console.log("");
    console.log("── 人话进度（不用看 media_id）──");
    console.log(board.text || board.headline || "");
    console.log("");
  } catch (err) {
    console.log("board: failed", String(err && err.message ? err.message : err));
  }
}

function main() {
  const store = createGoalStore({ dataRoot: DATA });
  console.log("== self_drive_day ==");
  console.log("data:", DATA);

  printHumanBoard();

  const ns = runNode("scripts/north_star.js", []);
  if (ns.status === 0) {
    const line = String(ns.stdout || "")
      .split("\n")
      .find((l) => l.startsWith("本周待发") || l.includes("待发"));
    console.log("north_star:", line || "(see harness/reports/north-star-latest.md)");
  } else {
    console.log("north_star: failed", ns.status, (ns.stderr || "").slice(0, 200));
  }

  const seed = seedGoals(store);
  if (seed.skipped) {
    console.log("goals: keep", seed.active.map((g) => g.id + "/" + g.state + " " + g.title).join(" | "));
  } else {
    console.log("goals: seeded", JSON.stringify(seed.created));
    for (const g of seed.active || []) {
      console.log(" -", g.state, g.id, g.title);
      if (g.blocker) console.log("   blocker:", g.blocker);
      if (g.next_action) console.log("   next:", g.next_action);
    }
  }

  if (SEED_ONLY) return;

  const tickArgs = DO_TICK ? [] : ["--dry-run"];
  const tick = runNode("scripts/goal_tick.js", tickArgs);
  console.log("goal_tick:", DO_TICK ? "live" : "dry-run");
  process.stdout.write(tick.stdout || "");
  if (tick.stderr) process.stderr.write(tick.stderr);

  const wt = countWorktrees();
  console.log(
    "worktrees:",
    wt.worktrees,
    "under",
    wt.rooms,
    "rooms",
    wt.worktrees > 0
      ? "→ run: node scripts/prune_room_worktrees.js --apply"
      : "(clean)",
  );
  for (const s of wt.samples) console.log("  sample:", s);

  console.log("freeze: site redesign / new hosts / matrix grind / skill score loops");
  const ready = readyArticles().filter((a) => a.media_id);
  if (ready.length) {
    console.log("next: 你只要去微信公众号后台草稿箱发表其中一篇；发完告诉我标题。");
  } else {
    console.log("next: 机器继续推进漏斗；有等你发表的稿时会写在上面的人话进度里。");
  }
}

main();
