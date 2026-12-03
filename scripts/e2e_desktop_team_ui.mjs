/* e2e_desktop_team_ui.mjs — 团队/群组 UI 的真渲染门禁。
 *
 * 群资料面板（成员 / 定时任务 / 资料库）与群聊 @ 提及浮层，只有在真渲染里
 * 才验得了：单测看不见「浮层压在消息上」「回车把消息误发出去」。
 * 这个门禁启动真 app（hosts/desktop/main.js），用真键鼠事件驱动，然后断言：
 *   T-01  侧栏群组行显示群名与成员数（数据源 = 真的 rooms.json）。
 *   T-02  点群行 → 进入该群，banner 标题是群名。
 *   T-03  点「群资料」→ rail 真的可见；分段 tab 默认「成员」；切「资料库」
 *         后条目与类型可见（设计稿三段式：成员/定时任务/资料库）。
 *   T-04  输入 @ → 提及浮层出现，候选 = 全体 + 本群成员。
 *   T-05  浮层落在输入框正上方、左边缘对齐（不是盖在消息上）。
 *   T-06  ↑↓ + 回车 → 插入 "@<成员名> "，浮层收起，而且**消息没有被误发出去**。
 *   T-07  Esc → 浮层关闭。
 *   T-09  团队详情是 460 浮层（G-28 #4）：position:fixed、宽 460、贴 header 下沿、
 *         不占网格第三列（--panel-w:0）。
 *   T-10  成员管理真写：从 Bot 库加人 → 移除 → 2 人下限保护 → rooms.json 落盘
 *         （成员回到原状，进/出各留一条 system 行）。
 *
 * 跑之前把 data/desktop/{bots,rooms}.json 换成夹具，跑完原样还原
 * （和 e2e_desktop_layout_target.mjs 同一套手法）。electron / 显示环境
 * 不可用时如实打印 SKIP —— 跳过的门禁永远不算 PASS。
 *
 * （上面那句是初版写法，已作废：夹具不再写进真仓库。app 用
 * BITBOT_REPO_ROOT 指向临时根目录，夹具只存在于那里，跑完整个删掉。
 * 「跑完再还原」会输给 app 退出时的落盘，把夹具留在用户数据里。
 * 现在最后一条断言 T-08 现场验证「用户的 data/desktop 一个字节没动」。）
 */
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { execSync } from "child_process";

import { resolveElectronBinary } from "./electron_bin.mjs";
import { electronLaunchEnv, electronUserDataDir, isolatedRepoRoot, gateAppEnv } from "./electron_env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..");
const DESKTOP = path.join(REPO, "hosts/desktop");
const ELECTRON = resolveElectronBinary(DESKTOP);

let PASS = 0,
  FAIL = 0,
  SKIP = 0;
const ok = (m) => {
  PASS++;
  console.log("  ✓ " + m);
};
const bad = (m, d) => {
  FAIL++;
  console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 240) : ""));
};
const skip = (m, why) => {
  SKIP++;
  console.log("  · SKIP " + m + " — " + why);
};
const done = (name) => {
  console.log(name + ": PASS=" + PASS + " FAIL=" + FAIL + " SKIP=" + SKIP);
  process.exit(FAIL ? 1 : 0);
};

if (!fs.existsSync(ELECTRON)) {
  console.log("e2e_desktop_team_ui: SKIP — electron dist missing (" + ELECTRON + ")");
  console.log("e2e_desktop_team_ui: PASS=0 FAIL=0 SKIP=1");
  process.exit(0);
}
/* macOS 自带窗口系统，不需要 DISPLAY；Linux 没 DISPLAY 又没 xvfb 就真跑不了。 */
if (process.platform === "linux" && !process.env.DISPLAY) {
  let hasXvfb = false;
  try {
    execSync("command -v xvfb-run", { stdio: "ignore" });
    hasXvfb = true;
  } catch {
    /* none */
  }
  if (!hasXvfb) {
    console.log("e2e_desktop_team_ui: SKIP — no DISPLAY and no xvfb-run");
    console.log("e2e_desktop_team_ui: PASS=0 FAIL=0 SKIP=1");
    process.exit(0);
  }
}

const require = createRequire(path.join(REPO, "hosts/desktop/package.json"));
const { _electron } = require("playwright-core");

