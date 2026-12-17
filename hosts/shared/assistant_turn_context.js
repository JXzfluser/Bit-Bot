"use strict";

/**
 * 第 138 轮（第八轮走查 G-09）：助理包会话真正把 style / skills / routines 注入这一轮。
 *
 * 之前会话只存了 assistant.id/name/job 三个展示字段；开聊后模型并不知道自己是谁、
 * 该用什么风格、会哪些技能，于是会发生「回复里说顺手查了公众号连接状态」却没有任何
 * 工具依据的情况。这里只拼一段系统约束前缀，不改变落库的用户原文。
 *
 * 注意：routines 只作为身份背景提一句，不声称「已设置定时任务」（真正接调度仍需
 * 产品拍板作用域，见 backlog「助理包定时真正接入定时任务」）。
 */

function clean(v, max) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max || 300);
}

function buildAssistantTurnPrefix(assistantMeta, pack) {
  const meta = assistantMeta && typeof assistantMeta === "object" ? assistantMeta : {};
  const id = clean(meta.id, 80);
  if (!id) return "";
  const name = clean(meta.name || (pack && pack.name), 80) || "助理";
  const job = clean(meta.job || (pack && pack.assistant && pack.assistant.job), 120);
  const asst = (pack && pack.assistant) || {};
  const style = clean(asst.style, 500);
  const skills = Array.isArray(pack && pack.skills)
    ? pack.skills.map((s) => clean(s, 120)).filter(Boolean).slice(0, 12)
    : [];
  const routines = Array.isArray(asst.routines)
    ? asst.routines.map((r) => {
        if (!r) return "";
        return clean((r.title || r.name || r.id || "") + (r.cron ? "（" + r.cron + "）" : ""), 120);
      }).filter(Boolean).slice(0, 12)
    : [];

  const lines = [];
  lines.push("[助理身份 · 只对你这轮生效]");
  lines.push("你正在以「" + name + "」的身份和用户对话" + (job ? "，职责：" + job : "") + "。");
  if (style) lines.push("说话风格：" + style);
  if (skills.length) lines.push("你会用到的技能文件：" + skills.join("、") + "。");
  if (routines.length) lines.push("这个助理包设定的例行安排：" + routines.join("、") + "（只是背景说明；不要声称已经替用户设置好定时任务，除非本轮真的调用了排程工具）。");
  lines.push("诚实规则（必须遵守）：");
  lines.push("1. 只有本轮真的调用了工具/连接/读文件，才能说「我查了 / 我检查了 / 我顺手查了」，并尽量在回答里说出查到的具体事实。");
  lines.push("2. 如果做不到、没有相应连接或这轮没有工具依据，就直接说「这轮我没法直接查……」，并告诉用户需要自己看哪里或怎么补。");
  lines.push("3. 不要编造已经检查过的东西。");
  return lines.join("\n");
}

module.exports = { buildAssistantTurnPrefix };