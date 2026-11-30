"use strict";

/**
 * Review Gate v0 — 评审不是“再说一句好不好”，而是一个能拦住交付的结构化门。
 *
 * Reviewer 读 artifact 当前版本，产出：
 *   { pass: boolean, blocking: string[], suggestions: string[] }
 *
 * 规则：
 *   - pass=true 但 blocking 非空 ⇒ 仍然 blocked。模型说“过了”不算，阻塞项必须清。
 *   - pass=false ⇒ blocked。
 *   - 解析失败 ⇒ 不改变 artifact 状态，如实返回 parse_error。
 */

const { reviewArtifact, getArtifact } = require("./artifact_graph");

const REVIEW_MAX = 4000;

function clip(text, max) {
  const s = String(text == null ? "" : text);
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function buildReviewPrompt(artifact, opts) {
  const o = opts || {};
  const a = artifact || {};
  const current = (Array.isArray(a.versions) ? a.versions : []).find((v) => Number(v.version) === Number(a.current_version))
    || (Array.isArray(a.versions) ? a.versions[a.versions.length - 1] : null)
    || {};
  const lines = [
    "你是评审者，不是作者。只判断这份交付物能不能过，不要重写全文。",
    "【任务】" + (a.title || "（无标题）"),
    "【类型】" + (a.type || "text/markdown"),
    "【当前版本】v" + (a.current_version || current.version || 1),
    "【正文】",
    clip(current.text || "", REVIEW_MAX),
    "",
    "只输出一个 JSON 对象，不要 markdown 代码围栏：",
    '{"pass":true|false,"blocking":["必须修的硬问题"],"suggestions":["可改可不改"]}',
    "",
    "规则：有 blocking 时 pass 必须为 false；没有硬问题才 pass=true。",
  ];
  if (o.extra) lines.push("", "【额外要求】" + String(o.extra));
  return lines.join("\n");
}

function parseReviewReply(text) {
  const raw = String(text == null ? "" : text).trim();
  if (!raw) return { ok: false, error: "empty_review" };
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return { ok: false, error: "review_json_not_found" };
  let obj;
  try { obj = JSON.parse(candidate.slice(start, end + 1)); } catch (err) {
    return { ok: false, error: "review_json_invalid", detail: String((err && err.message) || err) };
  }
  const blocking = Array.isArray(obj.blocking) ? obj.blocking.map((x) => clip(x, 400)).filter(Boolean) : [];
  const suggestions = Array.isArray(obj.suggestions) ? obj.suggestions.map((x) => clip(x, 400)).filter(Boolean) : [];
  const pass = obj.pass === true;
  if (pass && blocking.length) {
    return { ok: false, error: "pass_with_blocking", pass: false, blocking, suggestions };
  }
  return { ok: true, pass, blocking, suggestions };
}

function applyReview(dataRoot, roomId, artifactId, replyText, reviewer) {
  const parsed = parseReviewReply(replyText);
  if (!parsed.ok) return { ok: false, error: parsed.error, parsed };
  const state = parsed.pass && !parsed.blocking.length ? "approved" : "blocked";
  const saved = reviewArtifact(dataRoot, roomId, artifactId, {
    state,
    reviewer: String(reviewer || ""),
    at: new Date().toISOString(),
    blocking: parsed.blocking,
    suggestions: parsed.suggestions,
  });
  return Object.assign({ mode: "review_gate_v0", parsed }, saved);
}

function reviewArtifactWithReply(dataRoot, roomId, artifactId, replyText, reviewer) {
  return applyReview(dataRoot, roomId, artifactId, replyText, reviewer);
}

module.exports = {
  buildReviewPrompt,
  parseReviewReply,
  applyReview,
  reviewArtifactWithReply,
  getArtifact,
};
