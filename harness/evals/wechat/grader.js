"use strict";

/**
 * Harness 内容评分器（H2.1）。
 *
 * 产品审稿器 `reviewContent` 是生产口径，不能为了评测去改它。
 * 这里只做两件评测层的事：
 *   1. 放宽 A/B 识别：A. … B. …、A：… B：…、A 或 B 都算，不再逼作者写固定句式。
 *   2. 数字漂移升为 blocker：正文里 facts 之外的阿拉伯数字直接打回。
 *
 * 评分器本身必须可解释：每个新增 blocker 都带 code 与原文片段。
 */

const { reviewContent } = require("../../../hosts/shared/wechat_pipeline");

const VERSION = "h2.1";

function tailOf(body, n = 420) {
  return String(body || "").slice(-n);
}

function hasWideAbChoice(body) {
  const tail = tailOf(body);
  if (!tail) return false;
  const hasA = /(^|[\s（(【\n])A\s*[.、:：)）]/i.test(tail);
  const hasB = /(^|[\s（(【\n])B\s*[.、:：)）]/i.test(tail);
  if (hasA && hasB) return true;
  if (/A\s*(?:还是|或|\/)\s*B/i.test(tail)) return true;
  if (/选\s*A\s*\/\s*B/i.test(tail)) return true;
  if (/回复\s*A|扣\s*1|选\s*[ABC]\b/i.test(tail)) return true;
  return false;
}

/** 去掉 markdown 有序列表/标题前缀，避免把结构编号当事实数字。 */
function bodyForNumbers(body) {
  return String(body || "")
    .replace(/```[\s\S]*?```/g, " ")
    .split("\n")
    .map((line) => line.replace(/^\s{0,3}(?:#{1,6}\s*)?\d+[.)、]\s+/, ""))
    .join("\n");
}

function normNumber(raw) {
  const s = String(raw || "").replace(/[,\s]/g, "");
  if (/^\d+$/.test(s)) return String(Number(s));
  return s;
}

function numericTokens(text) {
  return (String(text || "").match(/\d[\d,.]*/g) || [])
    .map((s) => s.replace(/[.,]$/, ""))
    .filter(Boolean);
}

function factNumbers(facts) {
  const text = Array.isArray(facts) ? facts.join("\n") : String(facts || "");
  return new Set(numericTokens(text).map(normNumber));
}

function driftNumbers(body, facts) {
  if (!Array.isArray(facts) || !facts.length) return [];
  const allowed = factNumbers(facts);
  const bad = [];
  for (const raw of numericTokens(bodyForNumbers(body))) {
    const n = normNumber(raw);
    if (!n || allowed.has(n)) continue;
    bad.push(raw);
  }
  return [...new Set(bad)];
}

function grade({ title, body, meta, facts }) {
  const base = reviewContent({ title, body, meta });
  let blockers = (base.blockers || []).slice();
  const notes = [];

  /* 1) A/B：产品审稿器只认少数写法；评测层先认更宽的模式，再撤掉误判。 */
  const wideAb = hasWideAbChoice(body);
  if (wideAb) {
    const before = blockers.length;
    blockers = blockers.filter((b) => b.code !== "no_ab_cta");
    if (blockers.length !== before) notes.push("cta_widened");
  }

  /* 2) 数字漂移：facts 之外的阿拉伯数字一律 blocker。 */
  const drift = driftNumbers(body, facts);
  if (drift.length) {
    blockers.push({
      code: "numbers_drift",
      msg: `正文含 facts 之外的数字：${drift.slice(0, 5).join("、")}`,
    });
    notes.push("numbers_drift");
  }

  return {
    ...base,
    ok: blockers.length === 0,
    blockers,
    warns: base.warns || [],
    grader: {
      version: VERSION,
      cta_widened: wideAb,
      notes,
      drift,
      facts_checked: Array.isArray(facts) && facts.length > 0,
    },
  };
}

module.exports = { grade, hasWideAbChoice, driftNumbers, VERSION };
