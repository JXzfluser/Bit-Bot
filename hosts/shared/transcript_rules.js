"use strict";

/**
 * 回合落库口径 —— 桌面宿主与运行时服务共用这一份。
 *
 * 之前这段逻辑只写在 `hosts/desktop/main.js` 的 turn handler 里：哪些行该进历史、
 * 哪些是调试串不能进、被取消时半句怎么补。服务端如果自己抄一遍，两边迟早分叉
 * （一个改了另一个没改），历史就会在"手机发的"和"桌面发的"之间长得不一样。
 *
 * 这里只放**纯函数**：不读盘、不碰 Electron、不广播。
 */

/* 调试口径：这些文本是给开发者看的，不进用户历史。
   原文仍然会挂在 result.debug_messages 里 —— 不假装它没发生。 */
const PRODUCT_DEBUG_RE =
  /(收到，正在用 MoonBit 内核处理|\[host\] ADR 0002|booting MoonBit|moon run cmd\/|Host effect planned|已计划 Host 效果|已计划群聊（GP-\d+|非 LocalBrain|BITBOT_LLM_[A-Z0-9_]*|token_refused|needs_host_ffi|__bb)|^已计划[^\n]*(Host |GP-|CM-|BITBOT_)/;

/**
 * 把一轮回合的结果摊成要落库的行。
 * @param {string} userText 用户这一轮真正发出去的话
 * @param {object} result   kernel 交回的回合结果
 * @returns {{rows: Array<{role:string,text:string}>, withheld: string[]}}
 */
function storeRowsFromResult(userText, result) {
  const rows = [{ role: "user", text: String(userText || "") }];
  const withheld = [];
  const list = Array.isArray(result && result.messages) ? result.messages : [];
  for (const m of list) {
    if (!m || m.role !== "assistant" || !m.text) continue;
    const text = String(m.text);
    if (PRODUCT_DEBUG_RE.test(text)) {
      withheld.push(text);
      continue;
    }
    rows.push({ role: "assistant", text });
  }
  return { rows, withheld };
}

module.exports = { PRODUCT_DEBUG_RE, storeRowsFromResult };
