#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_room.js — 本地 Agent Phase 1 切片 B2/C 门禁。
 *
 * LR-01 Claude adapter：stdin 提示词 + stream-json → 统一事件（正文/工具/usage）。
 * LR-02 Codex adapter：exec --json → 统一事件（命令/文件改动/正文/usage）。
 * LR-03 权限映射：plan/workspace/ask 不越权（ask 在最保守档）。
 * LR-04 超时终止：adapter 到点收到 timeout 事件，且子进程退出（不挂后台）。
 * LR-05 外援 Bot 创建：只写 bots.json，带 kind/engine/cwd/permission；非法规格拒绝。
 * LR-06 群聊分支：kind=local_agent 的成员走真实 CLI，不调用内置 runTurn；
 *       正文/变更文件回到群回合结果，普通 host 成员仍走 runTurn。
 * LR-07 Pi / OpenCode adapter：JSONL 事件 → 统一事件、工具/文件/usage、权限映射。
 * LR-08 群里被停下的一棒：ok=false + cancelled，但仍带回已做过的步骤与文件（按房间档收体积）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const eventsMod = require("../hosts/shared/local_agent/events");
const runner = require("../hosts/shared/local_agent/runner");
const botSpec = require("../hosts/shared/local_agent_bot");
const adapters = require("../hosts/shared/local_agent/adapters");
const botStore = require("../hosts/shared/local_agent/bot_store");
const roomRuntimeMod = require("../hosts/shared/room_runtime");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-local-room-"));
function writeFake(name, body) {
  const p = path.join(TMP, name);
  fs.writeFileSync(p, "#!/usr/bin/env node\n" + body + "\n", "utf8");
  fs.chmodSync(p, 0o755);
  return p;
}

const fakeClaude = writeFake("claude-fake", `
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  const prompt = Buffer.concat(chunks).toString("utf8");
  if (/SLEEP/.test(prompt)) { setTimeout(() => {}, 5000); return; }
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-1", cwd: process.cwd(), model: "fake-claude" }));
  console.log(JSON.stringify({ type: "assistant", message: { content: [
    { type: "text", text: "正在查看" },
    { type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.js" } },
    { type: "tool_use", id: "t2", name: "Write", input: { file_path: "src/b.js", content: "x" } }
  ] } }));
  console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: false, content: "ok" }, { type: "tool_result", tool_use_id: "t2", is_error: false, content: "written" }] } }));
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "CLAUDE DONE " + prompt.length, session_id: "sess-1", usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0.01 }));
});
`);
/* 慢任务：先报一步写入，再挂住 —— 只有 cancelPromise 进来才会结束。 */
const fakeClaudeSlow = writeFake("claude-slow", `
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-slow", cwd: process.cwd(), model: "fake-claude" }));
  console.log(JSON.stringify({ type: "assistant", message: { content: [
    { type: "text", text: "先改一个文件" },
    { type: "tool_use", id: "s1", name: "Write", input: { file_path: "src/stop.js", content: "x" } }
  ] } }));
  console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "s1", is_error: false, content: "written" }] } }));
  try { require("fs").writeFileSync(process.cwd() + "/src/stop.js", "half", "utf8"); } catch (_) {}
  setTimeout(() => {}, 30000);
});
`);
const fakeCodex = writeFake("codex-fake", `
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  console.log(JSON.stringify({ type: "thread.started", thread_id: "thr-1" }));
  console.log(JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "npm test", status: "completed", exit_code: 0, aggregated_output: "green" } }));
  console.log(JSON.stringify({ type: "item.completed", item: { type: "file_change", changes: [{ path: "src/a.js", kind: "update" }] } }));
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "CODEX DONE" } }));
  console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 20, output_tokens: 7 } }));
});
`);

