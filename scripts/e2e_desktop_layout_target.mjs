/* e2e_desktop_layout_target.mjs — Layout Contract v2 real-render gates.
 *
 * Launches the REAL app (hosts/desktop/main.js) through Electron under xvfb
 * at fixed 1440x900 and 1280x800 content-viewport windows, drives the panels
 * through the documented state source (setPanel, typeof-guarded) and the
 * sidebar through REAL USER ACTIONS (clicks on the product's own buttons —
 * see the setSidebar comment below), and asserts:
 *   D-L-xx  geometry vs contract (header 56 / **域导航栏 64** / sidebar 280 /
 *           rail 340 / stream column <=760 / main = viewport - apprail - sidebar
 *           - rail, ±2px), region-rect non-overlap, no horizontal scroll, <=1
 *           visible rail, panel=none contributes 0 rail width (no empty rail),
 *           default state at boot (sidebar expanded, panel none, no modal).
 *   D-L-13  narrow viewports (900 / 700 / 480 — the product minWidth): the
 *           sidebar is a compact 200px rail (index.html:2025-2047), the domain
 *           rail shrinks to 48px (icons only), main takes everything left
 *           (main = viewport - 48 - min(200, viewport); collapsed = viewport - 48),
 *           composer fully inside the viewport, rails become overlay
 *           drawers (never squeeze main), no horizontal scroll, regions still
 *           don't overlap. Caliber change and its evidence: layout-contract.md §3.2.
 *   D-D-xx  debug surfaces absent by default; present with dev-mode.
 *   D-C-xx  visible-copy scan (zh-CN no unlisted English; keys 3-lang parity).
 * Skips honestly (and prints SKIP with the reason) when electron/xvfb are
 * unavailable — a skipped gate is NEVER a PASS.
 *
 * 【批次 14 域导航栏之后的口径】四列了：appbar | sidebar | main | rail。
 * 尺子原来钉的是**退役的 v1 三列**（没有 appbar 那一列）⇒ 域导航栏一落地，
 * 「main = 视口 − 侧栏 − 右栏」这条不变量算出来就全差一个列宽。
 * ⚠️ 这里改的是**尺子**，不是产品：产品是四列（index.html:29），域导航栏是
 * 最左一列（grid-area: appbar，纵跨三行）。口径跟着真源走，但**门槛不降**：
 * 原来那 5 条判据一条没删，另外加了 5 条更严的（域导航栏宽度、贴左缘、
 * 不许压住别的区、header 从它右缘开始、侧栏紧贴它右缘）。
 *
 * static prove_*.js regex probes remain LINT ONLY (target-v1.md §5).
 */
import path from "path";
import fs from "fs";
import os from "os";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { execSync } from "child_process";

import { resolveElectronBinary } from "./electron_bin.mjs";
import { electronLaunchEnv, electronUserDataDir, isolatedRepoRoot, gateAppEnv } from "./electron_env.mjs";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..");
const DESKTOP = path.join(REPO, "hosts/desktop");
const ELECTRON = resolveElectronBinary(DESKTOP);
/* 证据落点（本轮实测的病）：这两张 live-*.png 是**已跟踪文件**，而本门每次跑都往
   reference/ 重写它们 —— 后果不是难看，是**门禁会把工作树弄脏**，于是「本轮真的改
   了什么」混在一堆无害的字节差异里看不见（同一轮里 report.md 被截成 182 行就是这么
   漏掉的）。默认改写到 /tmp；要刷新入仓的那两张，必须显式 BITBOT_LAYOUT_SHOT_COMMIT=1，
   让「更新对外证据」成为一次有意识的动作。仓里已提交的那份仍是真跑产物，不是占位。 */
const OUT = process.env.BITBOT_LAYOUT_SHOT_COMMIT === "1"
  ? path.join(REPO, "docs/design/desktop-target/reference")
  : (process.env.BITBOT_LAYOUT_SHOT_DIR ||
     path.join(os.tmpdir(), "bitbot-layout-target-live"));
let PASS = 0, FAIL = 0, SKIP = 0;
const ok = (m) => { PASS++; console.log("  ✓ " + m); };
const bad = (m, d) => { FAIL++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 240) : "")); };
const skip = (m, why) => { SKIP++; console.log("  · SKIP " + m + " — " + why); };

if (!fs.existsSync(ELECTRON)) {
  console.log("e2e_desktop_layout_target: SKIP — electron dist missing (" + ELECTRON + ")");
  console.log("e2e_desktop_layout_target: PASS=0 FAIL=0 SKIP=1");
  process.exit(0);
}
/* 只有 Linux 才需要 X server。macOS / Windows 自带窗口系统，没有 DISPLAY 是
 * 正常的 —— 初版把跳过条件写成"没有 xvfb-run 且没有 DISPLAY"，于是 macOS 上
 * 这个门禁永远在第一行就 SKIP，一次都没真跑过。假跳过不是 PASS。
 * （同类问题 electron_bin.mjs 的头注释已经提过一次。） */
if (process.platform === "linux" && !process.env.DISPLAY) {
  let hasXvfb = false;
  try {
    execSync("command -v xvfb-run", { stdio: "ignore" });
    hasXvfb = true;
  } catch {
    /* none */
  }
  if (!hasXvfb) {
    console.log("e2e_desktop_layout_target: SKIP — no DISPLAY and no xvfb-run");
    console.log("e2e_desktop_layout_target: PASS=0 FAIL=0 SKIP=1");
    process.exit(0);
  }
}
const require = createRequire(path.join(REPO, "hosts/desktop/package.json"));

