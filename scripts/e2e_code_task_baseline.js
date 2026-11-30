"use strict";

/**
 * E2E: 真内核 + 本地 stub provider，让 Bot 在自己的工位里修一个真实失败的测试。
 *
 * 这不是“代码工具单测”。它证明整条链路：
 *   model tool call → kernel registry → Host exec_tool → AgentWorkspace
 *   → 真文件 → 真 node --test → 真失败 → apply_patch → 真通过
 *   → code_task 门 → done
 *
 * 运行：node scripts/e2e_code_task_baseline.js
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const { createTurnRunner } = require(path.join(ROOT, "hosts/shared/run_moon_turn"));

let pass = 0;
let fail = 0;
const ok = (id, name) => { pass += 1; console.log("ok", id, name); };
const bad = (id, name, detail) => { fail += 1; console.error("FAIL", id, name, detail || ""); };
const check = (cond, id, name, detail) => (cond ? ok(id, name) : bad(id, name, detail));

const MATH_BAD = "export function add(a, b) {\n  return a - b;\n}\n";
const TEST = `const test = require("node:test");
const assert = require("node:assert");
const { add } = require("../math.js");
test("add", () => { assert.equal(add(2, 2), 4); });
`;
const PATCH = "--- a/math.js\n+++ b/math.js\n@@ -1,3 +1,3 @@\n export function add(a, b) {\n-  return a - b;\n+  return a + b;\n }\n";

const PLAN = [
  { name: "code_task", arguments: { action: "start", task_id: "ct-code", goal: "fix add" } },
  { name: "code_task", arguments: { action: "advance", task_id: "ct-code", to: "plan", note: "read the failing test" } },
  { name: "code_task", arguments: { action: "advance", task_id: "ct-code", to: "patch" } },
  { name: "fs_write", arguments: { path: "math.js", text: MATH_BAD } },
  { name: "fs_write", arguments: { path: "test/math.test.js", text: TEST } },
  { name: "git_init", arguments: {} },
  { name: "run_test", arguments: { command: "node --test test/math.test.js" } },
  { name: "code_task", arguments: { action: "advance", task_id: "ct-code", to: "test", test_result: { ok: false, command: "node --test test/math.test.js", exit_code: 1, summary: "add fails" } } },
  { name: "code_task", arguments: { action: "advance", task_id: "ct-code", to: "fix", note: "operator is wrong" } },
  { name: "apply_patch", arguments: { patch: PATCH } },
  { name: "run_test", arguments: { command: "node --test test/math.test.js" } },
  { name: "code_task", arguments: { action: "advance", task_id: "ct-code", to: "test", test_result: { ok: true, command: "node --test test/math.test.js", exit_code: 0, summary: "1 passed" } } },
  { name: "git_diff", arguments: {} },
  { name: "code_task", arguments: { action: "advance", task_id: "ct-code", to: "diff_review", note: "diff is only the operator" } },
  { name: "code_task", arguments: { action: "advance", task_id: "ct-code", to: "done" } },
];

function sseText(text) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
}
function sseTool(name, args, id) {
  const payload = { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] };
  return `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`;
}
function observations(body) {
  return (Array.isArray(body.messages) ? body.messages : []).filter((m) => m && m.role === "tool").length;
}
function lastUser(body) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) if (msgs[i] && msgs[i].role === "user") return String(msgs[i].content || "");
  return "";
}

function classify(body) {
  const seen = observations(body);
  const text = lastUser(body);
  if (text.includes("E2E-CODE-TASK")) {
    if (seen >= PLAN.length) return { kind: "text", text: "测试已通过，diff 已看，任务完成。" };
    const step = PLAN[seen];
    return { kind: "tool", name: step.name, arguments: JSON.stringify(step.arguments), id: "code-" + seen };
  }
  return { kind: "text", text: "default" };
}

function startStub() {
  const posts = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let parsed = {};
      try { parsed = JSON.parse(body || "{}"); } catch (_) { parsed = {}; }
      posts.push(parsed);
      const scene = classify(parsed);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(scene.kind === "tool" ? sseTool(scene.name, JSON.parse(scene.arguments), scene.id) : sseText(scene.text));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, posts, port: server.address().port })));
}

function findKernelBinary() {
  const env = String(process.env.BITBOT_KERNEL_BIN || "").trim();
  if (env && fs.existsSync(env)) return env;
  for (const profile of ["debug", "release"]) {
    for (const name of ["desktop_turn", "desktop_turn.exe"]) {
      const p = path.join(ROOT, "_build", "native", profile, "build", "cmd", "desktop_turn", name);
      if (fs.existsSync(p)) return p;
    }
  }
  return "";
}

function assistantText(parsed) {
  const msgs = Array.isArray(parsed && parsed.messages) ? parsed.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) if (msgs[i] && msgs[i].role === "assistant") return String(msgs[i].text || "");
  return "";
}

function readTrace(dataRoot, turnId) {
  const file = path.join(dataRoot, "traces", String(turnId).replace(/[^A-Za-z0-9._-]/g, "_") + ".json");
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return null; }
}

async function main() {
  const kernelBin = findKernelBinary();
  if (!kernelBin) {
    console.error("FAIL E2E-0 no compiled kernel. Run `moon build --target native`.");
    process.exit(1);
  }
  process.env.BITBOT_KERNEL_BIN = kernelBin;
  const stub = await startStub();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-e2e-code-"));
  const dataRoot = path.join(tmpRoot, "data");
  fs.mkdirSync(dataRoot, { recursive: true });

  process.env.BITBOT_LLM_BASE_URL = `http://127.0.0.1:${stub.port}/v1`;
  process.env.BITBOT_LLM_API_KEY = "stub-key";
  process.env.BITBOT_LLM_MODEL = "stub-model";
  process.env.BITBOT_LLM_STREAM = "1";
  delete process.env.BITBOT_LEGACY_CHAT_EFFECT;

  const runner = createTurnRunner(ROOT, { dataRoot });
  runner.ffi.setLlmStreamHandler(() => {});

  const res = await runner.runTurn("E2E-CODE-TASK 修一下 add 的测试", {
    turnId: "e2e-code-1",
    botId: "bot-coder",
    sessionId: "e2e-code-s1",
    timeoutMs: 240000,
  });

  check(res && res.ok === true, "E2E-1", "回合成功", JSON.stringify(res).slice(0, 300));
  check(assistantText(res).includes("任务完成"), "E2E-2", "模型如实收尾", (res || {}).assistant);

  const trace = readTrace(dataRoot, "e2e-code-1");
  const tools = (trace && trace.tools) || [];
  const names = tools.map((t) => t.tool_name);
  check(names.includes("code_task"), "E2E-3", "code_task 进了真 trace", names.join(","));
  check(names.includes("fs_write"), "E2E-4", "fs_write 进了真 trace", names.join(","));
  check(names.filter((n) => n === "run_test").length === 2, "E2E-5", "run_test 跑了两次", names.join(","));
  check(names.includes("apply_patch"), "E2E-6", "apply_patch 进了真 trace", names.join(","));
  check(names.includes("git_diff"), "E2E-7", "git_diff 进了真 trace", names.join(","));

  const taskFile = path.join(dataRoot, "code_tasks", "ct-code.json");
  check(fs.existsSync(taskFile), "E2E-8", "code_task 落盘");
  const task = JSON.parse(fs.readFileSync(taskFile, "utf8"));
  check(task.state === "done", "E2E-9", "code_task 终态 done", task.state);
  check(task.fix_count === 1, "E2E-10", "只修了 1 次", String(task.fix_count));
  check(Array.isArray(task.history) && task.history.length >= 8, "E2E-11", "history 保留", String(task.history && task.history.length));
  check(task.last_test && task.last_test.ok === true, "E2E-12", "最后一次测试是绿的");

  const ws = path.join(dataRoot, "workspaces", "bot-coder", "default");
  check(fs.existsSync(path.join(ws, "math.js")), "E2E-13", "工位文件真实存在");
  check(fs.readFileSync(path.join(ws, "math.js"), "utf8").includes("return a + b;"), "E2E-14", "文件真的被修了");
  check(fs.existsSync(path.join(ws, ".git")), "E2E-15", "工位有独立 git 仓库");

  stub.server.close();
  console.log(`\ne2e_code_task_baseline pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main().catch((err) => { console.error("FAIL E2E-FATAL", err && err.stack ? err.stack : err); process.exit(1); });
