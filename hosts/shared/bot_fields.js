"use strict";

/**
 * bot_fields.js — Bot 记录里两处纯字符串归一（第 331 轮从 product_surface 抽出）。
 *
 * 抽出来的原因只有一个：巨型文件的基线只允许往下走，群聊要加「工作过程」
 * 就不能再往 product_surface 里堆代码。这两个函数不碰 IO、不依赖闭包，
 * 放共享层最合适，行为一字未改。
 */

/* §2.2 tags: comma-separated in the product phrase, stored as a small array.
   "-" is the explicit "clear tags" signal (an empty value cannot be sent
   through key=value phrases without reading as "unchanged"). */
function normalizeTags(value) {
  if (Array.isArray(value)) {
    return value.map((t) => String(t || "").trim()).filter(Boolean).slice(0, 8);
  }
  const raw = String(value == null ? "" : value).trim();
  if (raw === "-" || raw === "") return [];
  return raw.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 8);
}

/* G-28 · Bot 分组（Grok Bot 的侧栏把 Bot 按分组折叠，右侧显示数量）。
   分组只是**展示归属**，不是产品策略：不参与权限、审批、记忆与回合路由，
   所以它和 settings 一样由 Host 存储直写，不走 kernel 意图链。
   空字符串 = 未分组（侧栏渲染成「未分组」一节）。 */
function normalizeGroup(value) {
  const raw = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  if (raw === "-") return "";
  return raw.slice(0, 24);
}

module.exports = { normalizeTags, normalizeGroup };