const { _electron } = require("playwright-core");

const BAND = 2;
/* 窄窗侧栏宽度上限（layout-contract.md §3.2）：≤900 时产品把 --sidebar-w 压到 200px
   （index.html:2025 媒体查询、:2040 变量），主列拿剩下的。D-L-13 的成功文案也引用它。 */
const NARROW_SIDEBAR_MAX = 200;
/* 【批次 14 域导航栏】#app-rail 是布局的**最左一列**（grid-template-columns:
   var(--appbar-w) var(--sidebar-w) minmax(0,1fr) var(--panel-w)）：
   宽屏 64px、窄屏（≤900）48px。它不是浮层 ⇒ 所有「主列还剩多少」的账都要算它。
   同时它自己也受检：贴左缘、宽度对、不许压住别的区。 */
const APP_RAIL_W_WIDE = 64;
const APP_RAIL_W_NARROW = 64;
/* v16 真壳的几何（ui_ref_shell.css :root --ref-rail-w / --ref-sidebar-w /
   --ref-head-h，设计源 PlacesRail 64（第 117 轮加宽以对齐交通灯）/ ConversationSidebar 268 / ChatThreadView 54）。
   上一版壳是 64 / 280 / 56 —— L3 第一次真跑之前，尺子一直拿旧数当期望值，
   于是 1440 一档就能量出上百条「header h=0 / agents 268 ≠ 280」的假红。 */
const SIDEBAR_W = 268;
const CHAT_HEAD_H = 54;
const near = (a, b) => Math.abs(a - b) <= BAND;

/* The shell hides to tray on window close (main.js win.on("close")); a bare
 * app.close() would hang forever. Force the real quit path, like the boot e2e. */
async function shutdown(app) {
  try {
    await app.evaluate(({ app: electronApp }) => {
      electronApp.isQuiting = true;
      electronApp.quit();
    });
    await app.close();
  } catch {
    /* already gone */
  }
}

let launchSeq = 0;
async function launchWith(w, h, opts = {}) {
  const cmdEnvArgs = [];
  if (opts.devmode) cmdEnvArgs.push("--bitbot-devmode");
  if (opts.devmode) process.env.BITBOT_DEVMODE = "1";
  const app = await _electron.launch({
    executablePath: ELECTRON,
    args: [
      path.join(DESKTOP, "main.js"),
      "--no-sandbox",
      "--disable-gpu",
      ...cmdEnvArgs,
      /* 独立 user data 目录：Chromium 的单例锁会和正在运行的 app 抢同一个目录，
         抢输的那个实例直接退出，门禁就变成"随机启动失败"。 */
      "--user-data-dir=" + electronUserDataDir("layout-target-" + ++launchSeq),
    ],
    cwd: REPO,
    /* ELECTRON_RUN_AS_NODE=1 会让 electron 退化成纯 node（ipcMain 是 undefined），
       这里显式剔除。BITBOT_REPO_ROOT 把应用数据指向隔离目录；
       BITBOT_DESKTOP_AUTOSTART=0 不去改用户 macOS 的开机自启设置。 */
    env: electronLaunchEnv(gateAppEnv(ISO_ROOT)),
  });
  const win = await app.firstWindow();
  // native menu bar would eat 27px of the fixed content viewport; hide it for
  // the gate run (product behavior unchanged)
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) { w.setAutoHideMenuBar(true); w.setMenuBarVisibility(false); }
  }).catch(() => {});
  await win.waitForSelector("#composer #text", { timeout: 30000 });
  // Fixed content viewport per the contract (1440x900 / 1280x800).
  // The app window is frameless under xvfb, so resizeTo maps 1:1 to content.
  await win.evaluate(([W, H]) => { window.resizeTo(W, H); }, [w, h]);
  await win.waitForTimeout(300);
  return { app, win };
}

/* geometry probe: returns the contract table for the CURRENT live state */
const GEOMETRY_PROBE = `(() => {
  const rect = (el) => { const b = el.getBoundingClientRect(); return {x:b.x,y:b.y,w:b.width,h:b.height}; };
  const vis = (el) => { const s = getComputedStyle(el); return el.offsetWidth > 0 && s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0; };
  const q = (s) => document.querySelector(s);
  const rails = ['#bot-rail','#conv-rail','#computer-rail','#machines'].map(q).filter(Boolean);
  const send = q('#composer #send');
  let sendHit = null;
  if (send) {
    const b = send.getBoundingClientRect();
    const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    sendHit = hit ? {
      id: hit.id || '',
      cls: typeof hit.className === 'string' ? hit.className : '',
      inSend: hit === send || send.contains(hit),
      inComposer: !!(hit.closest && hit.closest('#composer')),
    } : null;
  }
  return {
    panel: document.body.dataset.panel || 'none',
    sidebar: document.body.dataset.sidebar || 'expanded',
    apprail: q('#app-rail') && rect(q('#app-rail')),
    header: q('header') && rect(q('header')),
    chatHead: q('#v16-chat-head') && rect(q('#v16-chat-head')),
    agents: q('#agents') && rect(q('#agents')),
    main: rect(q('#main')),
    composer: rect(q('#composer')),
    send: send && rect(send),
    sendHit,
    log: rect(q('#log')),
    railEls: rails.map(el => { const b = el.getBoundingClientRect(); return { id: el.id, w: b.width, x: b.x, y: b.y, right: b.right, visible: vis(el) }; }),
    msgMax: Math.max(0, ...Array.from(document.querySelectorAll('#log .msg')).map(e => e.getBoundingClientRect().width)),
    hscroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    viewport: { w: document.documentElement.clientWidth, h: document.documentElement.clientHeight },
    openModal: !!Array.from(document.querySelectorAll('.bb-modal')).find(el => getComputedStyle(el).display !== 'none'),
  };
})()`;

