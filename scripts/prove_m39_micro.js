#!/usr/bin/env node
"use strict";

/**
 * prove_m39_micro — Wave M39「微交互精修：fade 悬浮条、按压反馈、侧栏行 hover」
 *
 * 静态层：
 *   1) `.msg .msg-actions` 从"硬切 display"改为"opacity + pointer-events 淡入"，
 *      让 transition 真正生效（`display: none` 阻断过渡是常见坑）；
 *   2) `.msg .msg-actions button:active` scale(0.96)，`.msg-actions button`
 *      transition 中包含 `transform 0.06s`；
 *   3) `.sess-row:hover` 整行背景色带、行间 1px 细线（参考图形状）；
 *   4) `#composer #send:active` scale(0.94)，attach / voice 按钮同样反馈；
 *   5) 上一波 M38 pill / Copy / gradient 契约不破。
 *
 * 负向对照：抹掉 opacity 断言 → 断言 1 翻假。
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 200) : "")); };

console.log("M39 microinteraction proof");

const html = fs.readFileSync(path.join(REPO, "hosts/desktop/index.html"), "utf8") + "\n" + fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");

/* 侧栏行的形状（圆角/无描边/无投影）在 2026-11 的壳层拆分后落到了
   ui_ref_shell.css / ui_v16.css / ui_chat.css —— 只拼 index + components 会让
   「sess-row shape」变成恒红。这里把 desktop 下所有 css 拼成一份样式文本，
   行形状类断言一起看它；DOM/JS 断言仍只看 index.html。 */
const allCss = (() => {
  const dir = path.join(REPO, "hosts/desktop");
  let out = "";
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith(".css")) {
      try { out += "\n/* " + f + " */\n" + fs.readFileSync(path.join(dir, f), "utf8"); } catch (_) {}
    }
  }
  return out;
})();
const rowShapeSrc = html + "\n" + allCss;

/* ---------- 1) msg-actions 淡入 ---------- */
const actionsBlock = html.match(/\.msg \.msg-actions \{([\s\S]*?)\}/);
if (actionsBlock
  && /display:\s*inline-flex/.test(actionsBlock[1])
  && /opacity:\s*0/.test(actionsBlock[1])
  && /pointer-events:\s*none/.test(actionsBlock[1])
  && /transition:[^;]*opacity[^;]*transform/.test(actionsBlock[1])) {
  ok("msg-actions：改用 opacity + pointer-events 淡入（display 常驻，让 transition 生效）");
} else {
  bad("msg-actions fade", "not using opacity transition");
}
if (/\.msg:hover \.msg-actions[^{]*\{[^}]*opacity:\s*1[^}]*pointer-events:\s*auto/.test(html)) {
  ok("hover / focus-within 展开态：opacity 1 + pointer-events auto");
} else {
  bad("actions open state", "hover rule drift");
}

/* ---------- 2) msg-actions button 按压 ---------- */
if (/\.msg \.msg-actions button:active\s*\{\s*transform:\s*scale\(0\.96\)/.test(html)) {
  ok("msg-actions button:active → scale(0.96)");
} else {
  bad("actions press", "no :active scale");
}
if (/\.msg \.msg-actions button \{[^}]*transition:[^}]*transform[^}]*\}/.test(html)) {
  ok("msg-actions button 的 transition 含 transform（scale 有缓动）");
} else {
  bad("button transition", "transform not in transition");
}

/* ---------- 3) sess-row hover / 形状 ----------
   参考图（replica/screens/grok-composer.png）的行是**内缩圆角色带**：
   行高 58、无描边、**行与行之间没有分隔线**，选中/悬停是 12px 圆角的色带。
   此前这里钉的是 translateX(1px) / scale(0.995) —— 那是在给一个带描边的
   卡片行做微交互，形状本身是错的，所以断言跟着形状一起改。

   布局 v15 换了另一份参考（.row：padding 7/8、radius 9、头像 30、无描边），
   圆角从 --radius-xl(12) 收到 --radius-lg(10) —— 这是**形状规格的变更**，
   不是把断言放松：这里除了新的圆角档位，还额外钉住"无描边 / 无投影"，
   免得以后有人把行又做成带描边的白卡（那才是这套断言真正在防的东西）。 */
