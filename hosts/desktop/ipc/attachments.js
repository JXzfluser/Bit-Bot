"use strict";

/**
 * ipc/attachments.js — 附件选择 / 暂存 / 截图 / 预览 IPC 域。
 *
 * 第 157 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 * 依赖 ctx：ipcMain、surface、app、getMainWindow()、activeSessionId()。
 */

const { BrowserWindow, dialog, nativeImage, systemPreferences } = require("electron");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

/* ---------- 输入框截图（composer 的相机键） ----------

   为什么这件事在 Host 侧做，而不是渲染层用 canvas 截自己：
   用户要的是「屏幕上看见的东西」，包括别的应用的窗口；渲染层只能截到自己那一块。
   所以流程是 藏窗口 → 系统级抓屏 → 回来当附件。

   macOS 走 /usr/sbin/screencapture -i：和 ⌘⇧4 是同一个交互（框选、空格切窗口、
   Esc 取消），用户不需要学第二套。其它平台没有统一的选择器，退化为整屏一帧
   （desktopCapturer，不引入外部依赖，也不 shell 出去赌某个工具装没装）。

   两条路最后的落点一样：stageAttachments 的同一套限额与类型校验（≤6 个 / 25MB /
   真 PNG 头），所以「截图」不会成为绕过附件规则的旁门。 */

const SHOT_TMP_PREFIX = "bitbot-shot-";

/* 用 spawn 而不是 execFileSync：screencapture -i 会一直等到用户框完，
   同步调用会把主进程（连带 IPC）冻住，取消期间的任何反馈都排不上。
   resolve 只带「命令说过什么」，「文件有没有」由调用方判定 —— 取消时
   screencapture 退出码是 0 但不会落文件，只看退出码会误判成成功。 */
function runShotCmd(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let child = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { clearTimeout(timer); } catch (_) { /* noop */ }
      resolve(v);
    };
    const timer = setTimeout(() => {
      try { if (child) child.kill(); } catch (_) { /* noop */ }
      finish({ ok: false, error: "timeout" });
    }, timeoutMs);
    try {
      child = spawn(cmd, args, { stdio: "ignore" });
    } catch (err) {
      finish({ ok: false, error: String((err && err.message) || err) });
      return;
    }
    child.on("error", (err) => finish({ ok: false, error: String((err && err.message) || err) }));
    child.on("close", (code) => finish({ ok: code === 0, code }));
  });
}

async function grabScreenToFile(target, mode) {
  if (mode === "screen") return captureWholeScreen(target); // 明确要整屏：别弹框选
  const plat = process.platform;
  if (plat === "darwin") {
    const r = await runShotCmd("/usr/sbin/screencapture", ["-x", "-i", "-t", "png", target], 120000);
    if (fs.existsSync(target)) return { ok: true };
    // 没有文件 = 用户按了 Esc，或系统没给屏幕录制权限（macOS 这时不落文件）。
    return { ok: false, canceled: true, error: r && r.error ? r.error : "canceled" };
  }
  if (plat === "linux") {
    const tools = [
      ["scrot", ["-s", "-o", target]],
      ["gnome-screenshot", ["-a", "-f", target]],
    ];
    for (const [cmd, args] of tools) {
      const r = await runShotCmd(cmd, args, 120000);
      if (fs.existsSync(target)) return { ok: true };
      if (!r || !r.error) break; // 工具在，但用户取消了 —— 不要再换一个再问一遍
    }
  }
  return captureWholeScreen(target);
}

async function captureWholeScreen(target) {
  try {
    // screen / desktopCapturer 只能在 app ready 之后取，所以在这里 require 而不是顶部
    // 解构 —— 顶部取会在冷启动时就把 main.js 拽进「ready 之前用 screen」的坑里。
    const { desktopCapturer, screen } = require("electron");
    const disp = screen.getPrimaryDisplay();
    const scale = disp.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: {
        width: Math.round(disp.size.width * scale),
        height: Math.round(disp.size.height * scale),
      },
    });
    if (!sources || !sources.length) return { ok: false, error: "no_screen_source" };
    const src = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[0];
    const png = src.thumbnail.toPNG();
    if (!png || !png.length) return { ok: false, error: "empty_capture" };
    fs.writeFileSync(target, png);
    return { ok: true, mode: "screen" };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// GP-M30 (§5.1 附件在发送前可预览): composer chips show a real thumbnail or
