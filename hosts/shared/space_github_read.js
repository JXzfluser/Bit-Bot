"use strict";

/**
 * space_github_read.js — 第 242 轮（ADR 0018 P2）：GitHub 私有仓只读访问（REST Contents + Blob API）。
 *
 * 给控制面的「手机只读代理」用：手机带账号设备令牌（bbd_）访问控制面，控制面用空间主人授权的
 * 只读 GitHub 令牌（只存在服务器 0600 文件里，不回显、不落日志）读用户的私有仓，现场合成会话。
 *   - 只读：本模块不发任何写请求；不缓存、不持久化任何对话内容（数据真源永远是 GitHub 私有仓）。
 *   - 复用纯逻辑：事件合并走 space_sync_layout.mergeEvents，会话重建走 space_conversation_bridge.fromEvents。
 *   - fetch 可注入（门禁起本地 GitHub 桩服务器），不依赖 Electron。
 */

const layout = require("./space_sync_layout");
const bridge = require("./space_conversation_bridge");

const DEFAULT_API_BASE = "https://api.github.com";
const MAX_SESSIONS = 100;
const MAX_FILES_PER_SESSION = 64;
const DEFAULT_TIMEOUT_MS = 8000;

function encPath(p) {
  return String(p || "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
}

function createGithubReader(opts) {
  const o = opts || {};
  const owner = String(o.owner || "");
  const repo = String(o.repo || "");
  const token = String(o.token || "");
  const branch = String(o.branch || "");
  const apiBase = String(o.apiBase || DEFAULT_API_BASE).replace(/\/+$/, "");
  const fetchImpl = typeof o.fetchImpl === "function" ? o.fetchImpl : typeof fetch === "function" ? fetch.bind(globalThis) : null;
  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const fail = (error) => ({ ok: false, error });

  async function gh(pathname) {
    if (!fetchImpl || !token) return { ok: false, error: "github_unreachable" };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(apiBase + pathname, {
        method: "GET",
        headers: {
          "user-agent": "bitbot-control",
          accept: "application/vnd.github+json",
          authorization: "Bearer " + token,
          "x-github-api-version": "2022-11-28",
        },
        signal: ctrl.signal,
      });
      const text = await res.text();
      return { ok: true, status: res.status, text };
    } catch (_) {
      return { ok: false, error: "github_unreachable" };
    } finally {
      clearTimeout(timer);
    }
  }

  function mapStatus(status, text) {
    if (status === 401) return "github_token_invalid";
    if (status === 403 && /rate limit/i.test(String(text || ""))) return "github_rate_limited";
    if (status === 403) return "github_forbidden";
    if (status === 404) return "github_not_found";
    if (status === 429) return "github_rate_limited";
    return "github_unreachable";
  }

  async function getJson(pathname) {
    const r = await gh(pathname);
    if (!r.ok) return r;
    if (r.status !== 200) return { ok: false, status: r.status, error: mapStatus(r.status, r.text) };
    try {
      return { ok: true, data: JSON.parse(r.text) };
    } catch (_) {
      return { ok: false, error: "github_unreachable" };
    }
  }

  const repoSlug = () => "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo);
  const refQ = () => (branch ? "?ref=" + encodeURIComponent(branch) : "");

  /** 列目录；目录不存在（404）当作空目录，不报错。 */
  async function listDir(pathStr) {
    const r = await getJson(repoSlug() + "/contents/" + encPath(pathStr) + refQ());
    if (!r.ok) {
      if (r.error === "github_not_found") return { ok: true, entries: [] };
      return r;
    }
    if (!Array.isArray(r.data)) return { ok: true, entries: [] };
    return {
      ok: true,
      entries: r.data
        .filter((e) => e && typeof e === "object")
        .map((e) => ({ name: String(e.name || ""), type: String(e.type || ""), sha: String(e.sha || ""), size: Number(e.size) || 0 })),
    };
  }

  /** 读文件正文：走 git/blobs（base64，上限 100MB；contents API 对 >1MB 文件不给 content）。 */
  async function readFileText(meta) {
    if (!meta || !/^[0-9a-f]{40}$/.test(meta.sha)) return { ok: false, error: "github_not_found" };
    const r = await getJson(repoSlug() + "/git/blobs/" + meta.sha);
    if (!r.ok) return r;
    const b = r.data;
    if (!b || typeof b.content !== "string") return { ok: false, error: "github_unreachable" };
    const buf = b.encoding === "base64" ? Buffer.from(b.content, "base64") : Buffer.from(b.content, "utf8");
    return { ok: true, text: buf.toString("utf8") };
  }

  async function readEvents(sessionId) {
    if (!layout.isSafeId(sessionId)) return { ok: false, error: "bad_session_id" };
    const dir = await listDir("sessions/" + sessionId + "/events");
    if (!dir.ok) return dir;
    const files = dir.entries.filter((e) => e.type === "file" && /\.ndjson$/.test(e.name)).slice(0, MAX_FILES_PER_SESSION);
    const raw = [];
    let badLines = 0;
    for (const f of files) {
      const t = await readFileText(f);
      if (!t.ok) return t;
      for (const line of t.text.split("\n")) {
        if (!line.trim()) continue;
        try {
          raw.push(JSON.parse(line));
        } catch (_) {
          badLines++;
        }
      }
    }
    const merged = layout.mergeEvents(raw);
    return { ok: true, events: merged.events, dropped: merged.dropped, duplicates: merged.duplicates, badLines };
  }

  return {
    /** 校验仓库与令牌是否可读：GET /repos/<owner>/<repo>。 */
    async verify() {
      const r = await getJson(repoSlug());
      if (!r.ok) return fail(r.error === "github_not_found" ? "repo_not_found" : r.error);
      const d = r.data || {};
      return {
        ok: true,
        repo: String(d.full_name || owner + "/" + repo),
        private: Boolean(d.private),
        default_branch: String(d.default_branch || ""),
      };
    },

    /** 列出所有会话摘要（按更新时间倒序）。 */
    async listConversations() {
      const root = await listDir("sessions");
      if (!root.ok) return fail(root.error);
      const ids = root.entries
        .filter((e) => e.type === "dir" && layout.isSafeId(e.name))
        .map((e) => e.name)
        .sort()
        .slice(0, MAX_SESSIONS);
      const conversations = [];
      for (const sid of ids) {
        const ev = await readEvents(sid);
        if (!ev.ok) {
          if (ev.error === "github_unreachable" || ev.error === "github_rate_limited" || ev.error === "github_token_invalid") return fail(ev.error);
          continue;
        }
        const view = bridge.fromEvents(sid, ev.events);
        if (!view.created && !view.messages.length) continue;
        const last = view.messages[view.messages.length - 1];
        conversations.push({
          id: sid,
          title: view.title || "对话",
          bot_id: view.bot_id || null,
          created_at: view.created_at || view.updated_at || null,
          updated_at: view.updated_at || view.created_at || null,
          message_count: view.messages.length,
          preview: last ? String(last.text || "").replace(/\s+/g, " ").trim().slice(0, 60) : "",
        });
      }
      conversations.sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
      return { ok: true, conversations };
    },

    /** 读一个会话的完整消息（纯文本角色 + 正文，不含任何本地路径/令牌）。 */
    async getConversation(sessionId) {
      if (!layout.isSafeId(sessionId)) return fail("bad_session_id");
      const ev = await readEvents(sessionId);
      if (!ev.ok) return fail(ev.error === "github_not_found" ? "session_not_found" : ev.error);
      const view = bridge.fromEvents(sessionId, ev.events);
      if (!view.created && !view.messages.length) return fail("session_not_found");
      return {
        ok: true,
        conversation: {
          id: sessionId,
          title: view.title || "对话",
          bot_id: view.bot_id || null,
          created_at: view.created_at || view.updated_at || null,
          updated_at: view.updated_at || null,
          message_count: view.messages.length,
          messages: view.messages.map((m) => ({ id: m.id, role: m.role, text: m.text, at: m.at || null })),
        },
      };
    },
  };
}

module.exports = { createGithubReader, DEFAULT_API_BASE };