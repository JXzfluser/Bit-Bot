#!/usr/bin/env node
"use strict";

/**
 * 一页审批包：把真实稿、产品 A/B、选题入池三个待拍板事项压成可执行清单。
 *
 * 为什么需要它：北极星卡在 `ready_now=0`，不是缺工具，而是真实写入需要人点头。
 * 这个脚本只读当前状态，生成「前置检查 + 命令 + 预期写入 + 回滚」，不执行写操作。
 *
 *   node scripts/approval_pack.js
 *   node scripts/approval_pack.js --json
 *   node scripts/approval_pack.js --write
 *
 * 边界：只读 data/、产品文件和 harness/；不写 review、不改 stage、不改 CTA、不写 topics。
 */

const fs = require("fs");
const path = require("path");
const { createWechatPipeline } = require("../hosts/shared/wechat_pipeline");
const { loadPreview } = require("./review_preview");
const { sha1Text } = require("./north_star");

const ROOT = path.resolve(__dirname, "..");
const REPORT_DIR = path.join(ROOT, "harness/reports");
const PRODUCT_FILE = path.join(ROOT, "hosts/shared/wechat_pipeline.js");
const PROBE_FILE = path.join(ROOT, "harness/reports/2026-12-10-cta-probe.json");
const TOPIC_FILE = path.join(ROOT, "harness/evals/wechat/topic-candidates.json");
const TOPIC_REPORT = "harness/reports/2026-12-10-topic-candidates.md";

const HELP = `用法：
  node scripts/approval_pack.js [--write] [--json]

选项：
  --write        写 harness/reports/YYYY-MM-DD-approval-pack.md/.json
                 和 harness/reports/approval-pack-latest.md/.json
  --json         输出结构化 JSON，不写文件
  --help, -h     显示本帮助，不读取 data

边界：只读；不执行 review/design/CTA/topics 写入。`;

function localDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function shQuote(value) {
  return `"${String(value == null ? "" : value).replace(/"/g, '\\"')}"`;
}

function truthy(value) {
  return value === true || value === "true";
}

function articleDecision(preview) {
  const p = preview || {};
  const id = String(p.id || "");
  const stage = String(p.stage || "");
  const reviewState = String(p.review_state || "missing");
  const canApply = Boolean(p.would_pass) && p.html_present && (stage === "design" || stage === "publish") &&
    (reviewState === "missing" || reviewState === "stale");
  const alreadyReady = Boolean(p.ready_now) || (reviewState === "current" && p.html_present && (stage === "design" || stage === "publish"));
  const status = alreadyReady ? "already_ready" : !p.would_pass ? "blocked_content" : canApply ? "ready_to_apply" : "blocked_stage";
  const backup = `/tmp/bitbot-approval-${id}`;
  const articleDir = `data/wechat-mp/articles/${id}`;
  return {
    id: "article-review-design",
    priority: "P0",
    status,
    title: "真实稿 review + design",
    why: "唯一 design 稿已排好版、预演可过审，只缺当前 review；写回后是本周第 1 篇真实待发。",
    target: {
      article_id: id,
      title: p.title || "",
      stage,
      chars: p.chars || 0,
      draft_sha1: p.draft_sha1 || "",
      review_state: reviewState,
      would_pass: Boolean(p.would_pass),
      html_present: Boolean(p.html_present),
      next_action: p.next_action || "",
    },
    apply_commands: canApply ? [
      `rm -rf ${shQuote(backup)} && mkdir -p ${shQuote(backup)}`,
      `cp -R ${shQuote(articleDir)} ${shQuote(backup + "/")}`,
      `node scripts/wx.js review --id ${shQuote(id)}`,
      `node scripts/wx.js design --id ${shQuote(id)}`,
      "node scripts/north_star.js --write",
    ] : [],
    expected: {
      ready_now: 1,
      review_state: "current",
      stage: "design",
      draft_sha1: p.draft_sha1 || "",
      note: "review.json 的 draft_sha1 必须等于当前 draft sha1；通过后阶段回到 design。",
    },
    rollback_commands: canApply ? [
      `rm -rf ${shQuote(articleDir)}`,
      `cp -R ${shQuote(backup + "/" + id)} ${shQuote("data/wechat-mp/articles/")}`,
      "node scripts/north_star.js --write",
    ] : [],
    risk: "会写真实 review.json 并把阶段暂时打回 review；若 review 失败，必须从备份恢复。",
  };
}

