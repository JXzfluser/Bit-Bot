#!/usr/bin/env node
"use strict";

/**
 * H3.3 生成评测诊断：把一次 20×3 的失败压成可行动的簇。
 *
 * 只读 `h2-last-run.json`（或 --run 指定文件），不调模型、不写 Skill、不碰 data。
 * 输出每个 brief 的降幅、逐次失败原因、候选失败簇和对应修复建议。
 */

const fs = require("fs");
const path = require("path");
const { BANNED_ABSOLUTE } = require("../hosts/shared/wechat_pipeline");

const ROOT = path.resolve(__dirname, "..");
const REPORT_DIR = path.join(ROOT, "harness", "reports");
const DEFAULT_RUN = path.join(ROOT, "harness", "evals", "wechat", "h2-last-run.json");
const MAX_EVIDENCE = 12;

const HELP = `用法：
  node scripts/eval_diagnose.js [--run <h2-last-run.json>] [--out <base>] [--write] [--json]

选项：
  --run <path>   指定评测快照，默认 harness/evals/wechat/h2-last-run.json
  --out <base>   自定义报告基名（不含 .md/.json），默认 harness/reports/YYYY-MM-DD-h3.3-diagnostics
  --write        写 <base>.md 和 <base>.json
  --json         输出结构化 JSON
  --help, -h     显示本帮助，不读取快照、不写文件

边界：只读；不调模型；不改 Skill、题库、grader 或真实 data。`;

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function lineAt(text, index) {
  const start = text.lastIndexOf("\n", index) + 1;
  let end = text.indexOf("\n", index);
  if (end < 0) end = text.length;
  return text.slice(start, end).trim();
}

function sentenceAt(text, index) {
  const line = lineAt(text, index);
  if (line && line.includes("|")) return line;
  const before = text.slice(0, index);
  const after = text.slice(index);
  const left = Math.max(
    before.lastIndexOf("。"),
    before.lastIndexOf("！"),
    before.lastIndexOf("？"),
    before.lastIndexOf("\n"),
  );
  const ends = [after.indexOf("。"), after.indexOf("！"), after.indexOf("？"), after.indexOf("\n")]
    .filter((n) => n >= 0)
    .sort((a, b) => a - b);
  const right = ends.length ? ends[0] + 1 : after.length;
  return text.slice(left + 1, index + right).trim();
}

/** 只摘正文里真正命中产品绝对化黑名单的句子，给候选生成器做正向改写依据。 */
function evidenceForRun(run) {
  if (!run || run.ok === false) return [];
  const body = String(run.body || "");
  if (!body) return [];
  const items = [];
  for (const token of BANNED_ABSOLUTE) {
    let from = 0;
    let hits = 0;
    while (hits < 2) {
      const index = body.indexOf(token, from);
      if (index < 0) break;
      items.push({
        code: "absolute_claim",
        token,
        snippet: sentenceAt(body, index).slice(0, 240),
        offset: index,
      });
      from = index + token.length;
      hits += 1;
    }
  }
  return items
    .sort((a, b) => a.offset - b.offset)
    .slice(0, MAX_EVIDENCE)
    .map(({ offset, ...item }) => item);
}

function localDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function classifyFailure(run) {
  if (!run || run.ok === false) return ["generation_error"];
  const codes = [];
  if (Array.isArray(run.drift) && run.drift.length) codes.push("numbers_drift");
  for (const code of run.blockers || []) codes.push(String(code));
  if (!run.gate_pass && !codes.length) codes.push("gate_failed_unknown");
  return unique(codes);
}

function summarizeRun(run, index = 0) {
  if (!run || run.ok === false) {
    return {
      index: index + 1,
      ok: false,
      error: String((run && run.error) || "未知生成错误"),
      failure_codes: ["generation_error"],
    };
  }
  return {
    index: index + 1,
    ok: true,
    gate_pass: Boolean(run.gate_pass),
    chars: Number(run.chars || 0),
    title_chars: Array.from(String(run.title || "")).length,
    humanness: Number(run.humanness || 0),
    blockers: (run.blockers || []).map(String),
    warns: (run.warns || []).map(String),
    drift: (run.drift || []).map(String),
    failure_codes: classifyFailure(run),
    evidence: evidenceForRun(run),
  };
}

function countCodes(runs) {
  const counts = {};
  for (const run of runs) {
    for (const code of run.failure_codes || []) {
      counts[code] = (counts[code] || 0) + 1;
    }
  }
  return counts;
}

