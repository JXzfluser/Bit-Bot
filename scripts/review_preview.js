#!/usr/bin/env node
"use strict";

/**
 * 审稿只读预演：回答「这篇现在去审，会不会过；过了以后还要不要重排」。
 *
 * 为什么需要它：`reviewArticle` 会写真实 `review.json`，并把阶段打回 `review`；
 * 对已经停在 `design` 的稿子，直接重审会把「待发」打回「审稿」，必须再跑一次
 * `design`。先预演能把这两步的后果说清楚，避免拿真实数据试错。
 *
 * 边界：只读 data，不写 `review.json`、不改 stage、不发布、不改产品代码。
 *
 *   node scripts/review_preview.js --id <article-id>
 *   node scripts/review_preview.js --all
 *   node scripts/review_preview.js --id <id> --json
 *   node scripts/review_preview.js --all --write
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createWechatPipeline, reviewContent } = require("../hosts/shared/wechat_pipeline");
const { isReadyRecord, readinessIssue } = require("../hosts/shared/wechat_readiness");

const ROOT = path.resolve(__dirname, "..");
const REPORT_DIR = path.join(ROOT, "harness/reports");

function sha1(text) {
  return crypto.createHash("sha1").update(String(text || ""), "utf8").digest("hex");
}

/** 当前 review 只分四种：没有、不通过、绑定旧稿、可用。 */
function judgeCurrentReview({ review, draftSha }) {
  if (!review) return "missing";
  if (review.ok !== true) return "not_ok";
  if (String(review.draft_sha1 || "") !== String(draftSha || "")) return "stale";
  return "current";
}

/**
 * 下一步不是「审一下」这么简单：`reviewArticle` 会把阶段打回 review。
 * 因此 design/publish 的稿子重审后，必须再跑一次 design 才能回到待发。
 */
function nextAction({ stage, reviewState, html, body, wouldPass }) {
  if (stage === "track" || stage === "retro") return "none_published";
  if (!String(body || "").trim()) return "blocked_no_draft";
  if (!wouldPass) return "fix_content_then_review";
  if (reviewState === "current") {
    if (!String(html || "").trim()) return "design";
    if (stage === "design" || stage === "publish") return "none_ready";
    return "design";
  }
  if (stage === "design" || stage === "publish") return "review_then_design";
  return "review";
}

function buildPreview({ id, state, body, meta, html, review }) {
  const draftSha = sha1(body);
  const reviewState = judgeCurrentReview({ review, draftSha });
  const auto = reviewContent({ title: state.title, body, meta });
  const action = nextAction({
    stage: state.stage,
    reviewState,
    html,
    body,
    wouldPass: auto.ok,
  });
  return {
    id,
    title: state.title,
    stage: state.stage,
    chars: auto.stats && Number.isFinite(auto.stats.chars)
      ? auto.stats.chars
      : String(body || "").replace(/\s/g, "").length,
    draft_sha1: draftSha,
    html_present: Boolean(String(html || "").trim()),
    review_state: reviewState,
    ready_now: isReadyRecord({ stage: state.stage, draft: body, html, review }),
    not_ready_reason: readinessIssue({ stage: state.stage, draft: body, html, review }),
    would_pass: auto.ok,
    blockers: auto.blockers,
    warns: auto.warns,
    humanness: auto.humanness,
    can_become_ready: Boolean(String(body || "").trim() && auto.ok),
    stage_reset_on_review: Boolean(
      (state.stage === "design" || state.stage === "publish") && reviewState !== "current",
    ),
    next_action: action,
  };
}

function loadPreview(pipeline, id) {
  const state = pipeline.loadArticle(id);
  const body = pipeline.readFileOr(id, "draft.md", "");
  const html = pipeline.readFileOr(id, "article.html", "");
  const metaFile = path.join(pipeline.paths.articlesDir, id, "meta.json");
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(metaFile, "utf8")); } catch (_) { /* 没有就用空对象 */ }
  const reviewFile = path.join(pipeline.paths.articlesDir, id, "review.json");
  let review = null;
  try { review = JSON.parse(fs.readFileSync(reviewFile, "utf8")); } catch (_) { /* 没有当前审稿 */ }
  return buildPreview({ id, state, body, meta, html, review });
}