function ctaDecision({ probe, currentSha1 } = {}) {
  const p = probe || {};
  const shaMatch = Boolean(p.product_sha1 && currentSha1 && p.product_sha1 === currentSha1);
  const countsOk = Number(p.real_after_pass) === Number(p.real_total) &&
    Number(p.synthetic_matched) === Number(p.synthetic_total) &&
    Number(p.real_total) > 0 && Number(p.synthetic_total) > 0;
  const applied = Boolean(p.current_line && p.proposed_line && p.current_line === p.proposed_line);
  const status = !p || !p.ok ? "blocked_evidence" : applied ? "already_applied" : !shaMatch ? "stale" : countsOk ? "ready_to_apply" : "blocked_evidence";
  return {
    id: "cta-pattern-patch",
    priority: "P0",
    status,
    title: "产品 A/B 误判补丁",
    why: "正常 A. … B. … 被判 no_ab_cta；沙盒 9/9 草稿补丁后可通过，合成正负例 8/8。",
    target: {
      product_file: "hosts/shared/wechat_pipeline.js",
      probe_report: "harness/reports/2026-12-10-cta-probe.json",
      current_sha1: currentSha1 || "",
      probe_sha1: p.product_sha1 || "",
      real_after_pass: Number(p.real_after_pass || 0),
      real_total: Number(p.real_total || 0),
      synthetic_matched: Number(p.synthetic_matched || 0),
      synthetic_total: Number(p.synthetic_total || 0),
    },
    apply_steps: status === "ready_to_apply" ? [
      "备份 hosts/shared/wechat_pipeline.js",
      "只把 CTA_PATTERNS 替换为报告里的 proposed_line；其余代码不动",
      "补一条产品侧单测或至少跑现有回归",
    ] : [],
    verify_commands: status === "ready_to_apply" ? [
      "node scripts/cta_patch_probe.js",
      "node scripts/eval_wechat.js --all",
      "node scripts/check_harness.js",
      "node scripts/gate.js --all",
    ] : [],
    expected: {
      real_drafts: "9/9 通过",
      synthetic_cases: "8/8 符合预期",
      known_issue: "「我选了 A 方案，没选 B」仍会放行；这是既有误判，不在本次补丁范围。",
    },
    rollback_commands: [
      "git checkout -- hosts/shared/wechat_pipeline.js",
      "node scripts/eval_wechat.js --all",
    ],
    risk: "改产品审稿器会影响所有稿件；补丁只放宽 A./B. 成对出现，但仍需回归。",
  };
}

function topicsDecision({ topics, candidates } = {}) {
  const existing = Array.isArray(topics) ? topics : [];
  const list = Array.isArray(candidates) ? candidates : [];
  const status = existing.length > 0 ? "already_has_topics" : list.length ? "ready_to_apply" : "blocked_evidence";
  return {
    id: "topics-pool",
    priority: "P0",
    status,
    title: "3 条选题入池",
    why: "选题池 0 条是目标 blocked 的直接原因；3 条候选都有证据和写作边界，已做红线词规范化。",
    target: {
      topics_total: existing.length,
      candidates: list.map((topic) => ({
        key: topic.key || "",
        title: topic.title || "",
        kind: topic.kind || "",
      })),
    },
    apply_commands: status === "ready_to_apply" ? list.map((topic) =>
      `node scripts/wx.js topic add --title ${shQuote(topic.title)} --kind ${shQuote(topic.kind)} --evidence ${shQuote(TOPIC_REPORT + "#" + (topic.key || ""))}`,
    ) : [],
    expected: {
      topics_total: list.length,
      note: "先只入池，不立稿、不写文章；立稿需要再确认。",
    },
    rollback_commands: [
      "# 备份 data/wechat-mp/topics.json 后再执行；当前文件不存在时，回滚就是删除新生成的文件",
    ],
    risk: "入池是真实 data 写入，但可回滚；不会自动立稿或发布。",
  };
}

