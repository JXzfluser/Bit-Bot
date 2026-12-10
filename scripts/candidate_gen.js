#!/usr/bin/env node
"use strict";

/**
 * H3.3 候选生成器 v2：把一次评测诊断里的失败簇，翻译成可复跑的 Skill 候选。
 *
 * 只做三件事：
 *   1. 读诊断 JSON 和当前 SKILL.md；
 *   2. 按失败簇套用已评审的规则，生成「只改一个点」和「合并」两类候选；
 *   3. 写候选文件与计划到 harness/，不评估、不写正式 Skill、不碰真实 data。
 *
 * v2 证据合并：候选侧失败原文优先，再用基线侧原文补齐；只追加正向替换，
 * 不把失败原句塞回 Skill。证据最多 5 条改写，避免候选过载。
 *
 * 边界：
 *   - 不调模型；候选是否真的更好，必须再跑 eval_generate。
 *   - 只生成失败簇有映射的候选；未知失败码只进计划，不编造规则。
 *   - 不覆盖没有 H3.3 标记的同名文件，避免误伤人手写的候选。
 *
 * 用法：
 *   node scripts/candidate_gen.js
 *   node scripts/candidate_gen.js --diagnosis harness/reports/2026-12-11-h3.3-diagnostics.json --write
 *   node scripts/candidate_gen.js --json
 *   node scripts/candidate_gen.js --help
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const REPORT_DIR = path.join(ROOT, "harness", "reports");
const CANDIDATE_DIR = path.join(ROOT, "harness", "candidates");
const DEFAULT_SKILL = path.join(ROOT, "harness", "skills", "wechat-writer", "SKILL.md");
const MARKER_START = "<!-- h3.3-candidate:start";
const MARKER_END = "<!-- h3.3-candidate:end -->";

const HELP = `用法：
  node scripts/candidate_gen.js [--diagnosis <json>] [--skill <md>] [--out-dir <dir>] [--write] [--json]

选项：
  --diagnosis <path>  诊断 JSON，默认取 harness/reports/ 下最新的 *-h3.3-diagnostics.json
  --skill <path>      基线 Skill，默认 harness/skills/wechat-writer/SKILL.md
  --out-dir <dir>     候选输出目录，默认 harness/candidates
  --write             写候选和计划；不传只打印计划
  --json              输出结构化 JSON
  --help, -h          显示本帮助，不读诊断、不写文件

边界：只生成候选；不调模型、不评估、不写正式 Skill、不碰真实 data。`;

// 规则只对应已经出现过、能具体修的失败簇。每条都必须能追溯到诊断。
const RULES = {
  body_too_short: {
    id: "body-buffer",
    title: "正文字数下限留余量",
    steps: [
      "600 字是下限，不是目标；按 700 字写，至少留 100 字余量。",
      "交付前从标题后的第一段数到文末；不足 700 字，先补一段“我做了什么、看到什么、结果是什么”的具体动作，不补总结和口号。",
    ],
    risk: "文章可能变长；只影响生成，不改评分器。",
  },
  title_too_long: {
    id: "title-buffer",
    title: "标题先按 20 字收口",
    steps: [
      "先写 18–20 字的标题；超过 20 字立即重写，不靠副标题补信息。",
      "交付前数一遍字符数；把结果词或数字留在前半句。",
    ],
    risk: "标题可能更短；需要确认没有丢掉结果词。",
  },
  absolute_claim: {
    id: "claim-rewrite",
    title: "绝对化整句重写",
    steps: [
      "先给每个判断加边界：写“在我的样本里”“目前”“这次没测”，不写“唯一/绝对/最/第一/万能/永久”。",
      "自检时逐个搜索这些词；命中后整句重写，不只删词。可用的替换：",
      "  - “唯一” → “目前只有这一个”",
      "  - “绝对” → “在这次的样本里”",
      "  - “万能” → “这次只覆盖这一种”",
      "否定句也算：不要写“不承诺绝对公平”，改成“不承诺对所有人都公平”。",
    ],
    risk: "语气会变弱；但比被 blocker 拦下好。",
  },
  numbers_drift: {
    id: "numbers-exact",
    title: "数字只原样抄 facts",
    steps: [
      "交付前把正文里的每个数字和 brief.facts 逐个对照；facts 没有的数字删掉，不写估算。",
      "需要表达比例时，用 facts 里已有的计数，不自己换算成百分比。",
    ],
    risk: "可能显得信息少；但不会引入编造数字。",
  },
  no_ab_cta: {
    id: "ab-two-actions",
    title: "文末只留两个具体动作",
    steps: [
      "文末先写 `A. 先做具体动作一`，再写 `B. 先做具体动作二`，最后原样写 `你选 A 还是 B？`。",
      "两个动作必须是读者下一步能执行的动词短语，不写“你怎么看”。",
    ],
    risk: "可能和已有 A/B 段落重复；生成时只保留一处。",
  },
  humanness_low: {
    id: "human-detail",
    title: "补第一人称动作和短句",
    steps: [
      "每 3 段至少写 1 句不超过 18 字的话；至少 4 处写“我/我们”的具体动作、时间和结果。",
      "删掉“综上所述”“值得注意的是”“随着……发展”这类模板腔，改成具体发生了什么。",
    ],
    risk: "可能增加篇幅；与字数规则叠加时优先保留具体动作。",
  },
};

const FAILURE_ORDER = [
  "absolute_claim",
  "body_too_short",
  "title_too_long",
  "numbers_drift",
  "no_ab_cta",
  "humanness_low",
  "generation_error",
  "gate_failed_unknown",
];

/**
 * v1 的证据映射：不把失败原句塞进候选，避免模型照抄；
 * 只根据原文上下文选择一条正向写法。
 */
