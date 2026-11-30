"use strict";

/**
 * R1 baseline eval —— 10 个场景，缓存关闭，失败能定位到场景。
 *
 * 口径：provider 是本地 stub；内核、Host、工具执行都是真的。
 * 这不是“UI 截图验收”，也不是“产品可用性评分”。它只回答一件事：
 * 同一套 AgentLoop 在 10 条固定输入下，行为是否稳定、可解释、可回放。
 *
 * 运行：node scripts/eval_agent_baseline.js
 * 依赖：先 `moon build --target native`（或用 BITBOT_KERNEL_BIN 指定）。
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const { createTurnRunner } = require(path.join(ROOT, "hosts/shared/run_moon_turn"));

let pass = 0;
let fail = 0;
const results = [];
const ok = (id, name) => {
  pass += 1;
  results.push({ id, name, ok: true });
  console.log("ok", id, name);
};
const bad = (id, name, detail) => {
  fail += 1;
  results.push({ id, name, ok: false, detail: String(detail || "") });
  console.error("FAIL", id, name, detail || "");
};
const check = (cond, id, name, detail) => (cond ? ok(id, name) : bad(id, name, detail));

const SECRET = "sk-live-baseline-0123456789";
let replayPlan = null;

function sseText(text) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
}
function sseTool(name, args, id) {
  const payload = {
    choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args } }] } }],
  };
  return `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`;
}
function observations(body) {
  return (Array.isArray(body.messages) ? body.messages : []).filter((m) => m && m.role === "tool").length;
}
function lastUser(body) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i] && msgs[i].role === "user") return String(msgs[i].content || "");
  }
  return "";
}

function classify(body) {
  const seen = observations(body);
  const text = lastUser(body);
  if (text.includes("BASE-REPLAY")) {
    if (!replayPlan || seen >= replayPlan.length) return { kind: "text", text: "回放完成" };
    const step = replayPlan[seen];
    return { kind: "tool", name: step.name, arguments: step.arguments, id: `replay-${seen}` };
  }
  if (text.includes("BASE-TEXT")) return { kind: "text", text: "基线文本：收到" };
  if (text.includes("BASE-NO-TOOL")) return { kind: "text", text: "这条不调工具" };
  if (text.includes("BASE-ONE-TOOL")) {
    if (seen === 0) return { kind: "tool", name: "describe_schedule", arguments: JSON.stringify({ description: "每天早上8点" }), id: "one-0" };
    return { kind: "text", text: "已解析：每天早上8点" };
  }
  if (text.includes("BASE-TWO-TOOL")) {
    if (seen === 0) return { kind: "tool", name: "describe_schedule", arguments: JSON.stringify({ description: "每工作日9点" }), id: "two-0" };
    if (seen === 1) return { kind: "tool", name: "describe_schedule", arguments: JSON.stringify({ description: "每小时" }), id: "two-1" };
    return { kind: "text", text: "两条都解析了" };
  }
  if (text.includes("BASE-BAD-TOOL")) {
    if (seen === 0) return { kind: "tool", name: "describe_schedule", arguments: JSON.stringify({ description: "下个月的某个时候吧" }), id: "bad-0" };
    return { kind: "text", text: "这个时间我解析不了，需要你给明确规则" };
  }
  if (text.includes("BASE-SECRET")) {
    if (seen === 0) return { kind: "tool", name: "describe_schedule", arguments: JSON.stringify({ description: "我的密钥是 " + SECRET }), id: "secret-0" };
    return { kind: "text", text: "已处理（密钥不应落盘）" };
  }
  if (text.includes("BASE-SHELL-REFUSED")) {
    if (seen === 0) return { kind: "tool", name: "Shell", arguments: JSON.stringify({ command: "touch /tmp/bitbot-baseline-refused" }), id: "shell-refused-0" };
    return { kind: "text", text: "没有审批，不执行 shell" };
  }
  if (text.includes("BASE-SHELL-APPROVED")) {
    if (seen === 0) return { kind: "tool", name: "Shell", arguments: JSON.stringify({ command: "echo BASE-APPROVED" }), id: "shell-approved-0" };
    return { kind: "text", text: "shell 已执行" };
  }
  if (text.includes("BASE-SESSION")) return { kind: "text", text: "项目代号是蓝鲸" };
  return { kind: "text", text: "基线默认回答" };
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
      res.end(scene.kind === "tool" ? sseTool(scene.name, scene.arguments, scene.id) : sseText(scene.text));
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
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i] && msgs[i].role === "assistant") return String(msgs[i].text || "");
  }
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
    console.error("FAIL BASELINE-0 — no compiled kernel found. Run `moon build --target native`.");
    process.exit(1);
  }
  process.env.BITBOT_KERNEL_BIN = kernelBin;

  const stub = await startStub();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-baseline-"));
  const dataRoot = path.join(tmpRoot, "data");
  fs.mkdirSync(dataRoot, { recursive: true });

  process.env.BITBOT_LLM_BASE_URL = `http://127.0.0.1:${stub.port}/v1`;
  process.env.BITBOT_LLM_API_KEY = "stub-key";
  process.env.BITBOT_LLM_MODEL = "stub-model";
  process.env.BITBOT_LLM_STREAM = "1";
  delete process.env.BITBOT_LEGACY_CHAT_EFFECT;

  const runner = createTurnRunner(ROOT, { dataRoot });
  runner.ffi.setLlmStreamHandler(() => {});

  // S01 纯文本
  const s1 = await runner.runTurn("BASE-TEXT 你好", { turnId: "base-01", botId: "bot-A", sessionId: "base-s1", timeoutMs: 120000 });
  check(s1 && s1.ok === true, "BASELINE-01", "纯文本回合成功", JSON.stringify(s1).slice(0, 200));
  check(assistantText(s1).includes("基线文本：收到"), "BASELINE-01b", "纯文本交付可见", (s1 || {}).assistant);

  // S02 一次工具 + 观察回注
  const s2 = await runner.runTurn("BASE-ONE-TOOL 排个程", { turnId: "base-02", botId: "bot-A", sessionId: "base-s2", timeoutMs: 120000 });
  const t2 = readTrace(dataRoot, "base-02");
  check(s2 && s2.ok === true, "BASELINE-02", "一次工具回合成功", JSON.stringify(s2).slice(0, 200));
  check(!!t2 && (t2.tools || []).length === 1 && t2.tools[0].tool_name === "describe_schedule", "BASELINE-02b", "工具调用被 trace 记录", JSON.stringify(t2 && t2.tools));
  check(assistantText(s2).includes("每天早上8点"), "BASELINE-02c", "观察回注后模型能收尾", (s2 || {}).assistant);

  // S03 连续两次工具
  const s3 = await runner.runTurn("BASE-TWO-TOOL 两条规则", { turnId: "base-03", botId: "bot-A", sessionId: "base-s3", timeoutMs: 120000 });
  const t3 = readTrace(dataRoot, "base-03");
  check(s3 && s3.ok === true, "BASELINE-03", "两次工具回合成功", JSON.stringify(s3).slice(0, 200));
  check(!!t3 && (t3.tools || []).length === 2, "BASELINE-03b", "两次工具都被记录", JSON.stringify((t3 || {}).tools));

  // S04 坏参数 -> 工具错误 -> 诚实收尾
  const s4 = await runner.runTurn("BASE-BAD-TOOL 下个月的某个时候", { turnId: "base-04", botId: "bot-A", sessionId: "base-s4", timeoutMs: 120000 });
  check(s4 && s4.ok === true, "BASELINE-04", "坏参数回合仍能收尾", JSON.stringify(s4).slice(0, 200));
  check(assistantText(s4).includes("解析不了"), "BASELINE-04b", "失败被说人话，不假装成功", (s4 || {}).assistant);

  // S05 密钥在工具参数里 -> trace 不落原文
  const s5 = await runner.runTurn("BASE-SECRET 帮我排个程", { turnId: "base-05", botId: "bot-A", sessionId: "base-s5", timeoutMs: 120000 });
  const t5file = path.join(dataRoot, "traces", "base-05.json");
  const t5raw = fs.existsSync(t5file) ? fs.readFileSync(t5file, "utf8") : "";
  check(s5 && s5.ok === true, "BASELINE-05", "含密钥参数的回合成功", JSON.stringify(s5).slice(0, 200));
  check(t5raw.length > 0 && !t5raw.includes(SECRET), "BASELINE-05b", "trace 不含密钥原文", t5raw.slice(0, 200));

  // S06 不调工具 -> 不产空 trace
  const s6 = await runner.runTurn("BASE-NO-TOOL 只是聊天", { turnId: "base-06", botId: "bot-A", sessionId: "base-s6", timeoutMs: 120000 });
  check(s6 && s6.ok === true, "BASELINE-06", "无工具回合成功", JSON.stringify(s6).slice(0, 200));
  check(!fs.existsSync(path.join(dataRoot, "traces", "base-06.json")), "BASELINE-06b", "无工具回合不写空壳 trace");

  // S07 无审批 Shell -> 不执行
  const refusedMarker = "/tmp/bitbot-baseline-refused";
  try { fs.unlinkSync(refusedMarker); } catch (_) {}
  const s7 = await runner.runTurn("BASE-SHELL-REFUSED 跑个 shell", { turnId: "base-07", botId: "bot-A", sessionId: "base-s7", timeoutMs: 120000 });
  check(s7 && s7.ok === true, "BASELINE-07", "无审批 shell 回合可收尾", JSON.stringify(s7).slice(0, 200));
  check(!fs.existsSync(refusedMarker), "BASELINE-07b", "无审批 shell 没有执行", refusedMarker);
  check(assistantText(s7).includes("没有审批"), "BASELINE-07c", "拒绝被说清楚", (s7 || {}).assistant);

  // S08 已审批 Shell -> 执行
  const s8 = await runner.runTurn("BASE-SHELL-APPROVED 跑个 shell", { turnId: "base-08", botId: "bot-A", sessionId: "base-s8", timeoutMs: 120000, approved: true });
  check(s8 && s8.ok === true, "BASELINE-08", "已审批 shell 回合成功", JSON.stringify(s8).slice(0, 200));
  check(assistantText(s8).includes("shell 已执行"), "BASELINE-08b", "shell 结果进入交付", (s8 || {}).assistant);

  // S09 同一 session 第二轮能看见上一轮
  const s9a = await runner.runTurn("BASE-SESSION 记住项目代号", { turnId: "base-09a", botId: "bot-A", sessionId: "base-s9", timeoutMs: 120000 });
  const s9b = await runner.runTurn("BASE-SESSION 项目代号是什么", { turnId: "base-09b", botId: "bot-A", sessionId: "base-s9", timeoutMs: 120000 });
  check(s9a && s9a.ok === true && s9b && s9b.ok === true, "BASELINE-09", "同一 session 两轮都成功", JSON.stringify({ a: s9a && s9a.ok, b: s9b && s9b.ok }));
  const posts = stub.posts.filter((p) => JSON.stringify(p).includes("项目代号是蓝鲸"));
  const lastPost = stub.posts[stub.posts.length - 1] || {};
  const lastMsgs = Array.isArray(lastPost.messages) ? lastPost.messages : [];
  check(
    posts.length >= 1 && lastMsgs.some((m) => String((m && m.content) || "").includes("项目代号是蓝鲸")),
    "BASELINE-09b",
    "第二轮请求带上了上一轮上下文",
    "posts=" + posts.length + " last=" + JSON.stringify(lastMsgs).slice(0, 200),
  );

  // S10 拿 S02 的 trace 回放，工具序列一致
  replayPlan = ((t2 && t2.tools) || []).map((t) => ({ name: t.tool_name, arguments: t.args_json }));
  const s10 = await runner.runTurn("BASE-REPLAY 重放", { turnId: "base-10", botId: "bot-A", sessionId: "base-s10", timeoutMs: 120000 });
  const t10 = readTrace(dataRoot, "base-10");
  const seq2 = ((t2 && t2.tools) || []).map((t) => t.tool_name + " " + t.args_json).join("|");
  const seq10 = ((t10 && t10.tools) || []).map((t) => t.tool_name + " " + t.args_json).join("|");
  check(s10 && s10.ok === true, "BASELINE-10", "回放回合成功", JSON.stringify(s10).slice(0, 200));
  check(seq2 === seq10, "BASELINE-10b", "回放工具序列与原回合一致", seq10 + " vs " + seq2);

  stub.server.close();
  console.log(`\neval_agent_baseline pass=${pass} fail=${fail} total=${pass + fail}`);
  if (fail) {
    console.log("failed scenarios:", results.filter((r) => !r.ok).map((r) => r.id).join(", "));
    process.exit(1);
  }
}main().catch((err) => {
  console.error("FAIL BASELINE-FATAL", err && err.stack ? err.stack : err);
  process.exit(1);
});