function buildPack({ generatedAt, previews, productSha1, probe, topics, candidates, goal } = {}) {
  const rows = Array.isArray(previews) ? previews : [];
  const articleCandidates = rows.filter((row) => row.stage === "design" || row.stage === "publish");
  const articleDecisions = articleCandidates.map(articleDecision);
  const decisions = [
    ...articleDecisions,
    ctaDecision({ probe, currentSha1: productSha1 }),
    topicsDecision({ topics, candidates }),
  ];
  const readyNow = rows.filter((row) => truthy(row.ready_now)).length;
  const notReady = articleCandidates.filter((row) => !truthy(row.ready_now)).length;
  return {
    schema: "approval-pack/v1",
    report_date: localDate(generatedAt ? new Date(generatedAt) : new Date()),
    generated_at: generatedAt || new Date().toISOString(),
    read_only: true,
    current: {
      articles: rows.length,
      ready_now: readyNow,
      not_ready: notReady,
      topics_total: Array.isArray(topics) ? topics.length : 0,
      goal: goal || null,
    },
    decisions,
    summary: {
      ready_to_apply: decisions.filter((d) => d.status === "ready_to_apply").length,
      blocked: decisions.filter((d) => String(d.status).startsWith("blocked")).length,
      stale: decisions.filter((d) => d.status === "stale").length,
    },
    boundary: "本文件只读生成，不执行任何写入；需要用户明确批准后才运行 apply_commands。",
  };
}

function pct(value, total) {
  const n = Number(total || 0);
  return n ? `${value}/${n}` : "—";
}

function markdown(pack) {
  const lines = [];
  lines.push(`# 审批包 ${pack.report_date || String(pack.generated_at).slice(0, 10)}`);
  lines.push("");
  lines.push("> 只读生成；不执行 review、design、CTA 补丁或 topics 写入。下面每条都要等明确批准。");
  lines.push("");
  lines.push("## 当前状态");
  lines.push("");
  lines.push(`- 本周待发：${pack.current.ready_now}；不待发：${pack.current.not_ready}；选题池：${pack.current.topics_total} 条。`);
  if (pack.current.goal) {
    const budget = pack.current.goal.budget || {};
    lines.push(`- 目标：${pack.current.goal.title || pack.current.goal.id || "—"}；状态：${pack.current.goal.state || "—"}；预算：${budget.turns_used || 0}/${budget.turns || 0} 轮。`);
  }
  lines.push("");
  for (const decision of pack.decisions) {
    lines.push(`## ${decision.title}`);
    lines.push("");
    lines.push(`- 状态：\`${decision.status}\`；${decision.why}`);
    if (decision.target && decision.target.article_id) {
      lines.push(`- 稿子：${decision.target.title}；阶段 \`${decision.target.stage}\`；正文 ${decision.target.chars} 字；review \`${decision.target.review_state}\`；预演 ${decision.target.would_pass ? "通过" : "不通过"}。`);
      lines.push(`- draft sha1：\`${decision.target.draft_sha1}\``);
    }
    if (decision.target && decision.target.product_file) {
      lines.push(`- 产品 sha1：\`${decision.target.current_sha1}\`；预演 sha1：\`${decision.target.probe_sha1}\`；真实草稿 ${pct(decision.target.real_after_pass, decision.target.real_total)}，合成用例 ${pct(decision.target.synthetic_matched, decision.target.synthetic_total)}。`);
      lines.push(`- 补丁行：\`${decision.target.probe_report}\` 的 \`proposed_line\`。`);
    }
    if (decision.target && Array.isArray(decision.target.candidates)) {
      for (const topic of decision.target.candidates) {
        lines.push(`- 候选：${topic.title}（${topic.kind}）`);
      }
    }
    lines.push("");
    if (decision.apply_commands && decision.apply_commands.length) {
      lines.push("**批准后执行**");
      lines.push("");
      lines.push("```bash");
      for (const cmd of decision.apply_commands) lines.push(cmd);
      lines.push("```");
      lines.push("");
    }
    if (decision.apply_steps && decision.apply_steps.length) {
      lines.push("**批准后改动**");
      lines.push("");
      for (const step of decision.apply_steps) lines.push(`- ${step}`);
      lines.push("");
    }
    if (decision.verify_commands && decision.verify_commands.length) {
      lines.push("**验证**");
      lines.push("");
      lines.push("```bash");
      for (const cmd of decision.verify_commands) lines.push(cmd);
      lines.push("```");
      lines.push("");
    }
    if (decision.expected) {
      lines.push(`**预期**：${JSON.stringify(decision.expected)}`);
      lines.push("");
    }
    if (decision.rollback_commands && decision.rollback_commands.length) {
      lines.push("**回滚**");
      lines.push("");
      lines.push("```bash");
      for (const cmd of decision.rollback_commands) lines.push(cmd);
      lines.push("```");
      lines.push("");
    }
    lines.push(`**风险**：${decision.risk}`);
    lines.push("");
  }
  lines.push("## 边界");
  lines.push("");
  lines.push("- 本文件不写 `data/`、不改产品代码、不改正式 Skill。");
  lines.push("- 真实稿的 review 会先写 `review.json` 并把阶段打回 `review`；必须再跑 `design` 才能回到待发。");
  lines.push("- A/B 补丁只改 `CTA_PATTERNS` 一处；不修既有「没选 B」误判。");
  lines.push("- 选题只入池，不自动立稿、不自动发布。");
  lines.push("");
  return lines.join("\n") + "\n";
}

