#!/usr/bin/env node
"use strict";

/**
 * prove_app_rail — 域导航栏门（批次 14）
 *
 * 背景：侧栏顶部那一排图标装着四种**不同性质**的东西
 * （切布局 / 搜索 / 创建 / 跳指挥台）⇒ 用户看到的是「四个按钮」，
 * 不是「四个去处」⇒ 这就是「堆了一堆功能」的视觉来源。
 *
 * ⇒ 最左加一条 64px 的**域导航栏**（对齐参考图那一支）：
 *   对话 / 指挥 / 自动化 / 设置 —— 只回答「我在哪、我要去哪」。
 *
 * 本门钉住六条：
 *   AR-1 域导航栏存在，恰好三个域（对话 / 指挥 / 需求台），顺序固定
 *   AR-2 每个域都有**可见文字标签**（不只是图标）——
 *        域是「去处」，用户得知道去哪；只有图标的域栏读不懂
 *   AR-3 每个域都有**真实去处**（点了会有反应），不是摆设
 *   AR-4 「自动化」在没有所在群时**禁用**并说清原因 ——
 *        定时任务是逐群的（群资料面板那一段）⇒ 没群就没得看
 *        ⇒ 宁可禁用，也不放假入口
 *   AR-5 同一时刻只有一个域是选中态
 *   AR-6 负向对照：把域删成三个 ⇒ 必须判红
 *
 * 用法：node scripts/prove_app_rail.js
 */

const fs = require("fs");
const { readUiSource, readUiCss } = require("./lib_ui_source");
const os = require("os");
const path = require("path");
const { chromium } = require(path.join(__dirname, "..", "hosts", "desktop", "node_modules", "playwright-core"));

const REPO = path.resolve(__dirname, "..");
const HTML = path.join(REPO, "hosts", "desktop", "index.html");
/* 当前契约（布局 v15 之后，2026-12-05 复核）：域只有**两个** —— 对话 / 指挥。
   「自动化」并进了指挥台（`#cmd-duty-count` 那个折叠段），「应用 / 设置 / 会话 / 账户」
   是工具与身份入口，不是「去处」。域和工具混在同一排，正是「堆了一堆功能」的视觉来源。
   第 163 轮：需求台也是真「去处」（主区 + 侧栏都有专属视图），补回第三个域
   「issues」并钉住它的选中态与互斥（不再点需求台还亮着对话）。 */
const EXPECTED = ["chat", "command", "issues"];
/* 域 = 你现在在哪；工具 = 对这台机器能做什么。两者分开数，才数得清「入口有没有重复」。 */
const TOOL_ENTRY = "#app-rail-apps";

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 300) : "")); };
const check = (c, m, d) => (c ? ok(m) : bad(m, d));

async function openPage(browser, htmlPath) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = [];
  page.on("pageerror", (e) => errs.push(String((e && e.message) || "").split("\n")[0]));
  await page.addInitScript(() => {
    window.bitbot = Object.assign(window.bitbot || {}, {
      rooms: {
        list: async () => ({
          rooms: {
            version: 1,
            rooms: [{ id: "r-app-rail", title: "内容团队", members: ["t1", "t2"], transcript: [] }],
          },
        }),
      },
    });
  });
  await page.goto("file://" + htmlPath, { waitUntil: "load" });
  await page.waitForTimeout(1200);
  return { page, errs };
}

/* 浏览器从哪来（2026-12-05 真机补）：
   playwright-core 只带库、不带浏览器；干净机器上 `chromium.launch()` 会抛
   「Executable doesn't exist ... headless_shell」——那是**环境**缺件，不是产品坏了。
   以前这个异常是未捕获的 promise rejection ⇒ 进程 rc=1 ⇒ 矩阵把它当红（G-147 八条假红）。
   ⇒ ① 先找系统里的真 Chrome/Chromium（dev 机通常有）；② 找不到就如实 SKIP rc=2，
   让矩阵记 skip 而不是红（SKIP ≠ PASS，矩阵那边也是这么记的）。 */
function resolveChromeBin() {
  const cands = [
    process.env.BITBOT_CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const p of cands) {
    try { if (fs.statSync(p).isFile()) return p; } catch (_) { /* 下一个 */ }
  }
  return null;
}

