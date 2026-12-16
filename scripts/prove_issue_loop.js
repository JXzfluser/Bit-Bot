#!/usr/bin/env node
"use strict";

/**
 * 门禁：issue 闭环通道不许有两处说谎。
 *
 *   1) 「已出计划」不能是空话 —— 四个角色、验收四条、关单方式都得在评论里；
 *   2) 「已完成、关闭」不能靠嘴 —— 证据不全（门禁红 / commit 假 / 改了 hosts/）
 *      必须拒绝关单，且**真的不调 gh issue close**。
 *
 * 全程用 mock gh（BITBOT_GH_BIN），一个字节都不发到真 GitHub。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const SCRIPT = path.join(REPO, "scripts/issue_loop.js");
const {
  guessType, rolesFor, planComment, needsInfoComment, judgeEvidence, bodyTooThin, PLAN_MARK,
  ALLOWED_PREFIXES: ALLOWED,
  parseGate, parseEval, parsePair, buildAutoEvidence,
} = require(SCRIPT);

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass += 1; process.stdout.write("  ✓ " + name + "\n"); }
  else { fail += 1; process.stdout.write("  ✗ " + name + (detail ? "  → " + detail : "") + "\n"); }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-issue-loop-"));
const MOCK = path.join(TMP, "gh-mock");
const LOG = path.join(TMP, "ghlog");
fs.mkdirSync(LOG, { recursive: true });

fs.writeFileSync(MOCK, `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const LOG = process.env.BITBOT_GH_MOCK_DIR;
const args = process.argv.slice(2);
const rec = (f, s) => fs.appendFileSync(path.join(LOG, f), s + "\\n");
rec("calls.log", args.join(" "));
const has = (s) => args.includes(s);
const val = (s) => { const i = args.indexOf(s); return i >= 0 ? args[i + 1] : ""; };
const rest = () => args.filter((a) => !a.startsWith("--") && !a.startsWith("-")).join(" ");

if (args[0] === "label" && args[1] === "create") { rec("labels.log", args[2]); process.exit(0); }

if (args[0] === "issue" && args[1] === "list") {
  const f = has("bot:queued") ? "queued.json" : "all.json";
  process.stdout.write(fs.readFileSync(path.join(LOG, f), "utf8"));
  process.exit(0);
}

if (args[0] === "issue" && args[1] === "view") {
  const n = args[2];
  const f = path.join(LOG, "issue-" + n + ".json");
  if (!fs.existsSync(f)) { process.stderr.write("no issue " + n); process.exit(1); }
  process.stdout.write(fs.readFileSync(f, "utf8"));
  process.exit(0);
}

if (args[0] === "issue" && args[1] === "comment") {
  const n = args[2];
  const body = fs.readFileSync(0, "utf8");
  const dir = path.join(LOG, "comments");
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, n + ".md"), "\\n---\\n" + body);
  process.exit(0);
}

if (args[0] === "issue" && args[1] === "edit") { rec("edits.log", args.join(" ")); process.exit(0); }
if (args[0] === "issue" && args[1] === "close") { rec("closed.log", args.join(" ")); process.exit(0); }
if (args[0] === "issue" && args[1] === "create") {
  const body = fs.readFileSync(0, "utf8");
  rec("created.log", args.join(" ") + " || body=" + body.length);
  process.stdout.write("https://github.com/mock/mock/issues/1\\n");
  process.exit(0);
}
process.exit(0);
`, { mode: 0o755 });

function sh(args, opts) {
  const o = opts || {};
  const r = spawnSync("node", [SCRIPT].concat(args), {
    cwd: REPO,
    encoding: "utf8",
    input: o.input,
    env: Object.assign({}, process.env, { BITBOT_GH_BIN: MOCK, BITBOT_GH_MOCK_DIR: LOG }, o.env || {}),
  });
  return { code: r.status === null ? 1 : r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

function read(f) {
  const p = path.join(LOG, f);
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
}

function resetLogs() {
  for (const f of ["calls.log", "labels.log", "edits.log", "closed.log", "created.log"]) {
    const p = path.join(LOG, f);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  const cdir = path.join(LOG, "comments");
  if (fs.existsSync(cdir)) for (const f of fs.readdirSync(cdir)) fs.unlinkSync(path.join(cdir, f));
}

function writeFixture(name, obj) {
  fs.writeFileSync(path.join(LOG, name), JSON.stringify(obj));
}

const HEAD = spawnSync("git", ["log", "-1", "--format=%H", "--", "scripts/issue_loop.js"], { cwd: REPO, encoding: "utf8" }).stdout.trim();
const HEAD_FILES = spawnSync("git", ["show", "--name-only", "--format=", HEAD], { cwd: REPO, encoding: "utf8" })
  .stdout.split("\n").map((x) => x.trim()).filter(Boolean);
/* 证据清单必须是 HEAD 这次真改过的文件 —— 门禁自己也不许贴假清单 */
const GOOD_CHANGED = HEAD_FILES.filter((f) => ["harness/", "docs/", "scripts/", "hosts/web/", "hosts/shared/"].some((p) => f.startsWith(p))).slice(0, 6);