// kind/bytes from the staged file — read-only over the real bytes.
// 大图（>2MB）Host 侧只回 kind 不回 data_url —— chip 就只剩一个文件名。
// 截图动辄 4MB，那是常态不是边界，所以在这里现缩一张小图给缩略图用：
// 原文件不动，发的还是原图，只是 chip 上能看到内容。
function scaledPreviewDataUrl(p) {
  try {
    const img = nativeImage.createFromPath(String(p || ""));
    if (img.isEmpty()) return null;
    const size = img.getSize();
    const longest = Math.max(size.width, size.height) || 1;
    const k = Math.min(1, 320 / longest);
    const small = k < 1
      ? img.resize({
          width: Math.max(1, Math.round(size.width * k)),
          height: Math.max(1, Math.round(size.height * k)),
          quality: "good",
        })
      : img;
    const jpeg = small.toJPEG(72);
    if (!jpeg || !jpeg.length) return null;
    return "data:image/jpeg;base64," + jpeg.toString("base64");
  } catch (_) {
    return null;
  }
}

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const surface = ctx.surface;
  const app = ctx.app;

  ipcMain.handle("bitbot:attachments:pick", async (_e, payload) => {
    try {
      const win = BrowserWindow.getFocusedWindow() || ctx.getMainWindow();
      const r = await dialog.showOpenDialog(win, {
        title: "添加附件",
        properties: ["openFile", "multiSelections"],
      });
      if (r.canceled || !r.filePaths.length) {
        return { ok: false, canceled: true, paths: [] };
      }
      const existing = Number(payload && payload.existing) || 0;
      const staged = surface.stageAttachments(
        r.filePaths,
        ctx.activeSessionId() || "desktop",
        existing,
      );
      return staged;
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err), paths: [] };
    }
  });

  // GP-11: paste / drag-drop arrive as File objects; preload resolves the real
  // paths (webUtils.getPathForFile) and the SAME Host validator stages them —
  // one truth for count/size limits across pick, paste, and drop.
  ipcMain.handle("bitbot:attachments:stage", async (_e, payload) => {
    try {
      const paths = Array.isArray(payload && payload.paths) ? payload.paths : [];
      const existing = Number(payload && payload.existing) || 0;
      return surface.stageAttachments(
        paths,
        ctx.activeSessionId() || "desktop",
        existing,
      );
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err), paths: [] };
    }
  });

  ipcMain.handle("bitbot:screenshot:capture", async (_e, payload) => {
    const existing = Number(payload && payload.existing) || 0;
    const mode = payload && payload.mode === "screen" ? "screen" : "region";
    const tmp = path.join(app.getPath("temp"), SHOT_TMP_PREFIX + Date.now() + ".png");
    const win = BrowserWindow.getFocusedWindow() || ctx.getMainWindow();
    const wasVisible = !!(win && win.isVisible());
    try {
      // macOS 没给屏幕录制权限时，screencapture 不会报错 —— 它会安安静静地只拍到
      // 一张壁纸。那比失败更糟：用户以为截到了，发出去的是空桌面。所以先说清楚。
      // 「还没问过」（not-determined）不算拒绝：那一次抓屏本身就会弹系统授权框。
      if (process.platform === "darwin") {
        let status = "unknown";
        try { status = systemPreferences.getMediaAccessStatus("screen"); } catch (_) { status = "unknown"; }
        if (status === "denied" || status === "restricted") {
          return { ok: false, error: "screen_permission_denied", permission: status };
        }
      }
      // 先把自己藏起来：不藏的话，抓到的第一屏就是「正在截图的这个应用」。
      if (win && wasVisible) win.hide();
      await new Promise((r) => setTimeout(r, 220));
      let cap = { ok: false, error: "capture_failed" };
      try {
        cap = await grabScreenToFile(tmp, mode);
      } finally {
        if (win && wasVisible) {
          win.show();
          try { win.focus(); } catch (_) { /* noop */ }
        }
      }
      if (!cap || !cap.ok) {
        return {
          ok: false,
          canceled: !!(cap && cap.canceled),
          error: (cap && cap.error) || "capture_failed",
        };
      }
      let bytes = 0;
      try { bytes = fs.statSync(tmp).size; } catch (_) { bytes = 0; }
      if (!bytes) return { ok: false, error: "empty_capture" };
      const staged = surface.stageAttachments([tmp], ctx.activeSessionId() || "desktop", existing);
      return Object.assign({ shot_bytes: bytes, mode: (cap && cap.mode) || "region" }, staged);
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    } finally {
      // 临时帧不留：真正被引用的那份在 uploads 里，tmp 只是过路。
      try { fs.unlinkSync(tmp); } catch (_) { /* noop */ }
    }
  });

  ipcMain.handle("bitbot:attachments:preview", async (_e, payload) => {
    try {
      const r = surface.attachmentPreview(payload && payload.path);
      if (r && r.ok && r.kind === "image" && !r.data_url) {
        const thumb = scaledPreviewDataUrl(payload && payload.path);
        if (thumb) {
          return Object.assign({}, r, { data_url: thumb, residual: null, preview_scaled: true });
        }
      }
      return r;
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  });
}

module.exports = { register };
