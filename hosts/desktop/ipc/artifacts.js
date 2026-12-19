"use strict";

/**
 * ipc/artifacts.js — 产物（Host artifact）读写 / 导出 / 外部打开、附件文本读取、
 * 富文本剪贴板与卡片贴图渲染 IPC 域。
 *
 * 第 159 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 * 依赖 ctx：ipcMain、app、repoRoot、dataRoot、getMainWindow()。
 */

const fs = require("fs");
const path = require("path");
const { BrowserWindow, clipboard, dialog, shell } = require("electron");
const { createArtifactIo } = require("../../shared/artifact_io");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const app = ctx.app;
  const REPO_ROOT = ctx.repoRoot;
  const DATA_ROOT = ctx.dataRoot;

  /* 产物读写住在共享层（hosts/shared/artifact_io.js）：桌面、运行时服务读的是
     同一份越界检查、同一份工位后缀回退、同一份 mime 判定。保存对话框留在壳里。 */
  const artifactIo = createArtifactIo({ repoRoot: REPO_ROOT, dataRoot: DATA_ROOT });
  const resolveWorkspaceArtifact = artifactIo.resolveWorkspaceArtifact;

  /** CHARTER Delivery: read Host artifact under repo for inline Desktop preview. */
  ipcMain.handle("bitbot:readArtifact", async (_event, artifactPath) => artifactIo.readArtifact(artifactPath));

  ipcMain.handle("bitbot:exportText", async (_event, filename, content, mime) =>
    artifactIo.exportText(filename, content, mime, String(process.env.BITBOT_SAVE_ARTIFACT_DIR || "").trim() || app.getPath("downloads")),
  );

  /** GP-91: Save file… — copy a repo artifact to a user-chosen path. */
  ipcMain.handle("bitbot:saveArtifact", async (_event, artifactPath) => {
    const raw = String(artifactPath || "").trim();
    if (!raw) return { ok: false, error: "empty path" };
    let resolved;
    try {
      resolved = path.resolve(raw);
    } catch {
      return { ok: false, error: "invalid path" };
    }
    const roots = [path.resolve(REPO_ROOT), path.resolve(DATA_ROOT)].filter(Boolean);
    const inside = roots.some((r) => resolved === r || resolved.startsWith(r + path.sep));
    if (!inside) {
      return { ok: false, error: "path outside repo", pretend_saved: false };
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return { ok: false, error: "missing file", pretend_saved: false };
    }
    try {
      // Headless smoke override: real copy to a fixed dir (no modal dialog).
      const dirOverride = String(process.env.BITBOT_SAVE_ARTIFACT_DIR || "").trim();
      if (dirOverride) {
        fs.mkdirSync(dirOverride, { recursive: true });
        const dest = path.join(dirOverride, path.basename(resolved));
        fs.copyFileSync(resolved, dest);
        return {
          ok: true,
          saved_path: dest,
          bytes: fs.statSync(resolved).size,
          headless: true,
          pretend_saved: false,
        };
      }
      const win = BrowserWindow.getFocusedWindow() || ctx.getMainWindow();
      const opts = {
        defaultPath: path.basename(resolved),
        properties: ["openFile", "createDirectory"],
      };
      const res = win
        ? await dialog.showSaveDialog(win, opts)
        : await dialog.showSaveDialog(opts);
      if (res.canceled || !res.filePath) {
        return { ok: false, canceled: true, pretend_saved: false };
      }
      fs.copyFileSync(resolved, res.filePath);
      return {
        ok: true,
        saved_path: res.filePath,
        bytes: fs.statSync(resolved).size,
        pretend_saved: false,
      };
    } catch (err) {
      return {
        ok: false,
        error: String(err && err.message ? err.message : err),
        pretend_saved: false,
      };
    }
  });

  /* 富文本剪贴板：公众号编辑器要的是**带样式的正文**，navigator.clipboard.write
     在非用户手势（自动化/CDP）下会被拒（Write permission denied）。
     Electron 主进程的 clipboard.write 两种格式一起给，不受渲染端权限影响：
     粘进富文本用 html，粘进纯文本用 text。 */
  ipcMain.handle("bitbot:clipboard-write-rich", async (_event, payload) => {
    const p = payload && typeof payload === "object" ? payload : {};
    const html = String(p.html || "");
    const text = String(p.text || "");
    if (!html && !text) return { ok: false, error: "nothing_to_copy" };
    try {
      clipboard.write(text ? { text, html } : { html });
      return { ok: true, html: html.length, text: text.length };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  /** CHARTER Delivery: open Host attachment with OS handler (pptx/ics/eml/…). */
  ipcMain.handle("bitbot:openArtifact", async (_event, artifactPath) => {
    const raw = String(artifactPath || "").trim();
    if (!raw) return { ok: false, error: "empty path", pretend_open: false };
    let resolved;
    try {
      resolved = path.resolve(raw);
    } catch {
      return { ok: false, error: "invalid path", pretend_open: false };
    }
    const roots = [path.resolve(REPO_ROOT), path.resolve(DATA_ROOT)].filter(Boolean);
    const inside = roots.some((r) => resolved === r || resolved.startsWith(r + path.sep));
    if (!inside) {
      return { ok: false, error: "path outside repo", pretend_open: false };
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      const found = resolveWorkspaceArtifact(raw);
      if (!found) return { ok: false, error: "missing file", pretend_open: false };
      resolved = found;
    }
    const err = await shell.openPath(resolved);
    if (err) {
      return {
        ok: false,
        error: err,
        path: resolved,
        pretend_open: false,
      };
    }
    return {
      ok: true,
      path: resolved,
      bytes: fs.statSync(resolved).size,
      pretend_open: false,
    };
  });

  /** G-31 follow-up: let the renderer read a staged attachment's text so a team can
      be extracted from a local tutorial/article file without an LLM key. Hard limits:
      regular file only, ≤ 512KB, utf8. Paths are user-staged attachment paths (already
      validated by attachments.stagePaths), never arbitrary filesystem reads. */
  ipcMain.handle("bitbot:file:readText", async (_e, opts) => {
    const p = String((opts && opts.path) || "").trim();
    if (!p) return { ok: false, error: "empty_path" };
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) return { ok: false, error: "not_a_file" };
      if (st.size > 512 * 1024) return { ok: false, error: "too_large", size: st.size };
      const text = fs.readFileSync(p, "utf8");
      return { ok: true, text, bytes: Buffer.byteLength(text, "utf8") };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  });

  /* 公众号贴图：模板渲染成 PNG。
   * 走离屏 BrowserWindow 而不是 node-canvas —— 中文换行、字距、字体回退都由
   * 浏览器排版决定，和界面上看到的一致；换台机器也不会因为缺字体跑版。 */
  ipcMain.handle("bitbot:card:render", async (_e, payload) => {
    let renderer = null;
    try { renderer = require("../../shared/wx_card_render"); } catch (_) {
      renderer = null;
    }
    if (!renderer) return { ok: false, error: "card_renderer_missing" };
    const spec = payload && payload.spec ? payload.spec : payload || {};
    const rawName = String((payload && payload.name) || "").trim();
    const safe = rawName
      ? rawName.replace(/[^\w\u4e00-\u9fff-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60)
      : "";
    const dir = path.join(DATA_ROOT, "wechat-mp", "cards");
    const kind = String((spec && spec.kind) || "cover");
    const file = path.join(dir, (safe || kind + "-" + Date.now()) + ".png");
    return renderer.renderCardToFile(spec, file);
  });
}

module.exports = { register };
