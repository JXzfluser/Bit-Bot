#!/usr/bin/env node
"use strict";

/**
 * 提案式夜间复盘 v0。
 *
 * 只做三件事：读目标账本、读最近一次 eval、写一份提案。
 * 不调用模型，不改正式文件，不自动提交；第二天早上由人决定哪条进 SKILL。
 *
 * 用法：
 *   node scripts/dream_tick.js --dry-run
 *   node scripts/dream_tick.js
 *   node scripts/dream_tick.js --goal g-xxxx
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DATA = process.env.BITBOT_DATA_ROOT
  ? path.resolve(process.env.BITBOT_DATA_ROOT)
  : path.join(ROOT, "data");
const GOALS = path.join(DATA, "goals", "goals.json");
const EVAL = path.join(ROOT, "harness", "evals", "wechat", "last-run.json");
const OUT_DIR = path.join(ROOT, "harness", "proposals");

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function today() {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
}

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

function goalSection(goals, only) {
  const rows = (goals.goals || []).filter((g) => !only || g.id === only);
  if (!rows.length) return ["- 没有可复盘的目标。"];
  const out = [];
  for (const g of rows) {
    out.push(`### ${g.title || g.id}`);
    out.push("");
    out.push(`- 状态：${g.state}；轮次：${(g.budget && g.budget.turns_used) || 0}/${(g.budget && g.budget.turns) || "-"}`);
    out.push(`- 下一步：${g.next_action || "（没写）"}`);
    if (g.blocker) out.push(`- 卡点：${g.blocker}`);
    out.push(`- 证据 ${g.evidence ? g.evidence.length : 0} 条`);
    const last = (g.evidence || [])[g.evidence.length - 1];
    if (last && last.text) out.push(`- 最近证据：${String(last.text).slice(0, 240)}`);
    out.push("");
  }
  return out;
}

function evalSection(run) {
  if (!run || !run.suites) return ["- 还没有 eval 结果，今晚不提案。"];
  const out = [];
  for (const [name, s] of Object.entries(run.suites)) {
    out.push(`- ${name}：${s.passed}/${s.total}，pass_rate=${s.pass_rate}`);
    const bad = (s.cases || []).filter((c) => !c.pass).slice(0, 5);
    for (const c of bad) {
      out.push(`  - ${c.id}：${(c.why || []).join("；")}`);
    }
  }
  return out;
}

function experiment(run) {
  if (!run || !run.suites) return null;
  const publicSuite = run.suites.public;
  const held = run.suites.heldback;
  const bad = publicSuite ? (publicSuite.cases || []).filter((c) => !c.pass) : [];
  if (bad.length) {
    const first = bad[0];
    return {
      hypothesis: `把「${first.id}」暴露的规则写进 wechat-writer 的自检清单，能提高这一类稿子的通过率。`,
      change: "只改 harness/skills/wechat-writer/SKILL.md，不动题库和评分器。",
      metric: `公开题 pass_rate 不低于 ${publicSuite.pass_rate}，且该 case 转为 PASS。`,
      stop: "最多 5 轮；held-back 掉分即回滚。",
      held: held ? `held-back 当前 ${held.passed}/${held.total}` : "held-back 尚未跑",
    };
  }
  return {
    hypothesis: "公开题已满分，下一步不是继续调 Skill，而是补更难的 case 或接软质量裁判。",
    change: "不改 Skill；先提一条新 case 的提案，等人审后入公开题。",
    metric: "新增 case 能区分「好稿」和「模板稿」。",
    stop: "题库变更必须单独审，不和 Skill 改动同一轮。",
    held: held ? `held-back 当前 ${held.passed}/${held.total}` : "held-back 尚未跑",
  };
}

function main() {
  const dry = process.argv.includes("--dry-run");
  const only = arg("goal", null);
  const goals = readJson(GOALS, { goals: [] });
  const run = readJson(EVAL, null);
  const date = today();

  const lines = [];
  lines.push(`# 夜间提案 ${date}`);
  lines.push("");
  lines.push("> 由 `scripts/dream_tick.js` 生成。这里只是提案，不是规则；");
  lines.push("> 要改正式文件，必须人审后另行提交。");
  lines.push("");
  lines.push("## 一、今天的目标账本");
  lines.push("");
  lines.push(...goalSection(goals, only));
  lines.push("## 二、最近一次 eval");
  lines.push("");
  lines.push(...evalSection(run));
  lines.push("");
  lines.push("## 三、今晚只提一个假设");
  lines.push("");
  const exp = experiment(run);
  if (!exp) {
    lines.push("- 没有 eval 结果；先跑 `node scripts/eval_wechat.js --all`，再谈自迭代。");
  } else {
    lines.push(`- 假设：${exp.hypothesis}`);
    lines.push(`- 改动：${exp.change}`);
    lines.push(`- 判定：${exp.metric}`);
    lines.push(`- 停机：${exp.stop}`);
    lines.push(`- 封存：${exp.held}`);
  }
  lines.push("");
  lines.push("## 四、需要人决定");
  lines.push("");
  lines.push("- 这条假设是否值得开一轮实验？");
  lines.push("- 如果涉及题库、评分器或发布边界，必须单独拍板。");
  lines.push("");

  const text = lines.join("\n");
  if (dry) {
    console.log(text);
    console.log(`\n[dry-run] 未写入 ${path.join(OUT_DIR, date + ".md")}`);
    return;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, date + ".md");
  if (fs.existsSync(file)) {
    fs.appendFileSync(file, "\n\n---\n\n" + text + "\n", "utf8");
  } else {
    fs.writeFileSync(file, text + "\n", "utf8");
  }
  console.log(`提案已写入 ${path.relative(ROOT, file)}`);
}

main();
