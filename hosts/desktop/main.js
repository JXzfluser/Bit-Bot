"use strict";

const {
  app,
  BrowserWindow,
  ipcMain,
  shell,
  Tray,
  Menu,
  nativeImage,
  globalShortcut,
  dialog,
  nativeTheme,
  Notification,
  clipboard,
  session,
  systemPreferences,
  screen,
} = require("electron");
const fs = require("fs");
const path = require("path");
const os = require("os");
const net = require("net");

/* 主进程日志落文件（可选）：设 BITBOT_APP_LOG_FILE 时，console.* 同时写进那个文件。
 * 为什么需要它：门禁用 playwright 起 Electron 时，playwright 会把子进程的 stdout
 * 收走 —— 主进程说了什么，门外**一个字都看不到**。于是「用户发消息没反应」
 * 这类问题只能靠猜。⇒ 给它一个不依赖门禁的诊断通道:
 *   BITBOT_APP_LOG_FILE=/tmp/app.log electron hosts/desktop/main.js
 * 默认不开（不写盘、不改行为）。 */
if (process.env.BITBOT_APP_LOG_FILE) {
  const __logFile = process.env.BITBOT_APP_LOG_FILE;
  const __origLog = console.log.bind(console);
  const __origWarn = console.warn.bind(console);
  const __origErr = console.error.bind(console);
  const __tee = (fn) => (...args) => {
    try {
      fs.appendFileSync(__logFile, args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") + "\n");
    } catch (_) { /* 落盘失败不许影响主流程 */ }
    fn(...args);
  };
  console.log = __tee(__origLog);
  console.warn = __tee(__origWarn);
  console.error = __tee(__origErr);
}

/* 主进程日志落文件（可选）：设 BITBOT_APP_LOG_FILE 时，console.* 同时写进那个文件。
 * 为什么需要它：门禁用 playwright 起 Electron 时，playwright 会把子进程的 stdout
 * 收走 —— 主进程说了什么，门外**一个字都看不到**。于是「用户发消息没反应」
 * 这类问题只能靠猜。⇒ 给它一个不依赖门禁的诊断通道:
 *   BITBOT_APP_LOG_FILE=/tmp/app.log electron hosts/desktop/main.js
 * 默认不开（不写盘、不改行为）。 */
if (process.env.BITBOT_APP_LOG_FILE) {
  const __logFile = process.env.BITBOT_APP_LOG_FILE;
  const __origLog = console.log.bind(console);
  const __origWarn = console.warn.bind(console);
  const __origErr = console.error.bind(console);
  const __tee = (fn) => (...args) => {
    try {
      fs.appendFileSync(__logFile, args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") + "\n");
    } catch (_) { /* 落盘失败不许影响主流程 */ }
    fn(...args);
  };
  console.log = __tee(__origLog);
  console.warn = __tee(__origWarn);
  console.error = __tee(__origErr);
}

/* 主进程日志落文件（可选）：设 BITBOT_APP_LOG_FILE 时，console.* 同时写进那个文件。
 * 为什么需要它：门禁用 playwright 起 Electron 时，playwright 会把子进程的 stdout
 * 收走 —— 主进程说了什么，门外**一个字都看不到**。于是「用户发消息没反应」
 * 这类问题只能靠猜。⇒ 给它一个不依赖门禁的诊断通道:
 *   BITBOT_APP_LOG_FILE=/tmp/app.log electron hosts/desktop/main.js
 * 默认不开（不写盘、不改行为）。 */
if (process.env.BITBOT_APP_LOG_FILE) {
  const __logFile = process.env.BITBOT_APP_LOG_FILE;
  const __origLog = console.log.bind(console);
  const __origWarn = console.warn.bind(console);
  const __origErr = console.error.bind(console);
  const __tee = (fn) => (...args) => {
    try {
      fs.appendFileSync(__logFile, args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") + "\n");
    } catch (_) { /* 落盘失败不许影响主流程 */ }
    fn(...args);
  };
  console.log = __tee(__origLog);
  console.warn = __tee(__origWarn);
  console.error = __tee(__origErr);
}
const { spawn, execFile } = require("child_process");
const { startBitBotBridge } = require("./bridge_server");

// A1-2 桥：回合广播 → 持久化事件（docs/events.md §5.2）。布局安全 require：
// 开发态 ../shared/，Box 平铺包 ./shared/（与 event_mirror_ref 同一条手法）。
const turnEvents = (() => {
  try {
    return require("../shared/turn_event_emitter");
  } catch (_devMiss) {
    return require("./shared/turn_event_emitter");
  }
})();

// A2-5 花名册数据层：读 devices.json 成「桌面花名册 UI 要的那几列」。同一布局安全手法。
const deviceRoster = (() => {
  try {
    return require("../shared/device_roster");
  } catch (_devMiss) {
    return require("./shared/device_roster");
  }
})();

// GP-A1: 应用名必须在 app ready **之前** 设定 —— app.getName()、userData 目录、
// 「关于 Bit Bot」面板、⌘Q 的条目名都吃这个名字。放文件顶层是唯一可靠的位置。
//
// 但它管不到 macOS **菜单栏第一项**：那一格读的是进程所在 bundle 的
// CFBundleName，dev 下跑的是 node_modules 里的 Electron.app，于是不管
// setName 怎么设，菜单栏都写 Electron（2026-11-07 screencapture 菜单栏实测，
// 见 docs/design/desktop-target/report.md §8.92）。真正管用的是这一层：
// scripts/make_dev_app_bundle.sh 造一个 CFBundleName=Bit Bot 的同构包，
// start-desktop.sh 优先用那个二进制启动。打包产物（electron-builder 的
// productName）本来就没这个问题，不需要这一层。
//
// 版本号同理不许用 app.getVersion() 糊过去：dev 下它读的是 app 路径里的
// package.json（可能是临时宿主 app 的 0.0.0，甚至回落成 Electron 自己的
// 37.x）。产品版本只有一个真相 —— hosts/desktop/package.json。
const APP_PKG = (() => {
  // dev: hosts/desktop/package.json；打包后 main 在 desktop/ 下，根上那份 package.json
  try { return require("./package.json"); } catch (_e) { /* fall through */ }
  try { return require("../package.json"); } catch (_e) { /* fall through */ }
  return {};
})();
const PRODUCT_NAME = APP_PKG.productName || "Bit Bot";
const PRODUCT_VERSION = APP_PKG.version || "";
try {
  app.setName(PRODUCT_NAME);
} catch (_) { /* no-op */ }

/* 「这是开发构建」不能只看 app.isPackaged。
 * 打包安装的 Bit Bot.app 里 Resources/ 有 app.asar，isPackaged 为真 —— 对。
 * 但开发态现在有两条启动路径，行为不一样：
 *   ① `Electron .`（门禁、start-desktop.sh 传了 app 路径）→ process.defaultApp
 *      为真 → isPackaged **假**；
 *   ② `Bit Bot.app`（双击 / open -a / 登录项，不带 app 路径）→ 靠包里
 *      Resources/app 找到应用 → isPackaged **真**，和安装版分不开。
 * ②变成真之后，process.resourcesPath / 自动更新 / userData 里的 .env.local
 * 这几处会按「安装版」走，而它其实不是。所以这里用可执行文件所在位置划一刀：
 * 只要跑的是 build/dev-app 里的那份，就一律当开发态。 */
const IS_DEV_BUILD = (() => {
  try {
    if (!app.isPackaged) return true;
    return /[\\/]build[\\/]dev-app[\\/]/.test(process.execPath);
  } catch (_) {
    return true;
  }
})();

// 单实例锁：同一个 user-data-dir 只允许一个 Electron 进程常驻。
// 没有这把锁时，双击第二次会起一个全新进程，于是出现「两个应用同时跑」。
// 这里在最早的位置拿锁：拿不到就直接退出，并把已有的窗口唤到前台。
const GOT_INSTANCE_LOCK = process.env.BITBOT_DISABLE_SINGLE_INSTANCE
  ? true // 负向对照用：关掉锁，模拟修复前「能起两个」的状态
  : app.requestSingleInstanceLock();
if (!GOT_INSTANCE_LOCK) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

/* T1-07 —— 桌面宿主默认使用常驻内核：一次进程创建做完所有回合，群聊一轮 3 个 Bot
   不再起 3 个进程（这不是「更快」，是「不再按回合数 spawn」）。要回到每轮直起的
   老行为，启动前设 BITBOT_KERNEL_RESIDENT=0 即可 —— 两条路共用同一个内核二进制、
   同一套 argv 语义，scripts/prove_kernel_resident.mjs 的 KR-07 逐条比对过两侧产出，
   KR-03 就是把本段默认关掉之后量出来的对照数。 */
if (!process.env.BITBOT_KERNEL_RESIDENT) {
  process.env.BITBOT_KERNEL_RESIDENT = "1";
}

// Dev: hosts/shared; packaged: hosts/desktop/shared (copied by electron-builder).
let createTurnRunner;
let createHostFfi;
let projectAgentStep;
let createApprovalGate;
let canonicalAction;
let actionFromKind;
let stripApproved;
try {
  createTurnRunner = require("./shared/run_moon_turn").createTurnRunner;
  createHostFfi = require("./shared/host_ffi").createHostFfi;
  projectAgentStep = require("./shared/agent_loop_product_wire").projectAgentStep;
  ({
    createApprovalGate,
    canonicalAction,
    actionFromKind,
    stripApproved,
  } = require("./shared/host_approval_gate"));
} catch (_e) {
  createTurnRunner = require("../shared/run_moon_turn").createTurnRunner;
  createHostFfi = require("../shared/host_ffi").createHostFfi;
  projectAgentStep = require("../shared/agent_loop_product_wire").projectAgentStep;
  ({
    createApprovalGate,
    canonicalAction,
    actionFromKind,
    stripApproved,
  } = require("../shared/host_approval_gate"));
}
const { getSessionStore } = require("./sessions");
const { resolveSessionTurnBotId } = require("../shared/session_identity");
// M52b: 一轮结束把真正落盘的产物挑出来存进消息行（否则刷新就丢图片/ics/eml 卡）。
const { collectTurnArtifacts } = require("./turn_artifacts");
const { buildRoomContextForSurface } = require("../shared/room_context");
let wxCard = null;
try { wxCard = require("../shared/wx_card"); } catch (_) { try { wxCard = require("./shared/wx_card"); } catch (_e) { wxCard = null; } }
const { buildDiscretionPrompt, parseDiscretionReply } = require("../shared/room_discretion");
const { createRoomRuntime, roomSafeText: sharedRoomSafeText } = require("../shared/room_runtime");
const { createRoomTurns } = require("../shared/room_turns");
const { createArtifactIo } = require("../shared/artifact_io");
const { dispatchRoomTurn } = require("../shared/room_dispatch");
const agentActivity = require("../shared/agent_activity");
const agentState = require("../shared/agent_state");
const agentWorkspace = require("../shared/agent_workspace");
const artifactGraph = require("../shared/artifact_graph");
const pluginManifest = require("../shared/plugin_manifest");
const assistantPack = require("../shared/assistant_pack");
const { turnEvidenceFromResult } = require("../shared/turn_evidence");
const { buildAssistantTurnPrefix } = require("../shared/assistant_turn_context");
/* 第 140 轮（H-02）：只读 Shell 审批归类与白话摘要。规则与桌面端共用一份。 */
const shellApprovalPlan = require("../shared/shell_approval_plan");
/* 第 143 轮（I-03）：公众号工具的动作分级与白话审批摘要。 */
const wechatApprovalPlan = require("../shared/wechat_approval_plan");
const taskDag = require("../shared/task_dag");
const agentMemory = require("../shared/agent_memory");
const llmBudget = require("../shared/llm_budget");
const promptRegistry = require("../shared/prompt_registry");
const { resolveMachineId } = require("../shared/machine_identity");
// KP-04 回合计时：唯一 schema/派生来自 hosts/shared/turn_latency.js；这里只负责
// 「何时取时间戳」，公式绝不在此重算（与 measure 脚本、验收门同一份模块）。
const turnLatency = require("../shared/turn_latency");
const { codeStamp: mainCodeStamp, reloadDecision } = require("./reload_policy");

// ⌘R 只重载界面，主进程模块的 require 缓存不会动 —— 用户会看到「界面变了、行为没变」。
// 这两个常量让它能自己判断：磁盘上的 .js 是不是比这个进程启动时更新。
const MAIN_CODE_DIRS = [__dirname, path.join(__dirname, "..", "shared")];
const MAIN_CODE_STAMP_AT_BOOT = mainCodeStamp(MAIN_CODE_DIRS);

// GP-93/94/95 — Markdown/链接纪律 (official spec §5.6). Policy + open route in
// one module pair used by both the main process and the smoke probe, so the
// probe asserts the shipped code rather than a copy of it.
let createLinkOpen;
try {
  createLinkOpen = require("./link_open").createLinkOpen;
} catch (_e) {
  createLinkOpen = require("../desktop/link_open").createLinkOpen;
}

let createProductSurface;
try {
  createProductSurface = require("./product_surface").createProductSurface;
} catch (_e) {
  try {
    createProductSurface = require("../desktop/product_surface").createProductSurface;
  } catch (_e2) {
    // Wave G surface not built yet — IPC handlers answer honestly instead of crashing.
    createProductSurface = () => ({
      unavailable: true,
      bots: {},
      settings: { get: () => ({ ok: false, error: "product_surface missing" }) },
    });
  }
}

// GP-99/100/101/102 — §8.3 secure secret input. The vault stores values on the
// Host side only; the renderer sees a handle + `****last4`.
const { createSecretVault, createSafeStorageProtector, inspectKeyStorage } = require("./secret_vault");
// GP-103/104 — §8.4 untrusted marking is applied in the kernel (the fence text
// is written by `continue_after_host_ffi`); the renderer loads the same grammar
// from hosts/shared/untrusted_fence.js to render the badge.

let createCnInboundServer;
try {
  createCnInboundServer = require("./shared/cn_inbound_server").createCnInboundServer;
} catch (_e) {
  createCnInboundServer = require("../shared/cn_inbound_server").createCnInboundServer;
}

/* 渠道扫码关联的一次性绑定码（纯状态机，不碰磁盘/网络）。 */
let createChannelBindManager;
try {
  createChannelBindManager = require("./shared/channel_bind").createChannelBindManager;
} catch (_e) {
  createChannelBindManager = require("../shared/channel_bind").createChannelBindManager;
}

// A3-7（关 R-A3-6d/e）：桌面的「我接在哪个中转上」与「以 box 角色登记上去」。
// 这两个模块放在 hosts/shared/relay/ 而不是 desktop/ 里，因为服务器侧（box_main）
// 与门禁都要用同一份归一逻辑 —— 两处各写一遍就会出现「门禁认、产品不认」。
let relayConfigMod;
try {
  relayConfigMod = require("./shared/relay/relay_config");
} catch (_e) {
  relayConfigMod = require("../shared/relay/relay_config");
}
let relayBoxMod;
try {
  relayBoxMod = require("./shared/relay/relay_box_client");
} catch (_e) {
  relayBoxMod = require("../shared/relay/relay_box_client");
}
// A3-11（部分关 R-A3-6h）：配置热生效的观察器。与上面两个模块同一套双路径兜底
// —— 打包后 hosts/shared 会被拷进 shared/，开发态与装机态的 require 根不同。
let relayWatchMod;
try {
  relayWatchMod = require("./shared/relay/relay_config_watch");
} catch (_e) {
  relayWatchMod = require("../shared/relay/relay_config_watch");
}
// §5⑫ 启动日志说人话：把 errno / 真实目标 / 收敛策略从日志回调里抽出来，
// 做成可单测的共享模块（与上面三个同样走开发态/装机态双路径兜底）。
let relayFailureCopy;
try {
  relayFailureCopy = require("./shared/relay/relay_failure_copy");
} catch (_e) {
  relayFailureCopy = require("../shared/relay/relay_failure_copy");
}
// A3-12（关 R-A3-6h 的凭证明文半条）：安全格式的 relay.json 读写。
let relaySecretsMod;
try {
  relaySecretsMod = require("./shared/relay/relay_secrets");
} catch (_e) {
  relaySecretsMod = require("../shared/relay/relay_secrets");
}
// A3-14（关 R-A3-6h 的「没有设置界面」）：给 UI 用的掩码视图与保存逻辑。
let relaySettingsMod;
try {
  relaySettingsMod = require("./shared/relay/relay_settings");
} catch (_e) {
  relaySettingsMod = require("../shared/relay/relay_settings");
}
// A3-16（部分关 R-A3-8a）：中转地址自检 —— 「这个地址手机敲得到吗」。
// 同一个静音模块也决定了要不要把 relay 段塞进配对回执。
let relayHostAudit;
try {
  relayHostAudit = require("./shared/relay/relay_host_audit");
} catch (_e) {
  relayHostAudit = require("../shared/relay/relay_host_audit");
}
// 只在码变了才打一行 warn，别每次配对都刷屏。
let relayHandoffAuditLogged = "";

// Pairing-v1: shared code manager (IPC + HTTP routes see the same instance).
let createPairingCodeManager;
try {
  createPairingCodeManager = require("./shared/desktop_pairing").createPairingCodeManager;
} catch (_e) {
  createPairingCodeManager = require("../shared/desktop_pairing").createPairingCodeManager;
}
const pairingCodeManager = createPairingCodeManager();

// 内核注册表里的设备 id 只有一个真相来源：desk-1 / phone-ios / phone-android
// （box_host 的 seed()）。这里内联的 onTurn 以前自己拼 `${machineKind}-1`，
// 于是手机的回合挂在注册表里根本不存在的 `android-1` 上 —— HTTP 200、回复也
// 有，但设备工具 0 个、花名册点不亮。共用同一个函数，防止两处再各写一套。
// ADR 0008 的配对令牌由共享模块解析（env → data/host/turn-token → 生成 0600）。
// 界面上要把它交给用户，所以这里只读同一个真相来源，不另存一份。
let p0;
try {
  p0 = require("./shared/p0_security");
} catch (_e) {
  p0 = require("../shared/p0_security");
}

let autoUpdater = null;
try {
  autoUpdater = require("electron-updater").autoUpdater;
} catch (_e) {
  autoUpdater = null;
}

/**
 * Whether this packaged app carries a baked github publish config (resources/
 * app-update.yml). If so, electron-updater already knows its feed (GitHub
 * Releases) with no env override. This lets us report OTA "feed_configured"
 * honestly instead of conflating it with the optional BITBOT_UPDATE_FEED_URL
 * self-host override.
 */
function hasBakedGithubFeed() {
  try {
    if (!RESOURCES_PATH) return false;
    const p = path.join(RESOURCES_PATH, "app-update.yml");
    if (!fs.existsSync(p)) return false;
    return /provider:\s*['"]?github/i.test(fs.readFileSync(p, "utf8"));
  } catch (_) {
    return false;
  }
}

/** CN inbound HTTP server (钉钉/飞书/企微 callbacks). */
let cnInbound = null;
/* 手机公网入口：如果本机有具名隧道配置，就在桌面启动后自动拉起
   cloudflared。否则用户「重启项目」后手机就只剩 Cloudflare 1033。 */
let mobileTunnelChild = null;

/* Layout contract v1 §6: dev-mode may also be requested at launch. This is
   the ONLY way dev surfaces appear without the Settings switch, and the
   renderer badge makes the mode visible either way. */
const DEV_MODE_LAUNCH = process.argv.includes("--bitbot-devmode") || process.env.BITBOT_DEVMODE === "1";

/**
 * Path roots — see hosts/desktop/paths.js for the full contract.
 *
 *   SRC_ROOT  : the MoonBit code tree (`moon run cmd/desktop_turn` runs
 *               there); null in a packaged install
 *   REPO_ROOT : the root the host modules work from (= SRC_ROOT in dev,
 *               = the user-data parent when there is no source tree)
 *   DATA_ROOT : user data (sessions / rooms / memory / routines / secrets)
 *
 * The previous inline resolver probed for `moon.mod.json`, but MoonBit's
 * module file is `moon.mod`, so that probe could never match and the only
 * working fallback was a hard-coded developer path
 * (`/Users/zfl/Downloads/bitbot`). A packaged build therefore had no way to
 * find its kernel. We now:
 *   - probe the real module file name,
 *   - probe the kernel staged into the app resources (packaged builds),
 *   - and return null instead of guessing, so a missing kernel is reported
 *     honestly instead of surfacing as "moon exited 255".
 */
const { resolveRepoRoot, resolveDataRoot, resolveMoonBin, resolveKernelBin, describeMissingKernel } = require("./paths");

/** Resources dir of a packaged app (undefined in dev). */
const RESOURCES_PATH = (() => {
  try {
    return app.isPackaged && !IS_DEV_BUILD && process.resourcesPath ? process.resourcesPath : null;
  } catch (_) {
    return null;
  }
})();

/** Where the kernel lives when it is shipped inside the app bundle. */
const BUNDLED_KERNEL_ROOT = RESOURCES_PATH ? path.join(RESOURCES_PATH, "kernel") : null;

/** The MoonBit *source* tree, or null in a packaged install (which ships the
 *  compiled kernel instead). Nothing below may guess this one. */
const SRC_ROOT = resolveRepoRoot({
  dirname: __dirname,
  kernelRoot: BUNDLED_KERNEL_ROOT,
  resourcesPath: RESOURCES_PATH,
});

/** The compiled kernel binary shipped in the app bundle (packaged builds).
 *  When present the host runs it directly instead of `moon run ...`, so the
 *  end user needs neither a MoonBit toolchain nor the kernel source tree. */
const KERNEL_BIN = resolveKernelBin({
  env: process.env,
  resourcesPath: RESOURCES_PATH,
  kernelRoot: BUNDLED_KERNEL_ROOT,
});

/** The `moon` executable: bundled copy first, then $MOON_BIN, then PATH. */
const MOON_BIN = resolveMoonBin({
  env: process.env,
  resourcesPath: RESOURCES_PATH,
  kernelRoot: BUNDLED_KERNEL_ROOT,
});
if (MOON_BIN && !process.env.MOON_BIN) process.env.MOON_BIN = MOON_BIN;

/** OS-managed user-data dir. Packaged builds keep user data here. */
const USER_DATA_DIR = (() => {
  try {
    return app.getPath ? app.getPath("userData") : null;
  } catch (_) {
    return null;
  }
})();

/** User data root. Dev keeps the historical <repo>/data layout.
 *
 *  `packaged` must go through IS_DEV_BUILD, not `app.isPackaged` alone: the
 *  dev-app bundle runs from `Contents/Resources/app`, so Electron reports
 *  isPackaged=true even though this IS a checkout. Trusting it moved two
 *  things at once — user data to `~/Library/Application Support/Bit Bot/data`
 *  and (worse) the kernel cwd to `dirname(DATA_ROOT)`, i.e. a directory with
 *  no `moon.mod`. Double-clicking the app then opened on a red
 *  "moon exited 255 / failed to resolve path cmd/main" box while
 *  `start-desktop.sh` worked fine, and the two launchers quietly kept two
 *  different session stores. */
const DATA_ROOT = resolveDataRoot({
  repoRoot: SRC_ROOT,
  userDataDir: USER_DATA_DIR,
  packaged: Boolean(app.isPackaged) && !IS_DEV_BUILD,
});

/* ── 第 138 轮（第八轮走查 G-08）：崩溃自恢复 ──────────────────────────
 * run_state.json 在启动时写 running:true，正常退出在 before-quit 写 running:false；
 * 进程被 GPU / Network service 崩溃或强杀打断时来不及写 → 下次启动看见 running:true
 * 就知道「上次非正常退出」，渲染层据此提示「已恢复，刚才那轮中断，可续跑」。
 * GPU / 网络子进程崩溃（Electron 会自动拉起子进程）时也会记一笔并通知页面。 */
const RUN_STATE_PATH = path.join(DATA_ROOT, "desktop", "run_state.json");
let recoveryInfo = null;
function readRunState() {
  try { const v = JSON.parse(fs.readFileSync(RUN_STATE_PATH, "utf8")); return v && typeof v === "object" ? v : {}; }
  catch (_) { return {}; }
}
function writeRunState(patch) {
  try {
    const dir = path.dirname(RUN_STATE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const next = Object.assign(readRunState(), patch || {}, { updated_at: new Date().toISOString() });
    fs.writeFileSync(RUN_STATE_PATH, JSON.stringify(next));
    return next;
  } catch (_) { return null; }
}
function pushRecoveryNotice(target, notice) {
  try {
    const list = target === "all" ? BrowserWindow.getAllWindows() : (mainWindow ? [mainWindow] : []);
    for (const w of list) {
      if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) {
        w.webContents.send("bitbot:recovery:notice", notice || {});
      }
    }
  } catch (_) { /* 通知失败不影响恢复 */ }
}
function initCrashRecovery() {
  const prev = readRunState();
  const unclean = Boolean(prev && prev.running === true && Number(prev.pid) !== process.pid);
  if (unclean) {
    recoveryInfo = {
      crashed: true,
      at: String(prev.updated_at || ""),
      reason: "unclean_exit",
      active_room: String(prev.active_room || ""),
      active_session: String(prev.active_session || ""),
      child: prev.child_crash || null,
    };
    process.stdout.write(`[desktop] crash-recovery detected previous unclean exit at=${recoveryInfo.at}\n`);
  }
  writeRunState({
    running: true,
    pid: process.pid,
    started_at: new Date().toISOString(),
    child_crash: null,
  });
}
function recordChildCrash(kind, details) {
  const d = details && typeof details === "object" ? details : {};
  const rec = {
    kind: String(kind || ""),
    type: String(d.type || ""),
    reason: String(d.reason || ""),
    exitCode: d.exitCode != null ? Number(d.exitCode) : null,
    at: new Date().toISOString(),
  };
  writeRunState({ child_crash: rec });
  if (!recoveryInfo) recoveryInfo = { crashed: true, at: rec.at, reason: rec.kind + ":" + rec.reason, active_room: "", active_session: "", child: rec };
  else recoveryInfo = Object.assign({}, recoveryInfo, { child: rec });
  process.stdout.write(`[desktop] child-process-gone kind=${rec.kind} type=${rec.type} reason=${rec.reason} exit=${rec.exitCode}\n`);
  pushRecoveryNotice("all", { kind: "child_recovered", child: rec });
}
app.on("child-process-gone", (_ev, details) => recordChildCrash("child", details));
app.on("render-process-gone", (_ev, _wc, details) => {
  recordChildCrash("renderer", details);
  try {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
      mainWindow.webContents.reload();
    }
  } catch (_) { /* reload 失败下次手动打开仍会看到崩溃提示 */ }
});
ipcMain.handle("bitbot:recovery:take", async () => recoveryInfo || { crashed: false });
ipcMain.handle("bitbot:recovery:dismiss", async () => { recoveryInfo = null; return { ok: true }; });
ipcMain.on("bitbot:recovery:markActive", (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  writeRunState({
    active_room: String(p.active_room || ""),
    active_session: String(p.active_session || ""),
  });
});


/** The root the host modules work from. In dev it IS the source tree.
 *  A packaged install has no source tree, but those modules read `repoRoot` as
 *  "the directory whose `data/` holds the user data" — for a packaged app that
 *  is the user-data dir (DATA_ROOT is `<userData>/data`). Deriving it from
 *  DATA_ROOT keeps every `<repoRoot>/data/...` write landing in the right place
 *  instead of throwing on a null path; source-only helpers (`scripts/*.sh`)
 *  then report "missing" on their own instead of crashing the host. */
const REPO_ROOT = SRC_ROOT || (DATA_ROOT ? path.dirname(DATA_ROOT) : null);

// A1-2：与 sessions.js / product_surface.js 共用同一个 dataRoot 的镜像句柄，
// 这样回合事件落进的库，正是 A1-1 路由（createCnInboundServer 的 eventLog）读的那份。
// 关默认（BITBOT_EVENT_DUAL_WRITE / BITBOT_EVENT_ONLY 都没开）时这个句柄不开库、
// emit 全是 no-op，路由继续诚实 503、零足迹。
// DATA_ROOT 在极端装坏时可能是 null（resolveDataRoot 会返空）；模块加载期不能
// path.resolve(null) 把主进程崩掉（那会把「内核未找到」的优雅提示一起打死）。
const turnMirror = DATA_ROOT ? turnEvents.getMirror(DATA_ROOT) : null;

/* KP-04：桌面私聊回合的计时槽。桌面 composer 同一时刻只跑一条私聊回合
   （busyMarked 计数），所以一个槽足够；取时间戳的时机集中在这里，公式在
   turn_latency.js 里唯一实现。群聊/例行不走这条取数路径（没有渲染层的
   enter_epoch_ms），保持不记录——绝不拿别的回合的时间凑数。 */
let activeTurnLatency = null;

// 首个真流式 token 到 Host 时打一次；之后不再覆盖。
function markTurnFirstTokenIfStreaming(chunk) {
  if (!activeTurnLatency || activeTurnLatency.first_token_at_ms > 0) return;
  const hasContent =
    chunk &&
    (chunk.phase === "delta" || chunk.phase === "partial") &&
    String(chunk.text || chunk.partial || "").length > 0;
  if (hasContent) activeTurnLatency.first_token_at_ms = Date.now();
}

/* KP-08 尾账 #67：把「已经吐到屏上的那半句」扣在回合槽上。
   取消时内核交回的 content 是空串（run_moon_turn.js 让在跑的 FFI 调用和
   cancelPromise 抢跑，赢的那侧直接丢掉 host_ffi 的增量累积），Host 是这一路
   唯一同时看着增量、cancelState 和落库的层，所以半句只能在这扣、在这补进会话。
   判据与 first_token 同一条（只有私聊回合在跑才扣）：群聊/routine 也广播同一个
   handler，拿别人的半句冒充这一轮的回答比丢掉更糟。 */
function latchTurnPartialIfStreaming(chunk) {
  if (!activeTurnLatency || !chunk) return;
  if (chunk.phase !== "delta" && chunk.phase !== "partial") return;
  // host_ffi 的 partial 字段是「到目前为止的全文」，不是增量；只认它。
  const full = String(chunk.partial || "");
  if (full.length > 0) activeTurnLatency.partial_text = full;
}

// 回合收尾（无论成功/失败/取消）落一行 jsonl，然后清空槽——时间线到此为止。
function flushTurnLatency() {
  const slot = activeTurnLatency;
  activeTurnLatency = null;
  if (!slot || !DATA_ROOT) return null;
  slot.accepted_at_ms = Date.now();
  try {
    return turnLatency.appendRecord(DATA_ROOT, slot);
  } catch (_) {
    /* 计时落盘绝不影响回合本身 */
    return null;
  }
}

if (!SRC_ROOT && !KERNEL_BIN) {
  // Honest failure: neither a checkout to run `moon` from nor a bundled
  // kernel binary, so there is no Product Brain in this install.
  const why = describeMissingKernel({ env: process.env });
  console.error("[bitbot] FATAL: " + why);
  try {
    app.whenReady().then(() => {
      dialog.showErrorBox("Bit Bot — 内核未找到", why + "\n\n当前安装无法启动月之核心(Product Brain)。");
    });
  } catch (_) { /* headless */ }
}

/** Last OTA check result — honest residual until feed + packaged app. */
const otaState = {
  last_check: null,
  last_result: null,
  update_available: false,
  update_downloaded: false,
  error: null,
};

/**
 * GP-77: persist install + OTA state so the shared Host (`update_status` kind)
 * reads the real values even from the CLI process. Read-only for the Computer
 * stores — app updates never touch data/desktop/computer.json or data/box.
 */
function persistAppInstallState() {
  try {
    const dir = path.join(DATA_ROOT, "desktop");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "app-install.json"),
      JSON.stringify(
        {
          version: app.getVersion ? app.getVersion() : null,
          packaged: app.isPackaged,
          updater_loaded: Boolean(autoUpdater),
          at: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
  } catch (_) { /* dev-run without write perms: update_status reports null */ }
}
function persistOtaState() {
  try {
    const dir = path.join(DATA_ROOT, "desktop");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "ota-state.json"),
      JSON.stringify(
        {
          last_check: otaState.last_check,
          last_result: otaState.last_result,
          update_available: otaState.update_available,
          update_downloaded: otaState.update_downloaded,
          error: otaState.error,
        },
        null,
        2,
      ),
    );
  } catch (_) { /* same */ }
}
if (autoUpdater) {
  autoUpdater.on("update-downloaded", (info) => {
    otaState.update_downloaded = true;
    otaState.last_result = { version: (info && info.version) || null };
    persistOtaState();
  });
}

/* 密钥文件的位置：开发时就在 hosts/desktop/.env.local（历史布局），装机后
 * 必须是 userData —— app.asar 是只读的，__dirname 在包里指向 asar 内部，
 * 往那儿写会 ENOENT 并在 require 阶段抛未捕获异常（2026-10-29 真打包实测：
 * 主进程直接炸，窗口都没出来）。路径必须跟着 DATA_ROOT 一起搬。 */
// GP-185: `.env.local` 的切分/引号/注释只有 hosts/shared/host_env.js 一份。
// 打包态是平铺布局（shared/ 与 desktop/ 同级），开发态在 ../shared —— 两种都试。
let hostEnv;
try {
  hostEnv = require("./shared/host_env");
} catch (_e) {
  hostEnv = require("../shared/host_env");
}
const { parseEnvFile } = hostEnv;

/* 密钥落哪个 .env.local：打包后进 user-data；源码跑就是 hosts/desktop/.env.local。
   【2026-12-06】加 BITBOT_ENV_LOCAL 覆盖：门禁/多实例跑的时候，「设置 → 凭证」
   写的是**用户自己的仓库文件**（实测：一条 provider 切换的 E2E 把真 .env.local 里的
   BITBOT_LLM_PROVIDER 改成了 qwen）。隔离根必须能管到这个文件，否则「读的是夹具、
   写的是用户」—— 那既脏了用户环境，也让门禁的结论取决于本机残留。 */
const DESKTOP_ENV_LOCAL = String(process.env.BITBOT_ENV_LOCAL || "").trim()
  ? path.resolve(String(process.env.BITBOT_ENV_LOCAL).trim())
  : app.isPackaged && !IS_DEV_BUILD && USER_DATA_DIR
    ? path.join(USER_DATA_DIR, ".env.local")
    : path.join(__dirname, ".env.local");
/* 凭证白名单、掩码、落盘都在共享层；桌面只是决定"写哪个文件"。 */
const { ALLOWED_SECRET_KEYS, SECRET_STATUS_KEYS, maskSecret, createEnvLocalStore } = require("../shared/env_local");
const { cnChannelGate, buildCnChannels } = require("../shared/cn_channels");

/** GP-185: parsing lives in hosts/shared/host_env.js (one copy for every host). */


/**
 * Load hosts/desktop/.env.local then repo .env.local (never commit secrets).
 * GP-185: one implementation (shared/host_env.js); Desktop only decides order,
 * overwrite policy and where the logs go.
 * @param {{overwrite?: boolean}} opts — overwrite=true applies file values over process.env
 */
function loadEnvLocalFiles(opts = {}) {
  const overwrite = Boolean(opts && opts.overwrite);
  const candidates = [DESKTOP_ENV_LOCAL, path.join(REPO_ROOT, ".env.local")];
  if (USER_DATA_DIR) candidates.push(path.join(USER_DATA_DIR, ".env.local"));
  hostEnv.loadEnvFiles(candidates, {
    overwrite,
    onFile: (file) =>
      process.stdout.write(`[desktop] loaded env file ${file}\n`),
    onError: (err, file) =>
      process.stderr.write(
        `[desktop] env load failed ${file}: ${err && err.message ? err.message : err}\n`,
      ),
  });
}
loadEnvLocalFiles();
// Bot timezone default = system timezone (never hardcoded UTC). Seed BITBOT_TZ
// once so the routine daemon + product_surface agree; a real user override or a
// value already in .env.local takes precedence.
if (!String(process.env.BITBOT_TZ || "").trim()) {
  let sysTz = "UTC";
  try {
    sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone || process.env.TZ || "UTC";
  } catch (_) { /* ignore */ }
  process.env.BITBOT_TZ = sysTz;
}

/* 凭证的落盘规则住在共享层（hosts/shared/env_local.js）：桌面与服务端必须
   用同一份「只写这一批键、绝不整份重载」的口径。 */
const envLocalStore = createEnvLocalStore({
  file: DESKTOP_ENV_LOCAL,
  allowedKeys: ALLOWED_SECRET_KEYS,
  parse: parseEnvFile,
});
function upsertDesktopEnvLocal(patch) {
  return envLocalStore.upsert(patch);
}


/**
 * If Cloud Agent / shell injected BITBOT_* into process.env but .env.local
 * lacks them, persist for Settings + acceptance gate (never write stubs).
 *
 * 两个闸门（都是实测踩出来的）：
 * 1. BITBOT_NO_SECRET_SYNC=1：门禁隔离了 data/，但 .env.local 是固定路径
 *    （不在 REPO_ROOT 下），门禁注入的假 key 会被这里同步进用户的真文件。
 *    门禁一律带这个开关。
 * 2. stub 值识别：门禁的假值长 "e2e-stub-key" / "e2e-stub" 这样——只认
 *    /^stub/i 拦不住它们（实测漏过，把用户 .env.local 里的真实 key 顶掉了）。
 */
function syncInjectedSecretsToEnvLocal() {
  if (process.env.BITBOT_NO_SECRET_SYNC === "1") {
    return { ok: true, synced: [], skipped: "BITBOT_NO_SECRET_SYNC=1" };
  }
  const current = parseEnvFile(DESKTOP_ENV_LOCAL);
  const patch = {};
  for (const k of ALLOWED_SECRET_KEYS) {
    const v = String(process.env[k] || "").trim();
    if (!v) continue;
    if (/^(e2e[-_])?(stub|dummy|placeholder)/i.test(v) || v === "test" || v === "changeme") continue;
    if (current[k]) continue;
    patch[k] = v;
  }
  if (!Object.keys(patch).length) return { ok: true, synced: [] };
  const r = upsertDesktopEnvLocal(patch);
  process.stdout.write(
    `[desktop] synced injected secrets → .env.local: ${(r.applied || Object.keys(patch)).join(",")}\n`,
  );
  return r;
}



/* 同步注入的密钥是「顺手帮忙」，不能成为启动的单点。写不进去（装机后的
   只读位置、权限异常）要带着原因继续跑，交给 IPC 层如实回话。 */
try {
  syncInjectedSecretsToEnvLocal();
} catch (err) {
  process.stderr.write(
    "[desktop] secret sync skipped: " + (err && err.message ? err.message : String(err)) + "\n",
  );
}

// 产品默认：内容审核默认开启，除非用户显式关掉。现在才填，见上面的注释。
if (process.env.BITBOT_CONTENT_MODERATION === undefined) {
  process.env.BITBOT_CONTENT_MODERATION = "1";
}

const runner = createTurnRunner(REPO_ROOT, { dataRoot: DATA_ROOT, moonBin: MOON_BIN, kernelBin: KERNEL_BIN });
let releaseActiveTurnCancel = null;
/* KP-02：让界面知道「现在到底有没有回合在跑」。
 *
 * 这是「停止」按钮能不能被按到的前置：按钮在 DOM 里从一开始就有（`#turn-cancel`），
 * 但**没有任何人把它取消隐藏**，于是它永远藏着 —— 用户根本没有停止这个动作可点。
 * 用计数而不是布尔：私聊回合与群回合可以同时跑，谁先结束都不该把另一个的停止按钮收掉。
 * 只在 0↔N 的**跃变**时广播，渲染层负责镜像，不要让它自己去猜。 */
let activeTurnCount = 0;
function setTurnActivity(delta) {
  const before = activeTurnCount > 0;
  activeTurnCount = Math.max(0, activeTurnCount + delta);
  const after = activeTurnCount > 0;
  if (before !== after) broadcast("bitbot:turn-busy", { busy: after, count: activeTurnCount });
}
const approvalGate = createApprovalGate();
let liveLoopApproval = null;
/* 第 140 轮（H-02）：用户点过「只读命令本次会话都允许」的会话。
   只活在本次桌面进程里（重启要重新授权）；只影响归类为只读的 Shell，
   可写命令永远不会走这条捷径。 */
const sessionReadonlyGrants = new Map();
function sessionReadonlyGranted(sessionId) {
  const sid = String(sessionId || "");
  if (!sid) return false;
  if (!sessionReadonlyGrants.has(sid)) return false;
  sessionReadonlyGrants.set(sid, Date.now());
  return true;
}
function grantSessionReadonly(sessionId) {
  const sid = String(sessionId || "");
  if (!sid) return false;
  sessionReadonlyGrants.set(sid, Date.now());
  if (sessionReadonlyGrants.size > 200) {
    const oldest = sessionReadonlyGrants.keys().next().value;
    if (oldest != null) sessionReadonlyGrants.delete(oldest);
  }
  return true;
}

/* 第 143 轮（I-03）：公众号工具的用户授权。
   - 仅这一次：记住这个 turnId，同轮剩下的公众号动作不再逐条问（群发除外）；
   - 本次会话允许：同时记住 sessionId，后续轮次也不再问（群发仍然每次问）。
   只存在于当前桌面进程内存里，重启即失效。 */
const wechatTurnGrants = new Set();
const wechatSessionGrants = new Map();
function wechatGrantForTurn(turnId) {
  const tid = String(turnId || "");
  return !!tid && wechatTurnGrants.has(tid);
}
function wechatGrantForSession(sessionId) {
  const sid = String(sessionId || "");
  if (!sid || !wechatSessionGrants.has(sid)) return false;
  wechatSessionGrants.set(sid, Date.now());
  return true;
}
function grantWechatTurn(turnId) {
  const tid = String(turnId || "");
  if (!tid) return false;
  wechatTurnGrants.add(tid);
  if (wechatTurnGrants.size > 200) {
    const oldest = wechatTurnGrants.values().next().value;
    if (oldest != null) wechatTurnGrants.delete(oldest);
  }
  return true;
}
function grantWechatSession(sessionId) {
  const sid = String(sessionId || "");
  if (!sid) return false;
  wechatSessionGrants.set(sid, Date.now());
  if (wechatSessionGrants.size > 200) {
    const oldest = wechatSessionGrants.keys().next().value;
    if (oldest != null) wechatSessionGrants.delete(oldest);
  }
  return true;
}
const sessions = getSessionStore(REPO_ROOT, { dataRoot: DATA_ROOT });
const ffi = createHostFfi(REPO_ROOT, { dataRoot: DATA_ROOT, kernelBin: KERNEL_BIN });
/* 名下的日程要真跑，就必须在这个进程里跑 —— 只有这里拿着模型凭证。
 * 以前桌面端从没注册过 turn runner：Bot 日程到点派活会直接
 * routine_turn_runner_missing，界面上一声不响。 */
try {
  if (typeof ffi.setTurnRunner === "function") {
    ffi.setTurnRunner((text, ctx) => runner.runTurn(text, ctx));
  }
} catch (err) {
  process.stderr.write(`[desktop] setTurnRunner failed: ${(err && err.message) || err}\n`);
}
/** Wave G stores: bots / settings / approvals / computer / rooms / usage (docs/grok-desktop-parity/ipc-contract.md §2). */
const botAbilities = require("../shared/bot_abilities");
const connections = require("../shared/connections");
const surface = createProductSurface(REPO_ROOT, { dataRoot: DATA_ROOT, sessions });

/**
 * 这一回合到底属于哪个 Bot。
 *
 * 渲染层带来的 `botId` 是 UI 状态，可能过期：用户点开会话行只切了 session、
 * 没切 Bot，或重启后 activeBotId 退回默认值。上下文槽位是
 * `<bot>__<session>`，Bot 一旦算错，上一轮事实就落在另一个文件里 ——
 * 历史还在，模型却失忆。
 *
 * 所以 DM 会话以**会话标题**为准（`<Bot 名> · DM`），Host 在回合入口再算
 * 一次；非 DM 会话仍尊重渲染层给的 botId。
 */
function turnBotIdForSession(sessionId, requestedBotId) {
  return resolveSessionTurnBotId({
    sessionId,
    requestedBotId,
    getSession: (id) => sessions.get(id),
    listBots: () => surface.listBotsView(),
    defaultBotId: "agent-bit",
  });
}

/* ===== GitHub · 本机 gh 连接面 ==========================================
 * 账号认证交给 GitHub CLI 自己（钥匙串里已经有登录态），这里只做三件
 * 产品动作：读状态 / 列仓库 / 在选中的仓库提 issue。**不读 token、不落 token**，
 * 也不把 `gh auth token` 的输出带进渲染层。gh 找不到或没登录都如实回错。 */
const GH_CANDIDATES = [
  process.env.BITBOT_GH_BIN,
  "/opt/homebrew/bin/gh",
  "/usr/local/bin/gh",
].concat(process.platform === "win32" ? ["gh.exe"] : ["gh"]);
function resolveGhBin() {
  for (const c of GH_CANDIDATES) {
    if (!c) continue;
    try {
      if (c === "gh" || c === "gh.exe") return c;
      if (fs.existsSync(c)) return c;
    } catch (_) { /* next */ }
  }
  return "";
}
function ghExec(args, opts) {
  const bin = resolveGhBin();
  if (!bin) return Promise.resolve({ ok: false, error: "gh_not_found", hint: "安装 GitHub CLI：brew install gh" });
  return new Promise((resolve) => {
    execFile(bin, args, {
      cwd: REPO_ROOT,
      timeout: (opts && opts.timeout) || 30000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
    }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || stdout || err.message || "").trim();
        resolve({ ok: false, error: "gh_failed", detail: detail.slice(0, 1200) });
        return;
      }
      resolve({ ok: true, stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}
async function githubStatus() {
  const bin = resolveGhBin();
  if (!bin) return { ok: false, error: "gh_not_found", hint: "安装 GitHub CLI：brew install gh" };
  const r = await ghExec(["auth", "status", "--json", "hosts"], { timeout: 15000 });
  if (!r.ok) return { ok: false, error: r.error, detail: r.detail || "GitHub 未登录", hint: "在终端运行 gh auth login" };
  let hosts = {};
  try { hosts = (JSON.parse(r.stdout || "{}").hosts) || {}; } catch (_) { hosts = {}; }
  const list = hosts["github.com"] || [];
  const active = list.find((x) => x && x.active) || list[0] || null;
  return {
    ok: true,
    connected: Boolean(active),
    login: active ? String(active.login || "") : "",
    scopes: active ? String(active.scopes || "") : "",
    account_count: list.length,
    gh_bin: bin,
  };
}
async function githubRepos(payload) {
  const limit = Math.max(1, Math.min(200, Number((payload && payload.limit) || 100)));
  const r = await ghExec([
    "repo", "list", "--limit", String(limit),
    "--json", "nameWithOwner,description,visibility,updatedAt,primaryLanguage",
  ]);
  if (!r.ok) return { ok: false, error: r.error, detail: r.detail || "" };
  let repos = [];
  try { repos = JSON.parse(r.stdout || "[]"); } catch (_) { repos = []; }
  if (!Array.isArray(repos)) repos = [];
  return { ok: true, repos };
}

function devTeamMembers() {
  // 软件开发模板的默认四人组：需求 / 设计 / 开发 / 评审。
  // 先找 teammate（同一次会话里刚建的），再找同名 Bot；不再用短名猜人。
  const wanted = ["需求", "设计", "开发", "评审"];
  let teammates = [];
  try {
    const p = path.join(DATA_ROOT, "agents", "teammates.json");
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
      if (Array.isArray(parsed)) teammates = parsed;
    }
  } catch (_) { teammates = []; }
  let bots = [];
  try { bots = (surface.loadBots().bots || []); } catch (_) { bots = []; }
  const out = [];
  for (const name of wanted) {
    const t = teammates.find((x) => x && String(x.name || "") === name);
    if (t && t.id) { out.push(String(t.id)); continue; }
    const b = bots.find((x) => x && String(x.name || "") === name);
    if (b && b.id) out.push(String(b.id));
  }
  return out;
}

async function githubCreatePR(payload) {
  const repo = String((payload && payload.repo) || "").trim();
  const head = String((payload && payload.head) || "").trim();
  const base = String((payload && payload.base) || "main").trim();
  const title = String((payload && payload.title) || "").trim().slice(0, 240);
  const body = String((payload && payload.body) || "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return { ok: false, error: "bad_repo", detail: "仓库格式应为 owner/name" };
  }
  if (!head) return { ok: false, error: "head_required", detail: "请填写已推送到远端的源分支" };
  if (!title) return { ok: false, error: "title_required" };
  const r = await ghExec([
    "pr", "create", "--repo", repo,
    "--head", head, "--base", base,
    "--title", title,
    "--body", body || "（未填写描述）",
  ], { timeout: 60000 });
  if (!r.ok) return { ok: false, error: r.error, detail: r.detail || "" };
  const url = (r.stdout.match(/https:\/\/github\.com\/\S+\/pull\/\d+/) || [""])[0];
  return { ok: true, url, number: (url.match(/\/pull\/(\d+)/) || [])[1] || "", repo, head, base };
}

async function githubCreateIssue(payload) {  const repo = String((payload && payload.repo) || "").trim();
  const title = String((payload && payload.title) || "").trim().slice(0, 240);
  const body = String((payload && payload.body) || "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return { ok: false, error: "bad_repo", detail: "仓库格式应为 owner/name" };
  }
  if (!title) return { ok: false, error: "title_required" };
  const r = await ghExec([
    "issue", "create", "--repo", repo,
    "--title", title,
    "--body", body || "（未填写描述）",
  ], { timeout: 45000 });
  if (!r.ok) return { ok: false, error: r.error, detail: r.detail || "" };
  const url = (r.stdout.match(/https:\/\/github\.com\/\S+\/issues\/\d+/) || [""])[0];
  const number = (url.match(/\/issues\/(\d+)/) || [])[1] || "";
  let group = null;
  let group_error = "";
  if (payload && payload.autoGroup !== false) {
    const members = devTeamMembers();
    const groupTitle = `${repo}#${number || ""} ${title}`.trim().slice(0, 80);
    if (members.length >= 2) {
      try {
        const created = surface.roomCreate(members.join(","), groupTitle, {
          origin: { kind: "github_issue", repo, issue: number ? Number(number) : null, url },
        });
        if (created && created.ok) {
          group = created.room || null;
          broadcastRoomsChanged();
        } else {
          group_error = String((created && created.error) || "room_create_failed");
        }
      } catch (err) {
        group_error = String((err && err.message) || err);
      }
    } else {
      group_error = "dev_team_members_not_found";
    }
  }
  return { ok: true, url, number, repo, group, group_error };
}

/**
 * GP-99/100/101/102 — Host-owned secret vault (§8.3).
 *
 * R-A3-6h（关掉「vault 密钥明文躺在磁盘上」这条残留）：密钥改由 OS 钥匙串保护
 * （Electron `safeStorage`，底层 macOS Keychain / Windows DPAPI / Linux libsecret），
 * 磁盘上只留 `vault.key.protected`；旧的明文 `vault.key` 在首次加载时被迁移并删除。
 *
 * 为什么是**惰性**创建而不是在这里直接构造：`safeStorage.isEncryptionAvailable()`
 * 在 app ready 之前一律回 false（Electron 文档写明）。模块顶层构造会拿到一个
 * 「永远不可用」的 protector —— 那不只是接了个摆设，更坏的是首启会在 ready 之前
 * 先生成明文 `vault.key`，之后再也走不到迁移分支，等于把这笔债永久钉死。
 *
 * 三个调用点（submit / vault / remove）全都在 IPC handler 里，而 handler 只可能在
 * app ready 之后被调用，所以惰性初始化不会漏掉任何一次真实使用；纯 Node 环境
 * （门禁、CLI）拿不到 electron，protector 为 null，行为与历史完全一致。
 */
let secretVaultInstance = null;
let secretVaultProtector = null;
function resolveVaultProtector() {
  // **只缓存「可用」的那一个**。`createSafeStorageProtector` 在构造时就把
  // `available` 定死了，而 `isEncryptionAvailable()` 在 app ready 之前恒 false ——
  // 如果这里把「不可用」也缓存下来，之后即使 ready 了也永远拿不回钥匙串，
  // 整台机器就永久退化成明文 `vault.key`（正是本注释上一段警告的那笔债）。
  // 所以：不可用就下次再问。
  if (secretVaultProtector && secretVaultProtector.available === true) return secretVaultProtector;
  try {
    // 放进 try：打包漏带 electron、或被 ELECTRON_RUN_AS_NODE 拉到纯 Node 模式时，
    // require 会抛 —— 那时必须干净地回落明文路径，而不是让整个 app 起不来。
    const electron = require("electron");
    secretVaultProtector =
      electron && electron.safeStorage ? createSafeStorageProtector(electron.safeStorage) : null;
  } catch (_e) {
    secretVaultProtector = null;
  }
  return secretVaultProtector;
}
function secretVault() {
  if (!secretVaultInstance) {
    secretVaultInstance = createSecretVault(REPO_ROOT, {
      dataRoot: DATA_ROOT,
      protector: resolveVaultProtector(),
    });
  }
  return secretVaultInstance;
}
const secretProtocol = require("./secret_protocol");
const { computePrivacyStatus } = require(path.join(
  fs.existsSync(path.join(__dirname, "shared", "privacy_status.js"))
    ? path.join(__dirname, "shared", "privacy_status.js")
    : path.join(__dirname, "..", "shared", "privacy_status.js"),
));

let mainWindow = null;
let tray = null;
let routineDaemonChild = null;
/* GP-170: in-process routine sweep. Exactly one wake source at a time: the
 * shell daemon when it is actually running, otherwise this timer. */
let desktopSweepTimer = null;
let desktopSweepInFlight = false;
/* 「用户真的要退出」这一件事必须有一个明确来源。窗口的 close 事件无法区分
 * 「用户点了红叉」和「退出流程正在关窗」—— 两者都是 close。没有这个标志，
 * 下面 close 里的 preventDefault 就会把 Cmd+Q / 菜单退出一起取消掉，
 * 窗口只是 hide()，进程留在后台（这正是「手动退出不了」的成因）。 */
let quitRequested = false;
const HOTKEY =
  process.env.BITBOT_DESKTOP_HOTKEY ||
  (process.platform === "darwin" ? "Command+Shift+Space" : "Control+Shift+Space");
const AUTOSTART_ENABLED =
  process.env.BITBOT_DESKTOP_AUTOSTART === undefined
    ? true
    : process.env.BITBOT_DESKTOP_AUTOSTART === "1";
/* 2026-12-04：默认不再拉起 shell 排程守护。
 *
 * 实测：Bot 名下的日程（「每天早上 8 点出一套贴图」）到点由守护去跑，
 * 而那个 node/bashed 进程**拿不到 App 里的模型凭证** —— 每轮都回一句
 * 「密钥还没配置」，然后在 DM 里留一条假答复。日程看着排上了，永远不出东西。
 * 于是：默认由 App 主进程自己扫（它就在有凭证的进程里）；需要老守护的
 * 环境显式设 BITBOT_ROUTINE_DAEMON_AUTOSTART=1。 */
const DAEMON_AUTOSTART =
  process.env.BITBOT_ROUTINE_DAEMON_AUTOSTART === undefined
    ? false
    : process.env.BITBOT_ROUTINE_DAEMON_AUTOSTART === "1";

/* GP-170 — the app itself must be a wake source.
 *
 * History: wakes were 100% delegated to scripts/host_routine_daemon.sh (bash).
 * That script is not in hosts/desktop/package.json build.files, and Windows has
 * no /bin/bash, so an installed app never swept anything. Every Electron gate
 * also sets BITBOT_ROUTINE_DAEMON_AUTOSTART=0, so nothing ever noticed.
 *
 * Now the main process runs routine_tick itself whenever the shell daemon is
 * not running. Default cadence matches the daemon (60s); 0 disables it
 * (deterministic-quiet gates), and BITBOT_DESKTOP_SWEEP_MS shortens it in
 * gates. Only an optional field (desktop_sweep:true) is added to the tick
 * payload — the existing routine payload contract is untouched.
 */
const DESKTOP_SWEEP_MS = (() => {
  const raw = process.env.BITBOT_DESKTOP_SWEEP_MS;
  if (raw === undefined || raw === "") return 60000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 60000;
})();

/* 早期 dev 运行把「登录项」注册成了 node_modules 里的 Electron 二进制（args 为空）。
   登录时它被拉起时**不带 app 路径**，Electron 于是开默认欢迎页 —— 用户看到的就是
   「一直在弹这个窗口」。这条路径要能算出来，才能把历史遗留的那一项撤掉。 */
const ELECTRON_DIST_EXEC = (() => {
  if (!IS_DEV_BUILD) return "";
  const guess = path.join(
    __dirname, "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS", "Electron",
  );
  try {
    return fs.existsSync(guess) ? guess : "";
  } catch (_) {
    return "";
  }
})();

/** Linux XDG autostart .desktop (Electron setLoginItemSettings is weak on Linux). */
function applyLinuxXdgAutostart(enabled) {
  const home = process.env.HOME || "";
  if (!home) return { ok: false, error: "HOME unset" };
  const dir = path.join(home, ".config", "autostart");
  const desk = path.join(dir, "bitbot-desktop.desktop");
  if (!enabled) {
    try {
      if (fs.existsSync(desk)) fs.unlinkSync(desk);
    } catch (_) {
      /* ignore */
    }
    return { ok: true, openAtLogin: false, path: desk, removed: true };
  }
  fs.mkdirSync(dir, { recursive: true });
  /* 装机后不能把 __dirname 当 app 路径传：它在 asar 里，桌面环境的 Exec
     既不认 `app.asar`（没有可执行位）也不会帮你加参数。装好的应用就是
     execPath 本身；开发态才需要把 main.js 目录交给 electron。 */
  const execLine = process.env.BITBOT_DESKTOP_AUTOSTART_EXEC
    ? String(process.env.BITBOT_DESKTOP_AUTOSTART_EXEC)
    : app.isPackaged
      ? `"${process.execPath}"`
      : `"${process.execPath}" "${path.join(__dirname)}"`;
  const body =
    "[Desktop Entry]\n" +
    "Type=Application\n" +
    "Name=Bit Bot\n" +
    "Comment=Bit Bot Desktop — MoonBit CN assistant\n" +
    `Exec=${execLine}\n` +
    "Terminal=false\n" +
    "X-GNOME-Autostart-enabled=true\n" +
    "StartupNotify=false\n";
  fs.writeFileSync(desk, body, { mode: 0o644 });
  return { ok: true, openAtLogin: true, path: desk, linux_xdg: true };
}

function applyLoginItem(enabled) {
  /* 开发态**不注册**登录项，并且把以前注册过的撤掉。
     原因不是洁癖，是真机看到的现象：dev 启动时 openAtLogin=true，macOS 记下
     `path = process.execPath`（那时还可能是 Electron.app 的二进制）+ `args = []`，
     于是下次登录时它**不带 app 路径**把这个可执行文件拉起来 —— Electron 找不到
     app 就开默认欢迎页（"To run a local app…"）。用户看到的就是「怎么又弹这个窗口」，
     双击一次、登录一次，攒出好几个。开发机不该被自己的构建塞一条开机自启。
     打包后照旧：那时 execPath 就是安装好的 Bit Bot.app，登录启动也带得到 app。 */
  if (IS_DEV_BUILD) {
    for (const stale of [process.execPath, ELECTRON_DIST_EXEC]) {
      if (!stale) continue;
      try {
        const cur = app.getLoginItemSettings({ path: stale });
        if (cur && cur.openAtLogin) {
          app.setLoginItemSettings({ openAtLogin: false, path: stale, args: [] });
          process.stdout.write(`[desktop] 开发态：撤销登录项 ${stale}\n`);
        }
      } catch (_) { /* 平台不支持就跳过 */ }
    }
    return { ok: true, openAtLogin: false, skipped: "dev_build", note: "dev 不注册登录项" };
  }
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      openAsHidden: true,
      path: process.execPath,
      args:
        process.env.BITBOT_DESKTOP_LOGIN_ARGS
          ? String(process.env.BITBOT_DESKTOP_LOGIN_ARGS).split(/\s+/).filter(Boolean)
          : [],
    });
    let linux = null;
    if (process.platform === "linux") {
      linux = applyLinuxXdgAutostart(Boolean(enabled));
    }
    return {
      ok: true,
      openAtLogin: Boolean(enabled),
      linux_xdg: linux,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
    };
  }
}

function readDaemonStatus() {
  const p = path.join(DATA_ROOT, "routines", "daemon-status.json");
  try {
    if (fs.existsSync(p)) {
      return { ok: true, path: p, status: JSON.parse(fs.readFileSync(p, "utf8")) };
    }
  } catch (_) {
    /* ignore */
  }
  return {
    ok: true,
    path: p,
    status: {
      daemon: false,
      long_lived: false,
      note: "no daemon-status yet",
    },
  };
}

function ensureRoutineDaemon(opts) {
  /* 第 137 轮（G-07）：一键开启必须真的能开。DAEMON_AUTOSTART 只管开机自动拉；
     人手点「一键开启」时走 manual:true，不受自动启动开关拦。 */
  const manual = !!(opts && opts.manual);
  if (!DAEMON_AUTOSTART && !manual) {
    return { ok: false, skipped: true, error_code: "autostart_off", reason: "BITBOT_ROUTINE_DAEMON_AUTOSTART=0", technical_detail: "BITBOT_ROUTINE_DAEMON_AUTOSTART=0" };
  }
  if (routineDaemonChild && !routineDaemonChild.killed) {
    return {
      ok: true,
      already_running: true,
      pid: routineDaemonChild.pid,
    };
  }
  /* GP-170: the shell daemon only exists in a source checkout. In an installed
   * app REPO_ROOT is null (or lacks scripts/) and Windows has no /bin/bash.
   * Report that honestly instead of throwing inside whenReady — the in-process
   * sweep below is what keeps the machine awake in those layouts. */
  if (!REPO_ROOT) {
    return {
      ok: false,
      error_code: "repo_root_unavailable",
      error: "repo_root_unavailable",
      note: "installed layout: no scripts/ to run; desktop in-process sweep takes over",
      fallback: "desktop_sweep",
    };
  }
  if (process.platform === "win32") {
    return {
      ok: false,
      error_code: "daemon_script_needs_bash",
      error: "daemon_script_needs_bash",
      note: "no /bin/bash on Windows; desktop in-process sweep takes over",
      fallback: "desktop_sweep",
    };
  }
  const script = path.join(REPO_ROOT, "scripts", "host_routine_daemon.sh");
  if (!fs.existsSync(script)) {
    return { ok: false, error_code: "missing_daemon_script", error: "missing scripts/host_routine_daemon.sh" };
  }
  const interval = String(process.env.BITBOT_ROUTINE_INTERVAL_MS || "60000");
  try {
    routineDaemonChild = spawn(
      "/bin/bash",
      [script, "--long-lived", "--interval-ms", interval],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          BITBOT_ROUTINE_DAEMON: "1",
          BITBOT_ROUTINE_LONG_LIVED: "1",
          PATH: `${process.env.HOME || ""}/.moon/bin:${process.env.PATH || ""}`,
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: false,
      },
    );
    routineDaemonChild.stdout.on("data", (c) => {
      process.stdout.write(`[routine-daemon] ${c}`);
    });
    routineDaemonChild.stderr.on("data", (c) => {
      process.stderr.write(`[routine-daemon] ${c}`);
    });
    routineDaemonChild.on("exit", (code) => {
      process.stdout.write(
        `[routine-daemon] exited code=${code}\n`,
      );
      routineDaemonChild = null;
      // GP-170: daemon 走了，桌面定时器接手 —— 不能让「开着电脑」空转。
      syncWakeSource();
    });
    /* spawn /bin/bash 失败（例如被裁剪的镜像）会 emit 'error'；没有监听器时
       Node 会把它升级成未捕获异常，整个主进程崩掉。这里落一笔并交给 sweep。 */
    routineDaemonChild.on("error", (err) => {
      process.stderr.write(
        `[routine-daemon] spawn failed: ${err && err.message ? err.message : err}\n`,
      );
      routineDaemonChild = null;
      syncWakeSource();
    });
    return {
      ok: true,
      pid: routineDaemonChild.pid,
      interval_ms: Number(interval) || 60000,
      long_lived: true,
      pretend_daemon: false,
    };
  } catch (err) {
    return {
      ok: false,
      error_code: "spawn_failed",
      error: String(err && err.message ? err.message : err),
      pretend_daemon: false,
    };
  }
}

