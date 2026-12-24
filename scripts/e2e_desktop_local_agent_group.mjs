/* e2e_desktop_local_agent_group.mjs — 外援 Bot 真机闭环：UI 创建 Pi / OpenCode 外援 →
 * 群面板勾选成员建群 → 群聊 @它 → room_runtime 真 spawn adapter → 转录 / UI / 文件证据。
 *
 * 为什么用 fake CLI：门禁要验证「桌面主进程 — 群回合 — 外援 adapter」的真实进程链，
 * 不应把网络、模型账号和厂商配额混进判据（真实 CLI 协议已由 MB-06 / LR-07 覆盖）。
 * fake 脚本仍按真实 Pi / OpenCode 的 JSONL 事件协议输出，并且记录 argv / cwd / stdin，
 * 所以权限映射、工作目录和 prompt 拼装都被实际检查，而不是只看界面有没有字。
 *
 * 隔离：gateIsolatedDataRoot + 独立 user-data-dir，绝不写真实 data/。
 * 用法：node scripts/e2e_desktop_local_agent_group.mjs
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
import { ensureShellReady, tapId } from "./e2e_shell_ready.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..");
const DESKTOP = path.join(REPO, "hosts/desktop");
const { _electron } = createRequire(path.join(DESKTOP, "package.json"))("playwright-core");
const ELECTRON = resolveElectronBinary(DESKTOP);

const PI_NAME = "PiE2E";
const OC_NAME = "OpenCodeE2E";
/* 第 334 轮：群里被权限挡住也要看得见 —— 需要一个真的会报 permission_denials 的成员。 */
const CL_NAME = "ClaudeE2E";
const ROOM2_TITLE = "外援权限验收群";
const TASK_CL = "E2E_CL_TASK 请改一个文件";
const ROOM_TITLE = "外援联动验收群";
const TASK_PI = "E2E_PI_TASK 请回报群聊结果";
const TASK_OC = "E2E_OC_TASK 请回报群聊结果";

let PASS = 0;
let FAIL = 0;
const ok = (m) => { PASS++; console.log("  ✓ " + m); };
const bad = (m, d) => {
  FAIL++;
  console.log("  ✗ " + m + (d === undefined || d === null ? "" : " — " + String(d).slice(0, 500)));
};

