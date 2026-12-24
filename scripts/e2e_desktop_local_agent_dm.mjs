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
    fs.writeFileSync(path.join(SHOT_DIR, "evidence.json"), JSON.stringify({
      bot_id: bot.id,
      session_id: sid,
      first_reply: first ? first.text : "",
      second_reply: second ? second.text : "",
      first_args: args1,
      second_prompt: log2 ? log2.prompt : "",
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