const EVIDENCE_GUIDANCE = [
  { match: /持有|状态/, step: "表格里直接写“业务状态由运行时持有”，不给“持有”加排他修饰。" },
  { match: /对照|比较|变量/, step: "写对照时，用“这次只改一处，前后才能对照”。" },
  { match: /结论|判断|指标/, step: "写结论时，用“这个样本里，单个指标只能说明一部分”。" },
  { match: /入口|来源|通道/, step: "写入口或来源时，用“目前只有这一条入口”或“当前由运行时提供”。" },
  { match: /唯一/, step: "写数量或范围时，用“这次只跑出一个回合”或“目前只有这一条入口”，不写“唯一”。" },
  { match: /100%|百分之百/, step: "写比例时，只写 facts 里的计数，不写 100%。" },
  { match: /最便宜|最好用|第一名/, step: "写产品对比时，只写“这次测的这款”和具体差异。" },
  { match: /万能|永久免费|包治/, step: "写适用范围时，用“这次只覆盖这一种”，不写包打天下。" },
  { match: /绝对/, step: "写确定性时，用“在这次的样本里”。" },
];

function guidanceForEvidence(evidence) {
  const out = [];
  const seen = new Set();
  for (const item of evidence || []) {
    if (item.code !== "absolute_claim") continue;
    const text = `${item.token || ""} ${item.snippet || ""}`;
    const rule = EVIDENCE_GUIDANCE.find((entry) => entry.match.test(text));
    const step = rule
      ? rule.step
      : "写判断时，用“这次样本里”开头，先给边界，再加不排他的结论。";
    if (seen.has(step)) continue;
    seen.add(step);
    out.push(step);
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * v2 证据合并：候选侧证据优先，再用基线侧证据补齐。
 * 基线证据只用来补候选没覆盖到的写法，不把基线失败当成候选失败。
 */
function evidenceForDiagnosis(diagnosis) {
  const candidate = Array.isArray(diagnosis && diagnosis.candidate && diagnosis.candidate.failure_evidence)
    ? diagnosis.candidate.failure_evidence
    : [];
  const baseline = Array.isArray(diagnosis && diagnosis.baseline && diagnosis.baseline.failure_evidence)
    ? diagnosis.baseline.failure_evidence
    : [];
  const items = [];
  const seen = new Set();
  for (const [source, list] of [
    ["candidate", candidate],
    ["baseline", baseline],
  ]) {
    for (const item of list) {
      if (!item || item.code !== "absolute_claim") continue;
      const key = `${item.token || ""}|${item.snippet || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ ...item, source });
    }
  }
  return {
    items: items.slice(0, 12),
    candidate_count: candidate.filter((item) => item && item.code === "absolute_claim").length,
    baseline_count: baseline.filter((item) => item && item.code === "absolute_claim").length,
    total_count: items.length,
  };
}

function withEvidenceGuidance(mapped, evidence) {
  const guidance = guidanceForEvidence(evidence);
  if (!guidance.length) return mapped;
  return mapped.map((item) => {
    if (item.cluster !== "absolute_claim") return item;
    return {
      ...item,
      rule: {
        ...item.rule,
        steps: [
          ...item.rule.steps,
          "这次诊断命中的上下文，按下面正向写法替换：",
          ...guidance.map((step) => `  - ${step}`),
        ],
      },
    };
  });
}

function sha1(text) {
  return crypto.createHash("sha1").update(String(text || ""), "utf8").digest("hex");
}

function localDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function latestDiagnosis(dir = REPORT_DIR) {
  if (!fs.existsSync(dir)) throw new Error(`找不到报告目录：${dir}`);
  const files = fs
    .readdirSync(dir)
    .filter((name) => /-h3\.3-diagnostics\.json$/.test(name))
    .map((name) => path.join(dir, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!files.length) throw new Error("找不到 *-h3.3-diagnostics.json；先跑 eval_diagnose --write");
  return files[0];
}

function sortedClusters(counts) {
  return Object.entries(counts || {})
    .filter(([, count]) => Number(count) > 0)
    .sort((a, b) => {
      const ai = FAILURE_ORDER.indexOf(a[0]);
      const bi = FAILURE_ORDER.indexOf(b[0]);
      const ar = ai < 0 ? FAILURE_ORDER.length : ai;
      const br = bi < 0 ? FAILURE_ORDER.length : bi;
      return Number(b[1]) - Number(a[1]) || ar - br || a[0].localeCompare(b[0]);
    })
    .map(([code, count]) => ({ code, count: Number(count) }));
}

function rulesForClusters(clusters) {
  const mapped = [];
  const unmapped = [];
  const seen = new Set();
  for (const cluster of clusters) {
    const rule = RULES[cluster.code];
    if (!rule) {
      unmapped.push(cluster);
      continue;
    }
    if (seen.has(rule.id)) continue;
    seen.add(rule.id);
    mapped.push({ cluster: cluster.code, count: cluster.count, rule });
  }
  return { mapped, unmapped };
}

function stripAutoBlock(skill) {
  let text = String(skill || "");
  while (true) {
    const start = text.indexOf(MARKER_START);
    if (start < 0) break;
    const end = text.indexOf(MARKER_END, start);
    if (end < 0) throw new Error("候选 Skill 里有未闭合的 H3.3 标记");
    text = text.slice(0, start) + text.slice(end + MARKER_END.length);
  }
  return text.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

function buildCandidate(baseSkill, variant, source = "") {
  const base = stripAutoBlock(baseSkill);
  const lines = [];
  lines.push(`${base.trimEnd()}`);
  lines.push("");
  lines.push(
    `${MARKER_START} source=${String(source).slice(0, 12)} clusters=${variant.clusters.join(",")} variant=${variant.name} -->`,
  );
  lines.push(`## H3.3 自动候选：${variant.name}`);
  lines.push("");
  lines.push("> 只针对这次诊断里的失败簇；不改评分器、题库、产品代码。");
  lines.push("");
  for (const item of variant.rules) {
    lines.push(`### ${item.rule.title}（${item.cluster}）`);
    lines.push("");
    for (const step of item.rule.steps) lines.push(step.startsWith("  ") ? step : `- ${step}`);
    lines.push("");
  }
  lines.push(MARKER_END);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

function makeVariants(clusters, mapped, maxFocus = 3) {
  const variants = [];
  for (const item of mapped.slice(0, maxFocus)) {
    variants.push({
      name: `focus-${item.cluster.replace(/_/g, "-")}`,
      clusters: [item.cluster],
      rules: [item],
      kind: "focus",
    });
  }
  if (mapped.length > 1) {
    variants.push({
      name: "combined",
      clusters: mapped.map((item) => item.cluster),
      rules: mapped,
      kind: "combined",
    });
  }
  return variants;
}

function generate(diagnosis, baseSkill, options = {}) {
  if (!diagnosis || !diagnosis.candidate) {
    throw new Error("诊断缺少 candidate；先跑一次带候选的 20×3 评测");
  }
  const source = options.source || "";
  const skillPath = options.skillPath || DEFAULT_SKILL;
  const clusters = sortedClusters(diagnosis.candidate.failure_counts || {});
  if (!clusters.length) throw new Error("诊断里没有候选失败簇，不需要生成补丁");
  const { mapped, unmapped } = rulesForClusters(clusters);
  if (!mapped.length) throw new Error("诊断里的失败簇都没有已评审的生成规则");
  const evidenceInfo = evidenceForDiagnosis(diagnosis);
  const evidence = evidenceInfo.items;
  const guidance = guidanceForEvidence(evidence);
  const enriched = withEvidenceGuidance(mapped, evidence);

  const date = options.date || localDate();
  const variants = makeVariants(clusters, enriched);
  const candidates = variants.map((variant) => {
    const text = buildCandidate(baseSkill, variant, sha1(source));
    return {
      name: variant.name,
      kind: variant.kind,
      clusters: variant.clusters,
      rule_ids: variant.rules.map((item) => item.rule.id),
      risks: variant.rules.map((item) => item.rule.risk),
      sha1: sha1(text),
      text,
      file: path.join(options.outDir || CANDIDATE_DIR, `${date}-h3.3-${variant.name}.md`),
    };
  });

  const plan = {
    schema: "h3.3-candidate-plan/v3",
    generated_at: new Date().toISOString(),
    report_date: date,
    diagnosis: {
      source,
      date: diagnosis.report_date || diagnosis.date || "",
      tolerance: diagnosis.tolerance || "",
      baseline_gate: diagnosis.baseline ? diagnosis.baseline.gate_pass_rate : null,
      candidate_gate: diagnosis.candidate ? diagnosis.candidate.gate_pass_rate : null,
      decision: diagnosis.decision || null,
    },
    skill: {
      path: path.relative(ROOT, skillPath),
      sha1: sha1(baseSkill),
      base_without_auto_block_sha1: sha1(stripAutoBlock(baseSkill)),
    },
    evidence: {
      count: evidence.length,
      candidate_count: evidenceInfo.candidate_count,
      baseline_count: evidenceInfo.baseline_count,
      items: evidence.slice(0, 8).map((item) => ({
        code: item.code,
        token: item.token || "",
        snippet: item.snippet || "",
        source: item.source || "",
      })),
      guidance,
    },
    clusters,
    mapped: mapped.map((item) => ({
      failure: item.cluster,
      count: item.count,
      rule_id: item.rule.id,
      title: item.rule.title,
    })),
    unmapped,
    candidates: candidates.map((candidate) => ({
      name: candidate.name,
      kind: candidate.kind,
      clusters: candidate.clusters,
      rule_ids: candidate.rule_ids,
      risks: candidate.risks,
      sha1: candidate.sha1,
      path: path.relative(ROOT, candidate.file),
      command: `node scripts/eval_generate.js --repeats 3 --concurrency 4 --tolerance robust --candidate ${path.relative(ROOT, candidate.file)}`,
    })),
    boundary: {
      writes_formal_skill: false,
      runs_model: false,
      writes_real_data: false,
      note: "候选生成不等于候选胜出；必须再跑 20×3 并过 robust，才讨论写回。",
    },
  };
  return { plan, candidates };
}

function pct(value) {
  if (value === null || value === undefined) return "—";
  return `${(Number(value) * 100).toFixed(1)}%`;
}

function markdown(plan) {
  const lines = [];
  lines.push(`# H3.3 候选生成计划 ${plan.report_date}`);
  lines.push("");
  lines.push("> 只生成候选，不评估、不写正式 Skill、不碰真实 data。候选必须再跑 20×3。");
  lines.push("");
  lines.push("## 输入");
  lines.push("");
  lines.push(`- 诊断：\`${plan.diagnosis.source}\``);
  lines.push(`- 基线门禁：${pct(plan.diagnosis.baseline_gate)}；候选门禁：${pct(plan.diagnosis.candidate_gate)}`);
  lines.push(`- 正式 Skill：\`${plan.skill.path}\`，sha1 \`${plan.skill.sha1.slice(0, 12)}...\``);
  lines.push("");
  if (plan.evidence && plan.evidence.count) {
    lines.push("## 原文证据");
    lines.push("");
    lines.push(
      `候选侧 ${plan.evidence.candidate_count} 条 + 基线侧 ${plan.evidence.baseline_count} 条，去重后 ${plan.evidence.count} 条；候选侧优先。`,
    );
    lines.push("");
    lines.push("| 来源 | 失败码 | 命中词 | 原文片段 |");
    lines.push("| --- | --- | --- | --- |");
    for (const item of plan.evidence.items) {
      const snippet = String(item.snippet || "").replace(/\|/g, "\\|").replace(/\n/g, " ");
      lines.push(`| ${item.source || "—"} | ${item.code} | ${item.token || "—"} | ${snippet} |`);
    }
    lines.push("");
    lines.push("候选文件只写正向替换，不把上面的原句塞进 Skill，避免模型照抄。");
    lines.push("");
  }
  lines.push("## 失败簇");
  lines.push("");
  lines.push("| 失败码 | 次数 | 映射规则 |");
  lines.push("| --- | ---: | --- |");
  for (const item of plan.mapped) {
    lines.push(`| ${item.failure} | ${item.count} | ${item.rule_id}：${item.title} |`);
  }
  for (const item of plan.unmapped) {
    lines.push(`| ${item.code} | ${item.count} | 未映射，留人工判断 |`);
  }
  lines.push("");
  lines.push("## 候选");
  lines.push("");
  lines.push("| 候选 | 针对失败簇 | 规则 | 风险 |");
  lines.push("| --- | --- | --- | --- |");
  for (const candidate of plan.candidates) {
    const risks = candidate.risks.map((risk) => String(risk).replace(/。$/, "")).join("；");
    lines.push(
      `| ${candidate.name} | ${candidate.clusters.join("、")} | ${candidate.rule_ids.join("、")} | ${risks} |`,
    );
  }
  lines.push("");
  lines.push("## 下一步");
  lines.push("");
  for (const candidate of plan.candidates) {
    lines.push(`### ${candidate.name}`);
    lines.push("");
    lines.push("```bash");
    lines.push(candidate.command);
    lines.push("```");
    lines.push("");
  }
  lines.push("## 边界");
  lines.push("");
  lines.push("- 候选只追加一个带 H3.3 标记的段落；重复生成会替换旧段落，不会叠加。");
  lines.push("- 未知失败码只进计划，不生成规则；没有映射就停下问人。");
  lines.push("- 不调模型、不写正式 Skill、不写真实 `data/`；只有 `decision.keep=true` 才谈写回。");
  lines.push("");
  return lines.join("\n");
}

function parseArgs(argv) {
  const opts = {
    diagnosis: null,
    skill: DEFAULT_SKILL,
    outDir: CANDIDATE_DIR,
    write: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--write") {
      opts.write = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--diagnosis") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("--diagnosis 缺少文件路径");
      opts.diagnosis = path.resolve(value);
    } else if (arg === "--skill") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("--skill 缺少文件路径");
      opts.skill = path.resolve(value);
    } else if (arg === "--out-dir") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("--out-dir 缺少目录路径");
      opts.outDir = path.resolve(value);
    } else if (arg.startsWith("-")) {
      throw new Error(`未知参数 ${arg}；用 --help 查看用法`);
    } else {
      throw new Error(`多余参数 ${arg}；用 --help 查看用法`);
    }
  }
  return opts;
}

function safeWrite(file, text) {
  if (fs.existsSync(file)) {
    const old = fs.readFileSync(file, "utf8");
    if (!old.includes(MARKER_START)) {
      throw new Error(`拒绝覆盖没有 H3.3 标记的文件：${file}`);
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }
  const diagnosisPath = opts.diagnosis || latestDiagnosis();
  if (!fs.existsSync(diagnosisPath)) throw new Error(`找不到诊断：${diagnosisPath}`);
  if (!fs.existsSync(opts.skill)) throw new Error(`找不到 Skill：${opts.skill}`);
  const diagnosis = readJson(diagnosisPath);
  const baseSkill = fs.readFileSync(opts.skill, "utf8");
  const source = path.relative(ROOT, diagnosisPath);
  const { plan, candidates } = generate(diagnosis, baseSkill, {
    source,
    skillPath: opts.skill,
    outDir: opts.outDir,
  });
  const text = markdown(plan);

  if (opts.json) console.log(JSON.stringify(plan, null, 2));
  else console.log(text);

  if (opts.write) {
    const planBase = path.join(REPORT_DIR, `${plan.report_date}-h3.3-candidate-plan`);
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    fs.writeFileSync(`${planBase}.md`, `${text}\n`, "utf8");
    fs.writeFileSync(`${planBase}.json`, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
    for (const candidate of candidates) safeWrite(candidate.file, candidate.text);
    console.log(`\n计划：${path.relative(ROOT, `${planBase}.md`)}`);
    console.log(`JSON：${path.relative(ROOT, `${planBase}.json`)}`);
    for (const candidate of candidates) console.log(`候选：${path.relative(ROOT, candidate.file)}`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`候选生成失败：${String((err && err.message) || err)}`);
    process.exit(2);
  }
}

module.exports = {
  RULES,
  EVIDENCE_GUIDANCE,
  guidanceForEvidence,
  evidenceForDiagnosis,
  withEvidenceGuidance,
  sortedClusters,
  rulesForClusters,
  stripAutoBlock,
  buildCandidate,
  makeVariants,
  generate,
  markdown,
  parseArgs,
};
