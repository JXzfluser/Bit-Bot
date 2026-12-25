#!/usr/bin/env node
"use strict";

/**
 * prove_sidebar_summary — 侧栏摘要不漏 Host FFI / 施工行
 *
 * 验收（backlog P1「侧栏摘要口径回归」）：
 *   重启后侧栏不再出现 Host FFI 施工行；与正文 debug-only 同口径；
 *   用户自己说的话（哪怕带调试词）仍可当摘要。
 *
 * 门禁：
 *   U*  纯函数（hosts/shared/sidebar_summary.js）
 *   S*  index.html 仍挂同一套跳过逻辑（防漂移）
 *   L1  真窗口（有 9333 时）：#agents .meta 无 Host FFI 泄漏
 */

const fs = require("fs");
const path = require("path");
const http = require("http");

const REPO = path.resolve(__dirname, "..");
const { readUiSource } = require("./lib_ui_source");
const {
  botLastTextFromMessages,
  isDebugOnlyAssistantText,
  isHostNotice,
  isProbeText,
  botRoleLineText,
} = require(path.join(REPO, "hosts", "shared", "sidebar_summary.js"));

let pass = 0;
let fail = 0;
const ok = (m) => {
  pass++;
  console.log("  ✓ " + m);
};
const bad = (m, d) => {
  fail++;
  console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 220) : ""));
};

console.log("Sidebar summary proof");

/* ---- U1 跳过 Host FFI / 施工行，落到真实回复 ---- */
{
  const got = botLastTextFromMessages([
    { role: "user", text: "帮我看看稿" },
    { role: "assistant", text: "好，我先读 Brief。" },
    { role: "assistant", text: "Host FFI results applied: bot_update" },
    { role: "assistant", text: "已计划 Host 效果（GP-01）。Host 需经渠道 FFI 发送。" },
  ]);
  if (got === "好，我先读 Brief。") ok("U1 跳过 FFI/施工行，摘要落到真实回复");
  else bad("U1", got);
}

/* ---- U2 用户带调试词仍可当摘要 ---- */
{
  const got = botLastTextFromMessages([
    { role: "assistant", text: "Host FFI results applied: x" },
    { role: "user", text: "我看到 Host FFI results applied 了吗？" },
  ]);
  if (got === "我看到 Host FFI results applied 了吗？") {
    ok("U2 用户消息带调试词仍展示");
  } else bad("U2", got);
}

/* ---- U3 Host 告警不进摘要 ---- */
{
  const got = botLastTextFromMessages([
    { role: "assistant", text: "八段闸口已走完，稿子进了草稿箱。" },
    { role: "assistant", text: "这次没有完成对话：模型超时" },
    { role: "assistant", text: "联网搜索未启用：请在设置里打开" },
  ]);
  if (got === "八段闸口已走完，稿子进了草稿箱。") ok("U3 Host 告警跳过");
  else bad("U3", got);
}

/* ---- U4 空白 / 全 debug → 空串 ---- */
{
  const empty = botLastTextFromMessages([]);
  const allDbg = botLastTextFromMessages([
    { role: "assistant", text: "booting MoonBit kernel…" },
    { role: "assistant", text: "[host] ADR 0002 path" },
  ]);
  if (empty === "" && allDbg === "") ok("U4 无可用正文时返回空串");
  else bad("U4", JSON.stringify({ empty, allDbg }));
}

/* ---- U5 空白折叠 ---- */
{
  const got = botLastTextFromMessages([
    { role: "assistant", text: "第一行\n\n第二行   多空格" },
  ]);
  if (got === "第一行 第二行 多空格") ok("U5 空白折叠成单行");
  else bad("U5", got);
}

/* ---- U6 分类器口径 ---- */
{
  const a = isDebugOnlyAssistantText("Host FFI results applied: ok");
  const b = isDebugOnlyAssistantText("已计划 Host 效果（CM-0205）。Host 执行。");
  const c = isDebugOnlyAssistantText("好，我先读 Brief。");
  const d = isHostNotice("这次没有完成对话：x");
  const e = isHostNotice("正常回复");
  if (a && b && !c && d && !e) ok("U6 isDebugOnly / isHostNotice 分类");
  else bad("U6", JSON.stringify({ a, b, c, d, e }));
}

/* ---- S1 index.html 仍挂同一套跳过 ---- */
{
  const html = readUiSource(REPO);
  const idx = html.indexOf("function botLastTextFromMessages");
  const chunk = idx >= 0 ? html.slice(idx, idx + 900) : "";
  const hasFn = idx >= 0;
  const skipsNotice = /isHostNotice\(txt\)/.test(chunk);
  const skipsDebug =
    /DEBUG_LINE_RE\.test\(String\(txt\)\)/.test(chunk) &&
    /DEBUG_HINT_RE\.test\(String\(txt\)\)/.test(chunk);
  const keepsUser = /role !== "user"/.test(chunk);
  const hasFfiLiteral = /Host FFI results applied/.test(html);
  if (hasFn && skipsNotice && skipsDebug && keepsUser && hasFfiLiteral) {
    ok("S1 index.html botLastTextFromMessages 跳过 notice+debug，用户行保留");
  } else {
    bad(
      "S1",
      JSON.stringify({ hasFn, skipsNotice, skipsDebug, keepsUser, hasFfiLiteral }),
    );
  }
}