/* ---- 夹具与还原 ----
 *
 * 夹具不再写进真仓库的 data/desktop —— 那是用户的运行时状态（群聊、bot 列表、
 * 密钥落盘）。整个 app 用 BITBOT_REPO_ROOT 指到一个临时根目录，夹具只存在于
 * 那里，跑完整个临时目录删掉。
 *
 * 「跑完再把真文件还原回去」是错的：app 退出时的落盘和还原动作会赛跑，
 * 还原经常输，真仓库就留下夹具内容（这个门禁第一版就是这么把一个测试群
 * 留在了用户数据里）。隔离 + 事后断言"真数据一个字节没动"才是能自证的。
 */
const REAL_BOTS = path.join(REPO, "data/desktop/bots.json");
const REAL_ROOMS = path.join(REPO, "data/desktop/rooms.json");
const realSnap = () =>
  [REAL_BOTS, REAL_ROOMS].map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f) : null]);
/* 断言要针对**因果**：本门禁的夹具有没有漏进用户的 data/desktop。
   直接比"运行前后字节一致"会被别的并发门禁误伤（仓库里另有几个门禁按真实
   REPO_ROOT 跑，会写 data/desktop）—— 那不是本门禁的锅，也不该由本门禁报警。
   夹具的哨兵值（群 id / bot 名）出现在用户数据里，才是真泄漏。 */
/* 哨兵只能是**夹具独有**的字符串。原来这里用 bot 的显示名（情报侦察员 /
   内容主笔）当哨兵，用户自己在应用里建了同名 Bot 之后，这一条就永远红了 ——
   它量的是「夹具有没有漏进用户数据」，不是「用户有没有用过这几个名字」。
   id 也不能随手用：用户真实 bot id 是 bot-<6hex>，`bot-c` 这种短串会撞上
   bot-c0e815。所以夹具 id 统一带 e2e- 前缀，哨兵就用这个前缀。 */
const FIXTURE_SENTINELS = ["room-e2e", "bot-e2e", "内容生产战队"];
const fixtureLeak = () => {
  for (const f of [REAL_BOTS, REAL_ROOMS]) {
    if (!fs.existsSync(f)) continue;
    const txt = fs.readFileSync(f, "utf8");
    for (const s of FIXTURE_SENTINELS) if (txt.includes(s)) return { file: f, sentinel: s };
  }
  return null;
};

const NOW = new Date().toISOString();
const bot = (id, name, job, pinned) => ({
  id,
  name,
  job,
  description: job,
  avatar: "",
  hidden: false,
  pinned: !!pinned,
  created_at: NOW,
  updated_at: NOW,
});
const FIXTURE_FILES = {
  "bots.json": {
    version: 1,
    primary_id: "bot-e2e-a",
    bots: [
      bot("bot-e2e-a", "情报侦察员", "搜集素材", true),
      bot("bot-e2e-b", "内容主笔", "写稿", false),
      /* bot-c 故意不在群里 —— G-28 #4 的「从 Bot 库添加」需要一个真的可加对象。 */
      bot("bot-e2e-c", "视觉设计师", "配图", false),
    ],
  },
  "rooms.json": {
    version: 1,
    rooms: [
      {
        id: "room-e2e",
        title: "内容生产战队",
        members: ["bot-e2e-a", "bot-e2e-b"],
        created_at: NOW,
        transcript: [
          {
            kind: "final_report",
            room_id: "room-e2e",
            task_sig: "room-e2e|team-ui-source",
            task: "把改动交付成代码",
            task_title: "代码交付",
            returned: 1,
            total: 1,
            partial: false,
            sections: [{ bot_id: "bot-e2e-a", name: "Alice", ok: true, summary: "改了 src/add.js" }],
            artifact: {
              id: "report-room-e2e-team-ui-source",
              version: 1,
              review: "pending",
              owner_bot: "room",
              source_workspace: "bot-e2e-a/ws-code",
            },
            at: NOW,
          },
        ],
        library: [
          { title: "品牌口径手册 v3", kind: "手册" },
          { title: "竞品拆解表", kind: "表格" },
        ],
      },
    ],
  },
};

async function shutdown(app) {
  try {
    await app.evaluate(({ app: electronApp }) => {
      electronApp.isQuiting = true;
      electronApp.quit();
    });
  } catch {
    /* already gone */
  }
  try {
    await app.close();
  } catch {
    /* already gone */
  }
}