function parseArgs(argv) {
  const opts = { write: false, json: false, help: false };
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--write") opts.write = true;
    else if (arg === "--json") opts.json = true;
    else if (arg.startsWith("-")) throw new Error(`未知参数 ${arg}；用 --help 查看用法`);
    else throw new Error(`多余参数 ${arg}；用 --help 查看用法`);
  }
  return opts;
}

function loadState() {
  const dataRoot = process.env.BITBOT_DATA_ROOT || path.join(ROOT, "data");
  const pipeline = createWechatPipeline({ dataRoot });
  const previews = pipeline.listArticles()
    .filter((article) => !["track", "retro"].includes(article.stage))
    .map((article) => loadPreview(pipeline, article.id));
  const productSha1 = sha1Text(fs.readFileSync(PRODUCT_FILE, "utf8"));
  let probe = null;
  try { probe = JSON.parse(fs.readFileSync(PROBE_FILE, "utf8")); } catch (_) { /* 没有预演证据 */ }
  let candidates = [];
  try { candidates = JSON.parse(fs.readFileSync(TOPIC_FILE, "utf8")).topics || []; } catch (_) { /* 没有候选 */ }
  let goal = null;
  try {
    const goals = JSON.parse(fs.readFileSync(path.join(dataRoot, "goals/goals.json"), "utf8"));
    const items = Array.isArray(goals) ? goals : goals.goals || [];
    goal = items.find((item) => item.state === "blocked") || items[0] || null;
  } catch (_) { /* 没有目标文件 */ }
  return { previews, productSha1, probe, topics: pipeline.rankTopics(), candidates, goal };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }
  const state = loadState();
  const pack = buildPack({ ...state, generatedAt: new Date().toISOString() });
  const text = markdown(pack);
  if (opts.json) console.log(JSON.stringify(pack, null, 2));
  else console.log(text);
  if (opts.write) {
    const date = localDate();
    const files = [
      [path.join(REPORT_DIR, `${date}-approval-pack.md`), text],
      [path.join(REPORT_DIR, `${date}-approval-pack.json`), JSON.stringify(pack, null, 2) + "\n"],
      [path.join(REPORT_DIR, "approval-pack-latest.md"), text],
      [path.join(REPORT_DIR, "approval-pack-latest.json"), JSON.stringify(pack, null, 2) + "\n"],
    ];
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    for (const [file, body] of files) fs.writeFileSync(file, body, "utf8");
    console.log(`\n报告：${path.relative(ROOT, files[0][0])}`);
    console.log(`最新：${path.relative(ROOT, files[2][0])}`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`审批包生成失败：${String((err && err.message) || err)}`);
    process.exit(2);
  }
}

module.exports = { articleDecision, ctaDecision, topicsDecision, buildPack, markdown, parseArgs };