/* ---- S2 shared 文件存在且导出齐全 ---- */
{
  const shared = fs.readFileSync(
    path.join(REPO, "hosts/shared/sidebar_summary.js"),
    "utf8",
  );
  if (
    /botLastTextFromMessages/.test(shared) &&
    /Host FFI results applied/.test(shared) &&
    /module\.exports/.test(shared)
  ) {
    ok("S2 hosts/shared/sidebar_summary.js 为纯函数真源");
  } else bad("S2", "shared module missing exports");
}

/* ---- 第 69 轮：侧栏第二行是职责，不是回执/名字；探活回合不进对话 ---- */
{
  const html = readUiSource(REPO);
  const v16js = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.js"), "utf8");
  const v16css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.css"), "utf8");
  const runtime = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");

  /* R1：bot 视图第二行是角色行，meta 必须让位；且不许再有「反向覆盖」那一段。 */
  const metaHidden = /body\.grok-ui:not\(\.v16-view-rooms\) #agents \.sess-main \.meta \{ display: none !important; \}/.test(v16css);
  const roleShown = /body\.grok-ui #agents \.sess-main \.v16-row-role \{[^}]*font-size/s.test(v16css);
  const noReverse = !/body\.grok-ui:not\(\.v16-view-rooms\) #agents \.sess-main \.meta \{[^}]*display: block !important/s.test(v16css);
  if (metaHidden && roleShown && noReverse) ok("R1 bot 视图只有角色行：meta 隐藏、角色行可见、无反向覆盖");
  else bad("R1 侧栏两行口径", `metaHidden=${metaHidden} roleShown=${roleShown} noReverse=${noReverse}`);

  /* R2：job 被填成名字时回退 description（否则第二行=第一行）。 */
  const roleFallback = /const pickRole = \(\) => \{/.test(v16js) && /t !== nameTxt/.test(v16js);
  if (roleFallback) ok("R2 job 等于名字时回退 description");
  else bad("R2 角色回退", "ui_v16.js 缺 pickRole / nameTxt 比较");

  /* P1：探活回合落库必须被拦住 —— 服务端此前只有 IPC 那条有保护。 */
  const skipStore = /const skipStore =[\s\S]{0,300}listmachines/i.test(runtime) && /if \(skipStore\) \{/.test(runtime);
  if (skipStore) ok("P1 runtime 落库尊重 skipSession / ListMachines");
  else bad("P1 runtime 探活落库", "缺 skipStore 保护");

  /* P2：界面按「user ListMachines + 紧随回执」整串跳过；全跳空时回落欢迎态。 */
  const probeSkip = /const probeSkip = new Set\(\);/.test(html) && /probeSkip\.has\(m\.id\)/.test(html);
  const emptyFallback = /const realMsgs = msgs\.filter/.test(html) && /if \(!realMsgs\.length\)/.test(html);
  if (probeSkip && emptyFallback) ok("P2 界面过滤探活整串 + 空态回落欢迎页");
  else bad("P2 探活不上屏", `probeSkip=${probeSkip} fallback=${emptyFallback}`);
}

/* ---- 第 70 轮：Bot 私聊空态认人，不以 Bit Bot 的欢迎卡代替 ---- */
{
  const html = readUiSource(REPO);
  const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");

  /* D1：DM 空态按标题解析「X · DM」并回查 bots 拿职责。 */
  const dmFn = /async function dmEmptyMarkup\(title\)/.test(html)
    && /·\\s\*DM\$/.test(html)
    && /surface\.read\("bots"\)/.test(html);
  if (dmFn) ok("D1 dmEmptyMarkup 按「X · DM」解析并回查 bots");
  else bad("D1 DM 空态", "缺 dmEmptyMarkup / 标题解析 / surface.read(bots)");

  /* D2：取不到就回落通用欢迎态（不猜、不空屏）。 */
  const fallback = /\(await dmEmptyMarkup\(got\.session && got\.session\.title\)\) \|\| welcomeMarkup\(\)/.test(html);
  if (fallback) ok("D2 取不到就回落 welcomeMarkup");
  else bad("D2 空态回落", "缺 || welcomeMarkup() 兜底");

  /* D3：输入框要说清在跟谁说话。 */
  const ph = /box0\.placeholder = dmWho \? "给 " \+ dmWho\[1\]\.trim\(\) \+ " 发消息…"/.test(html);
  if (ph) ok("D3 DM 输入框 placeholder 用对方名字");
  else bad("D3 placeholder", "缺按 DM 标题改 placeholder");

  /* D4：建议只填输入框，绝不替人发（点了不能自己跑一轮）。 */
  const seedClick = /closest\("#dm-empty \.dme-start"\)/.test(html)
    && /box\.value = String\(seed\.dataset\.text \|\| ""\)/.test(html);
  if (seedClick) ok("D4 空态建议只填框不发送");
  else bad("D4 建议点击", "缺 #dm-empty .dme-start 只填框的分支");

  /* D5：样式存在且窄栏居中。 */
  const styled = /#dm-empty\.dme\s*\{/.test(css) && /#dm-empty \.dme-start\s*\{/.test(css);
  if (styled) ok("D5 空态样式（窄栏居中 + 建议胶囊）");
  else bad("D5 空态样式", "ui_components.css 缺 #dm-empty 规则");
}

/* ---- L1 真窗口（可选）---- */
function cdpList() {
  return new Promise((resolve) => {
    const req = http.get("http://127.0.0.1:9333/json/list", { timeout: 800 }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (_) {
          resolve(null);
        }
      });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}

/* ---- D6 私聊占位符的两处写入都不能盖回「给 Bit Bot 发消息…」 ---- */
{
  const idx = readUiSource(REPO);
  /* 第 71 轮踩过：静态 data-i18n-ph 扫描里写了 DM 分支，但同一函数末尾还有一段
     `inp.placeholder = wavegT(room ? ... : "placeholder")` 后跑，把名字盖回去。
     两处都按 __dmWho 走才算修好。 */
  const scanHas = /if \(el\.id === "text" && window\.__dmWho && !document\.body\.classList\.contains\("v16-room-active"\)\)/.test(idx);
  const tailHas = /if \(inp\) inp\.placeholder = window\.__dmWho && !document\.body\.classList\.contains\("v16-room-active"\)/.test(idx);
  if (scanHas && tailHas) ok("D6 私聊占位符两处写入都按 __dmWho 走");
  else bad("D6 placeholder", JSON.stringify({ scanHas, tailHas }));
}

/* ---- D7 头部第二行不说名字，说职责 ---- */
{
  const u = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.js"), "utf8");
  /* job 被填成名字时（情报侦察员.job === 名字），照抄会写成「名字 · 本机运行」。 */
  const guard = /b0\.job\.trim\(\) !== String\(b0\.name \|\| ""\)\.trim\(\)/.test(u);
  if (guard) ok("D7 头部副标题在 job 等于名字时退到 description");
  else bad("D7 role fallback", "missing job!==name guard");
}

/* ---- D8 私聊空态垂直居中（不再靠 8vh 顶在上半区） ---- */
{
  const c = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");
  const center = /#log:has\(> #dm-empty\)\s*\{\s*justify-content:\s*center/.test(c);
  const noMarginTop = /#dm-empty\.dme\s*\{\s*\n\s*margin:\s*0 auto;/.test(c);
  if (center && noMarginTop) ok("D8 私聊空态由 #log 垂直居中");
  else bad("D8 dm empty centering", JSON.stringify({ center, noMarginTop }));
}

/* ---- D9 需求台顶部与会话视图同高（切视图不跳） ---- */
{
  const idx = readUiSource(REPO);
  const head80 = /\.sbi-head \{[^}]*height: 80px/.test(idx);
  const ico = /\.sbi-ico \{[^}]*width: 28px; height: 28px/.test(idx);
  const rowPad = /\.sbi-row \{[^}]*padding: 10px 10px 10px 5px/.test(idx);
  if (head80 && ico && rowPad) ok("D9 需求台顶区 80px + 图标按钮 28 + 行内距 5（正文对齐 63）");
  else bad("D9 issues head spec", JSON.stringify({ head80, ico, rowPad }));
}

/* ---- D10 需求视图右侧有自己的一栏，会话流水/输入框/提示条让位 ---- */
{
  const idx = readUiSource(REPO);
  const hasMain = /<div id="issues-main" hidden>/.test(idx);
  /* 外层主题表里的 !important 压不住普通 CSS（第 69 轮的坑），所以让位必须是内联。 */
  const inline = /for \(const sel of \["#v16-sub", "#log", "#composer", "#cfg-strip", "#to-bottom", "#content-workbench-strip"\]\)/.test(idx);
  const restore = /else el\.style\.removeProperty\("display"\)/.test(idx);
  if (hasMain && inline && restore) ok("D10 需求视图右侧自立一栏，会话区/工作台条内联让位并可还原");
  else bad("D10 issues main pane", JSON.stringify({ hasMain, inline, restore }));
}

/* ---- 第 165 轮：视图互斥补齐 —— 右栏（群资料 / 对话详情 / 电脑 / 能力）
   跟需求台、指挥台叠着会把主列挤窄；顶栏 ⋯ 在群聊里不能拿隐藏会话列表里的
   旧会话开菜单（重命名/删除会落到另一个对话）；菜单之间要互斥且 Esc 可关。 ---- */
{
  const idx = readUiSource(REPO);
  const v16 = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.js"), "utf8");
  const panelCtx = /window\.__appRailCtx = \{[\s\S]{0,400}panel: function \(\) \{ return panelValue\(\); \},[\s\S]{0,80}setPanel: setPanel,/.test(idx);
  const issuesPanel = /function syncRightPanelForIssues\(want\)/.test(idx) && /ctx\.setPanel\("none"\)/.test(idx) && /panelBeforeIssues/.test(idx);
  const cmdPanel = /let panelWasOpenOnCmd = "none";/.test(v16) && /ctxPanel\.setPanel\("none"\)/.test(v16) && /ctxBack\.setPanel\(restore\)/.test(v16);
  if (panelCtx && issuesPanel && cmdPanel) ok("D10b 需求台/指挥台收起右栏（经 __appRailCtx.setPanel 唯一写点），离开再恢复");
  else bad("D10b rail panels", JSON.stringify({ panelCtx, issuesPanel, cmdPanel }));

  const roomMenu = /function openV16RoomMenu\(roomRow\)/.test(v16)
    && /activeRoomRow && document\.body\.classList\.contains\("v16-room-active"\)/.test(v16)
    && /v16-menu-room-rename/.test(v16) && /v16-menu-room-info/.test(v16);
  const exclusive = /newMenu && !newMenu\.hidden\) newMenu\.hidden = true/.test(v16);
  const escNew = /if \(ev\.key === "Escape" && !m\.hidden\) \{ m\.hidden = true; ev\.stopPropagation\(\); \}/.test(idx)
    && /document\.addEventListener\("click", \(ev\) => \{\s*if \(!m\.hidden/.test(idx);
  if (roomMenu && exclusive && escNew) ok("D10c 群聊 ⋯ 只开群动作菜单；新建菜单捕获阶段收起且 Esc 可关");
  else bad("D10c more menu", JSON.stringify({ roomMenu, exclusive, escNew }));

  const sheetEsc = /"routine-sheet": \(\) => closeRoutineSheet\(\)/.test(idx)
    && /"pending-sheet": \(\) => closePendingSheet\(\)/.test(idx)
    && /bbSheetOpened\("routine-sheet", document\.activeElement\)/.test(idx)
    && /bbSheetOpened\("pending-sheet", document\.activeElement\)/.test(idx);
  if (sheetEsc) ok("D10d 定时任务 / 待发清单弹层接入统一弹层栈，Esc 可关");
  else bad("D10d sheet esc", JSON.stringify({ sheetEsc }));
}

/* ---- D11 主区文案三语齐（缺 key 时 wavegT 会把 key 当文案显示） ---- */
{
  const idx = readUiSource(REPO);
  const keys = ["imTitle", "imDesc", "imEmptyTitle", "imEmptyDesc"];
  const miss = keys.filter((k) => (idx.match(new RegExp("\\b" + k + ": ", "g")) || []).length < 3);
  if (!miss.length) ok("D11 需求台主区 4 条文案 cn/tw/en 齐全");
  else bad("D11 i18n keys", miss.join(","));
}

/* ---- D12 主区：有在办列在办，没有就列最近关掉的；点一行就地展开历程（第 73 轮口径） ---- */
{
  const idx = readUiSource(REPO);
  const split = /const openList = all\.filter\(\(it\) => !closedOf\(it\)\)/.test(idx) &&
    /const closedList = all\.filter\(closedOf\)/.test(idx);
  const hasOpenGate = /const hasOpen = openList\.length > 0;/.test(idx);
  /* 第 152 轮起需求视图在 features/issue_desk_view.js；第 155 轮后点行开的是「单条详情包」
     （openIssueDetailPack(it)），不再只展开时间线 —— 断言点行真的走到详情，不认死某个函数名。 */
  const opensDetail = /el\.addEventListener\("click", \(\) => openIssueDetailPack\(it\)\)/.test(idx)
    && /function openIssueDetailPack\(/.test(idx)
    && /function openIssueDetail\(/.test(idx);
  const chatFromDetail = /T\("imOpenInChat"\)/.test(idx);
  if (split && hasOpenGate && opensDetail && chatFromDetail) ok("D12 有在办列在办、没有就列最近已关；点行开单条详情包，「在对话里打开」才回对话");
  else bad("D12 main list behaviour", JSON.stringify({ split, hasOpenGate, opensDetail, chatFromDetail }));
}

/* ---- D13 评论区 → 历程段落（纯函数，四类都认，commit 能提出来） ---- */
{
  let tl = null;
  try {
    const loop = require(path.join(REPO, "scripts/issue_loop.js"));
    tl = loop.timelineOf([
      { body: "## Bot 接单：某需求\n\n**类型**：feature", createdAt: "2026-12-13T10:44:58Z", author: { login: "u" } },
      { body: "## 第 ui 轮认领\n\n巡检自动接单。", createdAt: "2026-12-13T10:45:02Z", author: { login: "u" } },
      { body: "## 证据过关，关单\n\n- commit：`4d3caf012c6edf737fa5f2650f9c43571199ad76`", createdAt: "2026-12-13T10:46:27Z", author: { login: "u" } },
      { body: "随口一句记录", createdAt: "2026-12-13T10:50:02Z", author: { login: "u" } },
    ]);
  } catch (e) {
    tl = null;
  }
  const kinds = (tl || []).map((x) => x.kind).join(",");
  const commit = (tl && tl[2] && tl[2].commit) || "";
  if (kinds === "planned,claimed,closed,note" && /^4d3caf01/.test(commit)) {
    ok("D13 timelineOf 四类齐全并提取 commit");
  } else {
    bad("D13 timelineOf", JSON.stringify({ kinds, commit }));
  }
}

/* ---- D14 packIssue 给界面的是「过程」不是「结论」 ---- */
{
  const loop = fs.readFileSync(path.join(REPO, "scripts/issue_loop.js"), "utf8");
  const has = ["created_at:", "closed_at:", "timeline,", "body: String(issue.body"].every((k) => loop.indexOf(k) !== -1);
  if (has) ok("D14 packIssue 带建单/关闭时间、正文与历程");
  else bad("D14 packIssue fields", "missing created_at/closed_at/timeline/body");
}

/* ---- D15 详情就在主区里（列表 ↔ 历程同一块地，不开弹窗） ---- */
{
  const idx = readUiSource(REPO);
  const hasDetail = /<div id="im-detail" class="im-detail" hidden><\/div>/.test(idx);
  const viaRuntime = (/rt\.call\("issue\.get", n\)|issueCall\("issue\.get", n\)/).test(idx);
  const headYield = /const headBox = document\.querySelector\("#issues-main \.im-h"\);/.test(idx);
  const backRestore = /if \(headBox\) headBox\.hidden = false;/.test(idx);
  const fold = /imClosedBtn\.addEventListener\("click"/.test(idx);
  if (hasDetail && viaRuntime && headYield && backRestore && fold) ok("D15 详情在主区内展开：issue.get + 标题让位/还原 + 已关折叠");
  else bad("D15 detail pane", JSON.stringify({ hasDetail, viaRuntime, headYield, backRestore, fold }));
}

/* ---- D17 在办为 0 但有历史单：说人话，不说这台机器是空的 ---- */
{
  const idx = readUiSource(REPO);
  const noneOnlyWhenNever = /imEmpty\.hidden = all\.length > 0;/.test(idx);
  const noneNote = /className = "im-none"/.test(idx) && /T\("imNone"\)/.test(idx) && /T\("imRecent"/.test(idx);
  const recentFive = /closedList\.slice\(0, 5\)/.test(idx);
  const noDupList = /const dup = !hasOpen;/.test(idx);
  if (noneOnlyWhenNever && noneNote && recentFive && noDupList)
    ok("D17 空态只留给「从未建单」；有历史单时给『最近关掉的 5 条』，不重复渲染一份");
  else bad("D17 empty vs none", JSON.stringify({ noneOnlyWhenNever, noneNote, recentFive, noDupList }));
}

/* ---- D18 同一件事一处口径：条数只有一个来源，按钮说动作、标签说计数 ---- */
{
  const idx = readUiSource(REPO);
  /* 主区那颗是按钮：写「展开全部 15 条」才是动作；写「已关 15 条」像一处计数，
     没人知道能点。侧栏空间窄，保留「已关 15 条 ▾」。两处数字都取自各自的
     closedList.length，不另算一份。 */
  const mainAct = /T\("imExpandAll", \{ n: closedList\.length \}\)/.test(idx);
  const sideTag = /T\("sbiClosedN", \{ n: closedList\.length \}\)/.test(idx);
  const noOwn = !/imClosedAll/.test(idx);
  /* 第 78 轮：侧栏不再复读那句动作说明（动作只在主区），折叠行只留计数。 */
  const sideFix = !/sbiNoneOpen/.test(idx);
  if (mainAct && sideTag && noOwn && sideFix)
    ok("D18 条数一处来源；主区按钮说「展开全部 N 条」、侧栏标签说「已关 N 条」");
  else bad("D18 closed copy", JSON.stringify({ mainAct, sideTag, noOwn, sideFix }));
}

/* ---- D20 卡片先读需求、再读编号；长标题不把卡片撑成三种高 ---- */
{
  const idx = readUiSource(REPO);
  const titleFirst = /el\.appendChild\(ti\);/.test(idx) && idx.indexOf("el.appendChild(ti);") < idx.indexOf('const r1 = document.createElement("div");');
  const clamp = /\.im-ti \{[^}]*-webkit-line-clamp: 2/.test(idx);
  const noFade = !/\.im-row\.is-closed \{ opacity/.test(idx);
  const sep = /className = "im-dsep"/.test(idx);
  const group = /\.im-none \{ display: flex; align-items: baseline/.test(idx);
  if (titleFirst && clamp && noFade && sep && group)
    ok("D20 卡片标题在上、2 行截断、已关只降标题色；详情元信息与历程之间有 1px 线");
  else bad("D20 row anatomy", JSON.stringify({ titleFirst, clamp, noFade, sep, group }));
}

/* ---- D21 在办几条写在标题右边：计数与列表同源，0 条不占位 ---- */
{
  const idx = readUiSource(REPO);
  /* 计数只能有一个来源：openList.length。另算一份（比如拿 all.length - closed）迟早对不上。 */
  const chip = /<span id="im-count" class="im-count" hidden><\/span>/.test(idx);
  const sameSrc = /T\("imCount", \{ n: openList\.length \}\)/.test(idx);
  const zeroNoSpace = /imCount\.hidden = !hasOpen;/.test(idx) && /\.im-count\[hidden\] \{ display: none; \}/.test(idx);
  const nearTitle = idx.indexOf('class="im-hrow"') > 0 && idx.indexOf('class="im-hrow"') < idx.indexOf('id="im-count"');
  if (chip && sameSrc && zeroNoSpace && nearTitle)
    ok("D21 在办计数在标题右侧、取 openList.length、在办 0 时 display:none 不占位");
  else bad("D21 open count chip", JSON.stringify({ chip, sameSrc, zeroNoSpace, nearTitle }));
}

/* ---- D22 侧栏不塞角色串；详情标题按语义均衡断行 ---- */
{
  const idx = readUiSource(REPO);
  /* 273 宽的侧栏放不下「产品 · 架构 · 实现 · 验收」，塞进去只会被截成省略号；
     该看分工的地方是详情顶部那行元信息。 */
  const noRoleCol = !/className = "sbi-role"/.test(idx) && !/\.sbi-role \{/.test(idx);
  const rosterInDetail = /IC\.rosterOf\(pack\.labels \|\| \[\]\)/.test(idx) && /T\("imRoles"\) \|\| "分工"/.test(idx);
  const balance = /\.im-dt \{[^}]*text-wrap: balance/.test(idx);
  if (noRoleCol && rosterInDetail && balance)
    ok("D22 侧栏行只留需求 + 编号/状态；分工进详情元信息；详情标题 text-wrap:balance");
  else bad("D22 role column / title balance", JSON.stringify({ noRoleCol, rosterInDetail, balance }));
}

/* ---- D23 需求原文按 Markdown 读，不把 `**` 与 `##` 摆成源码 ---- */
{
  const idx = readUiSource(REPO);
  const used = /imMdInto\(body, bRaw\.slice\(0, 600\)\)/.test(idx);
  const noRaw = !/body\.textContent = bRaw\.slice\(0, 600\)/.test(idx);
  const noPre = !/\.im-dbody \{[^}]*white-space: pre-wrap/.test(idx);
  const bold = /createElement\(seg\[0\] === "`" \? "code" : "strong"\)/.test(idx);
  /* 正文谁都能写：只造节点，不给 innerHTML 开门 */
  const noHtml = !/imMd(In|Into)[\s\S]{0,1600}innerHTML/.test(idx);
  const head = /className = "im-md-h"/.test(idx);
  if (used && noRaw && noPre && bold && noHtml && head)
    ok("D23 需求原文渲染成段落/小标题/列表/粗体；不用 innerHTML；不再 pre-wrap 摆源码");
  else bad("D23 markdown body", JSON.stringify({ used, noRaw, noPre, bold, noHtml, head }));
}

/* ---- D19 历程接单段用短标签，正文同标题时不重复一遍 ---- */
{
  const idx = readUiSource(REPO);
  const tl = require(path.join(REPO, "scripts", "issue_loop.js"));
  const rows = tl.timelineOf([
    { body: "## Bot 接单：某需求\n\n**类型**：feature　**状态**：已出计划", createdAt: "2026-12-13T10:44:58Z" },
  ]);
  const headOk = rows[0] && rows[0].kind === "planned" && rows[0].head === "接单 · feature" && /某需求/.test(rows[0].full || "");
  const noType = tl.timelineOf([{ body: "## Bot 接单：无类型", createdAt: "2026-12-13T10:44:58Z" }]);
  const fallback = noType[0] && noType[0].head === "接单";
  const bodyDup = /const bDup = !bRaw \|\| bRaw === tRaw \|\| bRaw\.startsWith\(tRaw\)/.test(idx);
  const hover = /h\.title = r\.full;/.test(idx);
  if (headOk && fallback && bodyDup && hover)
    ok("D19 接单段 head=「接单 · 类型」（无类型退「接单」）、原文可悬停；正文与标题重复不画第二遍");
  else bad("D19 timeline head / body dup", JSON.stringify({ headOk, fallback, bodyDup, hover }));
}

/* ---- D16 详情文案三语齐（缺 key 会把 key 当文案显示） ---- */
{
  const idx = readUiSource(REPO);
  const keys = ["imBack", "imCreated", "imClosedAt", "imTook", "imTimeline", "imOpenInChat", "imOnGitHub", "imNoTimeline", "imClosedFold", "imExpandAll", "imCount", "imRoles"];
  const miss = keys.filter((k) => (idx.match(new RegExp("\\b" + k + ": ", "g")) || []).length < 3);
  if (!miss.length) ok("D16 详情与折叠 " + keys.length + " 条文案 cn/tw/en 齐全");
  else bad("D16 detail i18n", miss.join(","));
}

(async () => {
  const pages = await cdpList();
  if (!pages || !pages.length) {
    console.log("  · L1 skipped (no CDP 9333)");
  } else {
    try {
      const { spawnSync } = require("child_process");
      const r = spawnSync(
        process.execPath,
        [
          path.join(REPO, "scripts/sim_user.mjs"),
          "eval",
          `(function(){
            const metas=[...document.querySelectorAll('#agents .sess-main .meta,#agents .bot-row .meta')]
              .map(el=>(el.textContent||'').trim()).filter(Boolean);
            const leak=metas.filter(t=>/Host FFI|已计划 Host|results applied|ADR 0002|moon run cmd\\//.test(t));
            return {n:metas.length, leak};
          })()`,
        ],
        { encoding: "utf8", timeout: 15000 },
      );
      let val = null;
      try {
        const out = JSON.parse(String(r.stdout || "").trim() || "{}");
        val = out && out.value;
      } catch (_) {
        val = null;
      }
      if (val && Array.isArray(val.leak) && val.leak.length === 0 && val.n > 0) {
        ok("L1 真窗口侧栏 meta 无 Host FFI 泄漏（n=" + val.n + "）");
      } else if (val && Array.isArray(val.leak) && val.leak.length === 0 && val.n === 0) {
        console.log("  · L1 soft: meta 为空（可能未加载 bots）");
      } else {
        bad("L1 live leak", JSON.stringify(val || { stdout: r.stdout, err: r.stderr }));
      }
    } catch (e) {
      bad("L1", e && e.message);
    }
  }

/* ---- D24 第 78 轮：0 在办时不挂「0 未关」，有单才说「N 在办」 ---- */
{
  const idx = readUiSource(REPO);
  /* 一个 0 被说三遍：胶囊「0 未关」+ 侧栏「在办的需求为 0」+ 主区「0 条不占位」。 */
  const zeroHidden = /count\.textContent = openList\.length \?/.test(idx);
  const cn = /sbiCount: "\{open\} 在办",/.test(idx);
  const tw = /sbiCount: "\{open\} 在辦",/.test(idx);
  const en = /sbiCount: "\{open\} in flight",/.test(idx);
  const noZeroWording = !/\{open\} 未关/.test(idx) && !/\{open\} 未關/.test(idx);
  if (zeroHidden && cn && tw && en && noZeroWording) ok("D24 在办 0 时不挂胶囊，>0 才说「N 在办」（三语一致）");
  else bad("D24 sidebar count spec", JSON.stringify({ zeroHidden, cn, tw, en, noZeroWording }));
}

/* ---- D25 侧栏空态只留一句，动作说明只在主区 ---- */
{
  const idx = readUiSource(REPO);
  const gone = !/sbiNoneOpen/.test(idx);
  const oneLine = /T\("sbiNoneTitle"\)/.test(idx) && !/t2\.className = "sbi-empty-d"/.test(idx);
  if (gone && oneLine) ok("D25 侧栏空态只留「在办的需求为 0」，不再与主区复读动作说明");
  else bad("D25 sidebar empty copy", JSON.stringify({ gone, oneLine }));
}

/* ---- D26 侧栏行与主区卡片同一套节奏（10/10/7 + 行间 6 + 元信息 5） ---- */
{
  const idx = readUiSource(REPO);
  const rowPad = /\.sbi-row \{[^}]*padding: 10px 10px 10px 5px; margin-bottom: 6px/.test(idx);
  const metaTop = /\.sbi-m \{ margin-top: 5px/.test(idx);
  const titleLh = /\.sbi-t \{[^}]*line-height: (?:1\.55|var\(--lh-20\))/.test(idx);
  const mainPad = /\.im-row \{[^}]*padding: 11px 14px/.test(idx);
  const mainMeta = /\.im-r1 \{ margin-top: 5px/.test(idx);
  if (rowPad && metaTop && titleLh && mainPad && mainMeta) ok("D26 侧栏行距/元信息与主区卡片对齐（上下 10、行间 6、元信息 5；文字左缘仍 16）");
  else bad("D26 row rhythm", JSON.stringify({ rowPad, metaTop, titleLh, mainPad, mainMeta }));
}

/* ---- D27 需求视图下顶栏说的是「这一屏是什么」，背景里的群不许改写它 ---- */
{
  const idx = readUiSource(REPO);
  const upd = /function updateBotPill\(name, colorSeed, avatarDataUrl\) \{[\s\S]{0,600}?contains\("v16-issues-view"\)\) return;/.test(idx);
  const room = /function showRoomInHeader\(rm\) \{[\s\S]{0,1800}?contains\("v16-issues-view"\)\) \{\s*\n\s*headerPillBeforeRoom = null;\s*\n\s*return;/.test(idx);
  if (upd && room) ok("D27 需求视图下切 Bot / 开群都不改写顶栏（也不留存错误快照）");
  else bad("D27 header pill guard", JSON.stringify({ upd, room }));
}

/* ---- 第 102 轮：侧栏 Bot 行第二行去重去噪（不重复名字、不露探活回执/定时任务回执） ---- */
{
  /* U7 探活回合不进摘要：ListMachines 问句与回执整对跳过，落到上一条真实正文 */
  const got = botLastTextFromMessages([
    { role: "user", text: "接着改已有稿子，不要新建" },
    { role: "user", text: "ListMachines" },
    { role: "assistant", text: "ListMachines: 3 registered (desktop + ios + android). Host kinds via @box_host." },
  ]);
  const allProbe = botLastTextFromMessages([
    { role: "user", text: "ListMachines" },
    { role: "assistant", text: "ListMachines: 3 registered (desktop + ios + android)." },
  ]);
  if (got === "接着改已有稿子，不要新建" && allProbe === "" && isProbeText("ListMachines") && isProbeText("ListMachines: 1") && !isProbeText("ListMachines 挺好用的")) {
    ok("U7 探活回合（ListMachines 问句/回执）不进侧栏摘要；全是探活时给空");
  } else bad("U7 probe skip", JSON.stringify({ got, allProbe }));

  /* U8 job 等于名字 → 退回 description 第一分句（不再「名字/名字」两行叠字） */
  const r1 = botRoleLineText(
    { name: "情报侦察员", job: "情报侦察员", description: "发现、核验并沉淀可用于选题的公开信息，不写成稿、不替用户下结论", tags: [] },
    false,
  );
  if (r1 === "发现、核验并沉淀可用于选题的公开信息") ok("U8 job === 名字时退回 description 首分句");
  else bad("U8 role fallback", r1);

  /* U9 真职责照旧（不误伤） */
  const r2 = botRoleLineText({ name: "公号主理人", job: "公众号运营", description: "把公众号一条线跑完…", tags: [] }, false);
  if (r2 === "公众号运营") ok("U9 真 job 原样显示");
  else bad("U9 job kept", r2);

  /* U10 标签与隐藏标记仍拼在后面；都没有给 bot；★ 前缀不影响比较 */
  const r3 = botRoleLineText({ name: "★ 写手", job: "写手", description: "你负责写稿，按 voice.md", tags: ["内容", "写作"] }, true);
  const r4 = botRoleLineText({ name: "空", job: "", description: "", tags: [] }, false);
  if (r3 === "写稿 · #内容 #写作 · hidden" && r4 === "bot") ok("U10 标签/隐藏标记保留；全空给 bot；★ 与「你负责」都剥掉");
  else bad("U10 role extras", JSON.stringify({ r3, r4 }));

  /* U11 定时任务没跑通的系统回执不进摘要（全角/半角方括号两种写法） */
  const got11 = botLastTextFromMessages([
    { role: "user", text: "接着改已有稿子" },
    { role: "assistant", text: "［定时任务 routine-cn-342950］这一轮到点没跑完：routine_bot_dispatch_failed: kernel_crashed" },
    { role: "assistant", text: "[定时任务 routine-cn-342950] 这一轮到点没跑完：x" },
  ]);
  if (got11 === "接着改已有稿子" && isHostNotice("［定时任务 x］y") && isHostNotice("[定时任务 x] y") && !isHostNotice("定时任务这个功能挺好")) {
    ok("U11 定时任务失败回执当 Host 通知跳过（正文照旧可查）");
  } else bad("U11 routine notice", JSON.stringify({ got11 }));

  /* S3 index.html 挂同一口径：isProbeText + 定时任务回执 + 在 botLastTextFromMessages 里调用 */
  const html = readUiSource(REPO);
  const idxFn = html.indexOf("function botLastTextFromMessages");
  const chunkFn = idxFn >= 0 ? html.slice(idxFn, idxFn + 1100) : "";
  const hasProbeCall = /if \(isProbeText\(txt\)\) continue;/.test(chunkFn);
  const hasProbeDef = /function isProbeText\(t\) \{[\s\S]{0,160}ListMachines/.test(html);
  const noticeRoutine = /function isHostNotice\(t\) \{[\s\S]{0,220}\[［\\\[\]定时任务/.test(html);
  if (hasProbeCall && hasProbeDef && noticeRoutine) ok("S3 index.html 同口径：探活跳过 + 定时任务回执算通知");
  else bad("S3 index.html probe/notice", JSON.stringify({ hasProbeCall, hasProbeDef, noticeRoutine }));

  /* S4 index.html botRoleLine 不再照抄 job：job === name 退 description */
  const iRole = html.indexOf("function botRoleLine(b, isHidden)");
  const chunkRole = iRole >= 0 ? html.slice(iRole, iRole + 1200) : "";
  const roleGuard = /let role = job && job !== name \? job : "";/.test(chunkRole) && /if \(!role && desc\)/.test(chunkRole);
  if (roleGuard) ok("S4 index.html botRoleLine：job === 名字退回 description 首分句");
  else bad("S4 index.html role fallback", JSON.stringify({ iRole, roleGuard }));

  /* S5 shared 真源导出齐全 */
  const shared = fs.readFileSync(path.join(REPO, "hosts/shared/sidebar_summary.js"), "utf8");
  if (/isProbeText,/.test(shared) && /botRoleLineText,/.test(shared)) ok("S5 sidebar_summary.js 导出 isProbeText / botRoleLineText");
  else bad("S5 shared exports", "missing isProbeText / botRoleLineText");
}

  console.log(`prove_sidebar_summary pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("prove_sidebar_summary ERROR " + ((e && e.stack) || e));
  process.exit(1);
});
