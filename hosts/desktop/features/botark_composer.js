/* botark_composer.js — 第 206 轮：输入区「联网搜索」图标开关 + 开关状态修正（A20）
 *
 * 用户反馈两件事：
 *   1) 「互联网搜索为什么一直显示关」—— app_main.js 的 wireComposerControls 冷启动水合
 *      （settings.search_default === true）只把 aria-pressed 置 true，没有同步
 *      `.cm-state` 文案与 aria-checked（那份 sync 闭包写在后面另一个 IIFE 里）→
 *      每次打开弹层都显示「关」，点一下才变「开」。本模块只做状态镜像，不碰原监听。
 *   2) 「有些功能能简洁的就用图标，而不是一大串文字」—— #web-search-toggle 原先藏在
 *      「附件与更多」菜单里；ui_ref_shell.css 早就给它备好了「工具条图标钮」的一整套样式
 *      （28px 圆钮；开着 = 浅底 + 实色地球 + 右下 5px 小实心点；.cm-state 压成 1px 给读屏），
 *      只是第 113 轮把它移进弹层后这些规则悬空了。这里把它搬回 .cm-bar，一行改动复活旧配方。
 *
 * 不改 app_main.js / index.html；原 id、原 click 监听、settings.search_default 持久位全部沿用。
 */
(function () {
  "use strict";
  if (window.__bitbotArkComposer) return;

  var TOGGLE_ID = "web-search-toggle";

  function dict() {
    var lang = "";
    try { lang = String(document.documentElement.lang || ""); } catch (_) { lang = ""; }
    var all = window.__bitbotI18nDict || {};
    return all[lang] || all["zh-CN"] || {};
  }

  /* 把真实开关状态（aria-pressed）镜像到 aria-checked / .cm-state 文案 / 角色。
     app_main 点击时会把 aria-pressed 与 .cm-state 改一次（中文字面量），我们统一覆盖成
     data-i18n 驱动的 toggleOn/toggleOff，切语言时由既有 i18n 刷新接着保持。 */
  function sync() {
    var wst = document.getElementById(TOGGLE_ID);
    if (!wst) return;
    var on = wst.getAttribute("aria-pressed") === "true";
    if (wst.getAttribute("aria-checked") !== (on ? "true" : "false")) {
      wst.setAttribute("aria-checked", on ? "true" : "false");
    }
    if (wst.getAttribute("role") !== "switch") wst.setAttribute("role", "switch");
    var st = wst.querySelector(".cm-state");
    if (st) {
      var key = on ? "toggleOn" : "toggleOff";
      if (st.getAttribute("data-i18n") !== key) st.setAttribute("data-i18n", key);
      var txt = dict()[key] || (on ? "开" : "关");
      if (st.textContent !== txt) st.textContent = txt;
    }
    wst.classList.toggle("is-on", on);
  }

  /* 把开关搬回工具条：#cm-more-btn 左边、模型胶囊右边（沿用 .cm-bar > .cm-btn 样式）。
     原来在 .cm-more-pop 里的「是否点中它要收起弹层」不适用了；弹层开合不影响它。 */
  function mount() {
    var wst = document.getElementById(TOGGLE_ID);
    var bar = document.querySelector("#composer .cm-bar");
    var more = document.getElementById("cm-more-btn");
    if (!wst || !bar || !more) return false;
    if (wst.parentNode !== bar) {
      bar.insertBefore(wst, more);
      wst.classList.remove("cm-more-item");
    }
    if (!wst.__arkComposerBound) {
      wst.__arkComposerBound = true;
      try {
        var mo = new MutationObserver(sync);
        mo.observe(wst, { attributes: true, attributeFilter: ["aria-pressed"] });
      } catch (_) { /* 老内核没有 MutationObserver 就走下面的轮询 */ }
      wst.addEventListener("click", function () {
        setTimeout(sync, 0);
        setTimeout(sync, 80);
      });
    }
    sync();
    return true;
  }

  function boot() {
    mount();
  }

  boot();
  setInterval(function () {
    var wst = document.getElementById(TOGGLE_ID);
    if (!wst) return;
    var bar = document.querySelector("#composer .cm-bar");
    if (bar && wst.parentNode !== bar) mount();
    else sync();
  }, 800);

  window.__bitbotArkComposer = { sync: sync, mount: mount };
})();