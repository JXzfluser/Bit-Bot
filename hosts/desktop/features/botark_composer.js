/* botark_composer.js — 第 206 / 222 轮：输入区工具条 + 附件「＋」+ 停止图标化（A20 / A36）
 *
 * 第 206 轮：把 #web-search-toggle 搬回 .cm-bar 做 28px 图标开关，并把真实 aria-pressed
 * 镜像到 aria-checked / .cm-state / role（冷启动「一直显示关」修复）。
 *
 * 第 222 轮：按用户截图重做输入条布局与交互——
 *   1) 附件/更多从回形针搬回输入条最前的「＋」（#cm-more-btn 已是 #composer 首子项，
 *      弹层 #cm-more-pop 挂在它后面，向上展开成 BotArk 菜单）；上传/截图/提需求图标保留。
 *   2) 菜单新增「连接应用」（点 #connect-apps-btn 打开连接应用面板）与
 *      「本地执行（电脑权限）」（打开设置 → 电脑与权限，总开关 + 两项规则都在那一页）。
 *   3) 语音图标由耳机换成麦克风（同一份 __arkIcon("mic")，不再看着像「戴耳机」）。
 *   4) 生成中的「取消」文字按钮改为与发送同尺寸的圆形「停止」图标钮；
 *      生成中 #send 隐藏（见 botark_composer.css），不再出现文字取消 + 灰发送并排。
 *
 * 原 id、原 click 监听、settings.search_default 持久位全部沿用；不改 app_main.js 的真相。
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

  function t(key, fallback) {
    var v = dict()[key];
    return v == null || v === "" ? (fallback || key) : v;
  }

  function icon(name, size) {
    try {
      if (typeof window.__arkIcon === "function") return window.__arkIcon(name, size);
    } catch (_) { /* 图标表还没就绪时下一拍再试 */ }
    return "";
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

  function closePop() {
    var pop = document.getElementById("cm-more-pop");
    var btn = document.getElementById("cm-more-btn");
    if (pop) pop.hidden = true;
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  function wireOnce(el, key, fn) {
    if (!el) return;
    if (el.dataset[key] === "1") return;
    el.dataset[key] = "1";
    el.addEventListener("click", fn);
  }

  function openLocalExec(trigger) {
    closePop();
    try {
      if (typeof window.__bitbotOpenSettings === "function") {
        window.__bitbotOpenSettings(trigger || document.getElementById("composer-local-exec"));
      } else {
        var gear = document.getElementById("ark-sb-settings");
        if (gear) gear.click();
      }
    } catch (_) { /* 设置面板挂不上时至少收掉菜单 */ }
    setTimeout(function () {
      try {
        var tab = document.querySelector('#settings-tabs .settings-tab-btn[data-stab="computer"]');
        if (tab) tab.click();
      } catch (_) { /* ignore */ }
    }, 60);
  }

  function ensureMenuItem(pop, id, iconName, textKey, titleKey) {
    if (!pop) return document.getElementById(id);
    var el = document.getElementById(id);
    if (!el) {
      el = document.createElement("button");
      el.type = "button";
      el.id = id;
      el.className = "cm-btn cm-more-item";
      el.setAttribute("role", "menuitem");
      pop.appendChild(el);
    }
    if (!el.dataset.arkIcon) {
      var ic = icon(iconName, 16);
      if (ic) {
        el.innerHTML = ic + '<span data-i18n="' + textKey + '">' + t(textKey, "") + "</span>";
        el.dataset.arkIcon = iconName;
      }
    }
    if (!el.getAttribute("data-i18n-title")) el.setAttribute("data-i18n-title", titleKey);
    if (!el.getAttribute("data-i18n-aria")) el.setAttribute("data-i18n-aria", titleKey);
    if (!el.getAttribute("title")) el.setAttribute("title", t(titleKey, ""));
    return el;
  }

  /* 布局 + 图标 + 新菜单项（幂等；index.html 已按新结构排好，这里兜住重渲染/旧 DOM）。 */
  function mountLayout() {
    var composer = document.getElementById("composer");
    var bar = document.querySelector("#composer .cm-bar");
    if (!composer || !bar) return;
    var wst = document.getElementById(TOGGLE_ID);
    var more = document.getElementById("cm-more-btn");
    var pop = document.getElementById("cm-more-pop");

    if (wst && wst.parentNode !== bar) {
      if (more && more.parentNode === bar) bar.insertBefore(wst, more);
      else bar.insertBefore(wst, bar.firstChild);
      wst.classList.remove("cm-more-item");
    }
    if (more && more.parentNode !== composer) composer.insertBefore(more, composer.firstChild);
    if (pop && pop.parentNode !== composer) {
      composer.insertBefore(pop, more && more.nextSibling ? more.nextSibling : composer.firstChild);
    }

    if (more) {
      if (more.dataset.arkIcon !== "plus") {
        var plus = icon("plus", 18);
        if (plus) {
          more.innerHTML = plus;
          more.dataset.arkIcon = "plus";
        }
      }
      more.classList.add("ark-composer-plus");
    }

    var vc = document.getElementById("voicechat-btn");
    if (vc && vc.dataset.arkIcon !== "mic") {
      var mic = icon("mic", 17);
      if (mic) {
        vc.innerHTML = mic;
        vc.dataset.arkIcon = "mic";
      }
    }

    var tc = document.getElementById("turn-cancel");
    if (tc) {
      if (tc.getAttribute("data-i18n")) tc.removeAttribute("data-i18n");
      if (tc.dataset.arkIcon !== "stop") {
        var stop = icon("stop", 13);
        if (stop) {
          tc.innerHTML = stop;
          tc.dataset.arkIcon = "stop";
        }
      }
      tc.classList.add("ark-stop-btn");
      if (!tc.getAttribute("data-i18n-title")) tc.setAttribute("data-i18n-title", "composerStop");
      if (!tc.getAttribute("data-i18n-aria")) tc.setAttribute("data-i18n-aria", "composerStop");
      if (!tc.getAttribute("title")) tc.setAttribute("title", t("composerStop", "停止生成"));
      if (!tc.getAttribute("aria-label") || tc.getAttribute("aria-label") === "取消") {
        tc.setAttribute("aria-label", t("composerStop", "停止生成"));
      }
    }

    var connect = ensureMenuItem(pop, "composer-connect-apps", "link", "composerMoreConnectApps", "composerTitleConnectApps");
    var localExec = ensureMenuItem(pop, "composer-local-exec", "shield", "composerMoreLocalExec", "composerTitleLocalExec");

    wireOnce(connect, "arkBound", function () {
      closePop();
      var b = document.getElementById("connect-apps-btn") || document.getElementById("app-rail-apps");
      if (b) b.click();
    });
    wireOnce(localExec, "arkBound", function (ev) {
      openLocalExec(ev && ev.currentTarget);
    });

    if (wst && !wst.__arkComposerBound) {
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
  }

  function tick() {
    var wst = document.getElementById(TOGGLE_ID);
    if (!wst) return;
    var bar = document.querySelector("#composer .cm-bar");
    if (!bar) return;
    mountLayout();
  }

  mountLayout();
  setInterval(tick, 800);

  window.__bitbotArkComposer = {
    sync: sync,
    mount: mountLayout,
    openLocalExec: openLocalExec,
  };
})();