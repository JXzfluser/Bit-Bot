/* botark_sidebar.js — 第 187 轮：BotArk Sidebar 布局融合（WorkspaceNavButton 直译）
 *
 * BotArk `components/sidebar/WorkspaceNavButton.tsx`：侧栏列表最上方一个「工作台」全宽
 * 导航行（网格图标 + 标签 + NeedsYou 计数徽标，激活时 bg-active），紧凑模式下是 40px
 * 圆按钮（由 botark_sidebar.css 把左轨收成 BotArk 的紧凑图标形）。
 *
 * 这里不改任何既有 id / 列表 DOM，只在侧栏顶部插入这一行；计数只读现有
 * `window.bitbot.wx.board()` 的 need_you，不新增接口、不造假。
 */
(function () {
  "use strict";

  var NAV_ID = "ark-ws-nav";
  var BADGE_ID = "ark-ws-badge";

  function svgGrid() {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/>'
      + '<rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/></svg>';
  }

  function ensureNavRow() {
    var agents = document.getElementById("agents");
    if (!agents) return null;
    var row = document.getElementById(NAV_ID);
    if (row) return row;
    row = document.createElement("button");
    row.type = "button";
    row.id = NAV_ID;
    row.className = "ark-nav-row";
    row.title = "工作台";
    row.setAttribute("aria-label", "工作台");
    row.innerHTML = svgGrid()
      + '<span class="ark-nav-label">工作台</span>'
      + '<span class="ark-nav-badge" id="' + BADGE_ID + '" hidden></span>';
    row.addEventListener("click", function (ev) {
      ev.preventDefault();
      if (typeof window.__bbOpenContentStudio === "function") window.__bbOpenContentStudio({ tab: "today" });
      else {
        var b = document.getElementById("app-rail-studio");
        if (b) b.click();
      }
    });

    var top = agents.querySelector(".v16-sb-top");
    if (top && top.parentNode === agents) top.insertAdjacentElement("afterend", row);
    else agents.insertBefore(row, agents.firstChild);
    return row;
  }

  function setBadge(n) {
    var badge = document.getElementById(BADGE_ID);
    if (!badge) return;
    var v = Number(n) || 0;
    if (v <= 0) { badge.hidden = true; badge.textContent = ""; return; }
    badge.hidden = false;
    badge.textContent = v > 99 ? "99+" : String(v);
  }

  async function refreshBadge() {
    try {
      if (!window.bitbot || !window.bitbot.wx || typeof window.bitbot.wx.board !== "function") return;
      var b = await window.bitbot.wx.board();
      if (b && b.ok !== false && Array.isArray(b.need_you)) setBadge(b.need_you.length);
    } catch (_) { /* 读不到就保持隐藏，不造假 */ }
  }

  function boot() {
    ensureNavRow();
    refreshBadge();
    /* 工作台关闭 / 左轨切换后回刷一次计数，跟真实看板保持同源。 */
    document.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      if (t.closest("#app-rail, #" + NAV_ID)) setTimeout(function () {
        if (!document.body.classList.contains("ark-studio-inline")) refreshBadge();
      }, 300);
    }, true);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.__bbArkSidebar = { ensureNavRow: ensureNavRow, refreshBadge: refreshBadge, setBadge: setBadge };
})();