#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_permission.js — 「被权限挡住」可见 + 一键提权重试门禁（第 332 轮）。
 *
 * 背景：Claude Code 在 headless 下不会停下来问权限，而是把没执行成的操作
 * 用 result.permission_denials 一次性报回来。以前这段被整段丢掉，用户只看到
 * 「任务没做完」，不知道是被权限卡住，更没法重来。
 *
 * PV-01 Claude adapter 把 permission_denials 归一成 permission.request（含 tool/command/scope）
 * PV-02 单聊回合把它带进消息（local_agent_permission），条数与长度有界
 * PV-03 一次性的权限提档真的生效（acceptEdits），且不改 Bot 自己的配置
 * PV-04 没有 denials 的回合不长这张卡（不伪造）
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const { createAdapter } = require("../hosts/shared/local_agent/adapters/claude");
const { aggregate } = require("../hosts/shared/local_agent/events");
const chat = require("../hosts/shared/local_agent/chat");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 400))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-la-perm-"));
const LOG = path.join(TMP, "fake-claude.log");

/* fake claude：按 stream-json 输出 init → 一条 tool_use → result（带 permission_denials）。
   是否带 denials 由 prompt 里的 DENY_ME 决定，便于对照。 */
function writeFakeClaude() {
  const js = path.join(TMP, "fake-claude.cjs");
  fs.writeFileSync(js, `
"use strict";
const fs = require("fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  try { fs.appendFileSync(process.env.BITBOT_FAKE_CLAUDE_LOG, JSON.stringify({ args: process.argv.slice(2), prompt: input }) + "\\n"); } catch (_) {}
  const out = (o) => console.log(JSON.stringify(o));
  const deny = /DENY_ME/.test(input) && !/--permission-mode",?\\s*"?acceptEdits/.test(JSON.stringify(process.argv.slice(2)));
  out({ type: "system", subtype: "init", session_id: "perm-sess", cwd: process.cwd(), model: "fake" });
  out({ type: "assistant", session_id: "perm-sess", message: { content: [
    { type: "text", text: deny ? "PERM_DENIED 我没能写文件" : "PERM_OK 写好了" },
  ] } });
  const denialList = [];
  for (let i = 0; i < (deny ? 8 : 0); i++) {
    denialList.push({ tool_name: "Write", tool_use_id: "tu-" + i, tool_input: { file_path: "/tmp/out-" + i + ".txt", content: "x".repeat(400) } });
  }
  out({
    type: "result", subtype: "success", is_error: false,
    result: deny ? "PERM_DENIED 我没能写文件" : "PERM_OK 写好了",
    session_id: "perm-sess", usage: { input_tokens: 5, output_tokens: 3 },
    permission_denials: denialList,
  });
});
`, "utf8");
  const sh = path.join(TMP, "fake-claude");
  const q = (s) => "'" + String(s).replace(/'/g, "'\"'\"'") + "'";
  fs.writeFileSync(sh, "#!/bin/sh\nexec " + q(process.execPath) + " " + q(js) + ' "$@"\n', { mode: 0o755 });
  fs.chmodSync(sh, 0o755);
  return sh;
}

const FAKE = writeFakeClaude();
process.env.BITBOT_LOCAL_AGENT_CLAUDE_BIN = FAKE;
process.env.BITBOT_FAKE_CLAUDE_LOG = LOG;

const readLog = () => {
  if (!fs.existsSync(LOG)) return [];
  return fs.readFileSync(LOG, "utf8").split(/\r?\n/).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch (_) { return null; }
  }).filter(Boolean);
};

