#!/usr/bin/env node
"use strict";

/**
 * 内容链路沙盒：把一个带一手证据的选题，走完
 *   入池 → 立稿 → 生成 → 落稿 → 审稿
 * 但只写临时 dataRoot，不碰仓库里的 data/wechat-mp。
 *
 * 目的不是替代真实入池，而是回答一个具体问题：
 * 当前 Skill 能不能把一条真候选写成过审稿？如果过不了，卡在哪一条？
 *
 * 用法：
 *   node scripts/wechat_sandbox.js --topic h3.1-stats --repeats 3
 *   node scripts/wechat_sandbox.js --topic h3.1-stats --repeats 3 --json
 *
 * 边界：
 *   - 不写 data/wechat-mp/topics.json，不写正式文章状态，不动公众号。
 *   - 不修改正式 Skill、题库、grader、产品审稿器。
 *   - 生成调用 DeepSeek；缺少 key 时只报 blocker，不伪造稿子。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { createWechatPipeline } = require("../hosts/shared/wechat_pipeline");
const { grade } = require("../harness/evals/wechat/grader");

const ROOT = path.resolve(__dirname, "..");
const TOPICS_FILE = path.join(ROOT, "harness", "evals", "wechat", "topic-candidates.json");
const SKILL_FILE = path.join(ROOT, "harness", "skills", "wechat-writer", "SKILL.md");
const REPORT_ROOT = path.join(ROOT, "harness", "reports", "content-sandbox");

function arg(name, fallback = "") {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) return process.argv[i + 1];
  return fallback;
}

function hasFlag(name) {
  return process.argv.includes(name);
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
  return {
    base: String(pick("BITBOT_LLM_BASE_URL", "https://api.deepseek.com/v1")).replace(/\/+$/, ""),
    key: String(pick("BITBOT_LLM_API_KEY", "")),
    model: String(pick("BITBOT_LLM_MODEL", "deepseek-chat")),
  };
}

function topicPrompt(topic, skill) {
  return [
    "你在执行下面这份公众号写作 Skill。只按 Skill 和选题写，不要解释过程，不要输出自检清单。",
    "",
    "===== SKILL =====",
    skill,
    "===== 选题 =====",
    JSON.stringify(topic, null, 2),
    "===== 硬规则 =====",
    "1. 事实、数字只能来自 topic.facts；不要新增任何数字、引语、案例或读者反馈。",
    "2. 正文写 600 到 900 字，至少有一张 3 行以上的对照表，或 4 条以上清单。",
    "3. 开头第一句写“我 + 动作 + 时间/结果”，不要写时代背景。",
    "4. 文末给两个具体动作，用 A. 和 B. 两行写，不要写“你怎么看”。",
    "5. 标题带数字或结果词，控制在 18 到 24 字；不要用绝对化词。",
    "6. 只输出一个 JSON 对象：{\"title\":\"...\",\"body\":\"markdown 正文\",\"digest\":\"一句话摘要\"}。",
    "7. 不要在 JSON 字符串里放裸换行；正文需要换行时用 \\n。",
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
  if (t.startsWith("```")) t = t.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  let obj;
  try {
    obj = JSON.parse(t);
  } catch (_) {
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
        content: "你是严格按给定 Skill 写中文公众号的作者。事实只来自选题；只输出 JSON，不要寒暄。",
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
      const content =
        data.choices && data.choices[0] && data.choices[0].message
          ? data.choices[0].message.content
          : "";
      return { content, usage: data.usage || null };
    } catch (err) {
      lastErr = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function briefFor(topic) {
  return {
    id: "sandbox-" + topic.key,
    title_hint: topic.title,
    kind: topic.kind,
    hook: topic.hook,
    facts: topic.facts,
    must_cover: topic.must_cover,
    avoid: topic.avoid,
    done: "600-900 字；一张 3 行以上表格或 4 条以上清单；文末 A./B. 两个具体动作。",
  };
}

function codeList(items) {
  return (items || []).map((x) => `${x.code}: ${x.msg}`).join("；") || "无";
}

async function runOne(topic, cfg, skill, repeat, outDir) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `bitbot-content-${topic.key}-`));
  let tick = Date.parse("2026-12-10T14:00:00+08:00");
  const pipeline = createWechatPipeline({ dataRoot: tempRoot, now: () => tick++ });
  const added = pipeline.addTopic({
    title: topic.title,
    kind: topic.kind,
    hook: topic.hook,
    evidence: topic.facts.join("\n"),
    source: "harness/evals/wechat/topic-candidates.json",
  });
  const promoted = pipeline.promoteTopic(added.id, { title: topic.title });
  const articleId = promoted.article_id;

  const gen = await callModel(cfg, topicPrompt(briefFor(topic), skill));
  const parsed = parseGen(gen.content);
  pipeline.writeFile(articleId, "meta.json", JSON.stringify({ digest: parsed.digest }, null, 2));
  pipeline.saveDraft(articleId, parsed.body);
  const product = pipeline.reviewArticle(articleId);
  const harness = grade({
    title: parsed.title,
    body: parsed.body,
    meta: { digest: parsed.digest },
    facts: topic.facts,
  });

  const draftFile = path.join(outDir, `draft-${repeat}.md`);
  fs.writeFileSync(draftFile, `# ${parsed.title}\n\n${parsed.body}\n`);

  return {
    repeat,
    title: parsed.title,
    digest: parsed.digest,
    chars: harness.stats && harness.stats.chars,
    humanness: harness.humanness,
    product_ok: product.ok,
    product_blockers: product.blockers || [],
    harness_ok: harness.ok,
    harness_blockers: harness.blockers || [],
    harness_warns: harness.warns || [],
    drift: harness.grader && harness.grader.drift,
    cta_widened: harness.grader && harness.grader.cta_widened,
    draft_file: draftFile,
    temp_root: tempRoot,
    usage: gen.usage,
  };
}

async function main() {
  const wanted = arg("--topic", "h3.1-stats");
  const repeats = Math.max(1, Math.min(5, Number(arg("--repeats", "3")) || 3));
  const topicFile = JSON.parse(fs.readFileSync(TOPICS_FILE, "utf8"));
  const topic = (topicFile.topics || []).find((t) => t.key === wanted);
  if (!topic) throw new Error(`没有这个选题：${wanted}`);
  const skill = fs.readFileSync(SKILL_FILE, "utf8");
  const cfg = providerConfig();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.join(REPORT_ROOT, `sandbox-${stamp}-${topic.key}`);
  fs.mkdirSync(outDir, { recursive: true });

  const results = [];
  for (let i = 1; i <= repeats; i += 1) {
    process.stderr.write(`[${i}/${repeats}] ${topic.key} ... `);
    try {
      const r = await runOne(topic, cfg, skill, i, outDir);
      results.push(r);
      process.stderr.write(`harness=${r.harness_ok ? "PASS" : "FAIL"} product=${r.product_ok ? "PASS" : "FAIL"}\n`);
    } catch (err) {
      const r = { repeat: i, error: err && err.message ? err.message : String(err) };
      results.push(r);
      process.stderr.write(`ERROR ${r.error}\n`);
    }
  }

  const harnessPass = results.filter((r) => r.harness_ok).length;
  const productPass = results.filter((r) => r.product_ok).length;
  const report = {
    generated_at: new Date().toISOString(),
    topic: { key: topic.key, title: topic.title, kind: topic.kind },
    repeats,
    harness_pass: harnessPass,
    product_pass: productPass,
    provider: { base: cfg.base, model: cfg.model, key_present: Boolean(cfg.key) },
    skill_sha1: require("crypto").createHash("sha1").update(skill).digest("hex"),
    results,
  };
  fs.writeFileSync(path.join(outDir, "run.json"), JSON.stringify(report, null, 2));

  const md = [];
  md.push(`# 内容链路沙盒：${topic.title}`);
  md.push("");
  md.push(`- 生成时间：${report.generated_at}`);
  md.push(`- 选题：\`${topic.key}\`（${topic.kind}）`);
  md.push(`- 重复：${repeats} 次`);
  md.push(`- Harness 审稿通过：${harnessPass}/${repeats}`);
  md.push(`- 产品审稿通过：${productPass}/${repeats}`);
  md.push(`- 正式 Skill sha1：\`${report.skill_sha1}\``);
  md.push("");
  md.push("> 这是临时 dataRoot 的沙盒，不是真实入池；没有写 `data/wechat-mp/`。");
  md.push("");
  for (const r of results) {
    md.push(`## 第 ${r.repeat} 次`);
    if (r.error) {
      md.push("");
      md.push(`- 失败：${r.error}`);
      continue;
    }
    md.push("");
    md.push(`- 标题：${r.title}`);
    md.push(`- 字数：${r.chars}`);
    md.push(`- 人味：${r.humanness.score}（${r.humanness.ok ? "过" : "不过"}）`);
    md.push(`- Harness：${r.harness_ok ? "PASS" : "FAIL"}，blocker：${codeList(r.harness_blockers)}`);
    md.push(`- 产品审稿：${r.product_ok ? "PASS" : "FAIL"}，blocker：${codeList(r.product_blockers)}`);
    if (r.drift && r.drift.length) md.push(`- 数字漂移：${r.drift.join("、")}`);
    if (r.cta_widened) md.push("- A/B：产品误判已被 harness grader 放宽");
    md.push(`- 草稿：\`${path.relative(ROOT, r.draft_file)}\``);
    md.push("");
  }
  md.push("## 结论");
  md.push("");
  if (harnessPass === repeats) {
    md.push("当前 Skill 能把这条候选写到 harness 口径过审；下一步是用户授权后写真实 `topics.json`，再跑产品审稿器。");
  } else {
    md.push("当前 Skill 还没有把这条候选稳定写到过审；先看上面的 blocker，不要直接入池。");
  }
  fs.writeFileSync(path.join(outDir, "report.md"), md.join("\n"));

  if (hasFlag("--json")) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  else process.stdout.write(path.join(outDir, "report.md") + "\n");
  process.exit(harnessPass > 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("sandbox failed:", err && err.stack ? err.stack : err);
  process.exit(2);
});