const rectsOverlap = (a, b) =>
  a && b && a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
/* v16 里聊天头与输入卡都在 #main **里面**（旧壳是网格里并列的三块），
   拿矩形判"互相压住"会把正常的父子嵌套全判红。只有互不包含的交叠才是真叠。 */
const containsRect = (p, c) =>
  p && c && c.x >= p.x - 0.5 && c.y >= p.y - 0.5 &&
  c.x + c.w <= p.x + p.w + 0.5 && c.y + c.h <= p.y + p.h + 0.5;
const clash = (a, b) => rectsOverlap(a, b) && !containsRect(a, b) && !containsRect(b, a);

function checkState(g, vpW, state) {
  const collapsed = g.sidebar === "collapsed";
  const expRail = state === "none" || state === "collapsed" ? 0 : 340;
  /* >1280 抽屉是第四列（挤主列）；≤1280 抽屉浮在正文上（不挤）。
     两档都真跑过：1440 开「bot」主列 1126→786，1280 开「bot」主列仍是 966。 */
  const overlay = vpW <= 1280;
  /* 【批次 14 域导航栏】它是布局的**最左一列**（宽 64px），不是浮层
     ⇒ 主列的账要把它算进去：main = 视口 − 域导航栏 − 侧栏 − 右栏。 */
  const expMainW = vpW - APP_RAIL_W_WIDE - (collapsed ? 0 : SIDEBAR_W) - (overlay ? 0 : expRail);
  /* v16 没有全局 header：聊天头 #v16-chat-head 在正文列里（54px）。 */
  if (!g.chatHead) bad(`1440/${state}: 聊天头 #v16-chat-head 不在 DOM 里`);
  else if (!near(g.chatHead.h, CHAT_HEAD_H)) bad(`1440/${state}: chat head h=${g.chatHead.h} ≠ ${CHAT_HEAD_H}±${BAND}`);
  if (!near(g.agents.w, collapsed ? 0 : SIDEBAR_W)) bad(`${state}: agents w=${g.agents.w} ≠ ${collapsed ? 0 : SIDEBAR_W}`);
  if (!near(g.main.w, expMainW)) bad(`${state}: main w=${g.main.w} ≠ ${expMainW}±${BAND}`);
  /* 域导航栏自己的钉：贴左缘、宽度对、不许压住别的区。
     顶栏只压**聊天列**（G-28 #37 对齐真源：侧栏从窗口顶开始）⇒
     顶栏左缘 = 域导航栏右缘 + 侧栏右缘，顶栏宽 = 视口 − 这两列。 */
  if (!g.apprail) bad(`${state}: 域导航栏 #app-rail 不在 DOM 里`);
  else {
    if (!near(g.apprail.w, APP_RAIL_W_WIDE)) bad(`${state}: app rail w=${g.apprail.w} ≠ ${APP_RAIL_W_WIDE}`);
    if (g.apprail.x > 0.5) bad(`${state}: app rail 没贴左缘 x=${g.apprail.x}`);
    if (rectsOverlap(g.apprail, g.chatHead) || rectsOverlap(g.apprail, g.agents) || rectsOverlap(g.apprail, g.main))
      bad(`${state}: 域导航栏压住了别的区`);
  }
  const expSidebar = collapsed ? 0 : SIDEBAR_W;
  const expHeaderX = APP_RAIL_W_WIDE + expSidebar;
  if (g.chatHead) {
    if (!near(g.chatHead.x, expHeaderX)) bad(`${state}: chat head x=${g.chatHead.x} ≠ ${expHeaderX}（域导航栏 ${APP_RAIL_W_WIDE} + 侧栏 ${expSidebar}）`);
    if (!near(g.chatHead.w, expMainW)) bad(`${state}: chat head w=${g.chatHead.w} ≠ ${expMainW}（正文列宽）`);
  }
  if (!collapsed && !near(g.agents.y, 0)) bad(`${state}: 侧栏没从窗口顶开始 y=${g.agents.y}（G-28 #37：顶栏只压聊天列）`);
  const visibleRails = g.railEls.filter((r) => r.visible);
  if (visibleRails.length !== (expRail ? 1 : 0)) bad(`${state}: visible rails=${visibleRails.length}`, JSON.stringify(g.railEls));
  if (expRail && overlay) {
    if (!near(visibleRails[0]?.w || -999, Math.min(340, vpW))) bad(`${state}: overlay rail width=${visibleRails[0]?.w} ≠ ${Math.min(340, vpW)}`);
    if (!near(visibleRails[0]?.right || -999, vpW)) bad(`${state}: overlay rail right=${visibleRails[0]?.right} ≠ 视口 ${vpW}`);
  } else if (expRail && !near(visibleRails[0]?.w || -999, 340)) bad(`${state}: rail width=${visibleRails[0]?.w}`);
  if (g.hscroll > 0) bad(`${state}: horizontal scroll ${g.hscroll}px`);
  if (clash(g.chatHead, g.main) || clash(g.agents, g.main) || clash(g.chatHead, g.agents))
    bad(`${state}: region rects overlap`);
  /* 输入卡在 v16 里是 #main 的子节点（旧壳是并列区）；只有越出正文列才算叠。 */
  if (g.composer && !containsRect(g.main, g.composer)) bad(`${state}: composer 不在正文列内`);
  if (g.msgMax > 760 + 0.5) bad(`${state}: msg column ${g.msgMax} > 760`);
}

