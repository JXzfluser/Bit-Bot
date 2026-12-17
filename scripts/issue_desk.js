#!/usr/bin/env node
"use strict";

/**
 * 需求台：把 issue 闭环搬进产品界面（D-030）。
 *
 * 为什么不做成第二个 GitHub 客户端：用户要的是「在这个产品里，一句话提需求 →
 * 编排 → 开发 → 关单」，不是再去看一眼 GitHub。所以这一页只做四件事，
 * 四件事都直连 `scripts/issue_loop.js`（唯一写者），不另存一份状态：
 *
 *   1. 看：`gh issue list` 的真实状态（label → 阶段、角色），不缓存超过 2s；
 *   2. 提：一句话 + 正文 → 建 issue（带 req / bot:queued / 角色标签）；
 *   3. 领：认领某单（bot:planned → bot:building）；
 *   4. 关：交证据，服务端判，判不过就不关（判据在 issue_loop 里，这里不重写）。
 *
 * 热加载：页面每次 GET 都从磁盘重读，`/api/version` 给出 mtime+hash，
 * 前端发现变了就自己 reload。改 HTML 不用重启、不用构建。
 *
 * 边界：只绑 127.0.0.1；不 push、不开 PR；不碰 hosts/ 与 data/。
 *
 * 用法:
 *   node scripts/issue_desk.js [--port 7788] [--open]
 *   环境：BITBOT_GH_BIN（门禁用 mock）、BITBOT_DESK_HTML（换页面路径）
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const LOOP = path.join(REPO, "scripts/issue_loop.js");
const DEFAULT_HTML = path.join(REPO, "hosts", "web", "issue.html");
const CACHE_MS = 2000;

const STAGE_LABEL = {
  "bot:queued": { key: "queued", text: "待接" },
  "bot:planned": { key: "planned", text: "已分工" },
  "bot:building": { key: "building", text: "施工中" },
  "bot:needs-info": { key: "needs-info", text: "要你补一句" },
  "bot:done": { key: "done", text: "已关" },
};

function ghBin() { return process.env.BITBOT_GH_BIN || "gh"; }

function runGh(args) {
  const r = spawnSync(ghBin(), args, { cwd: REPO, encoding: "utf8", timeout: 60000 });
  return { code: r.status === null ? 1 : r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

/** 把 GitHub 的 issue 列表压成页面要的形状。纯函数，门禁直接调。 */
function shapeIssues(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list.map((it) => {
    const labels = (it.labels || []).map((l) => (typeof l === "string" ? l : l.name));
    const stageLabel = labels.find((l) => STAGE_LABEL[l]);
    const stage = stageLabel ? STAGE_LABEL[stageLabel].key : (String(it.state).toUpperCase() === "CLOSED" ? "done" : "queued");
    const text = stageLabel ? STAGE_LABEL[stageLabel].text : (stage === "done" ? "已关" : "待接");
    return {
      n: it.number,
      title: it.title,
      url: it.url || "",
      closed: String(it.state).toUpperCase() === "CLOSED",
      stage,
      stageText: text,
      roles: labels.filter((l) => l.startsWith("role/")).map((l) => l.slice(5)),
      body: (it.body || "").slice(0, 1200),
      updated: it.updatedAt || "",
    };
  }).sort((a, b) => (a.closed === b.closed ? b.n - a.n : (a.closed ? 1 : -1)));
}

function clipboardErrs(summary) {
  const counts = { queued: 0, planned: 0, building: 0, "needs-info": 0, done: 0 };
  for (const it of summary) counts[it.stage] = (counts[it.stage] || 0) + 1;
  return counts;
}

function readIssues() {
  const r = runGh(["issue", "list", "--state", "all", "--json", "number,title,state,body,labels,url,updatedAt", "--limit", "60"]);
  if (r.code !== 0) {
    const e = new Error(r.err || r.out || "gh issue list 失败");
    e.code = "gh_failed";
    throw e;
  }
  try { return shapeIssues(JSON.parse(r.out || "[]")); }
  catch (e) { const err = new Error("gh 返回不是 JSON：" + e.message); err.code = "gh_bad_json"; throw err; }
}

/**
 * 施工单 + 证据：巡检接单后落的那张单，和关单时留下的那份证据，都让人在页面上看得到。
 *
 * 为什么不是再存一份状态：施工单本来就是文件（`harness/reports/issue-queue/<n>.md`），
 * 证据本来就是 issue 里的一条评论（带 `<!-- bot:evidence issue=n -->`）。这里只读，不写。
 */
