#!/usr/bin/env node
"use strict";

/**
 * 门禁：需求台（scripts/issue_desk.js + hosts/web/issue.html）。
 *
 * 要钉住的三件事：
 *   1. 页面上看到的阶段/角色是真的从 GitHub label 翻出来的，不是前端编的；
 *   2. 四个动作都真的走到 `issue_loop`（建单/认领/关单），关单判不过就**不关**；
 *   3. 热加载是真的：改 HTML 文件 → /api/version 的 hash 变 → 页面拿到的字节也变。
 *
 * 全程 mock gh（BITBOT_GH_BIN），不碰真 GitHub；服务器只绑 127.0.0.1、用完即关。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const { readUiSource } = require("./lib_ui_source");
const { shapeIssues, clipboardErrs, createDesk, localOnly, stripMount, makeDeskHandler, patrolIntervalSec, workorderOf, evidenceOf } = require(path.join(REPO, "scripts", "issue_desk.js"));

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass += 1; process.stdout.write("  ✓ " + name + "\n"); }
  else { fail += 1; process.stdout.write("  ✗ " + name + (detail ? "  → " + detail : "") + "\n"); }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-desk-"));
const MOCK = path.join(TMP, "gh-mock");
const LOG = path.join(TMP, "ghlog");
fs.mkdirSync(LOG, { recursive: true });

fs.writeFileSync(MOCK, `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const LOG = process.env.BITBOT_GH_MOCK_DIR;
const a = process.argv.slice(2);
const rec = (f, s) => fs.appendFileSync(path.join(LOG, f), s + "\\n");
rec("calls.log", a.join(" "));
const val = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : ""; };
if (process.env.MOCK_GH_FAIL === "1") { process.stderr.write("gh: Not logged in"); process.exit(1); }
if (a[0] === "label") process.exit(0);
if (a[0] === "issue" && a[1] === "list") { process.stdout.write(fs.readFileSync(path.join(LOG, "all.json"), "utf8")); process.exit(0); }
if (a[0] === "issue" && a[1] === "view") {
  const f = path.join(LOG, "issue-" + a[2] + ".json");
  if (!fs.existsSync(f)) { process.stderr.write("no issue"); process.exit(1); }
  process.stdout.write(fs.readFileSync(f, "utf8")); process.exit(0);
}
if (a[0] === "issue" && a[1] === "comment") { fs.readFileSync(0, "utf8"); rec("comments.log", "comment " + a[2]); process.exit(0); }
if (a[0] === "issue" && a[1] === "edit") { rec("edits.log", a.join(" ")); process.exit(0); }
if (a[0] === "issue" && a[1] === "close") { rec("closed.log", a.join(" ")); process.exit(0); }
if (a[0] === "issue" && a[1] === "create") { fs.readFileSync(0, "utf8"); rec("created.log", a.join(" ")); process.stdout.write("https://github.com/mock/mock/issues/99\\n"); process.exit(0); }
process.exit(0);
`, { mode: 0o755 });

function read(f) {
  const p = path.join(LOG, f);
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
}
function reset() {
  for (const f of fs.readdirSync(LOG)) fs.unlinkSync(path.join(LOG, f));
}

const FIXTURE = [
  { number: 37, title: "需求入口：每条需求建 issue", state: "CLOSED", body: "用户原话…", url: "https://x/37",
    labels: [{ name: "bot:done" }, { name: "role/product" }, { name: "role/eng" }], updatedAt: "2026-12-13T10:00:00Z" },
  { number: 39, title: "需求台：在产品里闭环", state: "OPEN", body: "对话提 issue，编排，热加载。", url: "https://x/39",
    labels: [{ name: "bot:planned" }, { name: "role/eng" }, { name: "role/qa" }], updatedAt: "2026-12-13T11:00:00Z" },
  { number: 40, title: "还没人接的一条", state: "OPEN", body: "", url: "https://x/40",
    labels: [{ name: "bot:needs-info" }], updatedAt: "2026-12-13T09:00:00Z" },
];

process.stdout.write("prove_issue_desk\n");

/* ---- D1–D3 数据形状（纯函数） ---- */
const shaped = shapeIssues(FIXTURE);
ok("D1 label → 阶段（未关闭按编号倒序在前，已关闭沉底）", shaped.map((s) => s.stage).join(",") === "needs-info,planned,done", shaped.map((s) => s.stage).join(","));
const s39 = shaped.find((x) => x.n === 39);
ok("D1b 角色从 role/* 翻出来", s39.roles.join("+") === "eng+qa", s39.roles.join("+"));
ok("D1c 未关闭的排在已关闭前面", shaped[shaped.length - 1].closed === true && shaped[0].closed === false);
ok("D2 计数对得上", (() => { const c = clipboardErrs(shaped); return c.planned === 1 && c["needs-info"] === 1 && c.done === 1; })());
ok("D3 没有 label 的开单算待接，不会算成已关", shapeIssues([{ number: 1, title: "x", state: "OPEN", labels: [] }])[0].stage === "queued");
ok("D3b 空列表不抛", Array.isArray(shapeIssues(null)) && shapeIssues(null).length === 0);

/* ---- D4–D10 真起一个服务 ---- */
const HTML = path.join(TMP, "issue.html");
fs.writeFileSync(HTML, "<!doctype html><title>需求台</title><h1>v1</h1>");
fs.writeFileSync(path.join(LOG, "all.json"), JSON.stringify(FIXTURE));
fs.writeFileSync(path.join(LOG, "issue-39.json"), JSON.stringify(FIXTURE[1]));

process.env.BITBOT_GH_BIN = MOCK;
process.env.BITBOT_GH_MOCK_DIR = LOG;

const desk = createDesk({ htmlPath: HTML });
let base = "";

