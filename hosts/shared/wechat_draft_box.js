"use strict";

/**
 * 「还在微信草稿箱、等人发表」的统一谓词。
 *
 * statusBoard 的 need_you 与 north_star 的「待发」必须同口径：
 * 本地 publish.json 仍留着 media_id 历史，但若已标
 * deleted_from_draft_box，微信侧箱子里已经没有这篇——不能再催人去发表。
 */

/**
 * @param {object|null|undefined} publish publish.json 对象
 * @returns {boolean}
 */
function isInDraftBoxForHuman(publish) {
  const pub = publish && typeof publish === "object" ? publish : {};
  if (pub.deleted_from_draft_box === true) return false;
  return Boolean(String(pub.media_id || "").trim());
}

/** 本地标记：稿已从微信草稿箱撤掉（目录与 media_id 历史仍保留）。 */
function isRemovedFromDraftBox(publish) {
  const pub = publish && typeof publish === "object" ? publish : {};
  return pub.deleted_from_draft_box === true;
}

module.exports = { isInDraftBoxForHuman, isRemovedFromDraftBox };