function broadcast(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      win.webContents.send(channel, payload);
    } catch (_) {
      /* ignore */
    }
  }
}

/* KP-07（广播从整份快照改成 diff）
   ------------------------------------------------------------------
   需求原话：「sessions-changed 不再 sessions.list() 全量重发，改发
   {surface, entity_id, changed_fields}；一条长回复流式写入时，侧栏不再
   整列闪动、滚动位置不跳。」

   以前每落一条消息就 `sessions.list()` + `listViews()` 整份重发：几十行
   连同一批头像 data URL 一起过 IPC，渲染端再 `innerHTML=""` 全量重画 ——
   侧栏闪一下、滚动条被拉回顶部。现在这里只发「哪一行、哪几个字段变了」。

   基线按**窗口**记（surfacePeers），不是全局一份：
   - 渲染端每次「整份重画」都走 `bitbot:surface:read` 取数，拿到的就是它自己
     画上去的那一份，只有那个窗口的基线该跟着走，别的窗口不能被骗；
   - 每个窗口自己一条 rev 流，读一次不会反向触发广播（否则 list → 广播 →
     onBotsChanged → list 就是死循环）；
   - diff 带的是**新值**而不是增量，所以重复应用幂等 —— 渲染端重载或跳号后
     取整份自愈，不会把屏幕越修越旧。
   三条自保都由 broadcast_diff.js 判定：不认形状/没基线/改动过大 → 发整份；
   每次带单调 rev；一条没变就不发。
   BITBOT_BROADCAST_DIFF=0 强制走整份（负向对照门用它证明断言有牙，
   并且响应体/广播体一字不动，老客户端回归门照旧）。 */
const broadcastDiff = require("./broadcast_diff");
const BROADCAST_DIFF_OFF = String(process.env.BITBOT_BROADCAST_DIFF || "") === "0";
const surfacePeers = new Map(); // webContents.id → { sessions: {base,rev}, bots: {base,rev} }

function peerSurfaceState(winId, surfaceName) {
  let peer = surfacePeers.get(winId);
  if (!peer) {
    peer = {};
    surfacePeers.set(winId, peer);
  }
  let st = peer[surfaceName];
  if (!st) {
    st = { base: null, rev: 0 };
    peer[surfaceName] = st;
  }
  return st;
}

function broadcastSurface(surfaceName, payload) {
  const channel = broadcastDiff.channelFor(surfaceName);
  if (!channel) return { sent: 0, mode: "unregistered", channel: null };
  const liveIds = new Set();
  let sent = 0;
  let lastMode = "noop";
  for (const win of BrowserWindow.getAllWindows()) {
    let wc = null;
    try {
      wc = win && !win.isDestroyed() ? win.webContents : null;
    } catch (_) {
      wc = null;
    }
    if (!wc) continue;
    liveIds.add(wc.id);
    const st = peerSurfaceState(wc.id, surfaceName);
    const res = broadcastDiff.diffSurface(surfaceName, st.base, payload, {
      rev: st.rev + 1,
      forceFull: BROADCAST_DIFF_OFF,
    });
    if (res.mode === "noop") continue;
    st.rev += 1;
    st.base = payload;
    try {
      wc.send(channel, res.payload);
      sent++;
      lastMode = res.mode;
    } catch (_) {
      /* 单个窗口发不出去不影响别的窗口 */
    }
  }
  // 关掉窗口不留残基线（每个窗口两份快照，攒着就是内存泄漏）。
  for (const id of Array.from(surfacePeers.keys())) {
    if (!liveIds.has(id)) surfacePeers.delete(id);
  }
  return { sent, mode: sent ? lastMode : "noop", channel };
}

/**
 * KP-07 · 渲染端「整份重画」时的取数入口：回包带上 rev，并把这个窗口的基线
 * 换成它即将画上去的这一份 —— 之后的 diff 才接得上、跳号才判得出。
 *
 * 只有这一条路口会动基线。别的读法（工具栏、菜单、门禁脚本、侧栏查 DM 标题
 * 用的 sessions.list()）一律不认 rev、也不推基线：否则一个只为查标题的读
 * 就把基线往前推了，中间真正发生过的改动永远上不了屏。
 */
function surfaceReadForPeer(surfaceName, wc) {
  const channel = broadcastDiff.channelFor(surfaceName);
  if (!channel) return { ok: false, error: "unknown_surface" };
  let payload = null;
  try {
    payload = surfaceName === "sessions" ? sessions.list() : surface.listViews();
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
  if (BROADCAST_DIFF_OFF || !wc) return { ok: true, surface: surfaceName, rev: null, payload };
  const st = peerSurfaceState(wc.id, surfaceName);
  st.base = payload;
  return {
    ok: true,
    surface: surfaceName,
    rev: st.rev,
    payload: Object.assign({}, payload, { mode: "full", surface: surfaceName, rev: st.rev }),
  };
}

ffi.setLlmStreamHandler((chunk) => {
  // KP-04：首个流式 token 到 Host 的时刻——只有私聊回合在跑时才记，公式不在这。
  markTurnFirstTokenIfStreaming(chunk);
  // KP-08 尾账 #67：同一判据下扣住这半句，取消时才有东西可落库。
  latchTurnPartialIfStreaming(chunk);
  broadcast("bitbot:llm-stream", chunk);
  // GP-130 (§7.1): every real successful model call lands in the weekly
  // usage store — requests always, tokens only when the provider reported
  // them (unreported tokens stay 0 and the panel labels them honestly).
  if (chunk && chunk.phase === "usage" && chunk.provider_id) {
    try {
      surface.recordUsage({
        provider: String(chunk.provider_id),
        model: String(chunk.model || ""),
        prompt_tokens: Number(chunk.prompt_tokens) || 0,
        completion_tokens: Number(chunk.completion_tokens) || 0,
      });
    } catch (_) {
      /* usage bookkeeping must never break the turn */
    }
  }
});

/** One-shot product-path smoke: Electron Host runs a MoonBit turn then exits. */
async function runSmokeTurnAndExit() {
  const text = String(process.env.BITBOT_DESKTOP_SMOKE_TURN || "").trim();
  const outDir = path.join(DATA_ROOT, "tmp");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "desktop-electron-turn.json");
  const at = new Date().toISOString();
  try {
    const result = await runner.runTurn(text || "ListMachines", {
      sessionId: "desktop-electron-smoke",
      machineId: resolveMachineId({ kind: "desktop" }),
      machineKind: "desktop",
      channel: "",
      approved: process.env.BITBOT_DESKTOP_SMOKE_APPROVED === "1",
      botId: process.env.BITBOT_DESKTOP_SMOKE_BOT || "",
    });
    const evidence = {
      mode: "desktop_electron_smoke_turn",
      ok: Boolean(result && result.ok),
      pretend_desktop: false,
      via_electron: true,
      local_brain: false,
      moonbit_brain: true,
      intent: (result && result.intent) || null,
      machine_kind: (result && result.machine_kind) || "desktop",
      turn_path: outPath,
      at,
      turn: result,
    };
    fs.writeFileSync(outPath, JSON.stringify(evidence, null, 2));
    process.stdout.write(
      "[desktop-smoke] ok=" +
        String(evidence.ok) +
        " intent=" +
        String(evidence.intent) +
        " path=" +
        outPath +
        "\n",
    );
    app.exit(evidence.ok ? 0 : 1);
  } catch (err) {
    const evidence = {
      mode: "desktop_electron_smoke_turn",
      ok: false,
      pretend_desktop: false,
      via_electron: true,
      local_brain: false,
      moonbit_brain: true,
      error: String(err && err.message ? err.message : err),
      at,
    };
    fs.writeFileSync(outPath, JSON.stringify(evidence, null, 2));
    process.stderr.write("[desktop-smoke] failed: " + evidence.error + "\n");
    app.exit(1);
  }
}

/** 关掉常驻 routine daemon。SIGTERM 优先（给它收尾的机会），SIGKILL 兜底。
 *  历史上 daemon 有过不响应 SIGTERM 的情况（--long-lived 里的 trap），
 *  所以退出流程要分两次调用：before-quit 发 SIGTERM，will-quit 发 SIGKILL。 */
function stopRoutineDaemon(signal) {
  const child = routineDaemonChild;
  if (!child || child.killed) return;
  // child.killed 只表示「信号已发出」，不代表进程还活着；这里看真实退出码。
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill(signal || "SIGTERM");
  } catch (_) {
    /* ignore */
  }
}

/** 关掉常驻内核池（T1-07）。`stop()` 的语义是「关上 stdin，让内核见 EOF 自己收摊」，
 *  不需要信号；但 before-quit 里不能 await，所以真正的兜底是 will-quit 那一记 SIGKILL。
 *  即使两记都没落地也不会留孤儿：主进程一退，管道写端就关闭，内核读到 EOF 必然退出。 */
function stopResidentKernel() {
  try {
    if (runner && typeof runner.stopKernel === "function") runner.stopKernel();
  } catch (_) {
    /* 退出路径上的异常不许挡住关闭 */
  }
}

function killResidentKernel() {
  let pids = [];
  try {
    const st = runner && typeof runner.kernelStats === "function" ? runner.kernelStats() : null;
    pids = (st && st.pids) || [];
  } catch (_) {
    pids = [];
  }
  for (const pid of pids) {
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch (_) {
      /* 已经退了 */
    }
  }
}

/** daemon 现在还活着吗？（child.killed 只表示信号发过，退出码才是真相） */
function routineDaemonAlive() {
  const child = routineDaemonChild;
  return !!child && !child.killed && child.exitCode === null && child.signalCode === null;
}

/** 把一轮 sweep 如实写进 data/routines/desktop-sweep.jsonl（失败也写）。
 *  这是 App 自己的运行日志，不是用户数据：超过 1MB 只保留最近 500 行，
 *  否则一个常年开着的桌面端会把磁盘写成无止境。 */
function appendDesktopSweepRow(row) {
  try {
    const dir = path.join(DATA_ROOT, "routines");
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, "desktop-sweep.jsonl");
    try {
      if (fs.statSync(p).size > 1000000) {
        const kept = fs
          .readFileSync(p, "utf8")
          .split("\n")
          .filter(Boolean)
          .slice(-500);
        fs.writeFileSync(p, kept.join("\n") + "\n");
      }
    } catch (_) {
      /* 文件还不存在 */
    }
    fs.appendFileSync(p, JSON.stringify(row) + "\n");
  } catch (_) {
    /* 记账失败不能把定时器带崩 */
  }
}

/** 走一遍 routine_tick —— 和 shell daemon 每轮跑的是同一个 Host 效果。
 *  single-flight：上一轮还在等内核 / 转交重试时，这一轮如实记
 *  skipped_in_flight，不并发、也不谎报跑过。 */
async function runDesktopSweep(reason) {
  const startedAt = new Date().toISOString();
  if (quitRequested) return null;
  if (desktopSweepInFlight) {
    appendDesktopSweepRow({
      mode: "desktop_sweep",
      started_at: startedAt,
      ended_at: new Date().toISOString(),
      reason: String(reason || "interval"),
      skipped_in_flight: true,
      tick_ok: false,
    });
    return null;
  }
  desktopSweepInFlight = true;
  const row = {
    mode: "desktop_sweep",
    started_at: startedAt,
    reason: String(reason || "interval"),
    tick_ok: false,
  };
  try {
    const results = await ffi.executeHostEffects(
      [{ kind: "routine_tick", command: "desktop-sweep" }],
      { sessionId: "desktop-sweep", desktopSweep: true },
    );
    const hit = (results || []).find(
      (r) => r && (r.kind === "routine_tick" || r.kind === "routine_wake"),
    );
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch (_) {
      payload = {};
    }
    row.tick_ok = Boolean(hit && hit.ok);
    row.tick_at = payload.at || null;
    row.due_count = payload.due_count != null ? payload.due_count : null;
    row.fired_count = payload.fired_count != null ? payload.fired_count : null;
    // 挂账转交搭同一班车（GP-168）；这里如实转述，不做第二次判断。
    row.handoff_retry = (hit && hit.handoff_retry) || payload.handoff_retry || null;
    if (!row.tick_ok) row.error = (hit && (hit.error || hit.stderr)) || "routine_tick_failed";
  } catch (err) {
    row.error = String((err && err.message) || err);
  } finally {
    desktopSweepInFlight = false;
    row.ended_at = new Date().toISOString();
    appendDesktopSweepRow(row);
  }
  return row;
}

function startDesktopSweep() {
  if (quitRequested) return { ok: false, skipped: true, reason: "quitting" };
  if (desktopSweepTimer) {
    return { ok: true, already_running: true, interval_ms: DESKTOP_SWEEP_MS };
  }
  if (!(DESKTOP_SWEEP_MS > 0)) {
    return { ok: false, skipped: true, reason: "BITBOT_DESKTOP_SWEEP_MS=0" };
  }
  // 开机先扫一轮：已经到点的任务不必等满一个周期。
  void runDesktopSweep("startup");
  desktopSweepTimer = setInterval(() => {
    void runDesktopSweep("interval");
  }, DESKTOP_SWEEP_MS);
  return { ok: true, interval_ms: DESKTOP_SWEEP_MS, desktop_sweep: true };
}

function stopDesktopSweep() {
  if (!desktopSweepTimer) return;
  try {
    clearInterval(desktopSweepTimer);
  } catch (_) {
    /* ignore */
  }
  desktopSweepTimer = null;
}

/** 只留一个唤醒源：daemon 在跑就用 daemon，否则 App 自己扫。
 *  两个同时扫会争同一批到期任务（可能重复触发发文/发邮件）。 */
function syncWakeSource() {
  if (quitRequested) return null;
  if (routineDaemonAlive()) {
    stopDesktopSweep();
    return { wake_source: "routine_daemon" };
  }
  return Object.assign({ wake_source: "desktop_sweep" }, startDesktopSweep());
}

/** 唯一的退出入口：托盘菜单、应用菜单的 role:"quit" 最终都落到 before-quit，
 *  这个函数只是给「代码里主动要求退出」的地方用，保证标志与 quit 同源。 */
function requestQuit() {
  quitRequested = true;
  /* 曾经这里还有一个 app.isQuiting 标志，用来给 close 判断。它不是 Electron 的
     API（拼写也差一个 t），而且只在托盘菜单一处被设过 —— 正是"Cmd+Q 退不掉"
     的成因。现在统一成上面的 quitRequested，这个字段不再需要。 */
  app.quit();
}

