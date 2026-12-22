"use strict";

/* 第 304 轮：旧版 WorkBuddy 工具调用解析缺陷把原始 tool_call 文本漏进了对话。
 * 这些内容不是模型给用户的话，只是协议残渣：
 *   - `wechat_mp {"action": ...}</arg_value:...></tool_call:...>`
 *   - `web_fetch {"url": "..."}`
 * 在 UI、会话存储、Agent 上下文三处统一识别/清洗，别让残渣继续污染阅读或回灌模型。
 * 纯函数，浏览器挂 window.__bbToolLeak，Node 走 module.exports。 */

(function () {
  const TOOL_NAMES = [
    "wechat_mp", "web_fetch", "web_search", "web_search_batch", "Shell", "shell",
    "fs_read", "fs_write", "fs_list", "fs_delete", "todo_write", "Read", "Write",
  ];
  const NAME_ALT = TOOL_NAMES.concat(["mcp__[A-Za-z0-9_.-]+"]).join("|");
  const TAG_RE = /<\/?(?:arg_value|tool_call|tool_calls)(?::[^>]*)?>/i;
  const RAW_CALL_RE = new RegExp(
    "^\\s*(?:" + NAME_ALT + ")\\s*\\{[\\s\\S]*\\}\\s*(?:<\\/[A-Za-z_][\\w:.-]*>\\s*)*$"
  );
  const GENERIC_CALL_RE = /^\s*[a-z][a-z0-9_]{2,}\s*\{\s*"[a-z_]+"\s*:[\s\S]*\}\s*(?:<\/[A-Za-z_][\w:.-]*>\s*)*$/;
  const STREAM_PREFIX_RE = new RegExp("^\\s*(?:" + NAME_ALT + ")\\b\\s*(?:![^\\s]*\\s*)?(?:\\{|$)");

  function str(v) {
    return String(v == null ? "" : v);
  }

  function isToolCallLeak(text) {
    const s = str(text).trim();
    if (!s) return false;
    if (TAG_RE.test(s)) return true;
    if (RAW_CALL_RE.test(s)) return true;
    if (GENERIC_CALL_RE.test(s)) return true;
    return false;
  }

  function looksLikeLeakStream(text) {
    const s = str(text).trim();
    if (!s) return false;
    if (TAG_RE.test(s)) return true;
    if (isToolCallLeak(s)) return true;
    if (STREAM_PREFIX_RE.test(s)) return true;
    /* 流式还在吐工具名的前几个字符（"web" / "wech"）时也别急着上屏。 */
    if (s.length >= 2 && s.length <= 18) {
      for (const n of TOOL_NAMES) {
        if (n.toLowerCase().startsWith(s.toLowerCase())) return true;
      }
    }
    return false;
  }

  function sanitizeAssistantText(text) {
    const input = str(text).replace(/\r\n?/g, "\n");
    if (!input) return { text: "", leaked: false };
    const lines = input.split("\n");
    const kept = [];
    let leaked = false;
    for (const line of lines) {
      const t = line.trim();
      if (!t) {
        kept.push(line);
        continue;
      }
      if (isToolCallLeak(t)) {
        leaked = true;
        continue;
      }
      if (TAG_RE.test(line)) {
        leaked = true;
        const stripped = line.replace(new RegExp(TAG_RE.source, "gi"), "").trim();
        if (stripped) kept.push(stripped);
        continue;
      }
      kept.push(line);
    }
    const out = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    return { text: out, leaked };
  }

  /* Agent 上下文（v1 .ctx）里一旦留有旧版泄漏的 `e a` 记录，模型会照着继续输出
   * 原始 tool_call，甚至循环旧任务。读取/写回时把泄漏所在的最后一轮事件剪掉，
   * 保留更早的历史与尾部 `t` 工具摘要；没有泄漏就逐字节原样返回。 */
  function sanitizeAgentContext(text) {
    const raw = str(text);
    if (!raw || !TAG_RE.test(raw)) return { text: raw, cleaned: false };
    const lines = raw.split("\n");
    const leakIdx = lines.findIndex((l) => TAG_RE.test(l));
    if (leakIdx < 0) return { text: raw, cleaned: false };
    let cut = -1;
    for (let i = leakIdx - 1; i >= 0; i--) {
      if (/^e\tu\t/.test(lines[i])) { cut = i; break; }
    }
    let summaryAt = -1;
    for (let i = leakIdx + 1; i < lines.length; i++) {
      if (/^t\t/.test(lines[i])) { summaryAt = i; break; }
    }
    const out = [];
    const dropEnd = summaryAt >= 0 ? summaryAt : lines.length;
    for (let i = 0; i < lines.length; i++) {
      if (cut >= 0 && i >= cut && i < dropEnd) continue;
      if (cut < 0 && i > 0 && i < dropEnd && /^e\t/.test(lines[i])) continue;
      out.push(lines[i]);
    }
    return { text: out.join("\n"), cleaned: true };
  }

  const api = {
    isToolCallLeak,
    looksLikeLeakStream,
    sanitizeAssistantText,
    sanitizeAgentContext,
  };

  if (typeof window !== "undefined") window.__bbToolLeak = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();