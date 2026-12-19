"use strict";

/* 应用菜单模板（第 172 轮从 main.js 抽出）。
 * 为什么独立成文件：
 *   - AH-05 规定 main.js 行数只许下降，不能为加回菜单项把它撑过基线；
 *   - 第 117/118 轮菜单收敛为 应用 / 编辑 / 窗口 三组，把 Reload 一起拿掉了；
 *     用户反馈需要菜单里的「重新加载」刷新界面，因此新增「视图」组只放
 *     重新加载 / 强制重新加载（主进程模块改动仍须重启应用，不是 Reload 能热更的）。
 *
 * 菜单标签不写死：按 language 取（zh / en，对齐内核 AskLanguage 的 Zh/En）。
 * 回落方向必须跟界面一致：只有明确是 en* 才用英文，其余（缺值 / 未知 / zh*）一律中文。 */

const MENU_I18N = {
  zh: {
    appName: "Bit Bot",
    about: "关于 Bit Bot",
    hide: "隐藏 Bit Bot",
    hideOthers: "隐藏其他",
    unhide: "全部显示",
    quit: "退出 Bit Bot",
    edit: "编辑",
    undo: "撤销", redo: "重做",
    cut: "剪切", copy: "复制", paste: "粘贴", pasteMatch: "粘贴并匹配样式", selectAll: "全选",
    view: "视图",
    reload: "重新加载",
    forceReload: "强制重新加载",
    window: "窗口",
    minimize: "最小化", zoom: "缩放", front: "全部置于前面", close: "关闭",
  },
  en: {
    appName: "Bit Bot",
    about: "About Bit Bot",
    hide: "Hide Bit Bot",
    hideOthers: "Hide Others",
    unhide: "Show All",
    quit: "Quit Bit Bot",
    edit: "Edit",
    undo: "Undo", redo: "Redo",
    cut: "Cut", copy: "Copy", paste: "Paste", pasteMatch: "Paste and Match Style", selectAll: "Select All",
    view: "View",
    reload: "Reload",
    forceReload: "Force Reload",
    window: "Window",
    minimize: "Minimize", zoom: "Zoom", front: "Bring All to Front", close: "Close",
  },
};

// 回落方向必须跟界面一致：只有明确是 en* 才用英文，其余（缺值 / 未知值 / zh*）一律中文。
const menuLangOf = (lang) => (/^\s*en/i.test(String(lang || "")) ? "en" : "zh");

function buildAppMenu(lang, Menu, platform = process.platform) {
  const t = MENU_I18N[menuLangOf(lang)] || MENU_I18N.zh;
  const isDarwin = platform === "darwin";
  const appMenu = {
    label: t.appName,
    submenu: [
      { label: t.about, role: "about" },
      { type: "separator" },
      { label: t.hide, role: "hide" },
      { label: t.hideOthers, role: "hideOthers" },
      { label: t.unhide, role: "unhide" },
      { type: "separator" },
      { role: "quit", label: t.quit },
    ],
  };
  return Menu.buildFromTemplate([
    ...(isDarwin
      ? [appMenu]
      : [{ label: t.appName, submenu: [{ label: t.about, role: "about" }, { type: "separator" }, { role: "quit", label: t.quit }] }]),
    /* 编辑/窗口菜单不使用 Electron 默认 role 模板：默认 editMenu/windowMenu
       会带出英文的 Substitutions / Speech / AutoFill 等项，这里只留中文常用项。 */
    {
      label: t.edit,
      submenu: [
        { label: t.undo, role: "undo" },
        { label: t.redo, role: "redo" },
        { type: "separator" },
        { label: t.cut, role: "cut" },
        { label: t.copy, role: "copy" },
        { label: t.paste, role: "paste" },
        { label: t.pasteMatch, role: "pasteAndMatchStyle" },
        { label: t.selectAll, role: "selectAll" },
      ],
    },
    {
      label: t.view,
      submenu: [
        { label: t.reload, role: "reload", accelerator: "CmdOrCtrl+R" },
        { label: t.forceReload, role: "forceReload", accelerator: "CmdOrCtrl+Shift+R" },
      ],
    },
    {
      label: t.window,
      submenu: [
        { label: t.minimize, role: "minimize" },
        { label: t.zoom, role: "zoom" },
        { type: "separator" },
        { label: t.front, role: "front" },
        { label: t.close, role: "close" },
      ],
    },
  ]);
}

module.exports = { MENU_I18N, menuLangOf, buildAppMenu };