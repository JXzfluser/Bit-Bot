#!/usr/bin/env node
"use strict";

/**
 * 审批命令干跑执行器：把一页审批包里的真实稿、选题、CTA 三项，
 * 在临时 dataRoot 里按批准后的命令走一遍，证明命令可执行、后置条件成立，
 * 同时确认真实 data/ 和产品文件没有被改动。
 *
 *   node scripts/approval_rehearse.js
 *   node scripts/approval_rehearse.js --json
 *   node scripts/approval_rehearse.js --write
 *   node scripts/approval_rehearse.js --keep
 *
 * 边界：
 * - 只读真实 data/、产品文件和 harness/；
 * - 真实稿的 review/design 与选题 add 只在 os.tmpdir() 的副本里执行；
 * - CTA 不应用补丁，只核对预演报告、产品 sha1 和“只改一行”的形状；
 * - 不绕过用户批准，不写真实 topics.json，不写真实 review.json。
 */

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { createWechatPipeline } = require("../hosts/shared/wechat_pipeline");
const { loadPreview } = require("./review_preview");
const { sha1Text } = require("./north_star");

const ROOT = path.resolve(__dirname, "..");
const REPORT_DIR = path.join(ROOT, "harness/reports");
const PRODUCT_FILE = path.join(ROOT, "hosts/shared/wechat_pipeline.js");
const PROBE_FILE = path.join(ROOT, "harness/reports/2026-12-10-cta-probe.json");
const TOPIC_REPORT = "harness/reports/2026-12-10-topic-candidates.md";

const HELP = `用法：
  node scripts/approval_rehearse.js [--write] [--json] [--keep]

选项：
  --write        写 harness/reports/YYYY-MM-DD-approval-rehearse.md/.json
                 和 harness/reports/approval-rehearse-latest.md/.json
  --json         输出结构化 JSON，不写文件
  --keep         保留临时 dataRoot，便于排查；默认清理
  --help, -h     显示本帮助，不读取数据

边界：真实稿/选题只在临时 dataRoot 执行；CTA 只核对证据；不写真实 data/，
不改产品代码，不绕过用户批准。`;

function localDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseArgs(argv) {
  const opts = { write: false, json: false, keep: false, help: false };
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--write") opts.write = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--keep") opts.keep = true;
    else if (arg.startsWith("-")) throw new Error(`未知参数 ${arg}；用 --help 查看用法`);
    else throw new Error(`多余参数 ${arg}；用 --help 查看用法`);
  }
  return opts;
}

function hashTree(root) {
  if (!fs.existsSync(root)) return "missing";
  const h = crypto.createHash("sha1");
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      const rel = path.relative(root, file);
      if (entry.isDirectory()) {
        h.update(`D:${rel}\n`);
        walk(file);
      } else if (entry.isFile()) {
        h.update(`F:${rel}\n`);
        h.update(fs.readFileSync(file));
      }
    }
  };
  walk(root);
  return h.digest("hex");
}

function articlePostcondition(preview, expectedDraftSha1) {
  const p = preview || {};
  const issues = [];
  if (p.ready_now !== true) issues.push("not_ready");
  if (p.review_state !== "current") issues.push("review_not_current");
  if (p.stage !== "design") issues.push("stage_not_design");
  if (expectedDraftSha1 && p.draft_sha1 !== expectedDraftSha1) issues.push("draft_sha1_mismatch");
  return { ok: issues.length === 0, issues };
}

function topicsPostcondition(topics, expectedCount) {
  const list = Array.isArray(topics) ? topics : [];
  const issues = [];
  if (list.length !== Number(expectedCount)) issues.push(`topics_count:${list.length}!=${expectedCount}`);
  const titles = new Set(list.map((topic) => String(topic.title || "").trim()));
  if (titles.size !== list.length) issues.push("duplicate_titles");
  if (list.some((topic) => !String(topic.title || "").trim())) issues.push("empty_title");
  return { ok: issues.length === 0, issues };
}

