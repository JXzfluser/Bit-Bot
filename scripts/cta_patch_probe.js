#!/usr/bin/env node
"use strict";

/**
 * 产品 A/B 判定的补丁预演。
 *
 * 不修改 hosts/shared/wechat_pipeline.js，只把它复制到临时目录，
 * 替换 CTA_PATTERNS 一行后 require，回答两个问题：
 *   1. 9 份真实沙盒草稿，补丁后能不能过产品审稿？
 *   2. 只有 A、只有 B、普通清单、提到 A 股等负例，补丁后会不会误放行？
 *
 * 用法：
 *   node scripts/cta_patch_probe.js
 *   node scripts/cta_patch_probe.js --json
 *
 * 边界：只读产品代码和已提交草稿；临时文件写到 os.tmpdir()；
 * 只写 harness/reports/ 下的探针报告；不应用补丁。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CASES_FILE = path.join(ROOT, "harness", "evals", "wechat", "cta-cases.json");
const PRODUCT_FILE = path.join(ROOT, "hosts", "shared", "wechat_pipeline.js");
const REPORT_MD = path.join(ROOT, "harness", "reports", "2026-12-10-cta-probe.md");
const REPORT_JSON = path.join(ROOT, "harness", "reports", "2026-12-10-cta-probe.json");

const PROPOSED_LINE = String.raw`const CTA_PATTERNS = [/选\s*A\s*\/\s*B/i, /A\s*还是\s*B/, /回复\s*A/, /扣\s*1/, /选\s*[ABC]\b/, /^\s*\*{0,2}A\*{0,2}[.．、:：)）]\s*(?:先|再|把|给|用|写|跑|改|查|补|砍|发|回|选|做|看|试|停|加|删|换|列|标|挂|关|挪|重跑|挑|拆|合|移|调|存|留|统计|整理)[^\n]{8,}[\s\S]{0,240}?^\s*\*{0,2}B\*{0,2}[.．、:：)）]\s*(?:先|再|把|给|用|写|跑|改|查|补|砍|发|回|选|做|看|试|停|加|删|换|列|标|挂|关|挪|重跑|挑|拆|合|移|调|存|留|统计|整理)[^\n]{8,}/m];`;

function arg(name, fallback = "") {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) return process.argv[i + 1];
  return fallback;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function splitDraft(file) {
  const raw = fs.readFileSync(file, "utf8");
  const m = raw.match(/^# ([^\n]+)\n\n([\s\S]*)$/);
  if (!m) throw new Error(`草稿没有 # 标题：${file}`);
  return { title: m[1].trim(), body: m[2] };
}

function blockerCodes(result) {
  return (result.blockers || []).map((b) => b.code);
}

function ctaBlocked(result) {
  return blockerCodes(result).includes("no_ab_cta");
}

function otherBlockers(result) {
  return (result.blockers || []).filter((b) => b.code !== "no_ab_cta");
}

function review(mod, title, body) {
  return mod.reviewContent({ title, body, meta: { digest: "cta patch probe" } });
}

function short(file) {
  return path.relative(ROOT, file);
}

function loadProposed() {
  const source = fs.readFileSync(PRODUCT_FILE, "utf8");
  const lines = source.split("\n");
  const idx = lines.findIndex((line) => line.trim().startsWith("const CTA_PATTERNS"));
  if (idx < 0) throw new Error("产品文件里没有找到 CTA_PATTERNS 常量");
  const currentLine = lines[idx];
  lines[idx] = PROPOSED_LINE;
  const patchedSource = lines.join("\n");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-cta-probe-"));
  const tmpFile = path.join(tmpDir, "wechat_pipeline_proposed.js");
  fs.writeFileSync(tmpFile, patchedSource);
  return { currentLine, patchedSource, tmpFile, proposed: require(tmpFile) };
}

function run() {
  const cases = JSON.parse(fs.readFileSync(CASES_FILE, "utf8"));
  const original = require(PRODUCT_FILE);
  const patch = loadProposed();

  const real = [];
  for (const file of cases.real_drafts) {
    const abs = path.join(ROOT, file);
    const draft = splitDraft(abs);
    const before = review(original, draft.title, draft.body);
    const after = review(patch.proposed, draft.title, draft.body);
    real.push({
      file,
      title: draft.title,
      before_ok: before.ok,
      after_ok: after.ok,
      before_blockers: blockerCodes(before),
      after_blockers: blockerCodes(after),
      before_cta_blocked: ctaBlocked(before),
      after_cta_blocked: ctaBlocked(after),
      after_other_blockers: otherBlockers(after),
    });
  }

  const baseDraft = splitDraft(path.join(ROOT, cases.base_draft));
  const cut = baseDraft.body.lastIndexOf("\n## ");
  const baseBody = cut > 0 ? baseDraft.body.slice(0, cut) : baseDraft.body;

  const synthetic = [];
  for (const c of cases.synthetic) {
    const body = `${baseBody}\n\n## 文末\n\n${c.tail}`;
    const before = review(original, baseDraft.title, body);
    const after = review(patch.proposed, baseDraft.title, body);
    const afterPass = after.ok;
    const expectPass = c.expect === "pass";
    synthetic.push({
      id: c.id,
      expect: c.expect,
      before_cta_blocked: ctaBlocked(before),
      after_cta_blocked: ctaBlocked(after),
      after_ok: afterPass,
      after_blockers: blockerCodes(after),
      matched: afterPass === expectPass,
    });
  }

  const realPass = real.filter((r) => r.after_ok).length;
  const syntheticMatched = synthetic.filter((s) => s.matched).length;

  const knownIssues = (cases.known_issues || []).map((c) => {
    const body = `${baseBody}\n\n## 文末\n\n${c.tail}`;
    const before = review(original, baseDraft.title, body);
    const after = review(patch.proposed, baseDraft.title, body);
    return {
      id: c.id,
      note: c.note || "",
      before_cta_blocked: ctaBlocked(before),
      after_cta_blocked: ctaBlocked(after),
      after_ok: after.ok,
      after_blockers: blockerCodes(after),
    };
  });
  const ok = realPass === real.length && syntheticMatched === synthetic.length;

  const report = {
    generated_at: new Date().toISOString(),
    product_file: short(PRODUCT_FILE),
    product_sha1: require("crypto").createHash("sha1").update(fs.readFileSync(PRODUCT_FILE)).digest("hex"),
    proposed_line: PROPOSED_LINE,
    current_line: patch.currentLine.trim(),
    real_total: real.length,
    real_after_pass: realPass,
    synthetic_total: synthetic.length,
    synthetic_matched: syntheticMatched,
    known_issues: knownIssues,
    ok,
    real,
    synthetic,
  };
  fs.writeFileSync(REPORT_JSON, JSON.stringify(report, null, 2) + "\n");

  const md = [];
  md.push("# 产品 A/B 判定补丁预演（未应用）");
  md.push("");
  md.push(`- 生成时间：${report.generated_at}`);
  md.push(`- 产品文件：\`${report.product_file}\`，sha1 \`${report.product_sha1}\``);
  md.push(`- 真实沙盒草稿：${report.real_after_pass}/${report.real_total} 份在补丁后过产品审稿`);
  md.push(`- 合成正负例：${report.synthetic_matched}/${report.synthetic_total} 条符合预期`);
  md.push(`- 既有误判：${report.known_issues.length} 条（不阻塞本次补丁，单独记录）`);
  md.push(`- 结论：${ok ? "补丁预演通过，可交给人拍板是否应用" : "补丁预演未通过，不能直接应用"}`);
  md.push("");
  md.push("> 本探针只把产品文件复制到临时目录、替换 `CTA_PATTERNS` 一行后 `require`；没有修改 `hosts/shared/wechat_pipeline.js`。");
  md.push("");
  md.push("## 提案改动");
  md.push("");
  md.push("```diff");
  md.push(`-${report.current_line}`);
  md.push(`+${report.proposed_line}`);
  md.push("```");
  md.push("");
  md.push("## 真实草稿");
  md.push("");
  md.push("| 草稿 | 补丁前 | 补丁后 | 补丁前 blocker | 补丁后 blocker |");
  md.push("| --- | --- | --- | --- | --- |");
  for (const r of real) {
    md.push(`| \`${r.file.split("/").slice(-3).join("/")}\` | ${r.before_ok ? "PASS" : "FAIL"} | ${r.after_ok ? "PASS" : "FAIL"} | ${r.before_blockers.join("、") || "无"} | ${r.after_blockers.join("、") || "无"} |`);
  }
  md.push("");
  md.push("## 合成正负例");
  md.push("");
  md.push("| 用例 | 期望 | 补丁后 | 结果 | blocker |");
  md.push("| --- | --- | --- | --- | --- |");
  for (const s of synthetic) {
    md.push(`| ${s.id} | ${s.expect} | ${s.after_ok ? "PASS" : "FAIL"} | ${s.matched ? "符合" : "不符合"} | ${s.after_blockers.join("、") || "无"} |`);
  }
  md.push("");
  md.push("## 既有误判（不阻塞本次补丁）");
  md.push("");
  md.push("| 用例 | 补丁前 | 补丁后 | 说明 |");
  md.push("| --- | --- | --- | --- |");
  for (const s of knownIssues) {
    md.push(`| ${s.id} | ${s.before_cta_blocked ? "拦住" : "放行"} | ${s.after_cta_blocked ? "拦住" : "放行"} | ${s.note} |`);
  }
  md.push("");
  md.push("## 边界");
  md.push("");
  md.push("- 真实草稿是已提交的 9 份沙盒稿，不是真实 `data/wechat-mp/` 文章。");
  md.push("- 合成用例只替换文末，正文来自同一份真实草稿，避免其他 blocker 干扰。");
  md.push("- 这不是产品代码变更，也不是发布验证；应用前仍需人拍板、补产品侧单测并跑全量门禁。");
  fs.writeFileSync(REPORT_MD, md.join("\n") + "\n");

  if (hasFlag("--json")) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  else process.stdout.write(`${REPORT_MD}\n`);
  process.exit(ok ? 0 : 1);
}

try {
  run();
} catch (err) {
  console.error("cta probe failed:", err && err.stack ? err.stack : err);
  process.exit(2);
}