function summarizeRow(row) {
  const runs = (row.runs || []).map((run, i) => summarizeRun(run, i));
  const failed = runs.filter((run) => run.failure_codes.length);
  return {
    id: row.id,
    title_hint: row.title_hint || "",
    gate_pass_rate: Number(row.gate_pass_rate || 0),
    avg_humanness: Number(row.avg_humanness || 0),
    avg_composite: Number(row.avg_composite || 0),
    run_count: runs.length,
    failed_runs: failed,
    failure_counts: countCodes(failed),
  };
}

function summarizeSide(side) {
  const source = side || {};
  const rows = (source.rows || []).map(summarizeRow);
  const failedRuns = rows.flatMap((row) => row.failed_runs);
  return {
    gate_pass_rate: Number(source.gate_pass_rate || 0),
    total_score: Number(source.total_score || 0),
    avg_humanness: Number(source.avg_humanness || 0),
    rows,
    failed_runs: failedRuns,
    failure_counts: countCodes(failedRuns),
    failure_evidence: failedRuns.flatMap((run) => run.evidence || []),
  };
}

const RECOMMENDATIONS = {
  body_too_short: "正文按 600 字下限再留 10% 余量；交付前数字数，不足就补一段具体动作，不补口号。",
  title_too_long: "标题生成后按字符数检查，超过 24 字重写；不要用长副标题凑信息。",
  absolute_claim: "命中“唯一/绝对/最/第一/100%/万能/永久”等词时整句重写，否定句也要改。",
  numbers_drift: "数字只从 facts 原样抄；交付前逐个对照，不写估算和新数字。",
  no_ab_cta: "文末用 `A. …` / `B. …` 两项，再写 `你选 A 还是 B？`；不要只写一个选项。",
  humanness_low: "补第一人称动作、具体时间、短句和引语；删模板腔和抽象总结。",
  generation_error: "先修 JSON 输出；不要用代码围栏、裸换行或额外解释。",
  gate_failed_unknown: "看该 brief 的 blockers；当前没有可归类的硬规则失败。",
};

function recommendationsFor(failureCounts) {
  return Object.keys(failureCounts || {})
    .sort((a, b) => failureCounts[b] - failureCounts[a] || a.localeCompare(b))
    .map((code) => ({
      code,
      count: failureCounts[code],
      action: RECOMMENDATIONS[code] || "检查该 blocker 的原文片段，再决定是否改 Skill。",
    }));
}

/**
 * 门禁可达性：先算「把剩余失败 run 全修到当前通过 run 均分」能拿到的上限。
 * 如果上限都到不了 robust 的 +10%，再换候选也不该继续跑 20×3。
 */
