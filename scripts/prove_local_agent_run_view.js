#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_run_view.js — 外援「工作过程」面板门禁（第 330 轮）。
 *
 * RV-01 run_view 归一：步骤/文件字段、状态映射、体积封顶、空输入返回 null。
 * RV-02 diff 取证：真 git 仓库里改动的文件拿到 +/- 行；新建文件也能看到内容；
 *       非仓库/目录外路径安静返回空串（不伪造 diff）。
 * RV-03 单聊串起来：真 Pi fake CLI 跑一轮后，助手消息带 local_agent_run，
 *       步骤来自真实工具事件，文件带真实 diff；纯正文回合不挂空面板。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { buildRunView, MAX_STEPS, MAX_DIFF } = require("../hosts/shared/local_agent/run_view");
const { fillDiffs } = require("../hosts/shared/local_agent/diff");
const chat = require("../hosts/shared/local_agent/chat");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-la-run-"));
const LOG = path.join(TMP, "fake.log");

function writeFake(name, source) {
  const js = path.join(TMP, name + ".cjs");
  fs.writeFileSync(js, source, "utf8");
  const sh = path.join(TMP, name);
  const q = (s) => "'" + String(s).replace(/'/g, "'\"'\"'") + "'";
  fs.writeFileSync(sh, "#!/bin/sh\nexec " + q(process.execPath) + " " + q(js) + ' "$@"\n', { mode: 0o755 });
  fs.chmodSync(sh, 0o755);
  return sh;
}

const fakePi = writeFake("pi-run-fake", `
"use strict";
const fs = require("fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  try { fs.appendFileSync(process.env.BITBOT_CHAT_FAKE_LOG, JSON.stringify({ prompt: input }) + "\\n"); } catch (_) {}
  const out = (o) => console.log(JSON.stringify(o));
  out({ type: "session", id: "run-view-session", cwd: process.cwd() });
  if (/WRITE_FILE/.test(input)) {
    out({ type: "tool_execution_start", toolName: "read", args: { path: "note.txt" } });
    out({ type: "tool_execution_end", toolName: "read", isError: false, result: "ok" });
    fs.writeFileSync(process.cwd() + "/run-view.txt", "hello run view", "utf8");
    out({ type: "tool_execution_start", toolName: "write", args: { path: "run-view.txt" } });
    out({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", toolCall: { name: "write", arguments: { path: "run-view.txt" } } } });
    out({ type: "tool_execution_end", toolName: "write", isError: false, result: "ok" });
    out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "RUN_VIEW_OK wrote file" } });
  } else {
    out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "RUN_VIEW_PLAIN" } });
  }
  out({ type: "agent_end" });
});
`);

