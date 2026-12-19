/* botark_newmenu.js — 第 210 轮：侧栏「＋」弹出紧凑 Sand 菜单（A22 续）
 *
 * 第 208 轮曾把「＋」做成向左下扇出的圆盘图标钮；实际观感突兀：四分之一圆盘底板
 * 盖住搜索框与图标段控、纯图标要悬停才知道是什么。本轮按 BotArk 的 Menu / Popover
 * 配方改为贴在「＋」正下方的紧凑菜单（188 宽、16px 图标 + 13px 文案、r14、hairline
 * strong、shadow-composer、从右上角 300ms 弹簧进场）。
 *
 * 只装饰 app_main.js 早已建好的 #sess-new-menu（不改 app_main.js）：
 *   - 删掉冗余的「再看一次新手引导」；
 *   - 其余 3 项保留原按钮与原 click 监听，改成「16px 线性图标 + 13px 文案」行；
 *     文案挂在 .ark-nm-lb 上并保留 data-i18n（切语言仍生效，图标不被冲掉）；
 *   - 菜单右缘对齐 #sess-new 右缘、贴在按钮下方 6px；
 *   - 键盘 ↑/↓/Home/End 在菜单项间移动焦点；开合带弹簧缩放 + 错峰进场；
 *   - MutationObserver 盯 hidden/style 重算定位；800ms 轮询兜底。
 */