(async () => {
  console.log("e2e_desktop_team_ui — 群资料（成员/定时任务/资料库）+ @ 提及浮层的真渲染门禁");
  const before = realSnap();
  const root = isolatedRepoRoot(REPO, "team-ui", FIXTURE_FILES);
  let app = null;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [
        path.join(DESKTOP, "main.js"),
        "--no-sandbox",
        "--disable-gpu",
        "--user-data-dir=" + electronUserDataDir("team-ui"),
      ],
      cwd: REPO,
      /* ELECTRON_RUN_AS_NODE=1 会让 electron 退化成纯 node：ipcMain 是 undefined，
         且 node 模式不认 --remote-debugging-port → 启动直接 "Process failed to
         launch!"。这里必须显式剔除，不能指望调用者的 shell 干净。 */
      env: electronLaunchEnv(gateAppEnv(root)),
    });
    const win = await app.firstWindow();
    await win.waitForSelector("#composer #text", { timeout: 30000 });
    await win.waitForTimeout(800);

    /* T-00 参考壳把「常用 / 全部 / 内容」筛选行收进设置，不在侧栏露出；
       入口不可见时就必须常驻全部 Bot，不能只给用户留置顶那一个。 */
    const botFilterCounts = async () => win.evaluate(() => {
      const rows = [...document.querySelectorAll("#bot-list .sess-row")];
      return {
        total: rows.length,
        visible: rows.filter((r) => r.offsetHeight > 0).length,
        pinned: rows.filter((r) => r.dataset.v16Pinned === "1").length,
        active: ([...document.querySelectorAll("#v16-object-filters button")].find((b) => b.classList.contains("on")) || {}).textContent || "",
      };
    });
    const common = await botFilterCounts();
    common.visible === common.total && common.pinned < common.total && common.active.trim() === "常用"
      ? ok("T-00a 参考壳常驻全部 Bot（" + common.visible + "/" + common.total + "，筛选行已收起）")
      : bad("T-00a 收起筛选后 Bot 没露全", JSON.stringify(common));
    await win.evaluate(() => document.querySelector('#v16-object-filters button[data-filter="bots-all"]').click());
    await win.waitForTimeout(300);
    const all = await botFilterCounts();
    all.visible === all.total && all.active.trim().startsWith("全部")
      ? ok("T-00b 全部仍能看到所有 Bot（" + all.visible + "）")
      : bad("T-00b 全部筛选丢失 Bot", JSON.stringify(all));
    await win.evaluate(() => document.querySelector('#v16-object-filters button[data-filter="bots-common"]').click());
    await win.waitForTimeout(300);
    const coldWelcome = await win.evaluate(() => {
      const box = document.querySelector("#welcome-starters");
      return {
        welcome: !!document.querySelector("#welcome"),
        starters: box ? box.querySelectorAll(".ws-btn").length : 0,
        activeSession: typeof activeSessionId === "undefined" ? "missing" : activeSessionId,
      };
    });
    coldWelcome.welcome && coldWelcome.starters === 4 && coldWelcome.activeSession === null
      ? ok("T-00c 冷启动落到欢迎页，4 个起步问题，不偷开旧会话")
      : bad("T-00c 冷启动仍是旧会话/空欢迎页", JSON.stringify(coldWelcome));

    /* v16 把 Bot / 群组拆成两个 tab，#room-list 只在「群组」视图可见。
       以前这里直接点隐藏行，是门禁自己对布局漂移没跟上的问题。 */
    await win.evaluate(() => document.querySelector('#v16-object-tabs button[data-view="rooms"]').click());
    await win.waitForTimeout(700);

    /* T-01 侧栏群组行 */
    await win.evaluate(() => refreshSidebarRooms());
    await win.waitForTimeout(500);
    const row = await win.evaluate(() => {
      const el = document.querySelector("#room-list .sess-row");
      if (!el) return null;
      return {
        name: (el.querySelector(".name") || {}).textContent || "",
        meta: (el.querySelector(".meta") || {}).textContent || "",
      };
    });
    row && row.name === "内容生产战队" && /2\s*位成员/.test(row.meta)
      ? ok("T-01 侧栏群组行显示群名与成员数（" + row.name + " · " + row.meta + "）")
      : bad("T-01 侧栏群组行不对", JSON.stringify(row));

    /* T-02 进入群聊 */
    await win.click("#room-list .sess-row");
    await win.waitForTimeout(1200);
    const banner = await win.evaluate(() => ({
      title: (document.getElementById("room-banner-title") || {}).textContent || "",
      shown: document.getElementById("room-banner").style.display,
    }));
    banner.title === "内容生产战队" && banner.shown !== "none"
      ? ok("T-02 点群行进入该群（banner = " + banner.title + "）")
      : bad("T-02 没进群", JSON.stringify(banner));

    /* T-11 交付物来源工位：R3 的 workspace ref 必须在汇报卡上看得见。
       不是新面板，只是产物行底部的一行审计信息；长 id 必须完整换行，
       不能把整行撑出横向滚动。 */
    const sourceRow = await win.evaluate(() => {
      const src = document.querySelector("#log .rr-artifact-source");
      const row = src && src.closest(".rr-deliverable");
      if (!src || !row) return null;
      const sr = src.getBoundingClientRect();
      const rr = row.getBoundingClientRect();
      const rowCs = getComputedStyle(row);
      return {
        text: src.textContent || "",
        width: Math.round(sr.width),
        rowWidth: Math.round(rr.width),
        overflow: row.scrollWidth > row.clientWidth + 1,
        wrap: rowCs.flexWrap,
        font: getComputedStyle(src).fontFamily,
      };
    });
    sourceRow && sourceRow.text.includes("bot-e2e-a/ws-code")
      ? ok("T-11a 汇报卡显示来源工位（" + sourceRow.text + "）")
      : bad("T-11a 来源工位没有渲染", JSON.stringify(sourceRow));
    sourceRow && sourceRow.width >= Math.round(sourceRow.rowWidth * 0.9) && sourceRow.wrap === "wrap"
      ? ok("T-11b 来源工位独占一行（w=" + sourceRow.width + "/" + sourceRow.rowWidth + "）")
      : bad("T-11b 来源工位没有占满行", JSON.stringify(sourceRow));
    sourceRow && !sourceRow.overflow
      ? ok("T-11c 来源工位没有撑出横向溢出")
      : bad("T-11c 来源工位横向溢出", JSON.stringify(sourceRow));

    /* T-03 群资料 rail + 分段 tab + 资料库
       v16 把入口收到右侧功能栏 #fn-room；banner 在群聊里是隐藏的。 */
    await win.evaluate(() => {
      const fn = document.getElementById("fn-room");
      if (fn && !fn.disabled && !fn.hidden) { fn.click(); return; }
      window.__appRailCtx && window.__appRailCtx.openRoomRail && window.__appRailCtx.openRoomRail();
    });
    await win.waitForTimeout(1200);
    const rail = await win.evaluate(() => {
      const railEl = document.getElementById("room-rail");
      return {
        visible: getComputedStyle(railEl).display !== "none",
        panel: document.body.dataset.panel,
        activeTab: (document.querySelector('#room-rail .ri-tab[aria-selected="true"]') || {}).dataset
          ? document.querySelector('#room-rail .ri-tab[aria-selected="true"]').dataset.tab
          : null,
        membersShown: !document.getElementById("ri-panel-members").hidden,
      };
    });
    rail.visible && rail.panel === "room"
      ? ok("T-03a 群资料 rail 真的可见（panel=" + rail.panel + "）")
      : bad("T-03a 群资料 rail 没打开", JSON.stringify({ visible: rail.visible, panel: rail.panel }));
    rail.activeTab === "members" && rail.membersShown
      ? ok("T-03c 打开时默认停在「成员」段")
      : bad("T-03c 默认段不对", JSON.stringify(rail));

    /* T-09 团队详情是 320 固定右抽屉（参考壳 2026-12-02）
       它不占网格第三列：position fixed、宽 320、right 0；
       从 36 帧栏 + 54 聊天头下沿（top 90）起，主列用 padding-right 让位。 */
    const railBox = await win.evaluate(() => {
      const el = document.getElementById("room-rail");
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const panelW = getComputedStyle(document.body).getPropertyValue("--panel-w").trim();
      return {
        position: cs.position,
        width: Math.round(r.width),
        right: Math.round(window.innerWidth - r.right),
        top: Math.round(r.top),
        headerH: Math.round(
          parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--header-h")) || 0,
        ),
        /* 窗口栏去掉后抽屉的起点不再有 36 的常数可写：直接量聊天头下沿。
           以前写死 90 = 36 窗口栏 + 54 聊天头，窗口栏一没这条就永远红。 */
        headBottom: Math.round(
          (document.getElementById("v16-chat-head") || { getBoundingClientRect: () => ({ bottom: 0 }) })
            .getBoundingClientRect().bottom,
        ),
        panelW,
      };
    });
    railBox.position === "fixed" && railBox.width === 320 && railBox.right === 0
      ? ok("T-09a 团队详情是 320 固定右抽屉（fixed · w=" + railBox.width + " · right=" + railBox.right + "）")
      : bad("T-09a 抽屉定位/宽度不对", JSON.stringify(railBox));
    Math.abs(railBox.top - railBox.headBottom) <= 1 && railBox.panelW === "0px"
      ? ok("T-09b 抽屉从聊天头下沿起、不占网格列（top=" + railBox.top + " = 头下沿 " + railBox.headBottom + " · --panel-w=" + railBox.panelW + "）")
      : bad("T-09b 抽屉位置或列宽不对", JSON.stringify(railBox));

    /* T-10 成员管理：加人 → 移除 → 下限保护（真写 rooms.json） */
    const members0 = await win.evaluate(() => ({
      rows: document.querySelectorAll("#ri-member-list .ri-member").length,
      delDisabled: Array.from(document.querySelectorAll("#ri-member-list .ri-member-del")).map((b) => b.disabled),
      /* fillAvatarGlyph 只在品牌 Bot 上画 <svg>，其余画首字母（BOT_BRAND_SVGS 未命中）。
         上一版只数 `.ri-av svg`，于是任何非品牌夹具都读出 hasAvatar=0 —— 门在量渲染器
         的一个分支，不是量「成员行有没有头像」。这里量不变量：有 .ri-av、且里面有东西。 */
      hasAvatar: Array.from(document.querySelectorAll("#ri-member-list .ri-member .ri-av"))
        .filter((el) => el.querySelector("svg, img") || String(el.textContent || "").trim().length > 0).length,
      hasColor: Array.from(document.querySelectorAll("#ri-member-list .ri-member .ri-av"))
        .filter((el) => { const c = getComputedStyle(el).backgroundColor; return c && c !== "rgba(0, 0, 0, 0)" && c !== "transparent"; }).length,
    }));
    members0.rows === 2 && members0.hasAvatar === 2 && members0.hasColor === 2 && members0.delDisabled.every(Boolean)
      ? ok("T-10a 成员段列出 2 位成员（各带头像：字形 + 底色都在）；2 人是下限 → 移除按钮置灰")
      : bad("T-10a 成员行渲染不对", JSON.stringify(members0));

    await win.click("#ri-member-add");
    await win.waitForTimeout(300);
    const picker = await win.evaluate(() => {
      const p = document.getElementById("ri-member-picker");
      const items = Array.from(p.querySelectorAll(".ri-pick")).map((b) => ({
        name: b.querySelector(".ri-pick-name") ? b.querySelector(".ri-pick-name").textContent : "",
        id: b.dataset.botId,
      }));
      return { hidden: p.hidden, items };
    });
    const pickC = picker.items.find((i) => i.id === "bot-e2e-c");
    !picker.hidden &&
    pickC &&
    pickC.name === "视觉设计师" &&
    !picker.items.some((i) => i.id === "bot-e2e-a" || i.id === "bot-e2e-b")
      ? ok("T-10b 「＋ 添加成员」只列出不在群里的 Bot（" + picker.items.map((i) => i.name).join(" / ") + "）")
      : bad("T-10b 选人表不对", JSON.stringify(picker));

    await win.click('#ri-member-picker .ri-pick[data-bot-id="bot-e2e-c"]');
    await win.waitForTimeout(900);
    const afterAdd = await win.evaluate(() => ({
      rows: document.querySelectorAll("#ri-member-list .ri-member").length,
      names: Array.from(document.querySelectorAll("#ri-member-list .ri-name")).map((n) => n.textContent),
      delDisabled: Array.from(document.querySelectorAll("#ri-member-list .ri-member-del")).map((b) => b.disabled),
      pickerHidden: document.getElementById("ri-member-picker").hidden,
      msg: (document.getElementById("ri-member-msg") || {}).textContent || "",
    }));
    afterAdd.rows === 3 && afterAdd.names.indexOf("视觉设计师") >= 0 && afterAdd.pickerHidden
      ? ok("T-10c 加人成功：成员 3 人、选人表收起")
      : bad("T-10c 加人没生效", JSON.stringify(afterAdd));
    afterAdd.delDisabled.every((d) => d === false)
      ? ok("T-10d 3 人时移除按钮全部可用")
      : bad("T-10d 移除按钮状态没跟着人数变", JSON.stringify(afterAdd.delDisabled));

    await win.click('#ri-member-list .ri-member[data-bot-id="bot-e2e-c"] .ri-member-del');
    await win.waitForTimeout(900);
    const afterRemove = await win.evaluate(() => ({
      rows: document.querySelectorAll("#ri-member-list .ri-member").length,
      names: Array.from(document.querySelectorAll("#ri-member-list .ri-name")).map((n) => n.textContent),
      delDisabled: Array.from(document.querySelectorAll("#ri-member-list .ri-member-del")).map((b) => b.disabled),
      msg: (document.getElementById("ri-member-msg") || {}).textContent || "",
    }));
    afterRemove.rows === 2 && afterRemove.names.indexOf("视觉设计师") < 0 && afterRemove.delDisabled.every(Boolean)
      ? ok("T-10e 移除成功：回到 2 人，移除按钮重新置灰")
      : bad("T-10e 移除没生效", JSON.stringify(afterRemove));

    /* 真落盘：隔离根里的 rooms.json 必须有成员变更 + 对应的 system 行。 */
    let roomStore = null;
    try {
      roomStore = JSON.parse(fs.readFileSync(path.join(root, "data/desktop/rooms.json"), "utf8"));
    } catch (e) {
      roomStore = null;
    }
    const storeRoom = roomStore && (roomStore.rooms || []).find((r) => r.id === "room-e2e");
    const sysLines = storeRoom ? (storeRoom.transcript || []).filter((e) => e.kind === "system") : [];
    storeRoom &&
    JSON.stringify(storeRoom.members) === JSON.stringify(["bot-e2e-a", "bot-e2e-b"]) &&
    sysLines.some((e) => /视觉设计师.*加入/.test(e.text)) &&
    sysLines.some((e) => /视觉设计师.*离开/.test(e.text))
      ? ok("T-10f 改动真落了 rooms.json（成员回到 2 人，进/出各留一条 system 行）")
      : bad("T-10f store 里没有预期的成员变更", JSON.stringify({ members: storeRoom && storeRoom.members, sys: sysLines.map((e) => e.text) }));

    /* 切到资料库段（设计稿三段式：成员/定时任务/资料库） */
    await win.click('#room-rail .ri-tab[data-tab="library"]');
    await win.waitForTimeout(400);
    const libTab = await win.evaluate(() => {
      const libPanel = document.getElementById("ri-panel-library");
      const items = Array.from(document.querySelectorAll("#ri-lib-list .ri-item")).map((el) => ({
        name: (el.querySelector(".ri-name") || {}).textContent || "",
        meta: (el.querySelector(".ri-meta") || {}).textContent || "",
        hasOpen: !!el.querySelector(".bb-btn"),
      }));
      return {
        libShown: !libPanel.hidden,
        membersHidden: document.getElementById("ri-panel-members").hidden,
        items,
        empty: (document.getElementById("ri-lib-list") || {}).innerText || "",
      };
    });
    libTab.libShown && libTab.membersHidden
      ? ok("T-03d 点「资料库」段真的切过去（成员段收起）")
      : bad("T-03d 资料库段没切开", JSON.stringify({ libShown: libTab.libShown, membersHidden: libTab.membersHidden }));
    libTab.items.length === 2 &&
    libTab.items[0].name === "品牌口径手册 v3" &&
    libTab.items[0].meta === "类型：手册" &&
    libTab.items[1].name === "竞品拆解表" &&
    libTab.items.every((i) => i.hasOpen)
      ? ok("T-03b 资料库列出 2 条（标题 + 类型 + 打开按钮）")
      : bad("T-03b 资料库条目不对", JSON.stringify(libTab.items));

    /* T-04 / T-05 @ 提及浮层 */
    await win.focus("#composer #text");
    await win.keyboard.type("@");
    await win.waitForTimeout(500);
    const pop = await win.evaluate(() => {
      const p = document.getElementById("mention-pop");
      const r = p.getBoundingClientRect();
      const cr = document.getElementById("composer").getBoundingClientRect();
      return {
        display: p.style.display,
        items: Array.from(p.querySelectorAll(".mention-item")).map((e) => e.textContent || ""),
        bottom: Math.round(r.bottom),
        top: Math.round(r.top),
        inputTop: Math.round(cr.top),
        inputLeft: Math.round(cr.left),
        left: Math.round(r.left),
      };
    });
    pop.display === "block" && pop.items.length === 3
      ? ok("T-04 输入 @ → 浮层出现，候选 " + pop.items.length + " 个（" + pop.items.join(" / ") + "）")
      : bad("T-04 浮层没出现或候选不对", JSON.stringify(pop));
    pop.items.some((t) => t.includes("全部成员")) && pop.items.some((t) => t.includes("情报侦察员"))
      ? ok("T-04b 候选含「全体」与本群成员")
      : bad("T-04b 候选内容不对", JSON.stringify(pop.items));
    pop.bottom <= pop.inputTop - 4 && Math.abs(pop.left - pop.inputLeft) <= 2
      ? ok("T-05 浮层落在输入卡上沿之上、左边缘对齐（bottom " + pop.bottom + " ≤ card.top " + pop.inputTop + "）")
      : bad("T-05 浮层位置不对", JSON.stringify(pop));

    /* T-06 ↑↓ + 回车：插入成员名，且不误发消息 */
    const userMsgsBefore = await win.evaluate(() => document.querySelectorAll("#log .msg.user").length);
    await win.keyboard.press("ArrowDown");
    await win.waitForTimeout(200);
    await win.keyboard.press("Enter");
    await win.waitForTimeout(600);
    const after = await win.evaluate(() => ({
      value: document.getElementById("text").value,
      popDisplay: document.getElementById("mention-pop").style.display,
      userMsgs: document.querySelectorAll("#log .msg.user").length,
    }));
    after.value === "@情报侦察员 "
      ? ok("T-06a 回车插入成员名（" + JSON.stringify(after.value) + "），浮层收起")
      : bad("T-06a 回车没插对", JSON.stringify(after));
    after.popDisplay === "none" ? ok("T-06b 插入后浮层收起") : bad("T-06b 浮层没收起", after.popDisplay);
    after.userMsgs === userMsgsBefore
      ? ok("T-06c 消息没有被误发出去（user 行数不变：" + userMsgsBefore + "）")
      : bad("T-06c 回车把消息发出去了（" + userMsgsBefore + " → " + after.userMsgs + "）");

    /* T-07 Esc 关闭浮层 */
    await win.evaluate(() => {
      const t = document.getElementById("text");
      t.value = "@";
      t.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await win.waitForTimeout(300);
    const popOpen = await win.evaluate(() => document.getElementById("mention-pop").style.display);
    await win.keyboard.press("Escape");
    await win.waitForTimeout(300);
    const popClosed = await win.evaluate(() => document.getElementById("mention-pop").style.display);
    popOpen === "block" && popClosed === "none"
      ? ok("T-07 Esc 关闭提及浮层")
      : bad("T-07 Esc 没关掉浮层", JSON.stringify({ popOpen, popClosed }));

    /* T-08 门禁自己不能污染用户数据 —— 隔离要可自证，不是"应该没问题" */
    const leak = fixtureLeak();
    !leak
      ? ok("T-08 用户的 data/desktop 里没有本门禁的夹具内容（夹具全在临时根目录里）")
      : bad("T-08 夹具内容泄漏进了用户的 data/desktop", JSON.stringify(leak));
  } catch (e) {
    bad("e2e crashed", (e && (e.stack || e.message)) || e);
  } finally {
    if (app) await shutdown(app);
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      /* 临时目录残留不影响判定 */
    }
  }
  done("e2e_desktop_team_ui");
})();
