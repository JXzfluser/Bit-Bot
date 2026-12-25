#!/usr/bin/env node
"use strict";

/**
 * prove_space_mobile_read.js — 第 242 轮（ADR 0018 P2）：手机只读代理（GitHub 私有仓 → 控制面 → 手机页面）。
 *
 * 用「本地 GitHub 桩 + 真控制面」验证：
 * SMR-01 GET /m：自包含 html、CSP/安全头、无外部资源、写方法 405
 * SMR-02 鉴权：未登录/坏令牌 401；无 read scope 设备 403 scope_required
 * SMR-03 未配置 GitHub 令牌：/v1/space/conversations* 409 github_not_configured；GET github-token configured:false
 * SMR-04 授权 GitHub 令牌：成员设备 403 owner_only；错令牌 400 github_token_invalid（不落盘）；
 *       正确令牌 200 configured:true 且响应/日志不回显令牌；github.json 0600；GET 只回 configured/repo
 * SMR-05 会话列表：成员手机令牌读 /v1/space/conversations → 2 条会话按更新时间倒序、条数/预览/标题正确；
 *       非法目录名/无事件会话被忽略
 * SMR-06 会话正文：/v1/space/conversations/<id> 消息按 ord 还原（同毫秒不颠倒）；未知 id 404 session_not_found；
 *       路径穿越/非法 id 400 bad_session_id
 * SMR-07 只读与不落盘：GitHub 桩全程只收到 GET；dataDir 内任何文件都不含对话正文；手机页脚本用 textContent 渲染
 * SMR-08 仓库改绑/失效：github.json 与 space.repo 不一致 → 409 github_not_configured；
 *       令牌失效 → 409 github_token_invalid；GitHub 不可达 → 502 github_unreachable
 * SMR-09 手机页契约：含登录/加入码/列表/详情调用路径、localStorage 键、无 innerHTML 拼用户数据、无外链
 * SMR-10 静态：控制面路由与模块 require 在位；部署说明含新文件
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const mod = require("../hosts/shared/cloud_control_server");
const layout = require("../hosts/shared/space_sync_layout");
const bridge = require("../hosts/shared/space_conversation_bridge");
const { renderMobilePage } = require("../hosts/shared/space_mobile_page");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const ADMIN = "T".repeat(32);
const REPO = "JXzfluser/bitbot-space";
const GOOD = "ghp_stub_readonly_token_123456";
const NAME = "手机空间";
const PW = "correct-horse-battery-1";

function mkTmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "bb-mobile-")); }

function req(port, method, p, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const body = o.body !== undefined ? Buffer.from(JSON.stringify(o.body)) : null;
    const headers = Object.assign({}, o.headers || {});
    if (o.token) headers.authorization = "Bearer " + o.token;
    if (body) { headers["content-type"] = "application/json"; headers["content-length"] = body.length; }
    const r = http.request({ host: "127.0.0.1", port, path: p, method, headers, timeout: 8000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch (_) { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    r.on("error", reject);
    r.on("timeout", () => { r.destroy(new Error("timeout")); });
    if (body) r.write(body);
    r.end();
  });
}

/* ---- 本地 GitHub 桩：只实现 Contents + Blob 只读端点 ---- */
const SID_A = "sess-aaaa0001";
const SID_B = "sess-bbbb0002";
const SID_EMPTY = "sess-cccc0003";
const T1 = "这是手机端要读到的第一条真实对话内容-{A1}";
const T2 = "同毫秒的第二条回答-{A2}";
const T3 = "另一段对话-{B1}";
const ev = (id, lamport, seq, type, payload, device) => ({ event_id: id, device_id: device || "dev-a", lamport, seq, type, payload });
const linesA1 = [
  ev("e-a1", 1, 1, "session.created", { title: "手机只读验收", created_at: "2026-12-19T10:00:00.000Z", bot_id: "agent-bit" }),
  ev("e-a2", 2, 2, "message.added", { id: "m-a1", role: "user", text: T1, at: "2026-12-19T10:00:01.000Z", ord: 0 }),
  /* 故意两条同时间戳：ord 必须保序（lamport 2 → 4，中间夹着 dev-b 的重复消息） */
  ev("e-a3", 3, 3, "message.added", { id: "m-a2", role: "assistant", text: T2, at: "2026-12-19T10:00:02.000Z", ord: 1 }),
  ev("e-a4", 5, 4, "message.added", { id: "m-a3", role: "assistant", text: "同毫秒的第三条-{A3}", at: "2026-12-19T10:00:02.000Z", ord: 2 }),
  /* 重复 event_id：合并时应去重 */
  ev("e-a2", 2, 2, "message.added", { id: "m-a1", role: "user", text: T1, at: "2026-12-19T10:00:01.000Z", ord: 0 }),
];
const linesA2 = [
  /* 另一台设备（dev-b）重复写了同一条消息 id：按消息 id 去重，先到的 dev-a 原文保留 */
  ev("e-b1", 4, 1, "message.added", { id: "m-a2", role: "assistant", text: "重复的 id 不应覆盖", at: "2026-12-19T10:00:02.000Z" }, "dev-b"),
  /* 未知事件类型：忽略不炸 */
  ev("e-b2", 6, 2, "something.else", { x: 1 }, "dev-b"),
];
const linesB = [
  ev("e-c1", 1, 1, "session.created", { title: "旧一点的对话", created_at: "2026-12-19T09:00:00.000Z" }),
  ev("e-c2", 2, 2, "message.added", { id: "m-b1", role: "user", text: T3, at: "2026-12-19T09:00:01.000Z", ord: 0 }),
];
const blobText = {};
const blobSha = {};
function reg(text) {
  const crypto = require("crypto");
  const sha = crypto.createHash("sha1").update(text).digest("hex");
  blobText[sha] = text; blobSha[sha] = sha; return sha;
}
const shaA1 = reg(linesA1.map((e) => JSON.stringify(e)).join("\n") + "\n");
const shaA2 = reg(linesA2.map((e) => JSON.stringify(e)).join("\n") + "\n");
const shaB = reg(linesB.map((e) => JSON.stringify(e)).join("\n") + "\n");
const shaBadJson = reg("{not json\n{\"kind\":\"message.added\"}\n");