(function () {
  "use strict";
  if (window.__bitbotArkNewMenu) return;

  var ICONS = {
    newChat: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.5a2 2 0 0 1-2 2H8l-4 4V5.5a2 2 0 0 1 2-2h12.5a2 2 0 0 1 2 2z"/><path d="M12 7.4v5.6M9.2 10.2h5.6"/></svg>',
    newChatGroup: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.1"/><path d="M3.6 18.6c0-3 2.4-5.3 5.4-5.3s5.4 2.3 5.4 5.3"/><path d="M15.3 5.1a3.1 3.1 0 0 1 0 6.1"/><path d="M16.7 13.3c2.1.4 3.7 2.3 3.7 4.8"/></svg>',
    newBot: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.2" y="8" width="15.6" height="11.8" rx="3.2"/><path d="M12 8V4.6"/><circle cx="12" cy="3.3" r="1.1"/><circle cx="9" cy="13.6" r="1.15" fill="currentColor" stroke="none"/><circle cx="15" cy="13.6" r="1.15" fill="currentColor" stroke="none"/><path d="M9.6 16.9h4.8"/></svg>'
  };
  var ORDER = ["newChat", "newChatGroup", "newBot"];

  function applyAnchor(m) {
    var b = document.getElementById("sess-new");
    if (!b) return;
    var r = b.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    var x = Math.round(r.right) + "px";
    var y = Math.round(r.bottom + 6) + "px";
    if (m.style.getPropertyValue("--ark-nm-x") !== x) m.style.setProperty("--ark-nm-x", x);
    if (m.style.getPropertyValue("--ark-nm-y") !== y) m.style.setProperty("--ark-nm-y", y);
  }

  function syncExpanded(m) {
    var b = document.getElementById("sess-new");
    if (!b) return;
    try { b.setAttribute("aria-expanded", m.hidden ? "false" : "true"); } catch (_) {}
  }

  function syncOpen(m) {
    syncExpanded(m);
    if (m.hidden) {
      m.classList.remove("is-open");
      /* 关闭时焦点若在菜单里（或刚被 Esc 收起导致失焦），送回「＋」，键盘用户不丢位置；
         鼠标点外部关闭则不动焦点。 */
      try {
        if (m.__arkEscClose || m.contains(document.activeElement)) {
          var nb = document.getElementById("sess-new");
          if (nb) nb.focus({ preventScroll: true });
        }
      } catch (_) {}
      m.__arkEscClose = false;
      return;
    }
    applyAnchor(m);
    if (!m.classList.contains("is-open")) {
      /* 重开重放弹簧：先清 class 强制回流，再在下一帧上屏 */
      void m.offsetWidth;
      requestAnimationFrame(function () {
        if (m.hidden) return;
        applyAnchor(m);
        m.classList.add("is-open");
        /* 键盘可达：焦点落在第一项（鼠标点开时 Chromium 不显示 focus 环） */
        try {
          if (!m.contains(document.activeElement)) {
            var first = m.querySelector(".ark-nm-item");
            if (first) first.focus({ preventScroll: true });
          }
        } catch (_) {}
      });
    }
  }

  function syncLabels(m) {
    var items = m.querySelectorAll(".ark-nm-item");
    var labels = [];
    for (var i = 0; i < items.length; i++) {
      var b = items[i];
      var lb = b.querySelector(".ark-nm-lb");
      var label = lb ? String(lb.textContent || "").trim() : "";
      if (!label) continue;
      labels.push(label);
      if (b.getAttribute("aria-label") !== label) b.setAttribute("aria-label", label);
    }
    /* 「＋」的 tooltip 跟着菜单项走，旧文案不再写死 */
    var nb = document.getElementById("sess-new");
    if (nb && labels.length) {
      var joined = labels.join(" / ");
      if (nb.title !== joined) nb.title = joined;
    }
  }

  function wireKeys(m) {
    m.addEventListener("keydown", function (ev) {
      var items = Array.prototype.slice.call(m.querySelectorAll(".ark-nm-item"));
      if (!items.length) return;
      var cur = items.indexOf(document.activeElement);
      var next = -1;
      if (ev.key === "ArrowDown") next = cur < 0 ? 0 : (cur + 1) % items.length;
      else if (ev.key === "ArrowUp") next = cur <= 0 ? items.length - 1 : cur - 1;
      else if (ev.key === "Home") next = 0;
      else if (ev.key === "End") next = items.length - 1;
      if (next >= 0) {
        ev.preventDefault();
        items[next].focus({ preventScroll: true });
      }
    });
  }

  function decorate(m) {
    if (!m) return;
    if (m.__arkNmDone) { syncLabels(m); return; }
    m.__arkNmDone = true;

    /* 1) 去掉冗余的「再看一次新手引导」 */
    var guide = m.querySelector('.sess-new-menu-item[data-i18n="newGuide"]');
    if (guide && guide.parentNode) guide.parentNode.removeChild(guide);

    /* 2) 剩余项改「图标 + 文案」行（保留原按钮、原 click 监听） */
    var items = m.querySelectorAll(".sess-new-menu-item");
    var idx = 0;
    for (var i = 0; i < items.length; i++) {
      var b = items[i];
      var key = b.getAttribute("data-i18n");
      if (ORDER.indexOf(key) === -1) continue;
      var raw = String(b.textContent || "").trim() || key;
      b.removeAttribute("data-i18n");
      b.classList.add("ark-nm-item", "ark-nm-" + key);
      b.style.setProperty("--ark-nm-i", String(idx++));
      b.innerHTML = ICONS[key] + '<span class="ark-nm-lb"></span>';
      var lb = b.querySelector(".ark-nm-lb");
      if (lb) {
        lb.textContent = raw;
        lb.setAttribute("data-i18n", key);
      }
      b.setAttribute("aria-label", raw);
      b.removeAttribute("title");
    }
    m.classList.add("ark-nm-stage");

    /* 3) 键盘导航 */
    wireKeys(m);

    /* 4) 盯住 hidden / style（app_main 每次打开都会写 left/top） */
    try {
      new MutationObserver(function () { syncOpen(m); })
        .observe(m, { attributes: true, attributeFilter: ["hidden", "style"] });
    } catch (_) { /* 没 MutationObserver 靠轮询 */ }
    syncOpen(m);
  }

  function scan() {
    var m = document.getElementById("sess-new-menu");
    if (!m) return;
    if (!m.__arkNmDone) decorate(m);
    else {
      syncLabels(m);
      if (!m.hidden) { applyAnchor(m); if (!m.classList.contains("is-open")) syncOpen(m); }
    }
    var b = document.getElementById("sess-new");
    if (b && !b.hasAttribute("aria-expanded")) syncExpanded(m);
  }

  function boot() {
    scan();
    try {
      var mo = new MutationObserver(function () { scan(); });
      mo.observe(document.body, { childList: true, subtree: false });
    } catch (_) {}
    try {
      /* 记一笔「本次关闭来自 Esc」：app_main 的 document 捕获监听先藏菜单，
         hidden 后 activeElement 已回到 body，只能靠自己记的标记把焦点送回「＋」。 */
      window.addEventListener("keydown", function (ev) {
        if (ev.key !== "Escape") return;
        var m = document.getElementById("sess-new-menu");
        if (m && !m.hidden) m.__arkEscClose = true;
      }, true);
    } catch (_) {}
    try {
      window.addEventListener("bitbot:lang", function () {
        var m = document.getElementById("sess-new-menu");
        if (m) syncLabels(m);
      });
    } catch (_) {}
  }

  boot();
  setInterval(scan, 800);

  window.__bitbotArkNewMenu = { scan: scan, decorate: decorate };
})();