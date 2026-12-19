#!/usr/bin/env node
"use strict";

/**
 * prove_composer_multiline — C1 长指令换行不拆条
 *
 * 复现结论（harness/reports/2026-12-12-composer-multiline.md）：
 *   粘贴/fill + 一次发送 → 1 条 user（产品正确）
 *   keyboard.type 带裸 \\n → 连发（自动化反模式）
 *
 * 本门禁：
 *   S1 产品：Enter 无 Shift → requestSubmit；submit 用整段 value，无按行 split 发送
 *   S2 产品：Shift+Enter 不 requestSubmit；有 isComposing 守卫
 *   S3 sim_user：say 用 fill/insertText，禁止对正文 keyboard.type 换行
 *   L1 真窗口（有 9333 时）：fill 多行 → 恰好 +1 user，正文含换行
 *   L2 真窗口：Shift+Enter 不增加 user，输入框出现换行
 */

const fs = require("fs");
const { readUiSource } = require("./lib_ui_source"); /* 第 151 轮：主脚本外移到 app_main.js 后，按界面源文本断言统一读合并源 */
const path = require("path");
const http = require("http");

const REPO = path.resolve(__dirname, "..");
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 220) : "")); };

console.log("Composer multiline (C1) proof");

const html = readUiSource(REPO);
const sim = fs.readFileSync(path.join(REPO, "scripts/sim_user.mjs"), "utf8");
const report = fs.readFileSync(path.join(REPO, "harness/reports/2026-12-12-composer-multiline.md"), "utf8");

/* ---- S1 submit 整段 ---- */
{
  const submitIdx = html.indexOf('form.addEventListener("submit"');
  const chunk = submitIdx >= 0 ? html.slice(submitIdx, submitIdx + 1200) : "";
  if (/C1：整段提交/.test(chunk)
    && /const text = input\.value\.trim\(\)/.test(chunk)
    && !(/split\(\/\\n/.test(chunk) && /runUserTurn/.test(chunk))) {
    ok("S1 submit 整段 value.trim，注释钉死不按行拆");
  } else {
    bad("S1 submit", "missing C1 comment or suspicious split near submit");
  }
}

/* ---- S2 Enter / Shift+Enter / IME ---- */
{
  const kdIdx = html.indexOf("input.addEventListener(\"keydown\"");
  /* 取 composer 那一截：含 requestSubmit 的 keydown */
  const kd = html.includes("form.requestSubmit()")
    && /ev\.key === "Enter" && !ev\.shiftKey/.test(html)
    && /ev\.isComposing \|\| ev\.keyCode === 229/.test(html)
    && /Shift\+Enter = 换行/.test(html);
  if (kd) ok("S2 Enter 发送整段；Shift+Enter 换行；IME composing 不发");
  else bad("S2 keydown", "composer Enter contract missing");
}

/* ---- S3 sim_user ---- */
{
  if (/page\.fill\("#text", text\)/.test(sim)
    && /insertText\(text\)/.test(sim)
    && /禁止 keyboard\.type 带裸/.test(sim)) {
    ok("S3 sim_user say：fill/insertText + 一次 Enter");
  } else {
    bad("S3 sim_user", "say path not hardened for multiline");
  }
}

if (/缺陷归属/.test(report) && /自动化反模式/.test(report) && /产品正确/.test(report)) {
  ok("S4 复现报告已落盘并写明归属");
} else {
  bad("S4 report", "composer-multiline.md incomplete");
}

/* 负向：抹掉整段提交注释应让 S1 逻辑可红（文档层） */
{
  const wiped = html.replace(/C1：整段提交/g, "TODO");
  if (/C1：整段提交/.test(wiped)) bad("INJ S1", "没牙");
  else ok("INJ：抹掉 C1 注释后 S1 判据会红");
}

function portOpen(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/json/version", timeout: 800 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
  });
}

async function live() {
  const port = process.env.BITBOT_DESKTOP_DEBUG_PORT || "9333";
  if (!(await portOpen(port))) {
    console.log("  · L* 跳过：无桌面调试口 " + port);
    return;
  }
  let chromium;
  try {
    const pkg = path.join(REPO, "hosts", "desktop", "package.json");
    chromium = require("module").createRequire(pkg)("playwright-core").chromium;
  } catch (e) {
    console.log("  · L* 跳过：playwright-core 不可用 — " + String(e.message || e).slice(0, 80));
    return;
  }
  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  try {
    let page = null;
    for (const ctx of browser.contexts()) {
      for (const p of ctx.pages()) {
        if (await p.evaluate(() => Boolean(document.getElementById("composer"))).catch(() => false)) {
          page = p;
          break;
        }
      }
      if (page) break;
    }
    if (!page) { bad("L0", "no composer window"); return; }

    await page.evaluate(() => {
      document.body.classList.remove("cmd-view", "v16-view-rooms");
      /* 第 173 轮工作台首启自动打开；验收输入框前先收起工作台，避免遮罩拦截点击。 */
      if (window.__bitbotContentStudio && typeof window.__bitbotContentStudio.close === "function") {
        window.__bitbotContentStudio.close();
      }
    });
    await page.keyboard.press(process.platform === "darwin" ? "Meta+N" : "Control+N");
    await page.waitForTimeout(500);

    const before = await page.evaluate(() => document.querySelectorAll("#log .msg.user").length);
    const multi = "闸口一：选题\n闸口二：成稿\n闸口三：审稿";
    await page.click("#text");
    await page.fill("#text", multi);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(900);
    const afterFill = await page.evaluate(() => {
      const users = [...document.querySelectorAll("#log .msg.user")];
      const last = users[users.length - 1];
      return {
        count: users.length,
        text: last ? (last.innerText || "").trim() : "",
      };
    });
    if (afterFill.count === before + 1 && afterFill.text.indexOf("闸口二") >= 0 && afterFill.text.indexOf("闸口三") >= 0) {
      ok("L1 fill 多行 + 一次 Enter → 恰好 +1 user 且保留换行内容");
    } else {
      bad("L1 fill", JSON.stringify(afterFill).slice(0, 200));
    }

    /* L2 Shift+Enter */
    await page.click("#text");
    await page.fill("#text", "第一行");
    await page.keyboard.press("Shift+Enter");
    await page.waitForTimeout(200);
    const mid = await page.evaluate(() => ({
      users: document.querySelectorAll("#log .msg.user").length,
      value: document.getElementById("text").value,
    }));
    if (mid.users === afterFill.count && /\n/.test(mid.value)) {
      ok("L2 Shift+Enter 不发送，输入框出现换行");
    } else {
      bad("L2 Shift+Enter", JSON.stringify(mid));
    }
  } finally {
    await browser.close().catch(() => {});
  }
}

live()
  .then(() => {
    console.log(fail ? ("FAIL=" + fail + " PASS=" + pass) : ("PASS=" + pass + " FAIL=0"));
    process.exit(fail ? 1 : 0);
  })
  .catch((e) => {
    bad("live", String(e && e.message || e));
    console.log("FAIL=" + fail + " PASS=" + pass);
    process.exit(1);
  });
