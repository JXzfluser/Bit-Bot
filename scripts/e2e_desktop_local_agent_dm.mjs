/* e2e_desktop_local_agent_dm.mjs — 外援 Bot 单聊真机闭环：
 * UI 新建 Pi 外援 Bot → 自动落到它的 DM 会话 → 发两轮消息 →
 * 主进程 bitbot:turn 命中 local_agent 分支 → 真 spawn adapter →
 * 屏幕气泡 / sessions.json / 证据与文件产物 / 历史带入第二轮全部对上。
 *
 * 用 fake Pi CLI 验证桌面整条链路与历史拼装；真实 Pi 协议已由 LR-07 / MB-06 覆盖。
 * 隔离：gateIsolatedDataRoot + 独立 user-data-dir；真实 data/desktop 零改写。
 */
import path from "path";
import fs from "fs";
import os from "os";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { createHash } from "node:crypto";
import { execSync } from "child_process";

import { resolveElectronBinary } from "./electron_bin.mjs";
import {
  electronLaunchEnv,
  electronUserDataDir,
  hasDisplay,
  gateIsolatedDataRoot,
  gateAppEnv,
  killGateProcs,
} from "./electron_env.mjs";
import { ensureShellReady } from "./e2e_shell_ready.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..");
const DESKTOP = path.join(REPO, "hosts/desktop");
const { _electron } = createRequire(path.join(DESKTOP, "package.json"))("playwright-core");
const ELECTRON = resolveElectronBinary(DESKTOP);

const BOT_NAME = "PiDmE2E";
const PERM_BOT_NAME = "ClaudePermE2E";
const TASK1 = "E2E_DM_PI_TASK WRITE_FILE 请写一个文件";
const TASK2 = "E2E_DM_FOLLOWUP 继续说一下";

let PASS = 0;
let FAIL = 0;
const ok = (m) => { PASS++; console.log("  ✓ " + m); };
const bad = (m, d) => { FAIL++; console.log("  ✗ " + m + (d === undefined || d === null ? "" : " — " + String(d).slice(0, 500))); };
function honestSkip(reason) {
  console.log("e2e_desktop_local_agent_dm: SKIP — " + reason);
  console.log("e2e_desktop_local_agent_dm: PASS=0 FAIL=0 SKIP=1（SKIP ≠ PASS）");
  process.exit(0);
}
if (!fs.existsSync(ELECTRON)) honestSkip("electron binary missing (" + ELECTRON + ")");
if (!hasDisplay()) honestSkip("no display environment");
let moonOk = false;
try { execSync("moon --version", { stdio: "ignore" }); moonOk = true; }
catch {
  const local = process.env.MOON_BIN || path.join(os.homedir(), ".moon/bin/moon");
  try { if (fs.existsSync(local)) { execSync(local + " --version", { stdio: "ignore" }); moonOk = true; } } catch { /* below */ }
}
if (!moonOk) honestSkip("moon toolchain missing (kernel cannot boot)");

const sha = (p) => (fs.existsSync(p) ? createHash("sha1").update(fs.readFileSync(p)).digest("hex") : "missing");
const REAL_WATCH = ["data/desktop/bots.json", "data/desktop/sessions.json", "data/desktop/rooms.json"]
  .map((rel) => ({ rel, before: sha(path.join(REPO, rel)) }));

const GATE = gateIsolatedDataRoot(REPO, "local-agent-dm", {
  "settings.json": fs.existsSync(path.join(REPO, "data/desktop/settings.json"))
    ? fs.readFileSync(path.join(REPO, "data/desktop/settings.json"))
    : null,
});
const BOTS_PATH = path.join(GATE.filesDir, "bots.json");
const SESSIONS_PATH = path.join(GATE.filesDir, "sessions.json");
const WORK_CWD = fs.mkdtempSync(path.join(GATE.root, "local-agent-dm-cwd-"));
/* 第 333 轮：撤销改动要回退到 git HEAD，所以工位是真仓库。 */
{
  const g = (args) => execSync("git " + args, { cwd: WORK_CWD, stdio: "pipe" });
  g("init -q");
  g("config user.email e2e@bitbot.local");
  g("config user.name bitbot-e2e");
  fs.writeFileSync(path.join(WORK_CWD, "README.md"), "e2e worktree\n", "utf8");
  g("add -A");
  g('commit -q -m "e2e init"');
}
const FAKE_LOG = path.join(GATE.root, "fake-pi-dm.log");
const NODE = process.execPath;