function ctaLine(productSource) {
  return String(productSource || "").split("\n").find((line) => line.trim().startsWith("const CTA_PATTERNS")) || "";
}

function ctaEvidencePostcondition({ probe, productSha1, productSource } = {}) {
  const p = probe || {};
  const issues = [];
  if (p.ok !== true) issues.push("probe_not_ok");
  if (!p.product_sha1) issues.push("probe_sha_missing");
  else if (p.product_sha1 !== productSha1) issues.push("product_sha1_mismatch");
  if (Number(p.real_after_pass) !== Number(p.real_total) || Number(p.real_total) <= 0) {
    issues.push("real_drafts_not_all_pass");
  }
  if (Number(p.synthetic_matched) !== Number(p.synthetic_total) || Number(p.synthetic_total) <= 0) {
    issues.push("synthetic_cases_not_all_match");
  }

  const current = ctaLine(productSource);
  const proposed = String(p.proposed_line || "").trim();
  if (!current) issues.push("cta_line_missing");
  if (!proposed) issues.push("proposed_line_missing");
  if (current && proposed) {
    if (current.trim() === proposed) issues.push("no_change");
    const lines = String(productSource).split("\n");
    let diff = 0;
    for (const line of lines) {
      if (line === current) diff += line !== proposed ? 1 : 0;
    }
    if (diff !== 1) issues.push(`diff_lines:${diff}`);
  }
  return { ok: issues.length === 0, issues, current_line: current.trim(), proposed_line: proposed };
}

