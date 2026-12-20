#!/usr/bin/env node
"use strict";

/**
 * space_push_via_github_api.js — 第 242 轮：本机 git 到不了 github.com 时的「对话 → GitHub 私有仓」直推兜底。
 *
 * 正常路径是桌面端 ipc/space_sync.js 走 space_sync_client（git clone/commit/push）；在 git 通道不通
 * （例如本机 github.com:443 超时）但 GitHub REST 可达的机器上，用本脚本把本机会话按同一份事件契约
 * 写进私有仓：sessions/<id>/events/<deviceId>.ndjson
 *   - 复用纯模块：bridge.planPush（只产出仓库里还没有的事件：会话创建/标题/消息）、layout.mergeEvents、
 *     layout.scanForSecrets（密钥键名护栏，命中即拒写）
 *   - 幂等：重复跑不重复写；只在最后追加本设备片段，不动别的设备文件；不写 meta.json
 *   - 令牌：--token 或 env GITHUB_TOKEN，缺省用本机 gh auth token（不打印、不落盘）
 *
 * 用法：node scripts/space_push_via_github_api.js [--root <仓库根>] [--repo owner/name] [--branch main]
 *          [--device dev-xxx] [--limit 10] [--dry-run]
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const layout = require("../hosts/shared/space_sync_layout");
const bridge = require("../hosts/shared/space_conversation_bridge");

function argOf(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : dflt;
}
const has = (n) => process.argv.includes(n);

const ROOT = argOf("--root", path.join(__dirname, ".."));
const REPO = argOf("--repo", "JXzfluser/bitbot-space");
const BRANCH = argOf("--branch", "main");
const LIMIT = Math.max(1, Number(argOf("--limit", "10")) || 10);
const DRY = has("--dry-run");
const token = (() => {
  if (process.env.GITHUB_TOKEN) return String(process.env.GITHUB_TOKEN).trim();
  try { return String(execFileSync("gh", ["auth", "token"], { encoding: "utf8" })).trim(); } catch (_) { return ""; }
})();
const deviceId = (() => {
  const a = argOf("--device", "");
  if (a) return a;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".bitbot", "space-owner.json"), "utf8"));
    if (j && j.device && layout.isSafeId(j.device.id)) return j.device.id;
  } catch (_) {}
  return "dev-api-push";
})();
if (!token) { console.error("✗ 需要 GitHub 令牌（--token / GITHUB_TOKEN / gh auth login）"); process.exit(2); }
if (!layout.isSafeId(deviceId)) { console.error("✗ deviceId 不合法：" + deviceId); process.exit(2); }

const API = "https://api.github.com";
function newEventId() { return "ev-" + require("crypto").randomBytes(6).toString("hex"); }

async function gh(method, p, body) {
  for (let i = 0; i < 2; i++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(API + p, {
        method,
        headers: { "user-agent": "bitbot-space-push", accept: "application/vnd.github+json", authorization: "Bearer " + token, "x-github-api-version": "2022-11-28", "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) { json = null; }
      return { status: res.status, json, text };
    } catch (e) {
      if (i === 1) return { status: 0, json: null, text: String(e && e.message || e), error: "network" };
    } finally { clearTimeout(t); }
  }
  return { status: 0, json: null, text: "network", error: "network" };
}

const slug = "/repos/" + REPO.split("/").map(encodeURIComponent).join("/");

async function listEventFiles(sid) {
  const r = await gh("GET", slug + "/contents/sessions/" + sid + "/events?ref=" + encodeURIComponent(BRANCH));
  if (r.status === 404) return { ok: true, files: [] };
  if (r.status !== 200 || !Array.isArray(r.json)) return { ok: false, error: "list_failed_" + r.status };
  return { ok: true, files: r.json.filter((e) => e && e.type === "file" && /\.ndjson$/.test(e.name)) };
}
async function readBlob(sha) {
  const r = await gh("GET", slug + "/git/blobs/" + sha);
  if (r.status !== 200 || !r.json || typeof r.json.content !== "string") return null;
  return Buffer.from(r.json.content, r.json.encoding === "base64" ? "base64" : "utf8").toString("utf8");
}

async function main() {
  const sessionsPath = path.join(ROOT, "data", "desktop", "sessions.json");
  const raw = JSON.parse(fs.readFileSync(sessionsPath, "utf8"));
  const sessions = (Array.isArray(raw.sessions) ? raw.sessions : [])
    .filter((s) => s && Array.isArray(s.messages) && s.messages.length > 0)
    .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")))
    .slice(0, LIMIT);
  console.log("· 本机会话 " + sessions.length + " 条（有消息，上限 " + LIMIT + "）· device=" + deviceId + " · repo=" + REPO + " · branch=" + BRANCH + (DRY ? " · DRY-RUN" : ""));
  let pushedSessions = 0, pushedEvents = 0, skipped = 0, failed = 0;
  for (const s of sessions) {
    const sid = String(s.id || "");
    if (!layout.isSafeId(sid)) { console.log("  - 跳过非法 id:", JSON.stringify(sid).slice(0, 30)); skipped++; continue; }
    const listed = await listEventFiles(sid);
    if (!listed.ok) { console.log("  ✗ " + sid + " 列事件失败: " + listed.error); failed++; continue; }
    let allRaw = [];
    let ownText = "";
    let ownSha = "";
    for (const f of listed.files) {
      const txt = await readBlob(f.sha);
      if (txt === null) { console.log("  ✗ " + sid + " 读 " + f.name + " 失败"); failed++; continue; }
      if (f.name === deviceId + ".ndjson") { ownText = txt; ownSha = f.sha; }
      for (const line of txt.split("\n")) {
        if (!line.trim()) continue;
        try { allRaw.push(JSON.parse(line)); } catch (_) { /* 坏行忽略 */ }
      }
    }
    const merged = layout.mergeEvents(allRaw).events;
    const plan = bridge.planPush(s, { events: merged });
    if (!plan.ok) { console.log("  ✗ " + sid + " planPush 失败: " + plan.error); failed++; continue; }
    if (!plan.drafts.length) { console.log("  · " + sid + " 已是最新（仓库 " + merged.length + " 条事件）"); skipped++; continue; }
    const hits = layout.scanForSecrets(plan.drafts);
    if (hits.length) { console.log("  ✗ " + sid + " 命中密钥护栏，拒推: " + hits.join(", ")); failed++; continue; }
    let maxLamport = 0, maxSeq = 0;
    for (const ev of allRaw) {
      if (typeof ev.lamport === "number" && ev.lamport > maxLamport) maxLamport = ev.lamport;
      if (typeof ev.seq === "number" && ev.seq > maxSeq && ev.device_id === deviceId) maxSeq = ev.seq;
    }
    const nowIso = new Date().toISOString();
    const events = plan.drafts.map((d) => ({ event_id: newEventId(), device_id: deviceId, lamport: ++maxLamport, seq: ++maxSeq, type: d.type, at: nowIso, payload: d.payload === undefined ? {} : d.payload }));
    const text = ownText + events.map((e) => JSON.stringify(e)).join("\n") + "\n";
    if (DRY) { console.log("  · " + sid + " 「" + bridge.cleanTitle(s.title) + "」 待追加 " + events.length + " 条事件（dry-run）"); pushedSessions++; pushedEvents += events.length; continue; }
    const body = { message: "events: " + sid + " +" + events.length, content: Buffer.from(text, "utf8").toString("base64"), branch: BRANCH };
    if (ownSha) body.sha = ownSha;
    const put = await gh("PUT", slug + "/contents/sessions/" + sid + "/events/" + deviceId + ".ndjson", body);
    if (put.status !== 200 && put.status !== 201) { console.log("  ✗ " + sid + " 写入失败 HTTP " + put.status + " " + String(put.text).slice(0, 120)); failed++; continue; }
    console.log("  ✓ " + sid + " 「" + bridge.cleanTitle(s.title) + "」 追加 " + events.length + " 条事件 → sessions/" + sid + "/events/" + deviceId + ".ndjson");
    pushedSessions++; pushedEvents += events.length;
  }
  console.log("· 完成：会话 " + pushedSessions + "，事件 " + pushedEvents + "，已最新/跳过 " + skipped + "，失败 " + failed);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error("✗ crashed:", e && e.stack || e); process.exit(1); });
