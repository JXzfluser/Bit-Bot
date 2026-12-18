#!/usr/bin/env node
"use strict";

/**
 * prove_agency_qa_verdict — Agency handoff-templates QA PASS/FAIL 卡已接线
 *
 * 静态层：
 *   1) stage_done 转录带 attempt / max_attempts / evidence
 *   2) 渲染层画 room-qa-card（PASS/FAIL · 第 N/3 次）
 *   3) 欢迎页 Success Metrics 清单（wc-metrics-list）
 *   4) CSS 有 is-pass / is-fail
 *
 * 负向：抹掉 room-qa-card 或 attempt 字段 ⇒ 对应断言红。
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { readUiSource } = require("./lib_ui_source");
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 200) : "")); };

console.log("Agency QA Verdict + Success Metrics proof");

const surface = fs.readFileSync(path.join(REPO, "hosts/desktop/product_surface.js"), "utf8");
const html = readUiSource(REPO);
const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.css"), "utf8");

if (/kind:\s*"stage_done"[\s\S]{0,800}attempt:/.test(surface)
  && /max_attempts:\s*3/.test(surface)
  && /evidence:/.test(surface)) {
  ok("stage_done 转录含 attempt / max_attempts / evidence");
} else {
  bad("stage_done fields", "missing attempt/max_attempts/evidence near stage_done");
}

/* 第 68 轮：标题从机器腔「【验收】FAIL · 第 3/3 次 · 第 1 棒」改成人话
   「第 1 棒没跑通 · 谁 · 第 3/3 次」。断言跟着改口径，并加不许回退到【验收】。 */
if (/className = "room-qa-card"/.test(html)
  && /这?一?步过了|步过了/.test(html)
  && /没跑通/.test(html)
  && /试了 " \+ maxA \+ " 次，到上限了|试了 " \+ attempt \+ " 次，先停下/.test(html)) {
  ok("renderRoomStageDone 画 Agency QA Verdict 卡（人话标题）");
} else {
  bad("renderRoomStageDone", "room-qa-card / 人话 PASS/FAIL / attempt 文案缺失");
}

/* 负向：机器腔「【验收】PASS|FAIL」不许回到界面上。 */
if (/["']【验收】(PASS|FAIL)/.test(html)) {
  bad("机器腔回归", "【验收】PASS/FAIL 又回到 index.html");
} else {
  ok("没有【验收】PASS/FAIL 机器腔");
}

/* 第 68 轮：一次失败只留一块。吸收函数必须存在，且先落位再吸收
   （没插进 DOM 时 previousElementSibling 是 null —— 上一轮就踩在这）。 */
const absFn = html.indexOf("function roomAbsorbFailureNeighbors");
const inOrder =
  /roomAppend\(card\);\s*\n\s*roomAbsorbFailureNeighbors\(card, reason, who\);/.test(html);
if (absFn > 0 && inOrder) {
  ok("失败块收敛：先 roomAppend 再 roomAbsorbFailureNeighbors");
} else {
  bad("失败块收敛", "吸收函数缺失或顺序反了（先收后落位会恒为 null）");
}

if (/wc-metrics-list/.test(html) && /成功标准/.test(html) && /wc-metrics-head/.test(html)) {
  ok("欢迎页 Success Metrics 清单已接线");
} else {
  bad("welcome metrics", "wc-metrics-list / 成功标准 missing");
}

if (/room-qa-card\.is-pass/.test(css) && /room-qa-card\.is-fail/.test(css) && /wc-metrics-list/.test(css)) {
  ok("CSS：QA 卡 pass/fail + metrics 列表");
} else {
  bad("css", "room-qa / wc-metrics rules missing");
}

/* 负向：抹掉卡类名应红 */
{
  const wiped = html.replace(/room-qa-card/g, "room-stage-old");
  if (/className = "room-qa-card"/.test(wiped)) bad("INJ wipe qa-card still green", "断言没牙");
  else ok("INJ：抹掉 room-qa-card 后主判据会红");
}

/* ---- 第 103 轮：失败态只说一次，只指向真实存在的动作；不再教一个不存在的命令 ---- */
{
  const iBar = html.indexOf("function roomNextStepBar");
  const bar = iBar >= 0 ? html.slice(iBar, iBar + 5200) : "";
  /* 1) 下一步条：失败也用 roomNextStopped（「停在谁，接下来由你定」），失败事实留给红卡 */
  const nextUsesPlain = /wavegT\("roomNextStopped"\)\.replace\("\{name\}", who\)/.test(bar) && !/roomNextStoppedBad/.test(bar);
  const noBadKey = !/roomNextStoppedBad/.test(html);
  /* 2) 失败提示只给动作：不复读「没跑通/报错」，三语齐 */
  /* 第 133 轮（走查 P0-1）：提示改成「一键重来」，不再出现「重派」行话。 */
  const hintCn = /roomNextFailedHint: "点右侧「让它重写一次」就能重来。",/.test(html);
  const hintTw = /roomNextFailedHint: "點右側「讓它重寫一次」就能重來。",/.test(html);
  const hintEn = /roomNextFailedHint: "Click “Ask it to rewrite once” on the right to try again.",/.test(html);
  const noRestate = !/roomNextFailedHint: "[^"]*(没跑通|沒跑通|报错|報錯|did not finish)/.test(html);
  if (nextUsesPlain && noBadKey && hintCn && hintTw && hintEn && noRestate) {
    ok("第 103 轮：下一步条失败时不复读失败（只用 roomNextStopped；提示只留「重派」动作，三语齐）");
  } else {
    bad("R103 next-step dedup", JSON.stringify({ nextUsesPlain, noBadKey, hintCn, hintTw, hintEn, noRestate }));
  }

  /* 3) 「重跑第 N 棒」/“rerun hop N” 从没有处理器 —— 不许再出现在界面文案与升级行里 */
  const deadCn = /重跑第/.test(html) || /重跑第/.test(surface);
  const deadEn = /rerun hop/i.test(html);
  if (!deadCn && !deadEn) ok("第 103 轮：不再提示不存在的「重跑第 N 棒」/“rerun hop N”");
  else bad("R103 dead command", JSON.stringify({ deadCn, deadEn }));

  /* 4) 红卡升级提示与升级卡提示都指向下面真实存在的「回复 X」按钮 / 回复一句 */
  /* 第 133 轮（走查 P0-1）：失败卡 tip 改指向「让它重写一次」一键按钮。 */
  const tipReal = /试了 " \+ maxA \+ " 次还是没跑通。点下面「让它重写一次」再来一遍。/.test(html);
  const gateCn = /gateTipRetry: "改完要求后，在下面回复一句再试。",/.test(html);
  const gateTw = /gateTipRetry: "改完要求後，在下面回覆一句再試。",/.test(html);
  const gateEn = /gateTipRetry: "Adjust the request, then reply below to try again.",/.test(html);
  if (tipReal && gateCn && gateTw && gateEn) ok("第 103 轮：红卡升级提示指向「回复 {who}」按钮；升级卡 gateTipRetry 三语改成真实动作");
  else bad("R103 red-card tip", JSON.stringify({ tipReal, gateCn, gateTw, gateEn }));

  /* 5) 后端升级行同样不再教死命令，且仍以【升级给人】开头（吸收逻辑与红卡去重靠它） */
  const escLine = /【升级给人】第 " \+ \(hop \+ 1\) \+ " 步/.test(surface) && /然后在群里回复一句再试。/.test(surface) && !/回复「重跑第/.test(surface);
  if (escLine) ok("第 103 轮：后端升级行仍以【升级给人】开头，文案改为「在群里回复一句再试」");
  else bad("R103 escalation line", JSON.stringify({ escLine }));

  /* 负向：把死命令塞回去，判据必须红 */
  const reinjected = html.replace("改完要求后，在下面回复一句再试。", "改完要求，或回复「重跑第 N 棒」再试。");
  if (/重跑第/.test(reinjected)) ok("INJ：塞回「重跑第 N 棒」后死命令判据会红");
  else bad("INJ R103", "死命令判据没牙");
}