function writeNodeCli(name, source) {
  const js = path.join(GATE.root, name + ".cjs");
  fs.writeFileSync(js, source, "utf8");
  const sh = path.join(GATE.root, name);
  const q = (s) => "'" + String(s).replace(/'/g, "'\"'\"'") + "'";
  fs.writeFileSync(sh, "#!/bin/sh\nexec " + q(NODE) + " " + q(js) + ' "$@"\n', { mode: 0o755 });
  fs.chmodSync(sh, 0o755);
  return sh;
}
const PI_BIN = writeNodeCli("fake-pi-dm", `"use strict";
const fs = require("fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  try {
    fs.appendFileSync(process.env.BITBOT_E2E_FAKE_LOG, JSON.stringify({
      cwd: process.cwd(), args: process.argv.slice(2), prompt: input
    }) + "\\n");
  } catch (_) {}
  if (/SLEEP/.test(input)) { setTimeout(() => {}, 5000); return; }
  /* 第 337 轮：慢任务 —— 先做一步再挂住，只有真的杀掉进程回合才会结束。 */
  if (/STOP_ME/.test(input)) {
    console.log(JSON.stringify({ type: "session", id: "pi-stop-e2e", cwd: process.cwd() }));
    console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "先写一个文件再说" } }));
    console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", toolCall: { id: "c9", name: "write", arguments: { path: "stop-e2e.txt", content: "half" } } } }));
    console.log(JSON.stringify({ type: "tool_execution_start", toolCallId: "c9", toolName: "write", args: { path: "stop-e2e.txt" } }));
    console.log(JSON.stringify({ type: "tool_execution_end", toolCallId: "c9", toolName: "write", result: { content: [{ type: "text", text: "written" }] }, isError: false }));
    try { fs.writeFileSync(process.cwd() + "/stop-e2e.txt", "half done", "utf8"); } catch (_) {}
    setTimeout(() => {}, 30000);
    return;
  }
  const hasIdentity = /名字：PiDmE2E/.test(input) && /职责：单聊外援/.test(input);
  const hasHistory = /E2E_DM_PI_TASK/.test(input) && /DM_E2E_OK/.test(input) && /【最近对话】/.test(input);
  const text = "DM_E2E_OK identity=" + (hasIdentity ? "yes" : "no") + " history=" + (hasHistory ? "yes" : "no");
  if (/WRITE_FILE/.test(input)) {
    fs.writeFileSync(process.cwd() + "/dm-e2e-output.txt", "hello from dm e2e", "utf8");
  }
  console.log(JSON.stringify({ type: "session", id: "pi-dm-e2e-session", cwd: process.cwd() }));
  console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } }));
  if (/WRITE_FILE/.test(input)) {
    console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", toolCall: { id: "c1", name: "write", arguments: { path: "dm-e2e-output.txt", content: "hello" } } } }));
    console.log(JSON.stringify({ type: "tool_execution_start", toolCallId: "c1", toolName: "write", args: { path: "dm-e2e-output.txt" } }));
    console.log(JSON.stringify({ type: "tool_execution_end", toolCallId: "c1", toolName: "write", result: { content: [{ type: "text", text: "written" }] }, isError: false }));
  }
  console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], usage: { totalTokens: 19 }, stopReason: "stop" } }));
  console.log(JSON.stringify({ type: "agent_end" }));
});
`);

const CLAUDE_LOG = FAKE_LOG + ".claude";
/* 第 332 轮：fake Claude 在被权限挡住时，用 result.permission_denials 报回没执行成的操作；
   拿到 acceptEdits 档就不再挡（真实 Claude 的行为）。 */
const CLAUDE_BIN = writeNodeCli("fake-claude-dm", `"use strict";
const fs = require("fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  try { fs.appendFileSync(process.env.BITBOT_E2E_FAKE_LOG + ".claude", JSON.stringify({ args, prompt: input, cwd: process.cwd() }) + "\\n"); } catch (_) {}
  const out = (o) => console.log(JSON.stringify(o));
  const accept = args.includes("acceptEdits");
  out({ type: "system", subtype: "init", session_id: "claude-dm-e2e", cwd: process.cwd(), model: "fake" });
  const text = accept ? "PERM_E2E_OK 提权后写好了" : "PERM_E2E_DENIED 被权限挡住了";
  out({ type: "assistant", session_id: "claude-dm-e2e", message: { content: [{ type: "text", text }] } });
  const denials = [];
  if (!accept) {
    for (let i = 0; i < 2; i++) denials.push({ tool_name: "Write", tool_use_id: "tu" + i, tool_input: { file_path: process.cwd() + "/perm-" + i + ".txt", content: "x" } });
  }
  out({ type: "result", subtype: "success", is_error: false, result: text, session_id: "claude-dm-e2e", usage: { input_tokens: 3, output_tokens: 2 }, permission_denials: denials });
});
`);

const readJson = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (_) { return fallback; } };
const botList = () => { const r = readJson(BOTS_PATH, { bots: [] }); return Array.isArray(r) ? r : (r.bots || []); };
const sessionRows = () => {
  const r = readJson(SESSIONS_PATH, { sessions: [] });
  return Array.isArray(r) ? r : (r.sessions || []);
};
const dmSessionFor = (botId) => sessionRows().find((s) => s && s.assistant && String(s.assistant.id || "") === String(botId)) || null;
const fakeLogs = () => {
  if (!fs.existsSync(FAKE_LOG)) return [];
  return fs.readFileSync(FAKE_LOG, "utf8").split(/\r?\n/).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
};
const waitUntil = async (fn, timeoutMs = 30000, stepMs = 250) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await new Promise((r) => setTimeout(r, stepMs));
  }
};

const UD = electronUserDataDir("local-agent-dm");
const SHOT_DIR = path.join(REPO, "artifacts", "e2e-local-agent-dm");
if (process.env.KEEP_E2E !== "1") { try { fs.rmSync(SHOT_DIR, { recursive: true, force: true }); } catch { /* ignore */ } }
fs.mkdirSync(SHOT_DIR, { recursive: true });

