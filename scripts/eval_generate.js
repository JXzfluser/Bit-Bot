#!/usr/bin/env node
"use strict";

/**
 * H2 生成式评测：让分数从「稿子过不过审稿器」变成「Skill 能不能写出过审稿」。
 *
 * 流程：
 *   brief → 当前/候选 SKILL.md + 模型 → 生成稿 → reviewContent 评分
 *   → 与基线 Skill 对比 → 决定保留或回滚（可写到 --target 做安全演练）
 *
 * 边界：
 *   - 默认不写正式 Skill；只有显式 --apply --target 才写目标文件。
 *   - 不修改题库、评分器、baseline。
 *   - 不在同一轮改代码；这是 H2，不是 H3。
 *
 * 用法：
 *   node scripts/eval_generate.js --dry-run
 *   node scripts/eval_generate.js --repeats 1
 *   node scripts/eval_generate.js --candidate /tmp/bad-skill.md --apply --target /tmp/skill-under-test.md
 *   node scripts/eval_generate.js --candidate /tmp/best.md --tolerance robust
 *   node scripts/eval_generate.js --candidate /tmp/best.md --tolerance robust --confirm
 *
 * 容差是「怎么判定候选胜出」，不是「H3 最终选哪档」。默认 strict，保持旧行为；
 * robust / loose 需要人拍板后才能用于写回正式 Skill。
 *
 * --confirm 是 D-013 的机械闸：同一候选连续两次 20×3，两次都 keep=true 才允许
 * --apply；任一次拒绝都不写候选。它不改变单跑行为，也不改 D-010 门槛。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { grade } = require("../harness/evals/wechat/grader");

const ROOT = path.resolve(__dirname, "..");
const EVAL_DIR = path.join(ROOT, "harness", "evals", "wechat");
const BRIEFS = path.join(EVAL_DIR, "briefs.jsonl");
const SKILL = path.join(ROOT, "harness", "skills", "wechat-writer", "SKILL.md");
const REPORT_DIR = path.join(ROOT, "harness", "reports");
const LAST = path.join(EVAL_DIR, "h2-last-run.json");

const HELP = `用法：
  node scripts/eval_generate.js --dry-run
  node scripts/eval_generate.js --repeats 1
  node scripts/eval_generate.js --candidate <skill.md> --tolerance robust
  node scripts/eval_generate.js --candidate <skill.md> --tolerance robust --confirm
  node scripts/eval_generate.js --candidate <skill.md> --apply --target <skill.md>
  node scripts/eval_generate.js --from-last

选项：
  --repeats <1-3>      每条 brief 重复次数，默认 1；--confirm 固定为 3
  --concurrency <1-6>  并发生成数，默认 4
  --candidate <path>   候选 Skill；不传只跑基线
  --tolerance <档>     strict/B、robust/A、loose/C，默认 strict
  --confirm            同一候选连续跑两次；两次都 keep=true 才允许 --apply
  --target <path>      演练目标文件；只有配合 --apply 才写
  --apply              把候选写入演练目标；候选不过门会恢复基线
  --from-last          从 h2-last-run.json 重建报告，不调模型
  --report <path>      指定报告路径；默认基线写 h2.1，候选写 h3-<sha8>
  --dry-run            只打印将跑多少 brief，不调模型、不写报告
  --help, -h           显示本帮助，不跑基线、不覆盖报告

边界：默认不写正式 Skill；不修改题库、评分器、baseline。--confirm 只执行
D-013 的双跑判定，不改变 robust 门槛，也不替代封存题和用户拍板。`;

function flagValue(args, name) {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const value = args[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} 缺少参数`);
  return value;
}

function sha1(text) {
  return crypto.createHash("sha1").update(String(text || ""), "utf8").digest("hex");
}

function localDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function reportPathFor({ date, candidateSkill, candidate, override }) {
  if (override) return path.resolve(override);
  if (candidateSkill) return path.join(REPORT_DIR, `${date}-h3-${sha1(candidateSkill).slice(0, 8)}.md`);
  if (candidate) {
    return path.join(REPORT_DIR, `${date}-h3-replay-${sha1(JSON.stringify(candidate)).slice(0, 8)}.md`);
  }
  return path.join(REPORT_DIR, `${date}-h2.1.md`);
}

function confirmReportPathFor({ date, candidateSkill, override }) {
  if (override) return path.resolve(override);
  return path.join(REPORT_DIR, `${date}-h3-confirm-${sha1(candidateSkill).slice(0, 8)}.md`);
}

function reportJsonPath(reportPath) {
  return reportPath.endsWith(".md") ? `${reportPath.slice(0, -3)}.json` : `${reportPath}.json`;
}

/**
 * D-013 的纯判定：只接受恰好两次 trial，两次都 keep=true 才算确认通过。
 * 不读文件、不调模型；方便单测，也避免 CLI 分支里重复写布尔逻辑。
 */
