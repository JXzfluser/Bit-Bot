#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_chat.js — 外援 Bot 单聊门禁。
 *
 * LC-01 DM prompt：身份 / 最近对话（最多 8 条）/ 当前任务 / 回复要求齐全。
 * LC-02 单聊分支识别：local_agent 才走外援，host 记录与未知 id 不走。
 * LC-03 真 CLI 执行：chat.runDmTurn(file source=follow) 走 Pi fake CLI，
 *       返回 turn 契约（messages/host_results/local_agent），历史与身份进入 prompt，
 *       改动文件变成 artifact/evidence（fs_write），且 plan 参数未越权。
 * LC-04 失败归一：不支持的引擎、模型桥缺失、超时都转成带 error_code 的助手消息。
 * LC-05 evidence 防线：外援纯正文回合不落「本轮没读文件」；文件变更归一为 fs_write。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const chat = require("../hosts/shared/local_agent/chat");
const { turnEvidenceFromResult } = require("../hosts/shared/turn_evidence");
const { collectTurnArtifacts } = require("../hosts/desktop/turn_artifacts");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-local-chat-"));
const LOG = path.join(TMP, "fake-pi.log");

function writeFake(name, source) {
  const js = path.join(TMP, name + ".cjs");
  fs.writeFileSync(js, source, "utf8");
  const sh = path.join(TMP, name);
  const q = (s) => "'" + String(s).replace(/'/g, "'\"'\"'") + "'";
  fs.writeFileSync(sh, "#!/bin/sh\nexec " + q(process.execPath) + " " + q(js) + ' "$@"\n', { mode: 0o755 });
  fs.chmodSync(sh, 0o755);
  return sh;
}

const fakePi = writeFake("pi-dm-fake", `
"use strict";
const fs = require("fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  try {
    fs.appendFileSync(process.env.BITBOT_CHAT_FAKE_LOG, JSON.stringify({
      cwd: process.cwd(), args: process.argv.slice(2), prompt: input
    }) + "\\n");
  } catch (_) {}
  if (/SLEEP/.test(input)) { setTimeout(() => {}, 5000); return; }
  const hasHistory = /之前的问题/.test(input) && /之前的回答/.test(input);
  const hasIdentity = /名字：Pi 助手/.test(input) && /职责：代码助手/.test(input);
  const text = "DM_REPLY history=" + (hasHistory ? "yes" : "no") + " identity=" + (hasIdentity ? "yes" : "no");
  if (/WRITE_FILE/.test(input)) {
    fs.writeFileSync(process.cwd() + "/dm-output.txt", "hello from pi", "utf8");
  }
  console.log(JSON.stringify({ type: "session", id: "pi-dm-session", cwd: process.cwd() }));
  console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } }));
  if (/WRITE_FILE/.test(input)) {
    console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", toolCall: { id: "c1", name: "write", arguments: { path: "dm-output.txt", content: "hello" } } } }));
    console.log(JSON.stringify({ type: "tool_execution_start", toolCallId: "c1", toolName: "write", args: { path: "dm-output.txt" } }));
    console.log(JSON.stringify({ type: "tool_execution_end", toolCallId: "c1", toolName: "write", result: { content: [{ type: "text", text: "written" }] }, isError: false }));
  }
  console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], usage: { totalTokens: 21 }, stopReason: "stop" } }));
  console.log(JSON.stringify({ type: "agent_end" }));
});
`);