function honestSkip(reason) {
  console.log("e2e_desktop_local_agent_group: SKIP — " + reason);
  console.log("e2e_desktop_local_agent_group: PASS=0 FAIL=0 SKIP=1（SKIP ≠ PASS）");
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

const sha = (p) => (fs.existsSync(p)
  ? createHash("sha1").update(fs.readFileSync(p)).digest("hex")
  : "missing");
const REAL_WATCH = ["data/desktop/bots.json", "data/desktop/rooms.json", "data/desktop/sessions.json"]
  .map((rel) => ({ rel, before: sha(path.join(REPO, rel)) }));

const GATE = gateIsolatedDataRoot(REPO, "local-agent-group", {
  "settings.json": fs.existsSync(path.join(REPO, "data/desktop/settings.json"))
    ? fs.readFileSync(path.join(REPO, "data/desktop/settings.json"))
    : null,
});
const BOTS_PATH = path.join(GATE.filesDir, "bots.json");
const ROOMS_PATH = path.join(GATE.filesDir, "rooms.json");
const WORK_CWD = fs.mkdtempSync(path.join(GATE.root, "local-agent-cwd-"));
const FAKE_LOG = path.join(GATE.root, "fake-local-agent.log");
const NODE = process.execPath;

function writeExecutable(file, source) {
  fs.writeFileSync(file, source, { encoding: "utf8", mode: 0o755 });
  fs.chmodSync(file, 0o755);
  return file;
}
/* shebang 只认单个无空格路径；本机 node 路径带空格，所以用 /bin/sh 包装器
   exec 真实 node（spawn 的 argv/cwd/stdin 仍原样到达，fake 脚本行为不变）。 */
const shq = (s) => "'" + String(s).replace(/'/g, "'\"'\"'") + "'";
function writeNodeCli(name, source) {
  const js = writeExecutable(path.join(GATE.root, name + ".cjs"), source);
  return writeExecutable(
    path.join(GATE.root, name),
    "#!/bin/sh\nexec " + shq(NODE) + " " + shq(js) + ' "$@"\n',
  );
}

const PI_BIN = writeNodeCli("fake-pi", `"use strict";
const fs = require("fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  try {
    fs.appendFileSync(process.env.BITBOT_E2E_FAKE_LOG, JSON.stringify({
      engine: "pi", cwd: process.cwd(), args: process.argv.slice(2), stdin: input
    }) + "\\n");
  } catch (_) {}
  const sawTask = /E2E_PI_TASK/.test(input);
  /* 第 338 轮：慢任务 —— 先做一步再挂住，只有真的杀掉进程这一棒才会结束。 */
  if (/E2E_PI_STOP/.test(input)) {
    const out = (o) => console.log(JSON.stringify(o));
    out({ type: "session", id: "pi-room-stop", cwd: process.cwd() });
    out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "先写一个文件再说" } });
    out({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", toolCall: { id: "s9", name: "write", arguments: { path: "room-stop.txt", content: "half" } } } });
    out({ type: "tool_execution_start", toolCallId: "s9", toolName: "write", args: { path: "room-stop.txt" } });
    out({ type: "tool_execution_end", toolCallId: "s9", toolName: "write", result: { content: [{ type: "text", text: "written" }] }, isError: false });
    try { fs.writeFileSync(process.cwd() + "/room-stop.txt", "half done", "utf8"); } catch (_) {}
    setTimeout(() => {}, 30000);
    return;
  }
  /* 真的写一个文件并上报工具事件：群里的「工作过程」面板只能拿真实事件验证，
     否则门禁就变成看界面有没有字。diff 由 Host 现取（不靠 fake 编）。 */
  try { fs.writeFileSync(require("path").join(process.cwd(), "pi-group-output.txt"), "hello from pi group\\n"); } catch (_) {}
  console.log(JSON.stringify({ type: "session", id: "pi-e2e-session", cwd: process.cwd() }));
  console.log(JSON.stringify({ type: "tool_execution_start", toolName: "write", args: { path: "pi-group-output.txt" } }));
  console.log(JSON.stringify({ type: "tool_execution_end", toolName: "write", isError: false, result: { content: "wrote 1 file" } }));
  console.log(JSON.stringify({
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_end", toolCall: { name: "write", arguments: { path: "pi-group-output.txt" } } }
  }));
  console.log(JSON.stringify({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: "PI_E2E_OK task=" + (sawTask ? "yes" : "no") + " cwd=" + process.cwd() }
  }));
  console.log(JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "PI_E2E_OK" }],
      stopReason: "stop",
      usage: { totalTokens: 17 }
    }
  }));
  console.log(JSON.stringify({ type: "agent_end" }));
});
`);

const OC_BIN = writeNodeCli("fake-opencode", `"use strict";
const fs = require("fs");
const args = process.argv.slice(2);
const prompt = args[args.length - 1] || "";
try {
  fs.appendFileSync(process.env.BITBOT_E2E_FAKE_LOG, JSON.stringify({
    engine: "opencode", cwd: process.cwd(), args, stdin: ""
  }) + "\\n");
} catch (_) {}
const sawTask = /E2E_OC_TASK/.test(prompt);
console.log(JSON.stringify({ type: "step_start", sessionID: "oc-e2e-session" }));
console.log(JSON.stringify({
  type: "text",
  part: { text: "OC_E2E_OK task=" + (sawTask ? "yes" : "no") + " cwd=" + process.cwd() }
}));
console.log(JSON.stringify({ type: "step_finish", part: { tokens: { total: 11 }, cost: 0, reason: "stop" } }));
`);

/* 第 334 轮：fake Claude 在 plan 档只回「被挡住了」，并用 result.permission_denials
   报回两条没执行成的写操作（真实 Claude headless 的行为）。 */
const CL_BIN = writeNodeCli("fake-claude-group", `"use strict";
const fs = require("fs");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  try { fs.appendFileSync(process.env.BITBOT_E2E_FAKE_LOG + ".claude", JSON.stringify({ engine: "claude", cwd: process.cwd(), args, stdin: input }) + "\\n"); } catch (_) {}
  const out = (o) => console.log(JSON.stringify(o));
  const accept = args.includes("acceptEdits");
  out({ type: "system", subtype: "init", session_id: "claude-group-e2e", cwd: process.cwd(), model: "fake" });
  const text = accept ? "CL_E2E_OK 提权后写好了" : "CL_E2E_DENIED 群里的写操作被权限挡住了";
  out({ type: "assistant", session_id: "claude-group-e2e", message: { content: [{ type: "text", text }] } });
  const denials = [];
  if (!accept) {
    for (let i = 0; i < 2; i++) denials.push({ tool_name: "Write", tool_use_id: "tu" + i, tool_input: { file_path: process.cwd() + "/group-perm-" + i + ".txt", content: "x" } });
  }
  out({ type: "result", subtype: "success", is_error: false, result: text, session_id: "claude-group-e2e", usage: { input_tokens: 3, output_tokens: 2 }, permission_denials: denials });
});
`);

const readJson = (p, fallback) => {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (_) { return fallback; }
};
const botList = () => {
  const raw = readJson(BOTS_PATH, { bots: [] });
  return Array.isArray(raw) ? raw : (raw.bots || []);
};
const roomList = () => {
  const raw = readJson(ROOMS_PATH, { rooms: [] });
  return Array.isArray(raw) ? raw : (raw.rooms || []);
};
const fakeLogs = () => {
  if (!fs.existsSync(FAKE_LOG)) return [];
  return fs.readFileSync(FAKE_LOG, "utf8").split(/\r?\n/).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch (_) { return null; }
  }).filter(Boolean);
};
/* macOS 的 /var 是 /private/var 的符号链接；spawn 后进程看到的是物理路径。 */
const sameDir = (a, b) => {
  try { return fs.realpathSync(a) === fs.realpathSync(b); } catch (_) { return a === b; }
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

const UD = electronUserDataDir("local-agent-group");
let app = null;
let win = null;
const evidence = { started_at: new Date().toISOString(), tasks: { pi: TASK_PI, oc: TASK_OC } };
const SHOT_DIR = path.join(REPO, "artifacts", "e2e-local-agent-group");
if (process.env.KEEP_E2E !== "1") {
  try { fs.rmSync(SHOT_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
}
fs.mkdirSync(SHOT_DIR, { recursive: true });

(async () => {
  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [
        path.join(DESKTOP, "main.js"),
        "--no-sandbox",
        "--disable-gpu",
        "--user-data-dir=" + UD,
      ],
      cwd: REPO,
      env: electronLaunchEnv(gateAppEnv(GATE.root, {
        DISPLAY: process.env.DISPLAY || "",
        PATH: path.join(os.homedir(), ".moon/bin") + ":" + (process.env.PATH || ""),
        MOON_BIN: process.env.MOON_BIN || path.join(os.homedir(), ".moon/bin/moon"),
        BITBOT_DATA_ROOT: GATE.dataRoot,
        BITBOT_LOCAL_AGENT_PI_BIN: PI_BIN,
        BITBOT_LOCAL_AGENT_OPENCODE_BIN: OC_BIN,
        BITBOT_LOCAL_AGENT_CLAUDE_BIN: CL_BIN,
        BITBOT_E2E_FAKE_LOG: FAKE_LOG,
        BITBOT_ROOM_TEAM_MODE: "0",
        BITBOT_ROOM_DECOMPOSE: "0",
        BITBOT_ROOM_RESPONDER_TIMEOUT_MS: "60000",
      })),
      timeout: 120000,
    });
    win = await app.firstWindow({ timeout: 60000 });
    await win.waitForSelector("#composer #text", { timeout: 60000 });
    await win.setViewportSize({ width: 1360, height: 860 });
    await ensureShellReady(win);
    ok("真 Electron 冷启动（隔离数据根）就绪");

    const createBotViaUi = async ({ name, job, desc, engine, cwd }) => {
      /* 当前 Grok/BotArk 壳的可见入口是侧栏底部 #v16-listfoot .v16-newbot；
         旧壳回退到「＋ → 新建 Bot」菜单。两条都走 openBotCreateForm。 */
      const clickedFooter = await win.evaluate(() => {
        const b = document.querySelector("#v16-listfoot .v16-newbot");
        if (b && b.getClientRects().length) { b.click(); return true; }
        return false;
      });
      if (!clickedFooter) {
        await tapId(win, "sess-new", "新建");
        await win.waitForSelector('#sess-new-menu [data-i18n="newBot"]', { state: "visible", timeout: 10000 });
        await win.click('#sess-new-menu [data-i18n="newBot"]');
      }
      await win.waitForSelector("#bot-edit-modal #bc-name", { state: "visible", timeout: 20000 });
      await win.fill("#bc-name", name);
      await win.fill("#bc-job", job);
      await win.fill("#bc-desc", desc);
      await win.selectOption("#bc-engine", engine);
      await win.waitForSelector("#bf-local-fields", { state: "visible", timeout: 10000 });
      await win.fill("#bc-cwd", cwd);
      await win.selectOption("#bc-permission", "plan");
      await win.selectOption("#bc-model-source", "follow");
      const fieldState = await win.evaluate(() => ({
        cwd: (document.getElementById("bc-cwd") || {}).value,
        perm: (document.getElementById("bc-permission") || {}).value,
        source: (document.getElementById("bc-model-source") || {}).value,
        modelRowHidden: Boolean(document.getElementById("bf-model-row")?.hidden),
      }));
      await win.click("#bc-create", { timeout: 20000 });
      const bot = await waitUntil(() => botList().find((b) => b && b.name === name), 30000, 200);
      if (!bot) throw new Error("UI 创建外援 Bot 未落盘：" + name);
      return { bot, fieldState };
    };

    const piCreate = await createBotViaUi({
      name: PI_NAME,
      job: "Pi 群聊成员",
      desc: "外援 Pi 真机验收成员",
      engine: "pi",
      cwd: WORK_CWD,
    });
    piCreate.bot.kind === "local_agent" && piCreate.bot.engine === "pi" &&
      piCreate.bot.permission === "plan" && piCreate.bot.modelSource === "follow" &&
      piCreate.bot.cwd === WORK_CWD
      ? ok("UI 创建 Pi 外援 Bot 落盘（kind=local_agent / engine=pi / plan / 跟随本机配置）")
      : bad("Pi bot persisted", JSON.stringify(piCreate.bot));
    piCreate.fieldState.perm === "plan" && piCreate.fieldState.source === "follow" &&
      piCreate.fieldState.modelRowHidden
      ? ok("创建表单外援字段联动正常（模型来源=本机配置时隐藏指定模型行）")
      : bad("Pi form state", JSON.stringify(piCreate.fieldState));

    const ocCreate = await createBotViaUi({
      name: OC_NAME,
      job: "OpenCode 群聊成员",
      desc: "外援 OpenCode 真机验收成员",
      engine: "opencode",
      cwd: WORK_CWD,
    });
    ocCreate.bot.kind === "local_agent" && ocCreate.bot.engine === "opencode" &&
      ocCreate.bot.permission === "plan" && ocCreate.bot.modelSource === "follow" &&
      ocCreate.bot.cwd === WORK_CWD
      ? ok("UI 创建 OpenCode 外援 Bot 落盘（kind=local_agent / engine=opencode / plan）")
      : bad("OpenCode bot persisted", JSON.stringify(ocCreate.bot));

    const piId = piCreate.bot.id;
    const ocId = ocCreate.bot.id;
    evidence.bot_ids = { pi: piId, opencode: ocId };

    // 打开对齐面板 → 群组页签（真实 UI 入口：右侧电脑栏 → 群组）
    await win.evaluate(() => { const b = document.getElementById("gp-panel-btn"); if (b) b.click(); });
    await win.waitForSelector("#cr-open-group", { state: "visible", timeout: 15000 });
    await win.click("#cr-open-group");
    await win.waitForSelector("#gp-panel", { state: "visible", timeout: 15000 });
    await win.waitForSelector("#gp-room-members .gp-chip", { state: "visible", timeout: 15000 });
    const chips = await win.evaluate(() => Array.from(document.querySelectorAll("#gp-room-members .gp-chip")).map((el) => el.textContent.trim()));
    chips.includes(PI_NAME) && chips.includes(OC_NAME)
      ? ok("群面板成员列表出现两位外援 Bot（" + chips.join(" / ") + "）")
      : bad("group member chips", JSON.stringify(chips));

    // 勾选两位外援，填群名，点击创建
    await win.click("#gp-room-members .gp-chip:has-text('" + PI_NAME + "')");
    await win.click("#gp-room-members .gp-chip:has-text('" + OC_NAME + "')");
    const picked = await win.evaluate(() => document.getElementById("gp-pick-count").textContent);
    picked.trim().startsWith("2") ? ok("群面板勾选成员计数 = " + picked.trim()) : bad("group pick count", picked);
    await win.fill("#gp-room-title", ROOM_TITLE);
    await win.click("#gp-room-create");
    const room = await waitUntil(() => roomList().find((r) => r && r.title === ROOM_TITLE), 30000, 200);
    if (!room) throw new Error("UI 创建群组未落盘：" + ROOM_TITLE);
    const members = Array.isArray(room.members) ? room.members : [];
    members.includes(piId) && members.includes(ocId) && members.length === 2
      ? ok("UI 建群成功，成员恰为 Pi + OpenCode（" + room.id + "）")
      : bad("group members", JSON.stringify({ members, piId, ocId }));
    evidence.room_id = room.id;

    // 刷新侧栏并打开群聊（真实用户路径）
    await win.evaluate(() => { if (typeof refreshSidebarRooms === "function") refreshSidebarRooms(); });
    await win.waitForSelector('#room-list .agent-item[data-room-id="' + room.id + '"]', { timeout: 20000 });
    await win.click('#room-list .agent-item[data-room-id="' + room.id + '"]');
    await win.waitForFunction(() => {
      const b = document.getElementById("room-banner");
      return b && b.style.display !== "none";
    }, null, { timeout: 20000 });
    const bannerTitle = await win.evaluate(() => (document.getElementById("room-banner-title") || {}).textContent || "");
    bannerTitle.includes(ROOM_TITLE) ? ok("群聊界面打开，banner 标题 = " + bannerTitle.trim()) : bad("room banner", bannerTitle);

    const sendGroup = async (text) => {
      const ready = await waitUntil(() => win.evaluate(() => {
        const b = document.getElementById("send");
        return Boolean(b && !b.disabled);
      }), 60000, 200);
      if (!ready) throw new Error("发送按钮未恢复可用");
      await win.fill("#composer #text", text);
      await win.press("#composer #text", "Enter");
    };
    const transcriptTexts = (kind, speaker) => {
      const r = roomList().find((x) => x && x.id === room.id);
      const tr = (r && Array.isArray(r.transcript)) ? r.transcript : [];
      return tr.filter((e) => e && e.kind === kind && (!speaker || e.speaker === speaker || e.bot_id === speaker)).map((e) => String(e.text || ""));
    };

    // 第一轮：@Pi
    await sendGroup("@" + PI_NAME + " " + TASK_PI);
    const piReply = await waitUntil(() => transcriptTexts("bot_reply", piId).find((t) => t.includes("PI_E2E_OK")), 45000, 300);
    const piTail = (piReply || "").match(/PI_E2E_OK[^\n]*/)?.[0] || "";
    piTail.includes("task=yes") ? ok("群聊 @Pi → 真实群回合 → bot_reply 含 PI_E2E_OK（" + piTail + "）")
      : bad("Pi room reply", JSON.stringify({
        piReply,
        errorRows: (roomList().find((x) => x.id === room.id) || {}).transcript?.filter((e) => e.kind === "bot_reply_error"),
      }));
    const piLogs = fakeLogs().filter((l) => l.engine === "pi");
    const piRun = piLogs[piLogs.length - 1];
    const piArgs = (piRun && piRun.args) || [];
    piRun && sameDir(piRun.cwd, WORK_CWD) && piArgs.includes("--mode") && piArgs.includes("json") &&
      piArgs.includes("--no-session") && piArgs.includes("--no-approve") &&
      piArgs.includes("--tools") && piArgs.includes("read,grep,find,ls") &&
      /E2E_PI_TASK/.test(piRun.stdin) && /【当前任务】/.test(piRun.stdin)
      ? ok("Pi 进程真被 spawn：cwd/权限参数/群任务 prompt 均正确（且 plan 映射为只读工具）")
      : bad("Pi process evidence", JSON.stringify(piRun));
    evidence.pi_run = piRun;

    // 等本轮收口，再发第二轮（@OpenCode）
    await waitUntil(() => win.evaluate(() => {
      const b = document.getElementById("send");
      return Boolean(b && !b.disabled);
    }), 45000, 250);
    await sendGroup("@" + OC_NAME + " " + TASK_OC);
    const ocReply = await waitUntil(() => transcriptTexts("bot_reply", ocId).find((t) => t.includes("OC_E2E_OK")), 45000, 300);
    const ocTail = (ocReply || "").match(/OC_E2E_OK[^\n]*/)?.[0] || "";
    ocTail.includes("task=yes") ? ok("群聊 @OpenCode → 真实群回合 → bot_reply 含 OC_E2E_OK（" + ocTail + "）")
      : bad("OpenCode room reply", JSON.stringify({ ocReply }));
    const ocLogs = fakeLogs().filter((l) => l.engine === "opencode");
    const ocRun = ocLogs[ocLogs.length - 1];
    const ocArgs = (ocRun && ocRun.args) || [];
    const ocPrompt = ocArgs[ocArgs.length - 1] || "";
    ocRun && sameDir(ocRun.cwd, WORK_CWD) && ocArgs.includes("run") && ocArgs.includes("--format") &&
      ocArgs.includes("json") && ocArgs.includes("--agent") && ocArgs.includes("plan") &&
      /E2E_OC_TASK/.test(ocPrompt) && /【当前任务】/.test(ocPrompt)
      ? ok("OpenCode 进程真被 spawn：cwd/plan agent/群任务 prompt 均正确")
      : bad("OpenCode process evidence", JSON.stringify(ocRun));
    evidence.opencode_run = ocRun;

    // 等 UI 渲染落定（transcript 卡片 / 成员回复气泡）
    const domText = await waitUntil(async () => {
      const t = await win.evaluate(() => (document.getElementById("log") || {}).innerText || "");
      return t.includes("PI_E2E_OK") && t.includes("OC_E2E_OK") ? t : null;
    }, 30000, 300);
    domText ? ok("群聊 DOM 屏幕可见两位外援的回复正文（PI_E2E_OK / OC_E2E_OK）")
      : bad("room DOM missing replies", await win.evaluate(() => (document.getElementById("log") || {}).innerText || ""));

    /* 群里的工作过程（第 331 轮）：转录行带 local_agent_run，且 diff 是 Host 用
       只读 git diff 从真实文件算出来的 —— fake 脚本只写文件、只报事件，不编 diff。 */
    const piRowWithRun = tx0 => (tx0 || []).find((e) => e && e.kind === "bot_reply" && e.local_agent_run);
    const runRow = await waitUntil(() => piRowWithRun((roomList().find((x) => x.id === room.id) || {}).transcript), 20000, 200);
    const run = (runRow && runRow.local_agent_run) || {};
    const runFiles = Array.isArray(run.files) ? run.files : [];
    const runSteps = Array.isArray(run.steps) ? run.steps : [];
    run.engine === "pi" && runSteps.some((s) => s.name === "write") &&
      runFiles.some((f) => f.path.endsWith("pi-group-output.txt") && /hello from pi group/.test(f.diff || ""))
      ? ok("群转录行带工作过程：engine=pi、" + runSteps.length + " 步、真实 diff 含新文件内容")
      : bad("room run view", JSON.stringify({ run, runRowText: runRow && String(runRow.text || "").slice(0, 120) }));

    const panel = await waitUntil(() => win.evaluate(() => {
      const el = document.querySelector("#log .room-reply .la-run");
      if (!el) return null;
      el.open = true;
      const file = el.querySelector(".la-file");
      if (file) file.open = true;
      const diff = el.querySelector(".la-diff");
      return { summary: (el.querySelector(".la-run-meta") || {}).textContent || "", diff: diff ? diff.innerText || diff.textContent : "" };
    }), 20000, 250);
    panel && /pi/.test(panel.summary) && /hello from pi group/.test(panel.diff || "")
      ? ok("群聊屏幕里工作过程面板可展开，diff 有真实内容（" + panel.summary.trim() + "）")
      : bad("room run panel DOM", JSON.stringify(panel));
    evidence.room_run_view = { engine: run.engine, steps: runSteps.length, files: runFiles.map((f) => f.path) };
    try {
      const box = await win.evaluate(() => {
        const el = document.querySelector("#log .room-reply .la-run");
        if (!el) return null;
        el.scrollIntoView({ block: "start" });
        const r = el.closest(".room-reply").getBoundingClientRect();
        return { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(r.width, 980), height: Math.min(r.height, 560) };
      });
      if (box && box.width > 40 && box.height > 40) {
        await win.screenshot({ path: path.join(SHOT_DIR, "group-run-panel.png"), clip: box });
      }
    } catch (_) { /* 截图不是判据 */ }

    const tx = (roomList().find((x) => x.id === room.id) || {}).transcript || [];
    const userRows = tx.filter((e) => e && e.kind === "user");
    const piRows = tx.filter((e) => e && e.kind === "bot_reply" && (e.speaker === piId || e.bot_id === piId));
    const ocRows = tx.filter((e) => e && e.kind === "bot_reply" && (e.speaker === ocId || e.bot_id === ocId));
    userRows.length === 2 && piRows.length === 1 && ocRows.length === 1 &&
      piRows[0].name === PI_NAME && ocRows[0].name === OC_NAME
      ? ok("rooms.json 转录：2 条用户任务 + 1 条 Pi 回复 + 1 条 OpenCode 回复（speaker/name 对得上）")
      : bad("room transcript shape", JSON.stringify(tx.map((e) => ({ k: e.kind, s: e.speaker, n: e.name, t: String(e.text || "").slice(0, 80) }))));

    await win.screenshot({ path: path.join(SHOT_DIR, "pi-opencode-group.png") });

    /* 第 334 轮：群里被权限挡住也要看得见。
       另开一个群（不动上面那个群的两条回复），成员只放 Claude；
       它按 plan 档跑，只回「被挡住了」并报两条没执行成的写操作。 */
    const clCreate = await createBotViaUi({
      name: CL_NAME,
      job: "Claude 群聊成员",
      desc: "外援权限可见性验收成员",
      engine: "claude",
      cwd: WORK_CWD,
    });
    const clId = clCreate.bot.id;
    clCreate.bot.kind === "local_agent" && clCreate.bot.engine === "claude" && clCreate.bot.permission === "plan"
      ? ok("UI 创建 Claude 外援 Bot 落盘（kind=local_agent / engine=claude / plan）")
      : bad("Claude bot persisted", JSON.stringify(clCreate.bot));

    /* 这个群只放 Claude。群面板的成员列表在建群后才刷新，且没有「给已有群加人」的入口，
       所以走同一个 Host API（rooms.create）建群 —— 成员存在性与 2–6 人上限照样由 Host 验，
       本轮要验的是「群里被权限挡住看得见」，不是建群入口本身。 */
    const made2 = await win.evaluate(async (payload) => {
      const r = await window.bitbot.rooms.create(payload);
      if (typeof refreshSidebarRooms === "function") refreshSidebarRooms();
      return r;
    }, { title: ROOM2_TITLE, members: [clId, (botList().find((b) => b && b.kind !== "local_agent") || {}).id].filter(Boolean) });
    const room2 = await waitUntil(() => roomList().find((r) => r && r.title === ROOM2_TITLE), 30000, 200);
    if (!room2) throw new Error("建群未落盘：" + ROOM2_TITLE + " / " + JSON.stringify(made2));
    (room2.members || []).includes(clId) && (room2.members || []).length === 2
      ? ok("权限验收群建好：Claude + 一个内置成员（" + room2.id + "）")
      : bad("room2 members", JSON.stringify(room2.members));

    await win.evaluate(() => { if (typeof refreshSidebarRooms === "function") refreshSidebarRooms(); });
    await win.waitForSelector('#room-list .agent-item[data-room-id="' + room2.id + '"]', { timeout: 20000 });
    await win.click('#room-list .agent-item[data-room-id="' + room2.id + '"]');
    await win.waitForFunction(() => {
      const b = document.getElementById("room-banner");
      return b && b.style.display !== "none";
    }, null, { timeout: 20000 });
    await sendGroup("@" + CL_NAME + " " + TASK_CL);
    const clRows = (r) => ((r && Array.isArray(r.transcript)) ? r.transcript : []).filter((e) => e && e.kind === "bot_reply" && (e.speaker === clId || e.bot_id === clId));
    const clRow = await waitUntil(() => clRows(roomList().find((x) => x && x.id === room2.id))[0], 45000, 300);
    const clPerm = (clRow && clRow.local_agent_permission) || null;
    clRow && /CL_E2E_DENIED/.test(String(clRow.text || "")) && clPerm && clPerm.engine === "claude" && clPerm.scope === "plan" && (clPerm.items || []).length === 2
      ? ok("群转录行带被权限挡住的证据（claude · plan · 2 条 Write），正文照旧回「被挡住了」")
      : bad("room permission row", JSON.stringify({ text: clRow && String(clRow.text || "").slice(0, 80), perm: clPerm }));
    evidence.room_permission = clPerm;

    const permDom = await waitUntil(() => win.evaluate(() => {
      const card = document.querySelector("#log .room-reply .la-perm");
      if (!card) return null;
      return {
        kicker: (card.querySelector(".la-perm-kicker") || {}).textContent || "",
        meta: (card.querySelector(".la-perm-meta") || {}).textContent || "",
        note: (card.querySelector(".la-perm-roomnote") || {}).textContent || "",
        dmNote: Boolean(card.querySelector(".la-perm-note:not(.la-perm-roomnote)")),
        retry: card.querySelectorAll(".la-perm-act:not(.la-perm-upgrade)").length,
        upgrade: card.querySelectorAll(".la-perm-upgrade").length,
        items: card.querySelectorAll(".la-perm-row").length,
      };
    }), 25000, 250);
    permDom && /权限/.test(permDom.kicker) && /claude/.test(permDom.meta) && permDom.items === 2 &&
      permDom.retry === 0 && permDom.upgrade === 1 && permDom.note.length > 0 && !permDom.dmNote
      ? ok("群聊屏幕里的权限卡说人话：不挂假重试按钮，只给「调到可改文件档」这一个真动作」")
      : bad("room permission card DOM", JSON.stringify(permDom));
    try {
      const box2 = await win.evaluate(() => {
        const card = document.querySelector("#log .room-reply .la-perm");
        if (!card) return null;
        card.scrollIntoView({ block: "center" });
        const r = card.getBoundingClientRect();
        return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 980), height: Math.min(r.height + 16, 520) };
      });
      if (box2 && box2.width > 40 && box2.height > 40) {
        await win.screenshot({ path: path.join(SHOT_DIR, "room-perm-card.png"), clip: box2 });
      }
    } catch (_) { /* 截图不是判据 */ }

    /* 第 335 轮：群里能做的不是「重跑这一轮」，而是把这位成员的档位真的提上去。
       点一次卡上的提档按钮 ⇒ bots.json 真的变 workspace ⇒ 卡片改口 ⇒ 再 @ 一次就干成了。 */
    const beforePerm = (botList().find((b) => b && b.id === clId) || {}).permission;
    await win.click("#log .room-reply .la-perm .la-perm-upgrade", { timeout: 15000 });
    const upgraded = await waitUntil(() => {
      const b = botList().find((x) => x && x.id === clId);
      return b && b.permission === "workspace" ? b : null;
    }, 20000, 200);
    upgraded ? ok("卡片上「把它的档位调到可改文件」真的改了 bots.json（" + beforePerm + " → workspace）")
      : bad("permission upgrade persisted", JSON.stringify(botList().find((b) => b && b.id === clId)));
    const upgradedRow = (botList().find((b) => b && b.id === clId)) || {};
    upgradedRow.cwd === WORK_CWD && upgradedRow.engine === "claude" && upgradedRow.modelSource === "follow"
      ? ok("提档只动档位：cwd / engine / 模型来源一个没变")
      : bad("permission upgrade touched other fields", JSON.stringify(upgradedRow));

    const afterUpgrade = await waitUntil(() => win.evaluate(() => {
      const card = document.querySelector("#log .room-reply .la-perm");
      if (!card) return null;
      const note = (card.querySelector(".la-perm-roomnote") || {}).textContent || "";
      return {
        note,
        meta: (card.querySelector(".la-perm-meta") || {}).textContent || "",
        actions: card.querySelectorAll(".la-perm-act").length,
      };
    }), 15000, 200);
    afterUpgrade && afterUpgrade.actions === 0 && /workspace/.test(afterUpgrade.meta) && /再 @ 它说一次/.test(afterUpgrade.note)
      ? ok("卡片就地改口：档位显示 workspace、按钮收起、改说「再 @ 它说一次」")
      : bad("permission card after upgrade", JSON.stringify(afterUpgrade));

    try {
      const box3 = await win.evaluate(() => {
        const card = document.querySelector("#log .room-reply .la-perm");
        if (!card) return null;
        card.scrollIntoView({ block: "center" });
        const r = card.getBoundingClientRect();
        return { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.width + 16, 980), height: Math.min(r.height + 16, 520) };
      });
      if (box3 && box3.width > 40 && box3.height > 40) {
        await win.screenshot({ path: path.join(SHOT_DIR, "room-perm-upgraded.png"), clip: box3 });
      }
    } catch (_) { /* 截图不是判据 */ }

    // 再 @ 一次：这次引擎拿到 acceptEdits，真的动手了
    await waitUntil(() => win.evaluate(() => {
      const b = document.getElementById("send");
      return Boolean(b && !b.disabled);
    }), 45000, 250);
    await sendGroup("@" + CL_NAME + " " + TASK_CL + " 再来一次");
    const clRowsAll = (r) => ((r && Array.isArray(r.transcript)) ? r.transcript : []).filter((e) => e && e.kind === "bot_reply" && (e.speaker === clId || e.bot_id === clId));
    const clOkRow = await waitUntil(() => clRowsAll(roomList().find((x) => x && x.id === room2.id)).find((e) => /CL_E2E_OK/.test(String(e.text || ""))), 45000, 300);
    clOkRow && !clOkRow.local_agent_permission
      ? ok("提档后再 @ 一次，Claude 真的干成了（CL_E2E_OK），这一行不再挂权限卡")
      : bad("claude retry after upgrade", JSON.stringify({ text: clOkRow && String(clOkRow.text || "").slice(0, 80), perm: clOkRow && clOkRow.local_agent_permission }));
    evidence.permission_upgrade = { before: beforePerm, after: (botList().find((b) => b && b.id === clId) || {}).permission, retry_ok: Boolean(clOkRow) };

    /* 第 336 轮：历史那张卡在重渲染之后不再挂「提档」按钮 —— 位成员现在已经是 workspace，
       旧卡片按当前档位渲染成「已调到」。 */
    const staleCard = await waitUntil(() => win.evaluate(() => {
      const cards = Array.from(document.querySelectorAll("#log .room-reply .la-perm"));
      if (!cards.length) return null;
      const first = cards[0];
      return {
        cards: cards.length,
        upgrade: first.querySelectorAll(".la-perm-upgrade").length,
        note: (first.querySelector(".la-perm-roomnote") || {}).textContent || "",
        meta: (first.querySelector(".la-perm-meta") || {}).textContent || "",
      };
    }), 20000, 250);
    staleCard && staleCard.upgrade === 0 && /workspace/.test(staleCard.meta) && /已调到/.test(staleCard.note)
      ? ok("重渲染后历史权限卡不再挂提档按钮：按成员当前档位显示 workspace + 已调到")
      : bad("stale permission card", JSON.stringify(staleCard));

    /* 第 338 轮：群里跑到一半按「停止」—— 真的停，并且群里也看得见它已经做过什么。
       先把界面切回 Pi + OpenCode 那个群（前面为权限验收切去了 room2）。 */
    await win.click('#room-list .agent-item[data-room-id="' + room.id + '"]');
    await win.waitForFunction(() => {
      const b = document.getElementById("room-banner");
      return Boolean(b && b.style.display !== "none" && String(b.textContent || "").includes("外援联动"));
    }, null, { timeout: 20000 });
    await sendGroup("@" + PI_NAME + " E2E_PI_STOP 跑一个长任务");
    const roomStopBtn = await waitUntil(() => win.evaluate(() => {
      const b = document.getElementById("turn-cancel");
      return Boolean(b && !b.hidden && b.getClientRects().length);
    }), 30000, 250);
    roomStopBtn ? ok("群回合跑起来时输入条出现停止按钮") : bad("room turn-cancel not visible", "群里停止按钮没出现");
    await new Promise((r) => setTimeout(r, 1500)); // 让它先做完第一步
    await win.click("#turn-cancel");
    const errRow = await waitUntil(() => {
      const r = roomList().find((x) => x && x.id === room.id);
      const tr = (r && Array.isArray(r.transcript)) ? r.transcript : [];
      return tr.find((e) => e && e.kind === "bot_reply_error" && String(e.error_code || "") === "cancelled") || null;
    }, 25000, 250);
    if (!errRow) {
      const r0 = roomList().find((x) => x && x.id === room.id) || {};
      bad("群回合停止后没有落一条 cancelled 转录", JSON.stringify((r0.transcript || []).slice(-4).map((e) => ({ kind: e.kind, code: e.error_code, text: String(e.text || "").slice(0, 40) }))));
    } else {
      const rrun = errRow.local_agent_run;
      String(errRow.error_code || "") === "cancelled" || /cancel|取消/i.test(String(errRow.error || ""))
        ? ok("群转录里的错误码如实是 cancelled（正文是人话：" + String(errRow.error || "").slice(0, 24) + "）")
        : bad("room cancelled error", String(errRow.error_code || errRow.error || ""));
      rrun && Array.isArray(rrun.steps) && rrun.steps.some((st) => st && st.name === "write")
        ? ok("群里的这一棒仍留着已经跑过的步骤（" + rrun.steps.length + " 步）")
        : bad("room cancelled run view", JSON.stringify(rrun));
      rrun && Array.isArray(rrun.files) && rrun.files.some((f) => /room-stop\.txt$/.test(String(f && f.path)))
        ? ok("群里的这一棒仍留着已经改过的文件")
        : bad("room cancelled files", JSON.stringify(rrun && rrun.files));
    }
    const roomStopReady = await waitUntil(() => win.evaluate(() => {
      const b = document.getElementById("send");
      return Boolean(b && !b.disabled);
    }), 30000, 250);
    roomStopReady ? ok("群回合停下后输入条恢复可发送") : bad("group composer not ready after stop", "");
    /* 等界面把「已停止」这一行画出来（transcript 落盘比 DOM 略快，别抢跑拿错行）。 */
    const roomStopDom = await waitUntil(() => win.evaluate(() => {
      const badgeEl = document.querySelector("#log .la-run-stopped");
      if (!badgeEl) return null;
      const row = badgeEl.closest(".room-reply") || badgeEl.closest(".msg") || badgeEl;
      const box = row.querySelector(".la-run") || badgeEl.parentElement;
      if (box && box.tagName === "DETAILS") box.open = true;
      row.scrollIntoView({ block: "center" });
      const r = row.getBoundingClientRect();
      return {
        badge: (row.querySelector(".la-run-stopped") || {}).textContent || "",
        why: (row.querySelector(".rr-sec-text") || {}).textContent || "",
        x: r.x, y: r.y, w: r.width, h: Math.min(r.height, 560),
      };
    }), 20000, 250);
    roomStopDom && /停止/.test(roomStopDom.badge) && /停下/.test(roomStopDom.why)
      ? ok("群里的失败卡说人话（这一棒已经停下）+ 面板挂「已停止」")
      : bad("room stopped DOM", JSON.stringify(roomStopDom));
    if (roomStopDom && roomStopDom.w > 40) {
      await win.screenshot({
        path: path.join(SHOT_DIR, "room-stop.png"),
        clip: { x: Math.max(0, roomStopDom.x - 8), y: Math.max(0, roomStopDom.y - 8), width: Math.min(roomStopDom.w + 16, 1000), height: Math.min(roomStopDom.h + 16, 480) },
      });
    }
    evidence.room_stop = { row: errRow ? { error: errRow.error, steps: (errRow.local_agent_run || {}).steps || [] } : null };


    fs.writeFileSync(path.join(SHOT_DIR, "evidence.json"), JSON.stringify({
      ...evidence,
      pi_reply: piTail,
      opencode_reply: ocTail,
      transcript: tx.map((e) => ({ kind: e.kind, speaker: e.speaker, name: e.name, text: String(e.text || "").slice(0, 500) })),
      finished_at: new Date().toISOString(),
    }, null, 2) + "\n", "utf8");
  } catch (e) {
    bad("gate crashed", e && e.stack ? e.stack : String(e));
  } finally {
    if (app) {
      try {
        await app.evaluate(({ app: electronApp }) => { electronApp.isQuiting = true; electronApp.quit(); });
        await Promise.race([
          app.close(),
          new Promise((_, rej) => setTimeout(() => rej(new Error("close timeout")), 12000)),
        ]);
      } catch {
        killGateProcs(UD);
      }
    }
    killGateProcs(UD);
    try { fs.writeFileSync(path.join(SHOT_DIR, "fake-local-agent.log"), fs.existsSync(FAKE_LOG) ? fs.readFileSync(FAKE_LOG, "utf8") : "", "utf8"); } catch { /* ignore */ }
    if (process.env.KEEP_E2E !== "1") GATE.cleanup();
  }

  let polluted = false;
  for (const w of REAL_WATCH) {
    const after = sha(path.join(REPO, w.rel));
    if (after !== w.before) { polluted = true; bad("真实数据被门禁改写：" + w.rel, w.before + " -> " + after); }
  }
  if (!polluted) ok("真实 data/desktop 的 bots/rooms/sessions 逐字节未变（隔离生效）");

  console.log("\ne2e_desktop_local_agent_group: PASS=" + PASS + " FAIL=" + FAIL + " SKIP=0");
  console.log("evidence: " + SHOT_DIR);
  process.exit(FAIL > 0 ? 1 : 0);
})();