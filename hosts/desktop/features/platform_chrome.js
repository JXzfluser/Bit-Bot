/* platform_chrome.js — 第 291 轮：把运行平台标到 <html data-platform="…"> 和 body.is-win32 / is-darwin / is-linux。
 * 渲染层 CSS 据此判断要不要给 macOS 红绿灯留顶部安全带（Windows 是原生标题栏 + 隐藏菜单栏，
 * 再留 38px/78px 的空白就会在左上角露出一截没用的空隙）。
 * 平台值来自 preload 暴露的 window.bitbot.bootEnv.platform（process.platform）。 */
(function () {
  var env = (window.bitbot && window.bitbot.bootEnv) || {};
  var p = String(env.platform || "");
  if (!p) return;
  document.documentElement.setAttribute("data-platform", p);
  var mark = function () {
    if (document.body) document.body.classList.add("is-" + p);
  };
  if (document.body) mark();
  else document.addEventListener("DOMContentLoaded", mark, { once: true });
})();
