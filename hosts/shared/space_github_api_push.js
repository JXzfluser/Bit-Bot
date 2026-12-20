"use strict";

/**
 * space_github_api_push.js — 第 243 轮（ADR 0018 P2）：GitHub REST 直推「对话 → 私有仓」纯模块。
 *
 * 干什么：桌面端 git 通道（github.com:443）在本机连不上时，用 GitHub REST Contents/Blob API 把
 * 本机会话按同一份事件契约写进私有仓：sessions/<id>/events/<deviceId>.ndjson（只追加本设备片段）。
 *   - 复用纯逻辑：bridge.planPush（只产出仓库里还没有的事件：会话创建/标题/消息）、layout.mergeEvents、
 *     layout.scanForSecrets（密钥键名护栏，命中即拒写）；消息 id 是跨端去重键，重复推幂等不写重。
 *   - 只读远端事件后再 PUT 自己的片段；存在则带 sha 覆盖（片段内容 = 旧文本 + 新事件，不丢历史）；
 *     不动别的设备文件，不写 meta.json / 快照。
 *   - fetch 可注入（门禁起本地 GitHub 桩服务器）；不依赖 Electron、不读盘、token 不进日志。
 *
 * 错误码（给 IPC / 门禁直接判断；人话文案由上层组装，不暴露令牌）：
 *   network / auth / not_found / rate_limited / api_failed / secret_blocked /
 *   unsafe_session_id / no_token / bad_repo
 */

const crypto = require("crypto");
const layout = require("./space_sync_layout");
const bridge = require("./space_conversation_bridge");

const DEFAULT_API_BASE = "https://api.github.com";
const DEFAULT_TIMEOUT_MS = 15000;
const UA = "bitbot-space-push";