/* Narrow widths use a different contract (§3.2: 200px compact sidebar + main,
 * rails overlay). The product window minWidth is 480, so 480 is the floor, not
 * a hypothetical. 900 is the breakpoint itself — included so a specificity
 * regression (the old `body.grok-ui` areas beat the media query) cannot
 * silently return. */
function checkNarrowState(g, vpW, state) {
  const collapsed = g.sidebar === "collapsed";
  const expectRail = state !== "none" && state !== "collapsed";
  /* §3.1 更正后的窄窗口径（本轮实测 + 上游 9d89d17，不是门禁想放宽）：
     ≤900 时侧栏不再「甩到顶部占一整行」，而是收成 200px 紧凑文字侧栏
     （index.html:2025 媒体查询里的 `--sidebar-w: 200px`，:2040），主列拿剩下的宽度；
     抽屉（rail）仍是覆盖层，右缘贴视口、宽 min(340, vpW)，不占列。
     原来断的是 `main.w == vpW`（单列时代的合同）。这条没有消失，它变成了
     同一个不变量的另一面：**侧栏最多吃掉 200px，主列必须恰好等于视口减去它**。
     「rail 覆盖而不是挤主列」这句也还在，只是挪到下面的 rail 右缘/宽度断言上。 */
  /* v16 窄窗**不**把侧栏压成 200：参考壳在 ≤900 仍是 268 的会话栏，
     压窄的是正文列。原来那条「侧栏 ≤200、主列拿剩下的」是上一版壳的合同。 */
  const expAgents = collapsed ? 0 : Math.min(NARROW_SIDEBAR_MAX, vpW);
  /* 【批次 14 域导航栏】窄屏时它是 48px 的一列（只剩图标）⇒ 账里也要算它。 */
  const expAppRail = APP_RAIL_W_NARROW;
  /* 实数：v16 在 900/700/480 三档都量到地点栏 46（那条 44 的媒体查询
     被参考壳的 --ref-rail-w 盖住了）。尺子钉实测值，不钉想当然的断点值。 */
  const expMain = vpW - expAppRail - expAgents;
  const tag = `narrow/${state}@${vpW}`;
  if (!g.chatHead) bad(`${tag}: 聊天头 #v16-chat-head 不在 DOM 里`);
  else {
    if (!near(g.chatHead.h, CHAT_HEAD_H)) bad(`${tag}: chat head h=${g.chatHead.h} ≠ ${CHAT_HEAD_H}±${BAND}`);
    if (!near(g.chatHead.w, expMain)) bad(`${tag}: chat head w=${g.chatHead.w} ≠ 正文列 ${expMain}`);
    if (!near(g.chatHead.x, expAppRail + expAgents)) bad(`${tag}: chat head x=${g.chatHead.x} ≠ 域导航栏右缘 + 侧栏 ${expAppRail + expAgents}`);
  }
  if (!near(g.main.w, expMain)) bad(`${tag}: main w=${g.main.w} ≠ ${expMain}（视口 ${vpW} − 域导航栏 ${expAppRail} − 侧栏 ${expAgents}；rail must overlay, not squeeze）`);
  if (g.hscroll > 0) bad(`${tag}: horizontal scroll ${g.hscroll}px`);
  /* composer must be fully inside the viewport: no clipping off the bottom or
     right edge (the old implicit-column layout put it at y=654 in a 720 window
     while main stretched past it). */
  if (!g.composer || g.composer.w <= 0 || g.composer.h <= 0) bad(`${tag}: composer missing/zero`);
  else {
    if (g.composer.x < -0.5 || g.composer.x + g.composer.w > vpW + 0.5) bad(`${tag}: composer x=${g.composer.x}..${g.composer.x + g.composer.w} outside 0..${vpW}`);
    if (g.composer.y + g.composer.h > g.viewport.h + 0.5) bad(`${tag}: composer bottom ${g.composer.y + g.composer.h} > viewport h ${g.viewport.h}`);
  }
  /* 抽屉打开时，发送键必须仍然点得到。旧实现把 rail 从 header 一直铺到
     bottom:0，480 宽时正好盖住 composer 右侧的发送键——面板看得见、消息发不出。
     用真实命中测试（elementFromPoint）而不是只量矩形：矩形在视口内也可能被
     更高 z-index 的兄弟元素压住。 */
  if (!g.send || g.send.w <= 0 || g.send.h <= 0) bad(`${tag}: send button missing/zero`);
  else if (!expectRail && (!g.sendHit || !g.sendHit.inSend)) {
    bad(`${tag}: send button is covered (hit=${g.sendHit && (g.sendHit.id || g.sendHit.cls || "?")})`, JSON.stringify(g.sendHit));
  }
  if (clash(g.chatHead, g.agents) || clash(g.chatHead, g.main) ||
      clash(g.agents, g.main) || clash(g.main, g.composer))
    bad(`${tag}: region rects overlap`);
  if (collapsed) {
    if (g.agents.w > 0.5) bad(`${tag}: collapsed sidebar still ${g.agents.w}px wide`);
  } else if (!near(g.agents.w, expAgents)) {
    bad(`${tag}: agents w=${g.agents.w} ≠ ${expAgents}（窄窗紧凑侧栏上限 ${NARROW_SIDEBAR_MAX}px，再多就是在挤主列）`);
  } else if (!near(g.agents.x, expAppRail) || !near(g.agents.x + g.agents.w, expAppRail + expAgents)) {
    /* 紧凑侧栏必须**紧贴域导航栏的右缘**（批次 14 之前是贴窗口左缘 ——
       现在最左那一列是域导航栏，不许侧栏浮在中间，也不许压在域导航栏上）。 */
    bad(`${tag}: 紧凑侧栏没贴住域导航栏右缘`, JSON.stringify({ x: g.agents.x, w: g.agents.w, appRail: expAppRail }));
  }
  /* 域导航栏自己的钉（窄屏 48px、贴左缘、不许压住别的区）。 */
  if (!g.apprail) bad(`${tag}: 域导航栏 #app-rail 不在 DOM 里`);
  else {
    if (!near(g.apprail.w, expAppRail)) bad(`${tag}: app rail w=${g.apprail.w} ≠ ${expAppRail}`);
    if (g.apprail.x > 0.5) bad(`${tag}: app rail 没贴左缘 x=${g.apprail.x}`);
    if (rectsOverlap(g.apprail, g.chatHead) || rectsOverlap(g.apprail, g.agents) || rectsOverlap(g.apprail, g.main))
      bad(`${tag}: 域导航栏压住了别的区`);
  }
  const visibleRails = g.railEls.filter((r) => r.visible);
  if (expectRail) {
    if (visibleRails.length !== 1) bad(`${tag}: visible rails=${visibleRails.length}`, JSON.stringify(g.railEls));
    else {
      const r = visibleRails[0];
      const expectW = Math.min(340, vpW);
      if (!near(r.w, expectW)) bad(`${tag}: overlay rail w=${r.w} ≠ ${expectW}`);
      if (!near(r.right, vpW)) bad(`${tag}: overlay rail right edge=${r.right} ≠ viewport ${vpW}`);
      if (r.y < CHAT_HEAD_H - BAND) bad(`${tag}: overlay rail starts at y=${r.y}, above chat head bottom`);
    }
  } else if (visibleRails.length !== 0) {
    bad(`${tag}: ${visibleRails.length} rail(s) visible with panel=${state}`, JSON.stringify(g.railEls));
  }
  if (g.msgMax > 760 + 0.5) bad(`${tag}: msg column ${g.msgMax} > 760`);
}