const ACTION_LABEL = {
  none_ready: "已可审批",
  review_then_design: "先审稿，再重排（会暂时打回 review）",
  review: "先审稿",
  design: "补排版",
  fix_content_then_review: "先修内容 blocker，再审",
  blocked_no_draft: "缺正文",
  none_published: "已发布，不再动",
};

function markdown(rows) {
  const lines = [
    "# 审稿只读预演",
    "",
    `生成时间：${new Date().toISOString()}`,
    "",
    "| 稿子 | 阶段 | 现在待发 | 当前 review | 预演能过 | 下一步 |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of rows) {
    lines.push(
      `| ${r.title} | ${r.stage} | ${r.ready_now ? "是" : "否"} | ${r.review_state} | ${r.would_pass ? "是" : "否"} | ${ACTION_LABEL[r.next_action] || r.next_action} |`,
    );
  }
  lines.push("", "## 明细", "");
  for (const r of rows) {
    lines.push(`### ${r.title}`, "");
    lines.push(`- id：\`${r.id}\``);
    lines.push(`- 阶段：\`${r.stage}\`；正文 ${r.chars} 字（产品口径）；draft sha1：\`${r.draft_sha1}\``);
    lines.push(`- 当前 review：\`${r.review_state}\`；不待发原因：\`${r.not_ready_reason || "无"}\``);
    lines.push(`- 预演审稿：${r.would_pass ? "通过" : "不通过"}；blocker：${r.blockers.length ? r.blockers.map((b) => b.code).join("、") : "0"}；warn：${r.warns.length ? r.warns.map((w) => w.code).join("、") : "0"}`);
    lines.push(`- 人味分：${r.humanness.score}/100；下一步：${ACTION_LABEL[r.next_action] || r.next_action}`);
    if (r.stage_reset_on_review) {
      lines.push("- **注意**：真实审稿会把阶段打回 `review`；要回到待发，必须再跑一次 `design`。");
    }
    lines.push("");
  }
  lines.push("## 边界", "");
  lines.push("- 只读 `data/`；没有写 `review.json`、没有改 stage、没有发布。");
  lines.push("- 预演复用生产 `reviewContent`，不另写一套审稿规则。");
  lines.push("- 真正应用需要在用户拍板后执行 `review` + `design`；本脚本不会自动写。");
  return lines.join("\n") + "\n";
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--write") out.write = true;
    else if (a === "--all") out.all = true;
    else if (a === "--id") { out.id = argv[i + 1]; i += 1; }
    else if (a.startsWith("--id=")) out.id = a.slice(5);
    else out._.push(a);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataRoot = process.env.BITBOT_DATA_ROOT || path.join(ROOT, "data");
  const pipeline = createWechatPipeline({ dataRoot });
  let ids = [];
  if (args.all) {
    ids = pipeline.listArticles()
      .filter((a) => !["track", "retro"].includes(a.stage))
      .map((a) => a.id);
  } else if (args.id) {
    ids = [args.id];
  } else {
    process.stderr.write("用法：node scripts/review_preview.js --id <article-id> | --all [--json] [--write]\n");
    process.exitCode = 1;
    return;
  }

  let rows;
  try {
    rows = ids.map((id) => loadPreview(pipeline, id));
  } catch (err) {
    process.stderr.write(`✗ ${err.message}\n`);
    process.exitCode = 1;
    return;
  }

  const report = {
    generated_at: new Date().toISOString(),
    data_root: dataRoot,
    read_only: true,
    articles: rows,
  };
  if (args.write) {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    fs.writeFileSync(path.join(REPORT_DIR, "review-preview-latest.json"), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(REPORT_DIR, "review-preview-latest.md"), markdown(rows));
  }
  if (args.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    process.stdout.write(markdown(rows));
    if (!args.write) process.stdout.write("\n（只读预演，未写报告；加 --write 落 harness/reports/）\n");
  }
  if (rows.some((r) => r.next_action === "fix_content_then_review" || r.next_action === "blocked_no_draft")) {
    process.exitCode = 2;
  }
}

if (require.main === module) main();

module.exports = { judgeCurrentReview, nextAction, buildPreview, loadPreview, markdown };
