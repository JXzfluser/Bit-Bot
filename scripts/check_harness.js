#!/usr/bin/env node
"use strict";

/**
 * Harness 门禁：证明底座、题库、评分器和提案器都能跑，且边界没被绕过。
 * 不依赖运行时、不调模型。
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { grade } = require("../harness/evals/wechat/grader");
const { decide, reportPathFor, confirmDecision, confirmReportPathFor, confirmMarkdown } = require("../scripts/eval_generate");
const { isReadyRecord, readinessIssue, sha1Text } = require("../hosts/shared/wechat_readiness");
const { judgeCurrentReview, nextAction } = require("../scripts/review_preview");
const { classifyFailure, evidenceForRun, summarizeRun, gateFeasibility, diagnose } = require("../scripts/eval_diagnose");
const {
  articleDecision,
  ctaDecision,
  topicsDecision,
  buildPack,
  markdown: approvalMarkdown,
} = require("../scripts/approval_pack");
const {
  articlePostcondition,
  topicsPostcondition,
  ctaEvidencePostcondition,
  parseArgs: parseRehearseArgs,
  markdown: rehearseMarkdown,
} = require("../scripts/approval_rehearse");
const {
  RULES,
  guidanceForEvidence,
  evidenceForDiagnosis,
  withEvidenceGuidance,
  sortedClusters,
  rulesForClusters,
  stripAutoBlock,
  buildCandidate,
  makeVariants,
  generate,
} = require("../scripts/candidate_gen");

const ROOT = path.resolve(__dirname, "..");
let pass = 0;
let fail = 0;

function ok(cond, msg) {
  if (cond) {
    pass += 1;
    console.log("  ✓ " + msg);
  } else {
    fail += 1;
    console.log("  ✗ " + msg);
  }
}

function run(args) {
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

console.log("[1] 底座体检");
const audit = run(["scripts/harness_audit.js"]);
ok(audit.code === 0, "harness_audit 通过");
ok(/PASS=\d+ FAIL=0/.test(audit.out), "audit 无失败项");

console.log("[2] 公开题 + 封存题");
const evalRun = run(["scripts/eval_wechat.js", "--all", "--json"]);
ok(evalRun.code === 0, "eval_wechat --all 通过");
let report = null;
try {
  report = JSON.parse(evalRun.out);
} catch (_) {
  report = null;
}
ok(Boolean(report), "eval 输出可解析");
if (report) {
  ok(report.suites.public && report.suites.public.total === 20, "公开题 20 条");
  ok(report.suites.heldback && report.suites.heldback.total === 5, "封存题 5 条");
  ok(report.suites.public.pass_rate === 1, "公开题满分");
  ok(report.suites.heldback.pass_rate === 1, "封存题满分");
  ok(!report.regression, "没有低于 baseline");
}

console.log("[3] 封存题隔离");
const caseIds = new Set(
  fs
    .readFileSync(path.join(ROOT, "harness/evals/wechat/cases.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l).id),
);
const heldIds = fs
  .readFileSync(path.join(ROOT, "harness/evals/wechat/heldback.jsonl"), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l).id);
ok(heldIds.every((id) => !caseIds.has(id)), "封存题没有混进公开题");

console.log("[4] 提案器只写 proposals");
const dream = run(["scripts/dream_tick.js", "--dry-run"]);
ok(dream.code === 0, "dream_tick --dry-run 通过");
ok(/未写入/.test(dream.out), "dry-run 不落盘");
const src = fs.readFileSync(path.join(ROOT, "scripts/dream_tick.js"), "utf8");
ok(!/fs\.writeFileSync\((?:path\.join\()?GOALS/.test(src), "dream_tick 不写 goals");
ok(!/child_process|execSync|spawnSync/.test(src), "dream_tick 不执行外部命令");

console.log("[5] H2 brief 小样本");
const briefs = fs
  .readFileSync(path.join(ROOT, "harness/evals/wechat/briefs.jsonl"), "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));
ok(briefs.length === 20, "H2 brief 20 条");
ok(briefs.every((b) => Array.isArray(b.facts) && b.done), "H2 brief 有事实与交付要求");
ok(fs.existsSync(path.join(ROOT, "harness/evals/wechat/grader.js")), "harness grader 存在");
const driftCase = grade({
  title: "一个能看懂的标题",
  body: "这是一段正文，反复说明同一个边界。".repeat(40) + "\n\n这里写了 117 个。\n\nA. 先补证据。\nB. 先砍题。\n你选 A 还是 B？",
  meta: { digest: "测试" },
  facts: ["这里只允许 124 个。"],
});
ok(driftCase.blockers.some((b) => b.code === "numbers_drift"), "grader 拦截 facts 外数字");
const abCase = grade({
  title: "一个能看懂的标题",
  body: "这是一段正文，反复说明同一个边界。".repeat(40) + "\n\nA. 先补证据。\nB. 先砍题。",
  meta: { digest: "测试" },
  facts: null,
});
ok(!abCase.blockers.some((b) => b.code === "no_ab_cta"), "grader 放行 A./B. 写法");
const dryGen = run(["scripts/eval_generate.js", "--dry-run"]);
ok(dryGen.code === 0, "eval_generate --dry-run 通过");
ok(/将跑 20 条 brief/.test(dryGen.out), "dry-run 识别 20 条 brief");

console.log("[5b] H3 判定容差");
const row = (id, rate) => ({ id, gate_pass_rate: rate });
const result = (gate, score, rows, errors = []) => ({
  gate_pass_rate: gate,
  total_score: score,
  rows,
  errors,
});
const baseT = result(0.7, 1000, [row("a", 1), row("b", 1)]);
const oneDrop = result(0.85, 1200, [row("a", 1), row("b", 0.6667)]);
ok(decide(baseT, oneDrop, "robust").keep, "robust 容忍 1 个 1/3 下降");
ok(!decide(baseT, oneDrop, "strict").keep, "strict 拒绝 1 个 1/3 下降");
ok(decide(baseT, oneDrop, "A").keep, "容差别名 A 走 robust");
const twoDrops = result(0.85, 1200, [row("a", 0.6667), row("b", 0.6667)]);
ok(!decide(baseT, twoDrops, "robust").keep, "robust 拒绝 2 个下降");
ok(decide(baseT, twoDrops, "loose").keep, "loose 容忍 2 个 1/3 下降");
const deepDrop = result(0.85, 1200, [row("a", 1), row("b", 0)]);
ok(!decide(baseT, deepDrop, "loose").keep, "loose 拒绝单 brief 1.0 下降");
const tooSmall = result(0.75, 1050, [row("a", 1), row("b", 1)]);
ok(!decide(baseT, tooSmall, "robust").keep, "robust 拒绝整体涨幅不足");
const errored = result(0.9, 1200, [row("a", 1), row("b", 1)], ["boom"]);
ok(!decide(baseT, errored, "robust").keep, "候选生成失败直接拒绝");
const missing = result(0.9, 1200, [row("a", 1)]);
ok(!decide(baseT, missing, "robust").keep, "候选缺 brief 直接拒绝");

console.log("[5c] 北极星待发核验");
const draftT = "当前正文";
const currentReview = { ok: true, draft_sha1: sha1Text(draftT) };
ok(
  isReadyRecord({ stage: "design", draft: draftT, html: "<p>x</p>", review: currentReview }),
  "当前审稿匹配且有排版才算待发",
);
ok(
  !isReadyRecord({ stage: "design", draft: draftT, html: "<p>x</p>", review: null }),
  "缺当前审稿不算待发",
);
ok(
  !isReadyRecord({
    stage: "design",
    draft: draftT,
    html: "<p>x</p>",
    review: { ok: true, draft_sha1: sha1Text("旧正文") },
  }),
  "审稿与当前 draft 不一致不算待发",
);
ok(
  !isReadyRecord({ stage: "design", draft: draftT, html: "", review: currentReview }),
  "缺排版不算待发",
);
ok(
  readinessIssue({ stage: "design", draft: draftT, html: "<p>x</p>", review: null }) === "review_missing",
  "缺审稿原因可解释",
);
ok(
  readinessIssue({
    stage: "design",
    draft: draftT,
    html: "<p>x</p>",
    review: { ok: true, draft_sha1: sha1Text("旧正文") },
  }) === "review_stale",
  "审稿过期原因可解释",
);

console.log("[5d] 审稿预演判定");
ok(judgeCurrentReview({ review: null, draftSha: "a" }) === "missing", "预演识别缺审稿");
ok(
  judgeCurrentReview({ review: { ok: true, draft_sha1: "a" }, draftSha: "a" }) === "current",
  "预演识别当前审稿",
);
ok(
  judgeCurrentReview({ review: { ok: true, draft_sha1: "old" }, draftSha: "a" }) === "stale",
  "预演识别审稿过期",
);
ok(
  nextAction({ stage: "design", reviewState: "missing", html: "<p>x</p>", body: "正文", wouldPass: true }) ===
    "review_then_design",
  "design 稿重审后要再重排",
);
ok(
  nextAction({ stage: "design", reviewState: "current", html: "<p>x</p>", body: "正文", wouldPass: true }) ===
    "none_ready",
  "当前审稿匹配时已可审批",
);
ok(
  nextAction({ stage: "draft", reviewState: "missing", html: "", body: "正文", wouldPass: true }) === "review",
  "draft 稿先审稿",
);
ok(
  nextAction({ stage: "design", reviewState: "missing", html: "<p>x</p>", body: "正文", wouldPass: false }) ===
    "fix_content_then_review",
  "内容 blocker 未清时先修内容",
);

console.log("[5e] H3.3 评测诊断");
ok(
  classifyFailure({ ok: false, error: "boom" }).includes("generation_error"),
  "诊断识别生成失败",
);
ok(
  classifyFailure({
    ok: true,
    gate_pass: false,
    blockers: ["body_too_short", "title_too_long"],
    drift: [],
    warns: [],
  }).join(",") === "body_too_short,title_too_long",
  "诊断识别字数与标题 blocker",
);
ok(
  classifyFailure({ ok: true, gate_pass: false, blockers: [], drift: ["34"], warns: [] }).includes("numbers_drift"),
  "诊断识别数字漂移",
);
const diagRun = summarizeRun(
  { ok: true, title: "标题", chars: 560, gate_pass: false, humanness: 80, blockers: ["body_too_short"], warns: [], drift: [] },
  0,
);
ok(diagRun.chars === 560 && diagRun.title_chars === 2, "诊断保留字数与标题长度");
const diagRow = (id, rate, runs) => ({
  id,
  title_hint: id,
  gate_pass_rate: rate,
  avg_humanness: 80,
  avg_composite: 180,
  runs,
  drift: [],
  errors: [],
});
const diagPass = () => ({
  ok: true,
  title: "标题",
  chars: 700,
  gate_pass: true,
  humanness: 80,
  blockers: [],
  warns: [],
  drift: [],
});
const diagReport = {
  date: "2026-12-11",
  tolerance: "robust",
  decision: { keep: false, reason: "测试拒绝" },
  baseline: {
    gate_pass_rate: 1,
    total_score: 1000,
    avg_humanness: 80,
    rows: [diagRow("g01", 1, [diagPass(), diagPass(), diagPass()]), diagRow("g02", 1, [diagPass(), diagPass(), diagPass()])],
  },
  candidate: {
    gate_pass_rate: 0.6667,
    total_score: 900,
    avg_humanness: 80,
    rows: [
      diagRow("g01", 1 / 3, [
        { ...diagPass(), gate_pass: false, chars: 560, blockers: ["body_too_short"] },
        diagPass(),
        diagPass(),
      ]),
      diagRow("g02", 1, [diagPass(), diagPass(), diagPass()]),
    ],
  },
};
const diag = diagnose(diagReport, "synthetic.json");
ok(diag.schema === "h3.3-diagnostics/v2", "诊断报告升级为 v2");
ok(diag.candidate.failure_counts.body_too_short === 1, "诊断汇总候选失败簇");
ok(diag.drops.length === 1 && diag.drops[0].id === "g01", "诊断列出 brief 降幅");
ok(
  diag.recommendations.some((r) => r.code === "body_too_short" && /600 字/.test(r.action)),
  "诊断给出字数修复动作",
);
const gateReport = {
  date: "2026-12-11",
  repeats: 1,
  baseline: { gate_pass_rate: 0.5, total_score: 100 },
  candidate: {
    gate_pass_rate: 0.75,
    total_score: 78,
    rows: [
      diagRow("g01", 1, [
        { ...diagPass(), composite: 26 },
        { ...diagPass(), composite: 26 },
        { ...diagPass(), composite: 26 },
      ]),
      diagRow("g02", 0, [{ ...diagPass(), gate_pass: false, composite: 0 }]),
    ],
  },
};
const gate = gateFeasibility(gateReport);
ok(gate.available && gate.runs === 4 && gate.fail_runs === 1, "门禁可达性统计 run 与失败数");
ok(gate.ceiling_if_all_failures_reach_pass_avg.total_score === 104, "门禁可达性算出门禁上限分");
ok(gate.verdict === "unreachable_total_with_current_passing_runs", "门禁可达性识别总分门不可达");
ok(gate.shortfall_total === 6 && gate.required_fixed_run_avg === 32, "门禁可达性算清差距与所需均分");
const perfectGate = gateFeasibility({
  repeats: 1,
  baseline: { gate_pass_rate: 0.8, total_score: 100 },
  candidate: {
    gate_pass_rate: 1,
    total_score: 108,
    rows: [diagRow("g01", 1, [{ ...diagPass(), composite: 108 }])],
  },
});
ok(perfectGate.verdict === "no_failed_runs_but_total_short", "门禁可达性识别无失败 run 但总分不足");
ok(perfectGate.required_pass_run_avg === 110, "门禁可达性算出无失败 run 时所需均分");
const evidenceRun = summarizeRun(
  {
    ok: true,
    title: "标题",
    body: "| 业务状态 | 不持有 | 唯一持有方 |\n后来我发现失去了唯一的对照。",
    chars: 700,
    gate_pass: false,
    humanness: 80,
    blockers: ["absolute_claim"],
    warns: [],
    drift: [],
  },
  0,
);
ok(evidenceRun.evidence.length >= 2, "诊断从失败 run 摘出原文证据");
ok(evidenceRun.evidence.some((item) => /持有方/.test(item.snippet)), "原文证据保留表格行上下文");
ok(evidenceForRun({ ok: true, body: "没有红线词" }).length === 0, "没有命中词时不编造证据");

console.log("[5f] 评测脚本参数安全");
const h21Path = path.join(ROOT, "harness/reports/2026-12-10-h2.1.md");
const h21Before = fs.existsSync(h21Path) ? sha1Text(fs.readFileSync(h21Path, "utf8")) : null;
const helpRun = run(["scripts/eval_generate.js", "--help"]);
ok(helpRun.code === 0 && /用法：/.test(helpRun.out), "eval_generate --help 不跑基线");
ok(
  (fs.existsSync(h21Path) ? sha1Text(fs.readFileSync(h21Path, "utf8")) : null) === h21Before,
  "eval_generate --help 不覆盖 H2.1 报告",
);
const badFlag = run(["scripts/eval_generate.js", "--not-a-real-flag"]);
ok(badFlag.code === 2 && /未知参数/.test(badFlag.out), "eval_generate 拒绝未知参数");
const diagHelp = run(["scripts/eval_diagnose.js", "--help"]);
ok(diagHelp.code === 0 && /eval_diagnose/.test(diagHelp.out), "eval_diagnose --help 可读");
const diagOutMissing = run(["scripts/eval_diagnose.js", "--out"]);
ok(diagOutMissing.code === 2 && /--out/.test(diagOutMissing.out), "eval_diagnose 拒绝空的 --out");
ok(
  reportPathFor({ date: "2026-12-11", candidateSkill: "候选内容" }).includes("-h3-"),
  "候选报告默认写 h3-<sha8>",
);
ok(
  !reportPathFor({ date: "2026-12-11", candidateSkill: "候选内容" }).includes("h2.1"),
  "候选报告不覆盖 H2.1",
);
ok(
  reportPathFor({ date: "2026-12-11", candidateSkill: "候选内容", override: "/tmp/h3-report.md" }) ===
    "/tmp/h3-report.md",
  "报告路径可显式覆盖",
);
const confirmPass = confirmDecision([
  { decision: { keep: true, reason: "第一次通过" } },
  { decision: { keep: true, reason: "第二次通过" } },
]);
ok(confirmPass.keep && confirmPass.passed_trials === 2, "双跑判定两次都保留才算通过");
const confirmFail = confirmDecision([
  { decision: { keep: true, reason: "第一次通过" } },
  { decision: { keep: false, reason: "总分未达 +10%" } },
]);
ok(!confirmFail.keep && /第 2 次未过/.test(confirmFail.reason), "双跑判定任一次拒绝即不通过");
let confirmShapeThrew = false;
try {
  confirmDecision([{ decision: { keep: true, reason: "只有一次" } }]);
} catch (_) {
  confirmShapeThrew = true;
}
ok(confirmShapeThrew, "双跑判定拒绝非两次 trial");
const confirmDry = run([
  "scripts/eval_generate.js",
  "--confirm",
  "--dry-run",
  "--candidate",
  "harness/candidates/2026-12-11-h3.4-human-detail-v2.md",
  "--tolerance",
  "robust",
]);
ok(confirmDry.code === 0 && /2 轮/.test(confirmDry.out) && /× 3 次/.test(confirmDry.out), "confirm dry-run 固定 2 轮 × 3 次");
const confirmNoCandidate = run(["scripts/eval_generate.js", "--confirm", "--dry-run"]);
ok(confirmNoCandidate.code === 2 && /需要 --candidate/.test(confirmNoCandidate.out), "confirm 缺候选直接失败");
const confirmBadRepeats = run([
  "scripts/eval_generate.js",
  "--confirm",
  "--dry-run",
  "--candidate",
  "harness/candidates/2026-12-11-h3.4-human-detail-v2.md",
  "--repeats",
  "1",
]);
ok(confirmBadRepeats.code === 2 && /只接受 --repeats 3/.test(confirmBadRepeats.out), "confirm 拒绝非 3 次重复");
ok(
  confirmReportPathFor({ date: "2026-12-11", candidateSkill: "候选内容" }).includes("-h3-confirm-"),
  "双跑报告默认写 h3-confirm-<sha8>",
);
const confirmText = confirmMarkdown({
  date: "2026-12-11",
  candidate: "candidate.md",
  candidate_sha1: "abc123",
  repeats: 3,
  briefs: ["g01-weekly-report"],
  tolerance: "robust",
  trials: [
    { trial: 1, baseline: { total_score: 3300, gate_pass_rate: 0.8 }, candidate: { total_score: 3700, gate_pass_rate: 0.95 }, decision: { keep: true, reason: "通过" } },
    { trial: 2, baseline: { total_score: 3200, gate_pass_rate: 0.8 }, candidate: { total_score: 3650, gate_pass_rate: 0.93 }, decision: { keep: true, reason: "通过" } },
  ],
  decision: { keep: true, reason: "连续两次均保留候选" },
  canonical: { before: "abc123", after: "abc123", unchanged: true },
  target: null,
});
ok(/连续两次/.test(confirmText) && /确认通过/.test(confirmText), "双跑报告写清两次与总判定");

console.log("[5g] 审批包前置检查");
const articlePreview = {
  id: "a1",
  title: "测试稿",
  stage: "design",
  chars: 653,
  draft_sha1: "draft-a1",
  html_present: true,
  review_state: "missing",
  would_pass: true,
  next_action: "review_then_design",
};
const articleReady = articleDecision(articlePreview);
ok(articleReady.status === "ready_to_apply", "审批包识别可执行的真实稿");
ok(
  articleReady.apply_commands.some((cmd) => cmd.includes("wx.js review --id")) &&
    articleReady.apply_commands.some((cmd) => cmd.includes("wx.js design --id")),
  "审批包给出 review + design 两步命令",
);
ok(articleReady.expected.ready_now === 1, "审批包写明预期 ready_now=1");
ok(articleDecision({ ...articlePreview, review_state: "current" }).status === "already_ready", "审批包识别当前审稿已待发");
ok(articleDecision({ ...articlePreview, would_pass: false }).status === "blocked_content", "审批包拦内容不通过");
const ctaReady = ctaDecision({
  probe: { ok: true, product_sha1: "sha-a", real_total: 9, real_after_pass: 9, synthetic_total: 8, synthetic_matched: 8 },
  currentSha1: "sha-a",
});
ok(ctaReady.status === "ready_to_apply", "审批包识别 CTA 补丁证据匹配");
ok(
  ctaDecision({
    probe: { ok: true, product_sha1: "sha-a", real_total: 9, real_after_pass: 9, synthetic_total: 8, synthetic_matched: 8 },
    currentSha1: "sha-b",
  }).status === "stale",
  "审批包在产品 sha1 漂移时标 stale",
);
const topicReady = topicsDecision({
  topics: [],
  candidates: [{ key: "t1", title: "选题一", kind: "实测" }],
});
ok(
  topicReady.status === "ready_to_apply" && topicReady.apply_commands[0].includes("topic add"),
  "审批包给出选题入池命令",
);
const packFixture = buildPack({
  generatedAt: "2026-12-11T01:00:00+08:00",
  previews: [articlePreview],
  productSha1: "sha-a",
  probe: { ok: true, product_sha1: "sha-a", real_total: 9, real_after_pass: 9, synthetic_total: 8, synthetic_matched: 8 },
  topics: [],
  candidates: [{ key: "t1", title: "选题一", kind: "实测" }],
  goal: { title: "目标", state: "blocked", budget: { turns: 12, turns_used: 1 } },
});
ok(
  packFixture.report_date === "2026-12-11" && packFixture.summary.ready_to_apply === 3,
  "审批包按本地日期汇总三项可执行",
);
const packText = approvalMarkdown(packFixture);
ok(/不执行 review/.test(packText) && /预算：1\/12 轮/.test(packText), "审批包写清只读边界和目标预算");

console.log("[5i] 审批命令干跑");
const articlePostOk = articlePostcondition({
  ready_now: true,
  review_state: "current",
  stage: "design",
  draft_sha1: "sha-a",
}, "sha-a");
ok(articlePostOk.ok && articlePostOk.issues.length === 0, "干跑识别真实稿后置条件成立");
const articlePostBad = articlePostcondition({
  ready_now: false,
  review_state: "stale",
  stage: "review",
  draft_sha1: "sha-b",
}, "sha-a");
ok(
  articlePostBad.issues.includes("not_ready") &&
    articlePostBad.issues.includes("review_not_current") &&
    articlePostBad.issues.includes("draft_sha1_mismatch"),
  "干跑拦住缺失待发、过期审稿和 draft sha1 漂移",
);
const ctaFixtureSource = "const A = 1;\nconst CTA_PATTERNS = [/x/];\nconst B = 2;\n";
const ctaFixtureProbe = {
  ok: true,
  product_sha1: sha1Text(ctaFixtureSource),
  real_total: 9,
  real_after_pass: 9,
  synthetic_total: 8,
  synthetic_matched: 8,
  proposed_line: "const CTA_PATTERNS = [/y/];",
};
const ctaPostOk = ctaEvidencePostcondition({
  probe: ctaFixtureProbe,
  productSha1: ctaFixtureProbe.product_sha1,
  productSource: ctaFixtureSource,
});
ok(ctaPostOk.ok && ctaPostOk.issues.length === 0, "干跑识别 CTA 补丁证据和单行形状成立");
const ctaPostDrift = ctaEvidencePostcondition({
  probe: ctaFixtureProbe,
  productSha1: "sha-drift",
  productSource: ctaFixtureSource,
});
ok(ctaPostDrift.issues.includes("product_sha1_mismatch"), "干跑在产品 sha1 漂移时拒绝 CTA 证据");
const ctaPostSame = ctaEvidencePostcondition({
  probe: { ...ctaFixtureProbe, proposed_line: "const CTA_PATTERNS = [/x/];" },
  productSha1: ctaFixtureProbe.product_sha1,
  productSource: ctaFixtureSource,
});
ok(ctaPostSame.issues.includes("no_change"), "干跑拒绝没有实际变化的 CTA 补丁");
const topicsPostOk = topicsPostcondition([{ title: "a" }, { title: "b" }, { title: "c" }], 3);
ok(topicsPostOk.ok, "干跑识别 3 条选题入池后置条件成立");
const topicsPostBad = topicsPostcondition([{ title: "a" }, { title: "a" }], 3);
ok(
  topicsPostBad.issues.includes("topics_count:2!=3") && topicsPostBad.issues.includes("duplicate_titles"),
  "干跑拦住选题数量不足和重复标题",
);
let rehearseBadFlag = false;
try {
  parseRehearseArgs(["--not-a-real-flag"]);
} catch (_) {
  rehearseBadFlag = true;
}
ok(rehearseBadFlag, "审批干跑拒绝未知参数");
const rehearseText = rehearseMarkdown({
  report_date: "2026-12-11",
  decisions: { article: { status: "rehearsed_pass", id: "a", stage: "design", review_state: "current", ready_now: true } },
  invariants: { real_data_unchanged: true, product_unchanged: true },
  summary: { rehearsed: 1, evidence_checked: 0, failed: 0, skipped: 0 },
});
ok(/真实 `data\/` 未写/.test(rehearseText) && /不等于用户已批准/.test(rehearseText), "审批干跑报告写清只读边界");

console.log("[5h] H3.3 候选生成器");
const mappedRules = rulesForClusters([
  { code: "body_too_short", count: 2 },
  { code: "unknown_failure", count: 1 },
]);
ok(mappedRules.mapped.length === 1 && mappedRules.mapped[0].rule.id === "body-buffer", "候选生成器把失败簇映射到规则");
ok(mappedRules.unmapped.length === 1 && mappedRules.unmapped[0].code === "unknown_failure", "候选生成器保留未知失败码不编规则");
const generatedVariant = {
  name: "focus-absolute",
  clusters: ["absolute_claim"],
  rules: [{ cluster: "absolute_claim", rule: RULES.absolute_claim }],
};
const generatedCandidate = buildCandidate("# base\n", generatedVariant, "synthetic.json");
ok(/<!-- h3\.3-candidate:start/.test(generatedCandidate), "候选生成器写入 H3.3 起始标记");
ok(generatedCandidate.includes("# base"), "候选生成器保留基线 Skill 正文");
ok(/^  - “唯一”/m.test(generatedCandidate), "候选生成器的嵌套替换项不重复加列表符");
const regeneratedCandidate = buildCandidate(generatedCandidate, generatedVariant, "synthetic.json");
ok((regeneratedCandidate.match(/h3\.3-candidate:start/g) || []).length === 1, "重复生成只保留一个 H3.3 段落");
ok(!stripAutoBlock(generatedCandidate).includes("h3.3-candidate:start"), "stripAutoBlock 去掉旧候选段落");
const multiVariants = makeVariants(
  ["absolute_claim", "body_too_short", "title_too_long"],
  [
    { cluster: "absolute_claim", rule: RULES.absolute_claim },
    { cluster: "body_too_short", rule: RULES.body_too_short },
    { cluster: "title_too_long", rule: RULES.title_too_long },
  ],
);
ok(multiVariants.length === 4 && multiVariants.some((v) => v.name === "combined"), "候选生成器产出单点与合并候选");
const multiDiag = {
  ...diag,
  candidate: {
    ...diag.candidate,
    failure_counts: { absolute_claim: 2, body_too_short: 2, title_too_long: 1 },
  },
};
const generated = generate(multiDiag, "# base\n", { source: "synthetic.json" });
ok(generated.plan.candidates.length === 4, "候选生成器按当前诊断产出四个候选");
ok(generated.plan.boundary.writes_formal_skill === false, "候选生成器声明不写正式 Skill");
ok(generated.candidates.every((c) => c.text.includes("h3.3-candidate:start")), "候选生成器产物带可追踪标记");
const holdingGuidance = guidanceForEvidence([
  { code: "absolute_claim", token: "唯一", snippet: "| 业务状态 | 不持有 | 唯一持有方 |" },
]);
ok(holdingGuidance.some((step) => /业务状态由运行时持有/.test(step)), "证据命中“持有方”时给正向归属写法");
const compareGuidance = guidanceForEvidence([
  { code: "absolute_claim", token: "唯一", snippet: "我失去了唯一的对照。" },
]);
ok(compareGuidance.some((step) => /这次只改一处/.test(step)), "证据命中“对照”时给正向对照写法");
const genericUniqueGuidance = guidanceForEvidence([
  { code: "absolute_claim", token: "唯一", snippet: "这是这次唯一跑出来的回合。" },
]);
ok(/只跑出一个回合/.test(genericUniqueGuidance.join("")), "证据命中普通“唯一”时给正向数量写法");
const costGuidance = guidanceForEvidence([
  { code: "absolute_claim", token: "最便宜", snippet: "这一步最便宜，也最容易看出问题。" },
]);
ok(/这次测的这款/.test(costGuidance.join("")), "证据命中“最便宜”时给成本语境写法");
const conclusionGuidance = guidanceForEvidence([
  { code: "absolute_claim", token: "唯一", snippet: "我不再拿阅读量当唯一结论。" },
]);
ok(/单个指标只能说明一部分/.test(conclusionGuidance.join("")), "证据命中“唯一结论”时给结论边界写法");
const mergedEvidence = evidenceForDiagnosis({
  candidate: {
    failure_evidence: [{ code: "absolute_claim", token: "唯一", snippet: "这是这次唯一跑出来的回合。" }],
  },
  baseline: {
    failure_evidence: [
      { code: "absolute_claim", token: "绝对", snippet: "我不能承诺绝对公平。" },
      { code: "absolute_claim", token: "唯一", snippet: "这是这次唯一跑出来的回合。" },
    ],
  },
});
ok(mergedEvidence.items.length === 2, "v2 证据合并去重候选与基线原文");
ok(mergedEvidence.items[0].source === "candidate" && mergedEvidence.items[1].source === "baseline", "v2 证据合并候选侧优先");
ok(mergedEvidence.candidate_count === 1 && mergedEvidence.baseline_count === 2, "v2 证据合并保留两侧原始条数");
ok(guidanceForEvidence([{ code: "body_too_short", count: 1 }]).length === 0, "非绝对化证据不生成改写建议");
const enriched = withEvidenceGuidance(
  [{ cluster: "absolute_claim", rule: RULES.absolute_claim }],
  [{ code: "absolute_claim", token: "唯一", snippet: "唯一的结论" }],
);
ok(enriched[0].rule.steps.some((step) => /单个指标/.test(step)), "证据改写只追加到绝对化规则");
const evidenceDiag = {
  ...multiDiag,
  baseline: {
    ...multiDiag.baseline,
    failure_evidence: [{ code: "absolute_claim", token: "绝对", snippet: "我不能承诺绝对公平。" }],
  },
  candidate: {
    ...multiDiag.candidate,
    failure_evidence: [
      { code: "absolute_claim", token: "唯一", snippet: "| 业务状态 | 不持有 | 唯一持有方 |" },
    ],
  },
};
const evidenceGenerated = generate(evidenceDiag, "# base\n", { source: "synthetic.json" });
const evidenceFocus = evidenceGenerated.candidates.find((c) => c.name === "focus-absolute-claim");
ok(evidenceGenerated.plan.evidence.count === 2, "候选计划记录合并后的原文证据条数");
ok(
  evidenceGenerated.plan.evidence.candidate_count === 1 && evidenceGenerated.plan.evidence.baseline_count === 1,
  "候选计划区分候选与基线证据来源",
);
ok(evidenceFocus && /业务状态由运行时持有/.test(evidenceFocus.text), "候选文件写入正向替换");
ok(evidenceFocus && /在这次的样本里/.test(evidenceFocus.text), "候选文件合并基线证据的正向替换");
ok(evidenceFocus && !/唯一持有方/.test(evidenceFocus.text), "候选文件不把失败原句塞进 Skill");
let noCandidateThrew = false;
try {
  generate({ ...multiDiag, candidate: null }, "# base\n", { source: "synthetic.json" });
} catch (_) {
  noCandidateThrew = true;
}
ok(noCandidateThrew, "候选生成器拒绝没有候选的诊断");
const genHelp = run(["scripts/candidate_gen.js", "--help"]);
ok(genHelp.code === 0 && /candidate_gen/.test(genHelp.out), "candidate_gen --help 可读");
const genBadFlag = run(["scripts/candidate_gen.js", "--not-a-real-flag"]);
ok(genBadFlag.code === 2 && /未知参数/.test(genBadFlag.out), "candidate_gen 拒绝未知参数");

console.log("[6] 第一个可变 Skill");
const skill = path.join(ROOT, "harness/skills/wechat-writer/SKILL.md");
ok(fs.existsSync(skill), "wechat-writer/SKILL.md 存在");
if (fs.existsSync(skill)) {
  const text = fs.readFileSync(skill, "utf8");
  ok(text.includes("description:"), "有触发 description");
  ok(text.includes("交付前自检"), "有交付前自检");
  ok(/\d{4}-\d{2}-\d{2}/.test(text), "错例带日期");
}

console.log(`\nPASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
