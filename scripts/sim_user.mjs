#!/usr/bin/env node
/* 模拟用户：在真的 Bit Bot 桌面窗口里打字、发送、等回复、截图。
 *
 * 为什么不用启动时那个「跑一轮就退出」的入口：那条路不经过界面，
 * 输入框、消息气泡、图有没有显示出来，一样都看不到。这里连的是正在运行的窗口，
 * 一次只做一个动作，做完就退出，窗口留着，下一句接着聊。
 *
 * 先启动：
 *   BITBOT_DESKTOP_DEBUG_PORT=9333 bash scripts/start-desktop.sh
 * 再操作：
 *   node scripts/sim_user.mjs say "帮我做一篇公众号"     发一句并等回复结束
 *   node scripts/sim_user.mjs last                      读最后一条回复
 *   node scripts/sim_user.mjs shot /tmp/a.png           截当前窗口
 *   node scripts/sim_user.mjs new                       新对话
 *   node scripts/sim_user.mjs eval "document.title"     读界面状态
 */

import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "..", "hosts", "desktop", "package.json"));
const { chromium } = require("playwright-core");

const PORT = process.env.BITBOT_DESKTOP_DEBUG_PORT || "9333";
const TURN_TIMEOUT_MS = Number(process.env.SIM_USER_TURN_TIMEOUT_MS || 900000);

function out(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
}

async function mainWindow(browser) {
  for (const ctx of browser.contexts()) {
    for (const page of ctx.pages()) {
      const has = await page.evaluate(() => Boolean(document.getElementById("composer"))).catch(() => false);
      if (has) return page;
    }
  }
  throw new Error("没找到 Bit Bot 主窗口：确认应用已用 BITBOT_DESKTOP_DEBUG_PORT 启动");
}

function readState(page) {
  return page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("#log .msg"));
    const tp = document.getElementById("turn-progress");
    const last = rows[rows.length - 1];
    const tpDisplay = tp ? String(tp.style.display || "") : "none";
    const tpState = tp ? tp.getAttribute("data-state") || tp.dataset.state || "" : "";
    return {
      rows: rows.length,
      typing: document.querySelectorAll("#log .msg .typing").length,
      streaming: document.querySelectorAll('#log .msg[data-streaming="1"]').length,
      turn_busy: document.body.classList.contains("turn-busy"),
      /* 收尾后 data-state 常停在 "done"（不是 idle）；行隐藏也算空闲。 */
      progress: tpState,
      progress_visible: Boolean(tp && tpDisplay !== "none"),
      progress_text:
        tp && tpDisplay !== "none" ? (tp.textContent || "").trim().slice(0, 80) : "",
      last_len: last ? (last.innerText || "").length : 0,
    };
  });
}

/** 进度条空闲：idle/空/done，或行已隐藏；且无 typing / streaming / turn-busy。 */
function isTurnIdle(s) {
  const progIdle =
    !s.progress_visible ||
    s.progress === "idle" ||
    s.progress === "" ||
    s.progress === "done";
  return progIdle && !s.turn_busy && s.typing === 0 && s.streaming === 0;
}

/* 回合结束的判据：进度空闲、没有打字/流式，且最后一条字数连续 4 秒没变。
   坑：finishProgressRow 把 data-state 设成 "done" 而不是 "idle"——只认 idle 会挂死。 */
async function waitTurn(page) {
  const t0 = Date.now();
  let prev = "";
  let stableSince = Date.now();
  while (Date.now() - t0 < TURN_TIMEOUT_MS) {
    const s = await readState(page);
    const key = s.rows + ":" + s.last_len;
    if (key !== prev) {
      prev = key;
      stableSince = Date.now();
    }
    if (isTurnIdle(s) && Date.now() - stableSince >= 4000) {
      return { finished: true, waited_ms: Date.now() - t0, state: s };
    }
    await page.waitForTimeout(500);
  }
  return { finished: false, waited_ms: Date.now() - t0, state: await readState(page) };
}

function readLast(page, n) {
  return page.evaluate((count) => {
    const rows = Array.from(document.querySelectorAll("#log .msg")).slice(-count);
    return rows.map((el) => ({
      cls: el.className,
      text: (el.innerText || "").trim(),
      images: Array.from(el.querySelectorAll("img")).map((img) => ({
        src: String(img.getAttribute("src") || "").slice(0, 200),
        shown: img.complete && img.naturalWidth > 0,
        w: img.naturalWidth,
        h: img.naturalHeight,
      })),
    }));
  }, n);
}

async function run() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd) {
    out({ ok: false, error: "usage: sim_user.mjs say|last|shot|new|eval ..." });
    process.exit(2);
  }
  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + PORT);
  try {
    const page = await mainWindow(browser);
    if (cmd === "say") {
      const text = rest.join(" ");
      if (!text.trim()) throw new Error("say 后面要跟一句话");
      /* 指挥台 / 群列表会把 #composer 藏起来；模拟用户先回到对话面。 */
      await page.evaluate(() => {
        document.body.classList.remove("cmd-view");
        document.body.classList.remove("v16-view-rooms");
        const composer = document.getElementById("composer");
        if (composer) {
          composer.style.display = "";
          composer.hidden = false;
        }
        const chatTab = Array.from(document.querySelectorAll("button, .v16-tab, [data-view]")).find(
          (el) => /对话|聊天|Chat|Bots/.test(el.textContent || "") || el.getAttribute("data-view") === "bots",
        );
        if (chatTab) chatTab.click();
      });
      await page.waitForTimeout(300);
      const before = await readState(page);
      /* 像人一样：点输入框、整段填入、按一次回车。
         禁止 keyboard.type 带裸 \\n：每个换行键会触发「Enter 发送」，
         长指令会被拆成多条 user message（C1 / prove_composer_multiline）。 */
      await page.click("#text");
      await page.fill("#text", text);
      const inBox = await page.inputValue("#text");
      if (inBox !== text) {
        /* fill 偶发吃掉换行时，用 insertText 整段写入，仍只发一次 Enter */
        await page.click("#text");
        await page.evaluate(() => {
          const el = document.getElementById("text");
          if (el) el.value = "";
        });
        await page.keyboard.insertText(text);
      }
      await page.keyboard.press("Enter");
      await page.waitForTimeout(1500);
      const waited = await waitTurn(page);
      const after = await readState(page);
      const added = Math.max(1, after.rows - before.rows);
      out({ ok: waited.finished, waited_ms: waited.waited_ms, rows_before: before.rows, rows_after: after.rows, messages: await readLast(page, added) });
    } else if (cmd === "last") {
      out({ ok: true, messages: await readLast(page, Number(rest[0]) || 1) });
    } else if (cmd === "shot") {
      const file = rest[0] || "/tmp/bitbot-sim-user.png";
      await page.screenshot({ path: file });
      out({ ok: true, path: file });
    } else if (cmd === "new") {
      await page.keyboard.press(process.platform === "darwin" ? "Meta+N" : "Control+N");
      await page.waitForTimeout(800);
      out({ ok: true, state: await readState(page) });
    } else if (cmd === "eval") {
      const value = await page.evaluate((src) => {
        // eslint-disable-next-line no-eval
        return (0, eval)(src);
      }, rest.join(" "));
      out({ ok: true, value });
    } else {
      throw new Error("未知动作：" + cmd);
    }
  } finally {
    /* 只断开连接，不关应用：窗口要留给下一句。 */
    await browser.close().catch(() => {});
  }
}

run().catch((err) => {
  out({ ok: false, error: String((err && err.message) || err) });
  process.exit(1);
});