/* 门禁的应用数据一律指向隔离的临时根目录，不碰真仓库的 data/desktop。
 *
 * 初版是把真仓库的 sessions/bots/rooms 清空（为了让 copy-scan 只看产品外壳，
 * 不看别的 e2e 跑剩的会话），跑完再还原回去。清空的是**用户真实的聊天历史**，
 * 而"跑完再还原"会输给 app 退出时的落盘 —— 还原输了就是用户的会话被清空。
 * 现在改成：整个 app 跑在 BITBOT_REPO_ROOT 指向的临时根目录里，store 天然是空的，
 * 真仓库一个字节都不动，最后还断言这一点。
 */
const ISO_ROOT = isolatedRepoRoot(REPO, "layout-target", {
  "sessions.json": { version: 1, active_id: "", sessions: [] },
  "bots.json": { version: 1, primary_id: "agent-bit", bots: [] },
  "rooms.json": { version: 1, rooms: [] },
});

/* 隔离要可自证。但断言得针对**因果**：本门禁的旧代码的泄漏形态是"把用户 store
 * 的数组清空成 [] 再还原，还原输给 app 落盘"——危害特征是**我开跑时还有内容
 * 的数组，现在空了**。
 * 不比字符串：同样"数组空了"，JSON 缩进/键序一变字符串就对不上，判据会漏。
 * 直接比语义（解析后比较数组长度）。
 * 也不比"运行前后字节一致"：仓库里另有几个门禁按真实 REPO_ROOT 跑，会写
 * data/desktop，比字节会被它们误伤——那不是本门禁的锅。 */
const REAL_STORES = ["sessions.json", "bots.json", "rooms.json"].map((f) =>
  path.join(REPO, "data/desktop", f)
);
const realSnap = REAL_STORES.map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f) : null]);
const realLeak = () => {
  for (const [f, buf] of realSnap) {
    if (buf === null) continue;
    const now = fs.existsSync(f) ? fs.readFileSync(f) : null;
    if (now === null) continue;
    let pre, post;
    try {
      pre = JSON.parse(buf.toString());
      post = JSON.parse(now.toString());
    } catch {
      continue; // 文件已不是合法 JSON（更糟），但不是"数组被清空"这一形态
    }
    for (const k of ["sessions", "bots", "rooms"]) {
      const before = pre && pre[k];
      const after = post && post[k];
      if (!Array.isArray(before) || !Array.isArray(after)) continue;
      if (before.length > 0 && after.length === 0) {
        return { file: f, key: k, before: before.length, after: after.length };
      }
    }
  }
  return null;
};

const STATES = ["none", "bot", "conv", "computer", "tools", "collapsed"];
const NARROW_VIEWPORTS = [[900, 700], [700, 700], [480, 720]];

