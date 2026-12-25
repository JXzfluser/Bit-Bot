/* features/chat_user_text.js — 第 272 轮：用户自己输入的话按原样展示。
 *
 * 对齐 BotArk MessageBubble 的 mine 分支：
 *   <div class="... whitespace-pre-wrap break-words">{message.text}</div>
 * 用户输入不经 Markdown 解析：`1. …` 编号、`#`、`*`、`---`、反引号、竖线表格
 * 都照原文显示；换行由 white-space: pre-wrap 保留（单换行就是换行，不拆成
 * 带段距的 <p>）。只写 textContent，不拼 HTML。
 *
 * 导出 window.__bbRenderUserText（renderer）与 module.exports（门禁可 require）。
 */
(function () {
  "use strict";

  function normalize(raw) {
    return String(raw == null ? "" : raw).replace(/\r\n?/g, "\n");
  }

  function renderUserText(el, raw) {
    if (!el) return null;
    el.textContent = normalize(raw);
    if (el.classList) el.classList.add("bb-md", "bb-user-text");
    return el;
  }

  if (typeof window !== "undefined") window.__bbRenderUserText = renderUserText;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { normalize: normalize, renderUserText: renderUserText };
  }
})();
