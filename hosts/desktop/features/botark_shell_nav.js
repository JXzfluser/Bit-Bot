/* botark_shell_nav.js — 第 203 轮：A17 左侧栏统一为 BotArk 单栏（左轨并入侧栏）
 *
 * 背景：左侧同时存在 64px 域导航栏（#app-rail：对话 / 工作台 / 指挥台 / 连接应用 / 需求台 / 底部齿轮）
 * 与 280px 侧栏（#agents：搜索 + 新建对话 / 工作台 / 最近对话 / 群聊协作 / Bot / 设置与账号）——
 * 两套导航、两处设置、两处品牌标，交互看起来「五花八门」。
 * BotArk（components/sidebar/Sidebar.tsx）只有一条 280px 侧栏：顶 54px 动作行 + 工作台导航 + 分组列表 + 底栏。
 *
 * 本模块不改原按钮、不改原监听：把隐藏的 #app-rail 里四个去处（对话 / 指挥台 / 需求台 / 连接应用）
 * 镜像成侧栏导航行（#ark-sb-nav）：
 *   - 点击 = 原按钮 .click()（域切换 / 弹层 / 角标等行为仍由 app_main / ui_v16 / content_studio 负责）；
 *   - aria-current 与指挥台待拍板角标每秒从原按钮同步（原按钮仍是唯一真相源）；
 *   - 文案沿用原按钮里的 [data-i18n] 键，三语跟随，不新造字词。
 * 样式与壳列宽在 botark_shell_nav.css（--ref-rail-w: 0 → 侧栏从 x=0 起，顶行让出红绿灯 78px）。
 */
