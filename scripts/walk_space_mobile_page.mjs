#!/usr/bin/env node
/**
 * walk_space_mobile_page.mjs — 第 242 轮：真浏览器（Chromium 390×844 手机视口）走查线上手机只读页 https://api.ai-bot.cc/m
 * 流程：打开 /m → 输错口令看到人话提示 → 用空间主人账号登录 → 看到真实对话列表 → 点开一条看正文（与本地一致由脚本外的 e2e 校验）→ 退出。
 * 截图落在 artifacts/space-mobile-walk/（gitignore）。口令只从 ~/.bitbot/space-owner.json 读，不打印。
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const require = createRequire(path.join(ROOT, "hosts", "desktop", "package.json"));
const { chromium } = require("playwright-core");

const BASE = process.env.BITBOT_MOBILE_URL || "https://api.ai-bot.cc/m";
const OUT = path.join(ROOT, "artifacts", "space-mobile-walk");
fs.mkdirSync(OUT, { recursive: true });
const owner = JSON.parse(fs.readFileSync(path.join(process.env.HOME, ".bitbot", "space-owner.json"), "utf8"));
const NAME = owner.member.name;
const PASS = owner.password;
const log = [];
const note = (m) => { log.push(m); console.log("  · " + m); };
const shot = async (page, name) => { await page.screenshot({ path: path.join(OUT, name + ".png"), fullPage: false }); };

/* playwright-core 自带的 chromium 版本号未必与本机缓存一致：优先用环境变量，其次找缓存里最新的可用二进制。 */
function resolveChromium() {
  if (process.env.BITBOT_CHROMIUM_PATH && fs.existsSync(process.env.BITBOT_CHROMIUM_PATH)) return process.env.BITBOT_CHROMIUM_PATH;
  const cache = path.join(process.env.HOME, "Library", "Caches", "ms-playwright");
  try {
    const dirs = fs.readdirSync(cache).sort().reverse();
    for (const d of dirs) {
      if (d.startsWith("chromium_headless_shell-")) {
        const sub = fs.readdirSync(path.join(cache, d)).find((x) => x.startsWith("chrome-headless-shell-"));
        const bin = path.join(cache, d, sub, "chrome-headless-shell");
        if (sub && fs.existsSync(bin)) return bin;
      }
    }
    for (const d of dirs) {
      if (/^chromium-\d+$/.test(d)) {
        const sub = fs.readdirSync(path.join(cache, d)).find((x) => x.startsWith("chrome-mac"));
        if (!sub) continue;
        const app = fs.readdirSync(path.join(cache, d, sub)).find((x) => x.endsWith(".app"));
        if (!app) continue;
        const bin = path.join(cache, d, sub, app, "Contents", "MacOS", app.replace(/\.app$/, ""));
        if (fs.existsSync(bin)) return bin;
      }
    }
  } catch (_) { /* fallthrough */ }
  return undefined;
}
const exe = resolveChromium();
const browser = await chromium.launch(Object.assign({ headless: true }, exe ? { executablePath: exe } : {}));
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "zh-CN" });
const page = await ctx.newPage();

async function gotoWithRetry(url, tries = 3) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 }); return true; } catch (e) { last = e; note("goto 重试 " + (i + 1) + ": " + String(e.message || e).slice(0, 80)); }
  }
  throw last;
}

try {
  await gotoWithRetry(BASE);
  await page.waitForSelector("#v-login:not(.hidden)", { timeout: 15000 });
  await shot(page, "01-login");
  note("01 登录页可见");

  /* 错口令一次 → 人话提示（且不触发锁） */
  await page.fill("#i-name", NAME);
  await page.fill("#i-pass", "wrong-password-000");
  await page.click("#b-submit");
  await page.waitForSelector("#m-login:not(.hidden)", { timeout: 20000 });
  const errText = (await page.textContent("#m-login")) || "";
  if (!/昵称或口令不对/.test(errText)) throw new Error("错口令提示不是人话: " + errText);
  await shot(page, "02-login-error");
  note("02 错口令提示：「" + errText.trim() + "」");

  /* 正确登录 */
  await page.fill("#i-pass", PASS);
  await page.click("#b-submit");
  await page.waitForSelector("#v-list:not(.hidden)", { timeout: 25000 });
  await page.waitForSelector("#l-list .item", { timeout: 25000 });
  const items = await page.$$eval("#l-list .item", (els) => els.map((e) => ({ name: (e.querySelector(".name") || {}).textContent || "", cnt: (e.querySelector(".cnt") || {}).textContent || "" })));
  if (!items.length) throw new Error("列表为空");
  await shot(page, "03-list");
  note("03 对话列表 " + items.length + " 条，第一条：「" + items[0].name + "」 " + items[0].cnt);

  /* 点开第一条最上面有消息的 */
  const idx = items.findIndex((x) => /[0-9]+ 条/.test(x.cnt) && !/^0 条/.test(x.cnt));
  await page.locator("#l-list .item").nth(idx >= 0 ? idx : 0).click();
  await page.waitForSelector("#v-detail:not(.hidden) .bubble", { timeout: 25000 });
  const title = ((await page.textContent("#d-title")) || "").trim();
  const meta = ((await page.textContent("#d-meta")) || "").trim();
  const bubbles = await page.$$eval("#d-body .bubble", (els) => els.map((e) => ({ who: (e.querySelector(".who") || {}).textContent || "", len: (e.textContent || "").length })));
  await shot(page, "04-detail");
  note("04 详情「" + title + "」 · " + meta + " · 气泡 " + bubbles.length + " 个（" + bubbles.map((b) => b.who).join("/") + "）");

  /* 返回 → 退出 → 回登录页 */
  await page.click("#b-back");
  await page.waitForSelector("#v-list:not(.hidden)", { timeout: 8000 });
  await page.click("#b-logout");
  await page.waitForSelector("#v-login:not(.hidden)", { timeout: 8000 });
  const stored = await page.evaluate(() => localStorage.getItem("bitbot.mobile.session"));
  if (stored) throw new Error("退出后 localStorage 仍有登录态");
  await shot(page, "05-logged-out");
  note("05 退出后回到登录页，localStorage 已清空");

  fs.writeFileSync(path.join(OUT, "walk.json"), JSON.stringify({ ok: true, items, detail: { title, meta, bubbles }, log }, null, 2));
  console.log("\n✓ MOBILE WALK PASS");
} catch (e) {
  try { await shot(page, "99-failure"); } catch (_) {}
  fs.writeFileSync(path.join(OUT, "walk.json"), JSON.stringify({ ok: false, error: String(e && e.message || e), log }, null, 2));
  console.error("\n✗ MOBILE WALK FAIL: " + (e && e.message || e));
  process.exitCode = 1;
} finally {
  await browser.close();
}