function gateFeasibility(report) {
  const repeats = Number(report.repeats || 3);
  const baseTotal = Number((report.baseline && report.baseline.total_score) || 0);
  const baseGate = Number((report.baseline && report.baseline.gate_pass_rate) || 0);
  const candTotal = Number((report.candidate && report.candidate.total_score) || 0);
  const candGate = Number((report.candidate && report.candidate.gate_pass_rate) || 0);
  if (!report.candidate || !Array.isArray(report.candidate.rows)) {
    return { available: false, reason: "诊断没有候选侧，无法判断门禁上限" };
  }

  let runs = 0;
  let passRuns = 0;
  let failRuns = 0;
  let passCompositeSum = 0;
  let failCompositeSum = 0;
  for (const row of report.candidate.rows) {
    for (const run of row.runs || []) {
      const composite = Number(run.composite || 0);
      runs += 1;
      if (run.gate_pass) {
        passRuns += 1;
        passCompositeSum += composite;
      } else {
        failRuns += 1;
        failCompositeSum += composite;
      }
    }
  }

  const passAvg = passRuns ? passCompositeSum / passRuns : 0;
  const failAvg = failRuns ? failCompositeSum / failRuns : 0;
  const maxTotal = candTotal + (passAvg * failRuns - failCompositeSum) / repeats;
  const requiredGate = Math.min(1, baseGate + 0.1);
  const requiredTotal = baseTotal * 1.1;
  const maxDeltaPct = baseTotal ? maxTotal / baseTotal - 1 : 0;
  const shortfall = requiredTotal - maxTotal;
  const requiredFixedAvg = failRuns
    ? failAvg + ((requiredTotal - candTotal) * repeats) / failRuns
    : null;
  const requiredPassAvg = runs ? (requiredTotal * repeats) / runs : null;

  let verdict = "reachable_if_all_failures_fixed";
  if (candGate >= requiredGate && candTotal >= requiredTotal) {
    verdict = "already_passed";
  } else if (!failRuns) {
    verdict = "no_failed_runs_but_total_short";
  } else if (maxTotal < requiredTotal - 1e-9) {
    verdict = "unreachable_total_with_current_passing_runs";
  } else if (requiredFixedAvg !== null && requiredFixedAvg > passAvg) {
    verdict = "reachable_only_if_fixed_runs_beat_passing_average";
  }

  return {
    available: true,
    repeats,
    runs,
    pass_runs: passRuns,
    fail_runs: failRuns,
    current: {
      gate_pass_rate: candGate,
      total_score: Number(candTotal.toFixed(2)),
      pass_composite_avg: Number(passAvg.toFixed(2)),
      fail_composite_avg: Number(failAvg.toFixed(2)),
    },
    required: {
      gate_pass_rate: Number(requiredGate.toFixed(4)),
      total_score: Number(requiredTotal.toFixed(2)),
    },
    ceiling_if_all_failures_reach_pass_avg: {
      gate_pass_rate: runs ? Number(((passRuns + failRuns) / runs).toFixed(4)) : null,
      total_score: Number(maxTotal.toFixed(2)),
      delta_pct: Number((maxDeltaPct * 100).toFixed(2)),
    },
    shortfall_total: Number(shortfall.toFixed(2)),
    required_fixed_run_avg: requiredFixedAvg === null ? null : Number(requiredFixedAvg.toFixed(2)),
    required_pass_run_avg: requiredPassAvg === null ? null : Number(requiredPassAvg.toFixed(2)),
    verdict,
    note:
      verdict === "unreachable_total_with_current_passing_runs"
        ? "即使剩余失败 run 全部修到当前通过 run 均分，总分上限仍低于 +10%；单点修失败 run 不可能过门。"
        : verdict === "already_passed"
          ? "候选已经同时满足门禁和总分要求。"
          : "先看上限；不要只看候选门禁涨了多少。",
  };
}

function diagnose(report, source = "") {
  if (!report || !report.baseline || !Array.isArray(report.baseline.rows)) {
    throw new Error("评测快照缺少 baseline.rows");
  }
  const base = summarizeSide(report.baseline);
  const cand = report.candidate ? summarizeSide(report.candidate) : null;
  const baseById = new Map(base.rows.map((row) => [row.id, row]));
  const candById = new Map((cand ? cand.rows : []).map((row) => [row.id, row]));

  const briefs = base.rows.map((b) => {
    const c = candById.get(b.id);
    const delta = c ? Number((c.gate_pass_rate - b.gate_pass_rate).toFixed(4)) : null;
    return {
      id: b.id,
      baseline_rate: b.gate_pass_rate,
      candidate_rate: c ? c.gate_pass_rate : null,
      delta,
      candidate_failed_runs: c ? c.failed_runs : [],
      candidate_failure_counts: c ? c.failure_counts : {},
    };
  });

  const drops = briefs
    .filter((b) => b.delta !== null && b.delta < 0)
    .sort((a, b) => a.delta - b.delta)
    .map((b) => ({
      id: b.id,
      from: b.baseline_rate,
      to: b.candidate_rate,
      delta: b.delta,
      candidate_failed_runs: b.candidate_failed_runs,
    }));
  const gains = briefs
    .filter((b) => b.delta !== null && b.delta > 0)
    .sort((a, b) => b.delta - a.delta)
    .map((b) => ({ id: b.id, from: b.baseline_rate, to: b.candidate_rate, delta: b.delta }));

  const candidateFailureCounts = cand ? cand.failure_counts : {};
  return {
    schema: "h3.3-diagnostics/v2",
    generated_at: new Date().toISOString(),
    report_date: localDate(),
    source,
    date: report.date || "",
    tolerance: report.tolerance || "strict",
    decision: report.decision || null,
    baseline: {
      gate_pass_rate: base.gate_pass_rate,
      total_score: base.total_score,
      avg_humanness: base.avg_humanness,
      failure_counts: base.failure_counts,
      failed_runs: base.failed_runs,
      failure_evidence: base.failure_evidence,
    },
    candidate: cand
      ? {
          gate_pass_rate: cand.gate_pass_rate,
          total_score: cand.total_score,
          avg_humanness: cand.avg_humanness,
          failure_counts: cand.failure_counts,
          failed_runs: cand.failed_runs,
          failure_evidence: cand.failure_evidence,
        }
      : null,
    briefs,
    drops,
    gains,
    gate_feasibility: gateFeasibility(report),
    recommendations: recommendationsFor(candidateFailureCounts),
  };
}