function runWx(args, tempRoot) {
  const r = spawnSync(process.execPath, ["scripts/wx.js", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60000,
    env: { ...process.env, BITBOT_DATA_ROOT: tempRoot },
  });
  return {
    code: r.status,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
  };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

function rehearseArticle(decision, tempRoot) {
  if (!decision || decision.status !== "ready_to_apply") {
    return { status: "skipped", reason: decision ? decision.status : "missing_decision" };
  }
  const id = String((decision.target || {}).article_id || "");
  if (!id) return { status: "failed", issues: ["article_id_missing"] };

  const review = runWx(["review", "--id", id], tempRoot);
  const reviewJson = parseJson(review.stdout);
  if (review.code !== 0 || !reviewJson || reviewJson.ok !== true) {
    return {
      status: "failed",
      id,
      issues: ["review_failed"],
      review_exit: review.code,
      review_result: reviewJson,
      stderr: review.stderr.trim(),
    };
  }

  const design = runWx(["design", "--id", id], tempRoot);
  const designJson = parseJson(design.stdout);
  if (design.code !== 0 || !designJson || designJson.ok !== true) {
    return {
      status: "failed",
      id,
      issues: ["design_failed"],
      design_exit: design.code,
      design_result: designJson,
      stderr: design.stderr.trim(),
    };
  }

  const pipeline = createWechatPipeline({ dataRoot: tempRoot });
  const preview = loadPreview(pipeline, id);
  const post = articlePostcondition(preview, (decision.target || {}).draft_sha1);
  return {
    status: post.ok ? "rehearsed_pass" : "failed",
    id,
    issues: post.issues,
    stage: preview.stage,
    review_state: preview.review_state,
    ready_now: preview.ready_now,
    draft_sha1: preview.draft_sha1,
    chars: preview.chars,
  };
}

function rehearseTopics(decision, tempRoot) {
  if (!decision || decision.status !== "ready_to_apply") {
    return { status: "skipped", reason: decision ? decision.status : "missing_decision" };
  }
  const candidates = Array.isArray((decision.target || {}).candidates) ? decision.target.candidates : [];
  if (!candidates.length) return { status: "failed", issues: ["candidates_missing"] };

  const pipeline = createWechatPipeline({ dataRoot: tempRoot });
  const articlesBefore = pipeline.listArticles().length;
  const added = [];
  for (const topic of candidates) {
    const result = runWx([
      "topic", "add",
      "--title", String(topic.title || ""),
      "--kind", String(topic.kind || ""),
      "--evidence", `${TOPIC_REPORT}#${topic.key || ""}`,
    ], tempRoot);
    const body = parseJson(result.stdout);
    if (result.code !== 0 || !body || !body.id) {
      return {
        status: "failed",
        issues: ["topic_add_failed"],
        topic: topic.title,
        exit: result.code,
        stderr: result.stderr.trim(),
      };
    }
    added.push({ id: body.id, title: body.title, kind: body.kind });
  }

  const topics = pipeline.rankTopics();
  const post = topicsPostcondition(topics, candidates.length);
  const articlesAfter = pipeline.listArticles().length;
  if (articlesAfter !== articlesBefore) post.issues.push("articles_changed");
  return {
    status: post.ok ? "rehearsed_pass" : "failed",
    issues: post.issues,
    expected: candidates.length,
    topics_total: topics.length,
    added,
    articles_before: articlesBefore,
    articles_after: articlesAfter,
  };
}

function checkCta(decision, productSource, productSha1) {
  if (!decision || decision.status !== "ready_to_apply") {
    return { status: "skipped", reason: decision ? decision.status : "missing_decision" };
  }
  let probe = null;
  try {
    probe = JSON.parse(fs.readFileSync(PROBE_FILE, "utf8"));
  } catch (_) {
    return { status: "failed", issues: ["probe_missing"] };
  }
  const post = ctaEvidencePostcondition({ probe, productSha1, productSource });
  return {
    status: post.ok ? "evidence_checked" : "failed",
    issues: post.issues,
    product_sha1: productSha1,
    probe_sha1: probe.product_sha1 || "",
    real: `${probe.real_after_pass}/${probe.real_total}`,
    synthetic: `${probe.synthetic_matched}/${probe.synthetic_total}`,
    note: "只核对证据与单行补丁形状；没有应用补丁。",
  };
}

function summaryOf(report) {
  const decisions = report.decisions || {};
  const values = Object.values(decisions);
  return {
    rehearsed: values.filter((d) => d.status === "rehearsed_pass").length,
    evidence_checked: values.filter((d) => d.status === "evidence_checked").length,
    failed: values.filter((d) => d.status === "failed").length,
    skipped: values.filter((d) => d.status === "skipped").length,
  };
}

function markdown(report) {
  const lines = [];
  lines.push(`# 审批命令干跑 ${report.report_date}`);
  lines.push("");
  lines.push(`> 真实稿/选题只在临时 dataRoot 执行；CTA 只核对证据。真实 \`data/\` 未写，产品文件未改。`);
  lines.push("");
  lines.push("## 结论");
  lines.push("");
  lines.push(`- 干跑通过：${report.summary.rehearsed} 项；证据核对：${report.summary.evidence_checked} 项；失败：${report.summary.failed}；跳过：${report.summary.skipped}。`);
  lines.push(`- 真实 data 未变：${report.invariants.real_data_unchanged ? "是" : "否"}；产品文件未变：${report.invariants.product_unchanged ? "是" : "否"}。`);
  lines.push("");
  for (const [key, value] of Object.entries(report.decisions || {})) {
    lines.push(`## ${key}`);
    lines.push("");
    lines.push(`- 状态：\`${value.status}\``);
    if (value.issues && value.issues.length) lines.push(`- 问题：${value.issues.join("、")}`);
    if (value.id) lines.push(`- 真实稿：${value.id}；阶段 \`${value.stage}\`；review \`${value.review_state}\`；待发 ${value.ready_now ? "是" : "否"}。`);
    if (value.topics_total !== undefined) lines.push(`- 选题：${value.topics_total} 条；文章数 ${value.articles_before} → ${value.articles_after}。`);
    if (value.product_sha1) lines.push(`- 产品 sha1：\`${value.product_sha1}\`；预演 sha1：\`${value.probe_sha1}\`；真实草稿 ${value.real}，合成 ${value.synthetic}。`);
    if (value.note) lines.push(`- 说明：${value.note}`);
    lines.push("");
  }
  lines.push("## 边界");
  lines.push("");
  lines.push("- 本脚本不执行真实 review/design，不写真实 topics.json，不应用 CTA 补丁。");
  lines.push("- 干跑通过只证明命令与后置条件成立，不等于用户已批准，也不等于公众号已发布。");
  lines.push("- 真实执行仍需用户明确批准，并按审批包备份和回滚。");
  lines.push("");
  return lines.join("\n") + "\n";
}

function loadPack() {
  const r = spawnSync(process.execPath, ["scripts/approval_pack.js", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60000,
    env: process.env,
  });
  if (r.status !== 0) throw new Error(`审批包生成失败：${(r.stderr || r.stdout || "").trim()}`);
  const pack = parseJson(r.stdout);
  if (!pack) throw new Error("审批包没有输出可解析 JSON");
  return pack;
}

function decisionById(pack, id) {
  return (pack.decisions || []).find((decision) => decision.id === id) || null;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }

  const realRoot = process.env.BITBOT_DATA_ROOT || path.join(ROOT, "data");
  const realWechat = path.join(realRoot, "wechat-mp");
  if (!fs.existsSync(realWechat)) throw new Error(`没有真实公众号数据：${realWechat}`);

  const productBefore = sha1Text(fs.readFileSync(PRODUCT_FILE, "utf8"));
  const dataBefore = hashTree(realWechat);
  const pack = loadPack();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-approval-rehearse-"));
  let report = null;

  try {
    fs.cpSync(realWechat, path.join(tempRoot, "wechat-mp"), { recursive: true });
    const goals = path.join(realRoot, "goals");
    if (fs.existsSync(goals)) fs.cpSync(goals, path.join(tempRoot, "goals"), { recursive: true });

    const productSource = fs.readFileSync(PRODUCT_FILE, "utf8");
    const decisions = {
      article: rehearseArticle(decisionById(pack, "article-review-design"), tempRoot),
      cta: checkCta(decisionById(pack, "cta-pattern-patch"), productSource, productBefore),
      topics: rehearseTopics(decisionById(pack, "topics-pool"), tempRoot),
    };
    const dataAfter = hashTree(realWechat);
    const productAfter = sha1Text(fs.readFileSync(PRODUCT_FILE, "utf8"));
    report = {
      schema: "approval-rehearse/v1",
      report_date: localDate(),
      generated_at: new Date().toISOString(),
      read_only: true,
      temp_data_root: opts.keep ? tempRoot : null,
      temp_kept: Boolean(opts.keep),
      decisions,
      invariants: {
        real_data_unchanged: dataBefore === dataAfter,
        product_unchanged: productBefore === productAfter,
      },
      summary: {},
    };
    report.summary = summaryOf(report);
  } finally {
    if (!opts.keep) fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  const text = markdown(report);
  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else console.log(text);
  if (opts.write) {
    const date = report.report_date;
    const files = [
      [path.join(REPORT_DIR, `${date}-approval-rehearse.md`), text],
      [path.join(REPORT_DIR, `${date}-approval-rehearse.json`), JSON.stringify(report, null, 2) + "\n"],
      [path.join(REPORT_DIR, "approval-rehearse-latest.md"), text],
      [path.join(REPORT_DIR, "approval-rehearse-latest.json"), JSON.stringify(report, null, 2) + "\n"],
    ];
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    for (const [file, body] of files) fs.writeFileSync(file, body, "utf8");
    console.log(`\n报告：${path.relative(ROOT, files[0][0])}`);
    console.log(`最新：${path.relative(ROOT, files[2][0])}`);
  }

  const failed = report.summary.failed > 0 ||
    !report.invariants.real_data_unchanged ||
    !report.invariants.product_unchanged;
  if (failed) process.exitCode = 2;
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`审批干跑失败：${String((err && err.message) || err)}`);
    process.exit(2);
  }
}

module.exports = {
  articlePostcondition,
  topicsPostcondition,
  ctaEvidencePostcondition,
  ctaLine,
  summaryOf,
  markdown,
  parseArgs,
};