(async () => {
  /* RV-01 归一与封顶 */
  {
    const empty = buildRunView({ engine: "pi", worklog: [], changedFiles: [] });
    check(empty === null, "RV-01 没有步骤也没有文件时返回 null（不挂空面板）", JSON.stringify(empty));

    const long = "x".repeat(400);
    const many = [];
    for (let i = 0; i < 40; i++) many.push({ kind: "tool", name: "tool" + i, status: i === 0 ? "done" : "failed", summary: long });
    const files = [];
    for (let i = 0; i < 20; i++) files.push({ path: "/tmp/f" + i + ".js", kind: i === 0 ? "add" : "edit", diff: long });
    const rv = buildRunView({ engine: "claude", worklog: many, changedFiles: files });
    check(rv && rv.steps.length === MAX_STEPS && rv.stepCount === MAX_STEPS, "RV-01 步骤封顶 " + MAX_STEPS + " 条", rv && rv.steps.length);
    check(rv && rv.files.length === 8 && rv.fileCount === 8, "RV-01 文件封顶 8 个", rv && rv.files.length);
    check(rv.steps[0].status === "ok" && rv.steps[1].status === "fail", "RV-01 done→ok / failed→fail 状态归一", JSON.stringify(rv.steps.slice(0, 2)));
    check(rv.steps[0].summary.length <= 160 && rv.files[0].diff.length <= MAX_DIFF, "RV-01 摘要与 diff 截断", rv.steps[0].summary.length + "/" + rv.files[0].diff.length);
    check(rv.files[0].kind === "add" && rv.files[1].kind === "edit", "RV-01 文件类型归一", JSON.stringify(rv.files.slice(0, 2).map((f) => f.kind)));
    const plan = buildRunView({ worklog: [{ kind: "plan", name: "先看 README", status: "completed" }] });
    check(plan && plan.steps[0].kind === "plan" && plan.steps[0].status === "ok" && plan.steps[0].name === "先看 README", "RV-01 计划步骤保留文本并归一状态", JSON.stringify(plan && plan.steps[0]));
  }

  /* RV-02 真实 diff */
  {
    const repo = path.join(TMP, "repo");
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n", "utf8");
    execFileSync("git", ["-C", repo, "init", "-q"]);
    execFileSync("git", ["-C", repo, "add", "a.txt"]);
    execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
    fs.writeFileSync(path.join(repo, "a.txt"), "one\ntwo-changed\n", "utf8");
    fs.writeFileSync(path.join(repo, "new.txt"), "brand new\n", "utf8");

    const filled = await fillDiffs(repo, [
      { path: path.join(repo, "a.txt"), kind: "edit", diff: "" },
      { path: "new.txt", kind: "add", diff: "" },
      { path: path.join(TMP, "outside.txt"), kind: "edit", diff: "" },
    ]);
    check(/-\s*two/.test(filled[0].diff) && /\+\s*two-changed/.test(filled[0].diff), "RV-02 已跟踪文件拿到真实 +/- 行", filled[0].diff.slice(0, 200));
    check(/brand new/.test(filled[1].diff), "RV-02 新文件也能看到内容", filled[1].diff.slice(0, 200));
    check(filled[2].diff === "", "RV-02 目录外路径不伪造 diff", filled[2].diff);
    const kept = await fillDiffs(repo, [{ path: "new.txt", kind: "add", diff: "@@ 已有 patch" }]);
    check(kept[0].diff === "@@ 已有 patch", "RV-02 引擎自带的 diff 不被覆盖", kept[0].diff);
  }

  /* RV-03 单聊串起来 */
  {
    process.env.BITBOT_LOCAL_AGENT_PI_BIN = fakePi;
    process.env.BITBOT_CHAT_FAKE_LOG = LOG;
    delete process.env.BITBOT_DATA_ROOT;
    const bot = {
      id: "pi-1",
      name: "Pi 助手",
      job: "代码助手",
      description: "负责小改动",
      prompt: "",
      kind: "local_agent",
      engine: "pi",
      permission: "plan",
      modelSource: "follow",
      cwd: TMP,
    };
    const surface = { loadBots: () => ({ bots: [bot] }) };
    const r = await chat.runDmTurn({
      surface,
      botId: "pi-1",
      sessionId: "sess-rv",
      text: "WRITE_FILE 写个文件",
      history: [],
      timeoutMs: 10000,
    });
    const msg = (r.messages || [])[0] || {};
    check(r.ok === true && msg.local_agent_run && msg.local_agent_run.engine === "pi", "RV-03 助手消息带工作过程面板数据", JSON.stringify(msg.local_agent_run && msg.local_agent_run.engine));
    const run = msg.local_agent_run || {};
    check(Array.isArray(run.steps) && run.steps.length >= 2 && run.steps.some((s) => s.name === "write" && s.status === "ok"), "RV-03 步骤来自真实工具事件", JSON.stringify(run.steps));
    check(Array.isArray(run.files) && run.files.length === 1 && /run-view\.txt$/.test(run.files[0].path), "RV-03 文件改动进面板", JSON.stringify(run.files && run.files.map((f) => f.path)));
    check(/hello run view/.test(String(run.files[0].diff || "")), "RV-03 面板里的 diff 是真实内容", String(run.files[0].diff || "").slice(0, 200));

    const r2 = await chat.runDmTurn({ surface, botId: "pi-1", sessionId: "sess-rv2", text: "只回一句话", history: [], timeoutMs: 10000 });
    const msg2 = (r2.messages || [])[0] || {};
    check(r2.ok === true && !msg2.local_agent_run, "RV-03 纯正文回合不挂空面板", JSON.stringify(msg2.local_agent_run));
  }

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log("\nprove_local_agent_run_view: " + (fail ? "FAIL" : "PASS") + " — " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
