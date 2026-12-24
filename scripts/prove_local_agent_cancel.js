#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_cancel.js — 外援回合「真的停得下来，也停得诚实」门禁（第 337 轮）。
 *
 * CX-01 按下停止：回合在几秒内真的结束（不死等 30s 假任务）。
 * CX-02 停得诚实：ok=false / error_code=cancelled / 助手话是「已取消」，不给假成功。
 * CX-03 过程不丢：已经跑过的步骤与文件仍在 local_agent_run 里（面板能显示它做过什么）。
 * CX-04 进程真死：子进程在回合结束后已不存在（没有留在后台继续跑）。
 * CX-05 超时同样留过程：超时判失败，但已经做过的步骤照样带回。
 * CX-06 不写坏数据：停一轮不改 bots.json（配置是用户资产）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const chat = require("../hosts/shared/local_agent/chat");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-local-cancel-"));
const PID_FILE = path.join(TMP, "child.pid");
const WORK = path.join(TMP, "work");
fs.mkdirSync(WORK, { recursive: true });

function writeBin(name, source) {
  const js = path.join(TMP, name + ".cjs");
  fs.writeFileSync(js, source, "utf8");
  const sh = path.join(TMP, name);
  const q = (s) => "'" + String(s).replace(/'/g, "'\"'\"'") + "'";
  fs.writeFileSync(sh, "#!/bin/sh\nexec " + q(process.execPath) + " " + q(js) + ' "$@"\n', { mode: 0o755 });
  fs.chmodSync(sh, 0o755);
  return sh;
}

/* 慢任务：先报一步 write，再挂 30 秒不动 —— 只有真的杀掉进程，回合才会提前结束。 */
const slowBin = writeBin("pi-slow", `
"use strict";
const fs = require("fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  try { fs.writeFileSync(process.env.BITBOT_CANCEL_PID_FILE, String(process.pid)); } catch (_) {}
  out({ type: "session", id: "pi-cancel-session", cwd: process.cwd() });
  out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "先改一个文件" } });
  out({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", toolCall: { id: "c1", name: "write", arguments: { path: "stop-me.txt", content: "half" } } } });
  out({ type: "tool_execution_start", toolCallId: "c1", toolName: "write", args: { path: "stop-me.txt" } });
  out({ type: "tool_execution_end", toolCallId: "c1", toolName: "write", result: { content: [{ type: "text", text: "written" }] }, isError: false });
  try { fs.writeFileSync(process.cwd() + "/stop-me.txt", "half done", "utf8"); } catch (_) {}
  setTimeout(() => {
    out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "LATE_SHOULD_NOT_APPEAR" }], stopReason: "stop" } });
  }, 30000);
});
`);

const bot = {
  id: "pi-cancel",
  name: "Pi 慢活",
  job: "代码助手",
  kind: "local_agent",
  engine: "pi",
  permission: "workspace",
  modelSource: "follow",
  cwd: WORK,
};
const surface = { loadBots: () => ({ bots: [bot] }) };

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (_) { return false; }
}