function pct(value) {
  return `${(Number(value || 0) * 100).toFixed(1)}%`;
}

function markdown(d) {
  const lines = [];
  lines.push(`# H3.3 生成评测诊断 ${d.report_date || String(d.generated_at).slice(0, 10)}`);
  lines.push("");
  lines.push(`> 来源：\`${d.source || "h2-last-run.json"}\`；容差：\`${d.tolerance}\`；只读诊断，不调模型。`);
  lines.push("");
  lines.push("## 结论");
  lines.push("");
  if (d.decision) {
    lines.push(`- 判定：${d.decision.keep ? "保留候选" : "拒绝候选"}（${d.decision.reason}）`);
  } else {
    lines.push("- 判定：没有候选结论");
  }
  if (d.candidate) {
    lines.push(`- 基线：门禁 ${pct(d.baseline.gate_pass_rate)}，总分 ${d.baseline.total_score}，人味 ${d.baseline.avg_humanness}`);
    lines.push(`- 候选：门禁 ${pct(d.candidate.gate_pass_rate)}，总分 ${d.candidate.total_score}，人味 ${d.candidate.avg_humanness}`);
  } else {
    lines.push(`- 基线：门禁 ${pct(d.baseline.gate_pass_rate)}，总分 ${d.baseline.total_score}`);
    lines.push("- 候选：未跑");
  }
  lines.push("");
  lines.push("## 门禁可达性");
  lines.push("");
  const gate = d.gate_feasibility;
  if (!gate || !gate.available) {
    lines.push(gate && gate.reason ? gate.reason : "诊断没有候选侧，无法判断门禁上限。");
  } else {
    lines.push(`- 当前候选：门禁 ${pct(gate.current.gate_pass_rate)}，总分 ${gate.current.total_score}；通过 run 均分 ${gate.current.pass_composite_avg}，失败 run 均分 ${gate.current.fail_composite_avg}。`);
    lines.push(`- 要求：门禁 ≥${pct(gate.required.gate_pass_rate)}，总分 ≥${gate.required.total_score}。`);
    if (gate.fail_runs > 0) {
      lines.push(`- 上限：剩余 ${gate.fail_runs} 个失败 run 全部修到通过 run 均分 ${gate.current.pass_composite_avg} 时，总分上限 ${gate.ceiling_if_all_failures_reach_pass_avg.total_score}（${gate.ceiling_if_all_failures_reach_pass_avg.delta_pct > 0 ? "+" : ""}${gate.ceiling_if_all_failures_reach_pass_avg.delta_pct}%）。`);
    } else {
      lines.push(`- 上限：当前没有失败 run，总分上限就是 ${gate.ceiling_if_all_failures_reach_pass_avg.total_score}（${gate.ceiling_if_all_failures_reach_pass_avg.delta_pct > 0 ? "+" : ""}${gate.ceiling_if_all_failures_reach_pass_avg.delta_pct}%）。`);
    }
    if (gate.shortfall_total > 0 && gate.fail_runs > 0) {
      lines.push(`- 差距：上限仍差 ${gate.shortfall_total} 分；要让剩余失败 run 平均达到 ${gate.required_fixed_run_avg} 才够总分门。`);
    } else if (gate.shortfall_total > 0) {
      lines.push(`- 差距：仍差 ${gate.shortfall_total} 分；要让所有 run 的平均分从 ${gate.current.pass_composite_avg} 提到 ${gate.required_pass_run_avg} 才够总分门。`);
    } else {
      lines.push("- 差距：上限已覆盖总分门，但仍需失败 run 真的达到该分数。");
    }
    lines.push(`- 判定：\`${gate.verdict}\`。${gate.note}`);
  }
  lines.push("");
  lines.push("## 候选失败簇");
  lines.push("");
  const counts = (d.candidate && d.candidate.failure_counts) || {};
  if (!Object.keys(counts).length) {
    lines.push("没有失败 run。");
  } else {
    lines.push("| 失败码 | 次数 | 修复动作 |");
    lines.push("| --- | --- | --- |");
    for (const rec of d.recommendations) {
      lines.push(`| ${rec.code} | ${rec.count} | ${rec.action} |`);
    }
  }
  lines.push("");
  lines.push("## 候选原文证据");
  lines.push("");
  const evidence = (d.candidate && d.candidate.failure_evidence) || [];
  if (!evidence.length) {
    lines.push("没有可摘录的原文证据（快照可能只保留了失败码）。");
  } else {
    lines.push("| 失败码 | 命中词 | 原文片段 |");
    lines.push("| --- | --- | --- |");
    for (const item of evidence) {
      const snippet = String(item.snippet || "").replace(/\|/g, "\\|").replace(/\n/g, " ");
      lines.push(`| ${item.code} | ${item.token || "—"} | ${snippet} |`);
    }
  }
  lines.push("");
  lines.push("## brief 对比");
  lines.push("");
  lines.push("| brief | 基线门禁 | 候选门禁 | 变化 | 候选失败码 |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const b of d.briefs) {
    const delta = b.delta === null ? "—" : `${b.delta > 0 ? "+" : ""}${(b.delta * 100).toFixed(1)} 个百分点`;
    const codes = Object.keys(b.candidate_failure_counts || {})
      .map((code) => `${code}×${b.candidate_failure_counts[code]}`)
      .join("、") || "无";
    lines.push(`| ${b.id} | ${pct(b.baseline_rate)} | ${b.candidate_rate === null ? "—" : pct(b.candidate_rate)} | ${delta} | ${codes} |`);
  }
  lines.push("");
  lines.push("## 候选逐次失败");
  lines.push("");
  const failed = (d.candidate && d.candidate.failed_runs) || [];
  if (!failed.length) {
    lines.push("没有失败 run。");
  } else {
    for (const b of d.briefs) {
      for (const run of b.candidate_failed_runs) {
        lines.push(
          `- ${b.id} / run ${run.index}：${run.failure_codes.join("、") || "未知"}；` +
            `chars=${run.chars || "—"}，title_chars=${run.title_chars || "—"}，` +
            `blockers=${(run.blockers || []).join(",") || "无"}，drift=${(run.drift || []).join("、") || "无"}`,
        );
      }
    }
  }
  lines.push("");
  lines.push("## 边界");
  lines.push("");
  lines.push("- 这个报告只解释已有评测快照，不重新生成稿，也不改正式 Skill。");
  lines.push("- 失败码来自 harness grader 和生成错误；分数只用于同一批题内的相对比较。");
  lines.push("");
  return lines.join("\n");
}