function encPath(p) {
  return String(p || "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
}

function createApiPusher(opts) {
  const o = opts || {};
  const owner = String(o.owner || "");
  const repo = String(o.repo || "");
  const token = String(o.token || "");
  const branch = String(o.branch || "main");
  const deviceId = String(o.deviceId || "");
  const apiBase = String(o.apiBase || DEFAULT_API_BASE).replace(/\/+$/, "");
  const fetchImpl = typeof o.fetchImpl === "function" ? o.fetchImpl : typeof fetch === "function" ? fetch.bind(globalThis) : null;
  const now = typeof o.now === "function" ? o.now : () => new Date().toISOString();
  const newId = typeof o.newId === "function" ? o.newId : () => "ev-" + crypto.randomBytes(6).toString("hex");
  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : DEFAULT_TIMEOUT_MS;

  if (!layout.isSafeId(deviceId)) throw new Error("unsafe_device_id");
  const badRepo = !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(owner + "/" + repo);
  if (badRepo) {
    const e = new Error("bad_repo");
    e.code = "bad_repo";
    throw e;
  }

  const slug = "/repos/" + [owner, repo].map(encodeURIComponent).join("/");

  async function request(method, pathname, body) {
    if (!fetchImpl) return { status: 0, error: "network", text: "fetch unavailable" };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(apiBase + pathname, {
        method,
        headers: {
          "user-agent": UA,
          accept: "application/vnd.github+json",
          authorization: token ? "Bearer " + token : "",
          "x-github-api-version": "2022-11-28",
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) { json = null; }
      return { status: res.status, json, text };
    } catch (_) {
      return { status: 0, error: "network", text: "network" };
    } finally {
      clearTimeout(timer);
    }
  }

  function mapWriteStatus(status, text) {
    if (status === 0) return "network";
    if (status === 401 || status === 403) return "auth";
    if (status === 404) return "not_found";
    if (status === 429 || (status === 403 && /rate limit/i.test(String(text || "")))) return "rate_limited";
    return "api_failed";
  }

  /** 列出某会话事件目录下的所有 .ndjson 片段；404 = 仓库还没有这个会话（空）。 */
  async function listEventFiles(sid) {
    const r = await request("GET", slug + "/contents/sessions/" + encPath(sid) + "/events?ref=" + encodeURIComponent(branch));
    if (r.status === 404) return { ok: true, files: [] };
    if (r.error === "network") return { ok: false, error: "network" };
    if (r.status !== 200 || !Array.isArray(r.json)) return { ok: false, error: mapWriteStatus(r.status, r.text) };
    return { ok: true, files: r.json.filter((f) => f && f.type === "file" && /\.ndjson$/.test(f.name || "")) };
  }

  async function readBlob(sha) {
    const r = await request("GET", slug + "/git/blobs/" + encPath(sha));
    if (r.status !== 200 || !r.json || typeof r.json.content !== "string") return null;
    return Buffer.from(r.json.content, r.json.encoding === "base64" ? "base64" : "utf8").toString("utf8");
  }

  /**
   * pushSession(localSession) —— 把一个本机会话的新增事件直推到私有仓。
   * 返回 { ok, mode: "api" | "up-to-date", sessionId, events, error? }；失败 error 见模块头错误码。
   */
  async function pushSession(localSession) {
    const s = localSession || {};
    const sid = String(s.id || "");
    if (!layout.isSafeId(sid)) return { ok: false, error: "unsafe_session_id", sessionId: sid };
    if (!token) return { ok: false, error: "no_token", sessionId: sid };

    const listed = await listEventFiles(sid);
    if (!listed.ok) return { ok: false, error: listed.error, sessionId: sid };

    let allRaw = [];
    let ownText = "";
    let ownSha = "";
    for (const f of listed.files) {
      const txt = await readBlob(f.sha);
      if (txt === null) return { ok: false, error: mapWriteStatus(500, ""), sessionId: sid };
      if (f.name === deviceId + ".ndjson") { ownText = txt; ownSha = f.sha; }
      for (const line of txt.split("\n")) {
        if (!line.trim()) continue;
        try { allRaw.push(JSON.parse(line)); } catch (_) { /* 坏行忽略，不放大 */ }
      }
    }

    const merged = layout.mergeEvents(allRaw).events;
    const plan = bridge.planPush(s, { events: merged });
    if (!plan.ok) return { ok: false, error: plan.error || "plan_failed", sessionId: sid };
    if (!plan.drafts.length) return { ok: true, mode: "up-to-date", sessionId: sid, events: 0 };

    const hits = layout.scanForSecrets(plan.drafts);
    if (hits.length) return { ok: false, error: "secret_blocked", hits, sessionId: sid };

    let maxLamport = 0, maxSeq = 0;
    for (const ev of allRaw) {
      if (typeof ev.lamport === "number" && ev.lamport > maxLamport) maxLamport = ev.lamport;
      if (typeof ev.seq === "number" && ev.seq > maxSeq && ev.device_id === deviceId) maxSeq = ev.seq;
    }
    const events = plan.drafts.map((d) => ({
      event_id: newId(),
      device_id: deviceId,
      lamport: ++maxLamport,
      seq: ++maxSeq,
      type: d.type,
      at: now(),
      payload: d.payload === undefined ? {} : d.payload,
    }));
    const text = ownText + events.map((e) => JSON.stringify(e)).join("\n") + "\n";
    const body = {
      message: "events: " + sid + " +" + events.length,
      content: Buffer.from(text, "utf8").toString("base64"),
      branch,
    };
    if (ownSha) body.sha = ownSha;

    const rel = layout.eventsSegment(sid, deviceId);
    const put = await request("PUT", slug + "/contents/" + encPath(rel), body);
    if (put.status !== 200 && put.status !== 201) {
      return { ok: false, error: mapWriteStatus(put.status, put.text), sessionId: sid };
    }
    return { ok: true, mode: "api", sessionId: sid, events: events.length };
  }

  return { pushSession, deviceId, branch };
}

module.exports = { createApiPusher };
