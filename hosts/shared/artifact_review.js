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
const BLOCKING_MAX = 32;

function clip(text, max) {
  const s = String(text == null ? "" : text);
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function currentVersion(artifact) {
  const a = artifact || {};
  return (Array.isArray(a.versions) ? a.versions : []).find(
    (v) => Number(v.version) === Number(a.current_version),
  ) || (Array.isArray(a.versions) ? a.versions[a.versions.length - 1] : null) || {};
}

/* 来源工位写成 `bot_id/workspace_id`。评审时只认这种显式来源，
   不从正文里猜路径，也不把整个 dataRoot 暴露给评审者。 */
function reviewWorkspaceRef(artifact) {
  const version = currentVersion(artifact);
  const refs = Array.isArray(version.source_refs) ? version.source_refs : [];
  for (const ref of refs) {
    if (!ref || String(ref.kind || "") !== "workspace") continue;
    const id = String(ref.id || "").trim();
    const slash = id.indexOf("/");
    if (slash <= 0 || slash >= id.length - 1) continue;
    return { bot_id: id.slice(0, slash), workspace_id: id.slice(slash + 1) };
  }
  return null;
}

function buildReviewPrompt(artifact, opts) {
  const o = opts || {};
  const a = artifact || {};
  const current = currentVersion(a);
  const lines = [
    "你是评审者，不是作者。只判断这份交付物能不能过，不要重写全文。",
    "【任务】" + (a.title || "（无标题）"),
    "【类型】" + (a.type || "text/markdown"),
    "【当前版本】v" + (a.current_version || current.version || 1),
    "【正文】",
    clip(current.text || "", REVIEW_MAX),
  ];
  const sourceRefs = Array.isArray(current.source_refs) ? current.source_refs : [];
  if (sourceRefs.length) {
    lines.push("", "【来源】");
    for (const ref of sourceRefs.slice(0, 12)) {
      lines.push("- " + [ref.kind, ref.id].filter(Boolean).join(": ") + (ref.path ? " · " + ref.path : ""));
    }
  }
  const prior = a.review || {};
  if (Array.isArray(prior.blocking) && prior.blocking.length) {
    lines.push("", "【已有阻塞】" + prior.blocking.map((x) => String(x).slice(0, 200)).join("；"));
    lines.push("这些是系统或上一轮评审留下的硬阻塞：新回复不能把它们抹掉，必须继续算 blocking。");
  }
  lines.push(
    "",
    "只输出一个 JSON 对象，不要 markdown 代码围栏：",
    '{"pass":true|false,"blocking":["必须修的硬问题"],"suggestions":["可改可不改"]}',
    "",
    "规则：有 blocking 时 pass 必须为 false；没有硬问题才 pass=true。",
  );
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
  /* 系统阻塞（partial / open_questions）不是评审意见：reviewer 再说“过了”
     也不能把它抹掉。新版本会把 review 重置为 pending，修复后重新评审才放行。 */
  const prior = getArtifact(dataRoot, roomId, artifactId);
  const priorReview = (prior && prior.review) || {};
  const systemBlocking = String(priorReview.reviewer || "") === "system"
    ? (Array.isArray(priorReview.blocking) ? priorReview.blocking : [])
    : [];
  const blocking = [];
  for (const x of parsed.blocking.concat(systemBlocking)) {
    const s = clip(x, 400);
    if (s && !blocking.includes(s)) blocking.push(s);
  }
  const state = parsed.pass && !blocking.length ? "approved" : "blocked";
  const saved = reviewArtifact(dataRoot, roomId, artifactId, {
    state,
    reviewer: String(reviewer || ""),
    at: new Date().toISOString(),
    blocking: blocking.slice(0, BLOCKING_MAX),
    suggestions: parsed.suggestions,
  });
  return Object.assign({
    mode: "review_gate_v0",
    parsed,
    system_blocking: systemBlocking,
    forced_blocked: Boolean(parsed.pass && systemBlocking.length),
  }, saved);
}

function reviewArtifactWithReply(dataRoot, roomId, artifactId, replyText, reviewer) {
  return applyReview(dataRoot, roomId, artifactId, replyText, reviewer);
}

module.exports = {
  buildReviewPrompt,
  reviewWorkspaceRef,
  parseReviewReply,
  applyReview,
  reviewArtifactWithReply,
  getArtifact,
};
