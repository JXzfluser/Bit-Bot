"use strict";

/**
 * 机器侧「可推进 / 可算本机待发」的统一谓词。
 *
 * 车道（与 wechat_human_board / statusBoard 对齐）：
 *   · machine_ready — design/publish + 当前审稿匹配 + HTML，且未撤箱
 *   · human_draft_box — 微信草稿箱仍有稿、等人发表（isInDraftBoxForHuman）
 *
 * 不要把这两条都叫「待发」而不加前缀。
 */

const crypto = require("crypto");
const { isRemovedFromDraftBox, isInDraftBoxForHuman } = require("./wechat_draft_box");

function sha1Text(text) {
  return crypto.createHash("sha1").update(String(text || "")).digest("hex");
}

function jsonOrNull(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

/**
 * @param {{ stage: string, draft: string, html: string, review: object|null, publish?: object }} record
 */
function isReadyRecord({ stage, draft, html, review, publish }) {
  if (!["design", "publish"].includes(stage)) return false;
  if (isRemovedFromDraftBox(publish)) return false;
  if (!String(draft || "").trim()) return false;
  if (!String(html || "").trim()) return false;
  if (!review || review.ok !== true) return false;
  return review.draft_sha1 === sha1Text(draft);
}

function readinessIssue({ stage, draft, html, review, publish }) {
  if (!["design", "publish"].includes(stage)) return "stage_not_ready";
  if (isRemovedFromDraftBox(publish)) return "draft_box_removed";
  if (!String(draft || "").trim()) return "draft_missing";
  if (!String(html || "").trim()) return "html_missing";
  if (!review) return "review_missing";
  if (review.ok !== true) return "review_not_ok";
  if (review.draft_sha1 !== sha1Text(draft)) return "review_stale";
  return "";
}

const ISSUE_LABELS = {
  draft_missing: "缺当前 draft",
  html_missing: "缺排版 HTML",
  review_missing: "缺当前 review",
  review_not_ok: "当前 review 未通过",
  review_stale: "review 与当前 draft 不一致",
  draft_box_removed: "已从微信草稿箱移除",
  stage_not_ready: "阶段不在 design/publish",
};

/**
 * @param {{ readFileOr: Function }} pipeline
 * @param {{ id: string, stage: string }} article
 */
function inspectArticle(pipeline, article) {
  const draft = pipeline.readFileOr(article.id, "draft.md", "");
  const html = pipeline.readFileOr(article.id, "article.html", "");
  const review = jsonOrNull(pipeline.readFileOr(article.id, "review.json", ""));
  const publish = jsonOrNull(pipeline.readFileOr(article.id, "publish.json", "")) || {};
  const record = { stage: article.stage, draft, html, review, publish };
  return {
    ready: isReadyRecord(record),
    issue: readinessIssue(record),
    machine_ready: isReadyRecord(record),
    human_draft_box: isInDraftBoxForHuman(publish),
    publish,
  };
}

module.exports = {
  sha1Text,
  jsonOrNull,
  isReadyRecord,
  readinessIssue,
  ISSUE_LABELS,
  inspectArticle,
  isInDraftBoxForHuman,
  isRemovedFromDraftBox,
};