/* ---------------- 麦克风 / 媒体权限（NotAllowedError 的三层成因） ----------
 * 症状：点麦克风立刻收到 NotAllowedError，渲染端只能打出「麦克风被拒绝」。
 * 这不是渲染端的问题，缺任何一层都还是拒：
 *   1. 会话层 —— Electron 默认不替页面回答 media 权限请求，必须装
 *      setPermissionRequestHandler + setPermissionCheckHandler，否则
 *      getUserMedia 直接失败；
 *   2. 系统层 —— macOS 的 TCC 只有 askForMediaAccess('microphone') 才会真正
 *      弹授权框。用户以前点过「不允许」时状态就是 'denied'，代码再问也不会
 *      再弹，只能引导去系统设置改；
 *   3. 打包层 —— 壳的 Info.plist 必须有 NSMicrophoneUsageDescription（见
 *      package.json build.mac.extendInfo），否则系统静默拒绝。
 * 这里只放行白名单里的权限，其余一律拒：不把 handler 写成恒 true。 */
const ALLOWED_PERMISSIONS = new Set([
  "media",                    // getUserMedia({audio:true})
  "display-capture",          // 电脑操作面板的屏幕共享
  "notifications",
  "clipboard-sanitized-write",
  "fullscreen",
  "pointerLock",
]);

function logPerm(line) {
  try { process.stdout.write("[perm] " + line + "\n"); } catch (_) { /* no-op */ }
}

function installMediaPermissionPolicy() {
  try {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const mediaTypes = (details && details.mediaTypes) || [];
      const known = ALLOWED_PERMISSIONS.has(permission);
      const ok = known && (permission !== "media" || mediaTypes.length === 0 ||
        mediaTypes.includes("audio"));
      logPerm("request " + permission + " media=" + JSON.stringify(mediaTypes) +
        " -> " + (ok ? "allow" : "deny"));
      callback(ok);
    });
    ses.setPermissionCheckHandler((_wc, permission, _origin, details) => {
      if (!ALLOWED_PERMISSIONS.has(permission)) return false;
      if (permission !== "media") return true;
      const t = String((details && details.mediaType) || "");
      return t === "" || t === "audio" || t === "unknown";
    });
    logPerm("policy installed（白名单 " + ALLOWED_PERMISSIONS.size + " 项）");
  } catch (e) {
    logPerm("policy install failed: " + (e && e.message));
  }
}

/* 返回 TCC 的真实状态；只有 not-determined 时才弹系统授权框。
 * 'denied' 不再追问 —— 追问不会弹，只会让用户以为按钮坏了。 */
async function ensureMicrophoneAccess() {
  const platform = process.platform;
  if (platform !== "darwin") return { status: "not-required", platform, canPrompt: false };
  let status = "unknown";
  try {
    status = systemPreferences.getMediaAccessStatus("microphone");
    if (status === "not-determined") {
      const granted = await systemPreferences.askForMediaAccess("microphone");
      status = granted ? "granted" : "denied";
      logPerm("askForMediaAccess -> " + status);
    } else {
      logPerm("microphone status=" + status);
    }
  } catch (e) {
    logPerm("getMediaAccessStatus failed: " + (e && e.message));
    return { status: "unknown", platform, canPrompt: false, error: String(e && e.message) };
  }
  /* canPrompt 的语义要窄：只有 not-determined 才可能弹出系统授权框。
     denied / restricted 再问也不会弹，渲染端的指引必须是「去系统设置」。 */
  return {
    status,
    platform,
    canPrompt: status === "not-determined",
    needsSettings: status === "denied" || status === "restricted",
  };
}

function openMicSettingsPane() {
  try {
    shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e && e.message) };
  }
}

/* 阶段 3：preload 拿运行时配置的唯一通道（同步，因为要在 exposeInMainWorld 之前
   就决定这个窗口走 HTTP 还是 IPC）。只回这两项，token 不出主进程→preload。 */
ipcMain.on("bitbot:runtime:config", (event) => {
  event.returnValue = {
    url: String(process.env.BITBOT_RUNTIME_URL || ""),
    token: String(process.env.BITBOT_RUNTIME_TOKEN || ""),
  };
});

ipcMain.handle("bitbot:media:mic", async () => {
  const r = await ensureMicrophoneAccess();
  return { ok: r.status === "granted" || r.status === "not-required", ...r };
});
ipcMain.handle("bitbot:media:micSettings", async () => openMicSettingsPane());

function createWindow() {
  // The v16 design is drawn at 1440×900. Start the real client at that
  // canvas (clamped to the work area) so the shell is judged at the same
  // size as the mockup, not at the old 1100×760 narrow breakpoint.
  const work = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.min(1440, work.width),
    height: Math.min(900, work.height),
    minWidth: 480,
    minHeight: 420,
    title: "Bit Bot",
    icon: path.join(__dirname, "build", "icon.png"),
    // Grok-parity chrome: no native title bar; traffic lights float inset over
    // the top strip (the in-app header stays as the drag region).
    titleBarStyle: "hiddenInset",
    /* 交通灯的位置显式给定，不再吃系统默认值。
       为什么必须钉：并栏后左上角是 52px 的导航栏，第一格就是品牌块。
       实测（screencapture 抓真窗口）：默认 inset 下灯组落在 y≈14..26，
       而品牌块在 y=8..44 —— 红/黄两颗直接压在品牌块上。
       y=15 是"垂直居中于 44px 顶栏带"的值（灯径 14 ⇒ 灯心 22 = 带心 22），
       和侧栏那行标题（也是 44 高）同一条基准线。
       CSS 那边按这里的数值预留 `#app-rail` 的顶部安全带（见 ui_chrome.css），
       两边任一处改了另一个就得跟着改，所以数值只写这里 + 那条 padding。 */
    /* 第 117 轮：左栏加宽到 64px（见 ui_ref_shell.css --ref-rail-w），
       三个交通灯按 macOS 固定组宽约 52px 居中放进这一列：x=6 ⇒ 6..58，
       组心 32 = 64px 栏心，和下方品牌块/导航图标同一条中线。
       y 保持 15：灯底 29，比品牌块顶 38 留 9px 空气。 */
    trafficLightPosition: { x: 6, y: 15 },
    /* macOS：窗口未聚焦时，第一次点击只激活窗口，不会传给页面 ——
       用户会看到“点了没反应，第二次才行”。侧栏、搜索、加号都受这个影响。
       打开 acceptFirstMouse 后，第一次点击直接落到按钮上。 */
    acceptFirstMouse: true,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  /* Product priority: the full-featured desktop page is the default. The
     v17 design surface is opt-in only, until it catches up on real features. */
  const surfaceFile = process.env.BITBOT_SURFACE === "1" ? "surface.html" : "index.html";
  win.loadFile(path.join(__dirname, surfaceFile));
  // The window chrome name is the product name set here — the renderer's
  // <title> ("Bit Bot 桌面版") is a document label, not a title-bar owner.
  // Without this, Chromium's page-title-updated overwrite made win.title()
  // locale-dependent (real-render e2e caught it on first live boot).
  win.setTitle("Bit Bot Desktop");
  win.webContents.on("page-title-updated", (e) => {
    e.preventDefault();
    win.setTitle("Bit Bot Desktop");
  });
  // GP-94: nothing may leave the app window. New-window requests are denied
  // outright, and a navigation away from the app shell is blocked and routed
  // through the same validated open-external path instead.
  win.webContents.setWindowOpenHandler(({ url }) => {
    links.open(url, { source: "window-open-handler" });
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (url === win.webContents.getURL()) return;
    event.preventDefault();
    links.open(url, { source: "will-navigate" });
  });
  win.on("close", (e) => {
    // Grok-style: 点红叉只是收进托盘（退出从菜单 / 托盘 / Cmd+Q 发起）。
    // 但「退出流程」也在关这个窗口 —— 用 quitRequested 把两种 close 区分开，
    // 否则 preventDefault 会把退出一起吃掉。
    if (quitRequested) return;
    e.preventDefault();
    win.hide();
  });
  mainWindow = win;
  return win;
}

function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
  } else {
    mainWindow.show();
    mainWindow.focus();
  }
}

function createTray() {
  // 16x16 green square — product tray presence without external assets.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKUlEQVQ4T2NkYGD4z0ABYBzVMKoBBgQjAxQw/qdWMwYGhv8UwYFiNQAA6v0FAfQ1nqQAAAAASUVORK5CYII=",
    "base64",
  );
  const icon = nativeImage.createFromBuffer(png);
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip("Bit Bot Desktop");
  const menu = Menu.buildFromTemplate([
    {
      label: "显示 / 隐藏",
      click: () => toggleMainWindow(),
    },
    {
      label: "新对话",
      click: () => {
        sessions.create("新对话");
        broadcastSurface("sessions", sessions.list());
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    { type: "separator" },
    {
      label: "退出",
      click: () => requestQuit(),
    },
  ]);
  tray.setContextMenu(menu);
  tray.on("click", () => toggleMainWindow());
  tray.on("double-click", () => toggleMainWindow());
}

function registerHotkey() {
  try {
    const ok = globalShortcut.register(HOTKEY, () => toggleMainWindow());
    if (!ok) {
      process.stderr.write(
        `[desktop] globalShortcut failed to register: ${HOTKEY}\n`,
      );
    } else {
      process.stdout.write(`[desktop] hotkey ${HOTKEY} → show/hide\n`);
    }
  } catch (err) {
    process.stderr.write(
      `[desktop] hotkey error: ${err && err.message ? err.message : err}\n`,
    );
  }
}

ipcMain.handle("bitbot:boot", async () => runner.bootBanner());

/*
 * GP-94 — 链接在系统浏览器打开，不在 Electron 内导航（官方 spec §5.6）.
 * The renderer never touches shell directly: it asks for a URL, and this route
 * validates the scheme, opens it externally, and appends an audit row to
 * data/desktop/links.jsonl (including refusals, so a blocked target leaves a
 * trace). Non-http(s) hrefs are refused, never silently routed anywhere.
 */
const links = createLinkOpen({
  repoRoot: REPO_ROOT,
  // Tests point the audit at their own file so hover/click row counts are exact;
  // production keeps data/desktop/links.jsonl —— 但落在 **DATA_ROOT** 下
  // （隔离门禁里 REPO_ROOT 仍是真 checkout ⇒ 写 REPO_ROOT/data 就是写用户目录）。
  auditPath: process.env.BITBOT_LINKS_AUDIT_PATH || path.join(DATA_ROOT, "desktop", "links.jsonl"),
  openExternal: async (url) => {
    // Test hook (same spirit as BITBOT_SAVE_ARTIFACT_DIR): under Xvfb a real
    // browser launch is environment-dependent, so a run can record the exact
    // URL instead. The row still says opened:false with the reason — a recorded
    // click is never reported as a launched browser.
    const recordPath = process.env.BITBOT_LINKS_RECORD_PATH;
    if (recordPath) {
      try {
        fs.appendFileSync(
          path.resolve(recordPath),
          JSON.stringify({ at: new Date().toISOString(), url }) + "\n",
        );
      } catch (_e) {
        /* recording is best-effort; the audit row already has the URL */
      }
      return { ok: false, recorded: true, error: "record-only mode: browser launch suppressed under test" };
    }
    try {
      await shell.openExternal(url);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  },
});

ipcMain.handle("bitbot:links:open", async (_e, payload) => {
  const p = payload || {};
  return links.open(p.url, { source: p.source || "renderer-link", sessionId: p.sessionId });
});

ipcMain.handle("bitbot:links:auditPath", async () => ({ ok: true, path: links.auditPath }));

/* 公众号贴图：模板渲染成 PNG。
 * 走离屏 BrowserWindow 而不是 node-canvas —— 中文换行、字距、字体回退都由
 * 浏览器排版决定，和界面上看到的一致；换台机器也不会因为缺字体跑版。 */
ipcMain.handle("bitbot:card:render", async (_e, payload) => {
  let renderer = null;
  try { renderer = require("../shared/wx_card_render"); } catch (_) {
    try { renderer = require("./shared/wx_card_render"); } catch (_e) { renderer = null; }
  }
  if (!renderer) return { ok: false, error: "card_renderer_missing" };
  const spec = payload && payload.spec ? payload.spec : payload || {};
  const rawName = String((payload && payload.name) || "").trim();
  const safe = rawName
    ? rawName.replace(/[^\w\u4e00-\u9fff-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60)
    : "";
  const dir = path.join(DATA_ROOT, "wechat-mp", "cards");
  const kind = String((spec && spec.kind) || "cover");
  const file = path.join(dir, (safe || kind + "-" + Date.now()) + ".png");
  return renderer.renderCardToFile(spec, file);
});

ipcMain.handle("bitbot:sessions:list", async () => sessions.list());

// KP-07 · 整份重画时走这里：带 rev、并把该窗口的基线换成它画上去的这一份。
ipcMain.handle("bitbot:surface:read", async (_e, name) =>
  surfaceReadForPeer(String(name || "").trim(), _e && _e.sender));
ipcMain.handle("bitbot:sessions:get", async (_e, id) => sessions.get(id));
ipcMain.handle("bitbot:sessions:create", async (_e, title, opts) => {
  const r = sessions.create(title, opts || null);
  broadcastSurface("sessions", sessions.list());
  return r;
});
ipcMain.handle("bitbot:sessions:append", async (_e, id, messages) => {
  // GP-102: the renderer may persist a secret placeholder row (role + text +
  // secret_handle). Everything here is already value-free by construction.
  try {
    const rows = Array.isArray(messages) ? messages : [];
    const safe = rows
      .filter((m) => m && typeof m === "object" && m.role)
      .map((m) => ({
        role: String(m.role),
        text: String(m.text || ""),
        ...(m.secret_handle ? { secret_handle: String(m.secret_handle) } : {}),
        ...(m.reply_to ? { reply_to: String(m.reply_to) } : {}),
        ...(m.evidence && typeof m.evidence === "object" && Array.isArray(m.evidence.items)
          ? {
              evidence: {
                items: m.evidence.items.slice(0, 24).filter((it) => it && typeof it === "object").map((it) => ({
                  kind: String(it.kind || "other").slice(0, 40),
                  ok: it.ok !== false,
                  detail: String(it.detail || "").slice(0, 160),
                })),
              },
            }
          : {}),
        ...(m.error_code ? { error_code: String(m.error_code).slice(0, 60) } : {}),
        ...(m.technical_detail ? { technical_detail: String(m.technical_detail).slice(0, 1200) } : {}),
        ...(m.retryable === true ? { retryable: true } : {}),
        ...(m.host_notice === true ? { host_notice: true } : {}),
        ...(Array.isArray(m.progress_steps) && m.progress_steps.length
          ? {
              progress_steps: m.progress_steps.slice(0, 24).filter((st) => st && typeof st === "object").map((st) => ({
                index: Number(st.index) || 0,
                category: String(st.category || "").slice(0, 40),
                label_key: String(st.label_key || "").slice(0, 40),
                ok: st.ok !== false,
                awaiting: String(st.awaiting || "").slice(0, 40),
                error: String(st.error || "").slice(0, 120),
              })),
            }
          : {}),
      }));
    const res = sessions.appendMessages(String(id || ""), safe);
    broadcastSurface("sessions", sessions.list());
    return res;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});
ipcMain.handle("bitbot:sessions:setActive", async (_e, id) => {
  const r = sessions.setActive(id);
  broadcastSurface("sessions", sessions.list());
  return r;
});
ipcMain.handle("bitbot:sessions:rename", async (_e, id, title) => {
  const r = sessions.rename ? sessions.rename(id, title) : { ok: false, error: "rename unsupported" };
  broadcastSurface("sessions", sessions.list());
  return r;
});
ipcMain.handle("bitbot:sessions:delete", async (_e, id) => {
  const r = sessions.remove ? sessions.remove(id) : { ok: false, error: "delete unsupported" };
  broadcastSurface("sessions", sessions.list());
  return r;
});
// GP-M31 (§5.1 消息反应): toggle a reaction on a stored message. No
// sessions-changed broadcast — the renderer applies the returned reactions
// in place, and a reload reads the same store rows.
ipcMain.handle("bitbot:sessions:react", async (_e, payload) => {
  const p = payload || {};
  return sessions.react
    ? sessions.react(p.session_id, p.message_id, p.emoji, p.on)
    : { ok: false, error: "react unsupported" };
});

/* ------------------------------------------------------------------ *
 * Wave G — Grok desktop parity product surface IPC.
 * Stores live in product_surface.js (Host side); kernel keeps policy.
 * ------------------------------------------------------------------ */

ipcMain.handle("bitbot:bots:list", async () => {
  try {
    return surface.listBotsView();
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), bots: [], hidden_bots: [] };
  }
});

/** Kernel-authoritative product phrases (ADR 0002): Bot lifecycle runs a real turn. */
ipcMain.handle("bitbot:bots:op", async (_e, payload) => {
  const p = payload || {};
  const phrase = String(p.phrase || "").trim();
  if (!phrase) return { ok: false, error: "empty phrase" };
  try {
    const result = await runner.runTurn(phrase, {
      sessionId: "bot-ops",
      machineId: resolveMachineId({ kind: "desktop" }),
      machineKind: "desktop",
      channel: "",
      approved: p.approved === true,
      skipSession: true,
    });
    // GP-120/121: the renderer needs the real created/updated row (e.g. to
    // auto-open a new Bot's chat) without re-deriving it from the list. A
    // refused Host effect (invalid avatar, unknown Bot) must also read as a
    // failed op, not as a green turn that silently changed nothing.
    let hostPayload = null;
    try {
      const hit = ((result && result.host_results) || []).find(
        (h) => h && (h.kind === "bot_create" || h.kind === "bot_update"),
      );
      hostPayload = hit && hit.stdout ? JSON.parse(hit.stdout) : null;
    } catch (_) {
      hostPayload = null;
    }
    const effectOk = !hostPayload || hostPayload.ok !== false;
    return {
      ok: Boolean(result && result.ok) && effectOk,
      intent: (result && result.intent) || null,
      turn: result,
      host_payload: hostPayload,
      view: (() => {
        try {
          return surface.listBotsView();
        } catch (_) {
          return null;
        }
      })(),
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** G-28 · Bot 分组：展示偏好的直写通道（不经 kernel 意图链，同 settings）。
 *  返回与 listBotsView 相同形状的全量视图，渲染器据此重排侧栏分组。 */
ipcMain.handle("bitbot:bots:setGroup", async (_e, payload) => {
  const p = payload || {};
  try {
    const r = surface.botsSetGroup({ bot_id: p.bot_id, group: p.group });
    if (r && r.ok) broadcastSurface("bots", surface.listViews());
    return r;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), mode: "host_bot_group" };
  }
});

/** GP-122 (§2.2): OS image picker for the Bot avatar. The Host validates the
 *  real path on save (`bot_update` rejects missing files); this handler only
 *  returns the path plus a bounded data URL for the in-dialog preview. */
/* 交付契约落盘（批次 1.5）：建团时把模板角色的【固定交付】写进成员记录，
   接力时按成员查契约、按契约验收、按契约落盘 —— 全程只有成员记录里那一份。 */
ipcMain.handle("bitbot:bots:setDeliverable", async (_e, payload) => {
  const p = payload || {};
  try {
    const r = surface.updateBot({
      bot_id: p.bot_id,
      deliverable: p.deliverable === undefined ? undefined : p.deliverable,
    });
    if (r && r.ok) broadcastSurface("bots", surface.listViews());
    return r;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), mode: "host_bot_update" };
  }
});

ipcMain.handle("bitbot:bots:setPrompt", async (_e, payload) => {
  const p = payload || {};
  try {
    const r = surface.updateBot({
      bot_id: p.bot_id,
      prompt: p.prompt === undefined ? undefined : p.prompt,
    });
    if (r && r.ok) broadcastSurface("bots", surface.listViews());
    return r;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), mode: "host_bot_update" };
  }
});