const fakePi = writeFake("pi-fake", `
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  const prompt = Buffer.concat(chunks).toString("utf8");
  console.log(JSON.stringify({ type: "session", version: 3, id: "pi-sess-1", cwd: process.cwd() }));
  console.log(JSON.stringify({ type: "message_start", message: { role: "assistant", model: "fake-pi" } }));
  console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "PI " + prompt.length } }));
  console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", toolCall: { id: "c1", name: "write", arguments: { path: "src/pi.js", content: "x" } } } }));
  console.log(JSON.stringify({ type: "tool_execution_start", toolCallId: "c1", toolName: "write", args: { path: "src/pi.js" } }));
  console.log(JSON.stringify({ type: "tool_execution_end", toolCallId: "c1", toolName: "write", result: { content: [{ type: "text", text: "written" }] }, isError: false }));
  console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", model: "fake-pi", content: [{ type: "text", text: "PI " + prompt.length }], usage: { totalTokens: 18, cost: { total: 0.002 } }, stopReason: "stop" } }));
  console.log(JSON.stringify({ type: "agent_end", messages: [] }));
});
`);
const fakeOpencode = writeFake("opencode-fake", `
console.log(JSON.stringify({ type: "step_start", sessionID: "oc-sess-1", part: { type: "step-start" } }));
console.log(JSON.stringify({ type: "tool_use", sessionID: "oc-sess-1", part: { type: "tool", tool: "bash", state: { status: "completed", input: { command: "echo ok" }, output: "ok", metadata: { exit: 0 } } } }));
console.log(JSON.stringify({ type: "step_finish", sessionID: "oc-sess-1", part: { type: "step-finish", reason: "tool-calls", tokens: { total: 15, input: 10, output: 5 }, cost: 0.001 } }));
console.log(JSON.stringify({ type: "step_start", sessionID: "oc-sess-1", part: { type: "step-start" } }));
console.log(JSON.stringify({ type: "text", sessionID: "oc-sess-1", part: { type: "text", text: "OPENCODE DONE" } }));
console.log(JSON.stringify({ type: "step_finish", sessionID: "oc-sess-1", part: { type: "step-finish", reason: "stop", tokens: { total: 27, input: 20, output: 7 }, cost: 0.002 } }));
`);

