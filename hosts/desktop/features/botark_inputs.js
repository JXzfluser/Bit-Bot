/* botark_inputs.js — 第 221 轮：输入控件增强（侧栏顶部搜索胶囊）
 *
 * 只增强表现与便捷性，不碰 #sb-search 既有 input / keydown 监听（app_main.js 的过滤、
 * Esc 清空仍是唯一真相）：
 *   1) 有内容时出现清空钮（.ark-input-clear，图标取 window.__arkIcon("close")），
 *      点一下清空 + 派发 input 让列表恢复 + 焦点回到输入框；
 *   2) 空且未聚焦时显示快捷键键帽（.ark-input-kbd，mac ⌘K / 其它 Ctrl K），
 *      聚焦或已有内容时让位（CSS 负责）；
 *   3) 清空钮的 title / aria-label 走 i18n 键 arkSearchClear，切语言随 bitbot:lang 重取。
 * 样式在 botark_inputs.css；规范见 harness/skills/botark-design/references/inputs.md。
 */
(function () {
  "use strict";
  if (window.__bbArkInputs) return;

  function isMac() {
    return /Mac|iPhone|iPad|iPod/.test(String(navigator.platform || navigator.userAgent || ""));
  }

  function T(key) {
    try {
      if (typeof window.bitbotT === "function") return String(window.bitbotT(key) || "");
    } catch (_) { /* 词典未就绪时退回 data-i18n 扫描 */ }
    return "";
  }

  function enhance() {
    var row = document.getElementById("sb-search-row");
    var input = document.getElementById("sb-search");
    if (!row || !input) return false;
    if (row.dataset.arkSearchUi === "1") return true;
    row.dataset.arkSearchUi = "1";
    input.classList.add("ark-search-input");

    var clear = document.createElement("button");
    clear.type = "button";
    clear.className = "ark-input-clear";
    clear.hidden = true;
    clear.innerHTML = typeof window.__arkIcon === "function" ? window.__arkIcon("close", 13) : "×";
    clear.setAttribute("data-i18n-title", "arkSearchClear");
    clear.setAttribute("data-i18n-aria", "arkSearchClear");
    clear.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      input.value = "";
      try { input.dispatchEvent(new Event("input", { bubbles: true })); } catch (_) { /* 忽略 */ }
      try { input.focus(); } catch (_) { /* 忽略 */ }
      sync();
    });

    var kbd = document.createElement("kbd");
    kbd.className = "ark-input-kbd";
    kbd.setAttribute("aria-hidden", "true");
    kbd.textContent = isMac() ? "⌘K" : "Ctrl K";

    row.appendChild(clear);
    row.appendChild(kbd);

    function relabel() {
      var txt = T("arkSearchClear");
      if (!txt) return;
      if (clear.title !== txt) clear.title = txt;
      if (clear.getAttribute("aria-label") !== txt) clear.setAttribute("aria-label", txt);
    }

    function sync() {
      var filled = String(input.value || "").length > 0;
      clear.hidden = !filled;
      row.classList.toggle("ark-search-filled", filled);
      kbd.hidden = filled;
    }

    input.addEventListener("input", sync);
    /* Esc 由 app_main 清空 value 但不会再派发 input —— 下一拍把清空钮 / 键帽同步回来。 */
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") setTimeout(sync, 0);
    });
    try { window.addEventListener("bitbot:lang", relabel); } catch (_) { /* 忽略 */ }
    relabel();
    sync();
    return true;
  }

  enhance();
  setInterval(function () {
    if (!document.getElementById("sb-search-row")) return;
    try { enhance(); } catch (_) { /* 自恢复重试不打断页面 */ }
  }, 1200);

  window.__bbArkInputs = { enhance: enhance };
})();