function workorderDir() {
  return process.env.BITBOT_WORKORDER_DIR || path.join(REPO, "harness", "reports", "issue-queue");
}

function workorderOf(n) {
  const file = path.join(workorderDir(), String(n) + ".md");
  try {
    const text = fs.readFileSync(file, "utf8");
    return { exists: true, path: path.relative(REPO, file), text, mtime: Math.round(fs.statSync(file).mtimeMs) };
  } catch (_) {
    return { exists: false, path: path.relative(REPO, file), text: "" };
  }
}

const EVIDENCE_MARK = /<!--\s*bot:evidence issue=(\d+)\s*-->/;

/** 从 issue 评论里捞最后一份证据（关单成功与否都贴，靠标题里的字判过的没）。 */
function evidenceOf(comments) {
  const list = Array.isArray(comments) ? comments : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const body = String((list[i] && list[i].body) || "");
    const m = EVIDENCE_MARK.exec(body);
    if (!m) continue;
    const line = (label) => {
      const hit = new RegExp("- " + label + "：(.+)").exec(body);
      return hit ? hit[1].trim() : "";
    };
    const gatesRaw = line("门禁");
    const gates = {};
    for (const part of gatesRaw.split("，").map((x) => x.trim()).filter(Boolean)) {
      const g = /^(\S+)\s+(\d+)\/(\d+)$/.exec(part);
      if (g) gates[g[1]] = { pass: Number(g[2]), fail: Number(g[3]) };
    }
    return {
      ok: /证据过关，关单/.test(body),
      commit: (line("commit") || "").replace(/`/g, ""),
      gates,
      evals: line("必查"),
      changed: (line("改动").match(/`[^`]+`/g) || []).map((x) => x.slice(1, -1)),
      artifacts: (line("产物").match(/`[^`]+`/g) || []).map((x) => x.slice(1, -1)),
      at: (list[i] && list[i].createdAt) || "",
      body,
    };
  }
  return null;
}

function packOf(n) {
  const r = runGh(["issue", "view", String(n), "--json", "number,title,state,labels,comments,url"]);
  if (r.code !== 0) {
    const e = new Error(r.err || r.out || "gh issue view 失败");
    e.code = "gh_failed";
    throw e;
  }
  const raw = JSON.parse(r.out || "{}");
  const labels = (raw.labels || []).map((l) => (typeof l === "string" ? l : l.name));
  return {
    n: Number(raw.number || n),
    title: raw.title || "",
    closed: String(raw.state).toUpperCase() === "CLOSED",
    stage: labels.find((l) => STAGE_LABEL[l]) ? STAGE_LABEL[labels.find((l) => STAGE_LABEL[l])].key : null,
    workorder: workorderOf(n),
    evidence: evidenceOf(raw.comments),
  };
}

/** 跑 issue_loop 的子命令，把 rc / stdout / stderr 原样交回页面（不替它编结果）。 */
function runLoop(args, input) {
  const r = spawnSync(process.execPath, [LOOP].concat(args), {
    cwd: REPO, encoding: "utf8", input, timeout: 180000,
    env: Object.assign({}, process.env),
  });
  return { rc: r.status === null ? 1 : r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

/**
 * 巡检：页面/运行时里那个「自动接单」的手，跑的是 issue_loop drain。
 *
 * 边界很重要：自动只到「认领 + 落施工单」，绝不自动关单。
 * 关单还是 close 那一套证据判定 —— 自己给自己发毕业证的事不做。
 */
let patrolState = { at: 0, rc: null, out: "", err: "", claimed: 0, round: "" };
let patrolTimer = null;

function patrolIntervalSec() {
  const raw = Number(process.env.BITBOT_ISSUE_PATROL_SEC || 180);
  return Number.isFinite(raw) && raw >= 30 ? Math.floor(raw) : 180;
}

function patrolLog(line) {
  const dir = process.env.BITBOT_PATROL_LOG_DIR;
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "issue-patrol.log"), line + "\n", "utf8");
  } catch (_) { /* 日志写不了不影响巡检本身 */ }
}

function runPatrol(round) {
  const tag = String(round || process.env.BITBOT_ROUND || "patrol");
  const r = runLoop(["drain", "--apply", "--round", tag]);
  const m = /已接单 (\d+) 张/.exec(r.out || "");
  patrolState = { at: Date.now(), rc: r.rc, out: r.out, err: r.err, claimed: m ? Number(m[1]) : 0, round: tag };
  patrolLog(new Date().toISOString() + " round=" + tag + " rc=" + r.rc + " claimed=" + patrolState.claimed + " " + (r.out || r.err || "").replace(/\n/g, " | "));
  return patrolState;
}

function startPatrol(opts) {
  const o = opts || {};
  if (process.env.BITBOT_ISSUE_PATROL === "0" || o.enabled === false) return null;
  if (patrolTimer) return patrolTimer;
  const sec = patrolIntervalSec();
  patrolTimer = setInterval(() => {
    try { runPatrol(o.round); } catch (e) { patrolLog("patrol crashed: " + e.message); }
  }, sec * 1000);
  if (patrolTimer.unref) patrolTimer.unref();
  return patrolTimer;
}

function stopPatrol() {
  if (patrolTimer) clearInterval(patrolTimer);
  patrolTimer = null;
}

function htmlInfo(file) {
  const p = file || process.env.BITBOT_DESK_HTML || DEFAULT_HTML;
  try {
    const buf = fs.readFileSync(p);
    return { ok: true, file: p, mtime: Math.round(fs.statSync(p).mtimeMs), hash: crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12), body: buf };
  } catch (e) {
    return { ok: false, file: p, error: e.message };
  }
}

function sendJson(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "content-length": body.length, "cache-control": "no-store" });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > (limit || 256 * 1024)) { reject(new Error("body_too_large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error("body_not_json")); }
    });
    req.on("error", reject);
  });
}

/** 只认本机：这个面板能建单、能关单，不该被局域网里的人碰到。 */
function localOnly(req) {
  const host = String(req.socket.remoteAddress || "");
  return host === "127.0.0.1" || host === "::1" || host === "::ffff:127.0.0.1";
}

/** 挂载前缀：挂在产品自己的 origin 下时（/issue-desk/），页面里的相对路径才对得上。 */
function stripMount(url, mount) {
  if (!mount) return url;
  const m = String(mount).replace(/\/$/, "");
  if (url === m) return "/";
  if (url.startsWith(m + "/")) return url.slice(m.length);
  return url;
}

/** 纯 handler：独立跑（createDesk）和挂进运行时（makeDeskHandler）共用同一份。 */
function makeDeskHandler(opts) {
  const o = opts || {};
  const htmlPath = o.htmlPath || DEFAULT_HTML;
  const mount = o.mount || "";
  let cache = { at: 0, data: null, counts: null };

  function issuesCached(force) {
    if (!force && cache.data && Date.now() - cache.at < CACHE_MS) return cache.data;
    const data = readIssues();
    cache = { at: Date.now(), data, counts: clipboardErrs(data) };
    return data;
  }

  const handler = async (req, res) => {
    const url = new URL(stripMount(req.url, mount), "http://127.0.0.1");
    const p = url.pathname;

    if (!localOnly(req)) return sendJson(res, 403, { ok: false, error: "local_only" });

    if (p === "/" || p === "/issue-desk") {
      const info = htmlInfo(htmlPath);
      if (!info.ok) return sendJson(res, 500, { ok: false, error: "page_missing", detail: info.error });
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-length": info.body.length,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      return res.end(req.method === "HEAD" ? undefined : info.body);
    }

    /* 前端靠它判「页面刚被改过」：mtime+hash 变一次就 reload 一次。 */
    if (p === "/api/version") {
      const info = htmlInfo(htmlPath);
      return sendJson(res, 200, { ok: info.ok, mtime: info.mtime || 0, hash: info.hash || "", file: info.file });
    }

    if (p === "/api/issues") {
      try {
        const data = issuesCached(url.searchParams.get("fresh") === "1");
        return sendJson(res, 200, { ok: true, issues: data, counts: clipboardErrs(data) });
      } catch (e) {
        return sendJson(res, 502, { ok: false, error: e.code || "gh_failed", detail: String(e.message || e) });
      }
    }

    if (p === "/api/open" && req.method === "POST") {
      let body;
      try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      const title = String(body.title || "").trim();
      if (!title) return sendJson(res, 400, { ok: false, error: "need_title" });
      const tmp = path.join(os.tmpdir(), "issue-desk-" + Date.now() + ".md");
      fs.writeFileSync(tmp, String(body.body || ""));
      const r = runLoop(["open", "--title", title, "--body-file", tmp]);
      try { fs.unlinkSync(tmp); } catch (_) { /* 清理失败不影响结果 */ }
      cache = { at: 0, data: null, counts: null };
      return sendJson(res, r.rc === 0 ? 200 : 502, { ok: r.rc === 0, rc: r.rc, out: r.out, err: r.err });
    }

    if (p === "/api/claim" && req.method === "POST") {
      let body;
      try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      const n = Number(body.n);
      if (!n) return sendJson(res, 400, { ok: false, error: "need_issue_number" });
      const r = runLoop(["claim", String(n), "--round", String(body.round || "desk"), "--apply"]);
      cache = { at: 0, data: null, counts: null };
      return sendJson(res, r.rc === 0 ? 200 : 409, { ok: r.rc === 0, rc: r.rc, out: r.out, err: r.err });
    }

    if (p === "/api/pack" && req.method === "GET") {
      const n = Number(url.searchParams.get("n"));
      if (!n) return sendJson(res, 400, { ok: false, error: "need_issue_number" });
      try {
        return sendJson(res, 200, { ok: true, pack: packOf(n) });
      } catch (e) {
        return sendJson(res, 502, { ok: false, error: e.code || "gh_failed", detail: String(e.message || e) });
      }
    }

    if (p === "/api/patrol" && req.method === "GET") {
      return sendJson(res, 200, { ok: true, state: patrolState, intervalSec: patrolIntervalSec(), enabled: Boolean(patrolTimer) });
    }

    if (p === "/api/patrol" && req.method === "POST") {
      const st = runPatrol((url.searchParams.get("round") || "desk"));
      cache = { at: 0, data: null, counts: null };
      return sendJson(res, st.rc === 0 ? 200 : 502, { ok: st.rc === 0, state: st });
    }

    if (p === "/api/close" && req.method === "POST") {
      let body;
      try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      const n = Number(body.n);
      if (!n) return sendJson(res, 400, { ok: false, error: "need_issue_number" });
      const ev = body.evidence;
      if (!ev || typeof ev !== "object") return sendJson(res, 400, { ok: false, error: "need_evidence" });
      const tmp = path.join(os.tmpdir(), "issue-ev-" + n + "-" + Date.now() + ".json");
      fs.writeFileSync(tmp, JSON.stringify(ev, null, 2));
      const r = runLoop(["close", String(n), "--evidence", tmp]);
      try { fs.unlinkSync(tmp); } catch (_) { /* 同上 */ }
      cache = { at: 0, data: null, counts: null };
      // rc=2 是「证据不全，单不关」——不是服务器故障，不能说成 500。
      return sendJson(res, r.rc === 0 ? 200 : (r.rc === 2 ? 409 : 502), { ok: r.rc === 0, rc: r.rc, out: r.out, err: r.err });
    }

    return sendJson(res, 404, { ok: false, error: "not_found", path: p });
  };

  return { handler, issuesCached, htmlPath };
}

function createDesk(opts) {
  const o = opts || {};
  const built = makeDeskHandler(o);
  const server = http.createServer(built.handler);
  if (o.patrol !== false) startPatrol({ round: o.round });
  return { server, handler: built.handler, issuesCached: built.issuesCached, htmlPath: built.htmlPath, stopPatrol };
}

function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--")) {
      const k = argv[i].slice(2);
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) args[k] = true;
      else { args[k] = v; i += 1; }
    }
  }
  const port = Number(args.port || 7788);
  const desk = createDesk({});
  desk.server.listen(port, "127.0.0.1", () => {
    const addr = desk.server.address();
    process.stdout.write("需求台 http://127.0.0.1:" + addr.port + "  （改 hosts/web/issue.html 会自动刷新，不用重启）\n");
    if (args.open) {
      const url = "http://127.0.0.1:" + addr.port;
      spawnSync("open", [url], { stdio: "ignore" });
    }
  });
  desk.server.on("error", (e) => { process.stderr.write("需求台起不来：" + e.message + "\n"); process.exit(1); });
}

module.exports = { shapeIssues, clipboardErrs, createDesk, makeDeskHandler, readIssues, htmlInfo, localOnly, stripMount, runPatrol, startPatrol, stopPatrol, patrolIntervalSec, workorderOf, evidenceOf, packOf, workorderDir };

if (require.main === module) main(process.argv.slice(2));
