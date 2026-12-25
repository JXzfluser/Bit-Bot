#!/usr/bin/env node
"use strict";
/**
 * prove_image_lightbox.js — 第 306 轮：图片灯箱弹层契约。
 *
 * 为什么有它：图片预览不再把 #doc-pane 整页接管，改为主流 Agent 的模态灯箱；
 * 入口 hook 在 app_main 的 openArtifactLightbox 开头，feature 模块独立。这里钉住
 * 入口拦截、模块行为、样式 token 与三语文案，防止回退到「离开对话看图片」。
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("  ✓ " + name); }
  else { fail++; console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}

const html = read("hosts/desktop/index.html");
const appMain = read("hosts/desktop/app_main.js");
const featIndex = read("hosts/desktop/features/index.js");
const js = read("hosts/desktop/features/botark_image_lightbox.js");
const css = read("hosts/desktop/features/botark_image_lightbox.css");
const dict = read("hosts/desktop/i18n_dict.js");
const i18n = read("hosts/desktop/i18n_dict.js");

ok("IL-01 index.html 加载 botark_image_lightbox.css", /botark_image_lightbox\.css\?v=/.test(html));
ok("IL-02 features/index.js import 图片灯箱模块", /import\s+["']\.\/botark_image_lightbox\.js["']/.test(featIndex));
ok("IL-03 app_main 行数 <= 25700 基线", appMain.split("\n").length <= 25700, String(appMain.split("\n").length));
ok("IL-04 openArtifactLightbox 开头拦截 image/* 到灯箱", /function openArtifactLightbox\(art, titleText, gallery\) \{\s*\n\s*if \(art && String\(art\.mime \|\| ""\)\.startsWith\("image\/"\) && window\.__bbImageLightbox && window\.__bbImageLightbox\.open && window\.__bbImageLightbox\.open\(art, titleText, gallery\)\) return;/.test(appMain));
ok("IL-05 灯箱拦截发生在 #doc-pane 打开逻辑之前", appMain.indexOf("window.__bbImageLightbox.open") > 0 && appMain.indexOf("window.__bbImageLightbox.open") < appMain.indexOf('getElementById("doc-pane")'));
ok("IL-06 模块导出 window.__bbImageLightbox", /window\.__bbImageLightbox\s*=\s*\{\s*open:\s*open,\s*close:\s*close\s*\}/.test(js));
ok("IL-07 灯箱为模态 dialog 且带 aria-modal", /setAttribute\("role", "dialog"\)/.test(js) && /setAttribute\("aria-modal", "true"\)/.test(js));
ok("IL-08 状态类 img-lb-open 锁滚动", /img-lb-open/.test(js) && /body\.img-lb-open\s*\{\s*overflow:\s*hidden;\s*\}/.test(css));
ok("IL-09 点遮罩关闭 + Esc 关闭 + 焦点回触发点", /e\.target === root/.test(js) && /key === "Escape"/.test(js) && /prevFocus/.test(js) && /prevFocus\.focus/.test(js));
ok("IL-10 滚轮缩放 + 双击缩放 + 放大后拖拽平移", /addEventListener\("wheel"/.test(js) && /dblclick/.test(js) && /pointerdown/.test(js) && /setPointerCapture/.test(js));
ok("IL-11 左右键与底栏切图 + 计数 + 缩略图", /key === "ArrowLeft"/.test(js) && /key === "ArrowRight"/.test(js) && /img-lb-thumbs/.test(js) && /img-lb-count/.test(js));
ok("IL-12 保存走 bitbot.saveArtifact 并复用 i18n lbSaved/lbSaveFailed", /saveArtifact/.test(js) && /lbSaved/.test(js) && /lbSaveFailed/.test(js));
ok("IL-13 图标走共享注册表 __arkIcon，不新造 svg", /__arkIcon/.test(js) && !/<svg/i.test(js));
ok("IL-14 样式无裸色值（仅 token / color-mix）", !/#[0-9a-fA-F]{3,8}\b/.test(css) && !/rgba?\(/.test(css));
ok("IL-15 样式含 reduced-motion 兜底", /prefers-reduced-motion:\s*reduce/.test(css));
ok("IL-16 三语 lbZoomHint 均存在", (i18n.match(/lbZoomHint:/g) || []).length === 3 && /lbZoomHint:\s*"滚轮缩放/.test(dict) && /lbZoomHint:\s*"滾輪縮放/.test(dict) && /lbZoomHint:\s*"Scroll to zoom/.test(dict));
const jsCode = js.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
ok("IL-17 不通过 doc-pane 接管图片（代码不引用 dp-body / bb-doc-open / doc-pane）", !/dp-body|bb-doc-open|doc-pane/.test(jsCode));

console.log(`\nprove_image_lightbox: PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);