(async () => {
  process.env.BITBOT_LOCAL_AGENT_PI_BIN = slowBin;
  process.env.BITBOT_CANCEL_PID_FILE = PID_FILE;
  const botsPath = path.join(TMP, "desktop", "bots.json");
  fs.mkdirSync(path.dirname(botsPath), { recursive: true });
  const botsBefore = JSON.stringify({ bots: [bot] }, null, 2);
  fs.writeFileSync(botsPath, botsBefore, "utf8");

  /* CX-01 / CX-02 / CX-03 / CX-04 —— 中途按下停止 */
  let release = () => {};
  const cancelPromise = new Promise((r) => { release = r; });
  const t0 = Date.now();
  setTimeout(() => release(), 700);
  const r = await chat.runDmTurn({
    surface,
    botId: "pi-cancel",
    sessionId: "sess-cancel",
    text: "跑一个慢任务",
    history: [],
    dataRoot: TMP,
    timeoutMs: 30000,
    cancelPromise,
  });
  const dt = Date.now() - t0;
  check(dt < 5000, "CX-01 按下停止后回合很快结束（不等 30s 假任务）", "耗时 " + dt + "ms");
  check(r.ok === false, "CX-02 停止的回合不报成功", JSON.stringify(r.ok));
  check(r.error_code === "cancelled" && r.cancelled === true, "CX-02 error_code=cancelled", JSON.stringify({ code: r.error_code, cancelled: r.cancelled }));
  const msg = (r.messages || [])[0] || {};
  check(/取消|停止/.test(String(msg.text || "")), "CX-02 助手话如实说停了", msg.text);
  check(!/LATE_SHOULD_NOT_APPEAR/.test(JSON.stringify(msg)), "CX-02 被杀掉的引擎没有补出「完成」正文", JSON.stringify(msg).slice(0, 200));
  check(msg.retryable === false, "CX-02 自己停的不摆「重试」（不是失败）", JSON.stringify(msg.retryable));
  const run = msg.local_agent_run || null;
  check(!!run && run.engine === "pi", "CX-03 停止的这轮仍带回工作过程", JSON.stringify(run && run.engine));
  check(!!run && Array.isArray(run.steps) && run.steps.length >= 1 && run.steps.some((s) => s && s.name === "write"),
    "CX-03 已经跑过的那一步没丢", JSON.stringify(run && run.steps));
  check(!!run && String(run.cwd || "") !== "" && fs.realpathSync(run.cwd) === fs.realpathSync(WORK), "CX-03 面板能拿到工作目录（撤销要用）", run && run.cwd);
  check(!!run && Array.isArray(run.files) && run.files.some((f) => f && f.path === "stop-me.txt"),
    "CX-03 已改的文件仍在过程里（带 diff 的前置字段）", JSON.stringify(run && run.files));

  let pid = 0;
  try { pid = Number(fs.readFileSync(PID_FILE, "utf8")); } catch (_) { pid = 0; }
  check(pid > 0, "CX-04 子进程确实启动过（pid 已记录）", String(pid));
  await new Promise((res) => setTimeout(res, 2600)); // SIGTERM → 2s SIGKILL 兜底
  check(pid > 0 && alive(pid) === false, "CX-04 子进程已真的结束，没有留在后台", "pid " + pid);

  /* CX-05 —— 超时也留过程 */
  let release2 = () => {};
  const never = new Promise((r) => { release2 = r; });
  const t1 = Date.now();
  const r2 = await chat.runDmTurn({
    surface,
    botId: "pi-cancel",
    sessionId: "sess-timeout",
    text: "再跑一个慢任务",
    history: [],
    dataRoot: TMP,
    timeoutMs: 900,
    cancelPromise: never,
  });
  const dt2 = Date.now() - t1;
  check(dt2 < 6000, "CX-05 超时按超时收束（不无限等）", "耗时 " + dt2 + "ms");
  check(r2.ok === false && r2.error_code === "room_turn_timeout", "CX-05 超时错误码归一", JSON.stringify({ code: r2.error_code }));
  const msg2 = (r2.messages || [])[0] || {};
  const run2 = msg2.local_agent_run || null;
  check(!!run2 && Array.isArray(run2.steps) && run2.steps.length >= 1, "CX-05 超时也带回已经做过的步骤", JSON.stringify(run2 && run2.steps));
  release2();

  /* CX-06 —— 不改用户配置 */
  check(fs.readFileSync(botsPath, "utf8") === botsBefore, "CX-06 停止一轮不改 bots.json", "bots.json 变了");

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log("\nprove_local_agent_cancel: " + (fail ? "FAIL" : "PASS") + " — " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error("prove_local_agent_cancel 崩了：" + ((err && err.stack) || err));
  process.exit(1);
});