function goodEvidence(over) {
  return Object.assign({
    issue: 7,
    commit: HEAD,
    gates: { prove_issue_loop: { pass: 20, fail: 0 }, gate_all: { pass: 63, fail: 0 } },
    evals: { eval_wechat: "PASS", harness_audit: "47/0", check_harness: "128/0" },
    changed: GOOD_CHANGED.slice(),
    artifacts: ["harness/reports/2026-12-13-issue-loop.md"],
  }, over || {});
}

process.stdout.write("prove_issue_loop\n");

/* ---- P1–P8 分类、角色、计划评论 ---- */
ok("P1 「坏了」判 bug", guessType("草稿箱按钮点了没反应，坏了", "") === "bug");
ok("P2 「口径写清楚」判 doc", guessType("把 plan 的口径写清楚", "") === "doc");
ok("P3 其余判 feature", guessType("加一个 issue 入口", "") === "feature");
ok("P4 feature 四角色齐全且有序", rolesFor("feature").join(",") === "product,arch,eng,qa");
ok("P5 bug 只要实现+验证", rolesFor("bug").join(",") === "eng,qa");
ok("P6 未知类型不崩，落回 feature", rolesFor("whatever").length === 4);
ok("P6b 标题没信号时看正文（「按钮坏了」仍判 bug）", guessType("草稿箱那个按钮", "点了没反应，坏了") === "bug");
ok("P6c 正文里的否定表达不算 bug 信号", guessType("需求台：把施工单与证据摆到页面上", "没施工单的单不报错，也不抛异常") === "feature");
ok("P6d 标题优先于正文：标题说坏了就是 bug", guessType("草稿箱按钮点了没反应，坏了", "希望补一个只读的施工单面板与证据区") === "bug");
/* 连判 5 轮的真因：#54/#55/#56 的标题里没有「跑」，判错的是**正文**——
   三张单的验收段写了「口径」「口径」「说明」。这两个词是写需求的人的日常用词，
   不是「这次要产出一份文档」的证据。 */
ok("P6e 正文写了「口径」不判 doc（#54/#55 就是这么被判错的）",
  guessType("人发完这一篇，界面里没有地方告诉 Bot 已发", "验收口径：条子要点得亮，真机截图两张。") === "feature");
ok("P6f 正文写了「说明」不判 doc（#56 就是这么被判错的）",
  guessType("需求台顶栏说的是那一屏；工作条要把阅读数说出来", "侧栏行距说明一次，别两套。") === "feature");
ok("P6g 真要写文档仍判 doc（标题说「文档」）", guessType("补一份 handoff 文档", "") === "doc");
ok("P6h 显式 --type 压过猜（正文再像 bug 也听人的）",
  guessType("草稿箱那格", "点了没反应，坏了", "doc") === "doc");