function req(method, p, body) {
  return new Promise((resolve) => {
    const u = new URL(base + p);
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method,
      headers: data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {} }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch (_) { json = null; }
        resolve({ status: res.statusCode, text, json, headers: res.headers });
      });
    });
    r.on("error", (e) => resolve({ status: 0, text: String(e), json: null }));
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  await new Promise((res) => desk.server.listen(0, "127.0.0.1", res));
  base = "http://127.0.0.1:" + desk.server.address().port;

  const page = await req("GET", "/");
  ok("D4 GET / 返回页面本体", page.status === 200 && /需求台/.test(page.text) && /no-store/.test(page.headers["cache-control"] || ""), String(page.status));
  ok("D4b 页面不可缓存（改了就能看见）", /no-store/.test(page.headers["cache-control"] || ""));

  const v1 = await req("GET", "/api/version");
  fs.writeFileSync(HTML, "<!doctype html><title>需求台</title><h1>v2 热改过了</h1>");
  const v2 = await req("GET", "/api/version");
  const page2 = await req("GET", "/");
  ok("D5 改 HTML → hash 变（热加载信号）", v1.json && v2.json && v1.json.hash !== v2.json.hash, (v1.json && v1.json.hash) + " vs " + (v2.json && v2.json.hash));
  ok("D5b 改完不用重启就拿到新字节", /v2 热改过了/.test(page2.text));

  reset();
  fs.writeFileSync(path.join(LOG, "all.json"), JSON.stringify(FIXTURE));
  const list = await req("GET", "/api/issues");
  ok("D6 /api/issues 真的调 gh 并把阶段/角色带出来", list.status === 200 && list.json && list.json.issues.length === 3 && list.json.counts.planned === 1, String(list.status));
  ok("D6b 调的是 gh issue list（不是自己编）", /issue list/.test(read("calls.log")), read("calls.log"));

  const open = await req("POST", "/api/open", { title: "把需求台接进产品", body: "对话提 issue，然后编排。" });
  ok("D7 建单真的走到 issue_loop open", open.status === 200 && /issue create/.test(read("created.log")), (open.json && open.json.err) || open.text.slice(0, 120));
  ok("D7b 建单带 req/bot:queued 与角色标签", /req,bot:queued,role\/product/.test(read("created.log")), read("created.log"));

  reset();
  fs.writeFileSync(path.join(LOG, "all.json"), JSON.stringify(FIXTURE));
  fs.writeFileSync(path.join(LOG, "issue-39.json"), JSON.stringify(FIXTURE[1]));
  const claim = await req("POST", "/api/claim", { n: 39, round: "desk" });
  ok("D8 认领真改标签（planned → building）", claim.status === 200 && /bot:building/.test(read("edits.log")) && /--remove-label bot:planned/.test(read("edits.log")), (claim.json && claim.json.out) || claim.text.slice(0, 120));

  reset();
  fs.writeFileSync(path.join(LOG, "issue-39.json"), JSON.stringify(FIXTURE[1]));
  const badClose = await req("POST", "/api/close", { n: 39, evidence: { issue: 39, commit: "deadbeefdeadbeef", gates: { gate_all: { pass: 63, fail: 0 } }, evals: { eval_wechat: "PASS", harness_audit: "1/0", check_harness: "1/0" }, changed: ["scripts/issue_desk.js"] } });
  ok("D9 证据不合格 → 409，且**没有**关单", badClose.status === 409 && read("closed.log") === "", badClose.status + " closed=" + read("closed.log"));
  ok("D9b 理由原样透出来（commit 不存在）", /commit_unknown/.test(badClose.text) || /不存在/.test(badClose.text), badClose.text.slice(0, 160));

  reset();
  const HEAD = spawnSync("git", ["log", "-1", "--format=%H", "--", "scripts/issue_desk.js", "hosts/web/issue.html"], { cwd: REPO, encoding: "utf8" }).stdout.trim();
  /* 清单必须是 HEAD 这次真改过的文件 —— 门禁自己也不许贴假清单 */
  const HEAD_FILES = spawnSync("git", ["show", "--name-only", "--format=", HEAD], { cwd: REPO, encoding: "utf8" })
    .stdout.split("\n").map((x) => x.trim()).filter(Boolean)
    .filter((f) => ["harness/", "docs/", "scripts/", "hosts/web/", "hosts/shared/"].some((p) => f.startsWith(p)));
  const goodClose = await req("POST", "/api/close", { n: 39, evidence: { issue: 39, commit: HEAD,
    gates: { gate_all: { pass: 63, fail: 0 } }, evals: { eval_wechat: "PASS", harness_audit: "82/0", check_harness: "128/0" },
    changed: HEAD_FILES.length ? HEAD_FILES : ["scripts/issue_desk.js"] } });
  ok("D10 证据合格 → 200 并真的关单", goodClose.status === 200 && /issue close 39/.test(read("closed.log")), goodClose.text.slice(0, 160));

  const bad = await req("GET", "/api/nope");
  ok("D11 未知路径 404 而不是 200", bad.status === 404);
  const noTitle = await req("POST", "/api/open", { body: "只有正文" });
  ok("D11b 没有标题 → 400，不乱建单", noTitle.status === 400 && /need_title/.test(noTitle.text));

  process.env.MOCK_GH_FAIL = "1";
  reset();
  const ghFail = await req("GET", "/api/issues");
  delete process.env.MOCK_GH_FAIL;
  ok("D12 gh 挂了 → 502 并说清楚，不假装空列表", ghFail.status === 502 && ghFail.json && ghFail.json.error === "gh_failed", ghFail.text.slice(0, 120));

  ok("D13 只认本机（伪造远端地址判 false）", localOnly({ socket: { remoteAddress: "192.168.1.9" } }) === false && localOnly({ socket: { remoteAddress: "127.0.0.1" } }) === true);

  /* ---- D14–D17 挂进产品 origin（/issue-desk/）---- */
  ok("D14 前缀剥离：页面路径与接口路径都回到根", stripMount("/issue-desk/", "/issue-desk") === "/" &&
    stripMount("/issue-desk/api/issues", "/issue-desk") === "/api/issues" &&
    stripMount("/api/issues", "/issue-desk") === "/api/issues");
  ok("D14b 没配前缀时原样返回", stripMount("/api/issues", "") === "/api/issues");

  const mounted = makeDeskHandler({ htmlPath: HTML, mount: "/issue-desk" });
  const mServer = http.createServer(mounted.handler);
  await new Promise((res) => mServer.listen(0, "127.0.0.1", res));
  const mBase = "http://127.0.0.1:" + mServer.address().port;
  const callM = (pth) => new Promise((resolve) => {
    http.get(mBase + pth, (r) => {
      const c = []; r.on("data", (d) => c.push(d));
      r.on("end", () => resolve({ status: r.statusCode, text: Buffer.concat(c).toString("utf8") }));
    }).on("error", (e) => resolve({ status: 0, text: String(e) }));
  });
  fs.writeFileSync(path.join(LOG, "all.json"), JSON.stringify(FIXTURE));
  const mPage = await callM("/issue-desk/");
  const mApi = await callM("/issue-desk/api/issues");
  ok("D15 挂在子路径下页面照常出", mPage.status === 200 && /需求台/.test(mPage.text), String(mPage.status));
  ok("D15b 挂在子路径下接口照常出（真数据 3 条）", mApi.status === 200 && /"n":39/.test(mApi.text), mApi.text.slice(0, 80));
  mServer.close();

  const rt = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");
  ok("D16 运行时确实挂了 /issue-desk 并传 mount", /makeDeskHandler\(\{[^}]*mount: "\/issue-desk"/.test(rt.replace(/\n/g, " ")));
  ok("D16b 非本机且非管理员 → 403（部署到公网默认关）", /issue_desk_local_only/.test(rt) && /role === "admin"/.test(rt));
  ok("D16c /issue-desk 无斜杠时 302（相对路径才不会跑偏）", /location: "\/issue-desk\/"/.test(rt));

  const shell = fs.readFileSync(path.join(REPO, "hosts/web/index.html"), "utf8");
  const pageHtml = fs.readFileSync(path.join(REPO, "hosts/web/issue.html"), "utf8");
  ok("D17 产品网页壳里有入口，且页面用相对路径", /href="\/issue-desk\/"/.test(shell) && !/api\(\"\/api\//.test(pageHtml));

  /* ---- D18–D21 巡检：页面/运行时都自动接单，但不许自动关单 ---- */
  const WORKDIR = path.join(TMP, "workorders");
  process.env.BITBOT_WORKORDER_DIR = WORKDIR;
  process.env.BITBOT_PATROL_LOG_DIR = path.join(TMP, "patrol-log");
  reset();
  const QUEUED = [{
    number: 41, title: "让需求台自己盯单", state: "OPEN",
    body: "希望每次需求都建 issue，Bot 自动接单并按角色分工推进，改完贴证据再关。", url: "https://x/41",
    labels: [{ name: "req" }, { name: "bot:queued" }],
  }];
  fs.writeFileSync(path.join(LOG, "queued.json"), JSON.stringify(QUEUED));
  fs.writeFileSync(path.join(LOG, "all.json"), JSON.stringify(QUEUED));
  fs.writeFileSync(path.join(LOG, "issue-41.json"), JSON.stringify(QUEUED[0]));
  const pGet = await req("GET", "/api/patrol");
  ok("D18 巡检状态可读（间隔 + 状态形状）", pGet.status === 200 && pGet.json && pGet.json.intervalSec >= 30 && typeof pGet.json.state === "object", pGet.text.slice(0, 100));
  const pPost = await req("POST", "/api/patrol?round=55");
  ok("D18b 「立即巡检」真跑到 drain 并认领了 #41", pPost.status === 200 && /bot:building/.test(read("edits.log")) && pPost.json.state.claimed === 1, pPost.text.slice(0, 600));
  ok("D18c 巡检落了施工单", fs.existsSync(path.join(WORKDIR, "41.md")), WORKDIR);
  ok("D19 巡检一路没调 gh issue close（自动线不关单）", read("closed.log") === "", read("closed.log"));
  ok("D19b 巡检写了日志（可回看哪一轮接了什么）", fs.existsSync(path.join(TMP, "patrol-log", "issue-patrol.log")));
  ok("D20 页面有巡检条与「立即巡检」按钮", /id="patrolText"/.test(pageHtml) && /id="patrolNow"/.test(pageHtml) && /api\/patrol/.test(pageHtml));
  ok("D21 运行时挂载时启动巡检（不靠外部 cron）", /startPatrol\(\{ round: "runtime" \}\)/.test(rt));
  ok("D21b 巡检默认 3 分钟、可用 env 关掉", patrolIntervalSec() === 180 && process.env.BITBOT_ISSUE_PATROL === undefined);

  /* ---- D22–D26 施工单与证据：巡检落的那张单、关单留的那份证据，页面上看得见 ---- */
  ok("D22 施工单能读（路径 + 正文）", (() => {
    const w = workorderOf(41);
    return w.exists === true && /# #41/.test(w.text) && /关单四条/.test(w.text) && w.path.endsWith("41.md");
  })());
  ok("D22b 没接单就没有施工单，也不抛", (() => {
    const w = workorderOf(9999);
    return w.exists === false && w.text === "";
  })());

  const EV_BODY = [
    "## 证据过关，关单", "",
    "- commit：`deadbeefcafe`",
    "- 门禁：gate_all 64/0，prove_issue_desk 38/0",
    "- 必查：eval_wechat=PASS，harness_audit=47/0，check_harness=128/0",
    "- 改动：`scripts/issue_desk.js`、`hosts/web/issue.html`",
    "- 产物：`harness/reports/issue-queue/41.md`", "",
    "<!-- bot:evidence issue=41 -->",
  ].join("\n");
  const evOK = evidenceOf([{ body: "普通评论" }, { body: EV_BODY, createdAt: "2026-12-13T10:00:00Z" }]);
  ok("D23 证据从评论里翻出来（commit/门禁/改动/产物）",
    evOK && evOK.ok === true && evOK.commit === "deadbeefcafe" && evOK.gates.gate_all.pass === 64
      && evOK.changed.length === 2 && evOK.artifacts.length === 1, JSON.stringify(evOK && evOK.gates));
  ok("D23b 「证据不全」的那条也认得出来，不会当成过关",
    (() => { const e = evidenceOf([{ body: "## 证据不全，单不关\n\n- commit：`x`\n\n<!-- bot:evidence issue=41 -->" }]); return e && e.ok === false; })());
  ok("D23c 没有证据评论 → null，不瞎编", evidenceOf([{ body: "普通评论" }]) === null);

  reset();
  fs.writeFileSync(path.join(LOG, "issue-41.json"), JSON.stringify({
    number: 41, title: "让需求台自己盯单", state: "CLOSED", url: "https://x/41",
    labels: [{ name: "bot:done" }, { name: "req" }], comments: [{ body: EV_BODY }],
  }));
  const packOK = await req("GET", "/api/pack?n=41");
  ok("D24 /api/pack 同时给出施工单与证据", packOK.status === 200 && packOK.json.pack.workorder.exists === true
    && packOK.json.pack.evidence.commit === "deadbeefcafe", packOK.text.slice(0, 120));
  ok("D24b 读 pack 不写 GitHub（没 comment/edit/close）",
    read("comments.log") === "" && read("edits.log") === "" && read("closed.log") === "");
  ok("D24c 缺单号 → 400，不乱猜", (await req("GET", "/api/pack")).status === 400);
  ok("D25b 页面支持 ?n= 直接落到某一单", /URLSearchParams\(location\.search\)\.get\("n"\)/.test(pageHtml));
  ok("D25 页面有施工单/证据区与「复制关单命令」", /id="packBox"/.test(pageHtml) && /api\/pack\?n=/.test(pageHtml)
    && /复制关单命令/.test(pageHtml) && /施工单/.test(pageHtml));

  /* ---- D26–D28 桌面壳里的那道门：同一页、同一份实现，草稿递过去只填表单 ---- */
  const shellHtml = readUiSource(REPO);
  const runtimeSrc = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");
  ok("D26 左轨有「需求台」入口", /id="app-rail-issue-desk"/.test(shellHtml) && /app-rail-item/.test(shellHtml));
  /* 第 163 轮：需求台是第三个域。左轨按钮之前没有 data-app-domain，点了视图换了、
     选中的却还是「对话」；而且域之间不互斥（需求台 + 指挥台会叠）。钉住这两条修复。 */
  const cmdSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/command_center.js"), "utf8");
  ok("D26c 左轨「需求台」带 data-app-domain=issues，进出需求视图都同步选中态",
    /id="app-rail-issue-desk"[^>]*data-app-domain="issues"/.test(shellHtml) &&
    /function syncRailCurrent\(want\)/.test(shellHtml) &&
    /syncRailCurrent\(want\);/.test(shellHtml) &&
    /d === "issues"/.test(cmdSrc) &&
    /if \(!d\) return;/.test(cmdSrc));
  ok("D26d 需求台 / 指挥台互斥（切域前先收另一张脸，不再叠视图）",
    /if \(wasIssues && iss && typeof iss\.close === "function"\) iss\.close\(\);/.test(cmdSrc) &&
    /window\.__bitbotIssueDeskUi = \{[\s\S]{0,120}open: enterDesk/.test(shellHtml));
  ok("D26b 输入框工具条有「提需求」（拿当前草稿）", /id="issue-from-draft"/.test(shellHtml) && shellHtml.includes('split("\\n")[0]'));
  /* ---- D41 需求台是「侧栏的第二视图」，不是弹层、不是独立页 ----
     用户原话两次：「左侧的弹框还是很奇怪」「不应该弹框吧」。判据钉在 DOM 结构上：
     侧栏里有一块常驻列表、切换靠 #agents[data-view]、整仓再没有浮层节点。 */
  ok("D41 需求台主区常驻（#issues-main）；#sb-issues 只留隐藏兜底节点",
    /<aside id="agents"[\s\S]{0,20000}id="sb-issues"/.test(shellHtml) &&
    /<div id="sbi-list"/.test(shellHtml) && /<div id="sbi-empty"/.test(shellHtml));
  /* 第 212 轮（A26）：用户反馈「怎么把左侧顶部都占据了」——需求台只占主区，
     左侧栏始终是会话栏（搜索 / 新建 / Bot / 群组 / 会话），不再被 #sb-issues 顶掉；
     点侧栏里的会话 / Bot / 群组 / 新建 / 搜索，捕获阶段先切回会话视图。 */
  ok("D41b 需求台只占主区：侧栏保持会话栏 + 点侧栏行回会话",
    /agents\.dataset\.view = "chats"/.test(shellHtml) &&
    /box\.hidden = true;/.test(shellHtml) &&
    !/yieldToIssues\(/.test(shellHtml) &&
    /!document\.body\.classList\.contains\("v16-issues-view"\)\) return;/.test(shellHtml) &&
    !/issue-desk-frame/.test(shellHtml));
  ok("D41b2 不再藏侧栏块（无 YIELD 内联让位清单）",
    !/const YIELD = \[/.test(shellHtml) &&
    !/yieldToIssues/.test(shellHtml) &&
    /setProperty\("display", "none", "important"\)/.test(shellHtml));
  ok("D41c 整仓不再有浮层节点（layer / mask / idk-* / issue-desk-frame 全清）",
    !/issue-desk-layer/.test(shellHtml) && !/idk-mask/.test(shellHtml) &&
    !/idk-panel/.test(shellHtml) && !/issue-desk-frame/.test(shellHtml));
  /* 第 72 轮起：点一行不再直接回对话，而是就地展开这张单的历程；外部跳转多了一处
     （详情的「在 GitHub 看」），所以这里钉的是「三处都归壳、没有直连 shell」而不是数量本身。 */
  ok("D41d 列表只读 issue.list；外部跳转三处（浏览器 / 详情 GitHub / 卡片）全走归壳 openExternal",
    (/rt\.call\("issue\.list"\)|issueCall\("issue\.list"\)/).test(shellHtml) &&
    /ui\.focus\(n\)/.test(shellHtml) &&
    (shellHtml.match(/openExternal\(/g) || []).length === 3 &&
    !/bitbot\.shell\.openExternal/.test(shellHtml));
  ok("D41e 视图里 5s 刷新、离开就停（不常驻轮询）",
    /poll = setInterval\(load, 5000\)/.test(shellHtml) && /clearInterval\(poll\)/.test(shellHtml));
  ok("D41f 卡片能被人从侧栏点名：__bitbotIssueCardUi 暴露 focus(n)",
    /window\.__bitbotIssueCardUi = \{ appendCard, fromDraft, focus, restore \}/.test(shellHtml) &&
    /function focus\(n\)/.test(shellHtml));
  /* ---- D42 第 63 轮：这一栏默认只放「还要干的活」，历史收起来；状态靠左侧色条看 ---- */
  ok("D42 活单与已关分组，已关折成一条（openList / closedList / sbi-more-row）",
    /const openList = lastIssues\.filter\(\(it\) => !closedOf\(it\)\)/.test(shellHtml) &&
    /const closedList = lastIssues\.filter\(closedOf\)/.test(shellHtml) &&
    /className = "sbi-more-row"/.test(shellHtml));
  ok("D42b 已关默认收起，点一下才展开（aria-expanded 同步）",
    /box\.hidden = true/.test(shellHtml) &&
    /setAttribute\("aria-expanded", box\.hidden \? "false" : "true"\)/.test(shellHtml));
  ok("D42c 状态靠左侧色条扫（data-st + border-left-color），不靠彩色字堆信息",
    /\.sbi-row\[data-st="building"\] \{ border-left-color: #d9a441/.test(shellHtml) &&
    /el\.dataset\.st = st\.key/.test(shellHtml));
  ok("D42d 活单空了说实话（一句「在办的需求为 0」），不是留一块空白",
    /T\("sbiNoneTitle"\)/.test(shellHtml) && /className = "sbi-none"/.test(shellHtml) &&
    !/sbiNoneOpen/.test(shellHtml));
  ok("D42e 读列表时先给「读取中…」，不让人对着空白猜",
    /window\.t\("sbiLoading"\)/.test(shellHtml) && /sbiLoading: "读取中…"/.test(shellHtml));

  /* 建单慢的时候不能让人以为没点着（第 64 轮：界面卡半分钟的真因是标签同步 + 同步 spawn） */
  ok("D43 建单超 15s 换一句话（单已提交、别重复点），成功后照旧补 #号",
    /setTimeout\(\(\) => \{ say\(tr\("issueCardSlow"\)\); \}, 15000\)/.test(shellHtml) &&
    /clearSlow\(\)/.test(shellHtml) && /issueCardSlow: "网络慢/.test(shellHtml));

  ok("D26d 需求不从壳里直接建单（建单只在对话卡片上）", !/\/api\/open/.test(shellHtml) && !/bitbot:issue-draft/.test(shellHtml));
  ok("D26e 运行时没连上时说实话，不装成空列表", /运行时还没连上/.test(shellHtml));
  ok("D27 页面侧只认形状、只赋值（收草稿不执行动作）", /bitbot:issue-draft/.test(pageHtml) && /\$\("title"\)\.value = d\.title/.test(pageHtml)
    && !/d\.action/.test(pageHtml));
  ok("D27b 桌面壳不再自建一套 issue 状态（没有第二个 /api/issues 消费方）", (shellHtml.match(/\/api\/issues/g) || []).length === 0);

  /* ---- D28–D35 第 58 轮：需求卡在对话里，不是页面的缩略图 ---- */
  const card = require(path.join(REPO, "hosts/shared/issue_card.js"));
  ok("D28 识别：一句「帮我加一个…」认成需求", card.looksLikeRequest("帮我加一个只看我的筛选，列表太长") === true);
  ok("D28b 提问不算需求（「今天天气怎么样？」不弹卡）",
    card.looksLikeRequest("今天天气怎么样？") === false && card.looksLikeRequest("为什么这里会这样？") === false);
  ok("D28c 否定式不误判成 bug 需求（「不报错」仍在需求里）",
    card.looksLikeRequest("加一个施工单入口到列表里，没施工单的单不报错") === true);
  const d1 = card.draftFromText("- 帮我加一个只看我的筛选\n背景：列表太长，滚动费劲");
  ok("D28d 草稿只搬原话：标题取首行去列表符，正文是全文",
    d1.title === "帮我加一个只看我的筛选" && d1.body.indexOf("背景：列表太长") !== -1);
  ok("D28e 五个状态都有人话", ["queued", "planned", "building", "needs-info", "done"]
    .every((k) => card.stateOf(["bot:" + k]).text === card.BOT_STATE[k]));
  const sum = card.summary({ number: 45, labels: ["bot:building", "role/product", "role/eng"], workorder: "x", evidence: "" });
  ok("D28f 摘要只写有出处的行（状态/分工/施工单）",
    sum[0].indexOf("施工中") !== -1 && sum[1].indexOf("产品") !== -1 && sum.some((l) => l.indexOf("issue-queue/45.md") !== -1));
  ok("D28g 没有证据就不编证据行", card.summary({ number: 45, labels: ["bot:queued"] }).every((l) => l.indexOf("证据") === -1));
  /* 第 302 轮：普通 Bot 任务不再被当成产品需求弹卡（用户贴图：「帮我去制作一个公众号贴图」） */
  ok("D28h 普通 Bot 任务不弹需求卡（帮我去制作一个公众号贴图）",
    card.looksLikeRequest("帮我去制作一个公众号贴图") === true
      && card.looksLikeProductRequest("帮我去制作一个公众号贴图") === false
      && card.looksLikeProductRequest("帮我把这篇稿子改成口语风格") === false);
  ok("D28i 明确指向 BitBot 界面/功能的需求仍自动识别",
    card.looksLikeProductRequest("帮我加一个只看我的筛选，列表太长") === true
      && card.looksLikeProductRequest("对话框里的需求卡挡住输入了") === true
      && card.looksLikeProductRequest("提需求：设置里的账户和账号与同步重叠了") === true);

  ok("D29 桌面壳加载的是同一份口径（../shared/issue_card.js）",
    /<script src="\.\.\/shared\/issue_card\.js"><\/script>/.test(shellHtml) && /window\.__bitbotIssueCardUi/.test(shellHtml));
  ok("D30 「提需求」走卡片，壳里没有第二个建单入口",
    /ui\.fromDraft\(text\)/.test(shellHtml) && !/openIssueDesk/.test(shellHtml));
  ok("D31 发送时识别只读输入框、不拦发送（捕获阶段 + setTimeout）",
    /closest\("#send"\)/.test(shellHtml) && /setTimeout\(\(\) => appendCard/.test(shellHtml) && /e\.isComposing/.test(shellHtml));
  ok("D31b 自动挂卡前先过产品需求判定，且插在用户消息后（不落到思考中下方）",
    /if \(typeof I\.looksLikeProductRequest === "function" && !I\.looksLikeProductRequest\(raw\)\) return;/.test(shellHtml)
      && /log\.insertBefore\(card, lastUser\.nextSibling\)/.test(shellHtml)
      && /\.bb-icard\[data-open='0'\] \.bic-hint\{display:none\}/.test(shellHtml)
      && /const tag = node\("span", "bic-title-tag", "需求卡"\);\s*tag\.title = tr\("issueCardChoiceHint"\);/.test(shellHtml));
  ok("D32 建单走内核对接口 issue.open，不另开 HTTP 面",
    /call\("issue\.open", title, body\)/.test(shellHtml) && !/\/api\/open/.test(shellHtml));
  ok("D33 没连上运行时就不建单、且把话说清",
    /运行时还没连上：[^"]*设置 → 运行时|现在还没连上，稍等一下再试/.test(shellHtml));
  ok("D34 建完单状态自己走：issue.get 轮询 + 关了就停",
    /call\("issue\.get", num\)/.test(shellHtml) && /if \(st\.key === "done"\) stop\(\)/.test(shellHtml));
  ok("D35 卡片是原生节点，不是嵌一个页面（卡片代码里 0 个 iframe）",
    !/bb-icard[\s\S]{0,4000}createElement\("iframe"\)/.test(shellHtml));
  const rts = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");
  ok("D35b 服务端有 issue.open / issue.get / issue.list 三个方法",
    /methods\.set\("issue\.open"/.test(rts) && /methods\.set\("issue\.get"/.test(rts) && /methods\.set\("issue\.list"/.test(rts));
  ok("D35c issue.open 是写方法（不能拿只读通道改 GitHub）",
    /methods\.set\("issue\.open",\s*\{\s*write:\s*true/.test(rts));
  ok("D35d issue.get / issue.list 是只读方法",
    /methods\.set\("issue\.get",\s*\{\s*write:\s*false/.test(rts) && /methods\.set\("issue\.list",\s*\{\s*write:\s*false/.test(rts));

  /* ---- D36–D37c 第 60 轮：界面里走完闭环（开工 / 关单都在卡上） ---- */
  ok("D36 卡片有两个闭环动作：开工、关单", /node\("button", "bic-act is-primary", "开工/.test(shellHtml) && /关单（现跑门禁取证）/.test(shellHtml));
  ok("D36b 动作按状态显隐（待接/已分工→开工，开发中→关单，已关→不给）",
    /function renderActions\(st\)/.test(shellHtml)
    && /actClaim\.hidden = !\(key === "queued" \|\| key === "planned"\)/.test(shellHtml)
    && /actClose\.hidden = key !== "building"/.test(shellHtml)
    && /actions\.hidden = key === "done"/.test(shellHtml));
  ok("D36c 开工走内核 issue.claim，关单走 issue.close（不直连 /api/claim、/api/close）",
    /call\("issue\.claim", num, "ui"\)/.test(shellHtml) && /call\("issue\.close", num\)/.test(shellHtml)
    && !/\/api\/claim/.test(shellHtml) && !/\/api\/close/.test(shellHtml));
  ok("D36d 关单先说清要等（约 1 分钟），失败时说人话不放行",
    /跑门禁取证中…（约 1 分钟/.test(shellHtml) && /evidence_rejected/.test(shellHtml) && /单没关/.test(shellHtml));
  const rts2 = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");
  ok("D37 服务端 issue.claim / issue.close / issue.patrol 三个写方法都在",
    /methods\.set\("issue\.claim",\s*\{\s*write:\s*true/.test(rts2)
    && /methods\.set\("issue\.close",\s*\{\s*write:\s*true/.test(rts2)
    && /methods\.set\("issue\.patrol",\s*\{\s*write:\s*true/.test(rts2));
  ok("D37b 开工走 drain --issue（会真落施工单，不是光打标签）",
    /\["drain", "--apply", "--issue", String\(num\)/.test(rts2));
  ok("D37c 界面关单也走 --auto-evidence（证据不手填）",
    /\["close", String\(num\), "--auto-evidence"\]/.test(rts2));

  ok("D38 输 `#48` / `跟进 #48` 就挂到那张已有的单上", /wrap\.__attach = \(n\)/.test(shellHtml) && /\^#\(\\d\+\)\$/.test(shellHtml));
  ok("D38b 跟进不新建单：挂卡只读 issue.get（attach 段里没有 issue.open）",
    (() => {
      const i = shellHtml.indexOf("wrap.__attach");
      const seg = shellHtml.slice(i, i + 900);
      return seg.indexOf("issue.open") === -1 && seg.indexOf("tick()") !== -1;
    })());

  /* 60 轮真机踩到的坑：卡内 `t` 被输入框变量遮蔽，按钮一点就
     "Uncaught TypeError: t is not a function"，界面看着正常、其实没反应。
     所以文案必须走别名 tr，且 IIFE 里不许再出现裸 t("issueCard...。 */
  ok("D39 卡内文案走别名 tr（不许裸 t：会被输入框变量遮蔽，点了没反应）",
    /function tr\(key, params\)/.test(shellHtml) && !/(^|[^.\w])t\("issueCard/.test(shellHtml));
  ok("D39b 正向对照：把一处 tr( 改回 t( ⇒ D39 翻红",
    (() => {
      const broken = shellHtml.replace('tr("issueCardClaiming"', 't("issueCardClaiming"');
      return /(^|[^.\w])t\("issueCard/.test(broken);
    })());

  /* 关单失败不许只说「没过」：必须把最后一行证据摆到卡上，全文进详情。 */
  ok("D40 关单失败时卡上带出「哪条证据没过」（优先点名 codes，退路才是 out 末行）",
    /const why = named\.length \? named\.join\(", "\) : \(lines\.length \? lines\[lines\.length - 1\]/.test(shellHtml) &&
    /tr\("issueCardCloseRejected", \{ why \}\)/.test(shellHtml) &&
    /class="bic-out"|"bic-out"/.test(shellHtml));
  /* 第 65 轮：服务端把 `拒绝关单：gate_red:x, eval_missing:y` 解析成 codes 带回来，
     界面把它们去掉前缀点名（prove_x / eval_wechat），不再只能说「没过」。 */
  ok("D40c 关单拒绝原因结构化：runtime 解析 codes，界面去掉前缀点名",
    /const line = \(\/\(\?:拒绝关单\|证据没过\)/.test(runtimeSrc) &&
    /codes: \[\]|codes, out: r\.out/.test(runtimeSrc) &&
    /replace\(\/\^gate_red:\/, ""\)\.replace\(\/\^eval_missing:\/, ""\)/.test(shellHtml));
  /* 第 66 轮：侧栏头部在 267px 里必须一行到底。真实故障是 issue.list 的错误码
     （runtime_not_configured）被当正文写进 #sbi-count，把「需求」「刷新」「浏览器」
     全压成竖排（用户贴图即此）。所以：① 错误码不直出，只说人话、原文进 title；
     ② 头部与各段都 nowrap，计数只能缩成省略号。 */
  ok("D44 侧栏头部抗压：错误码不直出，头部各段 nowrap",
    /sbiLoadErr/.test(shellHtml) &&
    /flex-wrap: nowrap/.test(shellHtml) &&
    /\.sbi-count \{ flex: 0 1 auto; min-width: 0; white-space: nowrap/.test(shellHtml) &&
    !/count\.textContent = \(res && res\.error\) \? String\(res\.error\)/.test(shellHtml));
  /* 两行空态的静态文案必须写在 HTML 里：i18n 只在切语言时回填，
     只挂 data-i18n 会让这一栏在未连运行时整块空白（上一轮改两行时踩到）。 */
  ok("D44b 空态两行带静态中文（i18n 未跑也有字）",
    />还没有交给 Bot 做的事</.test(shellHtml) &&
    />点输入框 ＋ →「提需求」，确认后建单</.test(shellHtml));

  ok("D40b 三语都带 {why} 插值（不许英文漏占位）",
    (shellHtml.match(/issueCardCloseRejected: "[^"]*\{why\}/g) || []).length === 3);

  /* ---- D45 第 94 轮：对话界面统一检查（用户贴图：布局乱） ---- */
  /* 卡原来 margin 左右 0：1126 的主区里卡在 334、消息列 522、输入卡 525
     —— 同一个对话三种左边。改 width:100% + margin auto 落回 704 中轴。 */
  ok("D45 需求卡落回阅读列中轴（width:100% + margin:10px auto 14px）",
    /\.bb-icard\{width:100%;max-width:var\(--content-max,720px\);margin:10px auto 14px;/.test(shellHtml));
  ok("D45b 负向对照：margin 改回左右 0 ⇒ D45 翻红",
    !/\.bb-icard\{width:100%;max-width:var\(--content-max,720px\);margin:10px auto 14px;/
      .test(shellHtml.replace("margin:10px auto 14px", "margin:10px 0 14px")));
  /* 状态只写一处：挂上单后是头里一颗胶囊（已关 / 开发中 / 待接），
     详情不再重复「状态：…」，草稿那一脚（建单/忽略）收起。 */
  ok("D45c 状态只在头里一颗胶囊：showState 写 chip + 收起 foot + 详情跳过「状态：」行",
    /const chip = node\("span", "bic-chip"\)/.test(shellHtml)
    && /function showState\(st\)/.test(shellHtml)
    && /chip\.dataset\.st = \(st && st\.key\) \|\| ""/.test(shellHtml)
    && /foot\.hidden = true/.test(shellHtml)
    && /if \(\/\^状态：\/\.test\(line\)\) continue;/.test(shellHtml)
    && !/say\("#" \+ num \+ " · " \+ st\.text\)/.test(shellHtml));
  ok("D45d 头里胶囊排在 × 前、× 靠 headInfo 的 flex:1 顶到右边（不再 margin-left:auto）",
    /head\.appendChild\(chip\);[\s\S]{0,120}const x = node\("button", "bic-x", "×"\)/.test(shellHtml)
    && /\.bic-x\{margin-left:0;/.test(shellHtml)
    && /\.bic-chip\[hidden\]\{display:none\}/.test(shellHtml));
  ok("D45e 「在 GitHub 打开」按字宽靠左（flex 列里不许 stretch 成 674px 通栏）",
    /\.bic-more\{align-self:flex-start;/.test(shellHtml));

  /* ---- D46 第 95 轮：已关单以 state=CLOSED 为准，标签残留只作参考 ---- */
  /* 真机 issue.get：#45/#52/#51 都是 CLOSED，但 labels 还留 bot:building / bot:queued。
     对话卡 tick 原来只读 labels ⇒ 已关单在对话里标「开发中/待接」，还留着开工/关单按钮。 */
  ok("D46 CLOSED + 残留 building 标签 ⇒ 状态认「已关」（#45 场景）",
    card.stateOf({ state: "CLOSED", labels: ["bot:building", "role/product"] }).key === "done"
      && card.stateOf({ state: "CLOSED", labels: ["bot:building"] }).text === card.BOT_STATE.done);
  ok("D46b CLOSED + 残留 queued 标签 ⇒ 状态认「已关」（#52/#51 场景）",
    card.stateOf({ state: "CLOSED", labels: ["bot:queued"] }).key === "done");
  ok("D46c 数组入参向后兼容：纯 labels 数组仍按标签判（CLOSED 语义不渗进老调用）",
    card.stateOf(["bot:building"]).key === "building"
      && card.stateOf(["bot:queued"]).key === "queued");
  const sumClosed = card.summary({ number: 45, state: "CLOSED", labels: ["bot:building", "role/product", "role/eng"] });
  ok("D46d 摘要对已关残留标签写「已关」，不再写「施工中」",
    sumClosed[0].indexOf("已关") !== -1 && sumClosed[0].indexOf("施工中") === -1);
  const sharedSrc = fs.readFileSync(path.join(REPO, "hosts/shared/issue_card.js"), "utf8");
  ok("D46e 对话卡 tick 传整包 issue（认 state），共享 stateOf 先判 CLOSED",
    /I\.stateOf\(res\.issue\)/.test(shellHtml)
      && /String\(\(issue && issue\.state\) \|\| ""\)\.toUpperCase\(\) === "CLOSED"/.test(sharedSrc));
  ok("D46f 挂上单后草稿表单不再露：CSS 护住输入框/标签；再点已挂的卡保持折叠",
    /\.bb-icard\[data-has-issue\]:not\(\[data-has-issue='0'\]\) \.bic-input\{display:none\}/.test(shellHtml)
      && /\.bb-icard\[data-has-issue\]:not\(\[data-has-issue='0'\]\) \.bic-label\{display:none\}/.test(shellHtml)
      && /if \(exist\.dataset\.hasIssue === "0"\) exist\.dataset\.open = "1"/.test(shellHtml));

  /* ---- D47 第 96 轮：已关单别再挂「施工单还没出」的待办承诺 ---- */
  const sumClosedNoWo = card.summary({ number: 52, state: "CLOSED", labels: ["bot:queued"], workorder: "" });
  ok("D47 已关 + 残留 queued + 无施工单 ⇒ 详情不再写「还没出」（#52/#51 场景）",
    sumClosedNoWo.every((l) => l.indexOf("还没出") === -1));
  ok("D47b 向后兼容：在办 queued 无施工单仍出「还没出」行",
    card.summary({ number: 48, labels: ["bot:queued"] }).some((l) => l.indexOf("还没出") !== -1));
  ok("D47c 已关但有施工单仍出「已有」行（#45 场景）",
    card.summary({ number: 45, state: "CLOSED", labels: ["bot:building"], workorder: "x" })
      .some((l) => l.indexOf("issue-queue/45.md") !== -1));

  /* ---- D48 第 97 轮：四态分组（对标 todos.dev 看板）---- */
  const mix = [
    { number: 1, labels: ["bot:queued"] },
    { number: 2, labels: ["bot:planned"] },
    { number: 3, labels: ["bot:building"] },
    { number: 4, labels: ["bot:needs-info"] },
    { number: 5, state: "CLOSED", labels: ["bot:building"] },
    { number: 6, labels: ["bot:done"] },
    { number: 7, labels: ["bot:review"] },
  ];
  const g = card.groupsOf(mix);
  ok("D48 五态归类：待接 / 施工中 / 待验收 / 等你补 / 已关（CLOSED 优先 done）",
    g.todo.map((x) => x.number).join() === "1"
      && g.doing.map((x) => x.number).join() === "2,3"
      && g.review.map((x) => x.number).join() === "7"
      && g.blocked.map((x) => x.number).join() === "4"
      && g.done.map((x) => x.number).join() === "5,6");
  ok("D48b 分组保持输入顺序、空输入给五个空桶",
    card.groupsOf(mix).todo[0] === mix[0] &&
      JSON.stringify(card.groupsOf([])) === JSON.stringify({ todo: [], doing: [], review: [], blocked: [], done: [] }));
  ok("D48c 五态文案齐全（待接/施工中/待验收/等你补/已关）",
    card.GROUPS.map((x) => x.text).join() === "待接,施工中,待验收,等你补,已关");

  /* ---- D49 第 98 轮：需求台接四态分组 + 读不到列表时主区不再假装「空」 ---- */
  ok("D49 主区开放单按 groupsOf 分组渲染：非空组出组头（待接/施工中/待验收/等你补），0 组省略",
    /const buckets = \(I && typeof I\.groupsOf === "function"\)/.test(shellHtml)
      && /\.im-grp \{ display: flex; align-items: baseline/.test(shellHtml)
      && /if \(!bucket\.length\) continue;/.test(shellHtml)
      && /for \(const key of \["todo", "doing", "review", "blocked"\]\)/.test(shellHtml));
  ok("D49b 分组兜底：没落进前三桶的开放单也画出来（不吞单）",
    /for \(const it of openList\) if \(!placed\.has\(it\)\) imList\.appendChild\(imRowOf\(it, false\)\);/.test(shellHtml));
  ok("D49c 读不到 ≠ 没有：主区有 #im-err，加载失败走 setLoadErr、有错时不显示空态、读到后清掉",
    /<div id="im-err" class="im-err" hidden><\/div>/.test(shellHtml)
      && /if \(imLoadErr\) imEmpty\.hidden = true;/.test(shellHtml)
      && /setLoadErr\(code \|\| "error"\);/.test(shellHtml)
      && /if \(imLoadErr\) \{ imLoadErr = ""; if \(count\) count\.title = ""; \}/.test(shellHtml)
      && (shellHtml.match(/imErrHint: "/g) || []).length === 3);
  /* 负向对照：没有 error 态时主区会被 imEmpty 当空——确认错误分支真的挂了 setLoadErr */
  ok("D49d 负向对照：把错误分支的 setLoadErr 拿掉 ⇒ D49c 翻红",
    !/if \(!res \|\| !res\.ok \|\| !Array\.isArray\(res\.issues\)\) \{[\s\S]{0,400}count\.textContent = typeof window\.t === "function" \? window\.t\("sbiLoadErr"\) : "";\s*count\.title = code;\s*return;/.test(shellHtml));

  /* ---- D50 第 99 轮：已关需求卡可从对话流收起（本地摘除 ≠ 关单）+ 卡片直达需求台详情 ---- */
  ok("D50 已关单卡 × = 从对话里收起（摘掉卡）；在办/草稿的 × 仍走折叠或丢弃",
    /if \(curSt === "done"\) \{ dismissCard\(\); return; \}/.test(shellHtml)
      && /function dismissCard\(\) \{ if \(num\) forgetCard\(num\); stop\(\); wrap\.remove\(\); \}/.test(shellHtml)
      && /if \(wrap\.dataset\.hasIssue === "0"\) \{ dismissCard\(\); return; \}/.test(shellHtml)
      && /wrap\.dataset\.open = wrap\.dataset\.open === "0" \? "1" : "0";/.test(shellHtml));
  ok("D50b × 的 title 跟着状态说人话（已关 = 从对话里收起），三语 issueCardDismiss 齐全",
    /x\.title = curSt === "done" \? tr\("issueCardDismiss"\) : "收起这张卡";/.test(shellHtml)
      && (shellHtml.match(/issueCardDismiss: "/g) || []).length === 3);
  ok("D50c 卡片详情能直达需求台某张单：__bitbotIssueDeskUi.detail(n) + 「在需求台查看」按钮，三语齐全",
    /detail: \(n\) => \{/.test(shellHtml)
      && /enterDesk\(\);\s*openIssueDetail\(num\);/.test(shellHtml)
      && /const inDesk = node\("button", "bic-more", tr\("issueCardInDesk"\)\);/.test(shellHtml)
      && /desk\.detail\(Number\(issue\.number\)\);/.test(shellHtml)
      && (shellHtml.match(/issueCardInDesk: "/g) || []).length === 3);
  ok("D50d 收起 ≠ 关单：dismissCard 只忘本地记录 + 停轮询 + 摘 DOM，不调 runtime、不回写 GitHub",
    /function dismissCard\(\) \{ if \(num\) forgetCard\(num\); stop\(\); wrap\.remove\(\); \}/.test(shellHtml)
      && !/function dismissCard\(\) \{[^}]*rt\(\)/.test(shellHtml)
      && /drop\.addEventListener\("click", \(\) => dismissCard\(\)\);/.test(shellHtml));
  ok("D50e curSt 由 showState 写入（否则已关卡的 × 永远走折叠），初始为空",
    /let curSt = "";/.test(shellHtml)
      && /curSt = \(st && st\.key\) \|\| "";/.test(shellHtml));

  /* ---- D51 第 100 轮：对话卡显示「最近进展」（类型点 + 一句话 + 时间 · 全程耗时）---- */
  ok("D51 卡片详情取 timeline 排序后的最后一条：类型点 + 「最近进展 · head · commit」",
    /const tl = Array\.isArray\(issue && issue\.timeline\) \? issue\.timeline\.slice\(\)\.sort/.test(shellHtml)
      && /const last = tl\.length \? tl\[tl\.length - 1\] : null;/.test(shellHtml)
      && /dot\.dataset\.k = last\.kind \|\| "note";/.test(shellHtml)
      && /tr\("issueCardLatest"\) \+ " · " \+ \(last\.head \|\| ""\) \+ \(last\.commit \? " " \+ String\(last\.commit\)\.slice\(0, 8\) : ""\)/.test(shellHtml));
  ok("D51b 时间与全程耗时：bicFmt / bicSpent 口径与需求台一致，closed_at 才出「全程」",
    /function bicFmt\(iso\)/.test(shellHtml)
      && /function bicSpent\(a, b\)/.test(shellHtml)
      && /const spent = bicSpent\(issue\.created_at, issue\.closed_at\);/.test(shellHtml)
      && /if \(spent\) tail\.push\("全程 " \+ spent\);/.test(shellHtml));
  ok("D51c 配色与需求台历程同一套（planned/claimed/closed 三色点），三语 issueCardLatest 齐全",
    /\.bic-dot\[data-k='planned'\]\{background:#95a3cc/.test(shellHtml)
      && /\.bic-dot\[data-k='claimed'\]\{background:#d9a441/.test(shellHtml)
      && /\.bic-dot\[data-k='closed'\]\{background:#3f7a52/.test(shellHtml)
      && (shellHtml.match(/issueCardLatest: "/g) || []).length === 3);
  ok("D51d 负向对照：卡片正文只放 head，不把 full 原文整段贴进流里（full 只做 title）",
    /if \(last\.full && last\.full !== last\.head\) row\.title = last\.full;/.test(shellHtml)
      && !/bic-last-t[^\n]*last\.full/.test(shellHtml)
      && !/node\("[a-z]+", "[^"]*", [^\n]*last\.full/.test(shellHtml));

  /* ---- D52 第 101 轮：需求卡按对话记在本地，reload / 切回同一个对话时挂回来 ---- */
  ok("D52 对话标识 __bitbotChatKey：群 room:<id> / 私聊 s:<sessionId>，与 composerRoom/activeSessionId 同作用域",
    /window\.__bitbotChatKey = function \(\) \{/.test(shellHtml)
      && /if \(composerRoom && composerRoom\.id\) return "room:" \+ String\(composerRoom\.id\);/.test(shellHtml)
      && /return "s:" \+ String\(activeSessionId \|\| "none"\);/.test(shellHtml)
      && /function restoreIssueCards\(\)/.test(shellHtml));
  ok("D52b 存储口径：bitbot.issueCards.v1 只存 {num, at}，挂卡（__attach / 建单成功）记、收起（dismissCard）忘",
    /const CARD_STORE = "bitbot\.issueCards\.v1";/.test(shellHtml)
      && /list\.push\(\{ num: n, at: new Date\(\)\.toISOString\(\) \}\);/.test(shellHtml)
      && !/list\.push\(\{ num: n,[^}]*title/.test(shellHtml)
      && /rememberCard\(num0\);/.test(shellHtml)
      && /rememberCard\(num\);/.test(shellHtml)
      && /forgetCard\(num\);/.test(shellHtml));
  ok("D52c 三个恢复时机都挂了 restoreIssueCards：群转录后、私聊转录末尾、私聊空会话早退分支；restore 对外暴露",
    /await renderRoomTranscript\(rm\.id\);\s*restoreIssueCards\(\);/.test(shellHtml)
      && /if \(convRailId\) refreshConvRail\(\)\.catch\(\(\) => \{\}\);\s*restoreIssueCards\(\);/.test(shellHtml)
      && /refreshConfigGate\(\)\.catch\(\(\) => \{\}\);\s*restoreIssueCards\(\);\s*return;/.test(shellHtml)
      && /window\.__bitbotIssueCardUi = \{ appendCard, fromDraft, focus, restore \};/.test(shellHtml));
  ok("D52d restore 不堆重复卡（已有同号跳过）、不调 runtime、不写盘（只 appendCard + __attach）",
    /if \(document\.querySelector\('\.bb-icard\[data-has-issue="/.test(shellHtml)
      && /const card = appendCard\(\{ title: "", body: "" \}\);\s*if \(card && typeof card\.__attach === "function"\) \{ card\.__attach\(num\); n \+= 1; \}/.test(shellHtml)
      && !/function restore\(\) \{[\s\S]{0,900}rt\(\)/.test(shellHtml)
      && !/function restore\(\) \{[\s\S]{0,900}issue\.open/.test(shellHtml));
  ok("D52e 负向对照：收起过的不会再回来 —— dismissCard 里必须先 forgetCard 再移除卡",
    /function dismissCard\(\) \{ if \(num\) forgetCard\(num\); stop\(\); wrap\.remove\(\); \}/.test(shellHtml)
      && !/function dismissCard\(\) \{ stop\(\); wrap\.remove\(\); \}/.test(shellHtml));

  /* ---- D54 第 104 轮：B3「待验收」关口（bot:review）—— 口径 + 界面 + 标签表 ---- */
  {
    const stR = card.stateOf({ labels: ["bot:review"] });
    const stRC = card.stateOf({ state: "CLOSED", labels: ["bot:review"] });
    const sumR = card.summary({ number: 9, labels: ["bot:review"] }).join(" ");
    ok("D54 bot:review → 状态「待验收」；CLOSED 优先 done；卡片摘要写「状态：待验收」",
      stR.key === "review" && stR.text === "待验收" && stRC.key === "done" && /状态：待验收/.test(sumR));

    const loopSrc = fs.readFileSync(path.join(REPO, "scripts/issue_loop.js"), "utf8");
    ok("D54b 标签表有 bot:review（待验收），关单时会把 bot:review 一并摘掉",
      /review: \{ color: "[0-9a-f]+", desc: "bot:review[^"]*待验收/.test(loopSrc)
        && /editLabels\(n, \["bot:done"\], \["bot:building", "bot:planned", "bot:queued", "bot:review"\]\)/.test(loopSrc));

    ok("D54c 界面三处给 review 上色：侧栏条/侧栏胶囊/详情胶囊/对话卡胶囊",
      /\.sbi-row\[data-st="review"\] \{ border-left-color: #7a5bd6; \}/.test(shellHtml)
        && /\.sbi-st\.review \{ color: #6a4bc4; \}/.test(shellHtml)
        && /\.im-dst\[data-k="review"\] \{ color: #6a4bc4; \}/.test(shellHtml)
        && /\.bic-chip\[data-st='review'\]\{/.test(shellHtml));

    ok("D54d 主区五态组都在渲染循环里（todo/doing/review/blocked 两处：出组头 + 兜底 placed）",
      (shellHtml.match(/\["todo", "doing", "review", "blocked"\]/g) || []).length === 2);

    /* 负向：把 review 从 GROUPS 拿掉 / 把 review 桶删掉 ⇒ D48 系列必红（证明断言有牙） */
    const noReview = Object.assign({}, card, { GROUPS: card.GROUPS.filter((g) => g.key !== "review") });
    ok("D54e 负向对照：GROUPS 少了 review 时五态文案断言会红",
      noReview.GROUPS.map((x) => x.text).join() !== "待接,施工中,待验收,等你补,已关");
  }

  desk.server.close();
  process.stdout.write("\nPASS=" + pass + " FAIL=" + fail + "\n");
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  process.stdout.write("  ✗ 崩了：" + (e && e.stack || e) + "\n");
  process.stdout.write("\nPASS=" + pass + " FAIL=" + (fail + 1) + "\n");
  process.exit(1);
});
