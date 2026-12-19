/* botark_dialogs.js — 第 205 轮（A18）：居中弹窗 Dialog 层的小增强。
 *
 * 1) 无头确认弹窗补 BotArk 式头部：标题左 + 圆形 ghost 「×」右
 *    （ca-perm、session-rename、session-delete、bot-delete 四类，原本只有直接写在
 *    sheet 里的标题、没有关闭钮）；点 × 走各自既有的取消按钮，不绕开原业务逻辑。
 * 2) 监听 .bb-modal 的显示切换 → 给 modal 挂 .ark-dlg-open，CSS 据此播 420ms 弹簧进场
 *    + 遮罩淡入（botark_dialogs.css §1）；关掉时移除类，下次再开可重播。
 * 3) Esc 关闭上述四类无头弹窗（它们原本没接 Esc；有自己 Esc 处理的弹窗不在此列）。
 *
 * 不改 app_main.js、不改任何既有 id、不新增文案键（关闭按钮 aria 复用 settingsClose 三语键）。
 */
(function () {
  "use strict";

  var HEADLESS = [
    { modal: "ca-perm-modal", cancel: "ca-perm-cancel" },
    { modal: "session-rename-modal", cancel: "sr-cancel" },
    { modal: "session-delete-modal", cancel: "sd-cancel" },
    { modal: "bot-delete-dialog", cancel: "bot-delete-cancel-btn" },
  ];
  var SKIP_SHEET = "#settings-sheet, .cv-sheet, .rr-artifact-sheet, .rr-share-sheet";

  function closeLabel() {
    var dict = window.__bitbotI18nDict || {};
    var lang = "";
    try { lang = String(document.documentElement.lang || ""); } catch (_) { lang = ""; }
    var d = dict[lang] || dict["zh-CN"] || {};
    var s = d.settingsClose || d.caClose;
    if (s == null) s = (lang.indexOf("en") === 0 ? "Close" : "关闭");
    return s;
  }

  function ensureHead(item) {
    var modal = document.getElementById(item.modal);
    if (!modal) return;
    var sheet = modal.querySelector(":scope > .bb-sheet");
    if (!sheet) return;
    if (sheet.querySelector(":scope > .bb-sheet-head, :scope > .ark-dlg-head")) return;
    var title = sheet.querySelector(":scope > .bb-sheet-title");
    if (!title) return;
    var head = document.createElement("div");
    head.className = "ark-dlg-head";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "bb-btn bb-close ark-dlg-x";
    btn.setAttribute("aria-label", closeLabel());
    btn.title = closeLabel();
    btn.addEventListener("click", function () {
      var c = document.getElementById(item.cancel);
      if (c) c.click();
      else modal.style.display = "none";
    });
    sheet.insertBefore(head, sheet.firstChild);
    head.appendChild(title);
    head.appendChild(btn);
  }

  function isVisible(el) {
    if (!el) return false;
    if (el.hidden) return false;
    try { return getComputedStyle(el).display !== "none"; } catch (_) { return false; }
  }

  /* 新建模式标题修正：index.html 里 #bf-title 写死了 data-i18n="botEditTitle"，
     只要 i18n 再刷一遍（切主题 / 切语言 / 改设置），新建弹窗的标题会被改回「编辑资料」。
     按弹窗当前模式（#bc-tpl-row 可见 = 新建）把 data-i18n 与文案对齐，之后任何 i18n 刷新都对。 */
  function fixBotFormTitle(modal) {
    if (!modal || modal.id !== "bot-edit-modal" || !isVisible(modal)) return;
    var tpl = document.getElementById("bc-tpl-row");
    var title = document.getElementById("bf-title");
    var sub = document.getElementById("bf-subtitle");
    if (!title || !tpl) return;
    var creating = tpl.style.display !== "none";
    var dict = window.__bitbotI18nDict || {};
    var lang = "";
    try { lang = String(document.documentElement.lang || ""); } catch (_) { lang = ""; }
    var d = dict[lang] || dict["zh-CN"] || {};
    var pairs = [[title, creating ? "botCreateTitle" : "botEditTitle"]];
    if (sub) pairs.push([sub, creating ? "bfSubCreate" : "bfSubEdit"]);
    for (var i = 0; i < pairs.length; i++) {
      var el = pairs[i][0], key = pairs[i][1];
      if (el.getAttribute("data-i18n") === key) continue;
      el.setAttribute("data-i18n", key);
      if (d[key]) el.textContent = d[key];
    }
  }

  function sync(modal) {
    if (!modal || !modal.classList) return;
    var vis = isVisible(modal);
    if (vis) {
      fixBotFormTitle(modal);
      if (modal.classList.contains("ark-dlg-open")) return;
      if (modal.classList.contains("bb-modal--right")) return;
      var sheet = modal.querySelector(":scope > .bb-sheet");
      if (!sheet || (sheet.matches && sheet.matches(SKIP_SHEET))) return;
      modal.classList.add("ark-dlg-open");
    } else if (modal.classList.contains("ark-dlg-open")) {
      modal.classList.remove("ark-dlg-open");
    }
  }

  function scan() {
    var modals = document.querySelectorAll(".bb-modal");
    for (var i = 0; i < modals.length; i++) {
      var m = modals[i];
      if (!m.__arkDlgObs) {
        try {
          var mo = new MutationObserver(sync.bind(null, m));
          mo.observe(m, { attributes: true, attributeFilter: ["style", "hidden", "class"] });
          m.__arkDlgObs = mo;
        } catch (_) { /* ignore */ }
      }
      sync(m);
    }
  }

  for (var i = 0; i < HEADLESS.length; i++) ensureHead(HEADLESS[i]);

  document.addEventListener("keydown", function (ev) {
    if (ev.key !== "Escape" || ev.defaultPrevented) return;
    var modals = document.querySelectorAll(".bb-modal");
    var best = null, bestZ = -1;
    for (var i = 0; i < modals.length; i++) {
      var m = modals[i];
      if (!isVisible(m) || m.classList.contains("bb-modal--right")) continue;
      var z = parseInt(getComputedStyle(m).zIndex, 10) || 0;
      if (z >= bestZ) { bestZ = z; best = m; }
    }
    if (!best) return;
    for (var j = 0; j < HEADLESS.length; j++) {
      if (HEADLESS[j].modal === best.id) {
        var c = document.getElementById(HEADLESS[j].cancel);
        if (c) {
          ev.preventDefault();
          c.click();
        }
        return;
      }
    }
  });

  scan();
  window.__bitbotArkDialogs = { scan: scan, headless: HEADLESS };
})();