function confirmDecision(trials) {
  if (!Array.isArray(trials) || trials.length !== 2) {
    throw new Error("confirmDecision 需要恰好两次 trial");
  }
  const results = trials.map((trial, index) => {
    const decision = (trial && trial.decision) || {};
    return {
      trial: index + 1,
      keep: decision.keep === true,
      reason: String(decision.reason || "缺少判定原因"),
    };
  });
  const failed = results.filter((item) => !item.keep);
  return {
    keep: failed.length === 0,
    passed_trials: results.filter((item) => item.keep).length,
    trials: results,
    reason: failed.length
      ? failed.map((item) => `第 ${item.trial} 次未过：${item.reason}`).join("；")
      : "连续两次均保留候选",
  };
}

function readJsonl(file) {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      try {
        return JSON.parse(l);
      } catch (err) {
        throw new Error(`${path.basename(file)}:${i + 1} 不是合法 JSON：${err.message}`);
      }
    });
}

function loadEnvFile() {
  const file = process.env.BITBOT_ENV_LOCAL || "/tmp/rt-env-deepseek";
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const i = t.indexOf("=");
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

function providerConfig() {
  const fileEnv = loadEnvFile();
  const pick = (k, fallback) => process.env[k] || fileEnv[k] || fallback;
  const base = String(pick("BITBOT_LLM_BASE_URL", "https://api.deepseek.com/v1")).replace(/\/+$/, "");
  return {
    base,
    key: String(pick("BITBOT_LLM_API_KEY", "")),
    model: String(pick("BITBOT_LLM_MODEL", "deepseek-chat")),
  };
}

function briefPrompt(brief, skill) {
  return [
    "你在执行下面这份公众号写作 Skill。只按 Skill 和 brief 写，不要解释过程，不要输出自检清单。",
    "",
    "===== SKILL =====",
    skill,
    "===== BRIEF =====",
    JSON.stringify(brief, null, 2),
    "===== 硬规则 =====",
    "1. 事实、数字只能来自 brief.facts；不要新增任何数字、引语、案例。",
    "2. 必须写够 brief.done 要求的字数、表格/清单和文末 A/B。",
    "3. 文末最后一句必须原样是：你选 A 还是 B？",
    "4. 除 facts 里已有的数字外，不要出现任何新数字；不要用“10 条”“80 分钟”这类估算。",
    "5. 不要出现 brief.avoid 里的表达。",
    "6. 正文尽量不写阿拉伯数字；必须写时只能原样抄 brief.facts；列表用「第一/第二」或短横线，不要用 1./2. 编号。",
    "7. 只输出一个 JSON 对象：{\"title\":\"...\",\"body\":\"markdown 正文\",\"digest\":\"一句话摘要\"}。",
    "8. body 里不要放 JSON 转义之外的解释；不要用 ``` 代码围栏包整篇。",
  ].join("\n");
}

function escapeControlInJsonStrings(text) {
  let out = "";
  let inStr = false;
  let esc = false;
  for (const ch of String(text || "")) {
    if (inStr) {
      if (esc) {
        out += ch;
        esc = false;
      } else if (ch === "\\") {
        out += ch;
        esc = true;
      } else if (ch === '"') {
        out += ch;
        inStr = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else if (ch.charCodeAt(0) < 32) {
        out += "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out;
}

function parseGen(text) {
  let t = String(text || "").trim();
  if (t.startsWith("```")) {
    t = t.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  }
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  let obj;
  try {
    obj = JSON.parse(t);
  } catch (_) {
    // 模型偶尔在 JSON 字符串里放裸换行/制表符；先只在字符串内转义，再解析。
    obj = JSON.parse(escapeControlInJsonStrings(t));
  }
  if (!obj || typeof obj.title !== "string" || typeof obj.body !== "string") {
    throw new Error("模型没有返回 title/body");
  }
  return {
    title: obj.title.trim(),
    body: obj.body.trim(),
    digest: String(obj.digest || "").trim(),
  };
}

async function callModel(cfg, prompt, timeoutMs = 180000) {
  if (!cfg.key) throw new Error("缺少 BITBOT_LLM_API_KEY");
  const url = `${cfg.base}/chat/completions`;
  const body = {
    model: cfg.model,
    temperature: 0.7,
    max_tokens: 2600,
    messages: [
      {
        role: "system",
        content:
          "你是严格按给定 Skill 写中文公众号的作者。事实只来自 brief；只输出 JSON，不要寒暄。",
      },
      { role: "user", content: prompt },
    ],
  };
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${cfg.key}`,
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`provider ${res.status}: ${text.slice(0, 300)}`);
      const data = JSON.parse(text);
      const content = data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : "";
      return {
        content,
        usage: data.usage || null,
      };
    } catch (err) {
      lastErr = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function numericTokens(text) {
  return (String(text || "").match(/\d[\d,.]*/g) || []).map((s) => s.replace(/[,.]$/, ""));
}

function drift(body, facts) {
  const allowed = new Set(numericTokens(facts.join(" ")));
  const bad = [];
  for (const n of numericTokens(body)) {
    if (allowed.has(n)) continue;
    if (/^(19|20)\d{2}$/.test(n)) continue; // 年份不当作编造
    bad.push(n);
  }
  return [...new Set(bad)];
}

function composite(review) {
  return (
    (review.ok ? 100 : 0) +
    review.humanness.score -
    (review.blockers || []).length * 15 -
    (review.warns || []).length * 3
  );
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () => worker()),
  );
  return out;
}

async function evaluate(skill, briefs, repeats, cfg, concurrency = 4) {
  const tasks = [];
  for (let bi = 0; bi < briefs.length; bi += 1) {
    for (let ri = 0; ri < repeats; ri += 1) {
      tasks.push({ bi, ri, brief: briefs[bi] });
    }
  }
  const results = await mapLimit(tasks, concurrency, async (task) => {
    try {
      const gen = await callModel(cfg, briefPrompt(task.brief, skill));
      const parsed = parseGen(gen.content);
      const review = grade({
        title: parsed.title,
        body: parsed.body,
        meta: { digest: parsed.digest },
        facts: task.brief.facts || null,
      });
      return {
        bi: task.bi,
        ri: task.ri,
        run: {
          ok: true,
          title: parsed.title,
          body: parsed.body,
          digest: parsed.digest,
          chars: review.stats.chars,
          gate_pass: review.ok,
          humanness: review.humanness.score,
          blockers: (review.blockers || []).map((b) => b.code),
          warns: (review.warns || []).map((w) => w.code),
          composite: composite(review),
          drift: review.grader ? review.grader.drift : [],
          usage: gen.usage,
        },
      };
    } catch (err) {
      return {
        bi: task.bi,
        ri: task.ri,
        run: { ok: false, error: String((err && err.message) || err) },
      };
    }
  });

  const rows = [];
  for (let bi = 0; bi < briefs.length; bi += 1) {
    const brief = briefs[bi];
    const runs = results
      .filter((r) => r.bi === bi)
      .sort((a, b) => a.ri - b.ri)
      .map((r) => r.run);
    const good = runs.filter((r) => r.ok);
    const avg = (key) =>
      good.length ? good.reduce((a, r) => a + Number(r[key] || 0), 0) / good.length : 0;
    rows.push({
      id: brief.id,
      title_hint: brief.title_hint || "",
      runs,
      gate_pass_rate: good.length ? good.filter((r) => r.gate_pass).length / good.length : 0,
      avg_humanness: Number(avg("humanness").toFixed(2)),
      avg_composite: Number(avg("composite").toFixed(2)),
      drift: [...new Set(good.flatMap((r) => r.drift || []))],
      errors: runs.filter((r) => !r.ok).map((r) => r.error),
    });
  }
  const okRows = rows.filter((r) => r.errors.length === 0);
  return {
    rows,
    total_score: Number(okRows.reduce((a, r) => a + r.avg_composite, 0).toFixed(2)),
    gate_pass_rate: okRows.length
      ? Number((okRows.reduce((a, r) => a + r.gate_pass_rate, 0) / okRows.length).toFixed(4))
      : 0,
    avg_humanness: okRows.length
      ? Number((okRows.reduce((a, r) => a + r.avg_humanness, 0) / okRows.length).toFixed(2))
      : 0,
    errors: rows.flatMap((r) => r.errors),
  };
}

const TOLERANCES = {
  strict: {
    label: "strict",
    minGateGain: 0,
    minScoreGain: 0,
    maxDrops: 0,
    maxSingleDrop: 0,
    requiresStrictScoreGain: true,
  },
  robust: {
    label: "robust",
    minGateGain: 0.1,
    minScoreGain: 0.1,
    maxDrops: 1,
    maxSingleDrop: 1 / 3,
    requiresStrictScoreGain: false,
  },
  loose: {
    label: "loose",
    minGateGain: 0.1,
    minScoreGain: 0.1,
    maxDrops: 2,
    maxSingleDrop: 2 / 3,
    requiresStrictScoreGain: false,
  },
};

function normalizeTolerance(value) {
  const raw = String(value || "strict").trim().toLowerCase();
  const alias = { a: "robust", b: "strict", c: "loose" }[raw] || raw;
  if (!TOLERANCES[alias]) {
    throw new Error(`未知容差 ${value}；可用 strict/B、robust/A、loose/C`);
  }
  return alias;
}

function decide(base, cand, tolerance = "strict") {
  const policy = TOLERANCES[normalizeTolerance(tolerance)];
  if (cand.errors.length) {
    return { keep: false, tolerance: policy.label, reason: "候选有生成失败，先修再比" };
  }

  const drops = [];
  for (const b of base.rows) {
    const c = cand.rows.find((r) => r.id === b.id);
    if (!c) {
      return { keep: false, tolerance: policy.label, reason: `候选缺 brief ${b.id}` };
    }
    const delta = Number((b.gate_pass_rate - c.gate_pass_rate).toFixed(4));
    if (delta > 0) drops.push({ id: b.id, from: b.gate_pass_rate, to: c.gate_pass_rate, delta });
  }

  if (policy.label === "strict") {
    if (cand.gate_pass_rate < base.gate_pass_rate) {
      return {
        keep: false,
        tolerance: policy.label,
        reason: `门禁通过率下降 ${base.gate_pass_rate} → ${cand.gate_pass_rate}`,
      };
    }
    if (drops.length) {
      return { keep: false, tolerance: policy.label, reason: `${drops[0].id} 门禁通过率下降` };
    }
    if (cand.total_score <= base.total_score + 1) {
      return {
        keep: false,
        tolerance: policy.label,
        reason: `总分没有提升（${base.total_score} → ${cand.total_score}）`,
      };
    }
    return {
      keep: true,
      tolerance: policy.label,
      reason: `总分提升 ${base.total_score} → ${cand.total_score}`,
    };
  }

  const gateFloor = base.gate_pass_rate + policy.minGateGain;
  if (cand.gate_pass_rate + 1e-9 < gateFloor) {
    return {
      keep: false,
      tolerance: policy.label,
      reason: `整体门禁未达 +${Math.round(policy.minGateGain * 100)} 个百分点（${base.gate_pass_rate} → ${cand.gate_pass_rate}，需 ≥ ${gateFloor.toFixed(4)}）`,
    };
  }

  const scoreFloor = base.total_score * (1 + policy.minScoreGain);
  if (policy.requiresStrictScoreGain) {
    if (cand.total_score <= base.total_score + 1) {
      return {
        keep: false,
        tolerance: policy.label,
        reason: `总分没有提升（${base.total_score} → ${cand.total_score}）`,
      };
    }
  } else if (cand.total_score + 1e-9 < scoreFloor) {
    return {
      keep: false,
      tolerance: policy.label,
      reason: `总分未达 +${Math.round(policy.minScoreGain * 100)}%（${base.total_score} → ${cand.total_score}，需 ≥ ${scoreFloor.toFixed(2)}）`,
    };
  }

  if (drops.length > policy.maxDrops) {
    return {
      keep: false,
      tolerance: policy.label,
      reason: `${drops.length} 个 brief 下降，超过允许的 ${policy.maxDrops} 个（${drops.map((d) => d.id).join("、")}）`,
    };
  }

  const worst = drops.slice().sort((a, b) => b.delta - a.delta)[0];
  if (worst && worst.delta > policy.maxSingleDrop + 1e-9) {
    return {
      keep: false,
      tolerance: policy.label,
      reason: `${worst.id} 单 brief 降幅 ${(worst.delta * 100).toFixed(1)} 个百分点，超过允许的 ${(policy.maxSingleDrop * 100).toFixed(1)}`,
    };
  }

  const dropText = drops.length
    ? `；容忍 ${drops.length} 个下降（最大 ${worst.id} ${(worst.delta * 100).toFixed(1)} 个百分点）`
    : "；没有 brief 下降";
  return {
    keep: true,
    tolerance: policy.label,
    reason: `整体门禁 ${base.gate_pass_rate} → ${cand.gate_pass_rate}，总分 ${base.total_score} → ${cand.total_score}${dropText}`,
  };
}

function markdown(report) {
  const lines = [];
  const title = report.candidate ? "H3 生成评测" : "H2.1 生成评测";
  lines.push(`# ${title} ${report.date}`);
  lines.push("");
  lines.push(`> 由 \`scripts/eval_generate.js\` 生成。${report.baseline.rows.length} 条 brief × ${report.repeats} 次；`);
  lines.push("> 数字漂移是 blocker；A/B 由 harness grader 放宽；默认不写正式 Skill。");
  lines.push("");
  lines.push("## 结论");
  lines.push("");
  lines.push(`- 基线：总分 ${report.baseline.total_score}，门禁通过率 ${report.baseline.gate_pass_rate}，人味均分 ${report.baseline.avg_humanness}`);
  if (report.candidate) {
    lines.push(`- 候选：总分 ${report.candidate.total_score}，门禁通过率 ${report.candidate.gate_pass_rate}，人味均分 ${report.candidate.avg_humanness}`);
    lines.push(`- 决定：${report.decision.keep ? "保留候选" : "回滚候选"}（${report.decision.reason}）`);
  } else {
    lines.push("- 候选：未跑（本轮只验基线生成链路）");
    lines.push("- 决定：不比较、不写 Skill");
  }
  lines.push(`- 正式 Skill：${report.canonical.unchanged ? "未改动" : "已改动"}（sha1 ${report.canonical.before}）`);
  if (report.target) {
    lines.push(`- 演练目标：${report.target.path}`);
    lines.push(`- 演练结果：${report.target.restored ? "已恢复基线" : "保留候选"}（${report.target.sha1_before} → ${report.target.sha1_after}）`);
  }
  lines.push("");
  lines.push(`## ${report.baseline.rows.length} 条 brief`);
  lines.push("");
  lines.push(`判定容差：\`${report.tolerance || "strict"}\``);
  lines.push("");
  lines.push("| brief | 门禁通过率 | 人味均分 | 平均分 | 数字漂移 |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const r of report.baseline.rows) {
    lines.push(`| ${r.id} | ${(r.gate_pass_rate * 100).toFixed(1)}% | ${r.avg_humanness} | ${r.avg_composite} | ${r.drift.join("、") || "无"} |`);
  }
  lines.push("");
  if (report.candidate) {
    lines.push("## 候选对比");
    lines.push("");
    lines.push("| brief | 基线门禁 | 候选门禁 | 变化 | 候选人味 | 候选平均分 |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const b of report.baseline.rows) {
      const c = report.candidate.rows.find((r) => r.id === b.id);
      if (!c) {
        lines.push(`| ${b.id} | ${(b.gate_pass_rate * 100).toFixed(1)}% | 缺失 | — | — | — |`);
        continue;
      }
      const delta = Number(((c.gate_pass_rate - b.gate_pass_rate) * 100).toFixed(1));
      const sign = delta > 0 ? "+" : "";
      lines.push(`| ${b.id} | ${(b.gate_pass_rate * 100).toFixed(1)}% | ${(c.gate_pass_rate * 100).toFixed(1)}% | ${sign}${delta} 个百分点 | ${c.avg_humanness} | ${c.avg_composite} |`);
    }
    lines.push("");
  }
  lines.push("## 基线稿明细");
  lines.push("");
  for (const r of report.baseline.rows) {
    lines.push(`### ${r.id}`);
    lines.push("");
    for (const [i, run] of r.runs.entries()) {
      if (!run.ok) {
        lines.push(`- run ${i + 1}：失败 ${run.error}`);
        continue;
      }
      lines.push(`- run ${i + 1}：pass=${run.gate_pass}，人味=${run.humanness}，${run.chars} 字，blockers=${run.blockers.join(",") || "无"}，warns=${run.warns.join(",") || "无"}，漂移=${run.drift.join("、") || "无"}`);
    }
    lines.push("");
  }
  const allRuns = [...report.baseline.rows, ...((report.candidate && report.candidate.rows) || [])]
    .flatMap((r) => r.runs)
    .filter((r) => r.ok);
  const driftRuns = allRuns.filter((r) => (r.drift || []).length).length;
  const ctaWidened = allRuns.filter((r) => (r.blockers || []).includes("no_ab_cta")).length;
  lines.push("## 评分口径");
  lines.push("");
  lines.push("- harness grader 版本：h2.1。");
  lines.push(`- 数字漂移 blocker：${driftRuns}/${allRuns.length} 次生成被拦。`);
  lines.push(`- A/B 放宽后仍被拦：${ctaWidened}/${allRuns.length} 次。`);
  lines.push("");
  lines.push("## 边界");
  lines.push("");
  if (report.candidate) {
    lines.push(`- 这是 ${report.baseline.rows.length} 条 brief × ${report.repeats} 次的基线/候选对比；容差 \`${report.tolerance || "strict"}\`。`);
  } else {
    lines.push(`- 这是 ${report.baseline.rows.length} 条 brief × ${report.repeats} 次的基线；不是候选结论。`);
  }
  lines.push("- 生成有随机性；分数只用于同一批题内的相对比较。");
  lines.push("- 脚本默认不写正式 `SKILL.md`；是否写回由 `decision.keep` 和决策记录决定。");
  lines.push("");
  return lines.join("\n");
}

function confirmMarkdown(report) {
  const lines = [];
  lines.push(`# H3 双跑确认 ${report.date}`);
  lines.push("");
  lines.push("> D-013：同一候选连续两次 20×3 + robust；两次都 `keep=true` 才允许 `--apply`。");
  lines.push("> 本报告不改变 D-010 门槛，也不替代封存题和用户拍板。");
  lines.push("");
  lines.push("## 结论");
  lines.push("");
  lines.push(`- 候选：${report.candidate}`);
  lines.push(`- 候选 sha1：${report.candidate_sha1}`);
  lines.push(`- 次数：${report.repeats} 次 × ${report.briefs.length} 条 brief，共 2 轮`);
  lines.push(`- 容差：\`${report.tolerance}\``);
  for (const trial of report.trials) {
    const b = trial.baseline;
    const c = trial.candidate;
    lines.push(
      `- 第 ${trial.trial} 次：基线 ${b.total_score} / ${b.gate_pass_rate}；候选 ${c.total_score} / ${c.gate_pass_rate}；${trial.decision.keep ? "保留" : "回滚"}（${trial.decision.reason}）`,
    );
  }
  lines.push(`- 总判定：${report.decision.keep ? "确认通过" : "确认不通过"}（${report.decision.reason}）`);
  lines.push(`- 正式 Skill：${report.canonical.unchanged ? "未改动" : "已改动"}（sha1 ${report.canonical.before}）`);
  if (report.target) {
    lines.push(`- 演练目标：${report.target.path}`);
    lines.push(
      `- 演练结果：${report.target.restored ? "已恢复基线" : "保留候选"}（${report.target.sha1_before} → ${report.target.sha1_after}）`,
    );
  }
  lines.push("");
  lines.push("## 两次对比");
  lines.push("");
  lines.push("| 轮次 | 基线门禁 | 基线总分 | 候选门禁 | 候选总分 | 判定 |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const trial of report.trials) {
    lines.push(
      `| ${trial.trial} | ${trial.baseline.gate_pass_rate} | ${trial.baseline.total_score} | ${trial.candidate.gate_pass_rate} | ${trial.candidate.total_score} | ${trial.decision.keep ? "保留" : "回滚"} |`,
    );
  }
  lines.push("");
  lines.push("## 边界");
  lines.push("");
  lines.push("- 两次都重新生成基线，避免拿旧基线和新候选比较；生成有随机性，不把单次分数当稳定值。");
  lines.push("- 只有 `--apply --target` 且总判定通过时才写候选；任一次拒绝都恢复基线。");
  lines.push("- 不修改题库、评分器、baseline 和正式 Skill；封存题仍需单独跑。");
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return;
  }
  const known = new Set([
    "--dry-run",
    "--from-last",
    "--apply",
    "--confirm",
    "--repeats",
    "--candidate",
    "--concurrency",
    "--tolerance",
    "--target",
    "--report",
  ]);
  for (const arg of args) {
    if (arg.startsWith("-") && !known.has(arg)) {
      throw new Error(`未知参数 ${arg}；用 --help 查看用法`);
    }
  }
  const dry = args.includes("--dry-run");
  const confirm = args.includes("--confirm");
  const candidatePath = flagValue(args, "--candidate");
  const targetPath = flagValue(args, "--target");
  const apply = args.includes("--apply");
  const rawRepeats = flagValue(args, "--repeats");
  if (confirm) {
    if (!candidatePath) throw new Error("--confirm 需要 --candidate");
    if (rawRepeats !== null && Number(rawRepeats) !== 3) {
      throw new Error("--confirm 只接受 --repeats 3（20 条 brief × 3 次）");
    }
    if (args.includes("--from-last")) throw new Error("--confirm 不能和 --from-last 同用");
  }
  const repeats = confirm ? 3 : Math.max(1, Math.min(3, Number(rawRepeats || 1)) || 1);
  const concurrency = Math.max(1, Math.min(6, Number((flagValue(args, "--concurrency") || 4)) || 4));
  const tolerance = normalizeTolerance(flagValue(args, "--tolerance") || "strict");
  const reportOverride = flagValue(args, "--report");
  const briefs = readJsonl(BRIEFS);
  if (!briefs.length) throw new Error("briefs.jsonl 为空");

  if (args.includes("--from-last") && fs.existsSync(LAST)) {
    const report = JSON.parse(fs.readFileSync(LAST, "utf8"));
    const reportPath = reportPathFor({
      date: report.date,
      candidate: report.candidate,
      override: reportOverride,
    });
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, markdown(report) + "\n", "utf8");
    console.log(markdown(report));
    console.log(`\n报告：${path.relative(ROOT, reportPath)}`);
    return;
  }

  if (dry) {
    if (confirm) {
      console.log(`将跑 2 轮，每轮基线与候选各 ${briefs.length} 条 brief × ${repeats} 次`);
    } else {
      console.log(`将跑 ${briefs.length} 条 brief，repeats=${repeats}`);
    }
    for (const b of briefs) console.log(`- ${b.id}：${b.title_hint}`);
    console.log(`candidate=${candidatePath || "（无）"} target=${targetPath || "（无）"} apply=${apply} tolerance=${tolerance} confirm=${confirm}`);
    return;
  }

  const cfg = providerConfig();
  const baseSkill = fs.readFileSync(SKILL, "utf8");
  const candSkill = candidatePath ? fs.readFileSync(candidatePath, "utf8") : null;
  const before = sha1(baseSkill);

  if (targetPath) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (!fs.existsSync(targetPath)) fs.writeFileSync(targetPath, baseSkill, "utf8");
  }

  if (confirm) {
    const trials = [];
    for (let trial = 1; trial <= 2; trial += 1) {
      console.log(`[H3] 双跑 ${trial}/2 基线：${briefs.length} 条 brief × ${repeats} 次`);
      const trialBase = await evaluate(baseSkill, briefs, repeats, cfg, concurrency);
      console.log(`[H3] 双跑 ${trial}/2 候选：${briefs.length} 条 brief × ${repeats} 次`);
      const trialCand = await evaluate(candSkill, briefs, repeats, cfg, concurrency);
      const trialDecision = decide(trialBase, trialCand, tolerance);
      console.log(`[H3] 双跑 ${trial}/2：${trialDecision.keep ? "保留" : "回滚"} - ${trialDecision.reason}`);
      trials.push({
        trial,
        baseline: trialBase,
        candidate: trialCand,
        decision: trialDecision,
      });
    }
    const decision = confirmDecision(trials);
    let target = null;
    if (targetPath && apply) {
      const targetBefore = sha1(fs.readFileSync(targetPath, "utf8"));
      fs.writeFileSync(targetPath, decision.keep ? candSkill : baseSkill, "utf8");
      const targetAfter = sha1(fs.readFileSync(targetPath, "utf8"));
      target = {
        path: targetPath,
        restored: !decision.keep,
        sha1_before: targetBefore,
        sha1_after: targetAfter,
      };
    }
    const after = sha1(fs.readFileSync(SKILL, "utf8"));
    const report = {
      schema: "h3-confirm/v1",
      date: localDate(),
      at: new Date().toISOString(),
      repeats,
      tolerance,
      candidate: candidatePath,
      candidate_sha1: sha1(candSkill),
      briefs: briefs.map((b) => b.id),
      trials,
      decision,
      canonical: { before, after, unchanged: before === after },
      target,
    };
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    const reportPath = confirmReportPathFor({
      date: report.date,
      candidateSkill: candSkill,
      override: reportOverride,
    });
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, confirmMarkdown(report) + "\n", "utf8");
    fs.writeFileSync(reportJsonPath(reportPath), JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(confirmMarkdown(report));
    console.log(`\n报告：${path.relative(ROOT, reportPath)}`);
    console.log(`JSON：${path.relative(ROOT, reportJsonPath(reportPath))}`);
    process.exit(decision.keep ? 0 : 1);
  }

  console.log(`[H2] 基线：${briefs.length} 条 brief × ${repeats} 次，并发 ${concurrency}`);
  const baseline = await evaluate(baseSkill, briefs, repeats, cfg, concurrency);
  let candidate = null;
  let decision = { keep: false, reason: "只跑基线，没有候选" };
  if (candSkill) {
    console.log(`[H2] 候选：${briefs.length} 条 brief × ${repeats} 次，并发 ${concurrency}`);
    candidate = await evaluate(candSkill, briefs, repeats, cfg, concurrency);
    decision = decide(baseline, candidate, tolerance);
  }

  let target = null;
  if (targetPath && apply) {
    const targetBefore = sha1(fs.readFileSync(targetPath, "utf8"));
    if (candSkill) fs.writeFileSync(targetPath, candSkill, "utf8");
    if (!decision.keep) fs.writeFileSync(targetPath, baseSkill, "utf8");
    const targetAfter = sha1(fs.readFileSync(targetPath, "utf8"));
    target = {
      path: targetPath,
      restored: !decision.keep,
      sha1_before: targetBefore,
      sha1_after: targetAfter,
    };
  }

  const after = sha1(fs.readFileSync(SKILL, "utf8"));
  const report = {
    date: localDate(),
    at: new Date().toISOString(),
    repeats,
    tolerance,
    briefs: briefs.map((b) => b.id),
    baseline,
    candidate,
    decision,
    canonical: { before, after, unchanged: before === after },
    target,
  };

  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const reportPath = reportPathFor({
    date: report.date,
    candidateSkill: candSkill,
    override: reportOverride,
  });
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, markdown(report) + "\n", "utf8");
  fs.writeFileSync(LAST, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(markdown(report));
  console.log(`\n报告：${path.relative(ROOT, reportPath)}`);
  console.log(`JSON：${path.relative(ROOT, LAST)}`);
  process.exit(decision.keep || !candidatePath ? 0 : 1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("H2 失败：" + String((err && err.message) || err));
    process.exit(2);
  });
}

module.exports = {
  decide,
  confirmDecision,
  normalizeTolerance,
  TOLERANCES,
  reportPathFor,
  confirmReportPathFor,
  confirmMarkdown,
};
