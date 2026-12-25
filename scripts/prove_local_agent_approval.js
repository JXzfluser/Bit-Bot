#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_approval.js — 「每步都问」的事前审批通道（第 341 轮）。
 *
 * 背景：外援 Bot 的权限档位里一直有「每步都问」，但四个引擎在 headless 下都
 * 没有停下来问的能力 —— 用户选了「每步都问」，实际得到的是「全拒」。
 * Claude Code 支持 `--permission-prompt-tool stdio` + `--input-format stream-json`：
 * 引擎在每个要授权的工具调用前发 control_request(can_use_tool)，宿主回 control_response。
 *
 * 本门禁用 fake claude（按真实协议的 JSONL）验证宿主侧通路：
 * PA-01 ask 档才挂上控制通道参数；其他档位一个都不加
 * PA-02 ask 档提示词按 stream-json 包成一行 user 消息（不是裸文本）
 * PA-03 审批通道放行 → 回 control_response(allow + 原始 input)，回合完成且不记成被挡
 * PA-04 审批通道拒绝 → 回 deny + 原因；这一步如实记进 permissionRequests（与结果里的 denials 合并）
 * PA-05 没有审批通道 → 当场 deny（不静默、不挂起），并留证
 * PA-06 审批通道抛错 → 按 deny 收场，回合不崩
 * PA-07 审批通道不回 → 超时 deny，回合照常收尾
 * PA-08 非 ask 档不受影响：裸提示词、直接收尾
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const claude = require("../hosts/shared/local_agent/adapters/claude");
const { aggregate } = require("../hosts/shared/local_agent/events");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 400))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-la-approval-"));
const LOG = path.join(TMP, "fake-claude.log");

function writeFakeClaude() {
  const js = path.join(TMP, "fake-claude.cjs");
  fs.writeFileSync(js, `
"use strict";
const fs = require("fs");
const args = process.argv.slice(2);
const log = process.env.BITBOT_FAKE_CLAUDE_LOG;
const stream = args.includes("--input-format");
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let buf = "";
let started = false;
let promptText = "";
const responses = [];
const logOnce = (extra) => { try { fs.appendFileSync(log, JSON.stringify(Object.assign({ args, prompt: promptText, responses }, extra || {})) + "\\n"); } catch (_) {} };
const emitEnd = (resultText, denials) => {
  out({ type: "assistant", session_id: "ap-sess", message: { content: [{ type: "text", text: resultText }] } });
  out({ type: "result", subtype: "success", is_error: false, result: resultText, session_id: "ap-sess", usage: { input_tokens: 4, output_tokens: 2 }, permission_denials: denials });
};
function start() {
  started = true;
  out({ type: "system", subtype: "init", session_id: "ap-sess", cwd: process.cwd(), model: "fake" });
  if (!args.includes("--permission-prompt-tool")) { logOnce(); emitEnd("PLAIN_OK", []); return; }
  out({ type: "control_request", request_id: "req-1", request: { subtype: "can_use_tool", tool_name: "Write", display_name: "Write", input: { file_path: "/tmp/ap-target.txt", content: "hi" }, tool_use_id: "tu-1", description: "写 /tmp/ap-target.txt" } });
}
function handleLine(line) {
  let o; try { o = JSON.parse(line); } catch (_) { return; }
  if (!started) { promptText = JSON.stringify(o); start(); return; }
  if (o.type === "control_response") {
    responses.push(o.response);
    const r = (o.response && o.response.response) || {};
    if (r.behavior === "allow") { logOnce(); emitEnd("APPROVED 写好了", []); }
    else { logOnce({ denyMessage: r.message || "" }); emitEnd("DENIED 没写", [{ tool_name: "Write", tool_use_id: "tu-1", tool_input: { file_path: "/tmp/ap-target.txt", content: "hi" } }]); }
  }
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  buf += c;
  if (!stream) return;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) handleLine(line); }
});
process.stdin.on("end", () => {
  if (!stream) { promptText = buf; started = true; out({ type: "system", subtype: "init", session_id: "ap-sess", cwd: process.cwd(), model: "fake" }); logOnce(); emitEnd("PLAIN_OK", []); process.exit(0); }
  if (buf.trim()) handleLine(buf.trim());
  if (started && args.includes("--permission-prompt-tool") && responses.length === 0) { logOnce({ noResponse: true }); emitEnd("NO_RESPONSE", []); }
  process.exit(0);
});
`, "utf8");
  const sh = path.join(TMP, "fake-claude");
  const q = (s) => "'" + String(s).replace(/'/g, "'\"'\"'") + "'";
  fs.writeFileSync(sh, "#!/bin/sh\nexec " + q(process.execPath) + " " + q(js) + ' "$@"\n', { mode: 0o755 });
  fs.chmodSync(sh, 0o755);
  return sh;
}