const githubLog = [];
let githubMode = "ok"; /* ok | fail500 | down */

function startStub() {
  return new Promise((resolve) => {
    const server = http.createServer((rq, rs) => {
      const u = new URL(rq.url, "http://127.0.0.1");
      githubLog.push({ method: rq.method, path: u.pathname });
      if (githubMode === "down") { rq.socket.destroy(); return; }
      if (githubMode === "fail500") { rs.writeHead(500, { "content-type": "application/json" }); rs.end("{}"); return; }
      if (rq.method !== "GET") { rs.writeHead(405); rs.end("{}"); return; }
      if (rq.headers.authorization !== "Bearer " + GOOD) {
        rs.writeHead(401, { "content-type": "application/json" });
        rs.end(JSON.stringify({ message: "Bad credentials" }));
        return;
      }
      const send = (status, obj) => { rs.writeHead(status, { "content-type": "application/json" }); rs.end(JSON.stringify(obj)); };
      const base = "/repos/" + REPO;
      if (u.pathname === base) return send(200, { full_name: REPO, private: true, default_branch: "main" });
      if (u.pathname === base + "/contents/sessions") {
        return send(200, [
          { name: SID_B, type: "dir", sha: "b".repeat(40), size: 0 },
          { name: SID_A, type: "dir", sha: "a".repeat(40), size: 0 },
          { name: SID_EMPTY, type: "dir", sha: "c".repeat(40), size: 0 },
          { name: "Not A Safe Id!", type: "dir", sha: "d".repeat(40), size: 0 },
          { name: "space.json", type: "file", sha: "e".repeat(40), size: 10 },
        ]);
      }
      if (u.pathname === base + "/contents/sessions/" + SID_A + "/events") {
        return send(200, [
          { name: "dev-a.ndjson", type: "file", sha: shaA1, size: blobText[shaA1].length },
          { name: "dev-b.ndjson", type: "file", sha: shaA2, size: blobText[shaA2].length },
        ]);
      }
      if (u.pathname === base + "/contents/sessions/" + SID_B + "/events") {
        return send(200, [{ name: "dev-a.ndjson", type: "file", sha: shaB, size: blobText[shaB].length }, { name: "README.md", type: "file", sha: shaB, size: 1 }]);
      }
      if (u.pathname === base + "/contents/sessions/" + SID_EMPTY + "/events") {
        return send(200, []);
      }
      if (u.pathname.indexOf(base + "/contents/sessions/") === 0) {
        return send(404, { message: "Not Found" });
      }
      const m = /^\/repos\/[^/]+\/[^/]+\/git\/blobs\/([0-9a-f]{40})$/.exec(u.pathname);
      if (m) {
        if (u.pathname.indexOf("/repos/" + REPO + "/") !== 0) return send(404, {});
        if (m[1] === shaBadJson) return send(200, { encoding: "base64", content: Buffer.from(blobText[shaBadJson]).toString("base64") });
        if (blobText[m[1]] === undefined) return send(404, { message: "Not Found" });
        return send(200, { encoding: "base64", content: Buffer.from(blobText[m[1]]).toString("base64") });
      }
      return send(404, { message: "Not Found" });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function walkFiles(dir) {
  const out = [];
  (function rec(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) rec(p); else out.push(p);
    }
  })(dir);
  return out;
}

(async () => {
  const stub = await startStub();
  const dir = mkTmp();
  const app = mod.createControlServer({
    dataDir: dir, controlToken: ADMIN, port: 0, repo: REPO, spaceName: NAME,
    githubApiBase: "http://127.0.0.1:" + stub.port,
  });
  const code = app.ensureBootstrap();
  const addr = await app.listen();
  const P = addr.port;

  /* 准备账号：owner（write+read）、成员（加入码兑换）、无 read scope 设备 */
  let r = await req(P, "POST", "/v1/space/bootstrap", { body: { code, name: "主人", password: PW, device_name: "桌面" } });
  const ownerToken = r.json && r.json.token;
  r = await req(P, "POST", "/v1/space/invite", { token: ownerToken, body: {} });
  const invite = r.json && r.json.code;
  r = await req(P, "POST", "/v1/space/redeem", { body: { code: invite, name: "手机用户", password: PW, device_name: "手机网页" } });
  const memberToken = r.json && r.json.token;
  const rOnly = app.deviceStore.issue({ name: "只读设备", scopes: ["read"] });
  /* 把只读设备挂到 owner 名下，确保它能过 isOwnerDevice（测 scope 缺口而不是 owner 检查） */
  {
    const mem = JSON.parse(fs.readFileSync(app.files.members, "utf8"));
    const owner = mem.members.find((m) => m.role === "owner");
    owner.device_ids = (owner.device_ids || []).concat(rOnly.id);
    fs.writeFileSync(app.files.members, JSON.stringify(mem));
  }
  check(Boolean(ownerToken && memberToken && rOnly.ok), "准备：owner/成员/只读设备令牌就绪", r.text);

  /* SMR-01 /m */
  r = await req(P, "GET", "/m");
  check(r.status === 200 && /text\/html/.test(r.headers["content-type"] || ""), "SMR-01 GET /m 200 text/html", r.status);
  check(/script-src 'unsafe-inline'/.test(r.headers["content-security-policy"] || "") && /connect-src 'self'/.test(r.headers["content-security-policy"] || "") && r.headers["x-content-type-options"] === "nosniff" && r.headers["x-frame-options"] === "DENY", "SMR-01 /m 带 CSP 与安全头");
  check(r.text.indexOf("BitBot 空间") >= 0 && /id="v-login"/.test(r.text) && /id="v-list"/.test(r.text) && /id="v-detail"/.test(r.text), "SMR-01 /m 含登录/列表/详情三视图");
  check(!/https?:\/\//.test(r.text), "SMR-01 /m 无任何外部资源 URL");
  let w = await req(P, "POST", "/m", { body: {} });
  check(w.status === 405, "SMR-01 POST /m 405", w.status);

  /* SMR-02 鉴权 */
  r = await req(P, "GET", "/v1/space/conversations");
  check(r.status === 401 && r.json.error === "unauthorized", "SMR-02 无令牌 401", r.text);
  r = await req(P, "GET", "/v1/space/conversations", { token: "bbd_not-a-real-token" });
  check(r.status === 401, "SMR-02 假令牌 401", r.status);
  r = await req(P, "GET", "/v1/space/conversations", { token: ADMIN });
  check(r.status === 409, "SMR-02 管理令牌可进（此时未配置 → 409 而非 403）", r.text);
  r = await req(P, "GET", "/v1/space/github-token", { token: memberToken });
  check(r.status === 403 && r.json.error === "owner_only", "SMR-02 成员读 github-token 配置 403 owner_only", r.text);

  /* SMR-03 未配置 GitHub 令牌 */
  r = await req(P, "GET", "/v1/space/github-token", { token: ownerToken });
  check(r.status === 200 && r.json.configured === false, "SMR-03 GET github-token configured:false", r.text);
  r = await req(P, "GET", "/v1/space/conversations", { token: memberToken });
  check(r.status === 409 && r.json.error === "github_not_configured", "SMR-03 未配置 → 409 github_not_configured", r.text);
  check(!fs.existsSync(app.files.github), "SMR-03 未配置时不存在 github.json");

  /* SMR-04 授权令牌 */
  r = await req(P, "POST", "/v1/space/github-token", { token: memberToken, body: { token: GOOD } });
  check(r.status === 403 && r.json.error === "owner_only", "SMR-04 成员 POST github-token 403 owner_only", r.text);
  r = await req(P, "POST", "/v1/space/github-token", { token: rOnly.token, body: { token: GOOD } });
  check(r.status === 403 && r.json.error === "scope_required" && r.json.scope === "write", "SMR-04 只读设备（缺 write scope）403 scope_required", r.text);
  r = await req(P, "POST", "/v1/space/github-token", { token: ownerToken, body: { token: "ghp_wrong_token" } });
  check(r.status === 400 && r.json.error === "github_token_invalid", "SMR-04 错令牌 → 400 github_token_invalid", r.text);
  check(!fs.existsSync(app.files.github), "SMR-04 错令牌不落盘");
  r = await req(P, "POST", "/v1/space/github-token", { token: ownerToken, body: { token: GOOD } });
  check(r.status === 200 && r.json.configured === true && r.json.repo === REPO && r.json.private === true, "SMR-04 正确只读令牌 → 200 configured", r.text);
  check(r.text.indexOf(GOOD) < 0, "SMR-04 响应不回显令牌");
  check(fs.existsSync(app.files.github) && (fs.statSync(app.files.github).mode & 0o777) === 0o600, "SMR-04 github.json 落盘且 0600", fs.existsSync(app.files.github) ? (fs.statSync(app.files.github).mode & 0o777).toString(8) : "missing");
  const ghDisk = fs.readFileSync(app.files.github, "utf8");
  check(ghDisk.indexOf(GOOD) >= 0 && JSON.parse(ghDisk).branch === "main", "SMR-04 github.json 记下 branch=main");
  r = await req(P, "GET", "/v1/space/github-token", { token: ownerToken });
  check(r.status === 200 && r.json.configured === true && r.json.repo === REPO && r.text.indexOf(GOOD) < 0, "SMR-04 GET github-token 不回显令牌", r.text);
  r = await req(P, "GET", "/v1/space/github-token", { token: ADMIN });
  check(r.status === 200 && r.json.configured === true, "SMR-04 管理令牌可查配置", r.text);

  /* SMR-05 列表 */
  r = await req(P, "GET", "/v1/space/conversations", { token: memberToken });
  const list = (r.json && r.json.conversations) || [];
  check(r.status === 200 && r.json.ok === true && r.json.repo === REPO, "SMR-05 成员手机令牌读列表 200", r.text);
  check(list.length === 2, "SMR-05 只列出有事件的 2 条会话（非法目录名/空会话被忽略；两设备 ndjson 合并）", list.map((c) => c.id + ":" + c.message_count).join(","));
  check(list[0] && list[0].id === SID_A && list[0].title === "手机只读验收" && list[0].message_count === 3 && list[0].bot_id === "agent-bit", "SMR-05 排序：新会话在前；标题/条数/bot_id 正确（重复事件与重复消息去重、未知事件忽略）", JSON.stringify(list[0]));
  check(list[1] && list[1].id === SID_B && list[1].title === "旧一点的对话" && list[1].message_count === 1, "SMR-05 旧会话排后；非 .ndjson 文件被忽略", JSON.stringify(list[1]));
  check(list[0] && String(list[0].preview).indexOf("同毫秒") >= 0, "SMR-05 预览取最后一条消息", list[0] && list[0].preview);

  /* SMR-06 正文 */
  r = await req(P, "GET", "/v1/space/conversations/" + SID_A, { token: memberToken });
  const conv = r.json && r.json.conversation;
  check(r.status === 200 && conv && conv.id === SID_A && conv.messages.length === 3, "SMR-06 详情 200 且 3 条消息", r.text);
  check(conv && conv.messages[0].id === "m-a1" && conv.messages[0].role === "user" && conv.messages[1].id === "m-a2" && conv.messages[2].id === "m-a3", "SMR-06 同毫秒消息按 ord 保序", conv && conv.messages.map((m) => m.id).join(","));
  check(conv && conv.messages[0].text === T1 && conv.messages[1].text === T2, "SMR-06 正文原文还原（跨设备重复消息 id 先到者胜）");
  r = await req(P, "GET", "/v1/space/conversations/sess-unknown999", { token: memberToken });
  check(r.status === 404 && r.json.error === "session_not_found", "SMR-06 未知会话 404 session_not_found", r.text);
  r = await req(P, "GET", "/v1/space/conversations/..%2F..%2Fspace.json", { token: memberToken });
  check(r.status === 400 && r.json.error === "bad_session_id", "SMR-06 路径穿越 400 bad_session_id", r.text);
  r = await req(P, "GET", "/v1/space/conversations/Bad_Id!", { token: memberToken });
  check(r.status === 400 && r.json.error === "bad_session_id", "SMR-06 非法字符 id 400 bad_session_id", r.text);
  r = await req(P, "POST", "/v1/space/conversations", { token: memberToken, body: {} });
  check(r.status === 405, "SMR-06 POST 列表 405（只读）", r.status);
  r = await req(P, "GET", "/v1/space/conversations/" + SID_A, { token: ADMIN });
  check(r.status === 200 && r.json.conversation.id === SID_A, "SMR-06 管理令牌亦可读", r.status);

  /* SMR-07 只读 + 不落盘 */
  check(githubLog.length > 0 && githubLog.every((g) => g.method === "GET"), "SMR-07 GitHub 桩全程只有 GET（零写请求）", [...new Set(githubLog.map((g) => g.method))].join(","));
  const contentLeaks = walkFiles(dir).filter((f) => {
    const s = fs.readFileSync(f, "utf8");
    return s.indexOf(T1) >= 0 || s.indexOf(T2) >= 0 || s.indexOf(T3) >= 0 || s.indexOf("同毫秒的第三条") >= 0;
  });
  check(contentLeaks.length === 0, "SMR-07 控制面 dataDir 不落任何对话正文", contentLeaks.join(","));
  check(fs.readdirSync(dir).every((n) => !/session|event|conversation/i.test(n)), "SMR-07 dataDir 无会话/事件/对话缓存文件", fs.readdirSync(dir).join(","));
  check(walkFiles(dir).every((f) => !/\.(ndjson|jsonl)$/.test(f)), "SMR-07 dataDir 无 ndjson 事件转储");

  /* SMR-08 失效与不可达 */
  const ghBackup = fs.readFileSync(app.files.github, "utf8");
  const g = JSON.parse(ghBackup);
  fs.writeFileSync(app.files.github, JSON.stringify(Object.assign({}, g, { repo: "someone/other-repo" })));
  r = await req(P, "GET", "/v1/space/conversations", { token: memberToken });
  check(r.status === 409 && r.json.error === "github_not_configured", "SMR-08 仓库改绑后旧授权不生效 → 409", r.text);
  fs.writeFileSync(app.files.github, JSON.stringify(Object.assign({}, g, { token: "ghp_revoked_token" })));
  r = await req(P, "GET", "/v1/space/conversations", { token: memberToken });
  check(r.status === 409 && r.json.error === "github_token_invalid", "SMR-08 令牌失效 → 409 github_token_invalid", r.text);
  fs.writeFileSync(app.files.github, JSON.stringify(Object.assign({}, g, { token: GOOD })));
  githubMode = "down";
  r = await req(P, "GET", "/v1/space/conversations", { token: memberToken });
  check(r.status === 502 && r.json.error === "github_unreachable", "SMR-08 GitHub 不可达 → 502 github_unreachable", r.text);
  r = await req(P, "GET", "/v1/space/conversations/" + SID_A, { token: memberToken });
  check(r.status === 502 && r.json.error === "github_unreachable", "SMR-08 详情 GitHub 不可达 → 502", r.text);
  githubMode = "ok";
  r = await req(P, "GET", "/v1/space/conversations", { token: memberToken });
  check(r.status === 200 && r.json.conversations.length === 2, "SMR-08 恢复后列表仍可读（无坏缓存）", r.status);

  /* SMR-09 手机页契约 */
  const html = renderMobilePage();
  check(html.indexOf('localStorage') >= 0 && html.indexOf('"bitbot.mobile.session"') >= 0, "SMR-09 页内 localStorage 存登录态键");
  check(html.indexOf('"/v1/space/login"') >= 0 && html.indexOf('"/v1/space/redeem"') >= 0 && html.indexOf('"/v1/space/conversations"') >= 0, "SMR-09 页内走账号登录/加入码/会话接口");
  check(!/innerHTML\s*=/.test(html) && /textContent/.test(html), "SMR-09 不用 innerHTML 渲染用户数据（textContent 渲染防注入）");
  check(html.indexOf("github_not_configured") >= 0 && html.indexOf("优先") < 0 && html.indexOf("tmp/") < 0, "SMR-09 错误文案人话（含未开启手机读取提示，无路径/errcode 暴露）");
  check(/viewport/.test(html) && /max-width:640px/.test(html), "SMR-09 手机视口与单列布局");
  check(html.indexOf('id="who-bar"') >= 0 && html.indexOf('id="who-avatar"') >= 0 && html.indexOf('id="who-role"') >= 0 && html.indexOf("空间主人") >= 0 && html.indexOf("成员") >= 0, "SMR-09 登录后顶部显示账号身份条（头像首字/昵称/空间主人·成员），与桌面端一致");
  check(html.indexOf("用电脑上同一个账号登录") >= 0 && html.indexOf("设置 → 账号与同步") >= 0 && html.indexOf("设置 → 数据仓库") < 0, "SMR-09 登录说明与未授权提示对齐当前入口（账号与同步），不出现过期页签名");

  /* SMR-10 静态 */
  const srv = read("hosts/shared/cloud_control_server.js");
  check(srv.indexOf('require("./space_github_read")') >= 0 && srv.indexOf('require("./space_mobile_page")') >= 0, "SMR-10 控制面引入只读模块与手机页模块");
  check(srv.indexOf('p === "/m"') >= 0 && srv.indexOf('"/v1/space/github-token"') >= 0 && srv.indexOf('"/v1/space/conversations"') >= 0, "SMR-10 控制面路由在位");
  const rd = read("hosts/shared/space_github_read.js");
  check(rd.indexOf("method: \"GET\"") >= 0 && rd.indexOf("mergeEvents") >= 0 && rd.indexOf("fromEvents") >= 0, "SMR-10 只读模块只用 GET 且复用 mergeEvents/fromEvents");
  check(bridge && typeof bridge.fromEvents === "function" && layout && typeof layout.mergeEvents === "function", "SMR-10 复用既有纯模块（未另起炉灶）");
  /* SMR-11 线上 P0 回归：老数据 owner 缺 device_ids → 启动迁移回填 → owner 设备恢复 owner_only 权限 */
  {
    const dir2 = mkTmp();
    const app2 = mod.createControlServer({ dataDir: dir2, controlToken: ADMIN, port: 0, repo: REPO, githubApiBase: "http://127.0.0.1:" + stub.port });
    const c2 = app2.ensureBootstrap();
    const a2 = await app2.listen();
    const P2 = a2.port;
    let x = await req(P2, "POST", "/v1/space/bootstrap", { body: { code: c2, name: "老主人", password: PW, device_name: "老桌面" } });
    const legacyOwnerToken = x.json && x.json.token;
    const legacyDevId = x.json && x.json.device && x.json.device.id;
    /* 模拟第 233 轮的盘上形态：owner 行没有 device_ids 字段 */
    const ms = JSON.parse(fs.readFileSync(app2.files.members, "utf8"));
    delete ms.members.find((m) => m.role === "owner").device_ids;
    fs.writeFileSync(app2.files.members, JSON.stringify(ms));
    x = await req(P2, "GET", "/v1/space/github-token", { token: legacyOwnerToken });
    check(x.status === 403 && x.json.error === "owner_only", "SMR-11 复现：老数据 owner 设备被误判 403 owner_only", x.text);
    const mig = app2.migrateOwnerDeviceIds();
    check(mig && mig.ok === true && mig.migrated === true && mig.count === 1, "SMR-11 migrateOwnerDeviceIds 回填 1 台设备", JSON.stringify(mig));
    const ms2 = JSON.parse(fs.readFileSync(app2.files.members, "utf8"));
    check((ms2.members.find((m) => m.role === "owner").device_ids || []).join(",") === legacyDevId, "SMR-11 owner.device_ids 指向原 bootstrap 设备");
    x = await req(P2, "GET", "/v1/space/github-token", { token: legacyOwnerToken });
    check(x.status === 200 && x.json.configured === false, "SMR-11 迁移后 owner 设备可正常访问 owner_only 接口", x.text);
    const mig2 = app2.migrateOwnerDeviceIds();
    check(mig2 && mig2.migrated === false, "SMR-11 再次调用幂等（不重复改盘）", JSON.stringify(mig2));
    /* 新登录的 owner 设备照旧追加进 device_ids（既有逻辑回归） */
    x = await req(P2, "POST", "/v1/space/login", { body: { name: "老主人", password: PW, device_name: "第二台" } });
    const tok2 = x.json && x.json.token;
    x = await req(P2, "GET", "/v1/space/github-token", { token: tok2 });
    check(x.status === 200, "SMR-11 owner 新登录设备同样有 owner 权限", x.text);
    await app2.close();
    try { fs.rmSync(dir2, { recursive: true, force: true }); } catch (_) {}
  }

  const dep = read("deploy/control/README.md");
  check(dep.indexOf("space_github_read.js") >= 0 && dep.indexOf("space_mobile_page.js") >= 0, "SMR-10 部署说明列出新增文件（/m 手机只读页 + GitHub 只读代理）");
  const builtinOk = ["cloud_control_server.js", "space_github_read.js", "space_mobile_page.js"].every((f) => {
    const src = read("hosts/shared/" + f);
    const reqs = [...src.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
    return reqs.every((m) => m.startsWith("./") || m.startsWith("node:") || ["fs", "path", "http", "https", "crypto", "os", "url", "util", "events", "net", "stream"].includes(m));
  });
  check(builtinOk, "SMR-10 控制面与新增只读模块零第三方依赖（内置 fetch）");

  await app.close();
  stub.server.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  console.log("\n" + (fail === 0 ? "✓ SMR PASS" : "✗ SMR FAIL") + " — " + pass + " passed, " + fail + " failed");
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error("SMR crashed:", e && e.stack || e); process.exit(1); });
