#!/usr/bin/env node
"use strict";

/**
 * prove_public_site — 公开章程站没有滑成运行时或聊天演示。
 *
 * 锁的是 ADR 0015 的边界，不是像素：
 *   · site/ 不是 MoonBit 包
 *   · 页面无脚本、无表单
 *   · 文案承认桌面路径、MoonBit、转发名，且不把转发名当成发布目标
 *   · 部署脚本只上传 site/，并拒绝 bitbot.ai-bot.cc
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const SITE = path.join(REPO, "site");
const EMOJI =
  /[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F2FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{1F1E6}-\u{1F1FF}]/u;

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m) => { fail++; console.log("  ✗ " + m); };

function read(rel) {
  return fs.readFileSync(path.join(REPO, rel), "utf8");
}

const pages = ["index.html", "boundary.html", "start.html", "404.html"].map((name) => {
  const rel = path.join("site", name);
  return { rel, html: read(rel) };
});
const all = pages.map((p) => p.html).join("\n");

if (!fs.existsSync(path.join(SITE, "moon.pkg"))) ok("site/ 没有 moon.pkg");
else bad("site/ 不得成为 MoonBit 包");

for (const p of pages) {
  if (/<script[\s>]/i.test(p.html)) bad(p.rel + " 含脚本");
  else ok(p.rel + " 无脚本");
  if (/<form[\s>]/i.test(p.html)) bad(p.rel + " 含表单");
  else ok(p.rel + " 无表单");
  if (EMOJI.test(p.html)) bad(p.rel + " 用 emoji 当图标");
  else ok(p.rel + " 无 emoji 图标");
  if (/style="/i.test(p.html)) bad(p.rel + " 有行内样式");
  else ok(p.rel + " 无行内样式");
}

const index = pages[0].html;
if (index.includes("MoonBit") && index.includes("自己的电脑") && index.includes("bitbot.ai-bot.cc/m")) {
  ok("首页点明内核、自有机器和转发入口");
} else bad("首页缺 MoonBit / 自己的电脑 / bitbot.ai-bot.cc/m");

if (index.includes("不把聊天演示当成做完")) ok("首页拒绝聊天演示冒充完成");
else bad("首页没有拒绝聊天演示");

if (index.includes("在这台电脑上启动") && index.includes("shell")) {
  ok("首页是产品窗落地且主 CTA 指向启动");
} else bad("首页缺少产品窗或启动 CTA");

if (pages[1].html.includes("不运行回合") && pages[1].html.includes("不保存对话")) {
  ok("边界页写明本站不跑回合、不存对话");
} else bad("边界页没有写明本站的限度");

if (pages[2].html.includes("scripts/start-desktop.sh") && pages[2].html.includes("不会假装能聊")) {
  ok("启动页指向桌面端，并拒绝空密钥装聊");
} else bad("启动页没有桌面启动路径或缺诚实失败");

const banned = ["免费试用", "立即注册", "在线聊天", "LocalBrain", "U-PASS", "CM-"];
for (const word of banned) {
  if (all.includes(word)) bad("公开页出现禁用说法：" + word);
  else ok("公开页没有「" + word + "」");
}

const deploy = read("scripts/deploy_public_site.sh");
if (deploy.includes('pages deploy "$ROOT/site"') && deploy.includes("--project-name bitbot-charter")) {
  ok("部署只上传 site/ 并使用章程项目名");
} else bad("部署脚本没有把上传范围锁在 site/");

if (deploy.includes("bitbot.ai-bot.cc") && /拒绝/.test(deploy) && deploy.includes("exit 2")) {
  ok("部署脚本拒绝接管转发名");
} else bad("部署脚本没有拒绝 bitbot.ai-bot.cc");

const toml = read("site/wrangler.toml");
if (/pages_build_output_dir\s*=\s*"\."/.test(toml) && /name\s*=\s*"bitbot-charter"/.test(toml)) {
  ok("wrangler 项目名与输出目录正确");
} else bad("wrangler.toml 项目名或输出目录不对");

console.log("\nprove_public_site: PASS=" + pass + " FAIL=" + fail);
process.exit(fail === 0 ? 0 : 1);