const plan = planComment({ number: 7, title: "加一个 issue 入口", body: "每次需求都建 issue，Bot 自动接单处理。", type: "feature" });
ok("P7 计划里有四个角色行", ["product", "arch", "eng", "qa"].every((r) => plan.includes("| " + r + " |")));
ok("P7b 计划里有四条验收（含关单闸）", (plan.match(/- \[ \] /g) || []).length === 4 && /gate --all/.test(plan) && /harness\/.*docs\/.*scripts\//.test(plan));
ok("P7c 计划带幂等标记", plan.includes(PLAN_MARK));
const planBug = planComment({ number: 8, title: "坏了", body: "点了没反应", type: "bug" });
ok("P8 bug 计划只排实现+验证", planBug.includes("| eng |") && planBug.includes("| qa |") && !planBug.includes("| product |"));
ok("P8b 正文太薄能识别", bodyTooThin("帮我弄一下") && !bodyTooThin("把草稿箱里的摘要改成正文里那句，不要机器截断"));
ok("P8c 退回评论问的是「从什么样变成什么样」", /从什么样变成什么样/.test(needsInfoComment({ body: "帮我弄一下" })));

/* ---- P9–P15 关单闸 ---- */
const v1 = judgeEvidence(goodEvidence(), { issue: 7, repo: REPO });
ok("P9 证据齐 → 放行", v1.ok === true, v1.codes.join(","));
ok("P10 门禁有红 → 拒", (() => { const v = judgeEvidence(goodEvidence({ gates: { gate_all: { pass: 60, fail: 3 } } }), { issue: 7 }); return !v.ok && v.codes.includes("gate_red:gate_all"); })());
ok("P11 commit 不存在 → 拒", (() => { const v = judgeEvidence(goodEvidence({ commit: "deadbeefdeadbeef" }), { issue: 7 }); return !v.ok && v.codes.includes("commit_unknown"); })());
ok("P12 改了 data/ → 拒（边界外的数据目录）", (() => { const v = judgeEvidence(goodEvidence({ changed: GOOD_CHANGED.concat(["data/desktop/connections.json"]) }), { issue: 7 }); return !v.ok && v.codes.includes("out_of_boundary"); })());
ok("P13 一个文件都没改 → 拒", (() => { const v = judgeEvidence(goodEvidence({ changed: [] }), { issue: 7 }); return !v.ok && v.codes.includes("no_change"); })());
ok("P14 缺一项必查 → 拒", (() => { const v = judgeEvidence(goodEvidence({ evals: { eval_wechat: "PASS", harness_audit: "47/0" } }), { issue: 7 }); return !v.ok && v.codes.includes("eval_missing:check_harness"); })());
ok("P15 issue 号对不上 → 拒", (() => { const v = judgeEvidence(goodEvidence(), { issue: 9 }); return !v.ok && v.codes.includes("issue_mismatch"); })());
/* 证据清单必须真在 commit 里：拿一个只改过 scripts/ 的提交，硬塞一个没改过的文件 */
const headFiles = spawnSync("git", ["show", "--name-only", "--format=", HEAD], { cwd: REPO, encoding: "utf8" }).stdout;
const headList = headFiles.split("\n").map((x) => x.trim()).filter(Boolean);
const fakePath = "scripts/__not_in_this_commit__" + Date.now() + ".js";
ok("P24 清单里塞了没过手的文件 → 拒", (() => {
  const v = judgeEvidence(goodEvidence({ changed: (headList.length ? [headList[0]] : ["scripts/issue_loop.js"]).concat([fakePath]) }), { issue: 7 });
  return !v.ok && v.codes.includes("changed_not_in_commit");
})());
ok("P24b 真在 commit 里的清单 → 通过这一条", (() => {
  if (!headList.length) return true;
  const v = judgeEvidence(goodEvidence({ changed: [headList[0]] }), { issue: 7 });
  return !v.codes.includes("changed_not_in_commit");
})());
ok("P25 hosts/shared/ 在边界内（运行时接线要许）", ALLOWED.includes("hosts/shared/"));
ok("P25b hosts/desktop/ 现在也在边界内（App 入口要能关单）", ALLOWED.some((p) => "hosts/desktop/index.html".startsWith(p)));
ok("P25c data/ 和根目录文件仍在边界外", !ALLOWED.some((p) => "data/desktop/x.json".startsWith(p)) && !ALLOWED.some((p) => "bitbot.mbt".startsWith(p)));

ok("P15b 一条门禁都没跑 → 拒", (() => { const v = judgeEvidence(goodEvidence({ gates: {} }), { issue: 7 }); return !v.ok && v.codes.includes("no_gate"); })());

/* ---- P16–P18 tick ---- */
const issue7 = { number: 7, title: "加一个 issue 入口", body: "每次需求都建 issue，Bot 自动接单处理，按角色分工，改完关单。", state: "OPEN", labels: [{ name: "bot:queued" }] };
const issue9 = { number: 9, title: "帮我弄一下", body: "帮我弄一下", state: "OPEN", labels: [{ name: "bot:queued" }] };

resetLogs();
writeFixture("queued.json", [issue7, issue9]);
const dry = sh(["tick"]);
ok("P16 tick 默认 dry-run 不写 GitHub", read("comments/7.md") === "" && read("edits.log") === "" && read("comments/9.md") === "", dry.out);
ok("P16b dry-run 也会说要出几条计划", /将出计划 1 条/.test(dry.out), dry.out);

resetLogs();
writeFixture("queued.json", [issue7, issue9]);
const app = sh(["tick", "--apply"]);
const c7 = read("comments/7.md");
const c9 = read("comments/9.md");
ok("P17 apply 给 #7 发了计划评论", c7.includes(PLAN_MARK), c7.slice(0, 80));
ok("P17b apply 把 #7 从 queued 挪到 planned 并打角色标签", /issue edit 7/.test(read("edits.log")) && /bot:planned/.test(read("edits.log")) && /role\/product/.test(read("edits.log")) && /--remove-label bot:queued/.test(read("edits.log")), read("edits.log"));
ok("P17c apply 会先建标签（幂等 --force）", /bot:queued/.test(read("labels.log")), read("labels.log").slice(0, 60));
ok("P18 薄正文 #9 退回问人，不硬编计划", c9.includes("还开不了工") && !c9.includes(PLAN_MARK), c9.slice(0, 60));
ok("P18b #9 打 needs-info 标签", /bot:needs-info/.test(read("edits.log")));
ok("P18c 输出如实报「退回 1 条」", /退回 1 条/.test(app.out), app.out);

/* ---- P19–P20 close 端到端 ---- */
resetLogs();
writeFixture("issue-7.json", issue7);
const evBad = path.join(TMP, "ev-bad.json");
fs.writeFileSync(evBad, JSON.stringify(goodEvidence({ gates: { gate_all: { pass: 60, fail: 3 } } })));
const closeBad = sh(["close", "7", "--evidence", evBad]);
ok("P19 门禁红时 close 返回 2", closeBad.code === 2, closeBad.out);
ok("P19b 门禁红时**没有**调 gh issue close", read("closed.log") === "", read("closed.log"));
ok("P19c 把差在哪贴在 issue 里", /证据不全/.test(read("comments/7.md")) && /还有 3 条红/.test(read("comments/7.md")));

resetLogs();
writeFixture("issue-7.json", issue7);
const evOK = path.join(TMP, "ev-ok.json");
fs.writeFileSync(evOK, JSON.stringify(goodEvidence()));
const closeOK = sh(["close", "7", "--evidence", evOK]);
ok("P20 证据齐 → close 成功", closeOK.code === 0, closeOK.out);
ok("P20b 真调了 gh issue close --reason completed", /issue close 7 --reason completed/.test(read("closed.log")), read("closed.log"));
ok("P20c 关单前打 bot:done", /bot:done/.test(read("edits.log")));
ok("P20d 证据评论里有 commit 与门禁数", /prove_issue_loop 20\/0/.test(read("comments/7.md")));

/* ---- P21–P22 open / status ---- */
resetLogs();
const openDry = sh(["open", "--title", "测试需求", "--body", "每次需求都建 issue，自动接单处理。", "--dry-run"]);
ok("P21 open dry-run 不建单", read("created.log") === "" && /dry-run/.test(openDry.out), openDry.out);
ok("P21b open 按类型带角色标签", /role\/product/.test(openDry.out) && /bot:queued/.test(openDry.out), openDry.out);

resetLogs();
const openReal = sh(["open", "--title", "测试需求", "--body", "每次需求都建 issue，自动接单处理。"]);
ok("P22 open 真建单（mock）带 title 与标签", /--title 测试需求/.test(read("created.log")) && /--label req,bot:queued,role\/product/.test(read("created.log")), read("created.log"));
ok("P22b open 正文走 stdin 而不是命令行", /body=20/.test(read("created.log")), read("created.log"));

resetLogs();
writeFixture("all.json", [{ number: 7, title: "加一个 issue 入口", state: "OPEN", labels: [{ name: "bot:building" }, { name: "role/eng" }] }]);
const st = sh(["status"]);
ok("P23 status 按状态与角色列单", /#7/.test(st.out) && /bot:building/.test(st.out) && /eng/.test(st.out), st.out);

/* ---- P26–P31 巡检 drain：自动到「认领 + 施工单」，绝不到关单 ---- */
const WORK = path.join(TMP, "workorders");
resetLogs();
writeFixture("queued.json", [issue7, issue9]);
const dDry = sh(["drain", "--round", "55"], { env: { BITBOT_WORKORDER_DIR: WORK } });
ok("P26 drain 默认 dry-run：不写 GitHub、不落施工单",
  read("comments/7.md") === "" && read("edits.log") === "" && !fs.existsSync(WORK), dDry.out);
ok("P26b dry-run 也报「将接单 1 张」", /将接单 1 张/.test(dDry.out), dDry.out);

resetLogs();
const dRun = sh(["drain", "--apply", "--round", "55"], { env: { BITBOT_WORKORDER_DIR: WORK } });
const edits7 = read("edits.log");
ok("P27 apply 认领 #7：打 bot:building、摘掉 bot:planned", /issue edit 7/.test(edits7) && /bot:building/.test(edits7) && /--remove-label bot:planned/.test(edits7), edits7);
const woFile = path.join(WORK, "7.md");
ok("P27b 落了施工单 7.md", fs.existsSync(woFile), WORK);
const woText = fs.existsSync(woFile) ? fs.readFileSync(woFile, "utf8") : "";
ok("P28 施工单带四个角色与四条关单闸",
  ["product", "arch", "eng", "qa"].every((r) => woText.includes("**" + r + "**")) && (woText.match(/^\d\. /gm) || []).length >= 4);
ok("P28b 施工单写明「是施工单，不是完成单」", /施工单，不是完成单/.test(woText), woText.slice(0, 60));
ok("P29 薄正文 #9 只退回、不落施工单", !fs.existsSync(path.join(WORK, "9.md")) && /bot:needs-info/.test(edits7));
ok("P30 已 building 的单不会再被认领一次", (() => {
  resetLogs();
  writeFixture("issue-7.json", Object.assign({}, issue7, { labels: [{ name: "bot:building" }] }));
  const again = sh(["drain", "--apply", "--issue", "7", "--round", "55"], { env: { BITBOT_WORKORDER_DIR: WORK } });
  return /没有 bot:queued/.test(again.out) && read("edits.log") === "";
})(), read("edits.log"));
ok("P31 巡检一次 gh issue close 都没调（自动线不关单）", read("closed.log") === "", read("closed.log"));

/* ---- P32–P33 结构化读：卡片要的是形状，不是一段人话 ---- */
resetLogs();
writeFixture("all.json", [issue7, { number: 9, title: "薄", state: "OPEN", url: "https://x/9", labels: [{ name: "bot:needs-info" }] }]);
writeFixture("issue-7.json", issue7);
const listJSON = sh(["list", "--json"]);
const listOK = listJSON.code === 0 && (() => {
  try { const d = JSON.parse(listJSON.out); return Array.isArray(d.issues) && d.issues[0].number === 7 && d.issues[0].labels.indexOf("bot:queued") !== -1; } catch { return false; }
})();
ok("P32 list --json 给出 issues 数组（卡片/页面同一份形状）", listOK, listJSON.out.slice(0, 60));
const EMPTY_WO = path.join(TMP, "wo-empty");
fs.mkdirSync(EMPTY_WO, { recursive: true });
const viewJSON = sh(["view", "7", "--json"], { env: { BITBOT_WORKORDER_DIR: EMPTY_WO } });
const viewOK = viewJSON.code === 0 && (() => {
  try {
    const d = JSON.parse(viewJSON.out);
    return d.number === 7 && Array.isArray(d.labels) && typeof d.workorder === "string" && typeof d.evidence === "string" && d.state === "OPEN";
  } catch { return false; }
})();
ok("P32b view --json 有 number/labels/workorder/evidence 四样，且不编造", viewOK, viewJSON.out.slice(0, 80));
ok("P32c 施工单不存在时给空串，不假装有", (() => { try { return JSON.parse(viewJSON.out).workorder === ""; } catch { return false; } })());
const viewBad = sh(["view", "404", "--json"]);
ok("P32d 读不到的单 rc=1，不返回空对象充数", viewBad.code === 1, viewBad.err);

/* ---- P33–P37 自动取证：数字从命令输出里来，不从人手里来 ---- */
const gOK = parseGate("…\nOK 64/64 条门禁通过  32.8s");
ok("P33 门禁输出「OK 64/64」→ 0 红", gOK && gOK.pass === 64 && gOK.fail === 0, JSON.stringify(gOK));
const gRed = parseGate("FAIL 60/64 条门禁通过  34.0s\n未通过：prove_x");
ok("P33b 门禁输出「FAIL 60/64」→ 4 红（不是 0 红）", gRed && gRed.pass === 60 && gRed.fail === 4, JSON.stringify(gRed));
ok("P33c 输出里没有结论就返回 null，不猜成绿", parseGate("乱码，没有结论") === null);
ok("P34 三项必查解析（EVAL / PASS=x FAIL=y）",
  parseEval("…EVAL PASS") === "PASS" && parsePair("PASS=47 FAIL=0") === "47/0"
  && parseEval("没有结论") === "" && parsePair("没有结论") === "");
const evAuto = buildAutoEvidence(7, { commit: HEAD, run: () => ({ code: 0, out: "OK 63/63", err: "" }), say: () => {} });
ok("P35 自动证据四样齐（commit/门禁/三项必查/改动）",
  evAuto.commit === HEAD && evAuto.gates.gate_all.pass === 63 && evAuto.evals.check_harness
  && Array.isArray(evAuto.changed) && evAuto.changed.length > 0);
ok("P35b 证据里记下跑过哪些命令（可复核）",
  evAuto.auto && Array.isArray(evAuto.auto.commands) && evAuto.auto.commands.length === 4
  && evAuto.auto.by.indexOf("auto-evidence") !== -1);

const GATE_OK = path.join(TMP, "gate-ok.js");
const GATE_RED = path.join(TMP, "gate-red.js");
fs.writeFileSync(GATE_OK, "process.stdout.write('OK 64/64 条门禁通过  1.2s\\n');");
fs.writeFileSync(GATE_RED, "process.stdout.write('FAIL 60/64 条门禁通过\\n');process.exit(1);");
fs.mkdirSync(path.join(TMP, "stubs"), { recursive: true });
const stub = (name, text) => { const f = path.join(TMP, "stubs", name + ".js"); fs.writeFileSync(f, text); return "node " + f; };
const ENV_GREEN = {
  BITBOT_GATE_CMD: "node " + GATE_OK,
  BITBOT_EVAL_CMD: stub("eval", "process.stdout.write('EVAL PASS\\n');"),
  BITBOT_AUDIT_CMD: stub("audit", "process.stdout.write('PASS=47 FAIL=0\\n');"),
  BITBOT_CHECK_CMD: stub("check", "process.stdout.write('PASS=128 FAIL=0\\n');"),
};
resetLogs();
writeFixture("issue-7.json", issue7);
const autoOK = sh(["close", "7", "--auto-evidence", "--commit", HEAD], { env: ENV_GREEN });
ok("P36 close --auto-evidence 现跑门禁 → 关单成功", autoOK.code === 0 && /issue close 7 --reason completed/.test(read("closed.log")), autoOK.out.slice(0, 120));
ok("P36b 证据评论写明是自动取证", /auto-evidence/.test(read("comments/7.md")) || /证据过关/.test(autoOK.out), read("comments/7.md").slice(0, 80));

resetLogs();
writeFixture("issue-7.json", issue7);
const autoRed = sh(["close", "7", "--auto-evidence", "--commit", HEAD], { env: Object.assign({}, ENV_GREEN, { BITBOT_GATE_CMD: "node " + GATE_RED }) });
ok("P37 门禁有红 → 自动取证也不放行（rc=2 且点名 gate_red）", autoRed.code === 2 && /拒绝关单/.test(autoRed.out) && /gate_red/.test(autoRed.out), autoRed.out.slice(0, 120));
ok("P37b 拒了就不调 gh issue close", read("closed.log") === "", read("closed.log"));

/* ---- 第 105 轮：submit = 交验收（摘 building 加 bot:review，贴证据评论，不关单） ---- */
resetLogs();
writeFixture("issue-7.json", issue7);
const subOK = sh(["submit", "7", "--auto-evidence", "--commit", HEAD], { env: ENV_GREEN });
ok("P38 submit --auto-evidence → 加 bot:review、摘 building/planned/queued、不关单",
  subOK.code === 0
    && /issue edit 7 .*--add-label bot:review/.test(read("edits.log"))
    && /--remove-label bot:building,bot:planned,bot:queued/.test(read("edits.log"))
    && read("closed.log") === ""
    && /已提交验收：#7/.test(subOK.out),
  subOK.out.slice(0, 160) + " | edits=" + read("edits.log").trim());
ok("P38b submit 也贴证据评论（评论里带 auto-evidence 取证）",
  /auto-evidence|证据/.test(read("comments/7.md")));

resetLogs();
writeFixture("issue-7.json", issue7);
const subRed = sh(["submit", "7", "--auto-evidence", "--commit", HEAD], { env: Object.assign({}, ENV_GREEN, { BITBOT_GATE_CMD: "node " + GATE_RED }) });
ok("P39 门禁有红 → 拒绝交验收（rc=2、点名 gate_red、不摘标不加 review、不关单）",
  subRed.code === 2 && /拒绝交验收/.test(subRed.out) && /gate_red/.test(subRed.out)
    && read("edits.log") === "" && read("closed.log") === "",
  subRed.out.slice(0, 140));

resetLogs();
writeFixture("issue-7.json", issue7);
const subDry = sh(["submit", "7", "--auto-evidence", "--commit", HEAD, "--dry-run"], { env: ENV_GREEN });
ok("P40 submit --dry-run 不写 GitHub（无 edit / 无评论 / 无 close），输出说明会置待验收",
  subDry.code === 0 && read("edits.log") === "" && read("closed.log") === "" && read("comments/7.md") === ""
    && /待验收/.test(subDry.out),
  subDry.out.slice(0, 140));

const usageOut = sh([]);
ok("P40b 用法里有 submit 两行（--evidence / --auto-evidence）",
  /submit <N> --evidence/.test(usageOut.out) && /submit <N> --auto-evidence/.test(usageOut.out));

resetLogs();
writeFixture("issue-7.json", issue7);
const closeFromReview = sh(["close", "7", "--auto-evidence", "--commit", HEAD], { env: ENV_GREEN });
ok("P40c close 行为不变：从任意在办态（含 review）仍可证据关单，并摘掉 bot:review",
  closeFromReview.code === 0
    && /issue close 7 --reason completed/.test(read("closed.log"))
    && /--remove-label bot:building,bot:planned,bot:queued,bot:review/.test(read("edits.log")),
  read("edits.log").trim());

process.stdout.write("\nPASS=" + pass + " FAIL=" + fail + "\n");
process.exit(fail === 0 ? 0 : 1);