/* ---- 第 133 轮（第七轮实际使用价值走查 P0-1）：一句话 → 成稿 软约定 + 保留已生成 + 一键重试 ---- */
{
  const orch = fs.readFileSync(path.join(REPO, "hosts/desktop/room_orchestrator.js"), "utf8");
  const soft = /soft_handoff/.test(orch) && /code:\s*"handoff_parser_missing"/.test(orch)
    && !/code:\s*"missing_handoff"/.test(orch.split("function checkContentRules")[1] || "");
  if (soft) ok("P0-1 编排层：缺收尾只记 soft_handoff（不再判 missing_handoff）；解析器缺失才硬失败");
  else bad("P0-1 soft handoff", JSON.stringify({ soft }));

  const keep = /res\.failed_draft\s*=\s*draftNow\.slice\(0,\s*4000\)/.test(surface)
    && /draft:\s*res\.failed_draft/.test(surface)
    && /soft_handoff:\s*st\.soft_handoff/.test(surface);
  if (keep) ok("P0-1 执行层：失败保留 failed_draft，stage_done 带 soft_handoff / draft");
  else bad("P0-1 keep draft", JSON.stringify({ keep }));

  const strat = /【补交 2\/3 · 只补收尾】/.test(surface) && /【补交 3\/3 · 换个写法】/.test(surface)
    && /【质量闸重试 3\/3 · 换个做法】/.test(surface) && /attemptsUsed === 2/.test(surface);
  if (strat) ok("P0-1 重试换策略：attempt 2/3 用不同提示，不再同一句话连撞 3 次");
  else bad("P0-1 retry strategy", JSON.stringify({ strat }));

  const ui = /function roomRetryFailedStage/.test(html) && /room-qa-retry/.test(html)
    && /room-qa-draft/.test(html) && /roomFailRetryPrompt:/.test(html)
    && /roomFailDraftTitle:/.test(html);
  if (ui) ok("P0-1 界面：失败卡一键「让它重写一次」+ 已生成内容折叠可复制");
  else bad("P0-1 failure card UI", JSON.stringify({ ui }));

  const jargon = /重派/.test(html);
  const handoffHeadLeak = /handoffHead: "[^"]*(【交接】|交接|下一棒)/.test(html);
  const exampleLeak = /hopFailExample[\s\S]{0,400}(下一棒|【交接】)/.test(html);
  if (!jargon && !handoffHeadLeak && !exampleLeak) ok("P0-1 界面不再出现「交接 / 下一棒 / 重派」行话");
  else bad("P0-1 UI jargon", JSON.stringify({ jargon, handoffHeadLeak, exampleLeak }));

  /* 三语键集一致：三处都要有 roomFailRetryOnce / roomFailRetryPrompt / roomFailDraftTitle */
  const kCount = (k) => (html.match(new RegExp(k + ":", "g")) || []).length;
  const three = kCount("roomFailRetryOnce") === 3 && kCount("roomFailRetryPrompt") === 3
    && kCount("roomFailDraftTitle") === 3 && kCount("roomFailDraftCopy") === 3;
  if (three) ok("P0-1 新增三语键在 zh-CN / zh-TW / en 三处齐全");
  else bad("P0-1 i18n keys", JSON.stringify({ once: kCount("roomFailRetryOnce"), prompt: kCount("roomFailRetryPrompt"), title: kCount("roomFailDraftTitle") }));
}

/* ---- 第 135 轮（第八轮实际使用走查 G-01 / G-02）：坏链不再误杀 + 草稿一键可用 + 重试口径统一 ---- */
{
  const orch = fs.readFileSync(path.join(REPO, "hosts/desktop/room_orchestrator.js"), "utf8");
  /* G-01：解析器先按 Markdown 拆 [文字](目标)，裸 URL 遇非 ASCII 截断再判 */
  const markdownAware = /\[([^\]]*)\]\(([^)]*)\)/g.test(orch) && /stripTrail/.test(orch)
    && /到第一个非 ASCII 字符就断/.test(orch);
  if (markdownAware) ok("G-01 链接校验：先拆 Markdown 链接、裸 URL 遇中文截断，正常中文散文里的链接不再误杀");
  else bad("G-01 url parser", JSON.stringify({ markdownAware }));

  /* G-01 行为：真实成稿里的链接形态（URL 后紧跟中文句号与文字）不再算坏链 */
  let ro = null;
  try { ro = require(path.join(REPO, "hosts/desktop/room_orchestrator.js")); } catch (_) {}
  const realShape = "事实依据：`[https://www.qbitai.com/2026/12/516713.html](https://www.qbitai.com/2026/12/516713.html)`。文中两段引语原样取自该文。";
  const contract = { dir: "05-publish", file: "{date}-r135-check.md", rules: { min_chars: 80, must_include: ["事实依据"], min_urls: 1, no_broken_urls: true, must_include_sections: [{ label: "正文", min_chars: 40 }, "事实依据", "仍需确认"] } };
  const bodyOk = "正文\n\n" + "通用大模型是地基，不是整栋楼。".repeat(6) + "\n\n事实依据\n\n" + realShape + "\n\n仍需确认\n\n" + "S0/S1/S2 三层划分是否为自有术语、MEET2027 演讲日期需与主办方页面核对。".repeat(2);
  const bodyBad = bodyOk.replace(realShape, "事实依据：[https://openai.com/x）与中文](https://openai.com/x）与中文) 以及正常说明文字凑够这一节的长度要求。");
  let vOk = null, vBad = null;
  try {
    vOk = ro && ro.judgeStage ? ro.judgeStage({ text: bodyOk, contract, dataRoot: "/tmp/r135-gate", roomTitle: "t", botName: "内容主笔" }) : null;
    vBad = ro && ro.judgeStage ? ro.judgeStage({ text: bodyBad, contract, dataRoot: "/tmp/r135-gate", roomTitle: "t", botName: "内容主笔" }) : null;
  } catch (_) {}
  if (vOk && vOk.pass === true && vBad && vBad.pass === false) ok("G-01 行为：正常 Markdown 链接放行，真带中文的坏链仍判红");
  else bad("G-01 url behavior", JSON.stringify({ ok: vOk && { pass: vOk.pass, code: vOk.code, reason: vOk.reason }, bad: vBad && { pass: vBad.pass, code: vBad.code } }));

  /* G-01：坏链/链接数问题纳入质量闸重试（没到上限别停）；失败卡有「用这篇·存为草稿」 */
  const retryLinks = /missing_handoff: 1, broken_urls: 1, too_few_urls: 1, too_few_unique_urls: 1/.test(surface);
  const adopt = /roomFailAdoptDraft/.test(html) && /roomAdoptDraftToWx/.test(html)
    && /roomDraftArticle/.test(html) && /action: "draft"/.test(html) && /room-qa-adopt/.test(css);
  if (retryLinks && adopt) ok("G-01：坏链类问题自动重试到上限；失败卡带草稿时主按钮「用这篇 · 存为草稿」落进产物");
  else bad("G-01 adopt/retry", JSON.stringify({ retryLinks, adopt }));

  /* G-02：统一 n/m 口径 + 一键重写走系统行不当用户消息 */
  const unified = /stoppedEarly/.test(html) && /hitCeiling/.test(html)
    && /试了 " \+ maxA \+ " 次，到上限了/.test(html)
    && /试了 " \+ attempt \+ " 次，先停下/.test(html)
    && !/第 " \+ attempt \+ " 次尝试（最多 "/.test(html);
  const sysRetry = /sendRoomTurn\(promptText, \{ internal: true, note \}\)/.test(html)
    && /if \(!o\.internal\) renderRoomUser/.test(html)
    && /transcript_entry\.kind = "system"/.test(surface)
    && /internal: Boolean\(opts\.internal\)/.test(fs.readFileSync(path.join(REPO, "hosts/shared/room_dispatch.js"), "utf8"));
  if (unified && sysRetry) ok("G-02：次数口径统一（试了 n 次/上限 m/为什么先停）；一键重写落系统行而非用户气泡");
  else bad("G-02 retry copy/system row", JSON.stringify({ unified, sysRetry }));

  const kCount = (k) => (html.match(new RegExp(k + ":", "g")) || []).length;
  const adoptKeys = ["roomFailAdoptDraft", "roomFailAdopting", "roomFailAdopted", "roomFailAdoptedToast", "roomFailAdoptFailed"];
  const three = adoptKeys.every((k) => kCount(k) === 3);
  if (three) ok("G-01 新增三语键在 zh-CN / zh-TW / en 三处齐全");
  else bad("G-01 i18n keys", JSON.stringify(adoptKeys.map((k) => [k, kCount(k)])));
}