(async () => {
  /* PV-01 adapter → 事件 */
  {
    const adapter = createAdapter({});
    const out = await adapter({
      spec: { permission: "plan" },
      prompt: "DENY_ME 请改文件",
      ctx: { cwd: TMP, env: process.env, timeoutMs: 15000 },
    });
    const reqs = (out.events || []).filter((e) => e.type === "permission.request");
    check(reqs.length === 6, "PV-01 denials 归一成 permission.request（一次最多带 6 条）", reqs.length);
    check(reqs[0] && reqs[0].tool === "Write" && /out-0\.txt/.test(reqs[0].command || ""), "PV-01 保留工具名与操作内容", JSON.stringify(reqs[0]));
    check(reqs[0] && reqs[0].scope === "plan", "PV-01 scope 记下当时的档位", reqs[0] && reqs[0].scope);

    const agg = aggregate(out.events);
    check(agg.permissionRequests.length === 6 && agg.permissionRequests[0].id === "tu-0", "PV-01 聚合层按 id 收录，不缺不重", agg.permissionRequests.length);
    check(/PERM_DENIED/.test(agg.finalText || ""), "PV-01 正文仍是引擎原话（不改写成「已批准」）", agg.finalText);
  }

  /* PV-02 / PV-04 单聊消息带不带这张卡 */
  {
    const bot = {
      id: "claude-1", name: "Claude 助手", job: "改代码", kind: "local_agent",
      engine: "claude", permission: "plan", modelSource: "follow", cwd: TMP,
    };
    const surface = { loadBots: () => ({ bots: [bot] }) };
    const r = await chat.runDmTurn({ surface, botId: "claude-1", sessionId: "s1", text: "DENY_ME 改文件", history: [], timeoutMs: 20000 });
    const msg = (r.messages || [])[0] || {};
    const p = msg.local_agent_permission || {};
    check(r.ok === true && p.engine === "claude" && p.scope === "plan", "PV-02 消息带权限卡数据（engine/scope）", JSON.stringify(p));
    check(Array.isArray(p.items) && p.items.length === 6, "PV-02 条目有界（≤6）", p.items && p.items.length);
    check(p.items && p.items[0].tool === "Write" && p.items[0].command.length <= 240, "PV-02 每条工具与命令都有界", JSON.stringify(p.items && p.items[0]));

    const r2 = await chat.runDmTurn({ surface, botId: "claude-1", sessionId: "s2", text: "普通一句话", history: [], timeoutMs: 20000 });
    const msg2 = (r2.messages || [])[0] || {};
    check(msg2.local_agent_permission === undefined, "PV-04 没被挡的回合不挂空卡", JSON.stringify(msg2.local_agent_permission));
  }

  /* PV-03 一次性提档真的生效，且不改配置 */
  {
    const botsPath = path.join(TMP, "bots.json");
    fs.writeFileSync(botsPath, JSON.stringify({ bots: [{ id: "claude-2", name: "Claude 助手", job: "改代码", kind: "local_agent", engine: "claude", permission: "plan", modelSource: "follow", cwd: TMP }] }, null, 2));
    const raw = () => fs.readFileSync(botsPath, "utf8");
    const before = raw();
    process.env.BITBOT_DATA_ROOT = TMP;
    const surface = { loadBots: () => JSON.parse(raw()), dataRoot: TMP };
    const r = await chat.runDmTurn({ surface, botId: "claude-2", sessionId: "s3", text: "DENY_ME 改文件", history: [], timeoutMs: 20000, permissionOverride: "workspace" });
    const msg = (r.messages || [])[0] || {};
    const last = readLog().filter((l) => /DENY_ME/.test(l.prompt || "")).pop() || {};
    check((last.args || []).includes("acceptEdits"), "PV-03 提权重试这一轮跑的是可改文件档（acceptEdits）", JSON.stringify(last.args));
    check(r.ok === true && msg.local_agent_permission === undefined, "PV-03 提权后不再被挡，也就不再挂权限卡", JSON.stringify(msg.local_agent_permission));
    check(raw() === before, "PV-03 Bot 自己的权限档没有被改写（只对这一轮生效）", "bots.json changed");

    const r2 = await chat.runDmTurn({ surface, botId: "claude-2", sessionId: "s4", text: "DENY_ME 再来一次", history: [], timeoutMs: 20000 });
    const last2 = readLog().filter((l) => /再来一次/.test(l.prompt || "")).pop() || {};
    check(!(last2.args || []).includes("acceptEdits"), "PV-03 下一轮回到原档（plan），提权不粘住", JSON.stringify(last2.args));
    check(r2.ok === true, "PV-03 回到原档仍能跑完并如实报被挡", JSON.stringify(r2.error || ""));
  }

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log("\nprove_local_agent_permission: " + (fail ? "FAIL" : "PASS") + " — " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