(function () {
  "use strict";
  if (window.__bitbotArkShellNav) return;

  var NAV_ID = "ark-sb-nav";
  var DOCK_ID = "ark-nav-dock";
  var WS_ID = "ark-ws-nav";

  /* 顺序对齐 BotArk 侧栏「去处 → 工作台 → 列表」：工作台行（#ark-ws-nav）在最上，这里接四个去处。 */
  var SOURCES = [
    { key: "chat", sel: '#app-rail .app-rail-item[data-app-domain="chat"]' },
    { key: "command", sel: "#app-rail-command" },
    { key: "issues", sel: "#app-rail-issue-desk" },
    { key: "apps", sel: "#app-rail-apps" },
  ];

  function labelOf(src) {
    var sp = src.querySelector("span[data-i18n]");
    if (sp) return { text: String(sp.textContent || "").trim(), key: sp.getAttribute("data-i18n") || "" };
    return { text: String(src.getAttribute("aria-label") || src.textContent || "").trim(), key: "" };
  }

  function buildRow(src) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "ark-sb-nav-row";
    b.dataset.arkNavFor = src.id || src.getAttribute("data-app-domain") || "";
    var svg = src.querySelector("svg");
    if (svg) {
      var ic = document.createElement("span");
      ic.className = "ark-sb-nav-ic";
      ic.setAttribute("aria-hidden", "true");
      ic.innerHTML = svg.outerHTML;
      b.appendChild(ic);
    }
    var lab = labelOf(src);
    var sp = document.createElement("span");
    sp.className = "ark-sb-nav-label";
    sp.textContent = lab.text;
    if (lab.key) sp.setAttribute("data-i18n", lab.key);
    b.appendChild(sp);
    if (src.id === "app-rail-command") {
      var badge = document.createElement("span");
      badge.className = "ark-nav-badge ark-sb-nav-badge";
      badge.hidden = true;
      b.appendChild(badge);
    }
    b.title = src.getAttribute("title") || lab.text;
    b.setAttribute("aria-label", src.getAttribute("aria-label") || lab.text);
    b.addEventListener("click", function (ev) {
      ev.preventDefault();
      if (typeof src.click === "function") src.click();
      setTimeout(sync, 60);
      setTimeout(sync, 400);
    });
    return b;
  }

  /* 第 206 轮：5 个去处（工作台 / 对话 / 指挥台 / 需求台 / 连接应用）从 5 条大字导航行
     收成侧栏顶一条 32px 图标段控（#ark-nav-dock）——文字收进 tooltip 与 aria-label，
     把首屏高度还给「最近对话 / 群聊协作 / Bot」列表。
     结构：nav#ark-nav-dock > #ark-ws-nav + nav#ark-sb-nav（4 行）。
     不动任何原按钮与监听：点击仍代理原按钮 .click()。 */
  function ensureDock() {
    var agents = document.getElementById("agents");
    if (!agents) return null;
    var dock = document.getElementById(DOCK_ID);
    if (!dock) {
      dock = document.createElement("nav");
      dock.id = DOCK_ID;
      dock.className = "ark-dock";
      var rail = document.getElementById("app-rail");
      if (rail) {
        var al = rail.getAttribute("aria-label");
        if (al) dock.setAttribute("aria-label", al);
      }
      var top = agents.querySelector(".v16-sb-top");
      if (top && top.parentNode === agents) top.insertAdjacentElement("afterend", dock);
      else agents.insertBefore(dock, agents.firstChild);
    }
    var ws = document.getElementById(WS_ID);
    if (ws && ws.parentNode !== dock) dock.insertBefore(ws, dock.firstChild);
    return dock;
  }

  function ensureNav() {
    var agents = document.getElementById("agents");
    if (!agents) return null;
    var nav = document.getElementById(NAV_ID);
    if (nav) return nav;
    nav = document.createElement("nav");
    nav.id = NAV_ID;
    nav.className = "ark-sb-nav";
    var rail = document.getElementById("app-rail");
    if (rail) {
      var al = rail.getAttribute("aria-label");
      if (al) nav.setAttribute("aria-label", al);
      var alKey = rail.getAttribute("data-i18n-aria");
      if (alKey) nav.setAttribute("data-i18n-aria", alKey);
    }
    for (var i = 0; i < SOURCES.length; i++) {
      var src = document.querySelector(SOURCES[i].sel);
      if (src) nav.appendChild(buildRow(src));
    }
    if (!nav.children.length) return null;
    var dock = ensureDock();
    if (dock) dock.appendChild(nav);
    else {
      var ws = document.getElementById(WS_ID);
      if (ws && ws.parentNode === agents) ws.insertAdjacentElement("afterend", nav);
      else agents.insertBefore(nav, agents.firstChild);
    }
    return nav;
  }

  function sync() {
    var nav = document.getElementById(NAV_ID);
    if (!nav) return;
    /* 第 221 轮：驾驶舱（body.ark-cockpit-inline）与旧工作台（ark-studio-inline）打开时，
       高亮要落在工作台（#ark-ws-nav），不能被 #app-rail 里遗留的 chat aria-current 抢走。 */
    var b = document.body;
    var wsOn = !!(b && (b.classList.contains("ark-cockpit-inline") || b.classList.contains("ark-studio-inline")));
    var ws = document.getElementById(WS_ID);
    if (ws) {
      ws.classList.toggle("is-active", wsOn);
      if (wsOn) ws.setAttribute("aria-current", "page"); else ws.removeAttribute("aria-current");
    }
    var rows = nav.querySelectorAll(".ark-sb-nav-row");
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var srcKey = row.dataset.arkNavFor;
      var src = srcKey === "chat" ? document.querySelector('#app-rail .app-rail-item[data-app-domain="chat"]') : document.getElementById(srcKey);
      if (!src) continue;
      var on = src.getAttribute("aria-current") === "page" || src.classList.contains("is-active");
      if (wsOn && srcKey === "chat") on = false;
      row.classList.toggle("is-active", on);
      if (on) row.setAttribute("aria-current", "page");
      else row.removeAttribute("aria-current");
      row.disabled = !!src.disabled;
      /* 图标模式下文字是 tooltip：语言切换后从源按钮的 label 回填，避免停在旧语言。 */
      var lab = labelOf(src);
      if (lab.text) {
        var labEl = row.querySelector(".ark-sb-nav-label");
        if (labEl && labEl.textContent !== lab.text) labEl.textContent = lab.text;
        if (row.title !== lab.text) row.title = lab.text;
        if (row.getAttribute("aria-label") !== lab.text) row.setAttribute("aria-label", lab.text);
      }
      if (srcKey === "app-rail-command") {
        var real = document.getElementById("cmd-nav-badge");
        var mine = row.querySelector(".ark-sb-nav-badge");
        if (mine) {
          var txt = real && !real.hidden ? String(real.textContent || "").trim() : "";
          if (txt) { mine.hidden = false; mine.textContent = txt; }
          else { mine.hidden = true; mine.textContent = ""; }
        }
      }
    }
  }

  function boot() {
    ensureDock();
    ensureNav();
    ensureDock();
    sync();
  }

  boot();
  setInterval(function () {
    if (!document.getElementById(NAV_ID)) ensureNav();
    ensureDock();
    sync();
  }, 800);
  document.addEventListener("click", function (ev) {
    var t = ev.target;
    if (t && t.closest && t.closest("#app-rail, #" + NAV_ID + ", #" + DOCK_ID)) setTimeout(sync, 80);
  }, true);

  window.__bitbotArkShellNav = { sync: sync, ensure: ensureNav };
})();