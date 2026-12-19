"use strict";

/**
 * 第 143 轮（第十轮走查 I-03）：公众号工具的白话审批计划。
 *
 * wechat_mp 一个工具带全套动作：读状态 / 列选题 / 审稿是只读，
 * 建稿 / 存稿 / 排版 / 出图 / 进草稿箱会改东西，群发不可撤回。
 * 以前这个工具既不问人，界面又把「等回执」误写成「等你确认」，
 * 所以用户看到的是「没有确认条却等 3 分钟超时」。
 *
 * 这里把动作分成两类，桌面端只对会改东西的动作弹一次审批：
 * - readonly 静默放行；
 * - 其余第一次弹白话审批条，用户点「仅这一次 / 本次会话允许 / 不允许」。
 * raw JSON 与工具名只留在折叠详情里。
 */

const READONLY_ACTIONS = new Set([
  "status",
  "topic_list",
  "list",
  "history",
  "insight",
  "plan",
  "review",
  "report",
]);

const ACTION_LABELS = {
  new: "新建一篇稿子",
  draft: "把正文写进这篇稿子（不会群发）",
  title: "改这篇稿子的标题（不会群发）",
  set_title: "改这篇稿子的标题（不会群发）",
  rename: "改这篇稿子的标题（不会群发）",
  topic_add: "把这个选题记进选题池",
  design: "给这篇稿子排版（不会群发）",
  card: "给这篇稿子生成一张配图",
  cover: "准备这篇稿子的封面图（不会群发）",
  publish: "把这篇稿子存进公众号草稿箱（不会群发）",
  live: "群发这篇稿子（发出去后不能撤回）",
  track: "回填已发文章的数据",
};

function normalizeWechatAction(args) {
  const a = args && typeof args === "object" ? args : {};
  const action = String(a.action || "").trim().toLowerCase();
  return action || "unknown";
}

function isReadonlyWechatAction(args) {
  return READONLY_ACTIONS.has(normalizeWechatAction(args));
}

function plainWechatSummary(args) {
  const a = args && typeof args === "object" ? args : {};
  const action = normalizeWechatAction(a);
  if (action === "live") return ACTION_LABELS.live;
  let base = ACTION_LABELS[action] || "用微信公众平台完成这一步";
  if (action === "new" || action === "draft") {
    const title = String(a.title || "").trim();
    if (title) base += "「" + title.slice(0, 30) + "」";
  }
  return base;
}

module.exports = {
  normalizeWechatAction,
  isReadonlyWechatAction,
  plainWechatSummary,
};