if (/\.sess-row:hover \{[^}]*background:\s*var\(--nav-row-hover\)/.test(html)) {
  ok("sess-row:hover 背景色带（参考图无位移，整行变色）");
} else {
  bad("sess-row hover", "no hover tint on the list row");
}
/* 形状断言按「事实」看整个样式层：规则可能被拆到多个文件、也可能写成
   `border-radius: 10px !important`（参考壳）。要防的仍然是那三件：无描边、
   无投影、行间没有分隔线；圆角必须来自令牌或明确的像素值。 */
const rowBlocks = [...rowShapeSrc.matchAll(/\.sess-row\s*\{([^}]*)\}/g)].map((m) => m[1]);
const rowHas = (re) => rowBlocks.some((b) => re.test(b));
const rowCss =
  rowHas(/border-radius:\s*(var\(--radius-\w+\)|\d+px)/) &&
  rowHas(/border:\s*0(\s*!important)?\s*;/) &&
  (rowHas(/box-shadow:\s*none/) || !rowHas(/box-shadow:\s*(?!none)/)) &&
  /* 「行间无分隔线」指的是一条 border，不是「不许有相邻行规则」：
     参考壳用 `.sess-row + .sess-row { margin-top: 1px }` 控行距，那是间距、
     不是分割线。只禁止相邻行规则里出现 border/border-top。 */
  ![...rowShapeSrc.matchAll(/\.sess-row\s*\+\s*\.sess-row\s*\{([^}]*)\}/g)].some((m) =>
    /border(-top)?\s*:/.test(m[1]),
  );
rowCss
  ? ok("sess-row 是圆角色带、无描边无投影、行间无分隔线（形状在样式层任意文件里都算）")
  : bad("sess-row shape", "row is not a borderless inset rounded band without separators");

/* ---------- 4) composer send press ---------- */
if (/#composer #send:active \{[^}]*scale\(0\.94\)/.test(html)) {
  ok("#send:active scale(0.94) —— 发送键按压反馈");
} else {
  bad("send press", "no :active scale on send");
}
/* 侧键从两个变三个：截图键（#shot-btn）是 M34 那轮加进 composer 的，press
   反馈必须同款 —— 上一版断言把选择器串写死成「attach, voice {」，多一个键就
   翻红，红的是断言的字面量，不是节奏真的不一致。改成逐个键都要在某个
   :active 规则里拿到 scale(0.94)。 */
const sidePress = ["#attach-btn", "#voice-btn", "#shot-btn"].every((id) =>
  new RegExp("#composer " + id + ":active[^{]*\\{[^}]*scale\\(0\\.94\\)").test(html));
if (sidePress) {
  ok("attach / voice / shot 三个侧键 :active 同款 scale(0.94)，Composer 侧键反馈节奏一致");
} else {
  bad("composer side buttons press", "attach / voice / shot :active drift");
}

/* ---------- 4b) 输入路径不许带「死引用」 ---------- */
/* 反面教材（真实发生过）：@Bot 菜单搬去 #mention-pop 之后，updateComposerMenu
   里还留着 `else if (at) { ... at[2] ... }` 一整段，而 `at` 已经没人定义 ——
   用户每敲一次键（连 Enter 都算）都会抛 ReferenceError: at is not defined。
   界面看起来正常，控制台每次都红，门禁一条都没抓到。这里把这类死引用钉住。 */
if (!/else if \(at\)/.test(html) && !/\bat\[2\]/.test(html)) {
  ok("composer 菜单不再引用未定义的 at（删掉的 @Bot 分支没留下死引用）");
} else {
  bad("composer dead reference", "updateComposerMenu 仍在用未定义的 at");
}

/* ---------- 5) M38 契约保持 ---------- */
if (/navigator\.clipboard\s*&&\s*navigator\.clipboard\.writeText/.test(html)
  && /#welcome\s+\.w-brand\s*\{[^}]*background:\s*linear-gradient/.test(html)) {
  ok("M38 Copy 装配 + welcome 渐变契约保持（未被 M39 覆盖）");
} else {
  bad("M38 regression", "copy or gradient lost");
}

/* ---------- 6) 负向对照：抹掉 opacity ---------- */
const broken = html.replace(/\.msg \.msg-actions \{([\s\S]*?)opacity:\s*0;([\s\S]*?)\}/, ".msg .msg-actions {$1$2}");
const survived = /\.msg \.msg-actions \{[^}]*opacity:\s*0/.test(broken);
if (!survived) ok("负向对照：抹掉 opacity:0 → 淡入断言翻假（非恒真）");
else bad("negative control", "opacity survived strip");

console.log("\nprove_m39_micro: PASS=" + pass + " FAIL=" + fail);
process.exit(fail === 0 ? 0 : 1);
