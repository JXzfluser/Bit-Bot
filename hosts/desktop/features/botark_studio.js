/* botark_studio.js — 第 207 轮：内容工作台头部 Sand 化（A21）
 *
 * 用户截图指出内容工作台右上「刷新 / 关闭」还是两个带边框的文字胶囊（52×32、9px 圆角、13px 文字），
 * 跟 BotArk PaneHeader 的 32px 圆形图标钮 + 15/600 标题 + 分段页签不是一套。
 *
 * 本模块只做 DOM 装饰，不改 content_studio.js 的结构与监听：
 *   - 把 .cs-head 里的 .cs-icon-btn（刷新 / 关闭）换成 32px 圆形图标钮：
 *     17px 线性图标 + 1px 视觉隐藏的标签（读屏与 tooltip 用三语，取自既有词典 csRefresh / settingsClose）；
 *     原 click 监听、id/class、原有 title 全部保留。
 *   - 工作台每次打开可能重建 #studio-modal（ensureModal 的缓存会失效），用 MutationObserver + 800ms 轮询兜底。
 * 其余视觉（段落控件页签、胶囊按钮、品牌标、状态条）全在 botark_studio.css 里用 --ark-* token 覆写。
 */
(function () {
  "use strict";
  if (window.__bitbotArkStudio) return;

  var ICONS = {
    refresh: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4.5V10h-5.5"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>'
  };

  function dict() {
    var lang = "";
    try { lang = String(document.documentElement.lang || ""); } catch (_) { lang = ""; }
    var all = window.__bitbotI18nDict || {};
    return all[lang] || all["zh-CN"] || {};
  }

  function labelFor(kind, fallback) {
    var d = dict();
    var key = kind === "refresh" ? "csRefresh" : "settingsClose";
    return String(d[key] || fallback || "").trim();
  }

  function decorate(btn, kind) {
    if (!btn) return;
    var raw = (btn.textContent || "").trim();
    var label = labelFor(kind, raw);
    if (btn.getAttribute("data-ark-st-icon") === kind) {
      /* 语言切换后更新读屏标签（图标不变） */
      var sr0 = btn.querySelector(".ark-st-sr");
      if (sr0 && label && sr0.textContent !== label) {
        sr0.textContent = label;
        btn.setAttribute("aria-label", label);
        if (!btn.getAttribute("data-ark-st-tip")) btn.title = label;
      }
      return;
    }
    var origTitle = btn.title || "";
    btn.setAttribute("data-ark-st-icon", kind);
    if (origTitle) btn.setAttribute("data-ark-st-tip", origTitle);
    btn.classList.add("ark-st-icon");
    btn.innerHTML = ICONS[kind] + '<span class="ark-st-sr"></span>';
    var sr = btn.querySelector(".ark-st-sr");
    if (sr) sr.textContent = label;
    btn.setAttribute("aria-label", label);
    if (!origTitle) btn.title = label;
  }

  function scan() {
    var m = document.getElementById("studio-modal");
    if (!m) return;
    var btns = m.querySelectorAll(".cs-head .cs-icon-btn");
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      decorate(b, b.classList.contains("cs-close") ? "close" : "refresh");
    }
  }

  function boot() {
    scan();
    try {
      var main = document.getElementById("main") || document.body;
      if (main && typeof MutationObserver === "function") {
        var mo = new MutationObserver(function () { scan(); });
        mo.observe(main, { childList: true, subtree: false });
        var bodyMo = new MutationObserver(function () { scan(); });
        bodyMo.observe(document.body, { childList: true, subtree: false });
      }
    } catch (_) { /* 没有 MutationObserver 就走轮询 */ }
  }

  boot();
  setInterval(scan, 800);

  window.__bitbotArkStudio = { scan: scan };
})();