ipcMain.handle("bitbot:bots:pickAvatar", async () => {
  try {
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    const r = await dialog.showOpenDialog(win, {
      title: "选择 Bot 头像",
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
    });
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
    const abs = r.filePaths[0];
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > 2 * 1024 * 1024) {
      return { ok: false, error: "avatar_too_large", path: abs };
    }
    const ext = path.extname(abs).toLowerCase();
    const mime =
      ext === ".png" ? "image/png"
        : ext === ".webp" ? "image/webp"
          : ext === ".gif" ? "image/gif"
            : "image/jpeg";
    return {
      ok: true,
      path: abs,
      data_url: "data:" + mime + ";base64," + fs.readFileSync(abs).toString("base64"),
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** G-22: Bot settings rail — profile + counts all come from their own stores. */
ipcMain.handle("bitbot:bots:detail", async (_e, botId) => {
  try {
    return surface.botDetail(String(botId || ""));
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/**
 * M53d — 「从 Grok 搬过来」：读本机 Grok Bot 的客户端持久化，按用户勾选建 Bot/群/会话。
 *
 * 两个 handler 的分工刻意不对称：
 *   - scan 返回**精简清单**（不含消息正文）：1466 条正文过 IPC 没有意义，
 *     界面只需要"几条、从哪天到哪天、能不能建"。
 *   - apply 只收**id 列表**，不接受渲染层传上来的计划内容；Host 重新算一遍计划再写。
 *     这样渲染层既不能篡改要写什么，也不用把几 MB 文本搬来搬去。
 *
 * 复用 main.js 里那一个 surface / sessions 实例：另造一个 store 会各自 load/save
 * 同一个 sessions.json，交替写就会丢更新。
 */
let grokImportMod = undefined;
function grokImporter() {
  if (grokImportMod !== undefined) return grokImportMod;
  try {
    grokImportMod = require("./grok_import");
  } catch (_e) {
    grokImportMod = null;
  }
  return grokImportMod;
}

ipcMain.handle("bitbot:grok:scan", async () => {
  const gi = grokImporter();
  if (!gi) return { ok: false, error: "grok_import_missing" };
  try {
    return gi.scan({ dataRoot: DATA_ROOT });
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("bitbot:grok:apply", async (_e, selection) => {
  const gi = grokImporter();
  if (!gi) return { ok: false, error: "grok_import_missing" };
  try {
    const store = gi.readStore(gi.DEFAULT_SOURCE);
    if (store.error) return { ok: false, error: "source_not_found" };
    const plan = gi.planMigration(store, {});
    if (plan.error) return { ok: false, error: plan.error };
    const r = gi.applyPlan(plan, {
      dataRoot: DATA_ROOT,
      surface,
      sessions,
      selection: selection || null,
      backup: gi.backupData,
    });
    // 建完之后三个目录都变了；一个都不广播的话，界面要等重启才看见。
    if (r && r.wrote) {
      broadcastSurface("bots", surface.listViews());
      broadcastSurface("sessions", sessions.list());
      const st = surface.roomsStoreStatus();
      broadcast("bitbot:rooms-changed", st.ok ? { ok: true, rooms: st.rooms } : { ok: false, error: st.error });
    }
    return r;
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/** G-22 / §4.6: per-Bot notification toggle (merges into settings.notify). */
ipcMain.handle("bitbot:bots:notify", async (_e, payload) => {
  try {
    const p = payload || {};
    const res = surface.botNotifySet(String(p.bot_id || ""), p.on);
    if (res && res.ok) broadcast("bitbot:settings-changed", { ok: true, settings: surface.getSettings() });
    return res;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** Agency 风格场景包：data/desktop/runbooks.json → 模板市场 Runbooks 页。 */
ipcMain.handle("bitbot:runbooks:list", async () => {
  try {
    const roots = [
      DATA_ROOT ? path.join(DATA_ROOT, "desktop", "runbooks.json") : "",
      REPO_ROOT ? path.join(REPO_ROOT, "data", "desktop", "runbooks.json") : "",
      path.join(__dirname, "..", "..", "data", "desktop", "runbooks.json"),
    ].filter(Boolean);
    let file = "";
    for (const cand of roots) {
      if (fs.existsSync(cand)) { file = cand; break; }
    }
    if (!file) return { ok: false, runbooks: [], error: "runbooks_missing" };
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(raw) ? raw : raw.runbooks;
    return { ok: true, runbooks: Array.isArray(list) ? list : [], path: file };
  } catch (err) {
    return { ok: false, runbooks: [], error: String(err && err.message ? err.message : err) };
  }
});

/** GP-02: local Bot template catalog (list + one-click create). */
ipcMain.handle("bitbot:templates:list", async () => {
  try {
    const results = await ffi.executeHostEffects(
      [{ kind: "bot_templates_list", command: "" }],
      { sessionId: "templates-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === "bot_templates_list");
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return {
      ok: Boolean(hit && hit.ok),
      templates: Array.isArray(payload.templates) ? payload.templates : [],
      count: payload.count != null ? payload.count : null,
      source: payload.source || null,
      error: hit && !hit.ok ? hit.error || "host_failed" : undefined,
      pretend_fetched: false,
    };
  } catch (err) {
    return { ok: false, templates: [], error: String(err && err.message ? err.message : err), pretend_fetched: false };
  }
});

/* GPT-32：Bot 能力包（模板带来的工具 + 配置项）。
   配置跟着 Bot 走：换账号只改这里，工具与流程不动。
   密钥只回显后四位，原文不回渲染层。 */
ipcMain.handle("bitbot:bot:abilities:get", async (_e, botId) => {
  const id = String((botId && botId.botId) || botId || "").trim();
  if (!id) return { ok: false, error: "empty bot id" };
  const view = botAbilities.publicConfig(DATA_ROOT, id);
  if (!view) return { ok: true, abilities: null };
  return { ok: true, abilities: view };
});

/* 连接：一个账号本机授权一次，多个 Bot 共用。凭证只在这里落盘，
   Bot 的能力配置只声明「用哪个连接」，不再各存一套密钥。 */
ipcMain.handle("bitbot:conn:list", async () => {
  try {
    return { ok: true, connections: connections.list(DATA_ROOT) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("bitbot:conn:save", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const id = String(p.id || "").trim();
  if (!id) return { ok: false, error: "empty connection id" };
  const cfg = p.config && typeof p.config === "object" ? p.config : {};
  const saved = connections.save(DATA_ROOT, id, cfg);
  if (!saved.ok) return saved;
  const secrets = p.secrets && typeof p.secrets === "object" ? p.secrets : {};
  for (const [k, v] of Object.entries(secrets)) {
    if (!String(v == null ? "" : v).trim()) continue;
    const r = connections.setSecret(DATA_ROOT, id, k, v);
    if (!r.ok) return r;
  }
  return { ok: true, connection: connections.get(DATA_ROOT, id) };
});

ipcMain.handle("bitbot:conn:test", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const id = String(p.id || "").trim();
  if (id !== "wechat_mp") return { ok: false, error: "unknown_connection: " + id };
  const cfg = connections.resolvedWechat(DATA_ROOT, process.env);
  if (!cfg.appid || !cfg.secret) {
    return { ok: false, code: "no_credentials", hint: "AppID / AppSecret 还没填全" };
  }
  const mp = wxMpMod.createWechatMp({
    dataRoot: DATA_ROOT,
    env: Object.assign({}, process.env, {
      BITBOT_WX_MP_APPID: cfg.appid,
      BITBOT_WX_MP_SECRET: cfg.secret,
      BITBOT_WX_MP_DRY_RUN: cfg.dry_run ? "1" : "0",
      BITBOT_WX_MP_API_BASE: cfg.api_base,
    }),
  });
  try {
    const caps = await mp.capabilities();
    return { ok: true, dry_run: cfg.dry_run, capabilities: caps };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("bitbot:bot:abilities:save", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const id = String(p.botId || "").trim();
  if (!id) return { ok: false, error: "empty bot id" };
  const cfg = p.config && typeof p.config === "object" ? p.config : {};
  const saved = botAbilities.saveConfig(DATA_ROOT, id, cfg);
  if (!saved.ok) return saved;
  const secrets = p.secrets && typeof p.secrets === "object" ? p.secrets : {};
  for (const [k, v] of Object.entries(secrets)) {
    if (!String(v || "").trim()) continue;
    const r = botAbilities.setSecret(DATA_ROOT, id, k, v);
    if (!r.ok) return r;
  }
  return { ok: true, abilities: botAbilities.publicConfig(DATA_ROOT, id) };
});

ipcMain.handle("bitbot:templates:create", async (_e, opts) => {
  const tplId = String((opts && opts.templateId) || "").trim();
  const name = String((opts && opts.name) || "").trim();
  if (!tplId) return { ok: false, error: "empty template id", pretend_created: false };
  try {
    const enc = (s) => String(s || "").replace(/\s+/g, "+");
    const results = await ffi.executeHostEffects(
      [{ kind: "bot_create_from_template", command: "template=" + enc(tplId) + " name=" + enc(name) }],
      { sessionId: "templates-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === "bot_create_from_template");
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return {
      ok: Boolean(hit && hit.ok && payload.ok !== false && !payload.refused),
      refused: payload.refused === true,
      error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
      bot: payload.bot || null,
      template_id: payload.template_id || tplId,
      pretend_created: false,
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), pretend_created: false };
  }
});

/** Light HTML→text for local article files fed to the team extractor. */
function stripHtmlToText(html) {
  if (!html) return "";
  let s = String(html);
  s = s.replace(/<script[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, " ");
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<[^>]+>/g, " ");
  s = s.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">").replace(/&quot;/gi, "\"").replace(/&#39;/gi, "'");
  s = s.replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").replace(/ +/g, " ").trim();
  return s;
}

/** G-31: build-team-from-URL — fetch a public page body (renderer → Host webfetch),
    or read a local file:// / absolute path the user explicitly referenced.
    Login-walled / blocked URLs return ok:false so the UI can ask the user to
    paste the article text instead. No local execution happens here. */
ipcMain.handle("bitbot:webfetch", async (_e, opts) => {
  const url = String((opts && opts.url) || "").trim();
  if (!url) return { ok: false, reason: "empty_url" };
  // Local file the user named explicitly: read from disk (not execution), strip
  // HTML → text so the extractor sees prose, not markup/CSS.
  if (/^file:\/\//i.test(url) || /^(?:\/|[A-Za-z]:\\)/.test(url)) {
    const fpath = url.replace(/^file:\/\//i, "");
    try {
      const raw = fs.readFileSync(fpath, "utf8");
      const text = stripHtmlToText(raw);
      if (!text) return { ok: false, reason: "empty_body", source: "file" };
      return { ok: true, text: text.slice(0, 60000), url, source: "file", http_status: 200 };
    } catch (err) {
      return { ok: false, reason: "read_failed", error: String(err && err.message ? err.message : err), source: "file" };
    }
  }
  try {
    const results = await ffi.executeHostEffects(
      [{ kind: "webfetch", command: url }],
      { sessionId: "webfetch-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === "webfetch") || null;
    if (!hit || !hit.ok) {
      const wf = (hit && hit.webfetch) || {};
      return {
        ok: false,
        reason: "fetch_failed",
        http_status: hit && hit.http_status,
        residual: wf.public_fallback_residual || (hit && hit.error) || "host_failed",
      };
    }
    const wf = hit.webfetch || {};
    let text = "";
    if (wf.path) {
      try { text = fs.readFileSync(wf.path, "utf8"); } catch (_) { text = ""; }
    }
    if (!text && hit.stdout) {
      try { const p = JSON.parse(hit.stdout); text = p.text || p.content || ""; } catch { text = hit.stdout; }
    }
    text = String(text || "").trim();
    if (!text) return { ok: false, reason: "empty_body", http_status: wf.http_status };
    return { ok: true, text: text.slice(0, 60000), url: wf.url || url, http_status: wf.http_status };
  } catch (err) {
    return { ok: false, reason: "exception", error: String(err && err.message ? err.message : err) };
  }
});

/** G-31: build-team-from-URL — one-shot structured extraction of a team structure
    from article text via the live LLM. Returns {title, roles[], task?, rules?}.
    With no configured live LLM key this is an honest residual (needs_key:true). */
ipcMain.handle("bitbot:llm:extractTeam", async (_e, opts) => {
  const text = String((opts && opts.text) || "").trim();
  if (!text) return { ok: false, reason: "empty_text" };
  const sys =
    "你是团队架构师。读下面这篇教程/正文，反推出它描述的团队结构。\n" +
    '只输出一个 JSON 对象（不要解释、不要 markdown 代码块），结构：\n' +
    '{ "title": string, "roles": string[], "task": string, "rules": string }\n' +
    "title 是团队名；roles 是 2-6 个简短岗位名（中文优先）；\n" +
    "task 是一句话团队目标；rules 是统一协作规则（可空字符串）。";
  const prompt = sys + "\n\n—— 正文开始 ——\n" + text.slice(0, 24000) + "\n—— 正文结束 ——\n输出 JSON：";
  try {
    const results = await ffi.executeHostEffects(
      [{ kind: "llm_chat", command: prompt }],
      { sessionId: "team-extract" },
    );
    const hit = (results || []).find((r) => r && r.kind === "llm_chat") || null;
    if (!hit || !hit.ok) {
      return { ok: false, needs_key: true, reason: "llm_unavailable", error: (hit && hit.error) || "no llm_chat result" };
    }
    const raw = String(hit.stdout || "").trim();
    let json = "";
    const a = raw.indexOf("{");
    const b = raw.lastIndexOf("}");
    if (a >= 0 && b > a) json = raw.slice(a, b + 1);
    let parsed = null;
    if (json) { try { parsed = JSON.parse(json); } catch { parsed = null; } }
    if (!parsed) { try { parsed = JSON.parse(raw); } catch { return { ok: false, reason: "bad_json", raw }; } }
    const roles = Array.isArray(parsed.roles) ? parsed.roles.map(String).filter(Boolean).slice(0, 6) : [];
    if (!roles.length) return { ok: false, reason: "no_roles", parsed };
    return {
      ok: true,
      title: String(parsed.title || "").trim() || "新建团队",
      roles,
      task: parsed.task ? String(parsed.task) : "",
      rules: parsed.rules ? String(parsed.rules) : "",
    };
  } catch (err) {
    return { ok: false, reason: "exception", error: String(err && err.message ? err.message : err) };
  }
});

/** G-31: build-team-from-URL — scaffold the shared workspace dir under
    data/workspace/<team> (app data root — never a real /workspace on disk,
    per local_execution=never). Skeleton: 00-profile..06-analysis + voice.md
    empty template + optional COLLAB-RULES.md from the extracted rules. */
ipcMain.handle("bitbot:team:workspace", async (_e, opts) => {
  const title = String((opts && opts.title) || "").trim();
  if (!title) return { ok: false, error: "empty_title" };
  const safe = (title.replace(/[\\/:*?"<>|]+/g, "_").trim() || "team").slice(0, 48);
  const root = path.join(DATA_ROOT, "workspace", safe);
  try {
    fs.mkdirSync(root, { recursive: true });
    /* 目录名必须与内置团队模板的**交付契约**一致（hosts/shared/host_ffi.js
       的 media-content-team：01-inbox / 02-briefs / 03-drafts / 04-review /
       05-publish / 06-analysis）。以前这里叫 01-brief / 02-plan / 03-draft
       —— 建出来的目录和角色 prompt、契约写的落点对不上，成员写文件时还得
       现造目录，人看目录树也分不清哪份是哪一棒。 */
    const sub = ["00-profile", "01-inbox", "02-briefs", "03-drafts", "04-review", "05-publish", "06-analysis"];
    sub.forEach((d) => fs.mkdirSync(path.join(root, d), { recursive: true }));
    const voice = [
      "# 账号声音 / Voice",
      "",
      "> 由教程反推生成。把账号定位、语气、受众填进来，各角色据此交付。",
      "",
      "- 定位：",
      "- 受众：",
      "- 语气：",
      "- 禁忌：",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(root, "00-profile", "voice.md"), voice, "utf8");
    if (opts && opts.rules) {
      fs.writeFileSync(
        path.join(root, "00-profile", "COLLAB-RULES.md"),
        "# 统一协作规则\n\n" + String(opts.rules).trim() + "\n",
        "utf8",
      );
    }
    // G-31 follow-up: land each role's FULL prompt next to the skeleton, so the
    // team is faithful to the source tutorial without cramming a multi-line
    // prompt into the `create bot … description=` one-liner. Bots are told to
    // read these files (matching the tutorial's own "read shared dirs" design).
    if (Array.isArray(opts.roles) && opts.roles.length) {
      const index = ["# 角色岗位 Prompt（由教程反推生成）", ""];
      for (const r of opts.roles) {
        const name = String((r && r.name) || "").trim();
        const prompt = String((r && r.prompt) || (r && r.description) || "").trim();
        if (!name || !prompt) continue;
        const safeName = name.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 40) || "role";
        fs.writeFileSync(
          path.join(root, "00-profile", safeName + ".md"),
          "# " + name + "\n\n" + prompt + "\n",
          "utf8",
        );
        index.push("- " + name + " → 00-profile/" + safeName + ".md");
      }
      if (index.length > 2) {
        fs.writeFileSync(path.join(root, "00-profile", "ROLES.md"), index.join("\n") + "\n", "utf8");
      }
    }
    return { ok: true, path: root, title: safe, dirs: sub };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** G-31 follow-up: let the renderer read a staged attachment's text so a team can
    be extracted from a local tutorial/article file without an LLM key. Hard limits:
    regular file only, ≤ 512KB, utf8. Paths are user-staged attachment paths (already
    validated by attachments.stagePaths), never arbitrary filesystem reads. */
ipcMain.handle("bitbot:file:readText", async (_e, opts) => {
  const p = String((opts && opts.path) || "").trim();
  if (!p) return { ok: false, error: "empty_path" };
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return { ok: false, error: "not_a_file" };
    if (st.size > 512 * 1024) return { ok: false, error: "too_large", size: st.size };
    const text = fs.readFileSync(p, "utf8");
    return { ok: true, text, bytes: Buffer.byteLength(text, "utf8") };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

function applyAppearance(mode) {
  // Real Electron theme switch — GP-70 (nativeTheme.themeSource is the source of truth).
  if (mode === "light" || mode === "dark" || mode === "system") {
    nativeTheme.themeSource = mode;
    return { applied: true, theme_source: nativeTheme.themeSource };
  }
  return { applied: false, theme_source: nativeTheme.themeSource };
}

ipcMain.handle("bitbot:settings:get", async () => {
  try {
    const st = surface.getSettings();
    return { ok: true, settings: st, theme_source: nativeTheme.themeSource, devmode_launch: DEV_MODE_LAUNCH };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/* 切语言要重建原生菜单。
   上一版这里是 `ipcMain.on("bitbot:menu-relocalize")` —— 监听在那儿，可渲染端
   **从来没有发过这个事件**（全仓 grep 0 处 send），所以切完语言菜单永远是开机
   时那一套，中文界面配英文菜单就是这条断链开出来的。
   现在挂在 settings:set 这个唯一收口上：语言是设置项，改它就必须重排菜单，
   不依赖渲染端记得补一条 IPC。relocalizeMenu 在 whenReady 里装配（菜单模板
   是那边定义的）；没装好之前收到的通知直接丢弃，不缓存过期语言。 */
let relocalizeMenu = null;

ipcMain.handle("bitbot:settings:set", async (_e, patch) => {
  try {
    const res = surface.patchSettings(patch || {});
    if (res && res.ok && patch && patch.appearance) applyAppearance(String(patch.appearance));
    if (res && res.ok && patch && patch.language && relocalizeMenu) {
      try { relocalizeMenu(String(patch.language)); } catch (_) { /* 菜单重建失败不该拖垮设置写入 */ }
    }
    // GP-72: new timezone must reach the routine daemon → env + restart cycle.
    if (res && res.ok && patch && patch.timezone) {
      process.env.BITBOT_TZ = String(patch.timezone);
      try {
        if (routineDaemonChild && !routineDaemonChild.killed) routineDaemonChild.kill();
        ensureRoutineDaemon();
      } catch (_) { /* daemon respawn best-effort */ }
    }
    broadcast("bitbot:settings-changed", res);
    return res;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:attachments:pick", async (_e, payload) => {
  try {
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    const r = await dialog.showOpenDialog(win, {
      title: "添加附件",
      properties: ["openFile", "multiSelections"],
    });
    if (r.canceled || !r.filePaths.length) {
      return { ok: false, canceled: true, paths: [] };
    }
    const existing = Number(payload && payload.existing) || 0;
    const staged = surface.stageAttachments(
      r.filePaths,
      sessions.activeId() || "desktop",
      existing,
    );
    return staged;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), paths: [] };
  }
});

// GP-11: paste / drag-drop arrive as File objects; preload resolves the real
// paths (webUtils.getPathForFile) and the SAME Host validator stages them —
// one truth for count/size limits across pick, paste, and drop.
ipcMain.handle("bitbot:attachments:stage", async (_e, payload) => {
  try {
    const paths = Array.isArray(payload && payload.paths) ? payload.paths : [];
    const existing = Number(payload && payload.existing) || 0;
    return surface.stageAttachments(
      paths,
      sessions.activeId() || "desktop",
      existing,
    );
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), paths: [] };
  }
});

/* ---------- 输入框截图（composer 的相机键） ----------

   为什么这件事在 Host 侧做，而不是渲染层用 canvas 截自己：
   用户要的是「屏幕上看见的东西」，包括别的应用的窗口；渲染层只能截到自己那一块。
   所以流程是 藏窗口 → 系统级抓屏 → 回来当附件。

   macOS 走 /usr/sbin/screencapture -i：和 ⌘⇧4 是同一个交互（框选、空格切窗口、
   Esc 取消），用户不需要学第二套。其它平台没有统一的选择器，退化为整屏一帧
   （desktopCapturer，不引入外部依赖，也不 shell 出去赌某个工具装没装）。

   两条路最后的落点一样：stageAttachments 的同一套限额与类型校验（≤6 个 / 25MB /
   真 PNG 头），所以「截图」不会成为绕过附件规则的旁门。 */

const SHOT_TMP_PREFIX = "bitbot-shot-";

/* 用 spawn 而不是 execFileSync：screencapture -i 会一直等到用户框完，
   同步调用会把主进程（连带 IPC）冻住，取消期间的任何反馈都排不上。
   resolve 只带「命令说过什么」，「文件有没有」由调用方判定 —— 取消时
   screencapture 退出码是 0 但不会落文件，只看退出码会误判成成功。 */
function runShotCmd(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let child = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { clearTimeout(timer); } catch (_) { /* noop */ }
      resolve(v);
    };
    const timer = setTimeout(() => {
      try { if (child) child.kill(); } catch (_) { /* noop */ }
      finish({ ok: false, error: "timeout" });
    }, timeoutMs);
    try {
      child = spawn(cmd, args, { stdio: "ignore" });
    } catch (err) {
      finish({ ok: false, error: String((err && err.message) || err) });
      return;
    }
    child.on("error", (err) => finish({ ok: false, error: String((err && err.message) || err) }));
    child.on("close", (code) => finish({ ok: code === 0, code }));
  });
}

async function grabScreenToFile(target, mode) {
  if (mode === "screen") return captureWholeScreen(target); // 明确要整屏：别弹框选
  const plat = process.platform;
  if (plat === "darwin") {
    const r = await runShotCmd("/usr/sbin/screencapture", ["-x", "-i", "-t", "png", target], 120000);
    if (fs.existsSync(target)) return { ok: true };
    // 没有文件 = 用户按了 Esc，或系统没给屏幕录制权限（macOS 这时不落文件）。
    return { ok: false, canceled: true, error: r && r.error ? r.error : "canceled" };
  }
  if (plat === "linux") {
    const tools = [
      ["scrot", ["-s", "-o", target]],
      ["gnome-screenshot", ["-a", "-f", target]],
    ];
    for (const [cmd, args] of tools) {
      const r = await runShotCmd(cmd, args, 120000);
      if (fs.existsSync(target)) return { ok: true };
      if (!r || !r.error) break; // 工具在，但用户取消了 —— 不要再换一个再问一遍
    }
  }
  return captureWholeScreen(target);
}

async function captureWholeScreen(target) {
  try {
    // screen / desktopCapturer 只能在 app ready 之后取，所以在这里 require 而不是顶部
    // 解构 —— 顶部取会在冷启动时就把 main.js 拽进「ready 之前用 screen」的坑里。
    const { desktopCapturer, screen } = require("electron");
    const disp = screen.getPrimaryDisplay();
    const scale = disp.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: {
        width: Math.round(disp.size.width * scale),
        height: Math.round(disp.size.height * scale),
      },
    });
    if (!sources || !sources.length) return { ok: false, error: "no_screen_source" };
    const src = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[0];
    const png = src.thumbnail.toPNG();
    if (!png || !png.length) return { ok: false, error: "empty_capture" };
    fs.writeFileSync(target, png);
    return { ok: true, mode: "screen" };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

ipcMain.handle("bitbot:screenshot:capture", async (_e, payload) => {
  const existing = Number(payload && payload.existing) || 0;
  const mode = payload && payload.mode === "screen" ? "screen" : "region";
  const tmp = path.join(app.getPath("temp"), SHOT_TMP_PREFIX + Date.now() + ".png");
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  const wasVisible = !!(win && win.isVisible());
  try {
    // macOS 没给屏幕录制权限时，screencapture 不会报错 —— 它会安安静静地只拍到
    // 一张壁纸。那比失败更糟：用户以为截到了，发出去的是空桌面。所以先说清楚。
    // 「还没问过」（not-determined）不算拒绝：那一次抓屏本身就会弹系统授权框。
    if (process.platform === "darwin") {
      let status = "unknown";
      try { status = systemPreferences.getMediaAccessStatus("screen"); } catch (_) { status = "unknown"; }
      if (status === "denied" || status === "restricted") {
        return { ok: false, error: "screen_permission_denied", permission: status };
      }
    }
    // 先把自己藏起来：不藏的话，抓到的第一屏就是「正在截图的这个应用」。
    if (win && wasVisible) win.hide();
    await new Promise((r) => setTimeout(r, 220));
    let cap = { ok: false, error: "capture_failed" };
    try {
      cap = await grabScreenToFile(tmp, mode);
    } finally {
      if (win && wasVisible) {
        win.show();
        try { win.focus(); } catch (_) { /* noop */ }
      }
    }
    if (!cap || !cap.ok) {
      return {
        ok: false,
        canceled: !!(cap && cap.canceled),
        error: (cap && cap.error) || "capture_failed",
      };
    }
    let bytes = 0;
    try { bytes = fs.statSync(tmp).size; } catch (_) { bytes = 0; }
    if (!bytes) return { ok: false, error: "empty_capture" };
    const staged = surface.stageAttachments([tmp], sessions.activeId() || "desktop", existing);
    return Object.assign({ shot_bytes: bytes, mode: (cap && cap.mode) || "region" }, staged);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  } finally {
    // 临时帧不留：真正被引用的那份在 uploads 里，tmp 只是过路。
    try { fs.unlinkSync(tmp); } catch (_) { /* noop */ }
  }
});

// GP-M30 (§5.1 附件在发送前可预览): composer chips show a real thumbnail or
// kind/bytes from the staged file — read-only over the real bytes.
// 大图（>2MB）Host 侧只回 kind 不回 data_url —— chip 就只剩一个文件名。
// 截图动辄 4MB，那是常态不是边界，所以在这里现缩一张小图给缩略图用：
// 原文件不动，发的还是原图，只是 chip 上能看到内容。
function scaledPreviewDataUrl(p) {
  try {
    const img = nativeImage.createFromPath(String(p || ""));
    if (img.isEmpty()) return null;
    const size = img.getSize();
    const longest = Math.max(size.width, size.height) || 1;
    const k = Math.min(1, 320 / longest);
    const small = k < 1
      ? img.resize({
          width: Math.max(1, Math.round(size.width * k)),
          height: Math.max(1, Math.round(size.height * k)),
          quality: "good",
        })
      : img;
    const jpeg = small.toJPEG(72);
    if (!jpeg || !jpeg.length) return null;
    return "data:image/jpeg;base64," + jpeg.toString("base64");
  } catch (_) {
    return null;
  }
}

ipcMain.handle("bitbot:attachments:preview", async (_e, payload) => {
  try {
    const r = surface.attachmentPreview(payload && payload.path);
    if (r && r.ok && r.kind === "image" && !r.data_url) {
      const thumb = scaledPreviewDataUrl(payload && payload.path);
      if (thumb) {
        return Object.assign({}, r, { data_url: thumb, residual: null, preview_scaled: true });
      }
    }
    return r;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:skills:list", async () => {
  try {
    // Reuse Host product path (no LocalBrain): a real kernel turn plans list_skills.
    const result = await runner.runTurn("list skills", {
      sessionId: "skills-pick",
      machineId: resolveMachineId({ kind: "desktop" }),
      machineKind: "desktop",
      channel: "",
      skipSession: true,
    });
    const hit = ((result && result.host_results) || []).find((h) => h && h.kind === "list_skills");
    if (!hit || !hit.ok) {
      return { ok: false, skills: [], error: (hit && hit.error) || "no list_skills host result" };
    }
    let payload = null;
    try {
      payload = JSON.parse(hit.stdout);
    } catch (_) {
      payload = null;
    }
    return { ok: true, skills: (payload && payload.skills) || [], raw: payload };
  } catch (err) {
    return { ok: false, skills: [], error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:approvals:rule", async (_e, patch) => {
  try {
    return surface.upsertApprovalRule(patch || {});
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:approvals:listRules", async () => {
  try {
    return surface.listApprovalRules();
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), rules: [] };
  }
});

ipcMain.handle("bitbot:approvals:removeRule", async (_e, pattern) => {
  try {
    return surface.removeApprovalRule(String(pattern || ""));
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:approvals:match", async (_e, info) => {
  try {
    const kind = String((info && info.kind) || "");
    const command = String((info && info.command) || "");
    let decision = surface.approvalRuleMatch(kind, command);
    // GP-36: local kinds follow the local_execution mode when no rule decides.
    if (!decision && (kind === "shell" || kind === "computer_use")) {
      const wrap = surface.getSettings();
      const st = (wrap && wrap.settings) || wrap || {};
      if (st.local_execution === "always") decision = "allow";
      if (st.local_execution === "never") decision = "deny";
    }
    return { ok: true, decision };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), decision: null };
  }
});

ipcMain.handle("bitbot:approvals:listPending", async () => {
  try {
    const res = surface.listPendingApprovals();
    // GP-162：任务被删掉之后，它挂出来的待批准行仍然在队列里（发不发是用户的
    // 决定，Host 不代做），但必须看得见来路。待批准行本身不带任务 id —— 既有
    // 行形状不动，这里用 Host 已有的触发历史派生，只给 source=routine 的行加
    // 一个可选新字段 routine_gone。
    if (res && Array.isArray(res.pending)) {
      let owners = null;
      try { owners = (ffi.routineApprovalOwners && ffi.routineApprovalOwners()) || null; } catch { owners = null; }
      const map = owners && owners.by_approval;
      if (map) {
        for (const it of res.pending) {
          if (!it || it.source !== "routine") continue;
          const hit = map[String(it.id)];
          if (hit && hit.alive === false) it.routine_gone = true;
        }
      }
    }
    return res;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), items: [] };
  }
});

ipcMain.handle("bitbot:approvals:decide", async (_e, id, decision) => {
  try {
    const res = surface.decideApproval(id, String(decision || ""), new Date().toISOString());
    if (res && res.ok && (res.decision === "allow_once" || res.decision === "always")) {
      const turnId = String((res.item && res.item.turn_id) || ("pending:" + res.id));
      const grant = approvalGate.record({
        turnId,
        action: actionFromKind(res.kind, res.command),
        source: "ui",
      });
      if (grant) res.grant_turn_id = grant.turnId;
    }
    if (res && res.ok && res.decision === "always") {
      // Always allow → also run the originally blocked action once, via kernel re-run.
      broadcast("bitbot:approval-always-allow", { id, kind: res.kind || null });
    }
    return res;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:approvals:denyReceipt", async (_e, info) => {
  try {
    return surface.denyApprovalReceipt({
      source: (info && info.source) || "chat",
      kind: String((info && info.kind) || "chat_action"),
      command: String((info && info.command) || ""),
    });
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

function savedLoopDecision(kind, command) {
  let decision = null;
  try {
    decision = surface.approvalRuleMatch(kind, command);
  } catch (_) {
    decision = null;
  }
  if (!decision && (kind === "shell" || kind === "computer_use")) {
    try {
      const wrap = surface.getSettings();
      const st = (wrap && wrap.settings) || wrap || {};
      if (st.local_execution === "always") decision = "allow";
      if (st.local_execution === "never") decision = "deny";
    } catch (_) {
      /* keep the ask */
    }
  }
  return decision;
}

function finishLiveLoopApproval(verdict) {
  const pending = liveLoopApproval;
  if (!pending || pending.settled) return null;
  pending.settled = true;
  liveLoopApproval = null;
  const next = verdict === "allow" ? "allow" : verdict === "cancel" ? "cancel" : "deny";
  try {
    pending.resolve({ verdict: next });
  } catch (_) {
    /* already settled */
  }
  broadcast("bitbot:loop-approval", { id: pending.id, clear: true });
  return pending;
}

/* 第 140 轮（H-01）：runner.runTurn 抛错时也要把用户消息和这一轮落库。
   以前错误直接冒到 IPC，渲染层 catch 只往当前可见会话写一行英文原文；
   主进程没有落 user 行，切回原会话就像「刚才那句话消失了」。 */
function buildTurnFailureResult(err, progressRows, turnId, extra) {
  const raw = String((err && err.message) ? err.message : err || "turn_failed");
  const reason = String((err && (err.kernel_reason || err.error_code)) || "");
  const timeout = reason === "timeout" || /kernel_timeout|moon timed out|timed out/i.test(raw);
  const crashed = reason === "crashed" || /kernel_crashed/i.test(raw);
  const code = timeout ? "kernel_timeout" : crashed ? "kernel_crashed" : String((err && err.error_code) || "turn_failed");
  const doneSteps = [];
  for (const r of (Array.isArray(progressRows) ? progressRows : [])) {
    if (!r || r.phase !== "done") continue;
    doneSteps.push({
      index: Number(r.index) || 0,
      category: String(r.category || ""),
      label_key: String(r.label_key || ""),
      kind: String(r.kind || ""),
      ok: r.ok !== false,
      awaiting: String(r.awaiting || ""),
      error: String(r.error || "").slice(0, 120),
    });
  }
  /* 第 143 轮（I-03）：超时原因按真实情况说 —— 正在等确认才说「等你确认等太久」，
     没有弹审批就说「工具卡住了」，不再把所有超时都写成等确认。 */
  const awaitingApproval = Boolean(extra && extra.awaitingApproval);
  const text = timeout
    ? (awaitingApproval
        ? "等你确认等太久，这条命令先没跑。你的话我留着；点下面「重试」再跑一次就行。"
        : "这一步卡住了：工具过了很久也没返回，先停下来了。你的话我留着；点下面「重试」再跑一次就行。")
    : "这一轮没跑完，你的话我留着。点下面「重试」可以再跑一次。";
  const msg = {
    role: "assistant",
    text,
    error_code: code,
    technical_detail: raw + (turnId ? "\nturn=" + turnId : "") + (timeout ? "\nawaiting_approval=" + (awaitingApproval ? "1" : "0") : ""),
    retryable: true,
    host_notice: true,
  };
  if (doneSteps.length) msg.progress_steps = doneSteps;
  return {
    ok: false,
    error: raw,
    error_code: code,
    messages: [msg],
    host_results: [],
    progress: Array.isArray(progressRows) ? progressRows.slice() : [],
  };
}

/* 第 140 轮（H-03）：审批卡标明来自哪个 Bot / 哪个会话，跨会话时不冒充当前会话。 */
function approvalSourceInfo(sessionId) {
  const sid = String(sessionId || "");
  let title = "";
  let botName = "";
  try {
    const got = sessions.get(sid);
    if (got && got.ok && got.session) {
      title = String(got.session.title || "").trim();
      const a = got.session.assistant;
      if (a && a.name) botName = String(a.name).trim();
    }
  } catch (_) { /* 名称只影响展示 */ }
  const cleaned = title
    .replace(/\s*·?\s*\d{1,2}[-/]\d{1,2}\s+\d{1,2}:\d{2}.*$/, "")
    .trim() || title;
  if (!botName) botName = cleaned.split("·")[0].trim() || "Bot";
  return {
    session_id: sid,
    session_title: title,
    source_label: cleaned || botName || "这个对话",
    bot_name: botName,
  };
}

async function resolveProductApproval(req, turnId, ctx) {
  const name = String((req && req.name) || "");
  const argsJson = String((req && req.arguments) || "");
  let parsed = {};
  try {
    parsed = JSON.parse(argsJson || "{}");
  } catch (_) {
    parsed = {};
  }
  const shown = stripApproved(parsed);
  const action = canonicalAction(name, argsJson);
  const kind = name === "Shell" || name === "shell" ? "shell" : String(name || "").toLowerCase();
  const command = String(shown.command || shown.cmd || "");
  const sessionId = String((ctx && ctx.sessionId) || "");
  let readonly = false;
  let plainSummary = "";
  let rawCommand = "";
  let allowSession = false;
  let wechatAction = "";
  /* 第 143 轮（I-03）：公众号工具也会先问人。只读动作静默放行；
     会改东西的动作只弹一次白话审批（同轮/本会话后续不再逐条问），群发每次都问。 */
  if (kind === "wechat_mp") {
    wechatAction = wechatApprovalPlan.normalizeWechatAction(parsed);
    if (wechatApprovalPlan.isReadonlyWechatAction(parsed)) {
      approvalGate.record({ turnId, action, source: "readonly" });
      return { verdict: "allow", auto_readonly: true };
    }
    if (wechatAction !== "live" && (wechatGrantForSession(sessionId) || wechatGrantForTurn(turnId))) {
      approvalGate.record({ turnId, action, source: "wechat_session" });
      return { verdict: "allow", auto_session: true };
    }
    plainSummary = wechatApprovalPlan.plainWechatSummary(parsed);
    allowSession = true;
  }
  const saved = savedLoopDecision(kind, command);
  if (saved === "allow") {
    approvalGate.record({ turnId, action, source: "saved_rule" });
    return { verdict: "allow" };
  }
  if (saved === "deny") return { verdict: "deny" };
  if (kind === "shell") {
    rawCommand = command;
    readonly = shellApprovalPlan.isReadOnlyShell(command);
    plainSummary = readonly
      ? shellApprovalPlan.plainShellSummary(command)
      : "执行一条本机命令（可能会改动文件）";
    /* 用户在本次会话已经点过「只读命令本次会话都允许」：只读命令不再打断。 */
    if (readonly && sessionReadonlyGranted(sessionId)) {
      approvalGate.record({ turnId, action, source: "ui" });
      return { verdict: "allow", auto_readonly_session: true };
    }
  }
  const source = approvalSourceInfo(sessionId);
  const id = "loop-approval-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  const answered = await new Promise((resolve) => {
    liveLoopApproval = {
      id,
      turnId,
      action,
      name,
      kind,
      wechatAction,
      allowSession,
      readonly,
      sessionId,
      settled: false,
      resolve,
    };
    broadcast("bitbot:loop-approval", {
      id,
      turnId,
      name,
      tool_kind: kind,
      arguments: JSON.stringify(shown),
      raw_arguments: argsJson,
      raw_command: rawCommand,
      readonly,
      allow_session: allowSession,
      wechat_action: wechatAction,
      plain_summary: plainSummary,
      action,
      ...source,
    });
  });
  if (answered && answered.verdict === "allow") {
    approvalGate.record({ turnId, action, source: "ui" });
  }
  return {
    verdict: answered && (answered.verdict === "allow" || answered.verdict === "cancel")
      ? answered.verdict
      : "deny",
  };
}

ipcMain.handle("bitbot:loop-approval:answer", async (_e, info) => {
  const id = String((info && info.id) || "");
  const decision = String((info && info.decision) || "");
  if (!liveLoopApproval || liveLoopApproval.settled || liveLoopApproval.id !== id) {
    return { ok: false, error: "no_card", granted: false };
  }
  const allowedDecisions = ["allow", "deny", "allow_readonly_session", "allow_session"];
  if (!allowedDecisions.includes(decision)) {
    return { ok: false, error: "bad_decision", granted: false };
  }
  const pending = liveLoopApproval;
  if (decision === "allow_readonly_session" && (!pending.readonly || !pending.sessionId)) {
    return { ok: false, error: "not_readonly", granted: false };
  }
  if (decision === "allow_session" && (!pending.allowSession || !pending.sessionId)) {
    return { ok: false, error: "not_allow_session", granted: false };
  }
  const turnId = pending.turnId;
  const action = pending.action;
  if (decision === "allow_readonly_session") grantSessionReadonly(pending.sessionId);
  const treatAsAllow = decision === "allow" || decision === "allow_readonly_session" || decision === "allow_session";
  if (treatAsAllow && pending.kind === "wechat_mp" && pending.wechatAction !== "live") {
    grantWechatTurn(pending.turnId);
    if (decision === "allow_session") grantWechatSession(pending.sessionId);
  }
  const finished = finishLiveLoopApproval(treatAsAllow ? "allow" : "deny");
  return {
    ok: Boolean(finished),
    decision: treatAsAllow ? "allow" : "deny",
    requested: decision,
    turnId,
    action,
    granted: Boolean(finished) && treatAsAllow,
  };
});

ipcMain.handle("bitbot:approvals:runAllowed", async (_e, info) => {
  try {
    const kind = String((info && info.kind) || "");
    const command = String((info && info.command) || "");
    const ALLOWABLE = ["shell", "channel_send", "mail_send", "mcp_call", "computer_use"];
    if (!ALLOWABLE.includes(kind)) {
      return { ok: false, error: "kind_not_replayable" };
    }
    const turnId = String((info && (info.turn_id || info.turnId)) || "");
    const grant = approvalGate.consume(turnId, actionFromKind(kind, command));
    if (!grant) {
      return { ok: false, error: "no_grant", granted: false };
    }
    const out = await ffi.executeHostEffects([{ kind, command }], {
      approved: true,
      // GP-30: replayed computer-use must contend on the same per-Bot lock.
      botId: String((info && info.bot_id) || "") || undefined,
    });
    const hr = Array.isArray(out) ? out[0] : null;
    return {
      ok: Boolean(hr && hr.ok),
      summary: hr && hr.ok ? String(hr.stdout || "").slice(0, 160) : (hr && (hr.error || hr.refused)) || "failed",
      error: hr && !hr.ok ? hr.error || hr.refused || "refused" : undefined,
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:rooms:list", async () => {
  try {
    // GP-146：坏掉的 rooms.json 不能报成「一个群都没有」——那会让用户以为历史
    // 没了。读不到就说读不到，渲染层负责显示可恢复的失败态。
    const st = surface.roomsStoreStatus();
    if (!st || !st.ok) {
      return { ok: false, error: (st && st.error) || "rooms_store_unreadable", rooms: { version: 1, rooms: [] } };
    }
    return { ok: true, rooms: st.rooms };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), rooms: { version: 1, rooms: [] } };
  }
});

/* 群资料库（room.library）—— 群资料面板里那份「文件 / 知识库」。
   写侧只碰 rooms.json 的 room.library，且只收 repo 内的路径（与 openArtifact
   同一把尺子）；读不到 rooms.json 就如实报错，不把「读不到」演成「没有资料」。 */
ipcMain.handle("bitbot:rooms:library:list", async (_e, payload) => {
  try {
    return surface.roomLibraryList(payload && payload.roomId);
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), items: [] };
  }
});

/* 群目录变更的广播必须带 rooms 快照 —— 渲染层靠这份快照判断「当前群是不是还在
   目录里」，只看 {ok:true} 会把 list 解析成空数组，进而把用户从群聊里踢出去。
   （G-28 #4 加成员时踩到的就是这个：面板刚写完成员，群聊就被 exitRoomChat 关了。） */
function broadcastRoomsChanged() {
  let st = null;
  try { st = surface.roomsStoreStatus(); } catch (_) { st = null; }
  broadcast(
    "bitbot:rooms-changed",
    st && st.ok ? { ok: true, rooms: st.rooms } : { ok: false, error: (st && st.error) || "rooms_unavailable" },
  );
}

ipcMain.handle("bitbot:rooms:library:add", async (_e, payload) => {
  try {
    const res = surface.roomLibraryAdd(payload && payload.roomId, payload && payload.items);
    if (res && res.ok && res.added) {
      broadcastRoomsChanged();
    }
    return res;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), items: [] };
  }
});

/* G-28 #4：群成员增删（团队详情抽屉里的「移除 / 从 Bot 库添加」）。
   边界由 engine 守（2–6 人、Bot 必须存在、不能重复），这里只做转发与广播：
   写成功后发 rooms-changed，侧栏成员数与群 transcript 同时跟着刷新。 */
ipcMain.handle("bitbot:rooms:members:update", async (_e, payload) => {
  try {
    const res = surface.roomMembersUpdate(payload || {});
    if (res && res.ok) broadcastRoomsChanged();
    return res;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/* 群改名（此前没有入口：名字只在建群那一刻定，之后改不了）。
   校验与落盘都在 Host（空名 / 超长 / 群不存在 / 重名各有一套返回），
   这里只做转发；写成功后广播 rooms-changed，侧栏与群 banner 一起换名。 */
ipcMain.handle("bitbot:rooms:rename", async (_e, payload) => {
  try {
    const res = surface.roomRename(payload || {});
    if (res && res.ok) broadcastRoomsChanged();
    return res;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/* GP-143/144/145/146 — 群 Bot 协作真回合（Host 产品路径）。
 *
 * engine（product_surface.orchestrateRoom）owns 路由/护栏/聚合与 transcript schema;
 * 这里提供它缺的那一块 —— 每个 responder 的真实回合：
 *   - 自己的 botId → 自己的记忆槽（memorySeedArgs）、自己的 persona
 *     （host_ffi 每回合现读 bots.json 的 job/description）、自己的审批/Computer 作用域；
 *   - 独立 sessionId（room-<roomId>-<botId>）→ 群回合永不写进 Bot 的 DM 会话；
 *   - 缺 key / 内核失败 / provider 失败 → 如实返回 ok:false，engine 记
 *     bot_reply_error 并把 final_report 聚合成 N/总 partial，不伪造回执。
 * 审批与 Secret 仍走各自 Bot 的原通道（pending approval store + 私聊提醒），
 * 群 transcript 只落 sanitizer 处理过的回复正文，不落内部结构串。
 */
/* Kernel planning chatter and Host internals are not chat content — the shared
 * transcript must never carry them (same shapes the renderer hides behind
 * DEBUG_LINE_RE, plus paths/protocol keys). Token-shaped text is redacted with
 * the very rule set the composer and the kernel use. */
const ROOM_DEBUG_RE =
  /(收到，正在用 MoonBit 内核处理|\[host\] ADR 0002|Host FFI|booting MoonBit|moon run cmd\/|Host effect planned|已计划 Host 效果|非 LocalBrain|BITBOT_LLM_[A-Z0-9_]*|entry=|account=|masked=|token_refused|needs_host_ffi|"kind"\s*:\s*"|__bb|data\/(desktop|llm|workspace)\/|\/Users\/[^\s]+)|^已计划[^\n]*(Host |GP-|CM-|BITBOT_)/;

/**
 * GP-148 §1-J4（P0-3）：内核的「已计划…」施工说明和环境变量名属于 Host 内部
 * 细节，不该进用户的历史。修法是分层且透明的：
 *   - 源头：内核这两类意图改为 plan_only（文本进 result.plan，不进 messages）；
 *   - 落库：这里只按形状跳过仍带调试口径的 assistant 行，并把原文放进
 *     result.debug_messages —— 不删、不改写上已有历史（§0），只是不新增；
 *   - 显示：渲染层把这种行标 debug-only（Alt+D 仍可见）。
 * 只匹配已知形状，用户/模型正常发言不会被吞。
 * GP-152：内核 ~50 个意图都用「已计划…（GP-xx/CM-xxxx）。Host …」句式，逐个
 * 列会漏（截图里漏的是 CM-0205 那条）。这里改成按句式匹配：assistant 行必须以
 * 「已计划」开头，且带 Host 内部标记（Host 句子 / GP- / CM- / 环境变量名），
 * 与内核 is_construction_note 保持同一口径 —— 内核已经不产出这种行，这里只是
 * 兜住历史版本与 Host 侧的残余。
 */
/* 落库口径（哪些行进历史、哪些调试串不进）住在共享层：
   运行时服务的 turn 与桌面这条 IPC 必须用同一条尺子，否则「手机发的」和
   「桌面发的」历史会长得不一样。 */
const { PRODUCT_DEBUG_RE } = require("../shared/transcript_rules");

// 脱敏规则住在共享层(桌面/CLI/移动端同一条),桌面只是传进 secretProtocol。
function roomSafeText(raw) {
  return sharedRoomSafeText(raw, secretProtocol);
}

/**
 * GP-148 §1-J3 / AR-07：群回合的 provider 上下文。除群名、成员、本轮被 @、
 * 自己之外，带上最近 N 条共享转录（user/bot_reply/bot_reply_error/final_report）。
 * 仍然不带记忆、路径、协议字段、密钥；逐字段清洗 + 截断，总量有预算。
 * 私聊路径不调用它（DM 传 null），因此 DM 永远不会带出群名单/群历史。
 */
function buildRoomContext(roomId, botId, ctx, task) {
  return buildRoomContextForSurface(surface, roomId, botId, ctx, task, { sanitize: roomSafeText, env: process.env });
}

/**
 * GP-148 §1-J2：建房回执由 Host 写，不让内核替用户宣布成功。
 * 内核这条意图历史上只会回一句「已计划群聊（GP-50）…」——那是给开发者看的调试
 * 口径，用户读完不知道群到底建没建。这里按 host_results 里的真实结果生成一句
 * 确定回执：真建出来了就报名单，没建出来就点名是谁没找到，绝不粉饰。
 * 返回 "" 表示本轮没有建房效果。
 */
/**
 * 多端在线回执（对话里可见）。
 *
 * 「机器」面板挂在工具轨上，而工具轨是 dev-mode only —— 普通用户其实看不见花名册。
 * 在线这件事又不该只在 dev 面板里成立：手机真的连上来回过话，用户问一句就该在
 * 对话里看到是谁、什么时候的证据。证据来自 Host 记下的 presence（不是内核 seed
 * 出来的固定三台），所以这里只念 Host 已经合并进 machines_list 回包的事实。
 */
function machinePresenceReceiptText(result) {
  const host = (result && Array.isArray(result.host_results)) ? result.host_results : [];
  const hit = host.find((h) => h && h.kind === "machines_list");
  if (!hit || !hit.stdout) return "";
  let payload = null;
  try {
    payload = JSON.parse(hit.stdout);
  } catch (_) {
    return "";
  }
  const rows = payload && Array.isArray(payload.machines) ? payload.machines : [];
  const phones = rows.filter((m) => m && String(m.kind || "").toLowerCase() !== "desktop");
  if (!phones.length) return "";
  const now = Date.now();
  const agoText = (iso) => {
    const at = Date.parse(String(iso || ""));
    if (!Number.isFinite(at)) return "";
    const sec = Math.max(0, Math.round((now - at) / 1000));
    return sec >= 90 ? `${Math.round(sec / 60)} 分钟前` : `${sec} 秒前`;
  };
  const parts = phones.map((m) => {
    const name = String(m.label || m.id || "?") + (m.label && m.id ? `(${m.id})` : `(${m.id || "?"})`);
    const ago = agoText(m.last_seen);
    const online = String(m.status || "").toLowerCase() === "connected";
    if (online && ago) return `${name} 在线（${ago}前有回合）`;
    if (ago) return `${name} 离线（最后证据 ${ago}）`;
    return `${name} 未配对（还没带凭证来说过话）`;
  });
  return "多端在线：" + parts.join("；") + "。";
}

function groupChatReceiptText(result) {
  const host = (result && Array.isArray(result.host_results)) ? result.host_results : [];
  const hit = host.find((h) => h && h.kind === "group_chat");
  if (!hit) return "";
  const room = hit.room || null;
  const names = room && Array.isArray(room.members)
    ? room.members.map((id) => {
        const b = ((surface.loadBots().bots) || []).find((x) => x && x.id === id);
        return String((b && b.name) || id);
      })
    : [];
  if (hit.ok && room && names.length) {
    const title = String(room.title || "").trim() || "（未命名）";
    const head = hit.existing
      ? `群聊「${title}」刚刚已经建好了，这一句没有重复建第二个。`
      : `已创建群聊「${title}」。`;
    return head + `成员 ${names.length} 人：${names.join("、")}。侧栏已打开这个群。`;
  }
  if (!hit.ok && hit.error === "names_not_found") {
    const missing = (Array.isArray(hit.names_not_found) ? hit.names_not_found : [])
      .map((s) => String(s || "").trim()).filter(Boolean);
    const known = (Array.isArray(hit.resolved_names) ? hit.resolved_names : [])
      .map((s) => String(s || "").trim()).filter(Boolean);
    return (
      (missing.length ? `没找到 ${missing.join("、")}，` : "") +
      "所以这个群没有创建。" +
      (known.length ? `认出的人只有 ${known.join("、")}。` : "") +
      "群聊需要 2–6 个真实存在的 Bot，名字对上以后再试一次。"
    );
  }
  if (!hit.ok && hit.error === "members_2_to_6") {
    const n = Number(hit.resolved_count);
    return (
      "这个群没有创建：" +
      (Number.isFinite(n) ? `只认出 ${n} 个成员，` : "") +
      "群聊需要 2–6 个真实存在的 Bot。"
    );
  }
  return "这个群没有创建（Host 拒绝了这次建房请求），没有假装成功。";
}


/**
 * Lead synthesis turn (L4/L5). Deliberately NOT `runRoomResponderTurn`:
 * a synthesis round is not a member round — it must not stamp the lead's
 * "working" state, and it must not be counted as a member answer.
 * One model call, inside the same team budget and cancel scope.
 */
/* 综合回合与拆解建议住在共享层（hosts/shared/room_turns.js）：
   运行时服务的 rooms.orchestrate 要用**同一份**提示词与同一条取消/预算口径，
   否则「桌面触发」和「手机触发」的综合会慢慢变成两个产品。 */
const roomTurns = createRoomTurns({
  runTurn: (text, ctx) => runner.runTurn(text, ctx),
  surface,
  machineKind: "desktop",
  machineId: resolveMachineId({ kind: "desktop" }),
  buildRoomContext,
  safeText: roomSafeText,
  env: process.env,
});
const runRoomSynthesisTurn = roomTurns.runSynthesisTurn;
const runRoomDecompositionProposal = roomTurns.runDecompositionProposal;

/**
 * 群回合运行时(共享实现)。
 * 桌面的 responder / discretion 回合与 CLI/移动端走的是**同一份代码** ——
 * Q-6 的教训就是「扇出只在桌面做」会变成别的端发群消息没人回、还不报错。
 */
const roomRuntime = createRoomRuntime({
  runTurn: (text, ctx) => runner.runTurn(text, ctx),
  surface,
  dataRoot: DATA_ROOT,
  secretProtocol,
  machineId: resolveMachineId({ kind: "desktop" }),
  machineKind: "desktop",
  onProgress: (row) => broadcast("bitbot:room-turn-progress", row),
  onBotActivity: () => {
    try {
      broadcastSurface("bots", surface.listViews());
    } catch (_) {
      /* 广播失败不影响回合 */
    }
  },
});

const runRoomResponderTurn = roomRuntime.runResponderTurn;
const runRoomDiscretionTurn = roomRuntime.runDiscretionTurn;
const selectRoomResponders = roomRuntime.selectResponders;

/* 【P1 批 4 · §3.2.4】把群回合的运行时依赖**登记到 surface 上**。
   没有这一行:任何**不显式传 deps** 的编排调用都拿不到 runner ——
   而「改向 ⇒ 立刻重跑」正是这种调用:
     · 桌面 IPC 的 bitbot:rooms:task:replan(main.js 的「改向」按钮);
     · 手机端 POST /v1/tasks/<sig>/replan(批 4 新增的那条路由)。
   两处都只传 {room, task, message_id, force:true} ⇒ orchestrateRoom 直接回
   responder_runner_required ⇒ 转录里多了一条 replanned,**却没有人重跑**
   —— 界面会说谎(这正是 §3.2.4 写明要避免的那件事)。
   登记之后,「立刻重跑」真的跑起来了。
   诚实边界:回落这条路**没有综合回合** —— orchestrateRoom 的综合只认**显式**的
   deps.synthesize,不读 roomRuntimeDeps.synthesize ⇒ 重跑写出的 final_report 里
   synthesis 是 synthesizer_not_configured(不影响「真的重跑了」这条判据)。 */
surface.setRoomRuntimeDeps({
  runResponderTurn: runRoomResponderTurn,
  /* 每棒重置抓取额度（批次 6）：额度是「这一棒」的 —— 下一棒重新算。 */
  resetStageFetchBudget: () => {
    try {
      if (ffi && typeof ffi.resetStageFetchBudget === "function") ffi.resetStageFetchBudget();
    } catch (_) { /* 清额度失败不影响这一棒 */ }
  },
  /* 当前这一棒的抓取上限（批次 10）：Host 找料后禁掉 web_fetch。
   * 0 = 完全禁（材料已给全）；-1 = 恢复默认。 */
  /* 「Host 已把料给全」标记（批次 10 续）：材料给全时**搜索也禁**。
     真 provider 实测第三轮：只禁抓取，模型「搜 → 抓（被拒）→ 再搜」地循环
     ⇒ 600 秒超时、一条没交。 */
  setStageMaterialProvided: (v, why) => {
    try {
      if (ffi && typeof ffi.setStageMaterialProvided === "function") return ffi.setStageMaterialProvided(v, why);
    } catch (_) { /* 设置失败不影响这一棒 */ }
    return false;
  },
  setStageFetchMax: (n, why) => {
    try {
      if (ffi && typeof ffi.setStageFetchMax === "function") return ffi.setStageFetchMax(n, why);
    } catch (_) { /* 设置失败不影响这一棒 */ }
    return -1;
  },
  selectResponders: selectRoomResponders,
  /* 链接可达性核验（批次 8）：交付里的来源，Host **真的去访问一次**。
     为什么必须 Host 做：成员会自己说「我核验过了」—— 那是自证。
     为什么要有：契约能判「链接长得对」，判不了「链接是死的」
     （实测那条无源选题的来源格式完全正确、实测 HTTP 404）。
     没注入核验器的地方（如门禁的离线环境）⇒ 行为一字不变。 */
  verifyLinks: (urls) => {
    if (!ffi || typeof ffi.verifyLinkReachability !== "function") {
      return Promise.resolve([]);
    }
    return ffi.verifyLinkReachability(urls, { timeoutMs: 9000, concurrency: 3, max: 12 });
  },
  /* Host 找料（批次 10）：**搜索 + 探活 + 抓正文**一次做完，再贴进第一棒的 prompt。
   * 缘起（真 provider 实测 13 轮零产出）：成员自己找料 ⇒ 候选一半以上是登录墙
   * ⇒ 换着试 ⇒ 一棒 165~322 次抓取 ⇒ 撞 900 秒闸 ⇒ 五棒一次没跑完。
   * ⇒ 找料挪到 Host：死的链接在**交给成员之前**就剔掉，成员零次 web_fetch。 */
  prepareMaterials: (input) => {
    if (!ffi || typeof ffi.prepareResearchMaterials !== "function") {
      return Promise.resolve({ ok: false, reason: "prepare_materials_unavailable", candidates: [], skipped: 0 });
    }
    return ffi.prepareResearchMaterials(input);
  },
});


/* B-8 批 3:刹停一个正在跑的任务。
   语义要点:
     · **精准命中一个任务**(task_sig),不是把机器上的群回合全停;
     · 没有在跑的 ⇒ 如实回 "no_running_task",不假装停掉了什么;
     · 停掉了 ⇒ 落一行 task_state 转录(可审计:谁在什么时候被谁停了)。 */
/* B-8 批 3 续:插话(steer)—— 落共享板,**下一棒**看得见。
   诚实:正在跑的那一轮已经拿到 prompt,看不见这句插话。 */
/* B-8 批 3 续二:换人(reassign)—— 把某个成员换成另一个 bot,**下一棒**生效。 */
/* B-8 批 4:Task 实体 —— 跨会话记住「哪些任务还在、暂停了没」。
   与转录分开存:转录只留最后 200 条,长任务会被滚出视野。 */
ipcMain.handle("bitbot:tasks:list", async () => {
  try {
    return { ok: true, tasks: surface.listTasks() };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), tasks: [] };
  }
});

ipcMain.handle("bitbot:rooms:task:reassign", async (_e, payload) => {
  const p = payload || {};
  return surface.reassignRoomTask(p.task_sig, p.room_id, p.from_bot, p.to_bot);
});

ipcMain.handle("bitbot:rooms:task:steer", async (_e, payload) => {
  const p = payload || {};
  const out = surface.steerRoomTask(p.task_sig, p.room_id, p.text);
  return out;
});

/* Action Graph v0：只读账本。UI/排障/后续成本视图都从这里取，不各自再扫文件。 */
ipcMain.handle("bitbot:activity:list", async (_e, payload) => {
  const p = payload || {};
  try {
    const actions = agentActivity.readActions(DATA_ROOT, {
      room_id: p.room_id || p.roomId || "",
      task_sig: p.task_sig || p.taskSig || "",
      bot_id: p.bot_id || p.botId || "",
      kind: p.kind || "",
      since: p.since || "",
      limit: p.limit || 200,
    });
    return { ok: true, mode: "agent_activity_v0", actions, summary: agentActivity.summarizeActions(actions) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* AgentState v0：Bot 当前态（身份快照/状态/收件箱/工位绑定）。只读视图。 */
ipcMain.handle("bitbot:agents:state", async (_e, payload) => {
  const p = payload || {};
  try {
    if (p.bot_id || p.botId) {
      return { ok: true, mode: "agent_state_v1", state: agentState.loadState(DATA_ROOT, p.bot_id || p.botId) };
    }
    const states = agentState.listStates(DATA_ROOT);
    return { ok: true, mode: "agent_state_v1", states, summary: agentState.summarizeStates(states) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* AgentWorkspace v0：Bot 工位。只读列表/读文件；建工位是显式写操作。 */
ipcMain.handle("bitbot:agents:workspace", async (_e, payload) => {
  const p = payload || {};
  const botId = String(p.bot_id || p.botId || "").trim();
  if (!botId) return { ok: false, error: "bot_id_required" };
  try {
    if (p.rel || p.path) {
      return { ok: true, mode: "agent_workspace_v0", result: agentWorkspace.readFile(DATA_ROOT, botId, p.workspace_id || p.workspaceId, p.rel || p.path) };
    }
    if (p.files === true) {
      return { ok: true, mode: "agent_workspace_v0", result: agentWorkspace.listFiles(DATA_ROOT, botId, p.workspace_id || p.workspaceId) };
    }
    return { ok: true, mode: "agent_workspace_v0", workspaces: agentWorkspace.listWorkspaces(DATA_ROOT, botId) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("bitbot:agents:workspace:ensure", async (_e, payload) => {
  const p = payload || {};
  const botId = String(p.bot_id || p.botId || "").trim();
  if (!botId) return { ok: false, error: "bot_id_required" };
  try {
    const out = agentWorkspace.ensureWorkspace(DATA_ROOT, botId, p);
    return Object.assign({ mode: "agent_workspace_v0" }, out);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* Artifact Graph v0：交付物、版本、评审门。列表/详情只读；写操作显式 op。 */
ipcMain.handle("bitbot:artifacts", async (_e, payload) => {
  const p = payload || {};
  const roomId = String(p.room_id || p.roomId || "").trim();
  if (!roomId) return { ok: false, error: "room_id_required" };
  try {
    const op = String(p.op || "list");
    if (op === "get") {
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      if (!artifactId) return { ok: false, error: "artifact_id_required" };
      const artifact = artifactGraph.getArtifact(DATA_ROOT, roomId, artifactId);
      return artifact ? { ok: true, mode: "artifact_graph_v0", artifact } : { ok: false, error: "artifact_not_found" };
    }
    if (op === "create") return Object.assign({ mode: "artifact_graph_v0" }, artifactGraph.createArtifact(DATA_ROOT, roomId, p));
    if (op === "version") {
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      if (!artifactId) return { ok: false, error: "artifact_id_required" };
      return Object.assign({ mode: "artifact_graph_v0" }, artifactGraph.addVersion(DATA_ROOT, roomId, artifactId, p));
    }
    if (op === "review") {
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      if (!artifactId) return { ok: false, error: "artifact_id_required" };
      return Object.assign({ mode: "artifact_graph_v0" }, artifactGraph.reviewArtifact(DATA_ROOT, roomId, artifactId, p.review || p));
    }
    if (op === "rollback") {
      const artifactId = String(p.artifact_id || p.artifactId || "").trim();
      if (!artifactId) return { ok: false, error: "artifact_id_required" };
      return Object.assign({ mode: "artifact_graph_v0" }, artifactGraph.rollbackArtifact(DATA_ROOT, roomId, artifactId, p.version || p.target_version, p));
    }
    const artifacts = artifactGraph.listArtifacts(DATA_ROOT, roomId);
    return { ok: true, mode: "artifact_graph_v0", artifacts, summary: artifactGraph.summarizeArtifacts(artifacts) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* Review Gate v0：reviewer Bot 真读 artifact 当前版本，产出结构化评审。 */
ipcMain.handle("bitbot:artifacts:reviewByBot", async (_e, payload) => {
  try {
    return await surface.reviewArtifactByBot(payload || {}, { runResponderTurn: runRoomResponderTurn });
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* Prompt Registry v0：版本 / 评估 / 晋升 / 回滚。 */
ipcMain.handle("bitbot:prompts", async (_e, payload) => {
  try {
    const p = payload || {};
    const op = String(p.op || "list");
    if (op === "list") return promptRegistry.listVersions(DATA_ROOT, p.name);
    if (op === "active") return promptRegistry.getActive(DATA_ROOT, p.name);
    if (op === "put") return promptRegistry.putVersion(DATA_ROOT, p.name, p);
    if (op === "eval") return promptRegistry.recordEval(DATA_ROOT, p.name, p.version_id, p.result || p);
    if (op === "promote") return promptRegistry.promote(DATA_ROOT, p.name, p.version_id, { rollback: p.rollback === true });
    if (op === "rollback") return promptRegistry.promote(DATA_ROOT, p.name, p.version_id, { rollback: true });
    return { ok: false, error: "unknown_prompt_op", op };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* LLM 预算快照：账本只读，未知价格不编 USD。 */
ipcMain.handle("bitbot:llm:budget", async () => {
  try {
    return llmBudget.snapshot(DATA_ROOT);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* Agent Memory v0：分层记忆 + 来源/置信度 + 遗忘审计。 */
ipcMain.handle("bitbot:agents:memory", async (_e, payload) => {
  try {
    const p = payload || {};
    const op = String(p.op || "list");
    const botId = String(p.bot_id || p.botId || "");
    if (op === "list") return agentMemory.listMemory(DATA_ROOT, botId, p);
    if (op === "summary") return agentMemory.summarizeMemory(DATA_ROOT, botId);
    if (op === "add") return agentMemory.addMemory(DATA_ROOT, botId, p);
    if (op === "forget") return agentMemory.forgetMemory(DATA_ROOT, botId, p.memory_id || p.id);
    if (op === "clear") return agentMemory.clearLayer(DATA_ROOT, botId, p.layer);
    return { ok: false, error: "unknown_memory_op", op };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* Task DAG v0：群任务的依赖图与房间事件总线。 */
ipcMain.handle("bitbot:dags", async (_e, payload) => {
  try {
    const p = payload || {};
    const op = String(p.op || "list");
    const roomId = String(p.room_id || p.roomId || "");
    if (op === "list") return taskDag.listDags(DATA_ROOT, roomId);
    if (op === "get") return taskDag.getDag(DATA_ROOT, roomId, p.dag_id);
    if (op === "create") return taskDag.createDag(DATA_ROOT, roomId, p);
    if (op === "start") return taskDag.startNode(DATA_ROOT, roomId, p.dag_id, p.node_id);
    if (op === "complete") return taskDag.completeNode(DATA_ROOT, roomId, p.dag_id, p.node_id, p);
    if (op === "retry") return taskDag.retryNode(DATA_ROOT, roomId, p.dag_id, p.node_id);
    if (op === "events") return taskDag.readEvents(DATA_ROOT, roomId, p);
    return { ok: false, error: "unknown_dag_op", op };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* 助理包 v1（第 126 轮）：内置 + 已装包的合并视图，权限带白话标签。 */
ipcMain.handle("bitbot:assistant:packs", async () => {
  try {
    return assistantPack.listPacks(DATA_ROOT);
  } catch (err) {
    return { ok: false, packs: [], error: String((err && err.message) || err) };
  }
});

/* Plugin manifest v1：安装只复制、启用要授权、卸载可回退。 */
ipcMain.handle("bitbot:plugins:pick", async () => {
  try {
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    const r = await dialog.showOpenDialog(win, {
      title: "选择插件目录",
      properties: ["openDirectory"],
    });
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
    return { ok: true, path: r.filePaths[0] };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("bitbot:plugins", async (_e, payload) => {
  try {
    const p = payload || {};
    const op = String(p.op || "list");
    if (op === "list") return pluginManifest.listPlugins(DATA_ROOT);
    if (op === "install") return pluginManifest.installPlugin(DATA_ROOT, p.source_dir, { force: p.force === true });
    if (op === "grant") return pluginManifest.grantPermissions(DATA_ROOT, p.id, p.permissions || []);
    if (op === "enable") return pluginManifest.setEnabled(DATA_ROOT, p.id, true);
    if (op === "disable") return pluginManifest.setEnabled(DATA_ROOT, p.id, false);
    if (op === "uninstall") return pluginManifest.uninstallPlugin(DATA_ROOT, p.id);
    if (op === "audit") return pluginManifest.readAudit(DATA_ROOT, Number(p.limit) || 20);
    return { ok: false, error: "unknown_plugin_op", op };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* B-8 批 3 续:改向(replan)—— 换目标并**立刻重跑**同一批任务
   (幂等键沿用 ⇒ 还是同一个任务;force ⇒ 不走幂等短路)。 */
ipcMain.handle("bitbot:rooms:task:replan", async (_e, payload) => {
  const p = payload || {};
  const out = surface.replanRoomTask(p.task_sig, p.room_id, p.task);
  if (!out || !out.ok) return out;
  try {
    // fire-and-forget:重跑可能很久,IPC 不用等它跑完。
    Promise.resolve(surface.orchestrateRoom({
      room: p.room_id,
      task: out.task,
      message_id: out.message_id,
      force: true,
    })).catch(() => { /* 重跑失败会自己落转录,这里不重复报 */ });
  } catch (_) { /* 同上 */ }
  return Object.assign({}, out, { restarted: true });
});

ipcMain.handle("bitbot:rooms:task:cancel", async (_e, payload) => {
  const p = payload || {};
  const taskSig = String(p.task_sig || "").trim();
  const roomId = String(p.room_id || "").trim();
  const reason = String(p.reason || "user_stop").trim() || "user_stop";
  if (!taskSig) return { ok: false, cancelled: 0, error: "task_sig_required" };
  const out = surface.cancelRoomTask(taskSig, reason);
  if (out && out.ok && roomId) {
    try {
      surface.appendRoomTranscript(roomId, {
        kind: "task_state", room_id: roomId, task_sig: taskSig,
        state: "cancelled", reason, at: new Date().toISOString(),
      });
    } catch (_) { /* 落盘失败不该让"已经停了"变成"没停" */ }
  }
  return out;
});

ipcMain.handle("bitbot:rooms:orchestrate", async (_e, payload) => {
  const roomId = String((payload && payload.room_id) || "").trim();
  const text = String((payload && payload.text) || "").trim();
  if (!roomId || !text) return { ok: false, error: "room_and_text_required" };
  // KP-02：群回合也是回合 —— 从接下这句活到扇出收齐，「停止」必须能按。
  setTurnActivity(1);
  try {
    // 1) 真实路由 + 落 transcript + 扇出,一条路径(shared/room_dispatch)。
    //    桌面和 CLI/移动端走**同一个函数** —— Q-6 的教训就是「扇出只在桌面做」
    //    会变成别的端发群消息没人回、还不报错。
    //    扇出到点名的 responder,收齐后聚合 final_report(N/总 如实)。
    //    预算护栏交给引擎(>6 → too_many_responders),这里不静默截断。
    //    「工作中」态由 engine 在真正扇出时才回调发:幂等命中/护栏拒绝不得闪假态。
    const timeoutMs = Number(process.env.BITBOT_ROOM_RESPONDER_TIMEOUT_MS || 120000);
    const res = await dispatchRoomTurn({
      surface,
      roomId,
      text,
      messageId: String((payload && payload.message_id) || ""),
      force: Boolean(payload && payload.force),
      internal: Boolean(payload && payload.internal),
      note: String((payload && payload.note) || ""),
      deps: {
        runResponderTurn: runRoomResponderTurn,
        selectResponders: selectRoomResponders,
        // L4/L5:综合回合是独立依赖(不是成员回合),它吃同一份团队预算与取消通道。
        synthesize: runRoomSynthesisTurn,
        // 拆解建议:模型只提建议,分工由宿主确定性执行(见 §7 决策 2)。
        proposeDecomposition: runRoomDecompositionProposal,
        // 团队预算(轮次 / 时间 / token 估算)——宿主唯一裁决者。
        maxTurns: Number(process.env.BITBOT_ROOM_BUDGET_TURNS || 7),
        maxWallMs: Number(process.env.BITBOT_ROOM_BUDGET_WALL_MS || 600000),
        maxTokens: Number(process.env.BITBOT_ROOM_BUDGET_TOKENS || 200000),
        maxFailOpen: Number(process.env.BITBOT_ROOM_MAX_FAIL_OPEN || 2),
        duplicateThreshold: Number(process.env.BITBOT_ROOM_DUPLICATE_THRESHOLD || 0.82),
        leadBotId: process.env.BITBOT_ROOM_LEAD_BOT || "",
        timeoutMs,
        onFanout: (ev) => {
          const bots = (surface.loadBots().bots) || [];
          broadcast("bitbot:room-orchestrating", {
            room_id: roomId,
            task: (ev && ev.task) || text,
            responders: ((ev && ev.responders) || []).map((r) => ({
              id: r.id,
              name: (bots.find((b) => b && b.id === r.id) || {}).name || r.name || r.id,
            })),
            member_count: (ev && ev.member_count) || 0,
            policy: (ev && ev.policy) || "",
            at: new Date().toISOString(),
          });
        },
      },
    });
    broadcast("bitbot:room-updated", {
      room_id: roomId,
      ok: Boolean(res && res.ok),
      returned: res && res.returned,
      total: res && res.total,
      partial: Boolean(res && res.partial),
      error: res && res.ok ? undefined : (res && res.error) || "orchestrate_failed",
    });
    // GP-146：广播的是「读得到的目录」，读不到时带 ok:false，渲染层才不会把
    // 存储故障演成「群都消失了」。
    const st = surface.roomsStoreStatus();
    broadcast("bitbot:rooms-changed", st.ok ? { ok: true, rooms: st.rooms } : { ok: false, error: st.error });
    return res;
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), room_id: roomId };
  } finally {
    // 抛错也要还回去，否则界面会一直停在「正在跑」——那是比不显示更糟的谎。
    setTurnActivity(-1);
  }
});

/* GP-154「定时任务在群内部」— 群资料面板的定时任务读写口。
 * 两个设计约束：
 *  1) 写侧不新造调度语义。添加按钮只是把「每天9点…」这类自然语言交给内核，
 *     由内核产出 routine_schedule 效果，再走 executeHostEffects —— 与聊天里
 *     说一句话建的定时任务是同一条路，排程/5 分钟下限/诚实拒绝全都共用。
 *  2) room_id 是可选新字段，只加在 Host 侧的 routine 行上；老行不动，
 *     内核的 effect 三元组（id|cron|prompt）与 IPC 既有契约都不改。 */
ipcMain.handle("bitbot:routines:list", async (_e, payload) => {
  const roomId = String((payload && payload.roomId) || "");
  try {
    /* 第 106 轮（走查 P0-5）：{all:true} 读全部（含 room_id 为空 / Bot 级任务），
       指挥台「自动化」用它把 host 级任务也算进「全部 N 条」。 */
    if (payload && payload.all === true) return ffi.listAllRoutines();
    return ffi.listRoomRoutines(roomId);
  } catch (err) {
    return {
      ok: false,
      error: String((err && err.message) || err),
      room_id: roomId,
      routines: [],
    };
  }
});

ipcMain.handle("bitbot:routines:op", async (_e, payload) => {
  const text = String((payload && payload.text) || "").trim();
  const roomId = String((payload && payload.roomId) || "");
  if (!text) return { ok: false, error: "empty_request", reply: "" };
  if (!roomId) return { ok: false, error: "room_required", reply: "" };
  const startedAt = Date.now();
  // 先记住这个群现在有哪些定时任务：回执之后要用「真落盘了吗」来判，
  // 而不是照抄内核那句乐观回执（GP-153 的拒绝路径就长在这里）。
  let baseline = null;
  try {
    const pre = ffi.listRoomRoutines(roomId);
    baseline = new Map(
      ((pre && pre.routines) || []).map((r) => [String(r.id || ""), String(r.updated_at || "")]),
    );
  } catch (_) {
    baseline = null;
  }
  let turn;
  try {
    turn = await runner.runTurn(text, {
      botId: String((payload && payload.botId) || ""),
      sessionId: String((payload && payload.sessionId) || "room-" + roomId),
      roomId,
    });
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), reply: "" };
  }
  const msgs = (turn && Array.isArray(turn.messages)) ? turn.messages : [];
  // 施工说明与环境变量名不进面板：与落库/渲染同一形状规则（GP-148）。
  const assistantText = msgs
    .filter((m) => m && m.role === "assistant" && !PRODUCT_DEBUG_RE.test(String(m.text || "")))
    .map((m) => String(m.text));
  const failed = turn && turn.ok === false;
  // 没建成时不能回一句「已建定时任务」——内核的回执是乐观文案，Host 被
  // GP-138/GP-153 拒绝时行根本不存在。真值只认落盘：新增行，或已有行的
  // updated_at 被这次写入推前了。
  let stored = null;
  try {
    const listed = ffi.listRoomRoutines(roomId);
    const rowsNow = (listed && listed.routines) || [];
    if (baseline) {
      stored =
        rowsNow.find((r) => {
          const key = String(r && r.id || "");
          if (!baseline.has(key)) return true;
          return String((r && r.updated_at) || "") !== String(baseline.get(key) || "");
        }) || null;
    }
    // 读不到基线时不能用「有行」当证据 —— 那些行可能本来就在。
  } catch (_) {
    stored = null;
  }
  // 被拒时把 Host 自己写下的 refuse 快照原因带回去，渲染层据此说人话。
  let refuseError = "";
  if (!stored && !failed) {
    try {
      const dir = path.join(DATA_ROOT, "routines");
      const recent = fs
        .readdirSync(dir)
        .filter((f) => /^refuse-.*\.json$/.test(f))
        .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
        .sort((a, b) => b.m - a.m)[0];
      if (recent && recent.m >= startedAt) {
        const j = JSON.parse(fs.readFileSync(path.join(dir, recent.f), "utf8"));
        refuseError = String((j && j.error) || "");
      }
    } catch (_) {
      /* 读不到 refuse 快照就只报 not_stored，不猜原因 */
    }
  }
  const reply = failed || !stored ? "" : assistantText.join("\n");
  broadcast("bitbot:routines-changed", { ok: true, room_id: roomId });
  return {
    ok: Boolean(stored),
    scheduled: Boolean(stored),
    reply,
    routine: stored || null,
    room_id: roomId,
    error: failed
      ? String((turn && turn.error) || "turn_failed")
      : stored
        ? null
        : refuseError || "not_stored",
  };
});

/* GP-158：群资料面板的「暂停 / 继续」。
 * 只把 Host 已有的 routine_pause / routine_resume 能力接到界面，不新建第二条
 * 改库路径：归属校验、存在性校验、真值回执都在 ffi.routineLifecycle 里做。
 * 成功才广播 routines-changed —— 失败时重绘只会把「已暂停」显示成没发生。 */
ipcMain.handle("bitbot:routines:lifecycle", async (_e, payload) => {
  const roomId = String((payload && payload.roomId) || "");
  const id = String((payload && payload.id) || "");
  const action = String((payload && payload.action) || "");
  try {
    const res = ffi.routineLifecycle({ roomId, id, action });
    if (res && res.ok) broadcast("bitbot:routines-changed", { ok: true, room_id: roomId });
    return res;
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), room_id: roomId };
  }
});

ipcMain.handle("bitbot:computer:state", async () => {
  try {
    return { ok: true, computer: surface.loadComputer() };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), computer: null };
  }
});

ipcMain.handle("bitbot:computer:frame", async (_e, opts) => {
  try {
    const botId = (opts && opts.bot_id) || "agent-bit";
    const comp = surface.loadComputer();
    const screen = (comp.screens && comp.screens[botId]) || null;
    const framePath = screen && screen.frame_path ? screen.frame_path : null;
    if (!framePath || !fs.existsSync(framePath)) {
      return { ok: false, residual: screen && screen.residual ? screen.residual : "no_frame", frame_path: null, data_url: null };
    }
    const buf = fs.readFileSync(framePath);
    const b64 = buf.toString("base64");
    return { ok: true, frame_path: framePath, data_url: "data:image/png;base64," + b64, at: screen.updated_at || null };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), residual: "frame_error" };
  }
});

ipcMain.handle("bitbot:computer:takeover", async (_e, opts) => {
  try {
    const action = String((opts && opts.action) || "");
    if (action === "begin") return surface.beginTakeover(String(opts.bot_id || "agent-bit"), String(opts.reason || ""));
    if (action === "end") return surface.endTakeover();
    return { ok: false, error: "action must be begin|end" };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:usage:week", async () => {
  try {
    return { ok: true, usage: surface.weekView() };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:voice:ingest", async (_e, payload) => {
  // Wave G: store the real recording on Host disk; no STT in sandbox → transcript stays null (never faked).
  try {
    const b64 = String((payload && payload.wav_b64) || "");
    if (!b64) return { ok: false, error: "empty wav", residual: "empty_recording" };
    const dir = path.join(DATA_ROOT, "desktop", "voice");
    fs.mkdirSync(dir, { recursive: true });
    const wavPath = path.join(dir, "voice-" + Date.now().toString(36) + ".wav");
    fs.writeFileSync(wavPath, Buffer.from(b64, "base64"));
    return {
      ok: true,
      wav_path: wavPath,
      bytes: fs.statSync(wavPath).size,
      transcript: null,
      residual: "no_stt",
      pretend_transcript: false,
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), residual: "voice_error" };
  }
});

ipcMain.handle("bitbot:notify:turn", async (_e, payload) => {
  try {
    const p = payload || {};
    const botId = String(p.bot_id || "agent-bit");
    const wrap = surface.getSettings();
    const st = (wrap && wrap.settings) || wrap || {};
    const notifyOn = !st.notify ? true : st.notify[botId] !== false;
    const win = mainWindow;
    const focused = Boolean(win && !win.isDestroyed() && win.isFocused() && win.isVisible());
    // GP-80: focus-suppression + per-bot toggle (never notify when window is frontmost).
    if (!notifyOn || focused || !Notification.isSupported()) {
      return { ok: true, shown: false, reason: !notifyOn ? "bot_notify_off" : focused ? "window_focused" : "unsupported" };
    }
    const n = new Notification({ title: String(p.title || "Bit Bot"), body: String(p.body || "").slice(0, 200) });
    n.on("click", () => {
      if (win && !win.isDestroyed()) {
        win.show();
        win.focus();
      }
      broadcast("bitbot:focus-session", { session_id: p.session_id || null, bot_id: botId });
    });
    n.show();
    return { ok: true, shown: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), shown: false };
  }
});

ipcMain.handle("bitbot:badge:set", async (_e, n) => {
  try {
    const count = Number(n) || 0;
    const supported = app.setBadgeCount ? app.setBadgeCount(count) : false;
    return { ok: true, count, set: Boolean(supported), platform: process.platform };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});


ipcMain.handle("bitbot:autostart:get", async () => {
  const settings = app.getLoginItemSettings();
  return {
    ok: true,
    openAtLogin: Boolean(settings.openAtLogin),
    wasOpenedAtLogin: Boolean(settings.wasOpenedAtLogin),
    configured: AUTOSTART_ENABLED,
  };
});

ipcMain.handle("bitbot:autostart:set", async (_e, enabled) => {
  return applyLoginItem(Boolean(enabled));
});

ipcMain.handle("bitbot:daemon:status", async () => {
  const st = readDaemonStatus();
  return {
    ...st,
    child_pid: routineDaemonChild && !routineDaemonChild.killed
      ? routineDaemonChild.pid
      : null,
    /* 第 137 轮（G-07）：界面黄条只认这两个实时值，不拿 daemon-status.json 里
       可能过期的 daemon:true 唬人；GP-170 桌面兜底扫描也开着时任务照样按时跑，
       黄条只在「守护没起 + 桌面兜底也停了」才报。 */
    alive: routineDaemonAlive(),
    desktop_sweep: Boolean(desktopSweepTimer),
  };
});

ipcMain.handle("bitbot:daemon:ensure", async () => {
  const res = ensureRoutineDaemon({ manual: true });
  // 手动拉起 daemon 之后重新分工：daemon 在跑就不再让主进程定时器抢。
  syncWakeSource();
  return res;
});

ipcMain.handle("bitbot:llm:status", async () => {
  try {
    const cfg = ffi.resolveLlmConfig();
    return {
      ok: true,
      provider_id: cfg.provider_id,
      label: cfg.label,
      model: cfg.model,
      base_url: cfg.base_url,
      temperature: cfg.temperature,
      max_tokens: cfg.max_tokens || 0,
      key_configured: Boolean(cfg.key_configured),
      key_source: cfg.key_source,
      env_local_hint: app.isPackaged ? DESKTOP_ENV_LOCAL : "hosts/desktop/.env.local",
      pretend_ready: false,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      pretend_ready: false,
    };
  }
});

/**
 * 列出一家 provider 能聊的模型。
 * 为什么要这条 IPC：/v1/models 是每个 OpenAI 兼容端点都有的能力，但以前界面
 * 只有目录里那一个 model 字段 ⇒ 用户以为「就一个模型」。
 * force=true 是界面上的「刷新」，绕过 6 小时缓存。
 */
ipcMain.handle("bitbot:llm:models", async (_e, payload) => {
  const provider = String((payload && payload.provider) || "").trim();
  const force = Boolean(payload && payload.force);
  try {
    if (typeof ffi.llmProviderModels !== "function") {
      return { ok: false, provider_id: provider, models: [], residual: "host_too_old" };
    }
    return await ffi.llmProviderModels(provider, { force });
  } catch (err) {
    return {
      ok: false,
      provider_id: provider,
      models: [],
      residual: String((err && err.message) || err),
    };
  }
});

ipcMain.handle("bitbot:llm:catalog", async () => {
  try {
    if (typeof ffi.listLlmCatalog === "function") {
      return ffi.listLlmCatalog();
    }
    const cfg = ffi.resolveLlmConfig();
    return {
      ok: true,
      active: {
        provider_id: cfg.provider_id,
        label: cfg.label,
        model: cfg.model,
        key_configured: Boolean(cfg.key_configured),
      },
      providers: [],
      pretend_ready: false,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      pretend_ready: false,
    };
  }
});

/** 保存自定义 OpenAI 兼容端点到 providers.json（可出现在模型切换菜单）。 */
ipcMain.handle("bitbot:llm:upsertProvider", async (_e, payload) => {
  try {
    if (typeof ffi.upsertLlmProvider !== "function") {
      return { ok: false, error: "host_too_old" };
    }
    return ffi.upsertLlmProvider(payload || {});
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** 持久化 temperature / max_tokens 到 active.json。 */
ipcMain.handle("bitbot:llm:saveSampling", async (_e, payload) => {
  try {
    if (typeof ffi.saveLlmSampling !== "function") {
      return { ok: false, error: "host_too_old" };
    }
    return ffi.saveLlmSampling(payload || {});
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** 测连通：GET {base}/models（通用 OpenAI 兼容）。 */
ipcMain.handle("bitbot:llm:test", async (_e, payload) => {
  try {
    if (typeof ffi.testLlmConnection !== "function") {
      return { ok: false, error: "host_too_old" };
    }
    return await ffi.testLlmConnection(payload || {});
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** Honest CN channel live-gate status (钉钉/飞书/企微). Never pretends live. */

ipcMain.handle("bitbot:cn:status", async () => {
  const channels = buildCnChannels(process.env);
  const anyLive = channels.some((c) => c.live_ready);
  return {
    ok: true,
    desktop_first: true,
    // 安卓版已经存在（hosts/android/BitBotHost），「移动暂缓」不再是事实。
    mobile_deferred: false,
    mobile_ready: true,
    channels,
    any_live_ready: anyLive,
    inbound: cnInbound ? cnInbound.status() : { listening: false, residual: "not_started" },
    pretend_live: false,
    hint: anyLive
      ? "至少一条国内渠道 live 门控已开"
      : "国内渠道均为 draft — Settings→凭证 勾选 POST=1 并填写 webhook/token（开放配置，不写死）",
  };
});

ipcMain.handle("bitbot:cn:inbound:status", async () => {
  return cnInbound
    ? cnInbound.status()
    : { ok: false, listening: false, residual: "not_started" };
});

ipcMain.handle("bitbot:secrets:status", async () => {
  const keys = SECRET_STATUS_KEYS;

  const fields = {};
  for (const k of keys) {
    const m = maskSecret(process.env[k]);
    fields[k] = {
      present: m.present,
      masked: m.masked,
      // Non-secret toggles / urls may show value when short and non-key-like.
      // `_MODERATION` 必须回读：凭证页的复选框靠它回填；漏了就会从「未勾选」
      // 开始，用户只是填个 key 保存，就会把默认开启的审核门写成 0（GP-173）。
      value:
        /_POST$|_MODEL$|_BASE_URL$|_CHAT_ID$|_AGENT_ID$|_TOUSER$|_FILING$|_FEED_URL$|_PROVIDER$|_API_BASE$|_MODERATION$/.test(
          k,
        ) && !/_TOKEN$|_KEY$|_WEBHOOK$/.test(k)
          ? String(process.env[k] || "")
          : undefined,
    };
  }
  let llm = null;
  try {
    llm = ffi.resolveLlmConfig();
  } catch (_) {
    /* ignore */
  }
  return {
    ok: true,
    /* 装机后 .env.local 在 userData 下（GP-172）；这里曾经硬编码 dev 相对路径，
       导致界面上「配置文件位置」指向一个用户机器上根本不存在的路径（GP-173）。 */
    path: DESKTOP_ENV_LOCAL,
    fields,
    llm: llm
      ? {
          provider_id: llm.provider_id,
          model: llm.model,
          key_configured: Boolean(llm.key_configured),
        }
      : null,
    pretend_ready: false,
  };
});

ipcMain.handle("bitbot:secrets:set", async (_e, patch) => {
  try {
    const saved = upsertDesktopEnvLocal(patch || {});
    if (!saved.ok) return saved;
    /* 【2026-12-06】不要在这里整份重载 .env.local 覆盖 process.env。
       upsertDesktopEnvLocal 已经把**这一批键**精确写进 process.env 了；
       再 loadEnvLocalFiles({overwrite:true}) 等于把文件里**所有**键重新盖一遍 ——
       包括进程启动时被夹具/启动器显式给过的那些。实测后果：
       门禁把 provider 切到 qwen（自己的 key 在进程 env 里），一次 secrets.set
       之后进程 env 里的 QWEN key 被文件里用户那把真 key 盖掉 ⇒
       「/v1/models 用的是 qwen 的 key，/v1/chat/completions 用的是别人的 key」，
       切回 deepseek 时同理 ⇒ 设置页看着切了，请求还在用旧密钥。
       只应用这一批（下面 resolveLlmConfig 立刻就能看到）。 */
    let llm = null;
    try {
      llm = ffi.resolveLlmConfig();
    } catch (_) {
      /* ignore */
    }
    return {
      ...saved,
      llm: llm
        ? {
            provider_id: llm.provider_id,
            model: llm.model,
            key_configured: Boolean(llm.key_configured),
            key_source: llm.key_source,
          }
        : null,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      pretend_saved: false,
    };
  }
});

/**
 * GP-99/100/101/102 — §8.3 secure secret input.
 *
 * The renderer's secret card posts here; the value never travels through
 * `bitbot:turn`, is never added to a session, and never comes back. The reply
 * carries a handle + a `****last4` mask only.
 */
ipcMain.handle("bitbot:secrets:submit", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  try {
    const res = secretVault().submit(p);
    if (!res.ok) return res;
    // Optional env-key mirror: only for keys the Settings form already owns,
    // so a secret card can't smuggle an arbitrary env name into .env.local.
    if (p.env_key && ALLOWED_SECRET_KEYS.has(String(p.env_key))) {
      const saved = upsertDesktopEnvLocal({ [String(p.env_key)]: String(p.value || "") });
      /* 不再整份重载 .env.local 覆盖 process.env（见 bitbot:secrets:set 的说明）：
       upsertDesktopEnvLocal 已经把这一批键精确写进 process.env 了。 */
      res.env_local = saved && saved.ok ? saved.path : null;
      res.env_local_applied = Boolean(saved && saved.ok);
    } else if (p.env_key) {
      res.env_local = null;
      res.env_local_applied = false;
      res.env_local_note = "key not in the Settings allow-list; stored in the Host vault only";
    }
    // The transcript bubble renders `[REDACTED]`; the handle is what the kernel
    // and credential-fill path would receive.
    res.display = secretProtocol.REDACTED;
    res.value_echoed = false;
    res.message =
      "密钥已存入 Host vault（" +
      (res.masked || "****") +
      "）。对话与模型只会看到 " +
      secretProtocol.REDACTED +
      "。";
    return res;
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      value_echoed: false,
      pretend_saved: false,
    };
  }
});
ipcMain.handle("bitbot:secrets:vault", async () => {
  try {
    // R-A3-6h：把「密钥到底有没有离开磁盘」一并如实带出去。
    // 渲染端据此显示「已由系统钥匙串保护」或「仍以明文存放在本机」，
    // 不许在 Linux 无 keyring 的情况下假装安全。
    const st = secretVault().status();
    let storage = null;
    try {
      // 必须把同一个 protector 传进去，否则探针永远报 mode:"file" ——
      // 「界面说密钥还在磁盘上」而实际已经进了钥匙串，同样是撒谎，方向相反而已。
      storage = inspectKeyStorage({ root: REPO_ROOT, dataRoot: DATA_ROOT, protector: resolveVaultProtector() });
    } catch (_e) {
      storage = null;
    }
    return Object.assign({}, st, { key_storage: storage });
  } catch (err) {
    return { ok: false, entries: {}, error: String(err && err.message ? err.message : err) };
  }
});
ipcMain.handle("bitbot:secrets:remove", async (_e, name) => {
  try {
    return secretVault().remove(name);
  } catch (err) {
    return { ok: false, removed: false, error: String(err && err.message ? err.message : err) };
  }
});

/**
 * GP-106/107 — §8.5 Privacy Mode. Read-only: the real switch lives in the
 * account provider. We report what we can actually observe and say
 * "unavailable · managed by account" otherwise (never a fake "on").
 */
ipcMain.handle("bitbot:privacy:status", async () => {
  let account = {};
  try {
    const st = await runAccountEffect("account_status", "whoami");
    const payload = (st && st.payload) || {};
    account = payload.active || {};
    // The local profile has no provider-issued privacy claim, so nothing here
    // can mark the status verified; `privacy_verified` stays undefined.
  } catch (_) {
    account = {};
  }
  return computePrivacyStatus({ env: process.env, account });
});

/** Run honest acceptance gate script; never invents PASS. */
ipcMain.handle("bitbot:secrets:runGate", async () => {
  const script = path.join(REPO_ROOT, "scripts/prove_cn_product_acceptance.sh");
  return await new Promise((resolve) => {
    const child = spawn("bash", [script], {
      cwd: REPO_ROOT,
      env: process.env,
      timeout: 120000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    child.on("error", (err) => {
      resolve({
        ok: false,
        exit_code: -1,
        error: String(err && err.message ? err.message : err),
        pretend_pass: false,
      });
    });
    child.on("close", (code) => {
      resolve({
        ok: code === 0,
        exit_code: code,
        stdout: stdout.slice(0, 8000),
        stderr: stderr.slice(0, 2000),
        pretend_pass: false,
        script: "scripts/prove_cn_product_acceptance.sh",
      });
    });
  });
});

/* ===========================================================================
 * 微信公众号（G-32）：把「选题 → 稿 → 审 → 排版 → 发布 → 跟踪 → 复盘」
 * 做成产品里的一个真功能。渲染层只调用这里的动作，绝不自己拼请求、自己判成功：
 * 发布成不成功只认微信返回的 media_id / publish_id。
 * ======================================================================== */
const wxMpMod = require("../shared/wechat_mp");
const wxPipelineMod = require("../shared/wechat_pipeline");

function wxMpClient() {
  return wxMpMod.createWechatMp({ dataRoot: DATA_ROOT, env: process.env });
}
function wxPipeline() {
  return wxPipelineMod.createWechatPipeline({ dataRoot: DATA_ROOT, mp: wxMpClient() });
}
/** 密钥只回显后 4 位：界面上要能确认「填对了」，但不能把密钥送回渲染层。 */
function wxMask(v) {
  const s = String(v || "");
  if (!s) return "";
  return s.length <= 4 ? "••••" : "••••" + s.slice(-4);
}
function wxConfigView() {
  /* 凭证两条来源：环境变量 + 「连接应用」落盘（connections.json / connection-secrets.json）。
     只看 env 会让界面填过的号一直显示「未配置」——2026-12-05 真机就是这么卡住的。 */
  const r = wxMpMod.resolveCredentials(process.env, DATA_ROOT);
  return {
    appid: wxMask(r.appid),
    appid_set: Boolean(r.appid),
    secret_set: Boolean(r.secret),
    dry_run: /^(1|true|yes|on)$/i.test(String(process.env.BITBOT_WX_MP_DRY_RUN || "")),
    source: r.source,
  };
}

ipcMain.handle("bitbot:wx:status", async () => {
  const mp = wxMpClient();
  let caps = null;
  try {
    caps = await mp.capabilities();
  } catch (err) {
    caps = { level: "none", can_draft: false, can_publish: false, can_read_stats: false, hint: String(err && err.message ? err.message : err) };
  }
  return { ok: true, config: wxConfigView(), capabilities: caps, data_root: DATA_ROOT };
});

ipcMain.handle("bitbot:wx:save", async (_e, patch) => {
  const p = patch && typeof patch === "object" ? patch : {};
  const write = {};
  if (typeof p.appid === "string") write.BITBOT_WX_MP_APPID = p.appid.trim();
  if (typeof p.secret === "string" && p.secret.trim()) write.BITBOT_WX_MP_SECRET = p.secret.trim();
  if (typeof p.dry_run === "boolean") write.BITBOT_WX_MP_DRY_RUN = p.dry_run ? "1" : "0";
  if (!Object.keys(write).length) return { ok: true, saved: [], config: wxConfigView() };
  try {
    const saved = upsertDesktopEnvLocal(write);
    /* 不再整份重载 .env.local 覆盖 process.env（见 bitbot:secrets:set 的说明）：
       upsertDesktopEnvLocal 已经把这一批键精确写进 process.env 了。 */
    return { ok: Boolean(saved && saved.ok), saved: Object.keys(write), config: wxConfigView(), path: saved && saved.path };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err), config: wxConfigView() };
  }
});

ipcMain.handle("bitbot:wx:list", async () => {
  try {
    const pipe = wxPipeline();
    const { rendererSafeListRow } = require("../shared/wechat_human_board");
    const { isInDraftBoxForHuman } = require("../shared/wechat_draft_box");
    const board = typeof pipe.statusBoard === "function" ? pipe.statusBoard() : null;
    const byId = new Map((board && board.articles ? board.articles : []).map((r) => [r.id, r]));
    const articles = pipe.listArticles().map((a) => {
      let review = null;
      try {
        review = JSON.parse(fs.readFileSync(path.join(pipe.paths.articlesDir, a.id, "review.json"), "utf8"));
      } catch (_) { /* 没审过 */ }
      let pub = {};
      try {
        pub = JSON.parse(fs.readFileSync(path.join(pipe.paths.articlesDir, a.id, "publish.json"), "utf8"));
      } catch (_) { /* 没发过 */ }
      const human = byId.get(a.id) || (typeof pipe.describeArticle === "function" ? pipe.describeArticle(a) : null);
      return rendererSafeListRow({
        id: a.id,
        title: a.title,
        stage: a.stage,
        kind: a.kind,
        created_at: a.created_at,
        review_ok: review ? Boolean(review.ok) : null,
        blockers: review ? (review.blockers || []).length : 0,
        warns: review ? (review.warns || []).length : 0,
        has_html: fs.existsSync(path.join(pipe.paths.articlesDir, a.id, "article.html")),
        status: human ? human.status : "",
        detail: human ? human.detail : "",
        who: human ? human.who : "",
        you_do: human ? human.you_do : "",
        tone: human ? human.tone : "",
        in_draft_box: isInDraftBoxForHuman(pub),
        machine_ready: false,
      });
    });
    return {
      ok: true,
      articles,
      topics: pipe.rankTopics(),
      config: wxConfigView(),
      board: board
        ? {
            headline: board.headline,
            you_do: board.you_do,
            need_you: board.need_you,
            text: board.text,
            human_draft_box_count: board.human_draft_box_count,
            machine_ready_count: board.machine_ready_count,
            lanes: board.lanes,
          }
        : null,
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:wx:board", async () => {
  try {
    const pipe = wxPipeline();
    if (typeof pipe.statusBoard !== "function") {
      return { ok: false, error: "status_board_unavailable" };
    }
    return pipe.statusBoard();
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:wx:metrics", async (_e, payload) => {
  /* 阅读回填只在运行时里有一份实现（recordMetrics + 写 metrics.json）；
     运行时没起时如实回 unavailable，不在这里再写一遍盘 —— 两份实现必然分叉。 */
  return { ok: false, error: "runtime_unavailable", hint: "运行时没起，先在应用里重启运行时" };
});

ipcMain.handle("bitbot:wx:link", async (_e, payload) => {
  /* 人把「发出去的那条链接」粘过来：主进程去打开看一眼（渲染层没网），
     标题 + 正文样本两处都对得上，才把这篇记成已发并落 url。
     没验成一律如实回，不在这里替人断言「发了」。 */
  const p = payload && typeof payload === "object" ? payload : {};
  const id = String(p.id || "").trim();
  const text = String(p.text || "").trim();
  if (!id) return { ok: false, code: "no_article", hint: "缺稿件 id" };
  if (!text) return { ok: false, code: "no_url", hint: "先粘一条文章链接" };
  try {
    const link = require("../shared/wechat_link");
    const pipe = wxPipeline();
    const url = link.pickUrl(text);
    if (!url) return { ok: false, code: "no_url", hint: "没从这段话里看出链接（只认 mp.weixin.qq.com/s/…）" };
    const expect = pipe.linkExpect(id);
    const v = await link.verify(url, { expectSample: expect.sample });
    if (!v.ok) return Object.assign({ ok: false, id }, v);
    const titleSame = link.sameTitle(expect.title, v.title);
    const r = pipe.recordLink(id, {
      url: v.url,
      url_title: v.title,
      url_biz: v.biz,
      url_mid: v.mid,
      url_idx: v.idx,
      sample_found: v.sample_found,
      title_same: titleSame,
      at: v.at,
    });
    return Object.assign({}, r, {
      ok: Boolean(r && r.ok),
      local_title: expect.title,
      url_title: v.title,
      bytes: v.bytes,
      board: r && r.ok ? pipe.statusBoard() : null,
    });
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:wx:attest", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const id = String(p.id || "").trim();
  if (!id) return { ok: false, code: "no_article", hint: "缺稿件 id" };
  try {
    const pipe = wxPipeline();
    const r = pipe.attestPublished(id, { by: String(p.by || "human"), note: String(p.note || "") });
    return Object.assign({}, r, { board: r && r.ok ? pipe.statusBoard() : null });
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:wx:article", async (_e, id) => {
  try {
    const pipe = wxPipeline();
    const art = pipe.loadArticle(String(id || ""));
    const dir = path.join(pipe.paths.articlesDir, art.id);
    const readOr = (name) => {
      try { return fs.readFileSync(path.join(dir, name), "utf8"); } catch (_) { return ""; }
    };
    const readJsonOr = (name) => {
      try { return JSON.parse(readOr(name)); } catch (_) { return null; }
    };
    return {
      ok: true,
      article: art,
      draft: readOr("draft.md"),
      html: readOr("article.html"),
      path_html: path.join(dir, "article.html"),
      path_draft: path.join(dir, "draft.md"),
      review: readJsonOr("review.json"),
      meta: readJsonOr("meta.json") || {},
      metrics: readJsonOr("metrics.json") || { samples: [] },
      published: readJsonOr("publish.json") || {},
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle("bitbot:wx:run", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const action = String(p.action || "");
  const id = String(p.id || "");
  try {
    const pipe = wxPipeline();
    if (action === "topicAdd") {
      if (!String(p.title || "").trim()) return { ok: false, error: "标题不能为空" };
      return { ok: true, topic: pipe.addTopic({ title: String(p.title).trim(), kind: p.kind || "", evidence: p.evidence || "", heat: Number(p.heat) || 0 }) };
    }
    if (action === "importPlan") {
      const planFile = p.plan || path.join(REPO_ROOT || "", "docs/wechat-content/2026-12-content-plan.md");
      if (!fs.existsSync(planFile)) return { ok: false, error: "找不到排期文件：" + planFile };
      const md = fs.readFileSync(planFile, "utf8");
      const rows = String(md).split(/\r?\n/).filter((l) => /^\|\s*W\d/.test(l)).map((line) => {
        const cells = line.split("|").slice(1, -1).map((c) => c.trim());
        return { week: cells[0], date: cells[1], title: cells[2], kind: cells[3], evidence: cells[cells.length - 1] };
      }).filter((r) => r.title);
      const existing = new Set(pipe.rankTopics().map((t) => t.title));
      let added = 0;
      for (const r of rows) {
        if (existing.has(r.title)) continue;
        const evidence = /^https?:\/\/|^docs\/|^data\//.test(r.evidence || "") ? r.evidence : "";
        pipe.addTopic({ title: r.title, kind: r.kind || "", evidence, heat: 0, note: `${r.week} ${r.date}｜证据要求：${r.evidence}` });
        added += 1;
      }
      return { ok: true, rows: rows.length, added };
    }
    if (action === "new") {
      const art = pipe.newArticle({ title: p.title, kind: p.kind || "", topicId: p.topic_id || "" });
      return { ok: true, id: art.id };
    }
    if (!id) return { ok: false, error: "缺 id" };
    if (action === "draft") {
      pipe.saveDraft(id, String(p.markdown || ""));
      return { ok: true };
    }
    if (action === "review") {
      return { ok: true, review: pipe.reviewArticle(id) };
    }
    if (action === "design") {
      /* 与 CLI 同一条路：没图的稿自己出一张首图（publish_readiness 第一条就是「正文一张图都没有」）。
         有图则一张不动。 */
      const r = pipe.ensureLeadImage(id);
      return { ok: true, bytes: r.bytes, cover_generated: r.cover_generated === true, cover_error: r.cover_error || "" };
    }
    if (action === "publish") {
      return await pipe.publishDraft(id);
    }
    if (action === "live") {
      return await pipe.goLive(id, { confirm: p.confirm === true });
    }
    /* 人发完点一下的那条路：不调微信接口，只把「人确认已发」记进 publish.json 并进 track。
       未认证号 freepublish 恒 48001，群发只能人点；这一步代替「回终端跑 track」。 */
    if (action === "attest") {
      const r = pipe.attestPublished(id, { by: String(p.by || "human"), note: String(p.note || "") });
      return Object.assign({}, r, { board: r && r.ok ? pipe.statusBoard() : null });
    }
    if (action === "track") {
      /* 只写人真给的项：没给的不补 0（第 92 轮，D-067）。 */
      const metrics = { source: "manual" };
      for (const [key, raw] of [["read", p.read], ["share", p.share], ["comment", p.comment], ["new_followers", p.followers]]) {
        const n = Number(raw);
        if (raw !== undefined && raw !== null && raw !== "" && Number.isFinite(n) && n >= 0) metrics[key] = Math.round(n);
      }
      pipe.recordMetrics(id, metrics);
      return { ok: true, evaluate: pipe.evaluate(id) };
    }
    if (action === "report") {
      const r = pipe.weeklyReport({ from: p.from, to: p.to });
      const outDir = path.join(REPO_ROOT || "", "docs/wechat-content/06-analysis");
      try {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, `week-${String(p.from || "latest").replace(/-/g, "")}.md`), r.markdown);
      } catch (_) { /* 报告写不进 docs 也要把内容回给界面 */ }
      return { ok: true, report: r };
    }
    return { ok: false, error: "未知动作：" + action };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

/** Probe current LLM config with a tiny completion (real HTTP; no pretend). */
ipcMain.handle("bitbot:secrets:probeLlm", async () => {
  try {
    const results = await ffi.executeHostEffects(
      [{ kind: "llm_chat", command: "ping" }],
      { sessionId: "secrets-probe" },
    );
    const hit = (results || []).find((r) => r && r.kind === "llm_chat") || null;
    return {
      ok: Boolean(hit && hit.ok),
      pretend_probe: false,
      result: hit
        ? {
            ok: hit.ok,
            error: hit.error || "",
            stdout_prefix: String(hit.stdout || "").slice(0, 160),
            provider_id: hit.provider_id,
            model: hit.model,
          }
        : { ok: false, error: "no llm_chat result" },
    };
  } catch (err) {
    return {
      ok: false,
      pretend_probe: false,
      error: String(err && err.message ? err.message : err),
    };
  }
});

/**
 * Probe 钉钉/飞书/企微 live gates with real Host channel_send (no pretend).
 * Unarmed channels return honest residual — never invents live success.
 */
ipcMain.handle("bitbot:secrets:probeCnChannels", async () => {
  const probes = [
    {
      id: "dingtalk",
      post: "BITBOT_DINGTALK_POST",
      addr: "dingtalk:cid-probe",
      body: "Bit Bot 渠道试连 · 钉钉",
    },
    {
      id: "feishu",
      post: "BITBOT_FEISHU_POST",
      addr: `feishu:${String(process.env.BITBOT_FEISHU_CHAT_ID || "oc_probe").trim()}`,
      body: "Bit Bot 渠道试连 · 飞书",
    },
    {
      id: "wecom",
      post: "BITBOT_WECOM_POST",
      addr: `wecom:${String(process.env.BITBOT_WECOM_TOUSER || "BitBotProbe").trim()}`,
      body: "Bit Bot 渠道试连 · 企微",
    },
  ];
  const channels = [];
  for (const p of probes) {
    if (process.env[p.post] !== "1") {
      channels.push({
        connector: p.id,
        armed: false,
        live_ok: false,
        residual: `${p.post}!=1 — Settings→凭证 勾选 live`,
        pretend_live: false,
      });
      continue;
    }
    try {
      const results = await ffi.executeHostEffects(
        [{ kind: "channel_send", command: `${p.addr} :: ${p.body}` }],
        { sessionId: "cn-probe", approved: true },
      );
      const hit =
        (results || []).find((r) => r && r.kind === "channel_send") || null;
      const live =
        Boolean(hit && hit.ok) &&
        (hit.live_post === true ||
          (hit.mode && String(hit.mode).startsWith("live")));
      channels.push({
        connector: p.id,
        armed: true,
        live_ok: live,
        mode: hit && hit.mode,
        error: (hit && hit.error) || (!hit ? "no channel_send result" : ""),
        pretend_live: false,
      });
    } catch (err) {
      channels.push({
        connector: p.id,
        armed: true,
        live_ok: false,
        error: String(err && err.message ? err.message : err),
        pretend_live: false,
      });
    }
  }
  const anyLive = channels.some((c) => c.live_ok);
  return {
    ok: anyLive,
    pretend_probe: false,
    any_live: anyLive,
    channels,
    inbound: cnInbound ? cnInbound.status() : { listening: false },
  };
});

ipcMain.handle("bitbot:product:status", async () => {
  let llm = null;
  try {
    llm =
      typeof ffi.listLlmCatalog === "function"
        ? ffi.listLlmCatalog()
        : { active: ffi.resolveLlmConfig() };
  } catch (_) {
    llm = null;
  }
  const filingIcp = Boolean(String(process.env.BITBOT_ICP_FILING || "").trim());
  const filingAlgo = Boolean(
    String(process.env.BITBOT_ALGORITHM_FILING || "").trim(),
  );
  const moderation = process.env.BITBOT_CONTENT_MODERATION === "1";
  const otaFeed =
    Boolean(String(process.env.BITBOT_UPDATE_FEED_URL || "").trim()) ||
    (app.isPackaged && !IS_DEV_BUILD && hasBakedGithubFeed());
  return {
    ok: true,
    desktop_first: true,
    mobile_deferred: false,
    mobile_ready: true,
    llm: llm && llm.active ? llm.active : llm,
    filing: {
      icp: filingIcp,
      algorithm: filingAlgo,
      residual: !(filingIcp || filingAlgo),
    },
    content_moderation: { armed: moderation, residual: !moderation },
    ota: {
      feed_configured: otaFeed,
      updater_loaded: Boolean(autoUpdater),
      packaged: app.isPackaged,
      last_check: otaState.last_check,
      last_result: otaState.last_result,
      update_available: otaState.update_available,
      update_downloaded: otaState.update_downloaded,
      error: otaState.error,
      residual: !(otaFeed && autoUpdater && app.isPackaged),
    },
    pretend_complete: false,
  };
});

/** P4 auto-update — real electron-updater against BITBOT_UPDATE_FEED_URL; no pretend. */
ipcMain.handle("bitbot:ota:check", async () => {
  const feed = String(process.env.BITBOT_UPDATE_FEED_URL || "").trim();
  if (!autoUpdater) {
    otaState.error = "electron-updater not installed";
    persistOtaState();
    return {
      ok: false,
      residual: true,
      error: otaState.error,
      pretend_update: false,
    };
  }
  if (!app.isPackaged) {
    otaState.error = "OTA check only in packaged app (npm run dist)";
    persistOtaState();
    return {
      ok: false,
      residual: true,
      error: otaState.error,
      pretend_update: false,
      packaged: false,
    };
  }
  try {
    // Self-hosted override: explicit generic feed. Otherwise rely on the baked
    // github provider (GitHub Releases) — no env needed.
    if (feed) autoUpdater.setFeedURL({ provider: "generic", url: feed });
    autoUpdater.autoDownload = false;
    otaState.update_downloaded = false;
    otaState.last_check = new Date().toISOString();
    const result = await autoUpdater.checkForUpdates();
    const info = result && result.updateInfo ? result.updateInfo : null;
    otaState.last_result = info
      ? { version: info.version, path: info.path || null }
      : null;
    otaState.update_available = Boolean(info);
    otaState.error = null;
    persistOtaState();
    return {
      ok: true,
      residual: false,
      update_available: otaState.update_available,
      info: otaState.last_result,
      pretend_update: false,
    };
  } catch (err) {
    otaState.error = String(err && err.message ? err.message : err);
    persistOtaState();
    return {
      ok: false,
      residual: true,
      error: otaState.error,
      pretend_update: false,
    };
  }
});

/** GP-73: download + restart-to-update — only ever real (electron-updater). */
ipcMain.handle("bitbot:ota:download", async () => {
  if (!autoUpdater || !app.isPackaged || !otaState.update_available) {
    return { ok: false, residual: true, error: "no update to download", pretend_update: false };
  }
  try {
    await autoUpdater.downloadUpdate();
    return { ok: true, residual: false, downloading: true };
  } catch (err) {
    return { ok: false, residual: true, error: String(err && err.message ? err.message : err) };
  }
});
ipcMain.handle("bitbot:ota:restart", async () => {
  if (!autoUpdater || !otaState.update_downloaded) {
    return { ok: false, residual: true, error: "update not downloaded", pretend_update: false };
  }
  setImmediate(() => autoUpdater.quitAndInstall(false, true));
  return { ok: true, residual: false, restarting: true };
});

/**
 * GP-A2/A3 — Connect apps panel reads/toggles through the same Host raw
 * handlers the kernel effects use (single durable store, never a fake list).
 */
/**
 * GP-74 — Account panel reads/writes the LOCAL profile only (same shared-Host
 * path the kernel effects use; single durable store, never a fake identity).
 */
async function runAccountEffect(kind, command) {
  try {
    const results = await ffi.executeHostEffects(
      [{ kind, command }],
      { sessionId: "account-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === kind);
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return {
      ok: Boolean(hit && hit.ok),
      refused: Boolean(payload.refused),
      payload,
      error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
    };
  } catch (err) {
    return {
      ok: false,
      payload: {},
      error: String(err && err.message ? err.message : err),
    };
  }
}
ipcMain.handle("bitbot:account:status", async () =>
  runAccountEffect("account_status", "whoami"),
);
ipcMain.handle("bitbot:account:signIn", async (_e, label) =>
  runAccountEffect("account_sign_in", String(label || "").trim().replace(/ /g, "+")),
);
/* 「我的邮箱」:登记/改一个本地 profile 的收件地址。
   不走 effect —— 这是**用户自己填的地址**,不是模型产生的意图,
   让模型去产生"设置邮箱"这种 intent 反而多一条能被别人触发的路。 */
ipcMain.handle("bitbot:account:setEmail", async (_e, payload) => {
  try {
    const label = String((payload && payload.label) || "").trim();
    const email = String((payload && payload.email) || "").trim();
    return surface.accountSetEmail(label, email);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});
ipcMain.handle("bitbot:account:signOut", async () =>
  runAccountEffect("account_sign_out", "local"),
);
ipcMain.handle("bitbot:account:switch", async (_e, label) =>
  runAccountEffect("account_switch", String(label || "").trim().replace(/ /g, "+")),
);
/** GP-77: install/update state for the Updates tab (read-only shared-Host kind). */
ipcMain.handle("bitbot:app:updateStatus", async () => {
  try {
    const results = await ffi.executeHostEffects(
      [{ kind: "update_status", command: "install" }],
      { sessionId: "updates-tab" },
    );
    const hit = (results || []).find((r) => r && r.kind === "update_status");
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return { ok: Boolean(hit && hit.ok), payload, pretend_state: false };
  } catch (err) {
    return {
      ok: false,
      payload: {},
      error: String(err && err.message ? err.message : err),
      pretend_state: false,
    };
  }
});

ipcMain.handle("bitbot:plugins:list", async (_e, opts) => {
  try {
    const query = String((opts && opts.query) || "");
    const results = await ffi.executeHostEffects(
      [{ kind: "mcp_list_plugins", command: query ? "q=" + query : "q=" }],
      { sessionId: "plugins-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === "mcp_list_plugins");
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return {
      ok: Boolean(hit && hit.ok),
      plugins: Array.isArray(payload.plugins) ? payload.plugins : [],
      count: payload.count != null ? payload.count : null,
      query: payload.query || query || null,
      error: hit && !hit.ok ? hit.error || "host_failed" : undefined,
      pretend_listing: false,
    };
  } catch (err) {
    return {
      ok: false,
      plugins: [],
      error: String(err && err.message ? err.message : err),
      pretend_listing: false,
    };
  }
});
ipcMain.handle("bitbot:plugins:toolToggle", async (_e, opts) => {
  const ns = String((opts && opts.namespace) || "").trim();
  const tool = String((opts && opts.tool) || "").trim();
  const enabled = Boolean(opts && opts.enabled);
  if (!ns || !tool) return { ok: false, error: "namespace+tool required" };
  try {
    const results = await ffi.executeHostEffects(
      [{ kind: "mcp_tool_toggle", command: `${ns}|${tool}|${enabled ? "on" : "off"}` }],
      { sessionId: "plugins-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === "mcp_tool_toggle");
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return {
      ok: Boolean(hit && hit.ok),
      refused: Boolean(payload.refused),
      error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
      namespace: payload.namespace || ns,
      tool: payload.tool || tool,
      enabled: payload.enabled === undefined ? null : Boolean(payload.enabled),
      pretend_toggled: false,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      pretend_toggled: false,
    };
  }
});
/**
 * GP-A2: Add / Uninstall from the Connect apps panel. Same Host raw handlers
 * as the kernel InstallPlugin / UninstallPlugin effects (durable stores,
 * honest refusal for unknown ids; no transcript noise for menu clicks).
 */
ipcMain.handle("bitbot:plugins:op", async (_e, opts) => {
  const action = String((opts && opts.action) || "");
  const pluginId = String((opts && opts.plugin_id) || "").trim();
  if (!pluginId || (action !== "install" && action !== "uninstall")) {
    return { ok: false, error: "action must be install|uninstall with plugin_id" };
  }
  const kind = action === "install" ? "mcp_namespace" : "mcp_uninstall";
  try {
    const results = await ffi.executeHostEffects(
      [{ kind, command: pluginId }],
      { sessionId: "plugins-panel" },
    );
    const hit = (results || []).find((r) => r && r.kind === kind);
    let payload = {};
    try {
      payload = JSON.parse((hit && hit.stdout) || "{}");
    } catch {
      payload = {};
    }
    return {
      ok: Boolean(hit && hit.ok),
      refused: Boolean(payload.refused),
      error: payload.error || (hit && !hit.ok ? hit.error || "host_failed" : undefined),
      plugin_id: payload.plugin_id || pluginId,
      namespace: payload.namespace || null,
      status: payload.status || null,
      skills: Array.isArray(payload.skills) ? payload.skills : null,
      tools: Array.isArray(payload.tools) ? payload.tools : null,
      pretend_registered: false,
      pretend_uninstalled: false,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
    };
  }
});

/* 第 120 轮（走查 W-01）：本地桌面不连 runtime 时，需求台原来必然是死路——
   issue.* 只在 hosts/shared/runtime_server.js 里实现，而 standalone 桌面没有
   runtime，preload 的 runtime.call 直接回 runtime_not_configured。这里在同进程
   给渲染层一个本地兜底：spawn scripts/issue_loop.js，口径与 runtime_server 一致
   （不自己拼 GitHub 调用、不在这里重写「怎么判证据」）。 */
function issueDeskRunCli(argv, ms) {
  const script = path.join(
    REPO_ROOT && fs.existsSync(path.join(REPO_ROOT, "scripts", "issue_loop.js"))
      ? REPO_ROOT
      : path.resolve(__dirname, "..", ".."),
    "scripts",
    "issue_loop.js",
  );
  const repoCwd = path.dirname(path.dirname(script));
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^BITBOT_/.test(k)) env[k] = v;
  }
  /* Electron 主进程里 process.execPath 是 Electron 本体：不设这个开关，
     spawn 出去会当桌面 App 再起一遍（日志冲进 stdout，JSON 解析失败）。 */
  env.ELECTRON_RUN_AS_NODE = "1";
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      resolve({ code, out: out.trim(), err: err.trim() });
    };
    let child;
    try {
      child = spawn(process.execPath, [script].concat(argv), {
        cwd: repoCwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      err = String((e && e.message) || e);
      finish(1);
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch (e) { /* 已经退了 */ }
      err = err || ("timeout after " + (ms || 120000) + "ms");
      finish(1);
    }, ms || 120000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(timer); err = String((e && e.message) || e); finish(1); });
    child.on("close", (code) => { clearTimeout(timer); finish(code === null ? 1 : code); });
  });
}
ipcMain.handle("bitbot:issueDesk:call", async (_e, req) => {
  const method = String((req && req.method) || "");
  const args = Array.isArray(req && req.args) ? req.args : [];
  try {
    if (method === "issue.list") {
      const r = await issueDeskRunCli(["list", "--json"]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_list_failed", issues: [] };
      try {
        const data = JSON.parse(r.out || "{}");
        return { ok: true, issues: Array.isArray(data.issues) ? data.issues : [] };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), issues: [] };
      }
    }
    if (method === "issue.get") {
      const num = Number(args[0]);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await issueDeskRunCli(["view", String(num), "--json"]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_view_failed", issue: null };
      try {
        return { ok: true, issue: JSON.parse(r.out || "{}") };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), issue: null };
      }
    }
    if (method === "issue.open") {
      const t = String(args[0] || "").trim().slice(0, 120);
      const b = String(args[1] || "").trim().slice(0, 8000);
      if (!t) return { ok: false, error: "title_required" };
      if (b.length < 12) return { ok: false, error: "body_too_thin" };
      const r = await issueDeskRunCli(["open", "--title", t, "--body", b]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_open_failed" };
      const m = /\/issues\/(\d+)\s*$/.exec(r.out) || /\/issues\/(\d+)/.exec(r.out);
      const url = (r.out.split("\n").filter((x) => x.indexOf("/issues/") !== -1).pop() || "").trim();
      return { ok: true, number: m ? Number(m[1]) : 0, url };
    }
    if (method === "issue.claim") {
      const num = Number(args[0]);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await issueDeskRunCli(["drain", "--apply", "--issue", String(num), "--round", String(args[1] || "ui")], 180000);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_claim_failed" };
      return { ok: true, out: r.out };
    }
    if (method === "issue.close") {
      const num = Number(args[0]);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await issueDeskRunCli(["close", String(num), "--auto-evidence"], 900000);
      if (r.code === 2) {
        const line = (/(?:拒绝关单|证据没过)：([^\n]+)/.exec(r.out) || [])[1] || "";
        const codes = line.split(",").map((x) => x.trim()).filter(Boolean);
        return { ok: false, error: "evidence_rejected", codes, out: r.out };
      }
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_close_failed", out: r.out };
      return { ok: true, out: r.out };
    }
    if (method === "issue.patrol") {
      const r = await issueDeskRunCli(["drain", "--apply", "--round", String(args[0] || "ui")], 300000);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_patrol_failed" };
      return { ok: true, out: r.out };
    }
    if (method === "issue.nudge") {
      const num = Number(args[0]);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await issueDeskRunCli(["nudge", String(num), "--json"]);
      return r.code === 0 ? { ok: true, number: num } : { ok: false, error: r.err || r.out || "issue_nudge_failed" };
    }
    if (method === "issue.cancel") {
      const num = Number(args[0]);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await issueDeskRunCli(["cancel", String(num), "--json"]);
      return r.code === 0 ? { ok: true, number: num } : { ok: false, error: r.err || r.out || "issue_cancel_failed" };
    }
    return { ok: false, error: "unknown_method:" + method };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* GitHub 连接面：状态 / 仓库 / 提 issue + 自动建群。
 * 所有网络动作都走本机 `gh`，渲染层只拿到 login、repo 名和 issue URL。 */
ipcMain.handle("bitbot:github:status", async () => githubStatus());
ipcMain.handle("bitbot:github:repos", async (_e, opts) => githubRepos(opts));
ipcMain.handle("bitbot:github:createIssue", async (_e, payload) => githubCreateIssue(payload));
ipcMain.handle("bitbot:github:createPR", async (_e, payload) => githubCreatePR(payload));
ipcMain.handle("bitbot:rooms:create", async (_e, payload) => {
  try {
    const members = String((payload && payload.members) || "").trim();
    const title = String((payload && payload.title) || "").trim();
    const res = surface.roomCreate(members, title, payload && payload.origin);
    if (res && res.ok) broadcastRoomsChanged();
    return res;
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("bitbot:turn:cancel", async () => {
  // KP-02：停止要给回执。had_active_turn 如实说「这一下到底停没停到东西」——
  // 单会话回合看 releaseActiveTurnCancel 在不在，群回合看引擎里登记的取消 scope。
  // 两条都没有 = 根本没有在跑的回合，界面据此说「没有在执行的回合」而不是假成功。
  const hadSingle = typeof releaseActiveTurnCancel === "function";
  if (hadSingle) releaseActiveTurnCancel();
  let roomCancelled = 0;
  try {
    if (surface && typeof surface.cancelActiveRoomTurns === "function") {
      roomCancelled = surface.cancelActiveRoomTurns("user_stop");
    }
  } catch (_) { /* 取消通道本身不能抛 */ }
  return { ok: true, had_active_turn: hadSingle || roomCancelled > 0 };
});

ipcMain.handle("bitbot:turn", async (_event, text, opts = {}) => {
  // Optional per-turn Host env (e.g. BITBOT_SLACK_CLAIM) — restore after turn.
  const envPatch = (opts && opts.env && typeof opts.env === "object") ? opts.env : null;
  const prev = {};
  if (envPatch) {
    for (const [k, v] of Object.entries(envPatch)) {
      prev[k] = process.env[k];
      if (v === null || v === undefined || v === "") delete process.env[k];
      else process.env[k] = String(v);
    }
  }
  const sessionId =
    String((opts && opts.sessionId) || sessions.activeId() || "desktop-session");
  // 身份以会话为准：DM 会话标题已经写明是哪个 Bot，不能信任渲染层那份
  // 可能过期的 activeBotId（否则上下文槽位换人，模型就失忆）。
  const botId = turnBotIdForSession(sessionId, (opts && opts.botId) || "");
  // GP-98: the turn returns its real progress trail so the renderer (and tests)
  // can distinguish "ran and failed" from "never ran".
  const progressRows = [];
  // 计数与 finally 里的 -1 必须严格配对：中途抛错时若只有 -1 没有 +1，
  // 会把另一个还在跑的回合的停止按钮一起收掉（并发时表现为「按钮闪一下消失」）。
  let busyMarked = false;
  let approvalTurnId = "";
  try {
    broadcast("bitbot:llm-stream", {
      phase: "start",
      session_id: sessionId,
      user: String(text || "").slice(0, 200),
    });
    let releaseCancel = () => {};
    const cancelState = { requested: false };
    const cancelPromise = new Promise((resolve) => {
      releaseCancel = () => {
        if (cancelState.requested) return;
        cancelState.requested = true;
        resolve();
      };
    });
    releaseActiveTurnCancel = releaseCancel;
    // KP-02：同上 —— 回合在跑就要有地方按停止。配对在下面的 finally。
    setTurnActivity(1);
    busyMarked = true;
    const hostTurnId = "desktop-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
    approvalTurnId = hostTurnId;
    // KP-04：开始构造这一回合 → 起计时槽。enter_epoch_ms 由渲染层按回车的瞬间传来；
    // 首字与落库的时间戳分别在 setLlmStreamHandler 与下面的 finally 里补。
    activeTurnLatency = {
      turn_id: hostTurnId,
      session_id: sessionId,
      bot_id: botId,
      enter_epoch_ms: Number(opts && opts.enter_epoch_ms) || 0,
      composed_at_ms: Date.now(),
      first_token_at_ms: 0,
      // KP-08 尾账 #67：这半句只有被取消那一轮会被读，别的回合不写它。
      partial_text: "",
    };
    // A1-2：回合开始 → 落 turn_started（回合流事件，由手机端 SSE 直接消费）。
    try {
      turnEvents.emitTurnStarted(turnMirror, {
        sessionId,
        turnId: hostTurnId,
        initiator: sessionId + ":user:desktop",
      });
    } catch (_) { /* 回合事件绝不影响回合本身 */ }
    /* 第 138 轮（G-09）：助理包会话把 style/skills/routines + 诚实规则注入本轮提示；
       落库的仍是用户原文，不把系统前缀写进会话。 */
    let turnText = String(text || "");
    try {
      const gotSess = sessions.get(sessionId);
      const ameta = gotSess && gotSess.ok && gotSess.session && gotSess.session.assistant;
      if (ameta && ameta.id) {
        let pack = null;
        try {
          const packs = assistantPack.listPacks(DATA_ROOT);
          pack = (Array.isArray(packs) ? packs : []).find((x) => x && x.id === ameta.id) || null;
        } catch (_) { pack = null; }
        const prefix = buildAssistantTurnPrefix(ameta, pack);
        if (prefix) turnText = prefix + "\n\n[用户这轮说的]\n" + turnText;
      }
    } catch (_) { /* 前缀失败不拦回合 */ }
    let result;
    try {
      result = await runner.runTurn(turnText, {
      sessionId,
      machineId: resolveMachineId({ kind: "desktop" }),
      machineKind: "desktop",
      channel: "",
      turnId: hostTurnId,
      approved: !!(opts && opts.approved),
      cliApproved: false,
      requestApproval: (req) => resolveProductApproval(req, hostTurnId, { sessionId }),
      // Replica C4/C6: composer web-search toggle for this turn.
      search: !!(opts && opts.webSearch),
      // GP-30: which Bot owns this turn — the Host's per-Bot computer-use
      // lock keys on it (renderer sets activeBotId when a Bot chat is opened).
      botId: botId || undefined,
      // GP-14: Reply targets a specific message id; the kernel carries the id
      // and this resolver turns it into the quoted text for the provider call.
      replyTo: String((opts && opts.replyTo) || "").trim() || undefined,
      resolveReply: (id) => sessions.findMessage(id),
      // GP-96/97 (§5.7 实时进度): every real effect boundary streams here and is
      // broadcast to the renderer, so the transcript shows work-in-progress
      // while the turn is still running — not one dump at the end.
      onProgress: (ev) => {
        const row = Object.assign({}, ev, {
          session_id: String((ev && ev.session_id) || sessionId),
        });
        progressRows.push(row);
        broadcast("bitbot:turn-progress", row);
        // A1-2：进度行 → 落 progress（回合流事件，手机端 SSE 实时看见进度）。
        try {
          turnEvents.emitProgress(turnMirror, { sessionId, turnId: hostTurnId, row });
        } catch (_) { /* 回合事件绝不影响回合本身 */ }
      },
      // Kernel AgentLoop lines, forwarded as AgentStep. The renderer only
      // displays them. This handler does not call the model again.
      onLoop: (line) => {
        const step = projectAgentStep(line);
        if (!step) return;
        const row = Object.assign(
          { session_id: sessionId, at: Date.now() },
          step,
        );
        broadcast("bitbot:agent-loop", row);
        const tracePath = process.env.BITBOT_AGENT_LOOP_TRACE;
        if (tracePath) {
          try {
            fs.appendFileSync(tracePath, JSON.stringify(row) + "\n");
          } catch (_) {
            /* evidence file is optional */
          }
        }
      },
      isCancelled: () => cancelState.requested,
      cancelPromise,
      });
    } catch (err) {
      /* 第 140 轮（H-01）：超时/内核异常也要落库，用户的话和这一轮进度不能消失。 */
      /* 第 143 轮（I-03）：超时前是否真有一条审批在等用户确认，决定收尾说哪种人话。 */
      const awaitingApproval = Boolean(liveLoopApproval && liveLoopApproval.turnId === hostTurnId);
      if (awaitingApproval) {
        try { finishLiveLoopApproval("cancel"); } catch (_) { /* 清理审批卡 */ }
      }
      result = buildTurnFailureResult(err, progressRows, hostTurnId, { awaitingApproval });
    }
    /* 有些路径会 resolve 成 ok:false + kernel_timeout 而不是 throw；同样兜底。 */
    if (result && result.ok === false &&
        (!Array.isArray(result.messages) || !result.messages.length) &&
        /kernel_timeout|kernel_crashed|timed out/i.test(String(result.error || result.error_code || ""))) {
      const fb = buildTurnFailureResult(
        { message: result.error || result.error_code, error_code: result.error_code },
        progressRows,
        hostTurnId,
      );
      result = Object.assign({}, result, fb);
    }
    // Replica C6: surface real search sources on the final assistant line so the
    // renderer can draw citations; a missing key degrades honestly (a note).
    if (result && result.search) {
      const srch = result.search;
      if (srch.ok && Array.isArray(srch.sources) && srch.sources.length) {
        const arr = Array.isArray(result.messages) ? result.messages : [];
        for (let i = arr.length - 1; i >= 0; i--) {
          if (arr[i] && arr[i].role === "assistant") {
            arr[i] = Object.assign({}, arr[i], { sources: srch.sources });
            break;
          }
        }
      } else if (srch.error === "search_key_not_configured" && Array.isArray(result.messages)) {
        result.messages.push({
          role: "assistant",
          text: "联网搜索未启用：还没有配置搜索密钥（设置 → 模型与凭证 → 联网搜索 里填 Tavily/Brave key）。本轮按普通对话处理，没有假装查过。",
        });
      }
    }
    const rawText = String(text || "").trim();
    // GP-148 §1-J2：把 Host 的建房事实变成用户看得见的一句回执，并让侧栏立刻
    // 刷新。回执走的是 result.messages 这条既有通道（可选新增一条 assistant
    // 行），所以既进 transcript，也进 session 存储，渲染层不需要新契约。
    let roomReceipt = "";
    try {
      roomReceipt = groupChatReceiptText(result);
    } catch (_) {
      roomReceipt = "";
    }
    if (roomReceipt) {
      if (result && Array.isArray(result.messages)) {
        result.messages.push({ role: "assistant", text: roomReceipt });
      }      const touched = ((result && result.host_results) || [])
        .find((h) => h && h.kind === "group_chat");
      if (touched && touched.ok) {
        try {
          const st = surface.roomsStoreStatus();
          broadcast("bitbot:rooms-changed", st && st.ok ? { ok: true, rooms: st.rooms } : { ok: false, error: (st && st.error) || "rooms_unavailable" });
        } catch (_) {
          broadcast("bitbot:rooms-changed", { ok: false, error: "rooms_unavailable" });
        }
      }
    }
    // 多端在线回执：花名册挂在 dev-only 的工具轨上，普通用户看不见；而且
    // 「iOS/Android 到底连没连上」是用户问一句就该得到答案的事。这里只念 Host
    // 已经合并进 machines_list 回包里的证据（last_seen / presence_evidence）。
    let presenceReceipt = "";
    try {
      presenceReceipt = machinePresenceReceiptText(result);
    } catch (_) {
      presenceReceipt = "";
    }
    if (presenceReceipt && result && Array.isArray(result.messages)) {
      result.messages.push({ role: "assistant", text: presenceReceipt });
    }
    const skipSession =
      !!(opts && opts.skipSession) ||
      /^listmachines$/i.test(rawText) ||
      /^list machines$/i.test(rawText);
    const retryOf = !!(opts && opts.retryOf);
    let originalUserMsg = null;
    if (!skipSession && retryOf) {
      const gotRetry = sessions.get(sessionId);
      const retryMsgs = gotRetry && gotRetry.ok && gotRetry.session ? (gotRetry.session.messages || []) : [];
      for (let i = retryMsgs.length - 1; i >= 0; i--) {
        if (retryMsgs[i] && retryMsgs[i].role === "user") { originalUserMsg = retryMsgs[i]; break; }
      }
    }
    if (!skipSession) {
      const toStore = [];
      // GP-102: never persist the raw composer text if the kernel refused it as
      // a pasted credential — the kernel's user row is the redacted form.
      const kernelUser =
        result && Array.isArray(result.messages) && result.messages[0] &&
        result.messages[0].role === "user"
          ? String(result.messages[0].text || "")
          : "";
      const tokenRefused =
        result && result.ok === false && /token paste rejected/.test(String(result.error || ""));
      const userRow = {
        role: "user",
        text: tokenRefused && kernelUser ? kernelUser : String(text || ""),
      };
      /* KP-08 T3-04：渲染端在按下回车之前就铸好了这条消息的身份（cm-…），Host 采纳它
         当落库那一行的 id —— 对账从此是「字符串相等」，不再是「取末尾第 n 条」猜哪条
         是我发的。只认这一个形状；旧渲染端/别的调用方不给时照旧由 Host 生成。 */
      const clientMsgId = String((opts && opts.client_msg_id) || "").trim();
      /* BITBOT_ADOPT_CLIENT_ID=0：把「Host 采纳渲染端身份」这一半关掉（口径同 KP-07 的
         BITBOT_BROADCAST_DIFF 总闸）。产品默认开着；G-121 拿它跑真 app 的负向对照 ——
         关掉后落库那条的 id 和界面上这条对不上，界面必须判 unmatched（有 id ≠ 已送达），
         而不是把勾亮成绿的。 */
      const adoptClientId = String(process.env.BITBOT_ADOPT_CLIENT_ID || "1") !== "0";
      if (adoptClientId && /^cm-[0-9a-z]{16}$/.test(clientMsgId)) userRow.id = clientMsgId;
      // GP-14: persist which message this turn replied to (kernel-echoed id).
      if (result && result.reply_to) userRow.reply_to = String(result.reply_to);
      /* 第 144 轮（I-04）：重试是复跑同一轮，不把同一句用户话再落一行；原用户消息留在库里。 */
      if (!retryOf) toStore.push(userRow);
      /* KP-08 尾账 #67：被用户按停的这一轮，已经吐到屏上的半句不能凭空消失。
         内核交回的 assistant 文本是空串（增量的全文在 host_ffi 那一侧，取消抢跑赢了
         就把累积丢了），而 Host 是唯一还留着它的地方 —— 上面 latchTurnPartialIfStreaming
         扣下的那一段。填回 result.messages 以后，落库、stored_ids、渲染端重画三条路
         自动走同一份文本：「停止」= 停在这半句之后，而不是顺手把这一轮的回答删掉。 */
      if (cancelState.requested === true) {
        const half = String((activeTurnLatency && activeTurnLatency.partial_text) || "").trim();
        const rows = Array.isArray(result && result.messages) ? result.messages : null;
        if (half && rows && !PRODUCT_DEBUG_RE.test(half)) {
          let target = null;
          for (const m of rows) {
            if (!m || m.role !== "assistant") continue;
            // 内核已交出非空文本时以它为准，这里绝不覆盖成真话的一半。
            if (String(m.text || "").trim()) { target = null; break; }
            if (!target) target = m;
          }
          if (!target) {
            target = { role: "assistant", text: "" };
            rows.push(target);
          }
          target.text = half;
          if (result && typeof result === "object") result.cancelled_partial = 1;
        }
      }
      if (result && Array.isArray(result.messages)) {
        const withheld = [];
        for (const m of result.messages) {
          if (m && m.role === "assistant" && m.text) {
            // GP-148 §1-J4：调试口径不写进用户历史，但原文留在 debug_messages，
            // 不假装它没发生。
            if (PRODUCT_DEBUG_RE.test(String(m.text))) {
              withheld.push(String(m.text));
              continue;
            }
            const row = { role: "assistant", text: m.text };
            /* 第 140 轮（H-01）：失败轮的白话收尾 + 折叠技术详情 + 已完成步骤也落库，
               刷新/重启后仍能看见，不只剩一句“没跑完”。 */
            if (m.error_code) row.error_code = String(m.error_code).slice(0, 60);
            if (m.technical_detail) row.technical_detail = String(m.technical_detail).slice(0, 1200);
            if (m.retryable === true) row.retryable = true;
            if (m.host_notice === true) row.host_notice = true;
            if (Array.isArray(m.progress_steps) && m.progress_steps.length) {
              row.progress_steps = m.progress_steps.slice(0, 24).map((st) => ({
                index: Number(st && st.index) || 0,
                category: String((st && st.category) || "").slice(0, 40),
                label_key: String((st && st.label_key) || "").slice(0, 40),
                ok: !st || st.ok !== false,
                awaiting: String((st && st.awaiting) || "").slice(0, 40),
                error: String((st && st.error) || "").slice(0, 120),
              }));
            }
            toStore.push(row);
          }
        }
        if (withheld.length && result && typeof result === "object") {
          result.debug_messages = withheld;
        }
      }
      /* M52b：这一轮真正落盘的产物挂到**最后一条 assistant 行**上。
         为什么挂在消息行而不是单开一张索引：产物属于「那一轮」，而一轮在库里就是
         那几行；挂在行上，读历史时天然按时间顺序还原，删除那条消息也一起消失
         （这正是用户对「删掉这条回复」的预期）。 */
      {
        const picked = collectTurnArtifacts(result && result.host_results);
        if (picked.artifacts.length) {
          for (let i = toStore.length - 1; i >= 0; i--) {
            if (toStore[i] && toStore[i].role === "assistant") {
              toStore[i].artifacts = picked.artifacts;
              break;
            }
          }
        }
        if (result && typeof result === "object") result.artifacts_skipped = picked.skipped;
      }
      /* 第 138 轮（G-09）：这一轮真实调用过什么（读文件/连接/命令）挂到最后一条
         assistant 行上；没有调用也明说 items:[]，界面据此展示「依据」。 */
      try {
        const ev = turnEvidenceFromResult(result);
        for (let i = toStore.length - 1; i >= 0; i--) {
          if (toStore[i] && toStore[i].role === "assistant") { toStore[i].evidence = ev; break; }
        }
      } catch (_) { /* 依据失败不拦落库 */ }
      const appended = sessions.appendMessages(sessionId, toStore);
      // GP-14: Reply needs the *store* ids, so hand them back in the same order
      // the renderer draws bubbles (user bubble first, then assistant lines).
      if (appended && appended.ok && appended.session) {
        const rows = appended.session.messages || [];
        const ids = rows.slice(rows.length - toStore.length).map((r) => r.id);
        const retryUserMsgId = retryOf && originalUserMsg && originalUserMsg.id ? String(originalUserMsg.id) : "";
        result.stored_ids = retryOf
          ? { user: retryUserMsgId, assistant: ids }
          : { user: ids[0] || "", assistant: ids.slice(1) };
        /* KP-08 T3-04：乐观台账要的是「落库那条到底成了哪个 id」，不是「第几条」。
           渲染端铸的 id 被采纳时这里原样回同一条（对账相等 → 已送达）；被会话里
           已有的同 id 挡下时回的是 Host 另发的 id —— 界面据此判 unmatched，
           而不是把两条消息并成一条。 */
        result.echo_entry_id = retryUserMsgId || ids[0] || "";
      }
      broadcastSurface("sessions", sessions.list());
    }
    /* KP-08 尾账：「这一轮是被用户停下来的」必须是回执里的一件事实。
       内核取消时只说这轮没成功（ok:false），不说为什么没成功，渲染端只能把它当成
       「发送失败」画；码表里的 cancelled 因此一直是死码。这里补上来源，并让没有别的
       失败码时就用 cancelled —— 手机/桌面两侧读的是同一个闭集，不用新增口径。 */
    if (result && typeof result === "object") {
      result.cancelled = cancelState.requested === true;
      if (result.cancelled && !String(result.error_code || "").trim()) {
        result.error_code = "cancelled";
      }
    }
    if (result && typeof result === "object") result.progress = progressRows;
    // GP-117 (§2.1): a turn that belongs to a Bot is real activity, so the
    // sidebar can order Bots by when they were last used. Unknown ids are
    // ignored by the surface (it never invents a row).
    let botActivity = null;
    if (!skipSession) {
      const touchedId = botId || "agent-bit";
      try {
        botActivity = surface.touchBotActivity(touchedId);
        if (botActivity && botActivity.ok) {
          broadcastSurface("bots", surface.listViews());
        }
      } catch (_) {
        botActivity = { ok: false, error: "touch_failed" };
      }
    }
    if (result && typeof result === "object") result.bot_activity = botActivity;
    broadcast("bitbot:llm-stream", {
      phase: "end",
      session_id: sessionId,
      ok: Boolean(result && result.ok),
    });
    // A1-2：回合结束 → 落 turn_ended（回合流事件，手机端据此收尾）。
    try {
      turnEvents.emitTurnEnded(turnMirror, {
        sessionId,
        turnId: hostTurnId,
        status: result && result.ok ? "ok" : "error",
      });
    } catch (_) { /* 回合事件绝不影响回合本身 */ }
    return result;
  } finally {
    // KP-04：无论成功/失败/取消，这一回合的时间线到此为止 → 落 accepted_at_ms 并写一行。
    flushTurnLatency();
    finishLiveLoopApproval("deny");
    if (approvalTurnId) wechatTurnGrants.delete(approvalTurnId);
    releaseActiveTurnCancel = null;
    if (busyMarked) setTurnActivity(-1);
    if (envPatch) {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }
});

/** Replica C3: regenerate an assistant reply. Removes the old entry, re-runs the
 *  preceding user prompt through the same turn pipeline, and stores only the new
 *  assistant rows (so the user bubble is never duplicated). */
ipcMain.handle("bitbot:msg:regenerate", async (_e, payload) => {
  const p = payload || {};
  const sessionId = String(p.sessionId || sessions.activeId() || "").trim();
  const entryId = String(p.entryId || "").trim();
  if (!sessionId || !entryId) return { ok: false, error: "invalid_request" };
  const got = sessions.get(sessionId);
  if (!got || !got.ok || !got.session) return { ok: false, error: "session_not_found" };
  const msgs = Array.isArray(got.session.messages) ? got.session.messages : [];
  let idx = -1;
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i] && String(msgs[i].id) === entryId) { idx = i; break; }
  }
  if (idx < 0) return { ok: false, error: "message_not_found" };
  if (msgs[idx].role !== "assistant") return { ok: false, error: "not_assistant" };
  let prompt = "";
  for (let i = idx - 1; i >= 0; i--) {
    if (msgs[i] && msgs[i].role === "user") { prompt = String(msgs[i].text || ""); break; }
  }
  if (!prompt) return { ok: false, error: "no_prompt" };
  const rm = sessions.removeMessage(sessionId, entryId);
  if (rm && rm.ok === false) return { ok: false, error: rm.error || "remove_failed" };
  let regenPrompt = prompt;
  try {
    const ameta = got.session && got.session.assistant;
    if (ameta && ameta.id) {
      let pack = null;
      try { const packs = assistantPack.listPacks(DATA_ROOT); pack = (Array.isArray(packs) ? packs : []).find((x) => x && x.id === ameta.id) || null; } catch (_) {}
      const prefix = buildAssistantTurnPrefix(ameta, pack);
      if (prefix) regenPrompt = prefix + "\n\n[用户这轮说的]\n" + prompt;
    }
  } catch (_) {}
  const result = await runner.runTurn(regenPrompt, {
    sessionId,
    machineId: resolveMachineId({ kind: "desktop" }),
    machineKind: "desktop",
    channel: "",
    approved: false,
  });
  const toStore = [];
  if (result && Array.isArray(result.messages)) {
    for (const m of result.messages) {
      if (m && m.role === "assistant" && m.text && !PRODUCT_DEBUG_RE.test(String(m.text))) {
        toStore.push({ role: "assistant", text: m.text });
      }
    }
  }
  try {
    const ev = turnEvidenceFromResult(result);
    for (let i = toStore.length - 1; i >= 0; i--) {
      if (toStore[i] && toStore[i].role === "assistant") { toStore[i].evidence = ev; break; }
    }
  } catch (_) {}
  const appended = sessions.appendMessages(sessionId, toStore);
  let assistantIds = [];
  if (appended && appended.ok && appended.session) {
    const rows = appended.session.messages || [];
    assistantIds = rows.slice(rows.length - toStore.length).map((r) => r.id);
  }
  broadcastSurface("sessions", sessions.list());
  return {
    ok: Boolean(result && result.ok !== false),
    messages: toStore.map((r) => r.text),
    stored_ids: { assistant: assistantIds },
    error: result && result.ok === false ? String(result.error || "") : "",
  };
});

/** Grok Bot 真机有「删除这条消息」（Couldn't delete your message. Try again.）。
 *  store 早就具备 removeMessage（regenerate 内部会用），这里把「用户主动删」
 *  这条路口单独开出来：只删当前会话里那一条，不做级联，不碰其他会话。
 *  事件镜像会在同一次落盘里记 message_removed，历史可追。 */
ipcMain.handle("bitbot:msg:delete", async (_e, payload) => {
  const p = payload || {};
  const sessionId = String(p.sessionId || sessions.activeId() || "").trim();
  const entryId = String(p.entryId || "").trim();
  if (!sessionId || !entryId) return { ok: false, error: "invalid_request" };
  const got = sessions.get(sessionId);
  if (!got || !got.ok || !got.session) return { ok: false, error: "session_not_found" };
  const rm = sessions.removeMessage(sessionId, entryId);
  if (!rm || rm.ok === false) return { ok: false, error: (rm && rm.error) || "remove_failed" };
  broadcastSurface("sessions", sessions.list());
  return { ok: true, session_id: sessionId, removed: entryId };
});

/** CHARTER Delivery: read Host artifact under repo for inline Desktop preview. */

/* 产物读写住在共享层（hosts/shared/artifact_io.js）：桌面、运行时服务读的是
   同一份越界检查、同一份工位后缀回退、同一份 mime 判定。保存对话框留在壳里。 */
const artifactIo = createArtifactIo({ repoRoot: REPO_ROOT, dataRoot: DATA_ROOT });
const resolveWorkspaceArtifact = artifactIo.resolveWorkspaceArtifact;

ipcMain.handle("bitbot:readArtifact", async (_event, artifactPath) => artifactIo.readArtifact(artifactPath));

ipcMain.handle("bitbot:exportText", async (_event, filename, content, mime) =>
  artifactIo.exportText(filename, content, mime, String(process.env.BITBOT_SAVE_ARTIFACT_DIR || "").trim() || app.getPath("downloads")),
);

/** GP-91: Save file… — copy a repo artifact to a user-chosen path. */
ipcMain.handle("bitbot:saveArtifact", async (_event, artifactPath) => {
  const raw = String(artifactPath || "").trim();
  if (!raw) return { ok: false, error: "empty path" };
  let resolved;
  try {
    resolved = path.resolve(raw);
  } catch {
    return { ok: false, error: "invalid path" };
  }
  const roots = [path.resolve(REPO_ROOT), path.resolve(DATA_ROOT)].filter(Boolean);
  const inside = roots.some((r) => resolved === r || resolved.startsWith(r + path.sep));
  if (!inside) {
    return { ok: false, error: "path outside repo", pretend_saved: false };
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return { ok: false, error: "missing file", pretend_saved: false };
  }
  try {
    // Headless smoke override: real copy to a fixed dir (no modal dialog).
    const dirOverride = String(process.env.BITBOT_SAVE_ARTIFACT_DIR || "").trim();
    if (dirOverride) {
      fs.mkdirSync(dirOverride, { recursive: true });
      const dest = path.join(dirOverride, path.basename(resolved));
      fs.copyFileSync(resolved, dest);
      return {
        ok: true,
        saved_path: dest,
        bytes: fs.statSync(resolved).size,
        headless: true,
        pretend_saved: false,
      };
    }
    const win = BrowserWindow.getFocusedWindow() || mainWindow;
    const opts = {
      defaultPath: path.basename(resolved),
      properties: ["openFile", "createDirectory"],
    };
    const res = win
      ? await dialog.showSaveDialog(win, opts)
      : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) {
      return { ok: false, canceled: true, pretend_saved: false };
    }
    fs.copyFileSync(resolved, res.filePath);
    return {
      ok: true,
      saved_path: res.filePath,
      bytes: fs.statSync(resolved).size,
      pretend_saved: false,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
      pretend_saved: false,
    };
  }
});

/** CHARTER Delivery: open Host attachment with OS handler (pptx/ics/eml/…). */
/* 复制正文到剪贴板：正文只在主进程读、只在主进程写剪贴板，**不回渲染端**。
   这样既避开渲染端 clipboard 权限（Write permission denied），也不破坏
   runtime 只读面「不回整篇正文」的边界（那边只给 preview + sha1）。 */
ipcMain.handle("bitbot:copy-article-body", async (_event, articleId) => {
  const id = String(articleId || "").trim();
  if (!id) return { ok: false, error: "article_id_required" };
  try {
    const pipe = wxPipeline();
    const art = pipe.loadArticle(id);
    const dir = path.join(pipe.paths.articlesDir, art.id);
    const readOr = (name) => {
      try { return fs.readFileSync(path.join(dir, name), "utf8"); } catch (_) { return ""; }
    };
    const rawHtml = readOr("article.html");
    const text = readOr("draft.md");
    if (!rawHtml && !text) return { ok: false, error: "empty_article" };
    /* 第 90 轮：本机稿正文里的 `<img data-local="/abs/path">` 没有 src，粘进
       公众号编辑器就是一块空白 —— 人按条子照做，丢的是图，当场还看不出来。
       剪贴板里必须是「图已经跟着走」的那一版：本地图内联成 data URI。 */
    let html = rawHtml;
    let images = 0;
    let imagesMissing = [];
    if (rawHtml && /data-local=/.test(rawHtml)) {
      try {
        const inlined = require("../shared/wechat_handoff").inlineLocalImages(rawHtml);
        html = inlined.html;
        images = Number(inlined.count) || 0;
        imagesMissing = Array.isArray(inlined.missing) ? inlined.missing : [];
      } catch (_) {
        html = rawHtml;
      }
    }
    clipboard.write(text ? { text, html } : { html });
    return {
      ok: true,
      id: art.id,
      html_chars: html.length,
      text_chars: text.length,
      images,
      images_missing: imagesMissing.map((p) => path.basename(String(p))),
    };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* 首图缩略图：条子上要让人一眼认出「先发这一篇」到底是哪一篇。渲染层没有
   仓库路径，只能由主进程读 cards/cover-01.png 并回 data URL —— 只认这一张图，
   不开放任意路径读图。超过 4MB 就不回（条子不需要那么大的图）。 */
ipcMain.handle("bitbot:wx:cover", async (_event, articleId) => {
  const id = String(articleId || "").trim();
  if (!id) return { ok: false, error: "article_id_required" };
  try {
    const pipe = wxPipeline();
    const art = pipe.loadArticle(id);
    const file = path.join(pipe.paths.articlesDir, art.id, "cards", "cover-01.png");
    const buf = fs.readFileSync(file);
    if (!buf.length) return { ok: false, error: "empty_cover" };
    if (buf.length > 4 * 1024 * 1024) return { ok: false, error: "cover_too_large", bytes: buf.length };
    return {
      ok: true,
      id: art.id,
      bytes: buf.length,
      data_url: "data:image/png;base64," + buf.toString("base64"),
    };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* 富文本剪贴板：公众号编辑器要的是**带样式的正文**，navigator.clipboard.write
   在非用户手势（自动化/CDP）下会被拒（Write permission denied）。
   Electron 主进程的 clipboard.write 两种格式一起给，不受渲染端权限影响：
   粘进富文本用 html，粘进纯文本用 text。 */
ipcMain.handle("bitbot:clipboard-write-rich", async (_event, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const html = String(p.html || "");
  const text = String(p.text || "");
  if (!html && !text) return { ok: false, error: "nothing_to_copy" };
  try {
    clipboard.write(text ? { text, html } : { html });
    return { ok: true, html: html.length, text: text.length };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle("bitbot:openArtifact", async (_event, artifactPath) => {
  const raw = String(artifactPath || "").trim();
  if (!raw) return { ok: false, error: "empty path", pretend_open: false };
  let resolved;
  try {
    resolved = path.resolve(raw);
  } catch {
    return { ok: false, error: "invalid path", pretend_open: false };
  }
  const roots = [path.resolve(REPO_ROOT), path.resolve(DATA_ROOT)].filter(Boolean);
  const inside = roots.some((r) => resolved === r || resolved.startsWith(r + path.sep));
  if (!inside) {
    return { ok: false, error: "path outside repo", pretend_open: false };
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    const found = resolveWorkspaceArtifact(raw);
    if (!found) return { ok: false, error: "missing file", pretend_open: false };
    resolved = found;
  }
  const err = await shell.openPath(resolved);
  if (err) {
    return {
      ok: false,
      error: err,
      path: resolved,
      pretend_open: false,
    };
  }
  return {
    ok: true,
    path: resolved,
    bytes: fs.statSync(resolved).size,
    pretend_open: false,
  };
});

/* ---------- A3-7：中转的「配置 → 下发 → 登记」--------------------------- *
 * A3-6 把「有配置就下发」做完了，但配置从哪来、盒子怎么让中转知道自己在线，两件都空着：
 *  - R-A3-6d：`main.js` 从不传 `relayHandoff`，唯一来源是终端里 export 环境变量 ⇒
 *    普通用户双击打开桌面，配对回执里永远没有 `relay`，手机仍只在同一个 Wi-Fi 能用；
 *  - R-A3-6e：能 REGISTER 的只有门禁里的进程内 `registerBox()` ⇒ 四栏配好、中转活着，
 *    真发一条 CONNECT 也只会拿到 NOBOX（没有任何进程说过「这台盒子在线」）。
 * ------------------------------------------------------------------------ */

/** 现读一次配置并折成给手机的四栏；读不出来就 null（回执逐字节不变）。 */
function currentRelayHandoff() {
  try {
    const cfg = loadCurrentRelayConfig();
    // A3-16：地址自检没过的反向配置**不下发**。
    // 理由和 setup_public_relay.js 注释里那句一样：把一个手机连不上的地址
    // 写进配对回执，比干脆不给 relay 参数更糟 —— 手机会照着连、连不上，
    // 而桌面界面显示「已配置」，两边都以为没问题。
    // 丢掉 relay 段后手机退回同网配对（老行为），至少是同 Wi-Fi 能用的。
    const verdict = relayHostAudit.auditRelayHost({
      host: cfg ? cfg.host : "",
      port: cfg ? cfg.port : 0,
      mode: cfg ? cfg.mode : "reverse",
    });
    if (relayHostAudit.shouldRejectSave(verdict)) {
      if (relayHandoffAuditLogged !== verdict.code) {
        relayHandoffAuditLogged = verdict.code;
        console.warn("[relay-handoff] 已扣下不可用的中转地址：" + verdict.code + " · " + verdict.host);
      }
      return null;
    }
    return relayConfigMod.toHandoff(cfg);
  } catch (_e) {
    return null; // 配置读坏不该把配对拖死 —— 最坏就是这轮没有跨网参数
  }
}

let relayBox = null;
let relayBoxKey = null;
/* 失败日志收敛器：每次重建客户端时一起换掉，否则换了 relay 地址还沿用旧的
 * 连续失败签名，会把「新目标第一次失败」误判成「老目标第 N 次」而吞掉详报。 */
let relayBoxFailureLog = relayFailureCopy.createFailureLog({
  write: (line) => process.stderr.write(line + "\n"),
  repeatEvery: 10,
  reconnectMs: 2000, // 与 relay_box_client 的 reconnectMs 默认同源；改了要一起改
});

/* A3-12：复用桌面已有的 secret vault（GP-99~102，AES-256-GCM + 0600），
 * 把两把 relay token 从明文 relay.json 里挪出去。放在这里而不是文件头部的 require 区，
 * 是因为 vault 需要 REPO_ROOT（第 314 行才定义），而那些 require 在它之前。
 * 打包万一漏带 secret_vault.js ⇒ 降级为 null：旧明文格式照常可用，
 * 安全引用格式按「半套」处理（loadRelayConfigSecure 回 null），绝不编一个默认凭证。 */
let relayVault = null;
/**
 * 中转那一份 vault —— **也必须接钥匙串**（R-A3-6h 的另一半）。
 *
 * 之前这里是模块顶层直接 `createSecretVault(REPO_ROOT)`：没传 protector，
 * 于是 relay 的两把 token 用的还是明文 `vault.key`。桌面自己的密钥上了钥匙串、
 * 中转凭证没有，等于「锁了前门忘了后门」。
 *
 * 为什么改成惰性：protector 的 `available` 在构造时定死，顶层构造会拿到
 * 「永远不可用」的那一个 —— 和上面 secretVault() 是同一个理由。
 *
 * 打包万一漏带 secret_vault.js ⇒ 降级为 null：旧明文格式照常可用，
 * 安全引用格式按「半套」处理（loadRelayConfigSecure 回 null），绝不编一个默认凭证。
 */
function relayVaultNow() {
  if (relayVault) return relayVault;
  try {
    let secretVaultMod;
    try {
      secretVaultMod = require("./secret_vault");
    } catch (_e) {
      secretVaultMod = require("../desktop/secret_vault");
    }
    relayVault = secretVaultMod.createSecretVault(REPO_ROOT, {
      protector: resolveVaultProtector(),
    });
  } catch (_e) {
    relayVault = null;
  }
  return relayVault;
}

/** 统一的安全读口：三处调用点都走它，返回形状与 loadRelayConfig 完全一致。 */
function loadCurrentRelayConfig() {
  return relaySecretsMod.loadRelayConfigSecure({ repoRoot: REPO_ROOT, vault: relayVaultNow() });
}

/**
 * 让这台盒子在中转上「在线」。幂等：同一份配置 + 同一个端口重复调用不会多开一个心跳。
 * 没配置就**不启动**，并停掉旧的那个 —— 留一个「看起来在跑」的客户端比没有更坏。
 */
function syncRelayBoxRegistration(status) {
  const port = Number(status && status.port);
  const cfg = loadCurrentRelayConfig();
  if (!cfg || !Number.isInteger(port) || port <= 0) {
    if (relayBox) {
      relayBox.stop();
      relayBox = null;
      relayBoxKey = null;
    }
    return null;
  }
  const endpoint = cfg.endpoint || `127.0.0.1:${port}`;
  // A3-8：reverse 下最后一跳连的是**本机** cn_inbound，不是 relay 拨回来的那个地址。
  const localEndpoint = cfg.localEndpoint || `127.0.0.1:${port}`;
  const mode = cfg.mode || "dial";
  // mode / localEndpoint 变了必须重建客户端 —— 否则改完 relay.json 仍是旧拓扑在跑。
  const key = [cfg.host, cfg.port, cfg.boxId, endpoint, mode, localEndpoint].join("|");
  if (relayBox && relayBoxKey === key) return relayBox;
  if (relayBox) relayBox.stop();

  // 远端 relay + 缺省 endpoint：地址是 relay 拨不到的回环。**只在 dial 下有意义** ——
  // reverse 压根不拨这个地址，照打这条警告反而会把用户引去改一个无关字段。
  const loopbackHost = endpoint.startsWith("127.") || endpoint.startsWith("localhost:");
  const localRelay = cfg.host === "127.0.0.1" || cfg.host === "localhost" || cfg.host === "::1";
  if (mode === "dial" && loopbackHost && !localRelay) {
    process.stderr.write(
      `[relay-box] WARN 登记的 ${endpoint} 是回环地址，而 relay 在 ${cfg.host} —— ` +
        "除非 relay 与本机同宿主，否则拨不进来。公网 relay + NAT 后的桌面请在 relay.json 里写 \"mode\": \"reverse\"。\n",
    );
  }

  relayBoxFailureLog = relayFailureCopy.createFailureLog({
    write: (line) => process.stderr.write(line + "\n"),
    repeatEvery: 10,
    reconnectMs: 2000,
  });
  relayBox = relayBoxMod.createRelayBoxClient({
    host: cfg.connectHost || cfg.host, // A3-15：本机 relay 走 127.0.0.1；手机仍拿公网 host
    port: cfg.port,
    boxId: cfg.boxId,
    boxToken: cfg.boxToken,
    endpoint,
    mode: cfg.mode,
    localEndpoint,
    // §5⑫：以前这行是 `[relay-box] reverse failed: transport endpoint=127.0.0.1:18765`，
    // 每 2s 一条永不收敛，且把「只作展示、从不被连接」的 endpoint 摆成失败点 ——
    // 现场照着去 ping，会去查一个明明回 200 的端口。改为：
    //   ① 报真正被连接的目标（relay host:port）+ errno + 该查什么；
    //   ② 同类连续失败收敛成一行汇总，恢复时清账并报「已恢复」；
    //   ③ 绝不把凭证写进日志（detail 由客户端 scrub 过）。
    log: (reason, detail) => {
      relayBoxFailureLog.onFailure(reason, detail, {
        endpoint,
        endpointIsDisplayOnly: mode === "reverse",
      });
    },
    onRecovery: (info) => { relayBoxFailureLog.onRecover(info); },
  });
  relayBoxKey = key;
  relayBox.start();
  process.stdout.write(
    `[relay-box] ${mode} box=${cfg.boxId} -> ${cfg.host}:${cfg.port} endpoint=${endpoint}\n`,
  );
  // A3-15：本机实际连的地址可能与下发给手机的地址不同（例如配置写公网 IP、
  // 本机走回环直连）。不点破的话，现场会把启动行的 192.168.1.5 与失败行的
  // 127.0.0.1 当成「地址又对不上」，跑去改一个本来就对的字段。
  if (cfg.connectHost && cfg.connectHost !== cfg.host) {
    process.stdout.write(
      `[relay-box] 注：下发给手机的是 ${cfg.host}:${cfg.port}，本机实际连 ` +
        `${cfg.connectHost}:${cfg.port}（A3-15 连接地址与下发地址分离）；诊断里看到的是实际连接目标。\n`,
    );
  }
  return relayBox;
}

/* ---------- A3-11：配置热生效（部分关 R-A3-6h）--------------------------- *
 * A3-6 起，回执四栏就是**每次兑换现读**的（`relayHandoff: () => currentRelayHandoff()`），
 * 改完 relay.json 立刻能下发给手机；但「登记」只在入站启动 / 切局域网开关时发生。
 * 于是运行中改配置会出现「有四栏却 NOBOX」，用户只能重启 app —— A3-10 真机清单
 * §2.3 / §7 里那条「配置改完要重启桌面 app」的 workaround 就是这么来的。
 *
 * 这里挂一个轻量观察器：配置指纹一变，用同一份 started 重新调
 * `syncRelayBoxRegistration`。该函数本身幂等（key 相同直接返回），
 * 所以重复触发不会多开心跳 / 多开一条 BIND 长连接。
 * 逻辑放在 hosts/shared/relay/relay_config_watch.js，门禁能拿真 socket 直接跑；
 * 这里只做接线（A3-7 的教训：模块自己绿 ≠ 产品会用）。
 * ------------------------------------------------------------------------ */
let relayConfigWatch = null;
let relayConfigWatchStatus = null;

function startRelayConfigWatch(status) {
  // 切「允许手机连接」开关会重复进 ensureCnInbound：观察器只起一次，
  // 但 started 要刷新 —— 重启入站后端口可能变了。
  relayConfigWatchStatus = status;
  if (relayConfigWatch) return relayConfigWatch;
  relayConfigWatch = relayWatchMod.createRelayConfigWatch({
    load: () => loadCurrentRelayConfig(),
    intervalMs: Number(process.env.BITBOT_RELAY_CONFIG_POLL_MS || 2000),
    onChange: () => {
      try {
        syncRelayBoxRegistration(relayConfigWatchStatus);
        process.stdout.write("[relay-box] relay.json 变了 → 已按新配置重新登记\n");
      } catch (err) {
        process.stderr.write(
          `[relay-box] reload failed: ${err && err.message ? err.message : err}\n`,
        );
      }
    },
  });
  relayConfigWatch.start();
  return relayConfigWatch;
}

function stopRelayConfigWatch() {
  if (relayConfigWatch) {
    relayConfigWatch.stop();
    relayConfigWatch = null;
  }
}

function resolveCloudflaredBin() {
  const cands = [
    process.env.BITBOT_CLOUDFLARED,
    path.join(DATA_ROOT, "desktop", "tools", "cloudflared"),
    path.join(REPO_ROOT, "tools", "cloudflared"),
    "/opt/homebrew/bin/cloudflared",
    "/usr/local/bin/cloudflared",
    "cloudflared",
  ];
  for (const c of cands) {
    if (!c) continue;
    try {
      if (c === "cloudflared") return c;
      if (fs.existsSync(c)) return c;
    } catch (_) { /* next */ }
  }
  return "";
}

/** 桌面启动后保证固定域名隧道活着（没配置就安静跳过，不假装成功）。 */
function ensureMobileTunnel() {
  const cfg = path.join(DATA_ROOT, "desktop", "cloudflared", "config.yml");
  if (!fs.existsSync(cfg)) return { ok: false, skipped: true, error: "no_named_tunnel_config" };
  const outDir = path.join(DATA_ROOT, "routines", "webhooks", "cn-inbound");
  const pidfile = path.join(outDir, "tunnel.pid");
  const logfile = path.join(outDir, "tunnel.log");
  try {
    const oldPid = Number(fs.readFileSync(pidfile, "utf8")) || 0;
    if (oldPid) {
      try { process.kill(oldPid, 0); return { ok: true, existing: true, pid: oldPid }; }
      catch (_) { /* stale */ }
    }
  } catch (_) { /* no pidfile */ }
  const bin = resolveCloudflaredBin();
  if (!bin) return { ok: false, error: "cloudflared_not_found" };
  try {
    fs.mkdirSync(outDir, { recursive: true });
    const out = fs.openSync(logfile, "a");
    const child = spawn(bin, ["tunnel", "--config", cfg, "run", "bitbot-desktop"], {
      detached: true,
      stdio: ["ignore", out, out],
      env: { ...process.env, TUNNEL_LOGLEVEL: process.env.TUNNEL_LOGLEVEL || "info" },
    });
    child.unref();
    try { fs.closeSync(out); } catch (_) { /* child already holds fd */ }
    fs.writeFileSync(pidfile, String(child.pid));
    mobileTunnelChild = child;
    return { ok: true, pid: child.pid, existing: false };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function stopMobileTunnel() {
  if (!mobileTunnelChild) return;
  try { process.kill(mobileTunnelChild.pid, "SIGTERM"); } catch (_) { /* already gone */ }
  mobileTunnelChild = null;
}

/** 等端口被旧进程释放；返回 true 表示已空闲（或超时，交给 listen 再报错）。 */
function waitPortRelease(port, timeoutMs) {
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  return new Promise((resolve) => {
    const probe = () => {
      const sock = net.createConnection({ host: "127.0.0.1", port });
      let done = false;
      const finish = (occupied) => {
        if (done) return;
        done = true;
        try { sock.destroy(); } catch (_) {}
        if (!occupied) return resolve(true);
        if (Date.now() >= deadline) return resolve(false);
        setTimeout(probe, 250);
      };
      sock.once("connect", () => finish(true));
      sock.once("error", () => finish(false));
      setTimeout(() => finish(false), 400);
    };
    probe();
  });
}
async function ensureCnInbound() {
  /* 【P1 批 4 · §3.2.3】入站服务必须拿到**桌面这一份 surface**。
     为什么必须注入:_taskScopes / _activeRoomScopes 是 createProductSurface()
     **工厂内**的内存状态(在跑的任务表)—— 入站服务另建一个实例的话,
     手机点「刹停」命中的是另一张**空表** ⇒ 永远回 no_running_task,
     而桌面主进程那一轮还在跑(界面会说谎)。
     注入同一份实例 ⇒ HTTP 与 IPC 共用一张表 ⇒ 刹停真能停掉。
     没注入时入站服务仍回落 createProductSurfaceRef(box_main.js 那条路)。

     放在函数外而不是对象字面量里：门禁 TC-03 要在
     `createCnInboundServer({` 之后 400 字符内看到 `surface,`
     （判据是「surface 真被注进去了」，不是「注释写了多少字」）。 */
  if (process.env.BITBOT_CN_INBOUND === "0") {
    // 入站关了就没有可登记的端口 —— 顺手收掉心跳，别让中转上留一台永远拨不通的盒子。
    // A3-11：观察器也要停，否则入站关着它还在按旧 started 反复登记。
    stopRelayConfigWatch();
    if (relayBox) {
      relayBox.stop();
      relayBox = null;
      relayBoxKey = null;
    }
    return { ok: false, skipped: true, reason: "BITBOT_CN_INBOUND=0" };
  }
  if (!cnInbound) {
    // 上次用户打开过「允许手机连接」，重启之后还得算数（偏好只在这个文件里）。
    if (!process.env.BITBOT_BIND_LAN && readPairingPrefs().lan_enabled) {
      process.env.BITBOT_BIND_LAN = "1";
    }
    cnInbound = createCnInboundServer({
      repoRoot: REPO_ROOT,
      /* 设备登记表跟 DATA_ROOT 走（隔离门禁里别写回用户的真目录）。 */
      devicesPath: path.join(DATA_ROOT, "host", "devices.json"),
      /* 桌面这一份 surface（为什么必须注入：见上面 createCnInboundServer 那段注释）。 */
      surface,
      /* 远端回合要写进桌面同一条会话（手机看到的和侧栏看到的是同一份历史）。 */
      sessions,
      onSessionAppended: () => {
        try { broadcastSurface("sessions", sessions.list()); } catch (_) { /* 界面没就绪不影响回执 */ }
      },
      pairingManager: pairingCodeManager,
      onTurn: async (prompt, meta) => {
        const channel = (meta && meta.channel) || "in";
        const machineKind =
          (meta && meta.machine_kind) ||
          (channel === "android" || channel === "ios" ? channel : "desktop");
        const sessionId =
          (meta && meta.session_id) || `cn-${channel}`;
        const hostTurnId = "desktop-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
        // A1-2：手机/网页发起的回合 → 同样落 turn_started（回合流事件）。
        try {
          turnEvents.emitTurnStarted(turnMirror, {
            sessionId,
            turnId: hostTurnId,
            initiator: sessionId + ":user:" + (channel || "desktop"),
          });
        } catch (_) { /* 回合事件绝不影响回合本身 */ }
        broadcast("bitbot:llm-stream", {
          phase: "start",
          session_id: sessionId,
          user: String(prompt || "").slice(0, 200),
          channel,
          machine_kind: machineKind,
        });
        const result = await runner.runTurn(String(prompt || ""), {
          sessionId,
          // 手机工作区里选中的 Bot（若有）：只影响这一轮的会话/人格，
          // 机器身份仍来自设备凭证。
          botId: String((meta && meta.bot_id) || "").trim() || undefined,
          machineId: resolveMachineId({ kind: machineKind }),
          machineKind,
          channel: channel === "android" || channel === "ios" ? "" : channel,
          turnId: hostTurnId,
          approved: false,
          // A1-3（W2 收口）：手机发起的回合也要有进度。之前这里没传 onProgress，
          // 于是事件流只有 turn_started/turn_ended 两头 —— 手机上这几十秒是空屏，
          // 「手机看得见这一轮」这句话并不成立（RP-04 的红原文）。桌面的本地回合
          // 一直是传了的（上面 runTurn 的 GP-96/97 那段），所以这是**两条路径不对称**，
          // 不是设计选择。行为对齐本地回合：广播给渲染层 + 落 progress 事件。
          // 事件绝不影响回合本身 ⇒ 两处都包 try/catch 吞掉。
          onProgress: (ev) => {
            const row = Object.assign({}, ev, {
              session_id: String((ev && ev.session_id) || sessionId),
            });
            try {
              broadcast("bitbot:turn-progress", row);
            } catch (_) { /* 渲染层没就绪也不影响回合 */ }
            try {
              turnEvents.emitProgress(turnMirror, { sessionId, turnId: hostTurnId, row });
            } catch (_) { /* 回合事件绝不影响回合本身 */ }
          },
        });
        broadcast("bitbot:llm-stream", {
          phase: "end",
          session_id: sessionId,
          ok: Boolean(result && result.ok),
        });
        // A1-2：回合结束 → 落 turn_ended（手机端据此收尾）。
        try {
          turnEvents.emitTurnEnded(turnMirror, {
            sessionId,
            turnId: hostTurnId,
            status: result && result.ok ? "ok" : "error",
          });
        } catch (_) { /* 回合事件绝不影响回合本身 */ }
        return result;
      },
      // A1-2 接线片：把桌面进程手里的镜像读句柄喂给 A1-1 路由，让 SSE 流读得到
      // 真实事件库（之前这里没传 → 路由一直诚实 503）。关默认开关时 readHandle()
      // 返回 null，路由继续 503、零足迹。
      eventLog: turnMirror ? turnMirror.readHandle() : null,
      // A3-7（关 R-A3-6d）：兑换回执里的 relay 四栏从这里来。**每次兑换时现读**，
      // 用户改完 relay.json 不必重启就能下发；但**登记只在入站启动 / 切局域网开关时**
      // 发生（syncRelayBoxRegistration），运行中才写配置会得到「有四栏却 NOBOX」—— R-A3-6h。
      // 没配 / 半套一律 null，回执逐字节不变。
      relayHandoff: () => currentRelayHandoff(),
      /* 同一份 manager 实例：IPC 签发、HTTP /bind 消费，切局域网重建服务也不丢 token。 */
      channelBind: channelBindManager,
    });
  }
  /* 第 138 轮（G-08）：上次崩溃/强杀后旧进程可能还没放开 18765。先等端口释放，
     再带退避重试 listen，避免一启动就 EADDRINUSE 崩溃。 */
  const inboundPort = Number(process.env.BITBOT_CN_INBOUND_PORT || 18765);
  try { await waitPortRelease(inboundPort, 9000); } catch (_) {}
  let started = null;
  let lastListenErr = null;
  for (let attempt = 0; attempt < 12 && !started; attempt++) {
    try {
      started = await cnInbound.start();
    } catch (err) {
      lastListenErr = err;
      if (!/EADDRINUSE/i.test(String((err && err.code) || (err && err.message) || err))) break;
      process.stderr.write(`[desktop] cn-inbound port ${inboundPort} busy, retry ${attempt + 1}/12\n`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!started) throw lastListenErr || new Error("cn_inbound_start_failed");
  // A3-7（关 R-A3-6e）：入站真的起来了才知道端口 → 这时才拿得到能登记出去的 endpoint。
  // 登记失败只是后台状态（relay 没起、凭证不对），绝不把「手机连不上局域网」连坐。
  try {
    syncRelayBoxRegistration(started);
    // A3-11：四栏本来就是现读的，这里把「登记」也接成热生效 ——
    // 运行中改 relay.json 不再需要重启 app（部分关 R-A3-6h）。
    startRelayConfigWatch(started);
  } catch (err) {
    process.stderr.write(
      `[relay-box] setup failed: ${err && err.message ? err.message : err}\n`,
    );
  }
  return started;
}

/* ---------- 手机配对（移动版 · ADR 0008） -------------------------------- *
 * 手机要连的就是这台桌面大脑，但 /v1/turn 默认只绑 127.0.0.1；放开局域网以前
 * 只有翻 BITBOT_BIND_LAN 的人做得到 —— 界面上既看不见地址也拿不到令牌，于是
 * 「手机连桌面大脑」停在 README 里，而不是产品里。开关偏好落在
 * data/desktop/pairing.json：一个新增的本地文件，不动既有 store 契约。
 * ------------------------------------------------------------------------ */
function pairingPrefsFile() {
  /* 用 **DATA_ROOT**，不是 REPO_ROOT/data。
   * 打包/dev 下两者相同（REPO_ROOT = dirname(DATA_ROOT)），但**隔离门禁**里
   * DATA_ROOT = 隔离根、REPO_ROOT = 真 checkout ⇒ 写 REPO_ROOT/data 就等于
   * 往用户的真目录里写（实测：跑一扇截图门，用户的 data/desktop/pairing.json 被改写）。 */
  return path.join(DATA_ROOT, "desktop", "pairing.json");
}

function readPairingPrefs() {
  try {
    const raw = JSON.parse(fs.readFileSync(pairingPrefsFile(), "utf8"));
    return { lan_enabled: Boolean(raw && raw.lan_enabled === true) };
  } catch (_e) {
    return { lan_enabled: false };
  }
}

function writePairingPrefs(prefs) {
  try {
    const dir = path.dirname(pairingPrefsFile());
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      pairingPrefsFile(),
      JSON.stringify(
        {
          lan_enabled: Boolean(prefs && prefs.lan_enabled),
          at: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
    );
    return true;
  } catch (_e) {
    return false;
  }
}

// 手机入口的公网地址：固定域名启动脚本会把它写进 public-url.txt。
// 二维码优先用这个，而不是局域网 IP —— 手机在蜂窝下扫到 LAN 地址等于扫了个死码。
function readMobilePublicBase() {
  const candidates = [
    path.join(DATA_ROOT, "routines", "webhooks", "cn-inbound", "public-url.txt"),
    REPO_ROOT ? path.join(REPO_ROOT, "data", "routines", "webhooks", "cn-inbound", "public-url.txt") : "",
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const raw = fs.readFileSync(file, "utf8").trim().split("\n")[0].trim().replace(/\/+$/, "");
      if (!/^https?:\/\/[^\s/]+$/.test(raw)) continue;
      return raw;
    } catch (_e) { /* 没配公网入口就继续找下一个候选 */ }
  }
  return "";
}

// 配对地址该给哪一个：共享模块按网段 + 网卡命名排序（docker0 / 169.254 / 公网
// 地址不能顶在第一位，手机敲那些一定失败）。只做排序，不编地址。
let lanRank;
try {
  lanRank = require("./shared/lan_candidates");
} catch (_e) {
  lanRank = require("../shared/lan_candidates");
}

/** 这台机器上网卡里的 IPv4 —— 手机真的能敲到的排在最前。 */
function lanIPv4Addresses() {
  try {
    return lanRank.lanIPv4List(os.networkInterfaces() || {});
  } catch (_e) {
    /* 读不到网卡就老实说没有，不编地址 */
    return [];
  }
}

/** 带网卡名与范围的候选，界面用来如实标注「这个地址是从哪块网卡来的」。 */
function lanIPv4Candidates() {
  try {
    return lanRank.rankLanIPv4(os.networkInterfaces() || {});
  } catch (_e) {
    return [];
  }
}

function maskPairingToken(value) {
  const s = String(value || "");
  if (!s) return "";
  if (s.length <= 8) return "••••";
  return s.slice(0, 4) + "…" + s.slice(-4);
}

function turnTokenValue() {
  try {
    /* turn token 文件跟着 DATA_ROOT 走（隔离门禁里别读/写真目录）。 */
    return String(p0.resolveTurnToken(path.dirname(DATA_ROOT), process.env, {}).token || "");
  } catch (_e) {
    return "";
  }
}

function pairingState() {
  const st = cnInbound
    ? cnInbound.status()
    : { listening: false, host: "", port: 0, lan: false };
  const port = Number(st.port || 0);
  const listening = Boolean(st.listening);
  const lanOpen = listening && Boolean(st.lan || st.host === "0.0.0.0");
  const ips = lanOpen ? lanIPv4Addresses() : [];
  const detail = lanOpen ? lanIPv4Candidates() : [];
  // 手机「凭证」里要填的是配对地址（http://ip:port），/v1/turn 由手机端自己补
  // （hosts/android TurnBridge.turnEndpoint，有 JVM 单测钉住）。界面上把两者分开：
  // 普通用户看到的这一行不再带路径，开发态才给完整端点。
  const base = ips.length ? `http://${ips[0]}:${port}` : port ? `http://127.0.0.1:${port}` : "";
  // Pairing-v1: optional code fields (only present when a code is active).
  const codeStatus = pairingCodeManager.status();
  const publicBase = readMobilePublicBase();
  const result = {
    ok: true,
    listening,
    port,
    lan_enabled: readPairingPrefs().lan_enabled,
    lan_open: lanOpen,
    lan_ips: ips,
    lan_detail: detail,
    pair_base: base,
    /* 手机浏览器的「远程指挥页」：桌面弹窗里「浏览器打开」复制的是这一条。
       有固定公网入口就给它（否则公网手机打不开局域网地址），没有才退回 LAN。 */
    console_url: (publicBase || base) ? (publicBase || base) + "/m" : "",
    // 「复制配对链接」复制出去的东西必须真是一页能打开的纸（G-68）：
    // 裸 base_url 点开是 JSON 404，那不叫链接。可选字段，老客户端忽略即可。
    pair_page_url: base ? base + "/pair" : "",
    // 手机 App 扫码用：优先固定公网域名，没有公网入口才退回局域网地址。
    // 只在有有效配对码时给 —— 没有码的二维码是扫了也配不上的假入口。
    public_base: publicBase,
    app_pair_base: publicBase || base,
    app_pair_url:
      codeStatus.code_active && (publicBase || base)
        ? `bitbot://pair?v=1&u=${encodeURIComponent(publicBase || base)}&c=${codeStatus.code}`
        : "",
    pair_scope: detail.length ? String(detail[0].scope || "") : "",
    turn_urls: ips.map((ip) => `http://${ip}:${port}/v1/turn`),
    loopback_url: port ? `http://127.0.0.1:${port}/v1/turn` : "",
    loopback_base: port ? `http://127.0.0.1:${port}` : "",
    token_masked: maskPairingToken(turnTokenValue()),
    mobile_ready: true,
    pretend_paired: false,
  };
  // Only add code fields when active (spec: optional new fields).
  if (codeStatus.code_active) {
    result.pair_code = codeStatus.code;
    result.pair_code_expires_in_ms = codeStatus.expires_in_ms;
    result.pair_code_attempts_left = codeStatus.attempts_left;
  }
  return result;
}

ipcMain.handle("bitbot:pairing:state", async () => pairingState());

// A2-5 设备花名册：读 devices.json 成「桌面花名册 UI 要的那几列」，吊销走同一份文件。
// 路径必须与入站服务写 last_seen_at 的路径一致（REPO_ROOT/data/host/devices.json），
// 否则 UI 看到的「最近活跃」永远读不到鉴权落盘的时间。
/* 设备登记表跟 pairing.json 同理：跟着 DATA_ROOT 走，别在隔离门禁里写回真目录。 */
const devicesPath = path.join(DATA_ROOT, "host", "devices.json");

ipcMain.handle("bitbot:devices:list", async () => {
  try {
    return { ok: true, devices: deviceRoster.listRoster(devicesPath) };
  } catch (e) {
    return { ok: false, error: "devices_unreadable", detail: String((e && e.message) || e) };
  }
});

ipcMain.handle("bitbot:devices:revoke", async (_e, deviceId) => {
  try {
    const r = deviceRoster.revokeInRoster(devicesPath, deviceId);
    // 吊销后让入站服务热生效（A2-2 的 deviceStoreNow 有 TTL，这里直接清掉倒计时，
    // 让下一次请求立刻读到新表，不必等 ≤30s）。
    if (cnInbound && typeof cnInbound.refreshDeviceStore === "function") {
      try {
        cnInbound.refreshDeviceStore();
      } catch (_) {
        /* 热生效失败不致命，TTL 内仍会兜住 */
      }
    }
    return r;
  } catch (e) {
    return { ok: false, error: "devices_revoke_failed", detail: String((e && e.message) || e) };
  }
});

// Pairing-v1: issue or revoke a 6-digit pairing code (IPC, local only).
ipcMain.handle("bitbot:pairing:code", async (_e, payload) => {
  const action = String((payload && payload.action) || "").trim();
  if (action === "issue") {
    const r = pairingCodeManager.issue();
    return {
      ok: true,
      code: r.code,
      expires_in_ms: r.expires_in_ms,
      attempts_left: r.attempts_left,
    };
  }
  if (action === "revoke") {
    pairingCodeManager.revoke();
    return { ok: true, code: "" };
  }
  return { ok: false, error: "unknown_action" };
});

/** 令牌只在用户明确点「显示」时给出原文；默认状态里只有掩码。 */
ipcMain.handle("bitbot:pairing:token", async () => {
  const token = turnTokenValue();
  if (!token) return { ok: false, error: "token_unavailable" };
  return { ok: true, token, masked: maskPairingToken(token) };
});

/** 手机上手敲 64 位令牌不是「走通」，所以给一个复制入口。 */
ipcMain.handle("bitbot:pairing:copy", async (_e, what) => {
  const st = pairingState();
  const kind = String(what || "url");
  // 复制出去的就是「凭证」里那一栏要的东西：配对地址（http://ip:port）。
  // 路径由手机端自己补，用户多抄一段 /v1/turn 反而容易出错。
  // kind=page 是「移动端远程控制」弹窗那条主路：复制**配对链接**（点开是说明页），
  // 不是裸地址 —— 名字叫链接的东西点开必须是页面。
  let text;
  if (kind === "token") text = turnTokenValue();
  else if (kind === "page")
    text = st.pair_page_url || (st.pair_base || st.loopback_base || "") + (st.pair_base || st.loopback_base ? "/pair" : "");
  else text = st.pair_base || st.loopback_base || "";
  if (!text) return { ok: false, error: "nothing_to_copy" };
  try {
    clipboard.writeText(String(text));
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
  return { ok: true, kind, length: String(text).length };
});

/* ---------- A3-14：桌面中转设置面（部分关 R-A3-6h）---------------------- *
 * 三个 handler 都是薄壳：读写逻辑在 hosts/shared/relay/relay_settings.js，
 * 视图只回掩码，凭证绝不进渲染端。保存 / 关闭之后**主动**触发一次重新登记 ——
 * A3-11 的观察器最多 2s 也会发现变化，但用户点了「保存并生效」就该立刻生效。
 * ------------------------------------------------------------------------ */
ipcMain.handle("bitbot:relay:settings:get", async () => {
  return relaySettingsMod.readRelaySettings({ repoRoot: REPO_ROOT, vault: relayVaultNow() });
});

ipcMain.handle("bitbot:relay:settings:save", async (_e, patch) => {
  const r = relaySettingsMod.saveRelaySettings({
    repoRoot: REPO_ROOT, vault: relayVault, patch: patch || {},
  });
  if (r.ok) {
    try {
      syncRelayBoxRegistration(relayConfigWatchStatus);
    } catch (_) { /* 登记失败不该让保存看起来失败 */ }
  }
  return r;
});

ipcMain.handle("bitbot:relay:settings:disable", async () => {
  const r = relaySettingsMod.disableRelaySettings({ repoRoot: REPO_ROOT, vault: relayVaultNow() });
  try {
    syncRelayBoxRegistration(relayConfigWatchStatus);
  } catch (_) {}
  return r;
});

/**
 * A3-18：跨网配对串（关 R-A3-6a 的桌面侧）。
 *
 * 这是整个桌面**唯一**把 `client_token` 明文交出去的地方，所以刻意做成
 * 「用户点一次才生成」而不是随读视图一起返回：读视图那条路（get）永远只有掩码。
 * 不写日志、不进审计、不做缓存 —— 生成完就交给渲染端，进程里不留副本。
 */
ipcMain.handle("bitbot:relay:bootstrap", async () => {
  try {
    return relaySettingsMod.buildRelayBootstrap({ repoRoot: REPO_ROOT, vault: relayVaultNow() });
  } catch (err) {
    return {
      ok: false,
      reason: "build_failed",
      error: String((err && err.message) || err),
      bootstrap: "",
      summary: "",
    };
  }
});

/**
 * 允许 / 禁止局域网里的手机连进来。ADR 0008 默认 loopback；这里改的是同一个
 * 开关（BITBOT_BIND_LAN），并把入站监听重建一次 —— 端口、鉴权、路由都不变。
 */
/* ---------- 渠道「扫码关联」（机器人管理） ------------------------------ *
 * 钉钉 / 飞书 / 企微 的凭据原本只能在「连接应用」里逐栏粘。扫码要解决的是
 * **输入位置**：桌面出码 → 手机打开本机这一页填 → 桌面自动变「已关联」。
 * 不是去厂商换授权 —— 那几家没有这种公开能力，个人微信更没有机器人接口。
 *
 * 这个 manager 必须在模块级只建一次：切局域网开关会重建 cn_inbound 服务，
 * 已经签发出去的绑定码不能跟着服务一起失效。
 * ------------------------------------------------------------------------ */
const CHANNEL_ENABLE_KEY = {
  dingtalk: "BITBOT_DINGTALK_POST",
  feishu: "BITBOT_FEISHU_POST",
  wecom: "BITBOT_WECOM_POST",
};
/* 「已关联」的判据：这几把键真在磁盘/环境里。只认主键，可选键不算 —— 
 * 否则用户只填了个加签密钥，界面就说「已关联」，发出去才发现没有 Webhook。 */
const CHANNEL_MAIN_KEYS = {
  dingtalk: ["BITBOT_DINGTALK_WEBHOOK"],
  feishu: ["BITBOT_FEISHU_TOKEN", "BITBOT_FEISHU_CHAT_ID"],
  wecom: ["BITBOT_WECOM_TOKEN", "BITBOT_WECOM_AGENT_ID"],
};

function maskTail(v) {
  const s = String(v || "");
  if (!s) return "";
  if (s.length <= 8) return "****";
  return "****" + s.slice(-4);
}

const channelBindManager = createChannelBindManager({
  onBound: async ({ channel, patch }) => {
    const saved = upsertDesktopEnvLocal(patch || {});
    if (!saved || !saved.ok) return saved || { ok: false, error: "env_write_failed" };
    /* 有凭据就应该开着：配完却仍显示「未开启」是最常见的「为什么发不出去」。 */
    const enableKey = CHANNEL_ENABLE_KEY[channel];
    if (enableKey) upsertDesktopEnvLocal({ [enableKey]: "1" });
    /* 不再整份重载 .env.local 覆盖 process.env（见 bitbot:secrets:set 的说明）：
       upsertDesktopEnvLocal 已经把这一批键精确写进 process.env 了。 */
    try {
      broadcast("bitbot:channel-bound", { channel, keys: Object.keys(patch || {}) });
    } catch (_) {
      /* 渲染层没就绪不影响已写盘的事实 */
    }
    return { ok: true, path: saved.path || "" };
  },
});

function channelStatusList() {
  const out = [];
  for (const it of channelBindManager.channelsForUi()) {
    const mains = CHANNEL_MAIN_KEYS[it.id] || [];
    const present = mains.filter((k) => String(process.env[k] || "").trim());
    const enableKey = CHANNEL_ENABLE_KEY[it.id];
    out.push({
      id: it.id,
      name: it.name,
      name_i18n: it.name_i18n || "",
      short: it.short,
      short_i18n: it.short_i18n || "",
      bindable: it.bindable,
      note: it.note,
      reason: it.reason,
      reason_i18n: it.reason_i18n || "",
      path: it.path,
      field_count: it.field_count,
      bound: it.bindable ? mains.length > 0 && present.length === mains.length : false,
      enabled: enableKey ? String(process.env[enableKey] || "") === "1" : false,
      // 只回尾 4 位：界面要能回答「它到底在不在」，但不把凭据摊在屏幕上。
      masked: present.length && String(process.env[mains[0]] || "")
        ? maskTail(process.env[mains[0]])
        : "",
    });
  }
  return out;
}

ipcMain.handle("bitbot:channel:list", async () => ({ ok: true, channels: channelStatusList() }));

/**
 * 签发一个绑定码。局域网没放开时手机根本扫不到这个地址，
 * 所以默认**不偷偷**替用户改偏好：如实拒绝，由界面给一次明确的「开启并生成」。
 */
ipcMain.handle("bitbot:channel:begin-bind", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const channel = String(p.channel || "").trim();
  const st = pairingState();
  let autoEnabled = false;
  if (!st.lan_open) {
    if (p.allow_lan !== true) {
      return { ok: false, error: "lan_closed", state: st };
    }
    const on = await enableLanForPairing();
    if (!on.ok) return { ok: false, error: on.error || "lan_enable_failed", state: pairingState() };
    autoEnabled = true;
  }
  const fresh = pairingState();
  const begun = channelBindManager.begin(channel);
  if (!begun.ok) return { ok: false, error: begun.error, reason: begun.reason || "" };
  const base = fresh.pair_base || fresh.loopback_base || "";
  const url = base
    ? base + "/bind?t=" + encodeURIComponent(begun.token) + "&ch=" + encodeURIComponent(channel)
    : "";
  return {
    ok: true,
    channel,
    url,
    // 只给界面算倒计时，不回 token 本体之外的任何东西。
    expires_at: begun.expires_at,
    ttl_ms: begun.ttl_ms,
    field_count: (begun.fields || []).length,
    lan_auto_enabled: autoEnabled,
    base_is_loopback: /127\.0\.0\.1|localhost/.test(base),
  };
});

ipcMain.handle("bitbot:channel:set-enabled", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const channel = String(p.channel || "").trim();
  const key = CHANNEL_ENABLE_KEY[channel];
  if (!key) return { ok: false, error: "channel_unknown" };
  const saved = upsertDesktopEnvLocal({ [key]: p.enabled === false ? "0" : "1" });
  if (!saved || !saved.ok) return saved || { ok: false, error: "env_write_failed" };
  /* 不再整份重载 .env.local 覆盖 process.env（见 bitbot:secrets:set 的说明）：
       upsertDesktopEnvLocal 已经把这一批键精确写进 process.env 了。 */
  return { ok: true, channels: channelStatusList() };
});

ipcMain.handle("bitbot:channel:unbind", async (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const channel = String(p.channel || "").trim();
  const ch = channelBindManager.channels[channel];
  if (!ch) return { ok: false, error: "channel_unknown" };
  if (ch.bindable === false) return { ok: false, error: "channel_not_bindable" };
  /* 解除关联 = 把这几个键从 .env.local 删掉（upsert 传空串即删除），
   * 顺手把开关关掉，免得留一个「开着但没有凭据」的渠道。 */
  const clear = {};
  for (const f of ch.fields || []) clear[f.env] = "";
  const enableKey = CHANNEL_ENABLE_KEY[channel];
  if (enableKey) clear[enableKey] = "";
  const saved = upsertDesktopEnvLocal(clear);
  if (!saved || !saved.ok) return saved || { ok: false, error: "env_write_failed" };
  /* 不再整份重载 .env.local 覆盖 process.env（见 bitbot:secrets:set 的说明）：
       upsertDesktopEnvLocal 已经把这一批键精确写进 process.env 了。 */
  try {
    broadcast("bitbot:channel-bound", { channel, keys: [], unbound: true });
  } catch (_) {}
  return { ok: true, channels: channelStatusList() };
});

/** 把「开启局域网」抽成函数：IPC 与扫码关联的 allow_lan 路径共用同一套。 */
async function enableLanForPairing() {
  if (!writePairingPrefs({ lan_enabled: true })) {
    return { ok: false, error: "pairing_prefs_write_failed" };
  }
  process.env.BITBOT_BIND_LAN = "1";
  try {
    if (cnInbound) {
      await cnInbound.stop();
      cnInbound = null;
    }
    await ensureCnInbound();
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
  return { ok: true };
}

ipcMain.handle("bitbot:pairing:lan", async (_e, enabled) => {
  const next = Boolean(enabled);
  if (!next) {
    if (!writePairingPrefs({ lan_enabled: false })) {
      return { ok: false, error: "pairing_prefs_write_failed", ...pairingState() };
    }
    delete process.env.BITBOT_BIND_LAN;
    try {
      if (cnInbound) {
        await cnInbound.stop();
        cnInbound = null;
      }
      await ensureCnInbound();
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
        ...pairingState(),
      };
    }
    return { ok: true, ...pairingState() };
  }
  const r = await enableLanForPairing();
  if (!r.ok) return { ok: false, error: r.error, ...pairingState() };
  return { ok: true, ...pairingState() };
});


app.whenReady().then(async () => {
  // 第 138 轮（G-08）：先读上次退出状态，再写本次 running:true。
  initCrashRecovery();
  // GP-77: install state on disk for the shared Host `update_status` reader.
  persistAppInstallState();
  // 启动自检：把真实的 app 名字 / 版本 / 菜单语言打出来。macOS 菜单栏标题、
  // 关于面板、退出项都吃这几个值，出问题（显示 Electron / 37.x / 英文菜单）
  // 一眼可查。
  process.stdout.write(
    `[desktop] app="${app.getName()}" version=${PRODUCT_VERSION || app.getVersion()}`
    + ` bundle=${process.execPath.includes("/Electron.app/") ? "Electron.app(dev 兜底)" : "app bundle"}`
    + ` dev_build=${IS_DEV_BUILD}`
    + `\n`,
  );
  if (process.platform === "darwin" && app.dock) {
    try {
      app.dock.setIcon(path.join(__dirname, "build", "icon.png"));
    } catch (_) { /* keep the default if the bundled icon is unavailable */ }
  }
  /* T1-07 的代价实测出来的（本机 macOS，2026-11-12）：dev 态的常驻槽位是
     `moon run cmd/desktop_turn --target native` 起的，moon 判定目标不新鲜就先编译
     —— `moon build` 同一目标实测 3 个任务 59.7s（热缓存 0.09s）。这条成本原本整段
     落在用户发的第一条消息上：boot 门 GP-14 的 45s 往返窗因此红，证据面是「内核 0 条
     progress、provider stub 0 个请求、池里两个槽位都还在」，sample 抓到的是 clang 在
     编译。开应用就把空闲槽位起来，让编译和「看界面、打字」重叠；不常驻
     （BITBOT_KERNEL_RESIDENT=0）时 warmKernel 是空操作，打包态没有编译，也只是提前
     一次进程创建。 */
  try {
    const warmPid = runner.warmKernel();
    process.stdout.write(`[desktop] kernel_warm_pid=${warmPid || "none"}\n`);
  } catch (_) {
    /* 预热起不来不许挡住启动：第一条消息会按老路如实报错 */
  }
  if (process.env.BITBOT_DESKTOP_SMOKE_TURN !== undefined) {
    return runSmokeTurnAndExit();
  }
  // GP-70: persisted appearance wins over OS default at boot.
  try {
    const stBoot = surface.settingsGet();
    if (stBoot && stBoot.appearance) applyAppearance(String(stBoot.appearance));
  } catch (_) { /* keep OS default */ }
  // GP-A1 (revised): 完整产品菜单。应用名已在文件顶层 set 过（ready 前），
  // 这里只补 About 面板信息。补齐 关于 / 外观 / 设置 / 检查更新 / 窗口 / 帮助。
  // 版本号走 package.json（PRODUCT_VERSION），**不用** app.getVersion()：
  // 后者在 dev 下会随 app 路径变化，实测出现过 37.10.3（Electron 自己的版本）。
  try {
    app.setAboutPanelOptions({
      applicationName: PRODUCT_NAME,
      applicationVersion: PRODUCT_VERSION || app.getVersion(),
      version: PRODUCT_VERSION || app.getVersion(),
      copyright: `© ${new Date().getFullYear()} Bit Bot`,
      iconPath: path.join(__dirname, "build", "icon.png"),
    });
  } catch (_) { /* no-op */ }

  const openMain = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  };
  const newChat = () => {
    sessions.create("新对话");
    broadcastSurface("sessions", sessions.list());
    openMain();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("bitbot:menu-new-chat", {});
    }
  };
  const toggleSidebar = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("bitbot:menu-sidebar-toggle", {});
    }
  };
  // 外观：写入持久化设置并立即切换原生主题（nativeTheme.themeSource 是唯一真相）。
  const setAppearance = (mode) => {
    try { surface.patchSettings({ appearance: mode }); } catch (_) { /* ignore */ }
    applyAppearance(mode);
    try {
      broadcast("bitbot:settings-changed", { ok: true, settings: surface.getSettings() });
    } catch (_) { /* ignore */ }
  };
  // 设置面板由渲染端承载：主进程只发事件，渲染端订阅 "bitbot:menu-open-settings"。
  const openSettings = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("bitbot:menu-open-settings", {});
    }
  };
  const checkForUpdates = () => {
    try { autoUpdater.checkForUpdates(); }
    catch (err) {
      process.stderr.write(`[desktop] ota check failed: ${err && err.message ? err.message : err}\n`);
    }
  };

  // 菜单标签不写死：按 language 取（zh / en，对齐内核 AskLanguage 的 Zh/En）。
  // 语言变化时由渲染端经 "bitbot:menu-relocalize" 通知主进程重建。
  const MENU_I18N = {
    zh: {
      appName: "Bit Bot",
      about: "关于 Bit Bot",
      hide: "隐藏 Bit Bot",
      hideOthers: "隐藏其他",
      unhide: "全部显示",
      quit: "退出 Bit Bot",
      edit: "编辑",
      undo: "撤销", redo: "重做",
      cut: "剪切", copy: "复制", paste: "粘贴", pasteMatch: "粘贴并匹配样式", selectAll: "全选",
      window: "窗口",
      minimize: "最小化", zoom: "缩放", front: "全部置于前面", close: "关闭",
    },
    en: {
      appName: "Bit Bot",
      about: "About Bit Bot",
      hide: "Hide Bit Bot",
      hideOthers: "Hide Others",
      unhide: "Show All",
      quit: "Quit Bit Bot",
      edit: "Edit",
      undo: "Undo", redo: "Redo",
      cut: "Cut", copy: "Copy", paste: "Paste", pasteMatch: "Paste and Match Style", selectAll: "Select All",
      window: "Window",
      minimize: "Minimize", zoom: "Zoom", front: "Bring All to Front", close: "Close",
    },
  };
  // 菜单标签不写死：按 language 取（zh / en，对齐内核 AskLanguage 的 Zh/En）。
  //
  // 回落方向必须跟界面一致：渲染端 wavegLang 的初值是 "zh-CN"，settings 里没有
  // language 时界面就是中文。上一版这里回落 en，于是「中文界面 + 英文菜单栏」
  // （真机 screencapture：Bit Bot / Edit / View / Window / Help 挂在中文界面上方）。
  // 只有明确是 en* 才用英文，其余（缺值 / 未知值 / zh*）一律中文。
  const menuLangOf = (lang) => (/^\s*en/i.test(String(lang || "")) ? "en" : "zh");

  /* 第 117 轮（用户走查）：应用菜单只保留系统级必须的三组 ——
     应用（关于 / 隐藏 / 退出）、编辑（复制粘贴撤销，输入框依赖它）、窗口。
     新建对话 / 折叠侧栏 / 外观 / 设置 / 检查更新 / 视图 / 帮助 都已收进
     界面自己的入口；再在菜单栏重复一遍只会显得杂乱。
     注意：macOS 第一项标题由启动 bundle 的 CFBundleName 决定，
     因此必须用 scripts/start-desktop.sh（dev-app/Bit Bot.app）或打包版启动。 */
  const buildAppMenu = (lang) => {
    const t = MENU_I18N[menuLangOf(lang)] || MENU_I18N.zh;
    const appMenu = {
      label: t.appName,
      submenu: [
        { label: t.about, role: "about" },
        { type: "separator" },
        { label: t.hide, role: "hide" },
        { label: t.hideOthers, role: "hideOthers" },
        { label: t.unhide, role: "unhide" },
        { type: "separator" },
        { role: "quit", label: t.quit },
      ],
    };
    return Menu.buildFromTemplate([
      ...(process.platform === "darwin"
        ? [appMenu]
        : [{ label: t.appName, submenu: [{ label: t.about, role: "about" }, { type: "separator" }, { role: "quit", label: t.quit }] }]),
      /* 第 118 轮：编辑/窗口菜单不再用 Electron 默认 role 模板 ——
         默认 editMenu 会带出英文的 Substitutions / Speech / AutoFill，
         windowMenu 也是英文。这里只留中文的常用项。 */
      {
        label: t.edit,
        submenu: [
          { label: t.undo, role: "undo" },
          { label: t.redo, role: "redo" },
          { type: "separator" },
          { label: t.cut, role: "cut" },
          { label: t.copy, role: "copy" },
          { label: t.paste, role: "paste" },
          { label: t.pasteMatch, role: "pasteAndMatchStyle" },
          { label: t.selectAll, role: "selectAll" },
        ],
      },
      {
        label: t.window,
        submenu: [
          { label: t.minimize, role: "minimize" },
          { label: t.zoom, role: "zoom" },
          { type: "separator" },
          { label: t.front, role: "front" },
          { label: t.close, role: "close" },
        ],
      },
    ]);
  };

  let currentMenuLang = menuLangOf((() => {
    try { return (surface.getSettings() || {}).language; } catch (_) { return null; }
  })());
  relocalizeMenu = (lang) => {
    const next = menuLangOf(lang);
    if (next === currentMenuLang) return;
    currentMenuLang = next;
    Menu.setApplicationMenu(buildAppMenu(next));
  };
  Menu.setApplicationMenu(buildAppMenu(currentMenuLang));
  // 兼容旧路径：仍接受渲染端显式发来的 relocalize（同一个收口，幂等）。
  ipcMain.on("bitbot:menu-relocalize", (_e, lang) => {
    if (relocalizeMenu) relocalizeMenu(String(lang));
  });
  if (AUTOSTART_ENABLED) {
    const login = applyLoginItem(true);
    process.stdout.write(
      `[desktop] openAtLogin=${login.openAtLogin} ok=${login.ok}\n`,
    );
  }
  // 媒体权限必须在第一个窗口加载页面之前装好，否则首次 getUserMedia 就撞默认拒绝。
  installMediaPermissionPolicy();
  createWindow();
  if (process.env.BITBOT_BRIDGE === "1") {
    startBitBotBridge({
      dataRoot: DATA_ROOT,
      productVersion: PRODUCT_VERSION,
      getWindow: () => mainWindow,
      log: (line) => process.stdout.write(line + "\n"),
    }).then((bridge) => {
      process.stdout.write(`[bridge] ready file=${bridge.file} port=${bridge.port}\n`);
    }).catch((err) => {
      process.stderr.write(`[bridge] start_failed ${String((err && err.message) || err)}\n`);
    });
  }
  createTray();
  registerHotkey();
  const daemon = ensureRoutineDaemon();
  process.stdout.write(
    `[desktop] routine-daemon ok=${daemon.ok} pid=${daemon.pid || "n/a"} long_lived=${daemon.long_lived || false}\n`,
  );
  /* GP-170: 装了 App 的机器上没有 scripts/host_routine_daemon.sh（Windows 连
     /bin/bash 都没有）。daemon 起不来时由主进程自己扫，保证「开着电脑」本身就是
     唤醒源；daemon 真的在跑时让位，避免两个唤醒源争同一批到期任务。 */
  const wake = syncWakeSource();
  process.stdout.write(
    `[desktop] wake-source ${wake && wake.wake_source} interval_ms=${(wake && wake.interval_ms) || 0}\n`,
  );
  try {
    const inbound = await ensureCnInbound();
    process.stdout.write(
      `[desktop] cn-inbound listening=${inbound.listening} port=${inbound.port}\n`,
    );
    if (inbound.listening) {
      const mt = ensureMobileTunnel();
      process.stdout.write(
        `[desktop] mobile-tunnel ok=${mt.ok} pid=${mt.pid || "n/a"}` +
        `${mt.existing ? " existing=true" : ""}${mt.error ? ` error=${mt.error}` : ""}\n`,
      );
    }
  } catch (err) {
    process.stderr.write(
      `[desktop] cn-inbound failed: ${err && err.message ? err.message : err}\n`,
    );
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });
});

/* Cmd+Q / 应用菜单的 role:"quit" / Dock「退出」/ 系统关机，全都从这里进来。
 * 这一句晚于 createWindow 也没关系（before-quit 只在退出时触发），但必须在
 * 任何一次 quit 之前注册 —— 所以放在 app.whenReady 之后的顶层，而不是
 * createWindow 里面。 */
app.on("before-quit", () => {
  quitRequested = true;
  writeRunState({ running: false, pid: process.pid, stopped_at: new Date().toISOString() });
  // 手机公网入口跟着桌面一起收；下次启动由 ensureMobileTunnel 自动拉回来。
  // （不是本进程拉起的隧道（脚本常驻）不动，避免抢用户手上的进程。）
  stopMobileTunnel();
  // GP-170: 定时器先停，免得退出过程中还在起新回合。
  stopDesktopSweep();
  // 早点发 SIGTERM，给 daemon 收尾的时间；will-quit 里再兜底 SIGKILL。
  stopRoutineDaemon("SIGTERM");
  // 常驻内核同理：先请它自己收摊（关 stdin），will-quit 再兜底。
  stopResidentKernel();
  // A3-7：心跳是 setTimeout + unref 的，退出时本来也不会拖住进程；这里显式停一下，
  // 让「盒子下线」这件事发生在进程真的消失之前，而不是等中转自己发现拨不通。
  // A3-11：配置观察器也是常驻定时器，先停掉，免得退出过程中还在读配置、重登记。
  stopRelayConfigWatch();
  if (relayBox) {
    relayBox.stop();
    relayBox = null;
    relayBoxKey = null;
  }
});

app.on("will-quit", () => {
  // 兜底：即使 before-quit 没走到，退出时也不留下定时器。
  stopDesktopSweep();
  try {
    globalShortcut.unregisterAll();
  } catch (_) {
    /* ignore */
  }
  // 走到这里说明窗口已经真的关掉了。SIGTERM 若被 daemon 吃掉，
  // 这里补一记 SIGKILL —— 否则主进程一退，daemon 就成了孤儿进程，
  // 下一次启动时还会撞上「旧实例没清干净」。
  stopRoutineDaemon("SIGKILL");
  killResidentKernel();
  if (tray) {
    try {
      tray.destroy();
    } catch (_) {
      /* ignore */
    }
    tray = null;
  }
});

app.on("window-all-closed", () => {
  if (process.env.BITBOT_DESKTOP_SMOKE_TURN !== undefined) return;
  // 常驻托盘 + 全局热键是产品意图（Grok-style），所以「窗口关完」不等于退出。
  // 注意这只作用于「用户关窗」；quit 流程里 Electron 不会 emit 这个事件，
  // 所以它不会挡住 Cmd+Q。
});