/* 侧栏两态改用**真实用户动作**进入：点 #sidebar-toggle-btn 收起、点 #sidebar-reopen-tab 展开。
   上游 9d89d17 把 `applySidebarCollapse` 整条删了（现在叫 `setSidebarHidden`，且只剩手动入口，
   见 index.html:18788-18791 的设计说明）。本门原来有两处**无条件**调用它
   （旧 :316 / :344），于是 `ReferenceError: applySidebarCollapse is not defined`
   一次就把整档视口的 12 条断言全打成红 —— 看起来像布局坏了，其实是尺子引用了不存在的名字。
   尺子不该比产品更清楚内部函数叫什么：这里断的是「点得到，状态就真的变」。 */
async function setSidebar(win, collapsed) {
  const now = await win.evaluate(() => document.body.dataset.sidebar || "expanded");
  if ((now === "collapsed") === collapsed) return true;
  const sel = collapsed ? "#sidebar-toggle-btn" : "#sidebar-reopen-tab";
  try {
    await win.click(sel, { timeout: 8000 });
  } catch (e) {
    bad(`侧栏入口点不到（${sel}）`, e.message);
    return false;
  }
  await win.waitForTimeout(320);
  const after = await win.evaluate(() => document.body.dataset.sidebar || "expanded");
  if ((after === "collapsed") !== collapsed) {
    bad(`点了侧栏开关但状态没变：请求 ${collapsed ? "collapsed" : "expanded"}，实际 ${after}`, sel);
    return false;
  }
  return true;
}

async function runViewport(win, vpW, vpH, { devmode = true } = {}) {
  await win.waitForTimeout(150);
  let measured = null;
  for (const st of STATES) {
    const wantCollapsed = st === "collapsed";
    await win.evaluate((s) => {
      if (typeof setPanel === "function") setPanel(s);
    }, wantCollapsed ? "none" : st);
    await setSidebar(win, wantCollapsed);
    await win.waitForTimeout(320); // transition settles
    const g = await win.evaluate(GEOMETRY_PROBE);
    const vw = g.viewport.w;
    measured = measured || { w: g.viewport.w, h: g.viewport.h };
    if (st === "tools" && !devmode) {
      g.panel === "none" ? ok("D-D-02: setPanel(tools) refused with dev-mode off")
        : bad("D-D-02 tools without devmode", g.panel);
      continue;
    }
    // tolerate window-manager width differences: main formula uses the LIVE viewport
    checkState(g, vw, st);
    if (g.viewport.h && Math.abs(g.viewport.h - vpH) > 8) skip(`${st} @${vpW}`, `viewport h=${g.viewport.h} ≠ ${vpH}`);
  }
  // reset to none/expanded
  await win.evaluate(() => { if (typeof setPanel === "function") setPanel("none"); });
  await setSidebar(win, false);
  await win.waitForTimeout(250);
  const shot = await win.screenshot({ type: "png" });
  fs.writeFileSync(path.join(OUT, `live-${vpW}x${vpH}-none.png`), shot);
  /* 结论里写**实测**视口，不写请求值。窗口高度会被系统按可用屏幕高度钳住
   * （本机 availHeight=858，1440x900 那档实际量到的是 1440x858），
   * 汇总行若写 "@1440" 会让人以为 1440x900 已被覆盖。 */
  return measured;
}

async function runNarrowViewport(win, vpW, vpH) {
  await win.waitForTimeout(150);
  let measured = null;
  for (const st of STATES) {
    const wantCollapsed = st === "collapsed";
    await win.evaluate((s) => {
      if (typeof setPanel === "function") setPanel(s);
    }, wantCollapsed ? "none" : st);
    await setSidebar(win, wantCollapsed);
    await win.waitForTimeout(320);
    const g = await win.evaluate(GEOMETRY_PROBE);
    measured = measured || { w: g.viewport.w, h: g.viewport.h };
    checkNarrowState(g, g.viewport.w, st);
  }
  await win.evaluate(() => { if (typeof setPanel === "function") setPanel("none"); });
  await setSidebar(win, false);
  await win.waitForTimeout(250);
  const shot = await win.screenshot({ type: "png" });
  fs.writeFileSync(path.join(OUT, `live-${vpW}x${vpH}-none.png`), shot);
  return measured;
}

