/* main_view_coord.js — 第 219 轮：主区「面孔」互斥协调器
 *
 * 缘起（用户反馈）：主区 #main 上叠着好几张「脸」——对话 / 工作台驾驶舱(#cockpit-modal) /
 * 指挥台(body.cmd-view) / 需求台(body.v16-issues-view) / 旧内容工作台(body.ark-studio-inline)。
 * 各模块历史上各开各的、互不通知：
 *   - 驾驶舱开着时点侧栏会话 / 群聊 / Bot / 新建对话 → 对话在背后切了，驾驶舱还盖在上面
 *     （用户看到的就是「点了 B 不显示」）；
 *   - 需求台 / 指挥台开着时点「工作台」→ body 同时挂两张脸的 class，Esc 后莫名回到上一个；
 *   - 侧栏「工作台」按钮（#ark-ws-nav）绕过 #app-rail-studio 直接开旧工作台（cs-today），
 *     和左轨「工作台」开的驾驶舱不是同一个东西。
 *
 * 本模块只做两件事，不改各模块内部、不重建它们的监听：
 *   1) 盯 body.class：哪张脸刚被加上，就把其它几张脸的公开 close 入口调掉（互斥，一次只露一张）；
 *   2) 驾驶舱开着时点侧栏列表项：先收驾驶舱，让这次点击的结果真正上屏。
 */
(function () {
  "use strict";
  if (window.__bbMainViewCoord) return;

  var FACES = {
    cockpit: {
      cls: "ark-cockpit-inline",
      close: function () {
        if (window.__bbCockpit && typeof window.__bbCockpit.close === "function") window.__bbCockpit.close();
      },
    },
    command: {
      cls: "cmd-view",
      close: function () {
        /* 不带 keepDomain：指挥台收起时把当前域还给「对话」，否则左轨还亮着「指挥」。 */
        if (window.__bitbotCommand && typeof window.__bitbotCommand.close === "function") window.__bitbotCommand.close();
      },
    },
    issues: {
      cls: "v16-issues-view",
      close: function () {
        if (window.__bitbotIssueDeskUi && typeof window.__bitbotIssueDeskUi.close === "function") window.__bitbotIssueDeskUi.close();
      },
    },
    studio: {
      cls: "ark-studio-inline",
      close: function () {
        if (window.__bitbotContentStudio && typeof window.__bitbotContentStudio.close === "function") window.__bitbotContentStudio.close();
      },
    },
  };

  function has(cls) {
    return !!(document.body && document.body.classList.contains(cls));
  }

  function closeAllExcept(keep) {
    for (var k in FACES) {
      if (k === keep) continue;
      if (!has(FACES[k].cls)) continue;
      try { FACES[k].close(); } catch (_) { /* 某张脸关不掉不拦其它 */ }
    }
  }

  /* 1) 哪张脸刚出现就收掉其它脸。用 prev 快照只认「新增」的 class，避免回调自激。 */
  var prev = "";
  try { prev = String(document.body.className || ""); } catch (_) { prev = ""; }
  function watch() {
    var now = String((document.body && document.body.className) || "");
    if (now === prev) return;
    var before = prev.split(/\s+/);
    var after = now.split(/\s+/);
    prev = now;
    var added = [];
    for (var i = 0; i < after.length; i++) {
      if (after[i] && before.indexOf(after[i]) < 0) added.push(after[i]);
    }
    for (var k in FACES) {
      if (added.indexOf(FACES[k].cls) >= 0) {
        closeAllExcept(k);
        dismissSheets();
      }
    }
  }
  try {
    new MutationObserver(watch).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  } catch (_) { /* 没有 MutationObserver 的旧内核：下面点击兜底仍在 */ }

  /* 新脸亮出时，把还盖在上面的弹层（模型中心 / 设置 / 连接应用…）收掉：
     否则新脸明明开了却被旧弹层压着 = 用户说的「点了 B 显示不出来」。 */
  var SHEET_IDS = ["pending-sheet", "routine-sheet", "grok-import-modal", "bot-manager-modal",
    "mobile-control-modal", "settings-panel", "connect-apps-modal", "marketplace-modal", "model-modal"];
  function dismissSheets() {
    if (typeof window.__bbCloseSheets === "function") {
      try { window.__bbCloseSheets(); } catch (_) { /* 走 DOM 兜底 */ }
    }
    for (var i = 0; i < SHEET_IDS.length; i++) {
      var m = document.getElementById(SHEET_IDS[i]);
      if (m && m.style && m.style.display && m.style.display !== "none") m.style.display = "none";
    }
    try {
      if (Array.isArray(window.__bbSheetStack)) window.__bbSheetStack.length = 0;
    } catch (_) { /* ignore */ }
  }

  /* 2) 驾驶舱开着时点侧栏列表：先收驾驶舱，会话 / 群聊 / Bot / 新建结果才看得见。
     驾驶舱自己的节点、工作台入口（#app-rail-studio）和域段控（.ark-sb-nav-row）不动。 */
  var SIDE_HIT = [
    "#agents .sess-row",
    "#agents [data-session-id]",
    "#agents #sess-new",
    "#agents #sb-recent-sessions",
    "#agents #sb-bots-rooms",
    "#agents [data-agent-id]",
    "#agents [data-room-id]",
    "#agents .room-row",
    "#agents #sb-search-row",
    "#agents #sidebar-search-toggle",
    "#agents #ark-sb-footer",
    "#agents #sidebar-footer",
  ].join(", ");

  document.addEventListener("click", function (ev) {
    if (!has("ark-cockpit-inline")) return;
    var t = ev.target;
    if (!t || typeof t.closest !== "function") return;
    if (t.closest("#cockpit-modal, #cockpit-drawer, #app-rail-studio, #ark-sb-nav, #ark-nav-dock")) return;
    if (t.closest(SIDE_HIT)) {
      try { FACES.cockpit.close(); } catch (_) { /* 关不掉也让点击继续 */ }
    }
  }, true);

  window.__bbMainViewCoord = {
    faces: Object.keys(FACES),
    closeAllExcept: closeAllExcept,
    current: function () {
      for (var k in FACES) if (has(FACES[k].cls)) return k;
      return "chat";
    },
  };
})();