(async () => {
  process.env.BITBOT_LOCAL_AGENT_CLAUDE_BIN = fakeClaude;
  process.env.BITBOT_LOCAL_AGENT_CODEX_BIN = fakeCodex;
  process.env.BITBOT_LOCAL_AGENT_PI_BIN = fakePi;
  process.env.BITBOT_LOCAL_AGENT_OPENCODE_BIN = fakeOpencode;

  /* LR-01 Claude adapter */
  {
    const spec = botSpec.normalizeSpec({ kind: "local_agent", engine: "claude", permission: "workspace" });
    const adapter = adapters.adapterFor("claude");
    const out = await runner.runLocalAgent({
      record: { id: "b1", name: "Claude", kind: "local_agent", engine: "claude", permission: "workspace" },
      prompt: "请检查项目",
      adapter,
      timeoutMs: 5000,
      ctx: { cwd: TMP, env: process.env },
    });
    check(out.ok === true, "LR-01 Claude adapter 成功", out.error && out.error.message);
    check(/^CLAUDE DONE \d+$/.test(out.finalText), "LR-01 最终正文来自 result", out.finalText);
    check(out.worklog.some((w) => w.name === "Read" && w.status === "ok"), "LR-01 工具调用被配对", JSON.stringify(out.worklog));
    check(out.usage && out.usage.tokens === 15, "LR-01 usage 聚合", JSON.stringify(out.usage));
    check(out.changedFiles.some((f) => f.path === "src/b.js" && f.kind === "add"), "LR-01 Claude 写文件进入 changedFiles", JSON.stringify(out.changedFiles));
    const args = adapters.FACTORIES.claude.buildArgs(spec);
    check(args.includes("--permission-mode") && args.includes("acceptEdits"), "LR-03 Claude workspace → acceptEdits", args.join(" "));
  }

  /* LR-02 Codex adapter */
  {
    const adapter = adapters.adapterFor("codex");
    const out = await runner.runLocalAgent({
      record: { id: "b2", name: "Codex", kind: "local_agent", engine: "codex", permission: "workspace" },
      prompt: "改文件",
      adapter,
      timeoutMs: 5000,
      ctx: { cwd: TMP, env: process.env },
    });
    check(out.ok === true, "LR-02 Codex adapter 成功", out.error && out.error.message);
    check(out.finalText.includes("CODEX DONE"), "LR-02 最终正文", out.finalText);
    check(out.changedFiles.length === 1 && out.changedFiles[0].path === "src/a.js", "LR-02 文件变更归一", JSON.stringify(out.changedFiles));
    check(out.worklog.some((w) => w.name === "shell" && w.status === "ok"), "LR-02 命令执行归一", JSON.stringify(out.worklog));
    check(out.usage && out.usage.tokens === 27, "LR-02 usage 聚合", JSON.stringify(out.usage));
    const ask = botSpec.normalizeSpec({ kind: "local_agent", engine: "codex", permission: "ask" });
    const args = adapters.FACTORIES.codex.buildArgs(ask, TMP);
    check(args.includes("read-only") && !args.includes("danger-full-access"), "LR-03 Codex ask 保持只读", args.join(" "));
  }

  /* LR-07 Pi / OpenCode adapter */
  {
    const piOut = await runner.runLocalAgent({
      record: { id: "b-pi", name: "Pi", kind: "local_agent", engine: "pi", permission: "workspace" },
      prompt: "检查项目",
      adapter: adapters.adapterFor("pi"),
      timeoutMs: 5000,
      ctx: { cwd: TMP, env: process.env },
    });
    check(piOut.ok === true && /^PI \d+$/.test(piOut.finalText), "LR-07 Pi 正文与 session 解析", JSON.stringify(piOut.error || piOut.finalText));
    check(piOut.usage && piOut.usage.tokens === 18 && piOut.usage.costUsd === 0.002, "LR-07 Pi usage 聚合", JSON.stringify(piOut.usage));
    check(piOut.changedFiles.some((f) => f.path === "src/pi.js" && f.kind === "add"), "LR-07 Pi 写文件进入 changedFiles", JSON.stringify(piOut.changedFiles));
    check(piOut.worklog.some((w) => w.name === "write" && w.status === "ok"), "LR-07 Pi 工具调用配对", JSON.stringify(piOut.worklog));
    check(piOut.engineSessionId === "pi-sess-1", "LR-07 Pi 会话 id", piOut.engineSessionId);
    const piPlan = adapters.FACTORIES.pi.buildArgs(botSpec.normalizeSpec({ kind: "local_agent", engine: "pi", permission: "plan" }));
    check(piPlan.includes("--tools") && piPlan.includes("read,grep,find,ls"), "LR-07 Pi plan 只开放只读工具", piPlan.join(" "));

    const ocOut = await runner.runLocalAgent({
      record: { id: "b-oc", name: "OpenCode", kind: "local_agent", engine: "opencode", permission: "workspace" },
      prompt: "检查项目",
      adapter: adapters.adapterFor("opencode"),
      timeoutMs: 5000,
      ctx: { cwd: TMP, env: process.env },
    });
    check(ocOut.ok === true && ocOut.finalText === "OPENCODE DONE", "LR-07 OpenCode 正文解析", JSON.stringify(ocOut.error || ocOut.finalText));
    check(ocOut.usage && ocOut.usage.tokens === 42, "LR-07 OpenCode 多步 usage 聚合", JSON.stringify(ocOut.usage));
    check(ocOut.worklog.some((w) => w.name === "bash" && w.status === "ok"), "LR-07 OpenCode 工具事件归一", JSON.stringify(ocOut.worklog));
    check(ocOut.engineSessionId === "oc-sess-1", "LR-07 OpenCode 会话 id", ocOut.engineSessionId);
    const ocPlan = adapters.FACTORIES.opencode.buildArgs(botSpec.normalizeSpec({ kind: "local_agent", engine: "opencode", permission: "plan" }), "hi");
    check(ocPlan.includes("--agent") && ocPlan.includes("plan"), "LR-07 OpenCode plan 走只读 agent", ocPlan.join(" "));
  }

  /* LR-04 超时终止 */
  {
    const adapter = adapters.adapterFor("claude");
    const t0 = Date.now();
    const out = await runner.runLocalAgent({
      record: { id: "b3", name: "Claude", kind: "local_agent", engine: "claude", permission: "plan" },
      prompt: "SLEEP please",
      adapter,
      timeoutMs: 300,
      ctx: { cwd: TMP, env: process.env },
    });
    check(out.ok === false && out.error && out.error.code === "timeout", "LR-04 超时归位", JSON.stringify(out.error));
    check(Date.now() - t0 < 3000, "LR-04 子进程被及时终止", Date.now() - t0);

    let cancel;
    const cancelPromise = new Promise((r) => { cancel = r; });
    setTimeout(() => cancel(), 120);
    const tc = Date.now();
    const oc = await runner.runLocalAgent({
      record: { id: "b4", name: "Claude", kind: "local_agent", engine: "claude", permission: "plan" },
      prompt: "SLEEP cancel",
      adapter: adapters.adapterFor("claude"),
      timeoutMs: 5000,
      ctx: { cwd: TMP, env: process.env, cancelPromise },
    });
    check(oc.ok === false && oc.error && oc.error.code === "cancelled" && Date.now() - tc < 2500, "LR-04 取消信号终止子进程", JSON.stringify(oc.error));
  }

  /* LR-05 外援 Bot 创建 */
  {
    const dataRoot = path.join(TMP, "data");
    fs.mkdirSync(path.join(dataRoot, "desktop"), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, "desktop", "bots.json"), JSON.stringify({ bots: [{ id: "host-1", name: "本地助手" }] }, null, 2));
    const r = botStore.createLocalAgentBot({
      dataRoot, name: "Claude 开发", job: "写代码", description: "按任务改代码", engine: "claude", permission: "workspace", cwd: TMP, modelSource: "follow",
    });
    check(r.ok === true && r.bot && r.bot.kind === "local_agent" && r.bot.engine === "claude", "LR-05 创建成功并保留规格", JSON.stringify(r));
    const saved = JSON.parse(fs.readFileSync(path.join(dataRoot, "desktop", "bots.json"), "utf8"));
    check(saved.bots.length === 2 && saved.bots[1].kind === "local_agent" && saved.bots[1].permission === "workspace", "LR-05 写入 bots.json 且保留 host 记录", JSON.stringify(saved));
    const dup = botStore.createLocalAgentBot({ dataRoot, name: "Claude 开发", engine: "claude", cwd: TMP });
    check(dup.ok === false && dup.error === "duplicate_name", "LR-05 同名拒绝", JSON.stringify(dup));
    const bad = botStore.createLocalAgentBot({ dataRoot, name: "X", engine: "nope" });
    check(bad.ok === false && bad.error === "invalid_engine", "LR-05 未知引擎拒绝", JSON.stringify(bad));
    const brokenRoot = path.join(TMP, "broken-data");
    fs.mkdirSync(path.join(brokenRoot, "desktop"), { recursive: true });
    fs.writeFileSync(path.join(brokenRoot, "desktop", "bots.json"), "{not json");
    const unreadable = botStore.createLocalAgentBot({ dataRoot: brokenRoot, name: "Y", engine: "codex" });
    check(unreadable.ok === false && unreadable.error === "bots_store_unreadable", "LR-05 损坏的 bots.json 不覆盖", JSON.stringify(unreadable));
    check(fs.readFileSync(path.join(brokenRoot, "desktop", "bots.json"), "utf8") === "{not json", "LR-05 损坏文件保持原样", "changed");
  }

  /* LR-06 群聊分支 */
  {
    const bots = [
      { id: "b-claude", name: "Claude 开发", job: "写代码", description: "改代码", kind: "local_agent", engine: "claude", permission: "workspace", cwd: TMP, modelSource: "follow" },
      { id: "b-host", name: "助手", job: "协作", description: "内置" },
    ];
    const calls = { runTurn: 0 };
    const surface = {
      dataRoot: path.join(TMP, "room-data"),
      loadBots: () => ({ bots }),
      roomsStoreStatus: () => ({ ok: true, rooms: { rooms: [{ id: "room-1", title: "开发群", members: ["b-claude", "b-host"] }] } }),
      touchBotActivity: () => {},
    };
    const rt = roomRuntimeMod.createRoomRuntime({
      surface,
      runTurn: async () => { calls.runTurn++; return { ok: true, messages: [{ role: "assistant", text: "HOST" }] }; },
    });
    const out = await rt.runResponderTurn("b-claude", "【群任务】修一下 a.js", { room: "room-1", task_sig: "sig-1", timeoutMs: 5000 });
    check(out.ok === true && /CLAUDE DONE/.test(out.text), "LR-06 外援成员走真实 CLI 并回正文", JSON.stringify(out));
    check(calls.runTurn === 0, "LR-06 外援回合不调用内置 runTurn", calls.runTurn);
    check(out.local_agent === undefined, "LR-06 结果保持群回合契约字段（无内部泄漏）", JSON.stringify(Object.keys(out)));

    const codexBots = [Object.assign({}, bots[0], { id: "b-codex", name: "Codex 开发", engine: "codex" }), bots[1]];
    const surface2 = Object.assign({}, surface, { loadBots: () => ({ bots: codexBots }) });
    const rt2 = roomRuntimeMod.createRoomRuntime({ surface: surface2, runTurn: async () => ({ ok: true, messages: [] }) });
    const out2 = await rt2.runResponderTurn("b-codex", "【群任务】改文件", { room: "room-1", task_sig: "sig-2", timeoutMs: 5000 });
    check(out2.ok === true && Array.isArray(out2.artifacts) && out2.artifacts.length === 1, "LR-06 Codex 文件变更回到 artifacts", JSON.stringify(out2));

    const rt3 = roomRuntimeMod.createRoomRuntime({
      surface: Object.assign({}, surface, { loadBots: () => ({ bots: [bots[1]] }) }),
      runTurn: async () => { calls.runTurn++; return { ok: true, messages: [{ role: "assistant", text: "HOST" }] }; },
    });
    const out3 = await rt3.runResponderTurn("b-host", "【群任务】你好", { room: "room-1", task_sig: "sig-3", timeoutMs: 5000 });
    check(out3.ok === true && out3.text === "HOST" && calls.runTurn === 1, "LR-06 host 成员仍走内置 runTurn", JSON.stringify(out3));
  }

  /* LR-08 群里被停下的一棒 */
  {
    fs.mkdirSync(path.join(TMP, "src"), { recursive: true });
    const bots = [
      { id: "b-slow", name: "Claude 慢活", job: "写代码", kind: "local_agent", engine: "claude", permission: "workspace", cwd: TMP, modelSource: "follow" },
    ];
    const rt = roomRuntimeMod.createRoomRuntime({
      surface: { loadBots: () => ({ bots }), loadRooms: () => ({ rooms: [] }) },
      runTurn: async () => ({ ok: true, messages: [] }),
    });
    process.env.BITBOT_LOCAL_AGENT_CLAUDE_BIN = fakeClaudeSlow;
    let release = () => {};
    const cancelPromise = new Promise((r) => { release = r; });
    setTimeout(() => release(), 700);
    const t0 = Date.now();
    const out = await rt.runResponderTurn("b-slow", "【群任务】跑一个慢任务", { room: "room-1", task_sig: "sig-8", timeoutMs: 30000, cancelPromise });
    const dt = Date.now() - t0;
    check(dt < 5000, "LR-08 群里按下停止后这一棒很快结束", "耗时 " + dt + "ms");
    check(out.ok === false && out.cancelled === true && out.error === "cancelled", "LR-08 群里停下如实判失败", JSON.stringify({ ok: out.ok, error: out.error, cancelled: out.cancelled }));
    const run = out.local_agent_run || null;
    check(!!run && Array.isArray(run.steps) && run.steps.some((st) => st && String(st.name || "").toLowerCase() === "write"), "LR-08 群里仍带回已做过的步骤", JSON.stringify(run && run.steps));
    check(!!run && Array.isArray(run.files) && run.files.some((f) => /stop\.js$/.test(String(f && f.path))), "LR-08 群里仍带回已改过的文件", JSON.stringify(run && run.files));
    check(!!run && String(run.cwd || "") !== "", "LR-08 群里也带工作目录（面板算路径要用）", run && run.cwd);
    check(!Array.isArray(run && run.steps) || run.steps.length <= 12, "LR-08 群档体积封顶（≤12 步）", String(run && run.steps && run.steps.length));
  }

  console.log(`\n${fail ? "FAIL" : "PASS"} — ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error("FATAL", err);
  process.exit(1);
});
