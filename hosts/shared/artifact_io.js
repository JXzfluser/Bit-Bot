"use strict";

/**
 * 产物的读与导出 —— 桌面宿主与运行时服务共用。
 *
 * 为什么抽：`readArtifact` 在 main.js 里是一百多行的纯 fs 逻辑（越界检查、
 * 工位相对路径回退、mime 判定、大文件与二进制分流），服务端要用只能抄。
 * 抄完之后「桌面能打开的产物」和「手机能打开的产物」会按两次提交分叉。
 *
 * 这里不碰 Electron、不弹框：保存对话框留在桌面壳里，本模块只负责
 * 「按路径读出来」和「导到一个目录里」。
 */

const fs = require("fs");
const path = require("path");

const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".html": "text/html",
  ".htm": "text/html",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".csv": "text/csv",
  ".ics": "text/calendar",
  ".eml": "message/rfc822",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
};

function createArtifactIo(o) {
  const opts = o || {};
  const repoRoot = path.resolve(opts.repoRoot || ".");
  const dataRoot = path.resolve(opts.dataRoot || path.join(repoRoot, "data"));

  /** 成员写的是「相对自己工位」的路径，工位带随机后缀 ⇒ 只能在 data/workspaces 下按后缀找。 */
  function resolveWorkspaceArtifact(raw) {
    const rel = String(raw || "").replace(/\\/g, "/").replace(/^\.\//, "").trim();
    if (!rel || rel.startsWith("/") || rel.includes("..")) return null;
    const root = path.resolve(dataRoot, "workspaces");
    if (!fs.existsSync(root)) return null;
    const want = rel.split("/").filter(Boolean);
    const hits = [];
    const walk = (dir, depth) => {
      if (depth > 6 || hits.length > 40) return;
      let names = [];
      try {
        names = fs.readdirSync(dir, { withFileTypes: true });
      } catch (_) {
        return;
      }
      for (const ent of names) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full, depth + 1);
          continue;
        }
        const parts = full.split(path.sep);
        if (parts.length < want.length) continue;
        const tail = parts.slice(parts.length - want.length).join("/");
        if (tail !== want.join("/")) continue;
        try {
          hits.push({ full, mtime: fs.statSync(full).mtimeMs });
        } catch (_) {
          /* 读不到就跳过 */
        }
      }
    };
    walk(root, 0);
    if (!hits.length) return null;
    hits.sort((a, b) => b.mtime - a.mtime);
    return hits[0].full;
  }

  function readArtifact(artifactPath) {
    const raw = String(artifactPath || "").trim();
    if (!raw) return { ok: false, error: "empty path" };
    let resolved;
    try {
      resolved = path.resolve(raw);
    } catch (_) {
      return { ok: false, error: "invalid path" };
    }
    const roots = [repoRoot, dataRoot].filter(Boolean);
    const inside = roots.some((r) => resolved === r || resolved.startsWith(r + path.sep));
    if (!inside) return { ok: false, error: "path outside repo", pretend_read: false };
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      const found = resolveWorkspaceArtifact(raw);
      if (!found) return { ok: false, error: "missing file", pretend_read: false };
      resolved = found;
    }
    const ext = path.extname(resolved).toLowerCase();
    const mime = MIME_BY_EXT[ext] || null;

    // 未知扩展名：看着像文本才当文本预览，否则拒绝，不塞二进制进 UI。
    let textish = false;
    if (!mime) {
      const probe = fs.readFileSync(resolved);
      if (probe.length > 64 * 1024) {
        return { ok: false, error: "unsupported media type", path: resolved, pretend_read: false };
      }
      if (probe.subarray(0, 1024).includes(0)) {
        return { ok: false, error: "unsupported media type", path: resolved, pretend_read: false };
      }
      textish = true;
    }
    const buf = fs.readFileSync(resolved);
    if (buf.length > 8 * 1024 * 1024) {
      return {
        ok: false,
        error: "artifact too large for inline preview",
        path: resolved,
        bytes: buf.length,
        pretend_read: false,
      };
    }
    if (mime === "text/html") {
      return { ok: true, path: resolved, mime, bytes: buf.length, text: buf.toString("utf8"), pretend_read: false };
    }
    const asText =
      textish || (mime && (mime.startsWith("text/") || mime === "application/json" || mime === "message/rfc822"));
    if (asText) {
      return {
        ok: true,
        path: resolved,
        mime: mime || "text/plain",
        bytes: buf.length,
        text: buf.toString("utf8"),
        pretend_read: false,
      };
    }
    return {
      ok: true,
      path: resolved,
      mime,
      bytes: buf.length,
      data_url: "data:" + mime + ";base64," + buf.toString("base64"),
      pretend_read: false,
    };
  }

  /** 分享/导出：把渲染好的文本落到指定目录（桌面传下载目录，服务端传 data/downloads）。 */
  function exportText(filename, content, mime, dir) {
    const text = typeof content === "string" ? content : "";
    if (!text) return { ok: false, error: "empty content" };
    const safe =
      String(filename || "bitbot-share.txt")
        .replace(/[\\/:*?"<>|]+/g, "-")
        .replace(/^[-.]+/, "")
        .slice(0, 120) || "bitbot-share.txt";
    try {
      const targetDir = String(dir || "").trim() || path.join(dataRoot, "downloads");
      fs.mkdirSync(targetDir, { recursive: true });
      const target = path.join(targetDir, safe);
      fs.writeFileSync(target, text, "utf8");
      return { ok: true, saved_path: target, bytes: Buffer.byteLength(text, "utf8"), mime: String(mime || "") };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  return { resolveWorkspaceArtifact, readArtifact, exportText };
}

module.exports = { createArtifactIo, MIME_BY_EXT };