/* ---- 第 136 轮（第八轮实际使用走查 G-03 / G-04）：开聊必回到对话可见开场白 + 草稿去嵌套滚动 ---- */
{
  /* G-03：openAssistantPackChat 在另一个 <script> 作用域，原先 typeof setView 恒 undefined。
     现在走 IIFE 导出的 window.__bitbotSetView + DOM 兜底，转录前后各切一次并滚到底。 */
  const start = html.indexOf("async function openAssistantPackChat");
  const fn = start >= 0 ? html.slice(start, start + 4200) : "";
  const exported = /window\.__bitbotSetView = setView;/.test(html);
  const callsGlobal = /window\.__bitbotSetView\("chats"\)/.test(fn);
  const domFallback = /classList\.remove\("v16-issues-view"\)/.test(fn) && /issues-main/.test(fn)
    && /removeProperty\("display"\)/.test(fn) && /scrollTop = lg\.scrollHeight/.test(fn);
  const calledTwice = (fn.match(/ensureChatView\(\);/g) || []).length >= 2;
  const greetBeforeSwitch = fn.indexOf("sessions.append") >= 0 && fn.indexOf("sessions.append") < fn.indexOf("ensureChatView();");
  if (exported && callsGlobal && domFallback && calledTwice && greetBeforeSwitch) {
    ok("G-03：「用它开聊」走真正的 setView（IIFE 导出）+ DOM 兜底，开场白先落盘，切视图在转录前后各一次并滚到底");
  } else {
    bad("G-03 open chat view switch", JSON.stringify({ exported, callsGlobal, domFallback, calledTwice, greetBeforeSwitch }));
  }

  /* G-03 根因：ui_v16.syncIdentity 在没有 activeRoom（composerRoom 为空）时不能按胶囊名字反查群行，
     否则退出群聊后 restoreHeaderIdentity 把胶囊还原成群名，切视图时又把旧群认回来、重新 openRoomChat。 */
  const v16js = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.js"), "utf8");
  const syncStart = v16js.indexOf("const roomRow = activeRoom");
  const noNameFallback = syncStart >= 0 && /^const roomRow = activeRoom\s*\?/.test(v16js.slice(syncStart, syncStart + 40).replace(/\n\s*/g, " "))
    && !/const roomRow = \(activeRoom[\s\S]{0,240}\n\s*\|\| \[\.\.\.document\.querySelectorAll\("#room-list \.sess-row"\)\]\.find\(\(row\) => \{/.test(v16js.slice(syncStart, syncStart + 420));
  const exitsBeforeLoad = fn.indexOf("exitRoomChat()") >= 0 && fn.indexOf("exitRoomChat()") < fn.indexOf("await loadActiveSessionTranscript()");
  if (noNameFallback && exitsBeforeLoad) {
    ok("G-03：无活跃群时 syncIdentity 不再按名字误认回旧群（修复开聊后又弹回旧群转录），且先退群再加载新会话");
  } else {
    bad("G-03 room fallback", JSON.stringify({ noNameFallback, exitsBeforeLoad }));
  }

  /* G-03 入口覆盖：内置包、已装包、弹层里的「用它开聊」都走同一个 openAssistantPackChat */
  const entryCount = (html.match(/openAssistantPackChat\(p\)/g) || []).length;
  const singleFn = /function caPackChatBtn\(p\)/.test(html) && /openAssistantPackChat\(p\)\.finally/.test(html);
  if (entryCount >= 1 && singleFn) ok("G-03：所有「用它开聊」入口共用 caPackChatBtn → openAssistantPackChat 一条导航路径");
  else bad("G-03 entry points", JSON.stringify({ entryCount, singleFn }));

  /* G-04：草稿整卡展开去嵌套滚动；复制按钮在展开区顶部；展开时自动收起底部价值条；收起态压成一行 */
  const cssTxt = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.css"), "utf8");
  const noInnerScroll = /body\.grok-ui #log \.room-qa-draft-body \{[^}]*max-height: none;[^}]*overflow: visible;/s.test(cssTxt);
  const toolsTop = /room-qa-draft-tools/.test(html) && /room-qa-draft-tools/.test(cssTxt)
    && /tools\.appendChild\(copy\);[\s\S]{0,200}fold\.appendChild\(pre\)/.test(html);
  const autoFold = /fold\.addEventListener\("toggle"/.test(html) && /classList\.contains\("is-folded"\) && wb\) wb\.click\(\)/.test(html);
  const compactFold = /#content-workbench-strip\.is-folded \.wb-actions/.test(html) && /workbench-strip\.is-folded \{[^}]*padding: 6px 12px/.test(html);
  if (noInnerScroll && toolsTop && autoFold && compactFold) {
    ok("G-04：草稿去 240px 内层滚动（整卡展开）、复制在顶部、展开时自动收起价值回填条、收起态压成一行");
  } else {
    bad("G-04 draft/strip", JSON.stringify({ noInnerScroll, toolsTop, autoFold, compactFold }));
  }

  /* ===== 第 137 轮（第八轮走查 G-05 / G-06 / G-07） ===== */
  const ccJs = fs.readFileSync(path.join(REPO, "hosts/desktop/command_center.js"), "utf8");
  const surfaceJs = fs.readFileSync(path.join(REPO, "hosts/desktop/surface.js"), "utf8");
  const mainJs = fs.readFileSync(path.join(REPO, "hosts/desktop/main.js"), "utf8");
  const hbMod = require(path.join(REPO, "hosts/shared/wechat_human_board.js"));
  const rnMod = require(path.join(REPO, "hosts/shared/routine_name.js"));

  /* G-05：主 CTA 打开待发清单；群聊首屏旧失败轮折叠成「历史 N 轮没跑通」 */
  const pendingSheetHtml = html.indexOf('id="pending-sheet"') >= 0 && html.indexOf('id="routine-sheet"') >= 0;
  const ctaOpensPending = /dataset\.mode === "pending"[\s\S]{0,140}openPendingSheet\(\)/.test(html) && /查看待发清单 · /.test(html);
  const oldFailFold = /const oldFails = \[\]/.test(html) && /classList\.add\("room-old-fails"\)|className = "room-old-fails"/.test(html)
    && /t\("roomOldFailsSummary", \{ n: String\(oldRounds\) \}\)/.test(html) && /renderRoomStageDone\(oe, oldBody\)/.test(html)
    && /\.room-old-fails/.test(fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.css"), "utf8"));
  if (pendingSheetHtml && ctaOpensPending && oldFailFold) {
    ok("G-05：欢迎主 CTA 改成打开待发清单（不再落进旧红卡群聊），旧失败轮折叠成「历史 N 轮没跑通」折叠组");
  } else {
    bad("G-05 CTA / old failures", JSON.stringify({ pendingSheetHtml, ctaOpensPending, oldFailFold }));
  }

  /* G-06：待发唯一定义 = 可发但未发（draft_box + local_ready），四态列清；全站同一份数据同一个数 */
  const invSample = hbMod.pendingInventory({
    articles: [
      { id: "a", title: "草稿箱稿", who: "you", status: "已在微信草稿箱" },
      { id: "b", title: "本机排版稿", who: "bot", status: "本机已排版（还没推进草稿箱）" },
      { id: "c", title: "缺件稿", who: "you", status: "箱里那版缺件" },
      { id: "d", title: "已发稿", who: "done", status: "已发布" },
      { id: "e", title: "在写稿", who: "bot", status: "初稿写好了" },
    ],
  });
  const labelsSample = invSample.items.map((x) => x.label).join(",");
  const invOk = invSample.total === 2 && invSample.draft_box === 1 && invSample.local_ready === 1
    && invSample.broken === 1 && invSample.published === 1 && invSample.writing === 1
    && /已进微信草稿箱/.test(labelsSample) && /本机已排版/.test(labelsSample) && /缺件/.test(labelsSample) && /已发布/.test(labelsSample);
  const oneSource = /function pendingInventoryOf\(board\)/.test(html)
    && /hb && typeof hb\.pendingInventory === "function"\) return hb\.pendingInventory/.test(html)
    && /pendingInventoryOf\(board \|\| \{ ok: false \}\)/.test(html)
    && /hb && typeof hb\.pendingInventory === "function"\) inv = hb\.pendingInventory\(board\)/.test(ccJs)
    && /hb && typeof hb\.pendingInventory === "function"\) inv = hb\.pendingInventory\(board\)/.test(surfaceJs)
    && !/articles\.slice\(0, 4\)/.test(ccJs)
    && /查看全部待发（/.test(ccJs)
    && /__bbOpenPendingSheet/.test(ccJs);
  if (invOk && oneSource) {
    ok("G-06：「待发」= 可发但未发（草稿箱+本机已排版），逐篇列清已发布/已进微信草稿箱/本机已排版/缺件；欢迎页/指挥台/今日卡/待发清单共用 pendingInventory，同一个 N");
  } else {
    bad("G-06 pending inventory", JSON.stringify({ invOk, oneSource, labelsSample }));
  }

  /* G-07：定时任务白话名、真实清单页、守护未开黄条 + 一键开启 */
  const plainName = rnMod.routinePlainName({ prompt: "接着改已有稿子，不要新建：id 是 2026-12-12-abcd 那篇，按审稿意见改" });
  const plainName2 = rnMod.routinePlainName({ prompt: "每天 21:00 做一次今日复盘，总结今天做成的事" });
  const nameOk = plainName === "改旧稿进草稿箱" && plainName2 === "每日复盘" && !/id\s*是/.test(plainName);
  const ccName = /function cmdRoutineName\(r\)/.test(ccJs) && /var dutyName = cmdRoutineName\(r2\)/.test(ccJs);
  const railName = /prompt\.textContent = routinePlainNameOf\(r\)/.test(html);
  const allSheet = /data-cmd-all-routines="1"/.test(ccJs) && /window\.__bbOpenRoutineSheet\(\)/.test(ccJs)
    && /window\.__bbOpenRoutineSheet = openRoutineSheet/.test(html)
    && /id="routine-sheet"/.test(html) && /rs-group/.test(html) && /routinePlainNameOf\(r\)/.test(html);
  const daemonWarn = /daemonWarnOff: "定时任务没开启，任务不会按时跑"/.test(html) && /daemonWarnTurnOn: "一键开启"/.test(html) && /t\("daemonWarnOff"\)/.test(html)
    && /st\.desktop_sweep === true/.test(html) && /desktop_sweep: Boolean\(desktopSweepTimer\)/.test(mainJs)
    && /ensureRoutineDaemon\(\{ manual: true \}\)/.test(mainJs)
    && /window\.__bbRenderDaemonWarn = renderDaemonWarn/.test(html)
    && /window\.__bbRenderDaemonWarn\(document\.getElementById\("cmd-daemon-warn"\)\)/.test(ccJs)
    && /renderDaemonWarn\(warn\)\.catch/.test(html)
    && /alive: routineDaemonAlive\(\)/.test(mainJs)
    && /id="cmd-daemon-warn"/.test(html);
  if (nameOk && ccName && railName && allSheet && daemonWarn) {
    ok("G-07：定时任务用白话任务名（「改旧稿进草稿箱」/「每日复盘」）；「查看全部定时任务」开真实清单页；routine daemon 未跑时黄条「定时任务现在不会按时跑 · 一键开启」");
  } else {
    bad("G-07 routines", JSON.stringify({ nameOk, ccName, railName, allSheet, daemonWarn, plainName, plainName2 }));
  }


  /* ===== 第 138 轮（第八轮走查 G-08 / G-09 / G-10） ===== */
  const teMod = require(path.join(REPO, "hosts/shared/turn_evidence.js"));
  const atcMod = require(path.join(REPO, "hosts/shared/assistant_turn_context.js"));
  const ipMod = require(path.join(REPO, "hosts/shared/issue_progress.js"));
  const preloadJs = fs.readFileSync(path.join(REPO, "hosts/desktop/preload.js"), "utf8");
  const issueLoopJs = fs.readFileSync(path.join(REPO, "scripts/issue_loop.js"), "utf8");
  const runtimeJs = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");

  /* G-08：崩溃自恢复（非正常退出检测 + 子进程崩溃通知 + 恢复条 + 上次位置 + 端口等待重试） */
  const crashMain = /app\.on\("child-process-gone"/.test(mainJs)
    && /app\.on\("render-process-gone"/.test(mainJs)
    && /function initCrashRecovery\(\)/.test(mainJs)
    && /writeRunState\(\{ running: false/.test(mainJs)
    && /function waitPortRelease\(port, timeoutMs\)/.test(mainJs)
    && /EADDRINUSE/.test(mainJs)
    && /bitbot:recovery:take/.test(mainJs) && /bitbot:recovery:markActive/.test(mainJs);
  const crashPreload = /recovery: \{[\s\S]{0,400}take: \(\) => invoke\("bitbot:recovery:take"\)/.test(preloadJs)
    && /onNotice: \(cb\)/.test(preloadJs);
  const crashUi = /id = "recovery-bar"/.test(html) && /recoveryTitle: "已恢复，刚才那轮中断，可以接着跑"/.test(html)
    && /recoveryChildTitle: "刚才界面进程崩了一下，已自动恢复；中断那轮可以接着跑"/.test(html)
    && /recoveryResume: "去接着跑"/.test(html)
    && /window\.__bbMarkActive = function/.test(html)
    && /active_room: composerRoom && composerRoom\.id/.test(html)
    && /R\.take\(\)\.then/.test(html)
    && /\.recovery-bar \{/.test(html);
  if (crashMain && crashPreload && crashUi) {
    ok("G-08：崩溃自恢复 —— 非正常退出写 run_state 并在下次启动提示「已恢复，刚才那轮中断，可以接着跑」；GPU/渲染子进程崩溃记一笔并通知页面；记录上次群聊/会话可一键回去；启动先等 18765 释放并退避重试 listen");
  } else {
    bad("G-08 crash recovery", JSON.stringify({ crashMain, crashPreload, crashUi }));
  }

  /* G-09：助理回复依据 + 助理包 style/skills/routines 真正注入 + 诚实规则 */
  const evSample = teMod.turnEvidenceFromResult({
    host_results: [
      { kind: "fs_read", ok: true, command: "data/wechat-mp/config.json" },
      { kind: "wechat_mp", ok: true, stdout: JSON.stringify({ action: "status" }) },
      { kind: "mcp_call", ok: false, error: "denied" },
    ],
  });
  const evEmpty = teMod.turnEvidenceFromResult({ host_results: [] });
  const evOk = evSample.items.length === 3 && evSample.items[0].kind === "fs_read"
    && evSample.items[1].kind === "wechat" && evSample.items[2].ok === false
    && evEmpty.items.length === 0;
  const prefix = atcMod.buildAssistantTurnPrefix(
    { id: "builtin.media-content-team", name: "内容团队", job: "内容主编" },
    {
      id: "builtin.media-content-team",
      name: "内容团队",
      skills: ["skills/content-team.md"],
      assistant: { style: "先给结论，短句", routines: [{ title: "每周选题", cron: "0 9 * * 1" }] },
    },
  );
  const prefixOk = /先给结论，短句/.test(prefix) && /skills\/content-team\.md/.test(prefix)
    && /每周选题/.test(prefix) && /不要声称已经替用户设置好定时任务/.test(prefix)
    && /只有本轮真的调用了工具/.test(prefix) && /不要编造已经检查过的东西/.test(prefix);
  const evWiredMain = /turnEvidenceFromResult\(result\)/.test(mainJs) && /toStore\[i\]\.evidence = ev/.test(mainJs)
    && /buildAssistantTurnPrefix\(ameta, pack\)/.test(mainJs)
    && mainJs.includes('const prefix = buildAssistantTurnPrefix(ameta, pack)') && mainJs.includes('turnText = prefix + "\\n\\n[用户这轮说的]\\n" + turnText')
    && /let turnText = String\(text \|\| ""\)/.test(mainJs);
  const sessionsJs = fs.readFileSync(path.join(REPO, "hosts/desktop/sessions.js"), "utf8");
  const evPersist = /row\.evidence = \{ items: evItems, count: evItems\.length \}/.test(sessionsJs);
  const mainJsEv = fs.readFileSync(path.join(REPO, "hosts/desktop/main.js"), "utf8");
  const evIpc = /bitbot:sessions:append[\s\S]{0,1400}evidence: \{[\s\S]{0,400}kind: String\(it\.kind/.test(mainJsEv);
  const evUi = /function renderMsgEvidence\(rowEl, ev\)/.test(html)
    && /if \(m\.role !== "user" && m\.evidence\) renderMsgEvidence\(restoredRow, m\.evidence\)/.test(html)
    && /evidenceNone: "依据：这一轮没有读文件，也没有调用连接或命令"/.test(html)
    && /msg-evidence/.test(html);
  if (evOk && prefixOk && evWiredMain && evUi && evPersist && evIpc) {
    ok("G-09：每条助理回复落库带「依据」（读了哪些文件/调了哪个连接/是否失败；没调用就明说没有）；助理包会话真正注入 style/skills/routines + 诚实规则（没真查不许说我去查）");
  } else {
    bad("G-09 evidence / assistant context", JSON.stringify({ evOk, prefixOk, evWiredMain, evUi, evPersist, evIpc, prefix }));
  }

  /* G-10：在办需求进度说明 + 催办/取消 */
  const p57 = ipMod.issueProgressOf({
    number: 57, state: "OPEN", created_at: "2026-12-16T14:56:53Z",
    labels: ["bot:building", "req"],
    timeline: [
      { at: "2026-12-16T14:59:43Z", author: "JXzfluser", kind: "planned", head: "接单 · feature" },
      { at: "2026-12-16T14:59:47Z", author: "JXzfluser", kind: "claimed", head: "第 runtime 轮认领" },
    ],
  }, Date.parse("2026-12-17T22:25:00+08:00"));
  const pRecent = ipMod.issueProgressOf({
    number: 58, state: "OPEN", created_at: "2026-12-17T21:00:00+08:00",
    labels: ["bot:building"], timeline: [{ at: "2026-12-17T21:01:00+08:00", kind: "claimed", head: "认领" }],
  }, Date.parse("2026-12-17T22:25:00+08:00"));
  const pClosed = ipMod.issueProgressOf({ number: 56, state: "CLOSED", labels: ["bot:done"] }, Date.now());
  const progOk = p57.status === "waiting_start" && p57.stale === true && p57.next === "nudge_or_cancel"
    && pRecent.status === "starting" && pClosed.status === "closed";
  const progUi = /window\.__bitbotIssueProgress/.test(html) && /function enrichRowProgress\(rowEl, it\)/.test(html)
    && /line\.className = "im-prog"/.test(html) && /className = "im-progcard"/.test(html)
    && /function issueActionButtons\(pack, rowMode\)/.test(html)
    && /issueActionButtons\(it, true\)/.test(html) && /issueActionButtons\(pack, false\)/.test(html)
    && /issueCall\("issue\.nudge", num\)/.test(html)
    && /issueCall\("issue\.cancel", num\)/.test(html)
    && /imProg_waiting_start: "已认领，还没开始动手"/.test(html)
    && /imNudge: "催一下"/.test(html) && /imCancel: "取消这单"/.test(html)
    && /issue_progress\.js/.test(html);
  const progBackend = /case "nudge": return cmdNudge\(args\)/.test(issueLoopJs)
    && /case "cancel": return cmdCancel\(args\)/.test(issueLoopJs)
    && /function cmdNudge\(args\)/.test(issueLoopJs) && /function cmdCancel\(args\)/.test(issueLoopJs)
    && /methods\.set\("issue\.nudge"/.test(runtimeJs) && /methods\.set\("issue\.cancel"/.test(runtimeJs)
    && /method === "issue\.nudge"/.test(mainJs) && /method === "issue\.cancel"/.test(mainJs);
  if (progOk && progUi && progBackend) {
    ok("G-10：在办需求显示当前进度（#57 →「已认领，还没开始动手」+ 最近动作 + 下一步）；详情卡可「催一下」/二次确认「取消这单」，CLI/runtime/本地 IPC 三路打通");
  } else {
    bad("G-10 issue progress", JSON.stringify({ progOk, progUi, progBackend, p57, pRecent }));
  }

  /* 第 139 轮（第七轮小文案 3 条）：发布前核对说差几项、成功标准说人话、需求卡讲清建单/忽略 */
  try {
    const plainSrc = (html.match(/function mkPlainText\(x\) \{[\s\S]*?\n    \}/) || [])[0] || "";
    const plainFn = plainSrc ? new Function("return (" + plainSrc + ")")() : null;
    const tonightTxt = plainFn ? plainFn("草稿箱有 `media_id`；对话写出「凭证：…」；未群发") : "";
    const weekTxt = plainFn ? plainFn("五棒过验收；每棒有【交接】；至少 1 篇进待发") : "";
    const incidentTxt = plainFn ? plainFn("指出卡点闸口 + 一个今晚可做修复动作") : "";
    const plainOk = tonightTxt === "草稿箱里有这篇；还没群发" && !/media_id|凭证|五棒|交接|每棒/.test(tonightTxt)
      && /五步都通过检查/.test(weekTxt) && /至少 1 篇进待发/.test(weekTxt) && !/五棒|每棒|【交接】/.test(weekTxt)
      && /卡在哪一步/.test(incidentTxt) && !/卡点闸口/.test(incidentTxt);
    const rcSrc = (html.match(/function rcVerdictPlain\(rc\) \{[\s\S]*?\n    \}/) || [])[0] || "";
    const rcFn = rcSrc ? new Function("return (" + rcSrc + ")")() : null;
    const rcOne = rcFn ? rcFn({ verdict: "NEEDS WORK", checks: [{ ok: true, label: "草稿箱有待发稿 ×9" }, { ok: false, label: "人已点发表" }] }) : "";
    const rcTwo = rcFn ? rcFn({ verdict: "NEEDS WORK", checks: [{ ok: false, label: "缺封面" }, { ok: false, label: "人已点发表" }] }) : "";
    const rcPass = rcFn ? rcFn({ verdict: "READY", checks: [{ ok: true, label: "已发布 ×3" }] }) : "";
    const rcOk = rcOne === "还差 1 项：去公众号后台点发表" && rcTwo === "还差 2 项" && rcPass === "都过了"
      && /const verdictPlain = rcVerdictPlain\(rc\);/.test(html)
      && !/verdictPlain = .*还差几项/.test(html);
    const hintKeys = (html.match(/issueCardChoiceHint:/g) || []).length;
    const cardOk = /const choiceHint = node\("span", "bic-hint", tr\("issueCardChoiceHint"\)\);/.test(html)
      && /\.bic-hint\{/.test(html) && hintKeys === 3
      && /建单：让团队接力去做 · 忽略：只是聊一句/.test(html)
      && /Create: the team takes it on together · Ignore: just a quick chat/.test(html);
    const usedPlain = (html.match(/const s = mkPlainText\(sRaw\);/g) || []).length;
    if (plainOk && rcOk && cardOk && usedPlain >= 2) {
      ok("第 139 轮小文案：发布前核对只差一项时写「还差 1 项：去公众号后台点发表」；成功标准「五棒/media_id/交接」改人话（五步 / 草稿箱里有这篇）；需求卡讲清「建单=让团队接力做 · 忽略=只是聊一句」");
    } else {
      bad("第 139 轮小文案", JSON.stringify({ plainOk, rcOk, cardOk, usedPlain, tonightTxt, weekTxt, rcOne, rcTwo, rcPass, hintKeys }));
    }
  } catch (e) {
    bad("第 139 轮小文案断言异常", String(e && e.message ? e.message : e));
  }

  /* 第 140 轮（第九轮走查 H-01/H-02/H-03）：
     H-01 超时/异常不丢用户消息、错误只回发起会话、白话+折叠技术详情；
     H-02 只读 Shell 归类 + 白话摘要 + 一次会话授权（仅这一次 / 本次会话只读都允许 / 不允许）；
     H-03 审批条标来源、跨会话改顶部轻提示。 */
  try {
    const plan = require(path.join(REPO, "hosts/shared/shell_approval_plan.js"));
    const cmd1 = "ls -la /Users/zfl/Downloads/bitbot/data/wechat-mp 2>/dev/null | head -50";
    const cmd2 = 'ls -la /Users/zfl/Downloads/bitbot/data 2>&1 | head -30; echo "---"; ls -la /Users/zfl/Downloads/bitbot/data/wechat-mp 2>&1 | head -40';
    const roOk = plan.isReadOnlyShell(cmd1) === true && plan.isReadOnlyShell(cmd2) === true
      && plan.isReadOnlyShell("printf au5-ok > /tmp/x.txt") === false
      && plan.isReadOnlyShell("rm -rf /tmp/x") === false
      && plan.isReadOnlyShell("find /Users/zfl/Downloads/bitbot/data -name '*.json' -delete") === false
      && plan.isReadOnlyShell("echo $(whoami)") === false;
    const plain1 = plan.plainShellSummary(cmd1);
    const plain2 = plan.plainShellSummary(cmd2);
    const plainOk140 = plain1 === "data/wechat-mp 里有哪些文件"
      && plain2 === "data 和 data/wechat-mp 里有哪些文件"
      && !/\/Users\//.test(plain1 + plain2);
    const h02Main = /function sessionReadonlyGranted\(/.test(mainJs)
      && /function grantSessionReadonly\(/.test(mainJs)
      && /allow_readonly_session/.test(mainJs)
      && /readonly && sessionReadonlyGranted\(sessionId\)/.test(mainJs)
      && /plain_summary: plainSummary/.test(mainJs)
      && /raw_command: rawCommand/.test(mainJs)
      && /readonly,/.test(mainJs);
    const h02Ui = /id="loop-approval-allow-session"[^>]*data-i18n="loopAllowReadonlySession"/.test(html)
      && /id="loop-approval-allow" data-i18n="loopAllow">仅这一次/.test(html)
      && /answerLoopApproval\("allow_readonly_session"\)/.test(html)
      && /id="loop-approval-tech"/.test(html) && /id="loop-approval-raw"/.test(html)
      && /loopReadonlyLead: "它想在你电脑上看一下（只读）："/.test(html)
      && /loopTechSummary: "查看原始命令"/.test(html)
      && /loopAllow: "僅這一次"/.test(html) && /loopAllow: "Just this once"/.test(html);
    const h01Main = /function buildTurnFailureResult\(/.test(mainJs)
      && /result = buildTurnFailureResult\(err, progressRows, hostTurnId, \{ awaitingApproval \}\)/.test(mainJs)
      && /row\.technical_detail = String\(m\.technical_detail\)/.test(mainJs)
      && /row\.progress_steps = m\.progress_steps/.test(mainJs)
      && /row\.technical_detail = String\(m\.technical_detail\)/.test(fs.readFileSync(path.join(REPO, "hosts/desktop/sessions.js"), "utf8"));
    const h01Ui = /function appendMsgTech\(el, m\)/.test(html)
      && /const turnSessionId = activeSessionId \? String\(activeSessionId\) : "";/.test(html)
      && /const sessionStillActive = String\(activeSessionId \|\| ""\) === turnSessionId;/.test(html)
      && /const stillHere = String\(activeSessionId \|\| ""\) === turnSessionId;/.test(html)
      && /turnIpcFailedHuman: "这一轮没跑完/.test(html)
      && /turnIpcFailedHuman: "This turn didn't finish/.test(html)
      && /if \(replyRole !== "user"\) appendMsgTech\(el, m\);/.test(html)
      && /if \(m\.role !== "user"\) appendMsgTech\(restoredRow, m\);/.test(html)
      && /let lastUserPromptForRetry = "";/.test(html)
      && /runUserTurn\(lastUserPromptForRetry, \{ retryOf: m\.error_code/.test(html);
    const h03Main = /function approvalSourceInfo\(sessionId\)/.test(mainJs)
      && /source_label: cleaned \|\| botName \|\| "这个对话"/.test(mainJs)
      && /\.\.\.source,/.test(mainJs);
    const h03Ui = /id="approval-elsewhere"/.test(html)
      && /function loopApprovalActiveSessionId\(\)/.test(html)
      && /function renderLoopApprovalPlacement\(\)/.test(html)
      && /window\.__bbGetActiveSessionId = function/.test(html)
      && /approvalElsewhere: "\{who\} 有 1 条命令等你确认"/.test(html)
      && /approvalElsewhere: "\{who\} has a command waiting for your approval"/.test(html)
      && /loopApprovalSource: "来自 \{who\}"/.test(html)
      && /\.approval-elsewhere \{/.test(fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8"));
    if (roOk && plainOk140 && h02Main && h02Ui && h01Main && h01Ui && h03Main && h03Ui) {
      ok("第 140 轮 H-01/H-02/H-03：超时/异常仍落用户消息+白话收尾+折叠技术详情与已完成步骤、错误不串会话；只读 Shell 合并归类+白话摘要+「仅这一次/只读本次会话都允许/不允许」；审批条标来源、跨会话顶部轻提示");
    } else {
      bad("第 140 轮 H-01/H-02/H-03", JSON.stringify({ roOk, plainOk140, plain1, plain2, h02Main, h02Ui, h01Main, h01Ui, h03Main, h03Ui }));
    }
  } catch (e) {
    bad("第 140 轮 H-01/H-02/H-03 断言异常", String(e && e.message ? e.message : e));
  }

  /* 第 141 轮（第九轮走查 H-04/H-05/H-07）：
     H-04 一键开启先确认真起来再报成功、失败白话+下一步、env 收进折叠详情；
     H-05 场景包会话走同一助理身份绑定入口（落盘 assistant、占位按名字、回合仍属该 Bot）；
     H-07 欢迎卡只留底部一个输入框。 */
  try {
    const v16Text = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.js"), "utf8");
    const cssText = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_v16.css"), "utf8");
    const h04Main = /error_code: "autostart_off"/.test(mainJs)
      && /technical_detail: "BITBOT_ROUTINE_DAEMON_AUTOSTART=0"/.test(mainJs)
      && /if \(!DAEMON_AUTOSTART && !manual\)/.test(mainJs)
      && /ensureRoutineDaemon\(\{ manual: true \}\)/.test(mainJs);
    const h04Ui = /const alive2 = !!\(st2 && st2\.ok !== false/.test(html)
      && /if \(r && r\.ok && alive2\)/.test(html)
      && /det\.className = "dw-tech"/.test(html)
      && /rawEl\.className = "dw-tech-raw"/.test(html)
      && /daemonWarnFail: "定时器没开起来。重启 Bit Bot 后再点一次「一键开启」。"/.test(html)
      && /daemonWarnFailEnv: "这次启动时定时器被关掉了。重启 Bit Bot 后再点「一键开启」，或去设置里打开定时任务。"/.test(html)
      && /daemonWarnDetails: "技术详情"/.test(html)
      && (html.match(/daemonWarnFailEnv:/g) || []).length === 3
      && /\.daemon-warn \.dw-tech-raw \{/.test(cssText);
    const h05Ui = /assistantMeta: \{/.test(html)
      && /assistantMeta \? \{ assistant: assistantMeta \} : null/.test(html)
      && /const asBot = list\.find\(\(b\) => b && String\(b\.id \|\| ""\) === String\(a\.id \|\| ""\)\)/.test(html)
      && /if \(asBot\) \{/.test(html)
      && /updateBotPill\(String\(asBot\.name \|\| a\.name\), asBot\.id, asBot\.avatar_data_url \|\| ""\)/.test(html);
    const h07Ok = !/id="welcome-own"/.test(html)
      && !/welcome-own/.test(v16Text)
      && /底部输入框是唯一起点/.test(html);
    if (h04Main && h04Ui && h05Ui && h07Ok) {
      ok("第 141 轮 H-04/H-05/H-07：一键开启以真实存活为准、失败白话+env 进折叠详情；场景包会话绑定 assistant 身份且回合仍归该 Bot；欢迎卡只剩底部一个输入框");
    } else {
      bad("第 141 轮 H-04/H-05/H-07", JSON.stringify({ h04Main, h04Ui, h05Ui, h07Ok }));
    }
  } catch (e) {
    bad("第 141 轮 H-04/H-05/H-07 断言异常", String(e && e.message ? e.message : e));
  }

  /* 第 143 轮（第十轮走查 I-03）：
     公众号工具也走可见审批条（只读静默放行；会改东西的动作一次白话确认 + 仅这一次/本次会话允许/不允许）；
     超时文案区分「等确认」与「工具卡住」；公众号接口 / 离屏渲染 / 单次工具调用都有上限。 */
  try {
    const wplan = require(path.join(REPO, "hosts/shared/wechat_approval_plan.js"));
    const wire = fs.readFileSync(path.join(REPO, "hosts/shared/agent_loop_product_wire.js"), "utf8");
    const hffi = fs.readFileSync(path.join(REPO, "hosts/shared/host_ffi.js"), "utf8");
    const wmp = fs.readFileSync(path.join(REPO, "hosts/shared/wechat_mp.js"), "utf8");
    const wcard = fs.readFileSync(path.join(REPO, "hosts/shared/wx_card_render.js"), "utf8");
    const wcover = fs.readFileSync(path.join(REPO, "hosts/shared/wechat_cover.js"), "utf8");
    const planOk = wplan.isReadonlyWechatAction({ action: "status" }) === true
      && wplan.isReadonlyWechatAction({ action: "topic_list" }) === true
      && wplan.isReadonlyWechatAction({ action: "publish" }) === false
      && wplan.isReadonlyWechatAction({ action: "live" }) === false
      && /草稿箱/.test(wplan.plainWechatSummary({ action: "publish" }))
      && /不会群发/.test(wplan.plainWechatSummary({ action: "publish" }))
      && /不能撤回/.test(wplan.plainWechatSummary({ action: "live" }))
      && !/\{|\}|\/Users\//.test(wplan.plainWechatSummary({ action: "new", title: "一个人的内容团队 OS" }));
    const mainI03 = /const wechatApprovalPlan = require\("\.\.\/shared\/wechat_approval_plan"\)/.test(mainJs)
      && /if \(kind === "wechat_mp"\)/.test(mainJs)
      && /wechatGrantForSession\(sessionId\) \|\| wechatGrantForTurn\(turnId\)/.test(mainJs)
      && /allow_session: allowSession/.test(mainJs)
      && /tool_kind: kind/.test(mainJs)
      && /const allowedDecisions = \["allow", "deny", "allow_readonly_session", "allow_session"\]/.test(mainJs)
      && /grantWechatSession\(pending\.sessionId\)/.test(mainJs)
      && /awaiting_approval=/.test(mainJs)
      && /这一步卡住了：工具过了很久也没返回/.test(mainJs);
    const uiI03 = (html.match(/loopAllowWechatSession:/g) || []).length === 3
      && (html.match(/loopWechatLead:/g) || []).length === 3
      && /card\.tool_kind === "wechat_mp" \? "loopWechatLead"/.test(html)
      && /card\.allow_session \? "loopAllowWechatSession"/.test(html)
      && /answerLoopApproval\("allow_session"\)/.test(html)
      && /sendExpiredNote: "还没收到回执，正在等回应"/.test(html)
      && !/sendExpiredNote: "还在等你确认，这条还没开始做"/.test(html)
      && /sendExpiredNote: "No receipt yet — still waiting for a response"/.test(html);
    const wireI03 = /requestApproval: typeof opts\.requestApproval === "function" \? opts\.requestApproval : null/.test(wire)
      && /name: "wechat_mp"/.test(wire)
      && /error: cancelled \? "approval_cancelled" : "user_denied"/.test(wire)
      && /BITBOT_WECHAT_TOOL_TIMEOUT_MS/.test(wire)
      && /read_only: wechatReadonlyAction\(args\)/.test(wire)
      && /code: "tool_timeout"/.test(wire)
      && /ffiOpts\.read_only === true/.test(hffi)
      && /REQUEST_TIMEOUT_MS/.test(wmp)
      && /AbortSignal\.timeout/.test(wmp)
      && /stepTimeout\(win\.loadURL/.test(wcard)
      && /stepTimeout\(win\.webContents\.capturePage/.test(wcard)
      && /timeout: 20000/.test(wcover);
    if (planOk && mainI03 && uiI03 && wireI03) {
      ok("第 143 轮 I-03：公众号工具走可见白话审批（只读静默；新建/存稿/排版/出图/草稿箱首次确认，支持仅这一次/本次会话允许/不允许；群发每次问）；超时区分等确认与工具卡住；接口/离屏渲染/单次工具调用均有超时");
    } else {
      bad("第 143 轮 I-03", JSON.stringify({ planOk, mainI03, uiI03, wireI03 }));
    }
  } catch (e) {
    bad("第 143 轮 I-03 断言异常", String(e && e.message ? e.message : e));
  }

  /* 第 144 轮（第十轮走查 I-04/I-05/I-01/I-02）：
     重试不重复落用户消息；回执状态单一、失败块对齐；看稿预览不被清单压住；
     「先跟 Bit Bot 单聊」落到通用助手会话。 */
  try {
    const mainJs144 = fs.readFileSync(path.join(REPO, "hosts/desktop/main.js"), "utf8");
    const compCss = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");
    const i04Main = /const retryOf = !!\(opts && opts\.retryOf\)/.test(mainJs144)
      && /if \(!retryOf\) toStore\.push\(userRow\)/.test(mainJs144)
      && /retryUserMsgId = retryOf && originalUserMsg/.test(mainJs144)
      && /result\.stored_ids = retryOf/.test(mainJs144)
      && /result\.echo_entry_id = retryUserMsgId \|\| ids\[0\] \|\| ""/.test(mainJs144);
    const i04Ui = /const retryOf = !!\(opts && opts\.retryOf\)/.test(html)
      && /if \(!\(opts && opts\.silentUser\) && !retryOf\)/.test(html)
      && /existingUserEl = \[\.\.\.log\.querySelectorAll\("\.msg\.user"\)\]/.test(html)
      && /userEl = existingUserEl/.test(html)
      && /turn-superseded/.test(html)
      && /querySelectorAll\("\.turn-failed, \.turn-recovery"\)/.test(html);
    const i05Ui = !/sendNote\(userEl, wavegT\("sendLateNote"\)\)/.test(html)
      && /turnPartialSteps/.test(html)
      && /failedTurn = !!\(raw \|\| code\)/.test(html)
      && /\.turn-superseded \{ display: none !important; \}/.test(compCss)
      && /\.msg\.assistant\.turn-failed \.body/.test(compCss)
      && /\.turn-recovery \{/.test(compCss)
      && /max-width: 760px/.test(compCss);
    const i01Ui = /const pendingSheet = document\.getElementById\("pending-sheet"\)/.test(html)
      && /pendingSheet\.style\.display = "none"/.test(html)
      && /#room-artifact-modal \{ z-index: 91 !important; \}/.test(css);
    const i02Ui = /window\.bbUi && typeof window\.bbUi\.newSession === "function"/.test(html)
      && /Promise\.resolve\(window\.bbUi\.newSession\(\)\)/.test(html)
      && !/ensureWechatOpsBot\(\)\s*[\s\S]{0,120}openBotDmReady/.test(html);
    if (i04Main && i04Ui && i05Ui && i01Ui && i02Ui) {
      ok("第 144 轮 I-04/I-05/I-01/I-02：重试幂等不重复落用户消息并折叠旧失败轮；回执单一状态、失败块同列宽对齐；看稿预览关闭清单并抬高层级；Bit Bot 单聊落点为通用助手会话");
    } else {
      bad("第 144 轮 I-04/I-05/I-01/I-02", JSON.stringify({ i04Main, i04Ui, i05Ui, i01Ui, i02Ui }));
    }
  } catch (e) {
    bad("第 144 轮断言异常", String(e && e.message ? e.message : e));
  }

  /* 第 145 轮（第十轮走查 I-10/I-11/I-12）：
     在办列表行直接给催办/取消入口；步骤计数不再叫「交回份数」；
     群聊与状态板不暴露本机绝对路径、L 级/窗口/人味等内部说法。 */
  try {
    const humanBoard = fs.readFileSync(path.join(REPO, "hosts/shared/wechat_human_board.js"), "utf8");
    const pick = fs.readFileSync(path.join(REPO, "hosts/shared/wechat_pick.js"), "utf8");
    const review = fs.readFileSync(path.join(REPO, "hosts/shared/wechat_review.js"), "utf8");
    const pipeline = fs.readFileSync(path.join(REPO, "hosts/shared/wechat_pipeline.js"), "utf8");
    const i10Row = /function issueActionButtons\(pack, rowMode\)/.test(html)
      && /el\.appendChild\(issueActionButtons\(it, true\)\)/.test(html)
      && /openIssueDetailPack\(pack\)/.test(html)
      && /function openIssueDetailPack\(pack\)/.test(html);
    const i11Count = !/roomRunHops: "已交回 \{n\} 份"/.test(html)
      && (html.match(/roomRunHops: "已走完 \{n\} 步"/g) || []).length === 2
      && /roomRunHops: "\{n\} steps done"/.test(html);
    const i12Ui = /function roomPublicText\(raw\)/.test(html)
      && /roomPublicText\(String\(x \|\| ""\)\)/.test(html)
      && /roomPublicText\(ho\.done\)/.test(html)
      && /roomPublicText\(htmlLike \? roomHtmlToReadable\(rawHead\) : rawHead\)/.test(html)
      && /roomPublicText\(String\(e\.task_title \|\| e\.task \|\| ""\)\)/.test(html)
      && /const publicDraft = roomPublicText\(draft\)/.test(html)
      && /roomPublicText\(hopFailPlain\(code, reason, who\)\)/.test(html)
      && !/\/Users\/[^/\s`]+\/Downloads\/bitbot\/data\/workspace\//.test(html);
    const i12Copy = !/levelLabel = "L3 ·/.test(humanBoard)
      && !/levelLabel = "L2 ·/.test(humanBoard)
      && !/levelLabel = "L1 ·/.test(humanBoard)
      && !/数据窗口 " \+ winH/.test(humanBoard)
      && !/本周闭环 /.test(humanBoard)
      && /读者感 " \+ num\(v\.humanness\)/.test(pick)
      && /读者感评分 \$\{humanness\.score\}/.test(review)
      && !/数据窗口未到/.test(pipeline);
    if (i10Row && i11Count && i12Ui && i12Copy) {
      ok("第 145 轮 I-10/I-11/I-12：列表行直接给催办/取消入口并按摘要打开详情；步骤计数改叫已走完几步；群聊与状态板隐藏本机路径并去掉棒次、L 级、窗口、人味等内部说法");
    } else {
      bad("第 145 轮 I-10/I-11/I-12", JSON.stringify({ i10Row, i11Count, i12Ui, i12Copy }));
    }
  } catch (e) {
    bad("第 145 轮断言异常", String(e && e.message ? e.message : e));
  }

  /* 第 146 轮（第十轮走查 I-06/I-07/I-08）：
     群数只按真实存在的群算，历史旧群不冒充新群；全部定时任务弹窗能暂停/继续/删除并看提示词；
     助理包自带例行不冒充已接入调度，例行名按真实动作归类。 */
  try {
    const commandCenter = fs.readFileSync(path.join(REPO, "hosts/desktop/command_center.js"), "utf8");
    const taskView = fs.readFileSync(path.join(REPO, "hosts/shared/task_view.js"), "utf8");
    const hostFfi = fs.readFileSync(path.join(REPO, "hosts/shared/host_ffi.js"), "utf8");
    const routineName = fs.readFileSync(path.join(REPO, "hosts/shared/routine_name.js"), "utf8");
    const i06Count = /var roomN2 = \(CMD_STATE\.rooms \|\| \[\]\)\.length;/.test(commandCenter)
      && !/var roomN2 = 0, seen2 = \{\};[\s\S]{0,180}seen2\[zr\] = 1; roomN2 \+= 1;/.test(commandCenter)
      && /room_exists: !!rooms\[String\(rec2\.room_id \|\| ""\)\]/.test(taskView)
      && /function plainStageReason\(s\)/.test(taskView)
      && /t\.room_exists === false \? cmdT\("cmdHistoryRoom"\)/.test(commandCenter)
      && /String\(r\.room_id \|\| "__host__"\) === want/.test(hostFfi);
    const i07Sheet = /function runSheetRoutineAction\(roomId, row, action, btn\)/.test(html)
      && /roomId: roomId \|\| "__host__"/.test(html)
      && /pauseBtn\.textContent = paused \? t\("riResume"\) : t\("riPause"\)/.test(html)
      && /runSheetRoutineAction\(g\.id, r, "remove", removeBtn\)/.test(html)
      && /className = "rs-actions"/.test(html)
      && /className = "rs-prompt"/.test(html)
      && /if \(raw === "@daily"\) return/.test(html)
      && !/String\(r\.cron\)/.test(html);
    const i08Naming = /caRoutineNotScheduled/.test(html)
      && /未接入调度/.test(html)
      && routineName.includes("接着改|改已有|不要新建|修改|润色|重写|按审稿意见改")
      && routineName.includes("改旧稿进草稿箱");
    if (i06Count && i07Sheet && i08Naming) {
      ok("第 146 轮 I-06/I-07/I-08：群数按真实群统计；定时任务弹窗可暂停/继续/删除并显示提示词；助理包例行标注未接入调度，例行名按真实动作归类");
    } else {
      bad("第 146 轮 I-06/I-07/I-08", JSON.stringify({ i06Count, i07Sheet, i08Naming }));
    }
  } catch (e) {
    bad("第 146 轮断言异常", String(e && e.message ? e.message : e));
  }

  /* 第 147 轮（第十轮走查 I-09/I-13/I-14 + H-06）：
     需求台先读列表再显示空态；群聊成稿统一应用内预览；侧栏 tooltip 不暴露 bot id；
     成功标准残留「五步过验收 / 卡点闸口」继续转白话。 */
  try {
    const i09Loading = /const imLoading = document\.getElementById\("im-loading"\)/.test(html)
      && /let issuesLoaded = false;/.test(html)
      && /if \(!issuesLoaded && !all\.length\)/.test(html)
      && /if \(imLoading\) imLoading\.hidden = false;/.test(html)
      && /if \(imLoading\) imLoading\.hidden = true;/.test(html)
      && /<div id="im-loading" class="im-empty" hidden>/.test(html);
    const wbStart = html.indexOf("async function openWorkbenchDraft()");
    const wbBody = wbStart >= 0 ? html.slice(wbStart, html.indexOf("async function attestWorkbenchPublished()", wbStart)) : "";
    const i13Preview = wbBody.includes("async function openWorkbenchDraft()")
      && wbBody.includes("await openWxArticlePreview(id, previewTitle)")
      && wbBody.includes("const previewTitle = strip && strip.dataset.copyTitle")
      && !wbBody.includes("openArtifact(filePath)");
    const i14Tooltip = /const roomTitle = String\(rm\.title \|\| ""\)\.trim\(\);/.test(html)
      && /el\.title = \(roomTitle \? roomTitle \+ " · " : ""\) \+ n \+ " " \+ wavegT\("roomMembers"\);/.test(html)
      && !/map\(\(id\) => roomBotNames\[id\] \|\| id\)/.test(html);
    const h06Plain = html.includes('.replace(/五棒过验收/g, "五步都通过检查")')
      && html.includes('.replace(/五步过验收/g, "五步都通过检查")')
      && html.includes('.replace(/卡点闸口/g, "卡在哪一步")')
      && html.includes('.replace(/指出卡点/g, "指出卡在哪")');
    if (i09Loading && i13Preview && i14Tooltip && h06Plain) {
      ok("第 147 轮 I-09/I-13/I-14/H-06：需求台加载中不闪空态；成稿统一应用内预览；侧栏 tooltip 不显示 bot id；成功标准残留行话转白话");
    } else {
      bad("第 147 轮 I-09/I-13/I-14/H-06", JSON.stringify({ i09Loading, i13Preview, i14Tooltip, h06Plain }));
    }
  } catch (e) {
    bad("第 147 轮断言异常", String(e && e.message ? e.message : e));
  }
 }

console.log(fail ? ("FAIL=" + fail + " PASS=" + pass) : ("PASS=" + pass + " FAIL=0"));
process.exit(fail ? 1 : 0);
