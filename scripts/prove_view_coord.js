#!/usr/bin/env node
"use strict";

/**
 * prove_view_coord.js — 第 219 轮：主区「面孔」互斥协调 + 对话富内容阅读 Phase 0 装饰器。
 *
 * 两件用户反馈的静态契约（真机复验见 auto-iterate-log 第 219 轮）：
 *   V-01 主区面孔互斥：main_view_coord.js 登记四张脸（驾驶舱 / 指挥台 / 需求台 / 旧工作台），
 *        任一新增即收掉其它三张；并在换脸时收掉盖在上面的弹层（模型中心 / 设置 / 连接应用…）。
 *   V-02 驾驶舱开着点侧栏会话/群聊/新建 → 先收驾驶舱（用户说的「点 B 不显示」）。
 *   V-03 侧栏「工作台」(#ark-ws-nav) 与新手引导「打开工作台」走左轨 #app-rail-studio（驾驶舱），
 *        不再绕过去开旧内容工作台。
 *   M-01 对话富内容装饰器：role 技术标签只留读屏；对象卡头（图标块 + 标题）；图集 >4 张 +N 遮罩；
 *        文件片段折叠按钮；保存按钮主色；灯箱图片缩放工具条 + / − / 0 键；reduced-motion 关动效。
 *   M-02 三语键齐全、en 无中文；CSS 只用 --ark-* token（无裸 hex/rgb/hsl 颜色），不用 transition: all。
 *   M-03 index.html 已挂 botark_chat_media.css 且 features/index.js 版本号已 bump；index.js 已 import 新模块。
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const coord = read("hosts/desktop/features/main_view_coord.js");
const coordCssless = coord.replace(/\/\*[\s\S]*?\*\//g, "");
const sidebar = read("hosts/desktop/features/botark_sidebar.js");
const media = read("hosts/desktop/features/botark_chat_media.js");
const mediaCss = read("hosts/desktop/features/botark_chat_media.css");
const indexJs = read("hosts/desktop/features/index.js");
const html = read("hosts/desktop/index.html");
const dict = read("hosts/desktop/i18n_dict.js");

/* V-01 四张脸 + 互斥 */
["ark-cockpit-inline", "cmd-view", "v16-issues-view", "ark-studio-inline"].forEach((cls) => {
  check(coordCssless.includes('"' + cls + '"'), "V-01 协调器登记面孔 " + cls);
});
check(/MutationObserver\(watch\)\.observe\(document\.body/.test(coordCssless), "V-01 盯 body.class 新增脸即互斥");
check(/added\.indexOf\(FACES\[k\]\.cls\)\s*>=\s*0\)\s*\{\s*closeAllExcept\(k\);\s*dismissSheets\(\);/.test(coordCssless), "V-01 新脸亮出 → closeAllExcept + dismissSheets");
["model-modal", "settings-panel", "connect-apps-modal", "marketplace-modal"].forEach((id) => {
  check(coordCssless.includes('"' + id + '"'), "V-01 换脸收弹层清单含 " + id);
});
check(coordCssless.includes("__bbCloseSheets"), "V-01 优先走 app_main 的弹层栈关闭（无则 DOM 兜底）");

/* V-02 驾驶舱开着点侧栏 */
check(coordCssless.includes("#agents .sess-row"), "V-02 侧栏会话行命中即收驾驶舱");
check(/has\("ark-cockpit-inline"\)/.test(coordCssless), "V-02 仅在驾驶舱开着时介入");
check(coordCssless.includes("#cockpit-modal, #cockpit-drawer, #app-rail-studio, #ark-sb-nav, #ark-nav-dock"), "V-02 驾驶舱内部 / 工作台入口 / 域段控不误关");

/* V-03 工作台入口走驾驶舱 */
const wsStart = sidebar.indexOf("function ensureNavRow()");
const wsEnd = sidebar.indexOf("function setBadge", wsStart);
const wsNavBlock = wsStart >= 0 ? sidebar.slice(wsStart, wsEnd > 0 ? wsEnd : wsStart + 1600) : "";
check(/app-rail-studio/.test(wsNavBlock), "V-03 #ark-ws-nav 优先点左轨 #app-rail-studio（驾驶舱）", wsNavBlock.slice(0, 160));
const wsRailCall = wsNavBlock.indexOf('getElementById("app-rail-studio")');
const wsFallback = wsNavBlock.indexOf("window.__bbOpenContentStudio(");
check(wsRailCall > -1 && (wsFallback < 0 || wsRailCall < wsFallback), "V-03 #app-rail-studio 在旧工作台兜底之前", wsRailCall + " vs " + wsFallback);
check(/onboarding|s3\.action|打开工作台/.test(sidebar) && (sidebar.match(/app-rail-studio/g) || []).length >= 2, "V-03 新手引导「打开工作台」同样走 #app-rail-studio");

/* M-01 装饰器行为点 */
[["arkMedia", "M-01 标注已装饰"], ["ark-sr-only", "M-01 attachment 只留读屏"], ["ark-obj-head", "M-01 对象卡头"],
 ["ark-obj-ic", "M-01 32px 图标块"], ["ark-obj-tx", "M-01 标题单行省略"], ["ark-img-more", "M-01 图集 >4 张 +N 遮罩"],
 ["ark-snippet-toggle", "M-01 文件片段展开全文"], ["is-primary", "M-01 保存主按钮"], ["ark-lb-bar", "M-01 灯箱缩放工具条"],
 ["zoom-in", "M-01 单图 cursor zoom-in 保留"]].forEach(([needle, label]) => {
  const inJs = media.includes(needle);
  const inCss = mediaCss.includes(needle);
  check(inJs || inCss, label, "js/css 均未找到 " + needle);
});
check(/ev\.key === "\+"[\s\S]*ev\.key === "-"[\s\S]*ev\.key === "0"/.test(media), "M-01 灯箱键盘 + / − / 0");
check(/MutationObserver/.test(media) && /decorateAll/.test(media), "M-01 MutationObserver 盯 #log，新消息自动装饰");
check(!/\.style\.(background|color)\s*=/.test(media), "M-01 装饰器不写内联颜色（只加 class / aria）");

/* M-02 CSS 合规 */
check(/@media \(prefers-reduced-motion: reduce\)/.test(mediaCss), "M-02 reduced-motion 关过渡");
check(!/transition\s*:\s*all/.test(mediaCss), "M-02 无 transition: all");
const cssNoComments = mediaCss.replace(/\/\*[\s\S]*?\*\//g, "");
const bareHex = cssNoComments.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
const bareRgb = cssNoComments.match(/\b(?:rgba?|hsla?)\(/g) || [];
check(bareHex.length === 0, "M-02 CSS 无裸 hex", bareHex.join(","));
check(bareRgb.length === 0, "M-02 CSS 无裸 rgb/hsl", bareRgb.join(","));
check(mediaCss.includes(".ark-img-extra") && /display:\s*none\s*!important/.test(mediaCss), "M-02 第 5 张起隐藏");
check(/grid-template-columns:\s*repeat\(2,/.test(mediaCss) && /aspect-ratio:\s*4 \/ 3/.test(mediaCss), "M-02 图集 2 列 4:3");

/* M-03 三语键 + 接线 */
const keys = ["arkObjMore", "arkObjLess", "arkLbGroup", "arkLbZoomIn", "arkLbZoomOut", "arkLbZoomReset", "arkLbZoomFit"];
const localeChunks = dict.split(/zh-TW\s*:\s*\{|en\s*:\s*\{/);
check(localeChunks.length >= 3, "M-03 词典三段可切", localeChunks.length);
keys.forEach((k) => {
  const count = (dict.match(new RegExp("\\b" + k + ":", "g")) || []).length;
  check(count >= 3, "M-03 三语键 " + k + " 三处", count);
});
const enIdx = dict.lastIndexOf("en:");
void enIdx;
const enPart = (dict.match(/\ben\s*:\s*\{([\s\S]*)\}\s*;?\s*\}\s*;?\s*$/) || [])[1] || "";
if (enPart) {
  const badEn = keys.filter((k) => {
    const m = enPart.match(new RegExp("\\b" + k + ':\\s*"([^"]*)"'));
    return m && /[\u4e00-\u9fff]/.test(m[1]);
  });
  check(badEn.length === 0, "M-03 en 新键无中文", badEn.join(","));
}
check(/import "\.\/main_view_coord\.js";/.test(indexJs), "M-03 features/index.js import main_view_coord");
check(/import "\.\/botark_chat_media\.js";/.test(indexJs), "M-03 features/index.js import botark_chat_media");
check(/botark_chat_media\.css\?v=/.test(html), "M-03 index.html 挂 botark_chat_media.css 且带版本号");
check(/features\/index\.js\?v=2026122[0-9][a-z]/.test(html), "M-03 features/index.js 版本号已 bump（≥20261220l）");

/* ── 第 221 轮：换脸收右信息面板 + dock 激活态 + 输入控件增强 ───────────── */
check(coordCssless.includes("closeChatOnlyPanels"), "V-04 协调器新增 closeChatOnlyPanels（换非对话脸收 #ark-info）");
check(/closeAllExcept\(k\);\s*dismissSheets\(\);\s*closeChatOnlyPanels\(\);/.test(coordCssless), "V-04 新脸亮出 → 同时收对话专属右面板");
check(coordCssless.includes("ark-ip-close") && coordCssless.includes("ark-info-open"), "V-04 优先点 #ark-ip-close 并兜底摘 ark-info-open");
check(coordCssless.includes("__appRailCtx") && /setPanel\("none"\)/.test(coordCssless), "V-04 换脸经唯一写点 __appRailCtx.setPanel(\"none\") 收右栏（群资料/会话详情/电脑）");
check(/__bitbotArkInfoPanel/.test(coordCssless), "V-04 优先走 __bitbotArkInfoPanel.close()");
check(/closeChatOnlyPanels:\s*closeChatOnlyPanels/.test(coordCssless), "V-04 导出 closeChatOnlyPanels 供探针/外部调用");
const shellNav = read("hosts/desktop/features/botark_shell_nav.js").replace(/\/\*[\s\S]*?\*\//g, "");
const shellNavCss = read("hosts/desktop/features/botark_shell_nav.css");
check(/ark-cockpit-inline/.test(shellNav) && /wsOn && srcKey === "chat"/.test(shellNav), "V-05 驾驶舱打开时 dock 激活态归 #ark-ws-nav（chat 让位）");
check(/#ark-nav-dock #ark-ws-nav\.is-active/.test(shellNavCss), "V-05 工作台 dock 激活样式覆盖 .is-active");
const inputsJs = read("hosts/desktop/features/botark_inputs.js");
const inputsCss = read("hosts/desktop/features/botark_inputs.css");
const inputsCssNoComments = inputsCss.replace(/\/\*[\s\S]*?\*\//g, "");
check(/import "\.\/botark_inputs\.js";/.test(indexJs), "I-01 features/index.js import botark_inputs");
check(/botark_inputs\.css\?v=/.test(html), "I-01 index.html 挂 botark_inputs.css 且带版本号");
check(/window\.__arkIcon\("close"/.test(inputsJs) && /ark-input-clear/.test(inputsJs), "I-01 搜索清空钮走共享图标注册表");
check(/ark-input-kbd/.test(inputsJs) && /isMac\(\)/.test(inputsJs), "I-01 快捷键键帽区分 ⌘K / Ctrl K");
check(/arkSearchClear/.test(inputsJs) && /arkSearchClear:/.test(dict), "I-01 清空钮文案走 i18n 键 arkSearchClear");
check(/#composer:focus-within/.test(inputsCssNoComments) && /--ark-accent/.test(inputsCssNoComments), "I-01 输入条/搜索聚焦统一用 --ark-accent 环");
check(/prefers-reduced-motion:\s*reduce/.test(inputsCss), "I-01 inputs CSS 有 reduced-motion 兜底");
check(!/transition\s*:\s*all/.test(inputsCss), "I-01 inputs CSS 无 transition: all");
const inputsHex = inputsCssNoComments.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
const inputsRgb = inputsCssNoComments.match(/\b(?:rgba?|hsla?)\(/g) || [];
check(inputsHex.length === 0, "I-01 inputs CSS 无裸 hex", inputsHex.join(","));
check(inputsRgb.length === 0, "I-01 inputs CSS 无裸 rgb/hsl", inputsRgb.join(","));

console.log(`\nprove_view_coord: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);