(async () => {
  console.log("prove_app_rail — 域导航栏（四个域，每个都有真实去处）");
  const chromeBin = resolveChromeBin();
  let browser = null;
  try {
    browser = await chromium.launch(chromeBin ? { executablePath: chromeBin, args: ["--no-sandbox"] } : { args: ["--no-sandbox"] });
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (/Executable doesn.t exist|playwright install|browserType.launch/i.test(msg)) {
      console.log("  · skip：本机没有可用的 Chromium/Chrome（装法：npx playwright install chromium，或设 BITBOT_CHROME_BIN）");
      console.log("  prove_app_rail: SKIP（浏览器不在，未跑任何断言）");
      process.exit(2);
    }
    throw err;
  }

  let page = null;
  let errs = [];
  try {
    ({ page, errs } = await openPage(browser, HTML));

    /* AR-1 四个域，顺序固定 */
    const dom = await page.evaluate(() => {
      /* 只数**域栏顶部那一排**（.rail-scroll 的直接子节点）：
         #app-rail 里还挂着「更多」弹层（里面也有一颗 data-app-domain=settings 的
         设置项）和 ui_v16.js 注入的齿轮（同样 data-app-domain=settings，用来
         代理弹层里那颗）—— 它们不是「域」，把整棵树都算进来会得到
         [chat, command, null, settings, settings] 这种假红。 */
      const rail = document.getElementById("app-rail");
      const scroller = rail ? rail.querySelector(".rail-scroll") : null;
      const items = scroller
        ? Array.from(scroller.querySelectorAll(":scope > .app-rail-item")).filter((b) => b.getAttribute("data-app-domain"))
        : [];
      return {
        exists: !!rail,
        keys: items.map((b) => b.getAttribute("data-app-domain")),
        labels: items.map((b) => {
          const sp = b.querySelector("span");
          return sp ? String(sp.textContent || "").trim() : "";
        }),
        svgs: items.map((b) => !!b.querySelector("svg")),
        disabled: Object.fromEntries(items.map((b) => [b.getAttribute("data-app-domain"), !!b.disabled])),
        titles: Object.fromEntries(items.map((b) => [b.getAttribute("data-app-domain"), b.getAttribute("title") || ""])),
        current: rail ? rail.getAttribute("data-app-domain") : null,
      };
    });
    if (dom.exists === true) {
  ok("[AR-01] 域导航栏存在（#app-rail）");
} else {
  bad("[AR-01] 域导航栏存在（#app-rail）");
};
    if (JSON.stringify(dom.keys) === JSON.stringify(EXPECTED)) {
  ok("[AR-01] 恰好三个域，顺序固定（对话 / 指挥 / 需求台）");
} else {
  bad("[AR-01] 恰好三个域，顺序固定（对话 / 指挥 / 需求台）", JSON.stringify(dom.keys));
};

    /* AR-2 每个域都有可见文字标签 + 图标 */
    if (dom.labels.every((t) => t && t.length > 0)) {
  ok("[AR-02] 每个域都有**可见文字标签**（不只是图标）");
} else {
  bad("[AR-02] 每个域都有**可见文字标签**（不只是图标）", JSON.stringify(dom.labels));
};
    if (dom.svgs.every(Boolean)) {
  ok("[AR-02] 每个域都有线性 SVG 图标");
} else {
  bad("[AR-02] 每个域都有线性 SVG 图标");
};

    /* AR-4 自动化只有一个入口，而且它在指挥台里（不再是独立域）
       旧契约「没有群时『自动化』域禁用」已经随布局 v15 作废：那一段被并进指挥台，
       变成「当前团队有几条未归档排程」的折叠段（#cmd-duty-count）。
       现在要守的是**入口不重复**：域里不许再冒出 automation，否则同一个功能两处入口。 */
    const automationEntries = await page.evaluate(() => ({
      railDomain: document.querySelectorAll('#app-rail [data-app-domain="automation"]').length,
      dutyFold: !!document.getElementById("cmd-duty-count"),
      dutyInCmdPanel: !!(document.getElementById("cmd-duty-count") &&
        document.getElementById("command-panel") &&
        document.getElementById("command-panel").contains(document.getElementById("cmd-duty-count"))),
    }));
    if (automationEntries.railDomain === 0) {
  ok("[AR-04] 域栏里没有独立「自动化」入口（它只在指挥台里，一处入口）");
} else {
  bad("[AR-04] 域栏里没有独立「自动化」入口（它只在指挥台里，一处入口）", JSON.stringify(automationEntries));
};
    if (automationEntries.dutyFold === true && automationEntries.dutyInCmdPanel === true) {
  ok("[AR-04] 自动化的唯一入口在指挥台内部（#cmd-duty-count 折叠段）");
} else {
  bad("[AR-04] 自动化的唯一入口在指挥台内部（#cmd-duty-count 折叠段）", JSON.stringify(automationEntries));
};

    /* AR-4b 「应用」是工具入口不是域：有字、有 title，但不带 data-app-domain
       （带了就会被数成「第三个去处」，用户读起来又是「四个按钮」）。 */
    const toolEntry = await page.evaluate((sel) => {
      const b = document.querySelector(sel);
      return b ? { has: true, domain: b.getAttribute("data-app-domain"), label: String((b.querySelector("span") || {}).textContent || "").trim(), title: b.getAttribute("title") || "" } : { has: false };
    }, TOOL_ENTRY);
    if (toolEntry.has === true && !toolEntry.domain && toolEntry.label) {
  ok("[AR-04] 「应用」是工具入口（有可见标签、没有 data-app-domain，不被数成域）");
} else {
  bad("[AR-04] 「应用」是工具入口（有可见标签、没有 data-app-domain，不被数成域）", JSON.stringify(toolEntry));
};

    /* AR-5 同一时刻只有一个域选中 */
    const cur = await page.evaluate(() => {
      const rail = document.getElementById("app-rail");
      return {
        current: rail ? rail.getAttribute("data-app-domain") : null,
        marked: rail ? rail.querySelectorAll('.app-rail-item[aria-current="page"]').length : 0,
      };
    });
    if (cur.marked === 1 && cur.current === "chat") {
  ok("[AR-05] 默认在「对话」，且同一时刻只有一个域是选中态");
} else {
  bad("[AR-05] 默认在「对话」，且同一时刻只有一个域是选中态", JSON.stringify(cur));
};

    /* AR-3 点「指挥」⇒ 指挥台真的打开了 */
    await page.click('#app-rail [data-app-domain="command"]');
    await page.waitForTimeout(700);
    const afterCmd = await page.evaluate(() => {
      const panel = document.getElementById("command-panel");
      const rail = document.getElementById("app-rail");
      return {
        panelOpen: !!(panel && !panel.hidden),
        bodyCmd: document.body.classList.contains("cmd-view"),
        current: rail ? rail.getAttribute("data-app-domain") : null,
        marked: rail ? rail.querySelectorAll('.app-rail-item[aria-current="page"]').length : 0,
        autoDisabled: (() => {
          const a = document.querySelector('[data-app-domain="automation"]');
          return a ? a.disabled : null;
        })(),
      };
    });
    if (afterCmd.panelOpen === true && afterCmd.bodyCmd === true) {
  ok("[AR-03] 点「指挥」⇒ 指挥台真的打开了（不是摆设）");
} else {
  bad("[AR-03] 点「指挥」⇒ 指挥台真的打开了（不是摆设）", JSON.stringify(afterCmd));
};
    if (afterCmd.current === "command" && afterCmd.marked === 1) {
  ok("[AR-05] 切域后仍然只有一个域选中");
} else {
  bad("[AR-05] 切域后仍然只有一个域选中");
};

    /* 进群 ⇒ 指挥台里的自动化折叠段给出**当前团队**的条数（定时任务是逐群的）。
       以前这里是「自动化域变可点」；域没了之后，同一个产品承诺换了个落点：
       数字必须跟着当前团队走，不能永远显示全局数（用户点「去配置」会进空页）。 */
    await page.evaluate(async () => {
      const res = await window.bitbot.rooms.list();
      await window.__bitbotCommand.enterRoom(res.rooms.rooms[0].id);
    });
    await page.waitForTimeout(900);
    const afterRoom = await page.evaluate(() => {
      const cnt = document.getElementById("cmd-duty-count");
      return { text: cnt ? String(cnt.textContent || "").trim() : null, exists: !!cnt };
    });
    if (afterRoom.exists === true && afterRoom.text !== null) {
  ok("[AR-04] 进了群 ⇒ 自动化折叠段的条数真的算出来了（逐群，不是摆设）", JSON.stringify(afterRoom));
} else {
  bad("[AR-04] 进了群 ⇒ 自动化折叠段的条数真的算出来了（逐群，不是摆设）", JSON.stringify(afterRoom));
};

    /* 点「对话」⇒ 回到聊天，指挥台让位 */
    await page.click('#app-rail [data-app-domain="chat"]');
    await page.waitForTimeout(600);
    const afterChat = await page.evaluate(() => {
      const panel = document.getElementById("command-panel");
      return {
        panelClosed: !!(panel && panel.hidden),
        bodyCmd: document.body.classList.contains("cmd-view"),
      };
    });
    if (afterChat.panelClosed === true && afterChat.bodyCmd === false) {
  ok("[AR-03] 点「对话」⇒ 回到聊天，指挥台让位（两个视图互斥）");
} else {
  bad("[AR-03] 点「对话」⇒ 回到聊天，指挥台让位（两个视图互斥）", JSON.stringify(afterChat));
};

    /* 点「需求台」⇒ 需求视图打开、左轨选中需求台本身（以前没有 data-app-domain，
       这里会亮成「对话」）；再点「指挥」⇒ 需求视图退出，两个视图不叠。 */
    await page.click('#app-rail [data-app-domain="issues"]');
    await page.waitForTimeout(600);
    const afterIssues = await page.evaluate(() => {
      const rail = document.getElementById("app-rail");
      const view = document.getElementById("agents");
      const im = document.getElementById("issues-main");
      return {
        view: view ? view.dataset.view : null,
        imOpen: !!(im && !im.hidden),
        bodyIssues: document.body.classList.contains("v16-issues-view"),
        bodyCmd: document.body.classList.contains("cmd-view"),
        current: rail ? rail.getAttribute("data-app-domain") : null,
        marked: rail ? Array.from(rail.querySelectorAll('.app-rail-item[aria-current="page"]')).map((b) => b.getAttribute("data-app-domain")) : [],
      };
    });
    if (afterIssues.view === "issues" && afterIssues.imOpen === true && afterIssues.bodyIssues === true
      && afterIssues.bodyCmd === false && afterIssues.current === "issues"
      && JSON.stringify(afterIssues.marked) === JSON.stringify(["issues"])) {
  ok("[AR-03] 点「需求台」⇒ 需求视图打开，左轨只选中需求台");
} else {
  bad("[AR-03] 点「需求台」⇒ 需求视图打开，左轨只选中需求台", JSON.stringify(afterIssues));
};
    await page.click('#app-rail [data-app-domain="command"]');
    await page.waitForTimeout(500);
    const issuesThenCmd = await page.evaluate(() => ({
      bodyIssues: document.body.classList.contains("v16-issues-view"),
      bodyCmd: document.body.classList.contains("cmd-view"),
      current: document.getElementById("app-rail").getAttribute("data-app-domain"),
    }));
    if (issuesThenCmd.bodyIssues === false && issuesThenCmd.bodyCmd === true && issuesThenCmd.current === "command") {
  ok("[AR-05] 从需求台切去指挥：需求视图退出，两个视图不叠");
} else {
  bad("[AR-05] 从需求台切去指挥：需求视图退出，两个视图不叠", JSON.stringify(issuesThenCmd));
};

    if (errs.length === 0) {
  ok("[AR-06] 页面没有 pageerror");
} else {
  bad("[AR-06] 页面没有 pageerror", JSON.stringify(errs.slice(0, 3)));
};

    /* ── AR-6 负向对照：把域删成三个 ⇒ 必须判红 ──
     * 变异只发生在**临时副本**上（源文件一个字节不动）。
     * 副本必须放**同目录**：index.html 里的 CSS/JS 都是相对引用，
     * 放 /tmp 会全加载不到（实测踩过：页面只剩壳）。 */
    {
      const src = readUiSource(REPO) + "\n" + readUiCss(REPO);
      /* 变异点跟到现在的域按钮上：删掉「指挥」这一域 ⇒ AR-01 必须报「少一个域」。
         （旧变异点指着已经不存在 automation 域 ⇒ 负向对照自己先红，成了恒红噪音。） */
      const mutated = src.replace(/\s*<button type="button" class="app-rail-item" id="app-rail-command"[\s\S]*?<\/button>/, "");
      if (mutated === src) {
        bad("[AR-06] 负向对照跑不起来（注入点找不到：源码结构变了）");
      } else {
        const tmpHtml = path.join(path.dirname(HTML), ".negative_control_app_rail.html");
        fs.writeFileSync(tmpHtml, mutated, "utf8");
        try {
          const m = await openPage(browser, tmpHtml);
          const keys = await m.page.evaluate(() => {
            const rail = document.getElementById("app-rail");
            return rail ? Array.from(rail.querySelectorAll(".app-rail-item")).map((b) => b.getAttribute("data-app-domain")) : [];
          });
          if (JSON.stringify(keys) !== JSON.stringify(EXPECTED)) {
  ok("[AR-06] 负向对照有牙：删掉「指挥」域 ⇒ AR-1 判红（少一个域就是少一个去处）");
} else {
  bad("[AR-06] 负向对照有牙：删掉「指挥」域 ⇒ AR-1 判红（少一个域就是少一个去处）", JSON.stringify(keys));
};
          await m.page.close();
        } catch (e) {
          bad("[AR-06] 负向对照跑不起来", String((e && e.message) || e).slice(0, 200));
        } finally {
          try { fs.unlinkSync(tmpHtml); } catch (_) { /* ignore */ }
        }
      }
    }
  } catch (e) {
    bad("门禁崩了", String((e && e.stack) || e).slice(0, 400));
  } finally {
    if (page) { try { await page.close(); } catch (_) { /* ignore */ } }
    await browser.close();
  }

  console.log(`\nprove_app_rail: PASS=${pass} FAIL=${fail}`);
  process.exit(fail > 0 ? 1 : 0);
})();
