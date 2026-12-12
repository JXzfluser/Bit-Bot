#!/usr/bin/env node
"use strict";

/**
 * 公众号内容 Evals v1。
 *
 * 评分器是确定性的：直接复用生产审稿用的 reviewContent，不调模型、不自评。
 * 题库分两套：
 *   cases.jsonl     公开题，允许被优化器看到；
 *   heldback.jsonl  封存题，只在最后一轮验收时跑，优化器不得读、不得改。
 *
 * 用法：
 *   node scripts/eval_wechat.js                  # 公开题
 *   node scripts/eval_wechat.js --heldback       # 封存题
 *   node scripts/eval_wechat.js --all --json     # 两套一起，机器可读
 *   node scripts/eval_wechat.js --update-baseline
 */

const fs = require("fs");
const path = require("path");
const { grade } = require("../harness/evals/wechat/grader");

const ROOT = path.resolve(__dirname, "..");
const EVAL_DIR = path.join(ROOT, "harness", "evals", "wechat");
const CASES = path.join(EVAL_DIR, "cases.jsonl");
const HELD = path.join(EVAL_DIR, "heldback.jsonl");
const BASELINE = path.join(EVAL_DIR, "baseline.json");

function readJsonl(file) {
  const text = fs.readFileSync(file, "utf8");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, i) => {
      try {
        return JSON.parse(line);
      } catch (err) {
        throw new Error(`${path.basename(file)}:${i + 1} 不是合法 JSON：${err.message}`);
      }
    });
}

function codes(result) {
  return [
    ...(result.blockers || []).map((b) => b.code),
    ...(result.warns || []).map((w) => w.code),
  ];
}

function runCase(c) {
  if (!c || !c.id) return { id: "(missing)", pass: false, why: ["case 缺 id"] };
  const result = grade({
    title: c.title || "",
    body: c.body || "",
    meta: c.meta || {},
    facts: c.facts || null,
  });
  const found = codes(result);
  const expect = c.expect || {};
  const why = [];
  if (Boolean(result.ok) !== Boolean(expect.ok)) {
    why.push(`ok 期望 ${Boolean(expect.ok)} 实际 ${Boolean(result.ok)}`);
  }
  for (const code of expect.has || []) {
    if (!found.includes(code)) why.push(`缺少预期规则 ${code}`);
  }
  for (const code of expect.not || []) {
    if (found.includes(code)) why.push(`出现禁止规则 ${code}`);
  }
  if (!expect.ok && (result.blockers || []).length === 0) {
    why.push("期望打回但没有任何 blocker");
  }
  return {
    id: c.id,
    kind: c.kind || "",
    pass: why.length === 0,
    why,
    actual: {
      ok: result.ok,
      codes: found,
      chars: result.stats.chars,
      humanness: result.humanness.score,
    },
  };
}

function summarize(rows) {
  const total = rows.length;
  const passed = rows.filter((r) => r.pass).length;
  const codeCount = {};
  for (const r of rows) {
    for (const code of (r.actual && r.actual.codes) || []) {
      codeCount[code] = (codeCount[code] || 0) + 1;
    }
  }
  return {
    total,
    passed,
    failed: total - passed,
    pass_rate: total ? Number((passed / total).toFixed(4)) : 0,
    code_counts: codeCount,
  };
}

function loadBaseline() {
  try {
    return JSON.parse(fs.readFileSync(BASELINE, "utf8"));
  } catch (_) {
    return null;
  }
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const wantHeld = args.includes("--heldback") || args.includes("--all");
  const wantPublic = !args.includes("--heldback") || args.includes("--all");
  const updateBaseline = args.includes("--update-baseline");

  const suites = [];
  if (wantPublic) suites.push({ name: "public", file: CASES });
  if (wantHeld) suites.push({ name: "heldback", file: HELD });

  const report = { at: new Date().toISOString(), suites: {}, baseline: loadBaseline() };
  let failed = 0;

  for (const suite of suites) {
    const rows = readJsonl(suite.file).map(runCase);
    const summary = summarize(rows);
    report.suites[suite.name] = {
      file: path.relative(ROOT, suite.file),
      ...summary,
      cases: rows,
    };
    failed += summary.failed;
  }

  const current = {
    public_pass_rate: report.suites.public ? report.suites.public.pass_rate : null,
    heldback_pass_rate: report.suites.heldback ? report.suites.heldback.pass_rate : null,
    public_total: report.suites.public ? report.suites.public.total : null,
    heldback_total: report.suites.heldback ? report.suites.heldback.total : null,
  };
  report.current = current;

  if (updateBaseline) {
    fs.writeFileSync(
      BASELINE,
      JSON.stringify({ ...current, updated_at: new Date().toISOString() }, null, 2) + "\n",
      "utf8",
    );
    report.baseline_updated = true;
  }

  const base = report.baseline;
  if (!updateBaseline && base) {
    if (base.public_pass_rate != null && current.public_pass_rate != null &&
        current.public_pass_rate + 1e-9 < base.public_pass_rate) {
      failed += 1;
      report.regression = `public ${current.public_pass_rate} < baseline ${base.public_pass_rate}`;
    }
    if (base.heldback_pass_rate != null && current.heldback_pass_rate != null &&
        current.heldback_pass_rate + 1e-9 < base.heldback_pass_rate) {
      failed += 1;
      report.regression = (report.regression ? report.regression + "; " : "") +
        `heldback ${current.heldback_pass_rate} < baseline ${base.heldback_pass_rate}`;
    }
  }

  fs.writeFileSync(
    path.join(EVAL_DIR, "last-run.json"),
    JSON.stringify(report, null, 2) + "\n",
    "utf8",
  );

  if (asJson) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    for (const [name, s] of Object.entries(report.suites)) {
      console.log(`\n## ${name}  ${s.passed}/${s.total}  pass_rate=${s.pass_rate}`);
      for (const row of s.cases) {
        const mark = row.pass ? "✓" : "✗";
        const detail = row.pass ? "" : "  " + row.why.join("；");
        console.log(`${mark} ${row.id}  ok=${row.actual.ok} codes=${row.actual.codes.join(",")}${detail}`);
      }
    }
    if (report.baseline_updated) console.log("\nbaseline 已更新");
    if (report.regression) console.log("\n回归：" + report.regression);
    console.log(failed === 0 ? "\nEVAL PASS" : `\nEVAL FAIL (${failed})`);
  }

  process.exit(failed === 0 ? 0 : 1);
}

main();