function readLog() {
  if (!fs.existsSync(LOG)) return [];
  return fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function baseSpec(permission) {
  return { engine: "claude", permission: permission || "ask", cwd: TMP, modelSource: "engine", model: "" };
}

async function run(permission, extraCtx) {
  const adapter = claude.createAdapter({ bin: SH });
  const events = [];
  const res = await adapter({
    spec: baseSpec(permission),
    prompt: "把结论写到 ap-target.txt",
    ctx: Object.assign({ cwd: TMP, env: Object.assign({}, process.env, { BITBOT_FAKE_CLAUDE_LOG: LOG }), timeoutMs: 15000 }, extraCtx || {}),
  });
  events.push(...res.events);
  return { res, events, agg: aggregate(events), log: readLog() };
}

const SH = writeFakeClaude();

async function main() {
  const askArgs = claude.buildArgs(baseSpec("ask"), []);
  const wsArgs = claude.buildArgs(baseSpec("workspace"), []);
  check(askArgs.includes("--permission-prompt-tool") && askArgs[askArgs.indexOf("--permission-prompt-tool") + 1] === "stdio", "PA-01 ask 档挂上 --permission-prompt-tool stdio");
  check(askArgs.includes("--input-format") && askArgs[askArgs.indexOf("--input-format") + 1] === "stream-json", "PA-01 ask 档输入改为 stream-json");
  check(askArgs[askArgs.indexOf("--permission-mode") + 1] === "default", "PA-01 ask 档权限模式是 default（不再是没有意义的 manual）");
  check(!wsArgs.includes("--permission-prompt-tool") && wsArgs[wsArgs.indexOf("--permission-mode") + 1] === "acceptEdits", "PA-01 其他档位一个控制通道参数都不加");

  const wrapped = claude.streamInput("你好");
  const w = JSON.parse(wrapped);
  check(w.type === "user" && w.message && w.message.role === "user" && w.message.content[0].text === "你好", "PA-02 stream-json 输入是一条 user 消息");

  /* PA-03 放行 */
  {
    fs.rmSync(LOG, { force: true });
    let asked = null;
    const r = await run("ask", { askPermission: async (q) => { asked = q; return { allow: true }; } });
    check(asked && asked.tool === "Write" && asked.command === "/tmp/ap-target.txt", "PA-03 审批通道收到工具名与要改的文件", asked && JSON.stringify(asked));
    const resp = (r.log[0] && r.log[0].responses && r.log[0].responses[0]) || null;
    check(resp && resp.subtype === "success" && resp.request_id === "req-1", "PA-03 回的是带 request_id 的 control_response");
    check(resp && resp.response && resp.response.behavior === "allow" && resp.response.updatedInput && resp.response.updatedInput.file_path === "/tmp/ap-target.txt", "PA-03 放行原样带回工具输入");
    check(/APPROVED/.test(r.res.finalText || r.agg.finalText || ""), "PA-03 放行后回合跑完并拿到引擎结果", r.res.finalText);
    check(r.agg.permissionRequests.length === 0, "PA-03 放行的那一步不记为被挡", r.agg.permissionRequests.length);
    const inputLine = JSON.parse((r.log[0].prompt || "{}"));
    check(inputLine.type === "user" && /ap-target\.txt/.test(JSON.stringify(inputLine)), "PA-02 引擎实际收到的是 stream-json 包装后的任务正文");
  }

  /* PA-04 拒绝 */
  {
    fs.rmSync(LOG, { force: true });
    const r = await run("ask", { askPermission: async () => ({ allow: false, message: "我不让动这个文件" }) });
    const resp = (r.log[0] && r.log[0].responses && r.log[0].responses[0]) || null;
    check(resp && resp.response && resp.response.behavior === "deny", "PA-04 拒绝回的是 deny");
    check(r.log[0] && r.log[0].denyMessage === "我不让动这个文件", "PA-04 deny 带着给引擎与用户看的原因", r.log[0] && r.log[0].denyMessage);
    check(r.agg.permissionRequests.length === 1 && r.agg.permissionRequests[0].tool === "Write" && r.agg.permissionRequests[0].command === "/tmp/ap-target.txt", "PA-04 被拒的那一步如实记进 permissionRequests（含工具与文件）", JSON.stringify(r.agg.permissionRequests));
    check(r.agg.permissionRequests[0].id === "tu-1", "PA-04 与引擎结果里的 denials 用同一个 tool_use_id（不重复长两行）", r.agg.permissionRequests[0].id);
    check(/DENIED/.test(r.res.finalText || r.agg.finalText || ""), "PA-04 拒绝后回合照常收尾", r.res.finalText);
  }

  /* PA-05 没有审批通道 */
  {
    fs.rmSync(LOG, { force: true });
    const r = await run("ask", {});
    const resp = (r.log[0] && r.log[0].responses && r.log[0].responses[0]) || null;
    check(resp && resp.response && resp.response.behavior === "deny" && /审批通道/.test(resp.response.message || ""), "PA-05 没有通道时当场 deny，并说明原因", JSON.stringify(resp));
    check(r.agg.permissionRequests.length === 1, "PA-05 没通道的那一步留证（不是静默丢掉）", r.agg.permissionRequests.length);
  }

  /* PA-06 审批通道抛错 */
  {
    fs.rmSync(LOG, { force: true });
    const r = await run("ask", { askPermission: async () => { throw new Error("UI 挂了"); } });
    const resp = (r.log[0] && r.log[0].responses && r.log[0].responses[0]) || null;
    check(resp && resp.response && resp.response.behavior === "deny" && /审批通道出错/.test(resp.response.message || ""), "PA-06 审批通道抛错时按 deny 收场", JSON.stringify(resp));
    check(/DENIED/.test(r.res.finalText || r.agg.finalText || ""), "PA-06 回合不崩、照常收尾", r.res.finalText || r.agg.finalText);
  }

  /* PA-07 审批通道不回 → 超时 */
  {
    fs.rmSync(LOG, { force: true });
    const t0 = Date.now();
    const r = await run("ask", { askPermission: () => new Promise(() => {}), askTimeoutMs: 300 });
    const elapsed = Date.now() - t0;
    const resp = (r.log[0] && r.log[0].responses && r.log[0].responses[0]) || null;
    check(resp && resp.response && resp.response.behavior === "deny" && /超时/.test(resp.response.message || ""), "PA-07 等不到审批就超时 deny", JSON.stringify(resp));
    check(elapsed < 5000, "PA-07 超时不拖成整轮超时", elapsed);
  }

  /* PA-08 非 ask 档不受影响 */
  {
    fs.rmSync(LOG, { force: true });
    const r = await run("workspace", { askPermission: async () => ({ allow: true }) });
    check(r.log[0] && r.log[0].prompt === "把结论写到 ap-target.txt", "PA-08 非 ask 档仍然发裸提示词（行为不变）", r.log[0] && r.log[0].prompt);
    check(/PLAIN_OK/.test(r.res.finalText || r.agg.finalText || ""), "PA-08 非 ask 档照常收尾", r.res.finalText || r.agg.finalText);
  }

  console.log(`\nprove_local_agent_approval: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });