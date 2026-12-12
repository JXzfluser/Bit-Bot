"use strict";

/**
 * Gate: Code tools v0 + CodeTask v0.
 *
 * 证明“手”真的接在工位上，而不是模型口头承诺：
 *   1. fs_write/fs_list/Read 在工位内工作；
 *   2. ../ 与绝对路径出不去；
 *   3. apply_patch 上下文不匹配时一个字节都不改；
 *   4. git_init 能建基线，git_diff 能看见 patch；
 *   5. run_test 真的跑测试、真的失败、真的通过；
 *   6. run_test 拒绝非测试命令和 shell 串联；
 *   7. code_task 只在测试绿了之后允许 diff_review；
 *   8. diff 没看不能 done；
 *   9. fix 最多 3 次；
 *  10. 两个 Bot 的工位互不可见。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const wire = require(path.resolve(__dirname, "../hosts/shared/agent_loop_product_wire"));

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

function state(root, botId, wsId) {
  return {
    ffi: { DATA_ROOT: root },
    dataRoot: root,
    botId: botId || "bot-a",
    workspaceId: wsId || "task-1",
    taskSig: "room-1|msg-1",
    roomId: "room-1",
  };
}

async function call(st, name, args) {
  return wire.execProductTool({ name, arguments: JSON.stringify(args || {}) }, st);
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-code-"));
  const a = state(root, "bot-a", "task-1");
  const b = state(root, "bot-b", "task-1");

  // 1-2. Write / list / read within the station.
  const w = await call(a, "fs_write", { path: "math.js", text: "export function add(a, b) {\n  return a - b;\n}\n" });
  check(w.output.includes('"ok":true'), "T1 fs_write ok", w.output);
  const l = await call(a, "fs_list", {});
  const lp = JSON.parse(l.output);
  check(lp.ok && lp.files.some((f) => f.rel === "math.js"), "T2 fs_list sees math.js", l.output);
  const r = await call(a, "Read", { path: "math.js" });
  check(r.output.includes("return a - b"), "T3 Read is station-relative", r.output.slice(0, 120));

  const esc = await call(a, "fs_write", { path: "../escape.txt", text: "nope" });
  check(JSON.parse(esc.output).error === "path_outside_workspace", "T4 ../ rejected", esc.output);
  const abs = await call(a, "fs_write", { path: "/tmp/escape.txt", text: "nope" });
  check(JSON.parse(abs.output).error === "path_outside_workspace", "T5 absolute path rejected", abs.output);

  // 3. Patch success and mismatch.
  await call(a, "fs_write", { path: "test/math.test.js", text:
`const test = require("node:test");
const assert = require("node:assert");
const { add } = require("../math.js");
test("add", () => { assert.equal(add(2, 2), 4); });
` });
  const patch = `--- a/math.js\n+++ b/math.js\n@@ -1,3 +1,3 @@\n export function add(a, b) {\n-  return a - b;\n+  return a + b;\n }\n`;
  const badPatch = patch.replace("return a + b;", "return a * b;").replace("return a - b;", "return a / b;");
  const beforeBad = fs.readFileSync(path.join(root, "workspaces/bot-a/task-1/math.js"), "utf8");
  const pBad = await call(a, "apply_patch", { patch: badPatch });
  check(JSON.parse(pBad.output).ok === false && JSON.parse(pBad.output).error.startsWith("patch_context_mismatch"), "T6 bad patch refused", pBad.output);
  check(fs.readFileSync(path.join(root, "workspaces/bot-a/task-1/math.js"), "utf8") === beforeBad, "T7 bad patch changed nothing");

  const p = await call(a, "apply_patch", { patch });
  check(JSON.parse(p.output).ok === true, "T8 patch applied", p.output);
  const after = await call(a, "Read", { path: "math.js" });
  check(after.output.includes("return a + b;"), "T9 patch content visible", after.output);

  // 4. Git.
  const gi = await call(a, "git_init", {});
  check(JSON.parse(gi.output).ok === true, "T10 git_init ok", gi.output);
  const gs = await call(a, "git_status", {});
  check(JSON.parse(gs.output).ok === true && JSON.parse(gs.output).stdout.includes("##"), "T11 git_status ok", gs.output);
  // 5. Run tests: fail first, then pass after patch.
  // Revert math.js to the failing baseline using a patch.
  const revert = `--- a/math.js\n+++ b/math.js\n@@ -1,3 +1,3 @@\n export function add(a, b) {\n-  return a + b;\n+  return a - b;\n }\n`;
  await call(a, "apply_patch", { patch: revert });
  const gd = await call(a, "git_diff", {});
  check(JSON.parse(gd.output).ok === true && JSON.parse(gd.output).stdout.includes("+  return a - b;"), "T12 git_diff sees patch", gd.output);
  const t1 = await call(a, "run_test", { command: "node --test test/math.test.js" });
  const t1p = JSON.parse(t1.output);
  check(t1p.ok === false && t1p.error === "test_failed", "T13 run_test really fails", t1.output.slice(0, 300));
  await call(a, "apply_patch", { patch });
  const t2 = await call(a, "run_test", { command: "node --test test/math.test.js" });
  const t2p = JSON.parse(t2.output);
  check(t2p.ok === true && t2p.exit_code === 0, "T14 run_test really passes", t2.output.slice(0, 300));

  const badCmd = await call(a, "run_test", { command: "node -e 'process.exit(0)'" });
  check(JSON.parse(badCmd.output).error.startsWith("run_test_only"), "T15 non-test command refused", badCmd.output);
  const shellCmd = await call(a, "run_test", { command: "node --test test/math.test.js; rm -rf ." });
  check(JSON.parse(shellCmd.output).error === "run_test_refuses_shell_operators", "T16 shell operators refused", shellCmd.output);

  // 6. CodeTask.
  const st1 = await call(a, "code_task", { action: "start", task_id: "ct-1", goal: "fix add" });
  const st1p = JSON.parse(st1.output);
  check(st1p.ok && st1p.task.state === "inspect", "T17 code_task starts in inspect", st1.output);
  const plan = await call(a, "code_task", { action: "advance", task_id: "ct-1", to: "plan", note: "look" });
  check(JSON.parse(plan.output).ok, "T18 inspect -> plan", plan.output);
  const patchPhase = await call(a, "code_task", { action: "advance", task_id: "ct-1", to: "patch" });
  check(JSON.parse(patchPhase.output).ok, "T19 plan -> patch", patchPhase.output);
  const testFail = await call(a, "code_task", { action: "advance", task_id: "ct-1", to: "test", test_result: { ok: false, command: "node --test", exit_code: 1, summary: "1 failing" } });
  check(JSON.parse(testFail.output).ok, "T20 patch -> test", testFail.output);
  const earlyGreen = await call(a, "code_task", { action: "advance", task_id: "ct-1", to: "diff_review" });
  check(JSON.parse(earlyGreen.output).error === "tests_not_green", "T21 red tests cannot diff_review", earlyGreen.output);
  const fix1 = await call(a, "code_task", { action: "advance", task_id: "ct-1", to: "fix" });
  check(JSON.parse(fix1.output).ok && JSON.parse(fix1.output).task.fix_count === 1, "T22 test fail -> fix 1", fix1.output);
  const testPass = await call(a, "code_task", { action: "advance", task_id: "ct-1", to: "test", test_result: { ok: true, command: "node --test", exit_code: 0 } });
  check(JSON.parse(testPass.output).ok, "T23 fix -> test pass", testPass.output);
  const diffReview = await call(a, "code_task", { action: "advance", task_id: "ct-1", to: "diff_review" });
  check(JSON.parse(diffReview.output).ok && JSON.parse(diffReview.output).task.diff_reviewed === true, "T24 green -> diff_review", diffReview.output);
  const done = await call(a, "code_task", { action: "advance", task_id: "ct-1", to: "done" });
  check(JSON.parse(done.output).ok && JSON.parse(done.output).task.state === "done", "T25 diff_review -> done", done.output);
  const closed = await call(a, "code_task", { action: "advance", task_id: "ct-1", to: "patch" });
  check(JSON.parse(closed.output).error === "task_closed", "T26 closed task cannot reopen", closed.output);

  // 7. Fix limit: 3 fixes, 4th rejected.
  const st2 = await call(a, "code_task", { action: "start", task_id: "ct-2" });
  await call(a, "code_task", { action: "advance", task_id: "ct-2", to: "plan" });
  await call(a, "code_task", { action: "advance", task_id: "ct-2", to: "patch" });
  await call(a, "code_task", { action: "advance", task_id: "ct-2", to: "test", test_result: { ok: false } });
  for (let i = 0; i < 3; i++) {
    const f = await call(a, "code_task", { action: "advance", task_id: "ct-2", to: "fix" });
    check(JSON.parse(f.output).ok, "T27 fix " + (i + 1) + " allowed", f.output);
    const t = await call(a, "code_task", { action: "advance", task_id: "ct-2", to: "test", test_result: { ok: false } });
    check(JSON.parse(t.output).ok, "T28 retest " + (i + 1) + " recorded", t.output);
  }
  const fourth = await call(a, "code_task", { action: "advance", task_id: "ct-2", to: "fix" });
  check(JSON.parse(fourth.output).error === "fix_limit_reached", "T29 fourth fix refused", fourth.output);

  // 8. Workspace isolation: B must have its own station first, otherwise
  // Read legitimately falls back to the repo.
  await call(b, "fs_write", { path: "own.js", text: "// b\n" });
  const bRead = await call(b, "Read", { path: "math.js" });
  check(bRead.output === "read: ENOENT" || bRead.output.includes("ENOENT"), "T30 bot B cannot read bot A", bRead.output);

  // 9. Audit history is present.
  const status = await call(a, "code_task", { action: "status", task_id: "ct-1" });
  const hist = JSON.parse(status.output).task.history;
  check(Array.isArray(hist) && hist.length >= 7, "T31 code_task history retained", String(hist && hist.length));
  check(hist.every((h) => h.at && h.to), "T32 every history row has at/to");

  // 10. Search：代码任务没有 grep 时的唯一出口（只读、限域、限结果）。
  await call(a, "fs_write", { path: "src/a.js", text: "const needle = 1;\n// needle again\n" });
  await call(a, "fs_write", { path: "src/b.txt", text: "one needle here\n" });
  await call(a, "fs_write", { path: "node_modules/x.js", text: "needle must be skipped\n" });
  fs.writeFileSync(path.join(lp.root, "bin.dat"), Buffer.from([0, 1, 2, 110, 101, 101, 100, 108, 101]));
  const s1 = JSON.parse((await call(a, "Search", { pattern: "needle" })).output);
  check(s1.ok && s1.count === 3, "T33 Search 找到三处命中", JSON.stringify({ count: s1.count, hits: (s1.hits || []).map((h) => h.path) }));
  check((s1.hits || []).every((h) => !h.path.startsWith("node_modules/") && h.path !== "bin.dat"), "T34 跳过 node_modules 与二进制", JSON.stringify((s1.hits || []).map((h) => h.path)));
  check((s1.hits || []).every((h) => Number.isInteger(h.line) && h.line > 0), "T35 命中带行号");
  const s2 = JSON.parse((await call(a, "Search", { pattern: "needle", path: "../" })).output);
  check(s2.error === "path_outside_workspace", "T36 Search 出不了工位", JSON.stringify(s2));
  const s3 = JSON.parse((await call(a, "Search", { pattern: "needle", max_results: 1 })).output);
  check(s3.ok && s3.count === 1 && s3.truncated === true, "T37 命中上限截断并如实标 truncated", JSON.stringify({ count: s3.count, truncated: s3.truncated }));
  const s4 = JSON.parse((await call(a, "Search", { pattern: "needle(" })).output);
  check(s4.ok && s4.literal_fallback === true, "T38 非法正则退回字面量并标记", JSON.stringify({ ok: s4.ok, lit: s4.literal_fallback }));
  const s5 = JSON.parse((await call(a, "Search", { pattern: "zzz-not-there" })).output);
  check(s5.ok && s5.count === 0 && /没有命中/.test(String(s5.hint)), "T39 没命中就如实说没命中", String(s5.hint || "").slice(0, 40));
  const s6 = JSON.parse((await call(a, "Search", {})).output);
  check(s6.error === "search_needs_pattern", "T40 缺 pattern 明确报错", JSON.stringify(s6));

  console.log("prove_code_tools pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); });