(async () => {
  process.env.BITBOT_LOCAL_AGENT_PI_BIN = fakePi;
  process.env.BITBOT_CHAT_FAKE_LOG = LOG;
  delete process.env.BITBOT_DATA_ROOT;

  /* LC-01 prompt */
  {
    const history = [];
    for (let i = 0; i < 10; i++) history.push({ role: i % 2 ? "assistant" : "user", text: "H" + i });
    const prompt = chat.buildDmPrompt(
      { name: "Pi 助手", job: "代码助手", description: "负责小改动", prompt: "先看再改" },
      history,
      "帮我改一下 README",
    );
    check(/【你的身份】/.test(prompt) && /名字：Pi 助手/.test(prompt) && /职责：代码助手/.test(prompt) && /补充指令：先看再改/.test(prompt), "LC-01 身份段包含名字/职责/简介/补充指令", prompt.slice(0, 240));
    check(/【最近对话】/.test(prompt) && /H0/.test(prompt) === false && /H9/.test(prompt) && /H2/.test(prompt), "LC-01 最近对话只保留最后 8 条");
    check(/【当前任务】\n帮我改一下 README/.test(prompt) && /【回复要求】/.test(prompt), "LC-01 当前任务与回复要求齐全");
  }

  /* LC-02 分支识别 */
  {
    const surface = { loadBots: () => ({ bots: [
      { id: "host-1", name: "Bit Bot" },
      { id: "pi-1", name: "Pi 助手", kind: "local_agent", engine: "pi" },
    ] }) };
    check(chat.isLocalAgent(surface, "pi-1") === true, "LC-02 local_agent 识别为外援");
    check(chat.isLocalAgent(surface, "host-1") === false && chat.isLocalAgent(surface, "nope") === false, "LC-02 host / 未知 id 不走外援");
  }

  /* LC-03 真 CLI 单聊回合 */
  const piBot = {
    id: "pi-1",
    name: "Pi 助手",
    job: "代码助手",
    description: "负责小改动",
    prompt: "先看再改",
    kind: "local_agent",
    engine: "pi",
    permission: "plan",
    modelSource: "follow",
    cwd: TMP,
  };
  const surface = { loadBots: () => ({ bots: [piBot] }) };
  {
    const r = await chat.runDmTurn({
      surface,
      botId: "pi-1",
      sessionId: "sess-pp",
      text: "WRITE_FILE 请写一个输出文件",
      history: [
        { role: "user", text: "之前的问题" },
        { role: "assistant", text: "之前的回答" },
      ],
      timeoutMs: 8000,
    });
    check(r.ok === true && r.messages && r.messages.length === 1, "LC-03 单聊回合返回 turn 契约", JSON.stringify(r.error || r.error_code));
    const msg = (r.messages || [])[0] || {};
    check(/DM_REPLY history=yes identity=yes/.test(msg.text || ""), "LC-03 身份与历史进入真实 prompt", msg.text);
    check(Array.isArray(r.host_results) && r.host_results.length === 1 && r.host_results[0].kind === "local_agent_file_change", "LC-03 文件变更写入 host_results", JSON.stringify(r.host_results));
    check(msg.evidence && msg.evidence.items && msg.evidence.items[0].kind === "fs_write", "LC-03 单聊回复带 fs_write evidence", JSON.stringify(msg.evidence));
    check(r.local_agent && r.local_agent.engine === "pi" && r.local_agent.engine_session_id === "pi-dm-session", "LC-03 local_agent 元信息（engine/session）", JSON.stringify(r.local_agent));
    check(r.local_agent && r.local_agent.changed_files && r.local_agent.changed_files[0].path === "dm-output.txt", "LC-03 changed_files 归一", JSON.stringify(r.local_agent && r.local_agent.changed_files));
    check(Array.isArray(r.local_agent.worklog) && r.local_agent.worklog.some((st) => st && st.name === "write"), "LC-03 工作日志随单聊结果返回", JSON.stringify(r.local_agent && r.local_agent.worklog));
    check(msg.evidence && msg.evidence.items.some((it) => it.kind === "local_agent_step" && /write/.test(it.detail)), "LC-03 工作步骤进入 evidence 列表", JSON.stringify(msg.evidence));
    const log = fs.readFileSync(LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const last = log[log.length - 1];
    check(last.args.includes("--mode") && last.args.includes("json") && last.args.includes("--tools") && last.args.includes("read,grep,find,ls"), "LC-03 plan 权限映射到 Pi 只读工具", last.args.join(" "));
    check(fs.realpathSync(last.cwd) === fs.realpathSync(TMP), "LC-03 工作目录使用 Bot cwd", last.cwd);
    const picked = collectTurnArtifacts(r.host_results);
    check(picked.artifacts.length === 1 && picked.artifacts[0].kind === "file_change" && fs.existsSync(picked.artifacts[0].path), "LC-03 文件变更可落为消息产物", JSON.stringify(picked));
  }

  /* LC-04 失败归一 */
  {
    const unsupported = { ...piBot, id: "wb-1", engine: "workbuddy", modelSource: "follow" };
    const r1 = await chat.runDmTurn({
      surface: { loadBots: () => ({ bots: [unsupported] }) },
      botId: "wb-1",
      sessionId: "s1",
      text: "hi",
      timeoutMs: 4000,
    });
    check(r1.ok === false && r1.error_code === "llm_chat_failed" && /当前还不会驱动 workbuddy/.test(r1.messages[0].text), "LC-04 不支持引擎 → 人话失败消息", JSON.stringify(r1.messages));
    check(r1.messages[0].error_code === "llm_chat_failed" && r1.messages[0].technical_detail.includes("local_agent_engine_unsupported"), "LC-04 保留技术详情但用 canonical code", JSON.stringify(r1.messages[0]));

    const needGateway = { ...piBot, id: "pi-gw", modelSource: "project" };
    const r2 = await chat.runDmTurn({
      surface: { loadBots: () => ({ bots: [needGateway] }) },
      botId: "pi-gw",
      sessionId: "s2",
      text: "hi",
      timeoutMs: 4000,
    });
    check(r2.ok === false && /本机模型网关/.test(r2.messages[0].text) && r2.messages[0].error_code === "llm_chat_failed", "LC-04 模型桥缺失 → 可照做提示", JSON.stringify(r2.messages));

    const r3 = await chat.runDmTurn({
      surface,
      botId: "pi-1",
      sessionId: "s3",
      text: "SLEEP",
      timeoutMs: 250,
    });
    check(r3.ok === false && r3.error_code === "room_turn_timeout" && /超时/.test(r3.messages[0].text), "LC-04 超时 → room_turn_timeout 人话", JSON.stringify(r3.messages));
  }

  /* LC-05 evidence 防线 */
  {
    const none = turnEvidenceFromResult({ host_results: [], local_agent: { engine: "pi" } });
    check(none === null, "LC-05 外援纯正文回合不产生「没读文件」假依据", JSON.stringify(none));
    const hosted = turnEvidenceFromResult({
      host_results: [{ kind: "local_agent_file_change", ok: true, stdout: JSON.stringify({ path: "/tmp/x.js" }) }],
    });
    check(hosted && hosted.items[0].kind === "fs_write" && hosted.items[0].detail === "/tmp/x.js", "LC-05 外援文件变更归一为 fs_write", JSON.stringify(hosted));
    const plain = turnEvidenceFromResult({ host_results: [] });
    check(plain && plain.items.length === 0 && plain.count === 0, "LC-05 普通内置回合空依据行为不变", JSON.stringify(plain));
    const stepsOnly = turnEvidenceFromResult({
      host_results: [],
      local_agent: { worklog: [{ kind: "tool", name: "bash", status: "ok", summary: "pwd" }, { name: "read", status: "error", summary: "ENOENT" }] },
    });
    check(stepsOnly && stepsOnly.items.length === 2 && stepsOnly.items[0].kind === "local_agent_step" && stepsOnly.items[0].ok === true && stepsOnly.items[1].ok === false, "LC-05 无文件变更但有工作步骤时仍展示步骤依据", JSON.stringify(stepsOnly));
  }

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log("\nprove_local_agent_chat: " + (fail ? "FAIL" : "PASS") + " — " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();