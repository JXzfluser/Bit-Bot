/* botark_newmenu.js — 第 208 轮：侧栏「＋」改成扇出圆盘快捷入口（A22）
 *
 * 用户反馈：「＋」底下的 4 行大字菜单不友好，「再看一次新手引导」冗余；希望「＋」左侧
 * 扇出一个圆盘，用图标区分新建对话 / 新建群聊 / 新建 Bot。
 *
 * 做法：只装饰 app_main.js 早已建好的 #sess-new-menu（不改 app_main.js）：
 *   - 删掉冗余的 newGuide 项；
 *   - 其余 3 项保留原按钮与原 click 监听，改成 40px 圆形图标钮：
 *     18px 线性图标 + 1px 读屏标签（data-i18n 挪到读屏节点，切语言仍生效）+ 悬停/聚焦提示；
 *   - 菜单容器压成 0×0 的固定枢轴点（落在 #sess-new 中心），CSS 画四分之一圆盘底板，
 *     3 个圆钮沿弧扇出（左上 → 左下），开合带弹簧缩放 + 错峰进场；
 *   - MutationObserver 盯 hidden/style 重算枢轴；800ms 轮询兜住延迟创建与语言切换。
 */
(function () {
  "use strict";
  if (window.__bitbotArkNewMenu) return;

  var ICONS = {
    newChat: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.5a2 2 0 0 1-2 2H8l-4 4V5.5a2 2 0 0 1 2-2h12.5a2 2 0 0 1 2 2z"/><path d="M12 7.4v5.6M9.2 10.2h5.6"/></svg>',
    newChatGroup: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.1"/><path d="M3.6 18.6c0-3 2.4-5.3 5.4-5.3s5.4 2.3 5.4 5.3"/><path d="M15.3 5.1a3.1 3.1 0 0 1 0 6.1"/><path d="M16.7 13.3c2.1.4 3.7 2.3 3.7 4.8"/></svg>',
    newBot: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.2" y="8" width="15.6" height="11.8" rx="3.2"/><path d="M12 8V4.6"/><circle cx="12" cy="3.3" r="1.1"/><circle cx="9" cy="13.6" r="1.15" fill="currentColor" stroke="none"/><circle cx="15" cy="13.6" r="1.15" fill="currentColor" stroke="none"/><path d="M9.6 16.9h4.8"/></svg>'
  };

  /* 相对枢轴（＋按钮圆心）的圆心偏移：沿半径 76 的弧从「左」扇到「下」 */
  var POS = {
    newChat: [-73, 12],
    newChatGroup: [-53, 53],
    newBot: [-13, 74]
  };
  var ORDER = ["newChat", "newChatGroup", "newBot"];
  var SIZE = 40;

  function still(m) {
    return m && m.isConnected !== false && document.body.contains(m);
  }

  function applyPivot(m) {
    var b = document.getElementById("sess-new");
    if (!b) return;
    var r = b.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    var x = Math.round(r.left + r.width / 2) + "px";
    var y = Math.round(r.top + r.height / 2) + "px";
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
      /* 关闭时焦点若在圆钮里，送回「＋」，键盘用户不丢位置 */
      try {
        if (m.contains(document.activeElement)) {
          var nb = document.getElementById("sess-new");
          if (nb) nb.focus({ preventScroll: true });
        }
      } catch (_) {}
      return;
    }
    applyPivot(m);
    if (!m.classList.contains("is-open")) {
      /* 重开重放弹簧：先清 class 强制回流，再在下一帧上屏 */
      void m.offsetWidth;
      requestAnimationFrame(function () {
        if (m.hidden) return;
        applyPivot(m);
        m.classList.add("is-open");
        /* 键盘可达：焦点落在第一枚圆钮（鼠标点开时 Chromium 不显示 focus 环） */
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
    for (var i = 0; i < items.length; i++) {
      var b = items[i];
      var sr = b.querySelector(".ark-nm-sr");
      var tip = b.querySelector(".ark-nm-tip");
      var label = sr ? String(sr.textContent || "").trim() : "";
      if (!label) continue;
      if (tip && tip.textContent !== label) tip.textContent = label;
      if (b.getAttribute("aria-label") !== label) b.setAttribute("aria-label", label);
    }
    /* 「＋」的 tooltip 跟着菜单项走（「新建对话 / 新建群聊 / 新建 Bot」），旧文案不再写死 */
    var nb = document.getElementById("sess-new");
    if (nb) {
      var labels = [];
      var tips = m.querySelectorAll(".ark-nm-item .ark-nm-tip");
      for (var k = 0; k < tips.length; k++) {
        var t = String(tips[k].textContent || "").trim();
        if (t) labels.push(t);
      }
      if (labels.length) {
        var joined = labels.join(" / ");
        if (nb.title !== joined) nb.title = joined;
      }
    }
  }

  function decorate(m) {
    if (!m) return;
    if (m.__arkNmDone) { syncLabels(m); return; }
    m.__arkNmDone = true;

    /* 1) 去掉冗余的「再看一次新手引导」 */
    var guide = m.querySelector('.sess-new-menu-item[data-i18n="newGuide"]');
    if (guide && guide.parentNode) guide.parentNode.removeChild(guide);

    /* 2) 剩余项改圆形图标钮（保留原按钮、原 click 监听） */
    var items = m.querySelectorAll(".sess-new-menu-item");
    var idx = 0;
    for (var i = 0; i < items.length; i++) {
      var b = items[i];
      var key = b.getAttribute("data-i18n");
      if (ORDER.indexOf(key) === -1) continue;
      var raw = String(b.textContent || "").trim() || key;
      var pos = POS[key];
      b.removeAttribute("data-i18n");
      b.classList.add("ark-nm-item", "ark-nm-" + key);
      b.style.setProperty("--ark-nm-lx", (pos[0] - SIZE / 2) + "px");
      b.style.setProperty("--ark-nm-ly", (pos[1] - SIZE / 2) + "px");
      b.style.setProperty("--ark-nm-i", String(idx++));
      b.innerHTML = ICONS[key] +
        '<span class="ark-nm-sr"></span><span class="ark-nm-tip" aria-hidden="true"></span>';
      var sr = b.querySelector(".ark-nm-sr");
      if (sr) {
        sr.textContent = raw;
        sr.setAttribute("data-i18n", key);
      }
      var tip = b.querySelector(".ark-nm-tip");
      if (tip) tip.textContent = raw;
      b.setAttribute("aria-label", raw);
      b.removeAttribute("title");
    }
    m.classList.add("ark-nm-stage");

    /* 3) 盯住 hidden / style（app_main 每次打开都会写 left/top） */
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
      if (!m.hidden) { applyPivot(m); if (!m.classList.contains("is-open")) syncOpen(m); }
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