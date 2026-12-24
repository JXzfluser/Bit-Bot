"use strict";

/**
 * 第 138 轮（第八轮走查 G-09）：一轮回答的「依据」。
 *
 * 口径：只看这一轮 Host 真实执行过的东西（result.host_results / withheld_effects），
 * 不推断、不补写。没读文件、没调用连接、没跑命令 ⇒ 明确返回 items: []，
 * 界面照实写「本轮没有读文件，也没有调用连接或命令」，而不是让回答自己说「我去查了」。
 *
 * 纯函数，不碰 Electron；桌面主进程落库前调用，渲染层负责翻译成用户话。
 */

function parseStdout(h) {
  try {
    const v = JSON.parse((h && h.stdout) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch (_) {
    return {};
  }
}

function pathOf(h) {
  const p = String((h && h.command) || "").trim();
  if (p) return p.length > 80 ? p.slice(0, 78) + "…" : p;
  const o = parseStdout(h);
  const raw = o.path || o.file || o.target || o.url || "";
  const s = String(raw || "").trim();
  return s.length > 80 ? s.slice(0, 78) + "…" : s;
}

function normalizeKind(raw) {
  const k = String(raw || "").trim();
  if (!k) return "other";
  if (k === "fs_read" || k === "file_read") return "fs_read";
  if (k === "fs_list" || k === "listdir") return "fs_list";
  if (k === "wechat_mp" || k === "wx_article" || k === "wx_board" || k === "wx_list") return "wechat";
  if (k === "mcp_call") return "mcp";
  if (k === "search" || k === "web_search" || k === "webfetch") return "search";
  if (k === "shell" || k === "run_shell") return "shell";
  if (k === "fs_write" || k === "file_write" || k === "local_agent_file_change") return "fs_write";
  return k;
}

/** 从一轮 result 抽出可展示的依据清单。 */
function turnEvidenceFromResult(result) {
  const rows = Array.isArray(result && result.host_results) ? result.host_results : [];
  /* 外援单聊只回正文、没有工具事件时，不要写成「本轮没读文件也没调连接」：
     它跑的是本机 Agent，只是这一轮没有任何文件变更可展示。它跑过哪些工具
     由对话里的「工作过程」面板负责，不在这里重复列一遍。 */
  if (result && result.local_agent && !rows.length) return null;
  const items = [];
  for (const h of rows) {
    if (!h || typeof h !== "object") continue;
    const kindRaw = String(h.kind || "");
    if (!kindRaw) continue;
    const kind = normalizeKind(kindRaw);
    let detail = pathOf(h);
    if (kind === "wechat") {
      const o = parseStdout(h);
      const action = String(o.action || "");
      detail = action || detail || "wechat_mp";
    }
    items.push({
      kind,
      kind_raw: kindRaw,
      ok: h.ok !== false,
      detail,
    });
  }
  const withheld = Array.isArray(result && result.withheld_effects) ? result.withheld_effects : [];
  for (const w of withheld) {
    const kindRaw = String((w && (w.kind || w.type)) || "");
    items.push({
      kind: normalizeKind(kindRaw),
      kind_raw: kindRaw,
      ok: false,
      detail: "withheld",
    });
  }
  return { items, count: items.length };
}

module.exports = { turnEvidenceFromResult, normalizeKind };