let app = null;
let win = null;
(async () => {
  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [path.join(DESKTOP, "main.js"), "--no-sandbox", "--disable-gpu", "--user-data-dir=" + UD],
      cwd: REPO,
      env: electronLaunchEnv(gateAppEnv(GATE.root, {
        DISPLAY: process.env.DISPLAY || "",
        PATH: path.join(os.homedir(), ".moon/bin") + ":" + (process.env.PATH || ""),
        MOON_BIN: process.env.MOON_BIN || path.join(os.homedir(), ".moon/bin/moon"),
        BITBOT_DATA_ROOT: GATE.dataRoot,
        BITBOT_LOCAL_AGENT_PI_BIN: PI_BIN,
        BITBOT_LOCAL_AGENT_CLAUDE_BIN: CLAUDE_BIN,
        BITBOT_E2E_FAKE_LOG: FAKE_LOG,
        BITBOT_LOCAL_AGENT_TIMEOUT_MS: "60000",
        BITBOT_ROOM_TEAM_MODE: "0",
        BITBOT_ROOM_DECOMPOSE: "0",
      })),
      timeout: 120000,
    });
    win = await app.firstWindow({ timeout: 60000 });
    await win.waitForSelector("#composer #text", { timeout: 60000 });
    await win.setViewportSize({ width: 1360, height: 860 });
    await ensureShellReady(win);
    ok("真 Electron 冷启动（隔离数据根）就绪");

    // UI 新建 Pi 外援 Bot（保存后 app_main 会自动 selectBotForChat，进入它的 DM）
    const entry = await waitUntil(() => win.evaluate(() => {
      const b = document.querySelector("#v16-listfoot .v16-newbot");
      if (!b) return "";
      // 群组页签下「＋」会去建群；先切回 Bot 页签再点新建（真实用户路径）。
      if (document.body.classList.contains("v16-view-rooms")) {
        const tab = document.querySelector('button[data-view="bots"]');
        if (tab) { tab.click(); return "tab"; }
      }
      if (b.getClientRects().length) { b.click(); return "button"; }
      if (typeof window.openBotCreateForm === "function") { window.openBotCreateForm(); return "api"; }
      return "";
    }), 20000, 250);
    if (!entry) throw new Error("找不到可见的新建 Bot 入口（#v16-listfoot .v16-newbot）");
    await win.waitForSelector("#bot-edit-modal #bc-name", { state: "visible", timeout: 20000 });
    await win.fill("#bc-name", BOT_NAME);
    await win.fill("#bc-job", "单聊外援");
    await win.fill("#bc-desc", "单聊真机验收 Bot");
    await win.selectOption("#bc-engine", "pi");
    await win.waitForSelector("#bf-local-fields", { state: "visible", timeout: 10000 });
    await win.fill("#bc-cwd", WORK_CWD);
    await win.selectOption("#bc-permission", "plan");
    await win.selectOption("#bc-model-source", "follow");
    await win.click("#bc-create");
    const bot = await waitUntil(() => botList().find((b) => b && b.name === BOT_NAME), 30000, 200);
    if (!bot) throw new Error("UI 创建 Pi 外援 Bot 未落盘");
    const botOk = bot.kind === "local_agent" && bot.engine === "pi" && bot.permission === "plan" && bot.modelSource === "follow" && bot.cwd === WORK_CWD;
    botOk ? ok("UI 创建 Pi 外援 Bot 并落盘（kind=local_agent / engine=pi / plan / follow）") : bad("bot persisted", JSON.stringify(bot));

    // 保存后自动进入它的 DM 会话
    const sess = await waitUntil(() => {
      const s = dmSessionFor(bot.id);
      return s && String(s.id || "") ? s : null;
    }, 30000, 200);
    if (!sess) throw new Error("未自动创建 / 选中该外援 Bot 的 DM 会话");
    const titleOk = String(sess.title || "").includes(BOT_NAME);
    titleOk ? ok("保存后自动落到外援 DM 会话（" + sess.title + "）") : bad("dm session title", sess.title);
    const sid = String(sess.id);
    const assistantRows = () => {
      const cur = sessionRows().find((s) => s && String(s.id) === sid) || {};
      return Array.isArray(cur.messages) ? cur.messages : [];
    };

    const sendDm = async (text) => {
      const ready = await waitUntil(() => win.evaluate(() => {
        const b = document.getElementById("send");
        return Boolean(b && !b.disabled);
      }), 60000, 200);
      if (!ready) throw new Error("发送按钮未恢复可用");
      await win.fill("#composer #text", text);
      await win.press("#composer #text", "Enter");
    };

    // 第一轮：写文件
    await sendDm(TASK1);
    const first = await waitUntil(() => assistantRows().find((m) => m && m.role === "assistant" && /DM_E2E_OK/.test(String(m.text || ""))), 45000, 300);
    if (!first) {
      bad("第一轮外援回复未落库", JSON.stringify(assistantRows().map((m) => ({ role: m.role, text: m.text, error_code: m.error_code, technical_detail: m.technical_detail }))));
    } else {
      /DM_E2E_OK identity=yes history=no/.test(first.text)
        ? ok("第一轮单聊回复落到 sessions.json（identity=yes，未带历史）")
        : bad("first reply text", first.text);
      const ev = first.evidence && first.evidence.items && first.evidence.items[0];
      ev && ev.kind === "fs_write" && ev.detail.includes("bitbot-e2e-root")
        ? ok("第一轮回复的 evidence 记为 fs_write（路径与产物一致）")
        : bad("first reply evidence", JSON.stringify(first.evidence));
      const art = Array.isArray(first.artifacts) && first.artifacts[0];
      art && art.kind === "file_change" && /dm-e2e-output\.txt$/.test(art.path) && fs.existsSync(art.path)
        ? ok("第一轮文件变更落为消息产物，且文件真实存在（" + art.name + "）")
        : bad("first reply artifacts", JSON.stringify(first.artifacts));
      /* 第 330 轮：落库行里要带工作过程（步骤 + 文件 diff），刷新后还能展开看。 */
      const run = first.local_agent_run;
      run && Array.isArray(run.steps) && run.steps.some((s) => s.name === "write") &&
        Array.isArray(run.files) && run.files.length === 1 && /dm-e2e-output\.txt$/.test(run.files[0].path) &&
        /hello/.test(String(run.files[0].diff || ""))
        ? ok("第一轮落库行带工作过程（步骤 + 真实 diff）")
        : bad("first reply local_agent_run", JSON.stringify(run));
    }
    const log1 = fakeLogs()[0];
    const args1 = (log1 && log1.args) || [];
    // realpath 归一 macOS /var → /private/var
    const sameDir = (a, b) => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch (_) { return a === b; } };
    log1 && sameDir(log1.cwd, WORK_CWD) && args1.includes("--mode") && args1.includes("json") &&
      args1.includes("--tools") && args1.includes("read,grep,find,ls") &&
      /【你的身份】/.test(log1.prompt) && /【当前任务】/.test(log1.prompt) && /WRITE_FILE/.test(log1.prompt)
      ? ok("第一轮真 spawn Pi：cwd / plan 权限参数 / 身份与任务 prompt 正确")
      : bad("first Pi process evidence", JSON.stringify(log1));

    // 第二轮：验证最近对话被带进 prompt
    await waitUntil(() => win.evaluate(() => {
      const b = document.getElementById("send");
      return Boolean(b && !b.disabled);
    }), 45000, 250);
    await sendDm(TASK2);
    const second = await waitUntil(() => assistantRows().filter((m) => m && m.role === "assistant" && /DM_E2E_OK/.test(String(m.text || "")))[1], 45000, 300);
    if (!second) {
      bad("第二轮外援回复未落库", JSON.stringify(assistantRows().map((m) => ({ role: m.role, text: m.text }))));
    } else {
      /DM_E2E_OK identity=yes history=yes/.test(second.text)
        ? ok("第二轮单聊回复带入最近对话（history=yes）")
        : bad("second reply text", second.text);
    }
    const log2 = fakeLogs()[1];
    log2 && /【最近对话】/.test(log2.prompt) && /E2E_DM_PI_TASK/.test(log2.prompt) && /E2E_DM_FOLLOWUP/.test(log2.prompt) && /DM_E2E_OK/.test(log2.prompt)
      ? ok("第二轮真实 Pi prompt 含上一轮用户任务 + 助手回复 + 当前任务")
      : bad("second Pi prompt", JSON.stringify(log2));

    // DOM 屏幕：两轮回复可见
    const domText = await waitUntil(async () => {
      const t = await win.evaluate(() => (document.getElementById("log") || {}).innerText || "");
      return (t.match(/DM_E2E_OK/g) || []).length >= 2 ? t : null;
    }, 30000, 300);
    domText ? ok("DM 屏幕气泡显示两轮外援回复（DM_E2E_OK ×2）")
      : bad("DM DOM missing replies", await win.evaluate(() => (document.getElementById("log") || {}).innerText || ""));

    // 工作过程面板：屏幕上真有这块，展开能看到步骤与 diff
    const panel = await win.evaluate(() => {
      const rows = [...document.querySelectorAll("#log .msg.assistant")];
      for (const el of rows) {
        const box = el.querySelector(".body > .la-run");
        if (!box) continue;
        box.open = true;
        const steps = [...box.querySelectorAll(".la-step")].map((n) => n.textContent);
        const files = [...box.querySelectorAll(".la-file")];
        if (files[0]) files[0].open = true;
        const diff = files[0] ? files[0].querySelector(".la-diff") : null;
        return {
          sum: (box.querySelector(".la-run-sum") || {}).textContent || "",
          steps,
          file: files[0] ? (files[0].querySelector(".la-file-path") || {}).textContent : "",
          diffLines: diff ? diff.querySelectorAll(".la-diff-line").length : 0,
          diffText: diff ? diff.textContent || "" : "",
        };
      }
      return null;
    });
    panel && /工作过程/.test(panel.sum) && /步/.test(panel.sum) && panel.steps.length >= 1 &&
      panel.steps.some((s) => /write/.test(s)) && panel.file === "dm-e2e-output.txt" &&
      panel.diffLines > 0 && /hello/.test(panel.diffText)
      ? ok("屏幕上的工作过程面板可展开：步骤 " + panel.steps.length + " 条 + 文件 diff " + panel.diffLines + " 行")
      : bad("local agent run panel DOM", JSON.stringify(panel));

    // 会话消息计数：user ×2 + assistant ×2
    const rows = assistantRows();
    const users = rows.filter((m) => m && m.role === "user");
    const replies = rows.filter((m) => m && m.role === "assistant" && /DM_E2E_OK/.test(String(m.text || "")));
    users.length === 2 && replies.length === 2
      ? ok("DM 会话历史 = 2 条用户消息 + 2 条外援回复")
      : bad("dm session transcript shape", JSON.stringify(rows.map((m) => ({ role: m.role, text: String(m.text || "").slice(0, 80), err: m.error_code }))));

    // 刷新会话后仍应看到已落库的外援回复（验证 reload 路径）
    const beforeReloadCount = replies.length;
    await win.evaluate(() => {
      try { if (typeof loadActiveSessionTranscript === "function") return loadActiveSessionTranscript(); } catch (_) {}
      return null;
    });
    await new Promise((r) => setTimeout(r, 800));
    const afterReload = await win.evaluate(() => (document.getElementById("log") || {}).innerText || "");
    afterReload.includes("DM_E2E_OK") && afterReload.includes("dm-e2e-output.txt")
      ? ok("重新加载会话后仍显示外援回复与文件产物（before=" + beforeReloadCount + "）")
      : bad("reload transcript missing reply/artifact", afterReload.slice(0, 400));

    // 重新生成：点助手气泡操作条里的 ↺，Host 应再次 spawn 外援而不是回退内置内核
    const logsBeforeRegen = fakeLogs().length;
    const regenClicked = await win.evaluate(() => {
      const rows = [...document.querySelectorAll("#log .msg.assistant")].reverse();
      for (const el of rows) {
        const b = el.querySelector('[data-act="regenerate"]');
        if (b) { b.click(); return true; }
      }
      return false;
    });
    regenClicked ? ok("助手气泡操作条存在重新生成按钮并已点击") : bad("regenerate button not found");
    const afterRegenLogs = await waitUntil(() => (fakeLogs().length >= logsBeforeRegen + 1 ? fakeLogs() : null), 45000, 300);
    const regenLog = afterRegenLogs ? afterRegenLogs[afterRegenLogs.length - 1] : null;
    regenLog && /【你的身份】/.test(regenLog.prompt) && /E2E_DM_PI_TASK/.test(regenLog.prompt) && /E2E_DM_FOLLOWUP/.test(regenLog.prompt)
      ? ok("重新生成再次真 spawn Pi：身份 + 历史 + 当前任务 prompt 正确")
      : bad("regenerate Pi prompt", JSON.stringify(regenLog));
    const regenReply = await waitUntil(() => {
      const rows2 = assistantRows().filter((m) => m && m.role === "assistant" && /DM_E2E_OK/.test(String(m.text || "")));
      return rows2.length >= 2 ? rows2[rows2.length - 1] : null;
    }, 30000, 300);
    regenReply && /history=yes/.test(regenReply.text || "") && regenReply.evidence && regenReply.evidence.items && regenReply.evidence.items[0].kind === "fs_write" &&
      Array.isArray(regenReply.artifacts) && regenReply.artifacts.length === 1 && /dm-e2e-output\.txt$/.test(regenReply.artifacts[0].path) &&
      regenReply.local_agent_run && regenReply.local_agent_run.steps.length >= 1 && regenReply.local_agent_run.files.length === 1
      ? ok("重新生成后的消息仍带 evidence(fs_write)、工作过程与文件产物")
      : bad("regenerate stored row", JSON.stringify({ text: regenReply && regenReply.text, ev: regenReply && regenReply.evidence, arts: regenReply && regenReply.artifacts }));
    /* 第 332 轮：被权限挡住要看得见，并且能一键提权重试。 */
    const claudeLogs = () => {
      if (!fs.existsSync(CLAUDE_LOG)) return [];
      return fs.readFileSync(CLAUDE_LOG, "utf8").split(/\r?\n/).filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
    };
    const created = await win.evaluate(async (name) => {
      const b = document.querySelector("#v16-listfoot .v16-newbot");
      if (document.body.classList.contains("v16-view-rooms")) {
        const tab = document.querySelector('button[data-view="bots"]');
        if (tab) tab.click();
        return "tab";
      }
      if (b && b.getClientRects().length) { b.click(); return "button"; }
      if (typeof window.openBotCreateForm === "function") { window.openBotCreateForm(); return "api"; }
      return "";
    }, PERM_BOT_NAME);
    if (created === "tab") {
      await new Promise((r) => setTimeout(r, 500));
      await win.evaluate(() => { const b = document.querySelector("#v16-listfoot .v16-newbot"); if (b) b.click(); });
    }
    await win.waitForSelector("#bot-edit-modal #bc-name", { state: "visible", timeout: 20000 });
    await win.fill("#bc-name", PERM_BOT_NAME);
    await win.fill("#bc-job", "单聊外援");
    await win.fill("#bc-desc", "权限被挡验收 Bot");
    await win.selectOption("#bc-engine", "claude");
    await win.waitForSelector("#bf-local-fields", { state: "visible", timeout: 10000 });
    await win.fill("#bc-cwd", WORK_CWD);
    await win.selectOption("#bc-permission", "plan");
    await win.selectOption("#bc-model-source", "follow");
    await win.click("#bc-create");
    const permBot = await waitUntil(() => botList().find((b) => b && b.name === PERM_BOT_NAME), 30000, 200);
    if (!permBot) throw new Error("UI 创建 Claude 外援 Bot 未落盘");
    const permSess = await waitUntil(() => {
      const s = dmSessionFor(permBot.id);
      return s && String(s.id || "") ? s : null;
    }, 30000, 200);
    if (!permSess) throw new Error("未切到 Claude 外援的 DM 会话");
    const permRows = () => {
      const cur = sessionRows().find((s) => s && String(s.id) === String(permSess.id)) || {};
      return Array.isArray(cur.messages) ? cur.messages : [];
    };
    await sendDm("PERM_E2E_TASK 帮我写文件");
    const denied = await waitUntil(() => permRows().find((m) => m && m.role === "assistant" && m.local_agent_permission), 60000, 300);
    const permData = (denied && denied.local_agent_permission) || {};
    permData.engine === "claude" && permData.scope === "plan" && Array.isArray(permData.items) && permData.items.length === 2 &&
      permData.items[0].tool === "Write" && /perm-0\.txt/.test(String(permData.items[0].command || ""))
      ? ok("被权限挡住的操作落库可见（claude · plan · 2 条 Write）")
      : bad("permission denials stored", JSON.stringify(permData));

    const permCard = await win.evaluate(() => {
      const rows3 = [...document.querySelectorAll("#log .msg.assistant")];
      for (let i = rows3.length - 1; i >= 0; i--) {
        const card = rows3[i].querySelector(".body > .la-perm");
        if (!card) continue;
        return {
          kicker: (card.querySelector(".la-perm-kicker") || {}).textContent || "",
          meta: (card.querySelector(".la-perm-meta") || {}).textContent || "",
          items: [...card.querySelectorAll(".la-perm-row")].map((n) => n.textContent),
          act: (card.querySelector(".la-perm-act") || {}).textContent || "",
        };
      }
      return null;
    });
    permCard && /权限/.test(permCard.kicker) && /claude/.test(permCard.meta) && /plan/.test(permCard.meta) &&
      permCard.items.length === 2 && /Write/.test(permCard.items[0]) && permCard.act.length > 0
      ? ok("屏幕上的权限卡可见：" + permCard.items.length + " 条被挡操作 + 提权按钮「" + permCard.act + "」")
      : bad("permission card DOM", JSON.stringify(permCard));

    const claudeBefore = claudeLogs().length;
    /* 第 340 轮：先截权限卡的原样，再点按钮。以前在同一拍里 click + 截图，
       卡片被重试结果替换掉，证据图里只剩一句正文。 */
    const permShot = await win.evaluate(() => {
      const rows4 = [...document.querySelectorAll("#log .msg.assistant")];
      for (let i = rows4.length - 1; i >= 0; i--) {
        const card = rows4[i].querySelector(".body > .la-perm");
        if (!card) continue;
        card.scrollIntoView({ block: "center" });
        const r = card.getBoundingClientRect();
        return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 1200), height: Math.min(r.height + 16, 420) };
      }
      return null;
    });
    if (permShot && permShot.width > 40) {
      await win.screenshot({ path: path.join(SHOT_DIR, "perm-card.png"), clip: permShot });
    }
    await win.evaluate(() => {
      const rows4 = [...document.querySelectorAll("#log .msg.assistant")];
      for (let i = rows4.length - 1; i >= 0; i--) {
        const card = rows4[i].querySelector(".body > .la-perm");
        if (!card) continue;
        const b = card.querySelector(".la-perm-act");
        if (b) b.click();
        return;
      }
    });
    const retried = await waitUntil(() => {
      const l = claudeLogs();
      return l.length > claudeBefore ? l[l.length - 1] : null;
    }, 60000, 300);
    (retried && (retried.args || []).includes("acceptEdits"))
      ? ok("点「允许并重试」：这一轮真的换成可改文件档重跑（acceptEdits）")
      : bad("permission retry args", JSON.stringify(retried && retried.args));
    const retriedRow = await waitUntil(() => permRows().filter((m) => m && m.role === "assistant" && /PERM_E2E_OK/.test(String(m.text || "")))[0], 45000, 300);
    retriedRow && retriedRow.local_agent_permission === undefined
      ? ok("提权重跑成功了，新一条回复不再挂权限卡（被挡这条仍留在历史里）")
      : bad("permission retry row", JSON.stringify({ text: retriedRow && retriedRow.text, perm: retriedRow && retriedRow.local_agent_permission }));
    /* 重试是「就地替换这一条回复」（和重新生成同一语义），不是再挂一条平行对话。 */
    const deniedLeft = permRows().filter((m) => m && m.role === "assistant" && /PERM_E2E_DENIED/.test(String(m.text || ""))).length;
    const okLeft = permRows().filter((m) => m && m.role === "assistant" && /PERM_E2E_OK/.test(String(m.text || ""))).length;
    const permCardsLeft = await win.evaluate(() => document.querySelectorAll("#log .msg.assistant .body > .la-perm").length);
    deniedLeft === 0 && okLeft === 1 && permCardsLeft === 0
      ? ok("重试就地替换这一条回复，不留重复行、不留过期权限卡")
      : bad("permission retry replaced in place", JSON.stringify({ deniedLeft, okLeft, permCardsLeft }));

    // 截图前把最后一条回复的工作过程展开，取证「屏幕上真的能看到步骤与 diff」
    const panelRect = await win.evaluate(() => {
      const rows = [...document.querySelectorAll("#log .msg.assistant")];
      for (let i = rows.length - 1; i >= 0; i--) {
        const box = rows[i].querySelector(".body > .la-run");
        if (!box) continue;
        box.open = true;
        const f = box.querySelector(".la-file");
        if (f) f.open = true;
        box.scrollIntoView({ block: "start" });
        const r = box.getBoundingClientRect();
        return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 1200), height: Math.min(r.height + 16, 640) };
      }
      return null;
    });
    await new Promise((r) => setTimeout(r, 300));
    await win.screenshot({ path: path.join(SHOT_DIR, "pi-dm.png") });
    if (panelRect && panelRect.width > 40 && panelRect.height > 40) {
      await win.screenshot({ path: path.join(SHOT_DIR, "pi-dm-run-panel.png"), clip: panelRect });
    }
    /* 第 333 轮：看完 diff 能退 —— 点两次「撤销」，这一轮新写的文件真的回到改动前。
       先把界面切回 Pi 外援那个会话（前面为了权限场景切去了 Claude 的 DM）。 */
    await win.evaluate(async (target) => {
      try {
        if (typeof activateSessionById === "function") return await activateSessionById(target);
        await window.bitbot.sessions.setActive(target);
        if (typeof loadActiveSessionTranscript === "function") await loadActiveSessionTranscript();
      } catch (_) { /* 切不动就让下面的断言去暴露 */ }
    }, sid);
    await waitUntil(() => win.evaluate(() => (document.getElementById("log") || {}).innerText || "").then((t) => (/dm-e2e-output\.txt/.test(t) ? t : null)), 20000, 300);
    const outFile = path.join(WORK_CWD, "dm-e2e-output.txt");
    const hadFile = fs.existsSync(outFile);
    const dbg = await win.evaluate(() => ({
      panels: document.querySelectorAll("#log .la-run").length,
      files: document.querySelectorAll("#log .la-file").length,
      btns: document.querySelectorAll("#log .la-file-revert").length,
      fam: typeof activateSessionById,
      active: (typeof activeSessionId !== "undefined" ? String(activeSessionId) : "?"),
      text: ((document.getElementById("log") || {}).innerText || "").slice(0, 120),
    }));
    if (process.env.E2E_DEBUG === "1") console.log("DBG " + JSON.stringify(dbg));
    const revertShot = await win.evaluate(() => {
      const rows5 = [...document.querySelectorAll("#log .msg.assistant")];
      for (let i = rows5.length - 1; i >= 0; i--) {
        const box = rows5[i].querySelector(".body > .la-run");
        if (!box) continue;
        box.open = true;
        const f = box.querySelector(".la-file");
        if (f) f.open = true;
        const btn = box.querySelector(".la-file-revert");
        if (!btn) continue;
        btn.click();
        const armed = btn.textContent;
        btn.click();
        const r = (f || box).getBoundingClientRect();
        return { armed, x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 1000), height: Math.min(r.height + 16, 420) };
      }
      return null;
    });
    revertShot && /确认/.test(revertShot.armed)
      ? ok("第一次点「撤销」先变成确认态（不会一点就删）")
      : bad("revert confirm state", JSON.stringify(revertShot && revertShot.armed));
    const reverted = await waitUntil(() => (!fs.existsSync(outFile) ? true : null), 20000, 200);
    hadFile && reverted ? ok("撤销后工作区里的新文件真的没了（" + path.basename(outFile) + "）")
      : bad("file still there after revert", String(fs.existsSync(outFile)));
    const revertDom = await win.evaluate(() => {
      const rows6 = [...document.querySelectorAll("#log .msg.assistant")];
      for (let i = rows6.length - 1; i >= 0; i--) {
        const row = rows6[i].querySelector(".body > .la-run .la-file.is-reverted");
        if (!row) continue;
        return {
          badge: (row.querySelector(".la-file-reverted") || {}).textContent || "",
          hasBtn: Boolean(row.querySelector(".la-file-revert")),
          hasDiff: Boolean(row.querySelector(".la-diff")),
        };
      }
      return null;
    });
    revertDom && /撤销/.test(revertDom.badge) && revertDom.hasBtn === false && revertDom.hasDiff === false
      ? ok("撤销后这一行标成「已撤销」、按钮与 diff 都收起（不留能再点的空壳）")
      : bad("reverted row DOM", JSON.stringify(revertDom));
    if (revertShot && revertShot.width > 40) {
      await win.screenshot({ path: path.join(SHOT_DIR, "revert-row.png"), clip: revertShot });
    }
    const backups = path.join(GATE.dataRoot, "agent-reverts");
    const backed = fs.existsSync(backups)
      ? fs.readdirSync(backups).some((d) => fs.existsSync(path.join(backups, d, "dm-e2e-output.txt")))
      : false;
    backed ? ok("撤销前的版本进了 data/agent-reverts（撤错了还能拿回）")
      : bad("revert backup missing", backups);

    /* 第 337 轮：跑到一半按停止 —— 真的停、停得诚实、已经做过的事留着。 */
    await sendDm("E2E_DM_STOP_ME 跑一个长任务");
    const stopBtn = await waitUntil(() => win.evaluate(() => {
      const b = document.getElementById("turn-cancel");
      return Boolean(b && !b.hidden && b.getClientRects().length);
    }), 20000, 200);
    stopBtn ? ok("慢任务跑起来时输入条出现停止按钮（回合可被打断）") : bad("turn-cancel not visible", "停止按钮没出现");
    /* 第 339 轮：回合还在跑的时候就要看得见步骤（主流 Agent 的体验）。
       这里刻意在「按停止之前」取样 —— 回合结束后才有面板不算数。 */
    const liveView = await waitUntil(() => win.evaluate(() => {
      const el = document.querySelector("#log .la-live") || document.getElementById("la-live");
      if (!el) return null;
      const steps = el.querySelectorAll(".la-step");
      if (!steps.length) return null;
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      /* 第 340 轮：实时块要落在对话列里，左边跟助手正文同一条线（不是贴在 #log 左缘）。 */
      const bodies = [...document.querySelectorAll("#log .msg.assistant > .body")];
      const br = bodies.length ? bodies[bodies.length - 1].getBoundingClientRect() : null;
      return {
        steps: steps.length,
        first: (steps[0].querySelector(".la-step-name") || steps[0]).textContent || "",
        left: r.left, width: r.width,
        bodyLeft: br ? br.left : null, bodyWidth: br ? br.width : null,
        x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8),
        w: Math.min(r.width + 16, 1000), h: Math.min(r.height + 16, 420),
      };
    }), 15000, 200);
    if (!liveView) {
      bad("回合还在跑时看不到步骤", "没有 #la-live 或里面没有步骤");
    } else {
      ok("回合还在跑时就能看见步骤（" + liveView.steps + " 步，首步 " + String(liveView.first).trim() + "）");
      liveView.bodyLeft != null && Math.abs(liveView.left - liveView.bodyLeft) <= 2
        ? ok("实时块左边与助手正文对齐（" + Math.round(liveView.left) + " / " + Math.round(liveView.bodyLeft) + "，宽 " + Math.round(liveView.width) + " / " + Math.round(liveView.bodyWidth) + "）")
        : bad("live block misaligned", JSON.stringify({ left: liveView.left, bodyLeft: liveView.bodyLeft, width: liveView.width, bodyWidth: liveView.bodyWidth }));
      try {
        await win.screenshot({ path: path.join(SHOT_DIR, "live-steps.png"), clip: { x: liveView.x, y: liveView.y, width: liveView.w, height: liveView.h } });
      } catch (_) { /* 截图失败不影响判定 */ }
    }
    await new Promise((r) => setTimeout(r, 800)); // 让第一步落稳再按停止
    await win.click("#turn-cancel");
    const stoppedRow = await waitUntil(() => assistantRows().find((m) => m && m.role === "assistant" && String(m.error_code || "") === "cancelled"), 20000, 250);
    if (!stoppedRow) {
      bad("停止后没有落库一条已取消的回合", JSON.stringify(assistantRows().map((m) => ({ role: m.role, text: m.text, code: m.error_code }))));
    } else {
      /取消|停止/.test(String(stoppedRow.text || ""))
        ? ok("停止后助手行如实说「这一轮已取消」")
        : bad("cancelled row text", stoppedRow.text);
      const srun = stoppedRow.local_agent_run;
      srun && Array.isArray(srun.steps) && srun.steps.some((st) => st && st.name === "write")
        ? ok("停止的回合仍留着已经跑过的步骤（" + srun.steps.length + " 步）")
        : bad("cancelled row run view", JSON.stringify(srun));
      srun && Array.isArray(srun.files) && srun.files.some((f) => /stop-e2e\.txt$/.test(String(f && f.path)))
        ? ok("停止的回合仍留着已经改过的文件")
        : bad("cancelled row files", JSON.stringify(srun && srun.files));
    }
    const stopReady = await waitUntil(() => win.evaluate(() => {
      const b = document.getElementById("send");
      return Boolean(b && !b.disabled);
    }), 20000, 200);
    stopReady ? ok("停止之后输入条恢复可发送（不用重开窗口）") : bad("composer not ready after stop", "");
    const liveGone = await waitUntil(() => win.evaluate(() => !document.querySelector("#log .la-live") && !document.getElementById("la-live")), 8000, 200);
    liveGone ? ok("回合收束后实时块退场（正式面板接手，不留两份步骤）") : bad("live block still mounted", "#la-live 还在");
    const stopShot = await win.evaluate(() => {
      const rows7 = [...document.querySelectorAll("#log .msg.assistant")];
      for (let i = rows7.length - 1; i >= 0; i--) {
        const box = rows7[i].querySelector(".body > .la-run");
        if (!box) continue;
        box.open = true;
        box.scrollIntoView({ block: "start" });
        const r = box.getBoundingClientRect();
        return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 1000), height: Math.min(r.height + 16, 480) };
      }
      return null;
    });
    const badgeOk = await win.evaluate(() => {
      const rows8 = [...document.querySelectorAll("#log .msg.assistant")];
      for (let i = rows8.length - 1; i >= 0; i--) {
        const b = rows8[i].querySelector(".la-run-stopped");
        if (b) return b.textContent || "";
      }
      return "";
    });
    /停止/.test(badgeOk || "") ? ok("面板上有「已停止」徽标（用户停的和跑完的分得开）") : bad("stopped badge", badgeOk);
    await new Promise((r) => setTimeout(r, 250));
    if (stopShot && stopShot.width > 40) {
      await win.screenshot({ path: path.join(SHOT_DIR, "stop-row.png"), clip: stopShot });
    }

    fs.writeFileSync(path.join(SHOT_DIR, "evidence.json"), JSON.stringify({
      bot_id: bot.id,
      session_id: sid,
      first_reply: first ? first.text : "",
      second_reply: second ? second.text : "",
      first_args: args1,
      second_prompt: log2 ? log2.prompt : "",
      stopped_row_text: typeof stoppedRow !== "undefined" && stoppedRow ? String(stoppedRow.text || "") : "",
      stored_messages: rows.map((m) => ({
        role: m.role,
        text: String(m.text || "").slice(0, 300),
        evidence: m.evidence || null,
        artifacts: m.artifacts || null,
      })),
      finished_at: new Date().toISOString(),
    }, null, 2) + "\n", "utf8");
  } catch (e) {
    bad("gate crashed", e && e.stack ? e.stack : String(e));
  } finally {
    try { fs.writeFileSync(path.join(SHOT_DIR, "fake-pi-dm.log"), fs.existsSync(FAKE_LOG) ? fs.readFileSync(FAKE_LOG, "utf8") : "", "utf8"); } catch { /* ignore */ }
    if (app) {
      try {
        await app.evaluate(({ app: electronApp }) => { electronApp.isQuiting = true; electronApp.quit(); });
        await Promise.race([app.close(), new Promise((_, rej) => setTimeout(() => rej(new Error("close timeout")), 12000))]);
      } catch { killGateProcs(UD); }
    }
    killGateProcs(UD);
    if (process.env.KEEP_E2E !== "1") GATE.cleanup();
  }

  let polluted = false;
  for (const w of REAL_WATCH) {
    const after = sha(path.join(REPO, w.rel));
    if (after !== w.before) { polluted = true; bad("真实数据被门禁改写：" + w.rel, w.before + " -> " + after); }
  }
  if (!polluted) ok("真实 data/desktop 的 bots/sessions/rooms 逐字节未变（隔离生效）");

  console.log("\ne2e_desktop_local_agent_dm: PASS=" + PASS + " FAIL=" + FAIL + " SKIP=0");
  console.log("evidence: " + SHOT_DIR);
  process.exit(FAIL > 0 ? 1 : 0);
})();