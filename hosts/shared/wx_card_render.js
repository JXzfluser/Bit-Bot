"use strict";

/* 贴图落盘：wx_card 出 HTML，这里用离屏 BrowserWindow 拍成 PNG。
 * 只能在 Electron 主进程里用；Node 测试环境下 require("electron") 拿不到
 * BrowserWindow，会明确返回 renderer_unavailable，而不是抛栈。 */

const fs = require("fs");
const path = require("path");
const { renderCard } = require("./wx_card");

let Electron = null;
try {
  Electron = require("electron");
} catch (_) {
  Electron = null;
}

async function renderCardToFile(spec, file) {
  if (!Electron || !Electron.BrowserWindow) {
    return { ok: false, error: "renderer_unavailable" };
  }
  const { html, width, height, kind } = renderCard(spec);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch (_) {
    /* 目录已存在 */
  }
  const win = new Electron.BrowserWindow({
    width,
    height,
    show: false,
    frame: false,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  /* 第 143 轮（I-03）：离屏截图可能卡在 loadURL/capturePage（尤其 GPU 进程刚异常过）。
     每一步都设上限，超时就把窗口销毁并返回真实失败，不让整轮挂到 3 分钟超时。 */
  const stepTimeout = (p, ms, label) => Promise.race([
    Promise.resolve(p),
    new Promise((_, reject) => {
      const t = setTimeout(() => reject(new Error(label + "_timeout")), ms);
      if (t && typeof t.unref === "function") t.unref();
    }),
  ]);
  try {
    await stepTimeout(win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)), 15000, "load");
    /* 字体没上屏时 capturePage 会截到回退字形：等两帧。 */
    await new Promise((r) => setTimeout(r, 220));
    let img = await stepTimeout(win.webContents.capturePage({ x: 0, y: 0, width, height }), 15000, "capture");
    /* retina 上 capturePage 会按 dpr 放大（2160x2880），公众号要的是
       1080x1440：尺寸不符就等比缩回去，保证每天出的图规格一致。 */
    const got = img.getSize();
    if (got.width !== width || got.height !== height) {
      img = img.resize({ width, height, quality: "best" });
    }
    const png = img.toPNG();
    if (!png || !png.length) return { ok: false, error: "capture_empty" };
    fs.writeFileSync(file, png);
    return { ok: true, path: file, width, height, bytes: png.length, kind };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  } finally {
    try { win.destroy(); } catch (_) { /* 已销毁 */ }
  }
}

module.exports = { renderCardToFile };
