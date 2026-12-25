"use strict";

/**
 * 侧栏 Bot 次要行摘要口径（纯函数，无 IO）。
 *
 * 与 `hosts/desktop/index.html` 的 `botLastTextFromMessages` 同算法：
 * 从后往前找最近一条可展示正文；跳过 Host 告警与 debug-only 施工行。
 * 用户自己的话永远照原样（哪怕带调试词）—— GP-148 同一条规矩。
 *
 * 正文气泡用 debug-only class 藏施工行；侧栏若仍用原句，重启后摘要会
 * 变成「Host FFI results applied…」。两边必须同一口径。
 */

/** 整行就是内核/Host 样板（与 index.html DEBUG_LINE_RE 同形）。 */
const DEBUG_LINE_RE =
  /^(收到，正在用 MoonBit 内核处理。|\[host\] ADR 0002|Host FFI results applied|booting MoonBit|moon run cmd\/|Host effect planned|(Account status|Sign in|Sign out|Account switch|Update status) planned \()/;

/**
 * 施工说明句式（与 index.html DEBUG_HINT_RE 同形）。
 * 「已计划…Host / GP- / CM-」是 ~50 个意图共用的外壳，不能逐条枚举。
 */
const DEBUG_HINT_RE =
  /(已计划 Host 效果|已计划群聊（GP-\d+|非 LocalBrain|BITBOT_LLM_[A-Z0-9_]*|Host 需经渠道 FFI 发送)|^已计划[^\n]*(Host |GP-|CM-|BITBOT_)/m;

/** Host 生成的失败/配置提示，不适合当「最近在做什么」。
    第 102 轮：定时任务没跑通的系统回执（`［定时任务 …］` / `[定时任务 …]`）同属回执 ——
    原文仍在私聊流水与例程记录里，侧栏身份行不该是一串内部错误码。 */
function isHostNotice(text) {
  return /^(这次没有完成对话|联网搜索未启用|[［\[]定时任务)/.test(String(text || ""));
}

/** 探活回合（第 69 轮口径）：`ListMachines` 问句与 `ListMachines: N registered…` 回执。
    它们不是对话，不能当「最近在做什么」。 */
function isProbeText(text) {
  return /^ListMachines(\s*:|\s*$)/.test(String(text || "").trim());
}

/** 非用户行是否为 debug-only 施工说明。 */
function isDebugOnlyAssistantText(text) {
  const s = String(text || "");
  return DEBUG_LINE_RE.test(s) || DEBUG_HINT_RE.test(s);
}

/**
 * 侧栏次要行用的最近正文。
 * @param {Array<{role?: string, text?: string}>} msgs
 * @returns {string}
 */
function botLastTextFromMessages(msgs) {
  const arr = Array.isArray(msgs) ? msgs : [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const row = arr[i];
    const txt = row && row.text;
    if (!txt) continue;
    if (isHostNotice(txt)) continue;
    if (isProbeText(txt)) continue;
    if (row.role !== "user" && isDebugOnlyAssistantText(txt)) continue;
    return String(txt).replace(/\s+/g, " ").trim();
  }
  return "";
}

/**
 * 没有对话摘要时的次要行：职责（+ 标签 + 隐藏标记）。
 * 第 102 轮：`job` 被填成名字（「情报侦察员.job === 情报侦察员」）时照抄会变成
 * 「名字 / 名字」两行重复 —— 与 ui_v16.js pickRole 同一口径：job 等于名字或为空，
 * 退回 description 的第一分句；都没有才用 "bot"。
 * @param {{name?: string, job?: string, description?: string, tags?: string[]}} b
 * @param {boolean} isHidden
 */
function botRoleLineText(b, isHidden) {
  const name = String((b && b.name) || "").replace(/^★\s*/, "").trim();
  const job = String((b && b.job) || "").trim();
  const desc = String((b && b.description) || "").trim();
  let role = job && job !== name ? job : "";
  if (!role && desc) {
    role = desc
      .replace(/^你现在是|^你是|^你负责|^负责|^我负责/, "")
      .split(/[，,。；;\n（(]/)[0]
      .trim();
  }
  if (!role) role = "bot";
  const tags = Array.isArray(b && b.tags) ? b.tags : [];
  return (
    role +
    (tags.length ? " · " + tags.map((t) => "#" + t).join(" ") : "") +
    (isHidden ? " · hidden" : "")
  );
}

module.exports = {
  DEBUG_LINE_RE,
  DEBUG_HINT_RE,
  isHostNotice,
  isProbeText,
  isDebugOnlyAssistantText,
  botLastTextFromMessages,
  botRoleLineText,
};
