#!/usr/bin/env node
/* v16_live_geometry_capture.mjs — 把真机 DOM 读数落成盘上证据（契约的唯一几何来源）
 *
 * 为什么要它：DESIGN.md 里那些 960 / 845 / 48 / 34 以前只活在 CSS 的「意图」里。
 * 而 ui_v16.css 是覆盖层，同一元素常有 2~3 个写者靠源码顺序决胜 —— 拿 CSS 文本当契约
 * 等于拿说明书当尺子。这里用 getBoundingClientRect / getComputedStyle 直接量，落一份 JSON；
 * prove_design_contract.mjs 的 DC-07 判的是「契约值 == 真机值」，读不到证据就红。
 *
 * §8.187 重锚（为什么不再连用户正在跑的窗口）：第一版走 CDP 附着在 :9333 的现役实例，
 * 结果量到了**脏状态**——指挥台覆盖层没退干净、输入框里还有草稿，于是契约写下
 * 「输入卡 61 高、发送键 38、用户气泡 12/520/#f2f3f5」，而真·冷启动的 DM 面是
 * 48 / 34 / 16 / 560 / #ededee。契约把一次污染的读数当成了标准，DC-07 越绿越自信地错。
 * 现在：自己起一个隔离 user-data-dir 的新 Electron（验收标准「冷启动即最新，旧进程不算证据」），
 * 打开一条真 DM，再量 —— 顺带这份证据在 CI 里也复现得出来。
 *
 * 用法：node scripts/v16_live_geometry_capture.mjs [--out=FILE] [--w=1440] [--h=900]
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { resolveElectronBinary } from "./electron_bin.mjs";
import { electronLaunchEnv, electronUserDataDir, gateAppEnv, hasDisplay, killStaleGateInstances } from "./electron_env.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const DESKTOP = path.join(REPO, "hosts/desktop");
const flag = (name, dflt) => {
  const a = process.argv.find((s) => s.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : dflt;
};
const OUT = path.resolve(flag("out", path.join(REPO, "docs/design/desktop-target/reference/v16-live-geometry.json")));
const VW = Number(flag("w", 1440));
const VH = Number(flag("h", 900));
const ELECTRON = resolveElectronBinary(DESKTOP);
if (!fs.existsSync(ELECTRON)) { console.error("electron dist missing: " + ELECTRON); process.exit(1); }
if (!hasDisplay()) { console.error("no DISPLAY and no xvfb-run"); process.exit(1); }

const require = createRequire(path.join(DESKTOP, "package.json"));
const { _electron } = require("playwright-core");
const ud = electronUserDataDir("geometry-capture");
const env = electronLaunchEnv(gateAppEnv(REPO, { BITBOT_NO_SECRET_SYNC: "1", BITBOT_DESKTOP_AUTOSTART: "0" }));

const app = await _electron.launch({
  executablePath: ELECTRON,
  args: [path.join(DESKTOP, "main.js"), "--no-sandbox", "--disable-gpu", "--user-data-dir=" + ud],
  cwd: REPO,
  env,
});
try {
  const win = await app.firstWindow();
  await win.waitForSelector("#composer #text", { timeout: 30000 });
  await win.evaluate(([w, h]) => window.resizeTo(w, h), [VW, VH]).catch(() => {});
  await win.waitForTimeout(500);
  // 冷启动落在欢迎态；契约量的是「用户在对话里看到的那一屏」，所以点开一条真 DM。
  const opened = await win.evaluate(() => {
    const row = document.querySelector("#bot-list .sess-row");
    if (row) row.click();
    return row ? (row.textContent || "").trim().slice(0, 24) : null;
  });
  await win.waitForTimeout(700);
  const data = await win.evaluate(() => {
    const rect = (s) => {
      const e = document.querySelector(s);
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const cs = (s, ...ks) => {
      const e = document.querySelector(s);
      if (!e) return null;
      const c = getComputedStyle(e);
      const o = {};
      for (const k of ks) o[k] = c[k];
      return o;
    };
    const last = (sel) => {
      const all = document.querySelectorAll(sel);
      return all.length ? all[all.length - 1] : null;
    };
    const user = last("#log .msg.user > .body");
    const assistant = last("#log .msg.assistant > .body");
    /* 回合节奏只在**真对话行**之间量：#log 里还夹着日期分隔、系统通知等 .msg，
       拿相邻两条算出来的 gap 会把分隔条的空高当成气泡间距（截图上明明有留白，读数却是 0，
       就是踩了这个坑）。 */
    const rows = [...document.querySelectorAll("#log .msg.user, #log .msg.assistant")];
    return {
      viewport: { w: innerWidth, h: innerHeight },
      bodyClass: document.body.className,
      topbar: rect("#v16-topbar"),
      sidebar: rect("#agents"),
      navFooter: rect("#app-rail"),
      log: rect("#log"),
      logStyle: cs("#log", "maxWidth", "paddingLeft", "paddingRight", "gap", "rowGap", "display", "flexDirection"),
      theme: cs("body", "backgroundColor"),
      fontStack: cs("body", "fontFamily"),
      composer: rect("#composer"),
      card: rect(".v16-composer-card"),
      cardStyle: cs(".v16-composer-card", "maxWidth", "borderRadius", "backgroundColor", "borderTopWidth", "borderTopColor", "padding"),
      /* 契约钉的是**卡片**（.v16-composer-card），不是老门里的 `#composer .row`：
         两者差着圆角（22 vs 18）与宽度（845 vs 844），混着读就会「契约说 22、门说 18」各说各话。
         这里把 row 也落一份，是为了让「内层还有一圈自己的圆角」这件事有出处。 */
      composerRow: rect("#composer .row"),
      composerRowStyle: cs("#composer .row", "borderRadius", "display", "flexWrap", "gap"),
      composerTextStyle: cs("#composer #text", "fontSize", "lineHeight"),
      send: rect("#send"),
      attach: rect("#attach-btn"),
      voice: rect("#voice-btn"),
      pill: rect("#bot-pill"),
      pillStyle: cs("#bot-pill", "height", "borderRadius"),
      pillNameStyle: cs("#bot-pill .bot-pill-name", "fontSize", "fontWeight", "color"),
      /* 侧栏是「找人」那一列，契约里的 58 行 / 36 头像 / 14-500 名字 / 34 搜索条也得有读数，
         不然它们只是文档里的形容词。 */
      searchRow: rect("#sb-search-row"),
      sessRow: rect("#bot-list .sess-row"),
      sessRowStyle: cs("#bot-list .sess-row", "borderRadius"),
      sessAvatar: rect("#bot-list .sess-row .sess-avatar"),
      sessName: cs("#bot-list .sess-row .sess-main .name", "fontSize", "fontWeight"),
      sessMeta: cs("#bot-list .sess-row .sess-main .meta", "fontSize", "fontWeight", "color"),
      msgRowW: (() => {
        /* 内容列宽 = 消息**行容器**的宽，不是某条气泡的宽：气泡是 shrink-wrap 的，
           最后一条往往是短句（39px），拿它当列宽等于把探针当成了产品读数。 */
        const row = document.querySelector("#log .msg.assistant") || document.querySelector("#log .msg");
        return row ? Math.round(row.getBoundingClientRect().width) : null;
      })(),
      userStyle: user ? ((n) => { const c = getComputedStyle(n); return { borderRadius: c.borderRadius, backgroundColor: c.backgroundColor, maxWidth: c.maxWidth, fontSize: c.fontSize, fontWeight: c.fontWeight, lineHeight: c.lineHeight, padding: c.padding }; })(user) : null,
      assistantStyle: assistant ? ((n) => { const c = getComputedStyle(n); return { borderRadius: c.borderRadius, backgroundColor: c.backgroundColor, maxWidth: c.maxWidth, fontSize: c.fontSize, fontWeight: c.fontWeight, lineHeight: c.lineHeight, padding: c.padding }; })(assistant) : null,
      headStyle: (() => {
        const h = document.querySelector("#log .msg.assistant .msg-grok-head");
        return h ? { h: Math.round(h.getBoundingClientRect().height), display: getComputedStyle(h).display } : null;
      })(),
      /* DM 的发言头到底出不出现，得按**行**数：ui_v16.css:3076 把连续第二+ 条助手行的头藏了，
         :4928 又把普通 DM 助手行的头整条 display:none。只读最后一条会把「分组规则」误读成
         「DM 永远没有头」—— 契约要写的是哪几条在屏上有头、有几条没有。 */
      headAudit: (() => {
        const hs = [...document.querySelectorAll("#log .msg.assistant > .msg-grok-head")];
        return { total: hs.length, hidden: hs.filter((h) => getComputedStyle(h).display === "none").length };
      })(),
      /* 侧栏行的**节奏**：老门在同一父节点里取相邻两行算 gap，踩到 bot-list / room-list 混排 +
         DM 面里 22 条 `display:none` 的隐藏行，量出 -154 这种鬼数（隐藏行 rect 全 0）。
         现在只算**可见行**，并把容器与前几行 rect 一并落盘：行数不足就诚实交 null。
         顺带这条读数把产品行为钉住了 —— DM 面的 `#bot-list` 只有当前 Bot 那一行是可见的，
         「找人」列表在群组面，别把侧栏读成一列 23 行的通讯录。 */
      sessRowGap: (() => {
        const list = document.querySelector("#bot-list");
        const rs = list ? [...list.children].filter((c) => c.classList.contains("sess-row") && c.getBoundingClientRect().height > 0) : [];
        if (rs.length < 2) return null;
        return Math.round(rs[1].getBoundingClientRect().top - rs[0].getBoundingClientRect().bottom);
      })(),
      sessRows: (() => { const l = document.querySelector("#bot-list"); return l ? [...l.children].filter((c) => c.classList.contains("sess-row")).length : 0; })(),
      sessRowsVisible: (() => { const l = document.querySelector("#bot-list"); return l ? [...l.children].filter((c) => c.classList.contains("sess-row") && c.getBoundingClientRect().height > 0).length : 0; })(),
      sessListStyle: cs("#bot-list", "display", "position", "height", "maxHeight", "overflow", "gap", "rowGap"),
      sessListRect: rect("#bot-list"),
      sessRowRects: [...document.querySelectorAll("#bot-list > .sess-row")].slice(0, 3).map((el) => {
        const r = el.getBoundingClientRect();
        const c = getComputedStyle(el);
        return { cls: el.className, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), position: c.position, display: c.display, marginTop: c.marginTop, marginBottom: c.marginBottom };
      }),
      /* 群组行是 DM 面里**真的成列**的那一族（3 行、带预览），它和 bot 行不是同一尺寸：
         契约只写 58 的话，门就会拿 bot 行的尺去量群行。 */
      roomRow: rect("#room-list .sess-row"),
      /* 同一个 `.sess-row` 有两档高度：带预览的 `.v16-has-preview` 是 70，没预览的是 58。
         契约只写 58 就会让门拿无预览的尺去量带预览的行 —— 两档都得落盘。 */
      roomRowPreview: rect("#room-list .sess-row.v16-has-preview"),
      roomRowStyle: cs("#room-list .sess-row", "borderRadius"),
      roomAvatar: rect("#room-list .sess-row .sess-avatar"),
      roomRowGap: (() => {
        const l = document.querySelector("#room-list");
        const rs = l ? [...l.children].filter((c) => c.classList.contains("sess-row") && c.getBoundingClientRect().height > 0) : [];
        if (rs.length < 2) return null;
        return Math.round(rs[1].getBoundingClientRect().top - rs[0].getBoundingClientRect().bottom);
      })(),
      roomRowsVisible: (() => { const l = document.querySelector("#room-list"); return l ? [...l.children].filter((c) => c.classList.contains("sess-row") && c.getBoundingClientRect().height > 0).length : 0; })(),
      /* 头像到底是圆还是方角：契约以前写 `{rounded.full}`，截图上明明是**方圆角**，
         所以把 radius 单独落盘，让 DC-07 能抓到这种「散文说圆形、真机是 10px」的漂移。 */
      sessAvatarStyle: cs("#bot-list .sess-row .sess-avatar", "borderRadius"),
      roomAvatarStyle: cs("#room-list .sess-row .sess-avatar", "borderRadius"),
      botGroupHead: (() => {
        const h = document.querySelector("#bot-list .bot-group-head");
        if (!h) return null;
        const c = getComputedStyle(h);
        return { h: Math.round(h.getBoundingClientRect().height), display: c.display };
      })(),
      roomHead: (() => {
        const h = [...document.querySelectorAll("#agents .panel-title")].find((e) => (e.textContent || "").includes("群组"));
        if (!h) return null;
        const c = getComputedStyle(h);
        return { h: Math.round(h.getBoundingClientRect().height), display: c.display, size: c.fontSize, weight: c.fontWeight };
      })(),
      rowGap: rows.length > 1 ? Math.round(rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().bottom) : null,
      /* 回合节奏到底由谁给：实测 `.msg` 之间的 rect 间隙是 0，说明间距长在 padding/margin 里，
         不在 rowGap 上。只钉 rowGap 会把「0」当成契约，于是谁都改不坏这条 —— 三个数一起落盘。 */
      rowRects: rows.slice(-5).map((el) => {
        const r = el.getBoundingClientRect();
        const b = el.querySelector(".body");
        const rb = b ? b.getBoundingClientRect() : null;
        return { cls: el.className, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), bodyTop: rb ? Math.round(rb.top) : null, bodyBottom: rb ? Math.round(rb.bottom) : null, kids: [...el.children].map((k) => k.className + ":" + Math.round(k.getBoundingClientRect().height)) };
      }),
      rowRhythm: rows.length ? ((n) => { const c = getComputedStyle(n); return { gap: rows.length > 1 ? Math.round(rows[rows.length - 1].getBoundingClientRect().top - rows[rows.length - 2].getBoundingClientRect().bottom) : null, bodyGap: rows.length > 1 ? ((a, b) => (a && b ? Math.round(b.getBoundingClientRect().top - a.getBoundingClientRect().bottom) : null))(rows[rows.length - 2].querySelector(".body"), rows[rows.length - 1].querySelector(".body")) : null, marginTop: c.marginTop, marginBottom: c.marginBottom, paddingTop: c.paddingTop, paddingBottom: c.paddingBottom }; })(rows[rows.length - 1]) : null,
      frameBg: (() => { const n = document.querySelector("#log"); return n ? getComputedStyle(n).backgroundColor : null; })(),
      identityAvatar: rect("#v16-topbar #bot-pill .bot-pill-avatar"),
      msgCount: rows.length,
    };
  });
  const num = (v) => (v == null ? null : parseFloat(v));
  const out = {
    meta: {
      capturedAt: new Date().toISOString(),
      via: "cold-start Electron (_electron.launch, 隔离 user-data-dir)",
      openedRow: opened,
      viewport: data.viewport,
      bodyClass: data.bodyClass,
      msgCount: data.msgCount,
      stateRestored: true,
      note: "冷启动新进程 → 点开一条真 DM → 量对话面；cmd-view 不参与（欢迎态/指挥台不是契约面）",
    },
    topbarH: data.topbar && data.topbar.h,
    sidebarW: data.sidebar && data.sidebar.w,
    navFooter: data.navFooter && { w: data.navFooter.w, h: data.navFooter.h },
    frameW: data.log && data.log.w,
    frameInsetLeft: num(data.logStyle && data.logStyle.paddingLeft),
    frameInsetRight: num(data.logStyle && data.logStyle.paddingRight),
    frameMaxW: num(data.logStyle && data.logStyle.maxWidth),
    frameGap: (data.logStyle && data.logStyle.gap) || null,
    frameDisplay: (data.logStyle && data.logStyle.display) || null,
    contentColMaxW: data.msgRowW,
    composerFrameW: data.composer && data.composer.w,
    composerCard: data.card && { w: data.card.w, h: data.card.h },
    composerRadius: num(data.cardStyle && data.cardStyle.borderRadius),
    composerBorderW: num(data.cardStyle && data.cardStyle.borderTopWidth),
    composerBorder: (data.cardStyle && data.cardStyle.borderTopColor) || null,
    composerBg: (data.cardStyle && data.cardStyle.backgroundColor) || null,
    composerPadding: (data.cardStyle && data.cardStyle.padding) || null,
    composerRow: data.composerRow && { w: data.composerRow.w, h: data.composerRow.h },
    composerRowRadius: num(data.composerRowStyle && data.composerRowStyle.borderRadius),
    composerText: data.composerTextStyle && { size: data.composerTextStyle.fontSize, lh: data.composerTextStyle.lineHeight },
    pillH: data.pillStyle && num(data.pillStyle.height),
    pillRadius: num(data.pillStyle && data.pillStyle.borderRadius),
    pillName: data.pillNameStyle && { size: data.pillNameStyle.fontSize, weight: data.pillNameStyle.fontWeight, color: data.pillNameStyle.color },
    searchRowH: data.searchRow && data.searchRow.h,
    sessRowH: data.sessRow && data.sessRow.h,
    sessRowGap: data.sessRowGap,
    sessRows: data.sessRows,
    sessRowsVisible: data.sessRowsVisible,
    sessList: data.sessListRect && Object.assign({ h: data.sessListRect.h }, data.sessListStyle),
    sessRowRects: data.sessRowRects,
    roomRowH: data.roomRow && data.roomRow.h,
    roomRowRadius: num(data.roomRowStyle && data.roomRowStyle.borderRadius),
    roomAvatarSize: data.roomAvatar && data.roomAvatar.w,
    roomAvatarRadius: num(data.roomAvatarStyle && data.roomAvatarStyle.borderRadius),
    roomRowGap: data.roomRowGap,
    roomRowsVisible: data.roomRowsVisible,
    sessAvatarRadius: num(data.sessAvatarStyle && data.sessAvatarStyle.borderRadius),
    botGroupHead: data.botGroupHead,
    roomHead: data.roomHead,
    headAudit: data.headAudit,
    sessRowRadius: num(data.sessRowStyle && data.sessRowStyle.borderRadius),
    sessAvatarSize: data.sessAvatar && data.sessAvatar.w,
    sessName: data.sessName && { size: data.sessName.fontSize, weight: data.sessName.fontWeight },
    sessMeta: data.sessMeta && { size: data.sessMeta.fontSize, weight: data.sessMeta.fontWeight, color: data.sessMeta.color },
    sendSize: data.send && { w: data.send.w, h: data.send.h },
    attachSize: data.attach && data.attach.w,
    voiceSize: data.voice && data.voice.w,
    userBubble: data.userStyle && {
      radius: num(data.userStyle.borderRadius),
      maxW: num(data.userStyle.maxWidth),
      bg: data.userStyle.backgroundColor,
      fontSize: data.userStyle.fontSize,
      fontWeight: data.userStyle.fontWeight,
      lineHeight: data.userStyle.lineHeight,
      padding: data.userStyle.padding,
    },
    assistantBody: data.assistantStyle && {
      radius: num(data.assistantStyle.borderRadius),
      bg: data.assistantStyle.backgroundColor,
      maxW: num(data.assistantStyle.maxWidth),
      fontSize: data.assistantStyle.fontSize,
      lineHeight: data.assistantStyle.lineHeight,
      padding: data.assistantStyle.padding,
    },
    dmSenderHead: data.headStyle,
    rowGap: data.rowGap,
    rowRhythm: data.rowRhythm,
    rowRects: data.rowRects,
    identityAvatar: data.identityAvatar && { w: data.identityAvatar.w, h: data.identityAvatar.h },
    frameBg: data.frameBg,
    bodyBg: data.theme && data.theme.backgroundColor,
    fontStack: data.fontStack && data.fontStack.fontFamily,
  };
  const SHOT = flag("shot", path.join(REPO, "docs/design/desktop-target/reference/v16-live-geometry.png"));
  if (SHOT !== "none") {
    /* 验收标准第 5 条：冷启动即最新 —— 数值证据必须配一张同进程同状态的新截图，
       否则「读数量到的是哪一屏」只能靠嘴说。 */
    await win.screenshot({ path: SHOT }).catch((e) => console.log("截图失败（不影响数值证据）：" + e.message));
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log("真机几何证据 → " + path.relative(REPO, OUT));
  console.log("viewport=" + out.meta.viewport.w + "x" + out.meta.viewport.h + " msgCount=" + out.meta.msgCount + " bodyClass=" + out.meta.bodyClass);
  console.log("frame=" + out.frameW + " col=" + out.contentColMaxW + " card=" + (out.composerCard || {}).w + "x" + (out.composerCard || {}).h + " send=" + (out.sendSize || {}).w + " user=" + JSON.stringify(out.userBubble) + " asst=" + JSON.stringify(out.assistantBody));
} finally {
  try {
    await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  } catch { /* ignore */ }
  try { killStaleGateInstances(); } catch { /* ignore */ }
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch { /* ignore */ }
}