function parseArgs(argv) {
  const opts = { run: DEFAULT_RUN, out: null, write: false, json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--run") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("--run 缺少文件路径");
      opts.run = path.resolve(value);
    } else if (arg === "--out") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("--out 缺少报告基名");
      opts.out = path.resolve(value);
    } else if (arg === "--write") {
      opts.write = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`未知参数 ${arg}；用 --help 查看用法`);
    } else {
      throw new Error(`多余参数 ${arg}；用 --help 查看用法`);
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }
  if (!fs.existsSync(opts.run)) throw new Error(`找不到评测快照：${opts.run}`);
  const report = JSON.parse(fs.readFileSync(opts.run, "utf8"));
  const source = path.relative(ROOT, opts.run);
  const diagnosis = diagnose(report, source);
  const text = markdown(diagnosis);
  if (opts.json) console.log(JSON.stringify(diagnosis, null, 2));
  else console.log(text);
  if (opts.write) {
    const date = localDate();
    const base = opts.out || path.join(REPORT_DIR, `${date}-h3.3-diagnostics`);
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.writeFileSync(`${base}.md`, `${text}\n`, "utf8");
    fs.writeFileSync(`${base}.json`, `${JSON.stringify(diagnosis, null, 2)}\n`, "utf8");
    console.log(`\n报告：${path.relative(ROOT, `${base}.md`)}`);
    console.log(`JSON：${path.relative(ROOT, `${base}.json`)}`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`H3.3 诊断失败：${String((err && err.message) || err)}`);
    process.exit(2);
  }
}

module.exports = {
  classifyFailure,
  evidenceForRun,
  summarizeRun,
  summarizeRow,
  summarizeSide,
  gateFeasibility,
  diagnose,
  markdown,
  parseArgs,
};