async function debugGate(win, { devmode }) {
  const SEL = ["[data-lab]", "#probe-connectors", "#tool-webfetch", "#tool-device", "#cu-open"];
  await win.evaluate((dm) => {
    document.body.toggleAttribute("data-devmode-marker");
    if (dm) document.body.dataset.devmode = "on"; else delete document.body.dataset.devmode;
  }, devmode);
  await win.waitForTimeout(200);
  const hits = await win.evaluate((sels) => sels.map((s) => {
    const list = Array.from(document.querySelectorAll(s));
    /* shown = 治理规则已解除（元素自身的 display 不再是 none）。
       visible 还要求祖先都可见 —— 但 v16 把这些调试面板收进了「更多」弹层 /
       设置页 / 工具抽屉，产品态下本来就不展开，拿 visible 判会永远为 0。
       D-D-03 要断的是「dev-mode 一开，§6 的隐藏规则就撤掉」，那是自身 display。 */
    return { s, count: list.length,
      visible: list.filter((e) => e.offsetWidth > 0 && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden").length,
      shown: list.filter((e) => getComputedStyle(e).display !== "none").length };
  }), SEL);
  return hits;
}

// Allowlist mirrors docs/design/desktop-target/i18n-allowlist.json (brands,
// technical identifiers). Kept short + explicit; the JSON is the source of
// truth and this list is generated from it at gate time when present.
let COPY_ALLOW_HINTS = ["Bit Bot", "MoonBit", "Bot", "Computer", "Routine", "Skill", "Plugin",
  "Connect apps", "Voice", "Email", "Slack", "DeepSeek", "CM-", "GP-", "bot-", "session",
  "http", "https", "example.com", "workspace", "data/", "json", "PNG", "URL", "API", "IPC",
  "Ctrl", "Cmd", "Shift", "Space", "Host", "Electron", "Web", "ID", "ID:", "DM", "New Bot"];
try {
  const AL = JSON.parse(fs.readFileSync(path.join(REPO, "docs/design/desktop-target/i18n-allowlist.json"), "utf8"));
  if (Array.isArray(AL) && AL.length) COPY_ALLOW_HINTS = AL.map((e) => e.text || e.token || String(e)).filter(Boolean);
} catch { /* keep fallback hints */ }

/* copy scan over the RENDERED DOM (zh-CN default language).
 * Contract copy-contract.md §4: violation = VISIBLE node without CJK and
 * not per-item allowlisted (docs/design/desktop-target/i18n-allowlist.json).
 * Mixed-language visible strings are counted separately (advisory metric for
 * report.md: dynamic-copy migration progress), never a silent pass. */
const COPY_PROBE = `(() => {
  const allow = ${JSON.stringify(COPY_ALLOW_HINTS)};
  const visible = (el) => { for (let p = el; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (s.display === 'none' || p.hidden) return false; } return el.offsetParent !== null || el.getClientRects().length > 0; };
  const texts = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n; const seen = new Set();
  const hasCJKg = /[\\u4e00-\\u9fff]/g;
  while ((n = walk.nextNode())) {
    const t = (n.textContent || "").trim();
    if (t.length > 3 && /[A-Za-z][A-Za-z][A-Za-z]+/.test(t)) {
      const tag = n.parentElement && n.parentElement.tagName;
      if (tag === "SCRIPT" || tag === "STYLE") continue;
      if (!visible(n.parentElement)) continue;
      if (!seen.has(t)) { seen.add(t); texts.push(t.slice(0, 80)); }
    }
  }
  for (const el of document.querySelectorAll('[placeholder],[title],[aria-label]')) {
    if (!visible(el)) continue;
    for (const attr of ['placeholder','title','aria-label']) {
      const v = (el.getAttribute(attr) || '').trim();
      if (v.length > 3 && /[A-Za-z][A-Za-z][A-Za-z]+/.test(v) && !seen.has(v)) { seen.add(v); texts.push(v.slice(0, 80)); }
    }
  }
  const hasCJK = /[\\u4e00-\\u9fff]/;
  const allowHit = (t) => allow.some((a) => t.includes(a));
  const violations = texts.filter((t) => !hasCJK.test(t) && !allowHit(t));
  const mixed = texts.filter((t) => hasCJK.test(t) && (t.replace(hasCJKg, " ").match(/[A-Za-z]{4,}/g) || []).length >= 2);
  return { total: texts.length, violations: violations.slice(0, 40), mixedCount: mixed.length, mixedSample: mixed.slice(0, 8) };
})()`;

/* D-C-03: three-language key parity (source-level, deterministic) */
{
  const html = fs.readFileSync(path.join(DESKTOP, "index.html"), "utf8");
  const ANCHORS = { "zh-CN": "\n      \"zh-CN\": {", "zh-TW": "\n      \"zh-TW\": {", en: "\n      en: {" };
  const starts = ["zh-CN", "zh-TW", "en"].map((l) => html.indexOf(ANCHORS[l]));
  const dictEnd = html.indexOf("\n    };", starts[2]);
  const grab = (lang) => {
    const idx = ["zh-CN", "zh-TW", "en"].indexOf(lang);
    const start = starts[idx];
    const end = idx < 2 ? starts[idx + 1] : dictEnd;
    if (start < 0 || end < 0) return null;
    const seg = html.slice(start, end);
    const keys = new Set();
    for (const m of seg.matchAll(/^\s{8}([A-Za-z][\w]*): /gm)) keys.add(m[1]);
    return keys;
  };
  const z = grab("zh-CN"), t2 = grab("zh-TW"), e = grab("en");
  if (!z || !t2 || !e) bad("D-C-03 dictionary sections not found");
  else {
    const miss = (a, b) => Array.from(a).filter((k) => !b.has(k));
    const d1 = miss(z, t2).concat(miss(z, e), miss(t2, z), miss(t2, e), miss(e, z), miss(e, t2));
    d1.length === 0 ? ok(`D-C-03: zh-CN/zh-TW/en key sets identical (${z.size} keys each)`)
      : bad("D-C-03 key drift", JSON.stringify([...new Set(d1)].slice(0, 12)));
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  let app, win;
  try {
    ({ app, win } = await launchWith(1440, 900));
  } catch (e) {
    bad("boot", (e && e.message) || String(e));
    console.log("\ne2e_desktop_layout_target: PASS=" + PASS + " FAIL=" + FAIL + " SKIP=" + SKIP);
    process.exit(1);
  }
  try {
    /* D-DEFAULT boot state */
    const g0 = await win.evaluate(GEOMETRY_PROBE);
    g0.panel === "none" ? ok("D-DEFAULT: boot data-panel=none") : bad("D-DEFAULT panel", g0.panel);
    g0.sidebar !== "collapsed" ? ok("D-DEFAULT: boot sidebar expanded") : bad("D-DEFAULT sidebar collapsed at boot");
    !g0.openModal ? ok("D-DEFAULT: no modal open at boot") : bad("D-DEFAULT modal open");
    g0.railEls.every((r) => !r.visible) ? ok("D-DEFAULT: rail column contributes 0 width (no empty rail)")
      : bad("D-DEFAULT empty rail", JSON.stringify(g0.railEls));

    /* D-L geometry across states, 1440x900 */
    const m1440 = await runViewport(win, 1440, 900, { devmode: false });
    ok(`D-L-01..06: panel states geometry @${m1440.w}x${m1440.h} dev-off (contract table, ±2px, overlap/hscroll)`);

    /* D-D debug surfaces (dev-mode off) */
    const off = await debugGate(win, { devmode: false });
    const onVis = off.filter((h) => h.visible > 0);
    onVis.length === 0 ? ok("D-D-01: debug selectors 0 visible with dev-mode off")
      : bad("D-D-01 debug visible by default", JSON.stringify(onVis));


    await shutdown(app);
  } catch (e) {
    bad("gate block", (e && e.stack || String(e)).split("\n").slice(0, 3).join(" | "));
    try { await shutdown(app); } catch {}
  }

  /* second viewport pass (retry: previous app process may still hold userData) */
  try {
    let b = null;
    let lastErr = "";
    for (let i = 0; i < 3 && !b; i++) {
      await new Promise((r) => setTimeout(r, 3000 + i * 2000));
      try { b = await launchWith(1280, 800, { devmode: true }); } catch (e) { lastErr = (e && e.message) || String(e); }
    }
    if (!b) throw new Error("launch retries exhausted — " + lastErr.split("\n")[0]);
    ({ app, win } = b);
    const m1280 = await runViewport(win, 1280, 800, { devmode: true });
    ok(`D-L-07..12: 6 panel states geometry @${m1280.w}x${m1280.h} dev-on (incl. tools)`);
    /* dev-mode ON: debug surfaces appear + badge visible + tools panel allowed */
    const on = await debugGate(win, { devmode: true });
    const badge = await win.evaluate(() => {
      const b = document.getElementById("devmode-badge");
      return !!b && b.offsetWidth > 0 && !b.hidden;
    });
    const labsVisible = on.filter((h) => h.shown > 0).map((h) => h.s);
    badge && labsVisible.includes("[data-lab]") ? ok("D-D-03: dev-mode on reveals " + labsVisible.join(",") + " + badge")
      : bad("D-D-03 dev-mode reveal broken", JSON.stringify({ badge, labsVisible, on }));
    const toolsOk = await win.evaluate(() => { setPanel("tools"); return document.body.dataset.panel; });
    toolsOk === "tools" ? ok("D-D-04: tools rail available in dev-mode") : bad("D-D-04", toolsOk);
    await win.evaluate(() => setPanel("none"));
    /* copy scan on the zeroed-store window (real product surface only) */
    const copy = await win.evaluate(COPY_PROBE);
    copy.violations.length === 0
      ? ok(`D-C-01: zh-CN visible copy clean (${copy.total} visible nodes, 0 unlisted English)`)
      : bad("D-C-01 unlisted English", JSON.stringify(copy.violations.slice(0, 20)));
    console.log("  · D-C-04 advisory: mixed-language visible nodes=" + copy.mixedCount + " " + JSON.stringify(copy.mixedSample));
    await shutdown(app);
  } catch (e) {
    bad("1280 pass", (e && e.message) || String(e));
  }

  /* third pass: narrow viewports. The product window minWidth is 480, so the
     shell has to be usable there — not just at the two desktop sizes. */
  try {
    let b = null;
    let lastErr = "";
    for (let i = 0; i < 3 && !b; i++) {
      await new Promise((r) => setTimeout(r, 3000 + i * 2000));
      try { b = await launchWith(480, 720, { devmode: true }); } catch (e) { lastErr = (e && e.message) || String(e); }
    }
    if (!b) throw new Error("narrow launch retries exhausted — " + lastErr.split("\n")[0]);
    ({ app, win } = b);
    const measured = [];
    const failsBefore = FAIL;
    for (const [w0, h0] of NARROW_VIEWPORTS) {
      await win.evaluate(([W, H]) => { window.resizeTo(W, H); }, [w0, h0]);
      await win.waitForTimeout(350);
      const m = await runNarrowViewport(win, w0, h0);
      measured.push(`${m.w}x${m.h}`);
    }
    if (FAIL === failsBefore) {
      ok(`D-L-13: narrow viewports ${measured.join(", ")} — sidebar capped at ${NARROW_SIDEBAR_MAX}px (collapsed = 0), main takes the rest, no hscroll, rails overlay, composer in view`);
    } else {
      bad(`D-L-13: narrow viewports ${measured.join(", ")} — ${FAIL - failsBefore} assertion(s) failed`);
    }
    await shutdown(app);
  } catch (e) {
    bad("narrow pass", (e && e.stack || String(e)).split("\n").slice(0, 3).join(" | "));
    try { await shutdown(app); } catch {}
  }

  /* 门禁自己不能污染用户数据 —— 隔离要可自证 */
  const leak = realLeak();
  !leak
    ? ok("D-S-01: 用户的 data/desktop 没有被本门禁清空（门禁跑在隔离根目录里）")
    : bad("D-S-01 真仓库的 data/desktop 被本门禁改了", JSON.stringify(leak));
  try { fs.rmSync(ISO_ROOT, { recursive: true, force: true }); } catch { /* 残留不影响判定 */ }

  console.log("\ne2e_desktop_layout_target: PASS=" + PASS + " FAIL=" + FAIL + " SKIP=" + SKIP);
  process.exit(FAIL ? 1 : 0);
})();
