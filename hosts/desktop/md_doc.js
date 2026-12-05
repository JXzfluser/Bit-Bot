/* md_doc.js —— 产物文档的唯一渲染入口。
 *
 * 为什么要有这个文件：
 * 以前每个地方各写一套「把 md 变成能看的东西」：聊天里一套（marked +
 * DOMPurify）、灯箱里又手写一套（parse 标题/表格/列表），画布和导出再来
 * 一套。同一份文件在三个地方长得不一样，换一种格式要在三处各改一遍 ——
 * 那是堆功能，不是产品结构。
 *
 * 这里只做一件事：**一种输入类型 → 一个渲染器**，渲染器注册在
 * DOC_RENDERERS 里，调用方永远只调 MdDoc.render(type, text)。
 * markdown 复用项目已 vendor 的 marked + DOMPurify，不再手写解析器。
 *
 * 对外暴露：
 *   MdDoc.render(type, text) -> { kind, meta, outline, html }
 *   MdDoc.register(type, fn)     新类型只加一条注册，调用点不改
 *   MdDoc.typeOf(path, mime)     文件 → 类型判定（唯一口径）
 *   MdDoc.canRender(type)        能不能在应用内预览
 *
 * 规范见 docs/design/artifacts.md（产物契约 v1）。
 */
(function () {
  "use strict";

  const DOC_TYPES = ["markdown", "text", "json", "csv"];

  function typeOf(path, mime) {
    const m = String(mime || "").toLowerCase();
    const p = String(path || "").toLowerCase();
    if (/^image\//.test(m)) return "image";
    if (/^video\//.test(m)) return "video";
    if (/^audio\//.test(m)) return "audio";
    if (/pdf/.test(m) || /\.pdf$/.test(p)) return "pdf";
    if (/markdown/.test(m) || /\.(md|markdown)$/.test(p)) return "markdown";
    if (/json/.test(m) || /\.json$/.test(p)) return "json";
    if (/csv/.test(m) || /\.csv$/.test(p)) return "csv";
    if (/yaml|yml/.test(m) || /\.ya?ml$/.test(p)) return "text";
    if (/^text\//.test(m) || /\.(txt|log)$/.test(p)) return "text";
    return "binary";
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  /* ---------- frontmatter ---------- */
  /* 产物契约要求文档开头带 --- 元信息；旧文件没有也照常打开，不当错误。 */
  function splitFrontmatter(text) {
    const src = String(text || "").replace(/\r\n?/g, "\n");
    if (!/^---\n/.test(src)) return { meta: {}, body: src };
    const end = src.indexOf("\n---", 4);
    if (end < 0) return { meta: {}, body: src };
    const meta = {};
    for (const line of src.slice(4, end).split("\n")) {
      const i = line.indexOf(":");
      if (i <= 0) continue;
      const k = line.slice(0, i).trim();
      if (!k) continue;
      let v = line.slice(i + 1).trim();
      if (/^\[.*\]$/.test(v)) {
        v = v.slice(1, -1).split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
      }
      meta[k] = v;
    }
    return { meta, body: src.slice(end + 4).replace(/^\n+/, "") };
  }

  /* ---------- markdown ---------- */
  /* 优先用 vendor 的 marked；没有（例如纯 node 里跑）才退回这份极简解析，
     保证「能读到内容」而不是「打不开」。两份都输出同样的结构。 */
  function fallbackMarkdown(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let list = null, table = null, quote = null;
    const close = () => {
      if (list) { out.push("</" + list + ">"); list = null; }
      if (table) { out.push("</tbody></table>"); table = null; }
      if (quote) { out.push("</blockquote>"); quote = null; }
    };
    const inline = (s) => escapeHtml(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    const cells = (l) => l.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim());
    const isSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/\s+$/, "");
      if (!line.trim()) { close(); continue; }
      if (/^\s*\|.*\|\s*$/.test(line)) {
        const row = cells(line);
        if (!table) {
          close();
          out.push("<table><thead><tr>");
          row.forEach((c) => out.push("<th>" + inline(c) + "</th>"));
          out.push("</tr></thead><tbody>");
          table = true;
          if (isSep(lines[i + 1] || "")) i += 1;
          continue;
        }
        out.push("<tr>");
        row.forEach((c) => out.push("<td>" + inline(c) + "</td>"));
        out.push("</tr>");
        continue;
      }
      if (table) { out.push("</tbody></table>"); table = null; }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        close();
        out.push("<h" + h[1].length + ">" + inline(h[2]) + "</h" + h[1].length + ">");
        continue;
      }
      const q = /^\s*>\s?(.*)$/.exec(line);
      if (q) {
        if (!quote) { close(); out.push("<blockquote>"); quote = true; }
        out.push("<p>" + inline(q[1]) + "</p>");
        continue;
      }
      if (quote) { out.push("</blockquote>"); quote = null; }
      const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
      if (ul) {
        if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; }
        out.push("<li>" + inline(ul[1]) + "</li>");
        continue;
      }
      const ol = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
      if (ol) {
        if (list !== "ol") {
          close();
          const n = Number(ol[1]);
          out.push(n > 1 ? '<ol start="' + n + '">' : "<ol>");
          list = "ol";
        }
        out.push("<li>" + inline(ol[2]) + "</li>");
        continue;
      }
      if (list) { out.push("</" + list + ">"); list = null; }
      out.push("<p>" + inline(line) + "</p>");
    }
    close();
    return out.join("");
  }

  /* 目录：只认 H2/H3，给每个标题一个稳定锚点（原始中文标题 → slug）。
     返回的 id 写回 DOM，TOC 与正文用同一个 id，不会对不上。 */
  function attachOutline(container) {
    const outline = [];
    const used = new Set();
    const heads = container.querySelectorAll("h2, h3");
    let i = 0;
    heads.forEach((h) => {
      const text = (h.textContent || "").trim();
      if (!text) return;
      let base = text.toLowerCase().replace(/[^\w\u4e00-\u9fa5]+/g, "-").replace(/^-+|-+$/g, "") || "sec-" + i;
      let id = base, n = 2;
      while (used.has(id)) id = base + "-" + n++;
      used.add(id);
      h.id = id;
      outline.push({ level: h.tagName === "H3" ? 3 : 2, text, id });
      i += 1;
    });
    return outline;
  }

  function sanitizeOptions() {
    return {
      ADD_ATTR: ["id", "rel"],
      FORBID_TAGS: ["img", "iframe", "object", "embed", "style", "link", "meta", "form"],
    };
  }

  function renderMarkdown(text) {
    const box = document.createElement("div");
    const raw = String(text || "");
    if (window.marked && typeof window.marked.parse === "function") {
      let html = window.marked.parse(raw, { gfm: true, breaks: false });
      if (window.DOMPurify && typeof window.DOMPurify.sanitize === "function") {
        // 产物正文来自模型，等同于不可信输入：先 sanitize 再进 DOM。
        html = window.DOMPurify.sanitize(html, sanitizeOptions());
      }
      box.innerHTML = html;
    } else {
      box.innerHTML = fallbackMarkdown(raw);
    }
    box.querySelectorAll("a").forEach((a) => {
      a.removeAttribute("target");
      a.setAttribute("rel", "noopener noreferrer");
    });
    const outline = attachOutline(box);
    return { html: box.innerHTML, outline };
  }

  function renderPlain(text) {
    return { html: '<pre class="doc-pre">' + escapeHtml(text) + "</pre>", outline: [] };
  }

  function renderJson(text) {
    try {
      const pretty = JSON.stringify(JSON.parse(String(text || "")), null, 2);
      return { html: '<pre class="doc-pre doc-code">' + escapeHtml(pretty) + "</pre>", outline: [] };
    } catch (_) {
      return renderPlain(text);
    }
  }

  const DOC_RENDERERS = {
    markdown: renderMarkdown,
    text: renderPlain,
    csv: renderPlain,
    json: renderJson,
  };

  function render(type, text) {
    const t = DOC_RENDERERS[String(type || "")] ? String(type) : "markdown";
    const head = t === "markdown" ? splitFrontmatter(text) : { meta: {}, body: String(text || "") };
    const res = (DOC_RENDERERS[t] || renderPlain)(head.body);
    return { kind: t, meta: head.meta || {}, outline: res.outline || [], html: res.html };
  }

  function canRender(type) {
    return DOC_TYPES.indexOf(String(type || "")) >= 0;
  }

  /* ---------- 导出的独立 HTML ----------
   * 分享/导出把文档发给别人时，对方没有应用里的 CSS 变量 ⇒ 必须自带样式。
   * 但「自带样式」不等于「另写一套版式」：这里只内联一次阅读面（同一字阶、
   * 同一表格与引用的处理），版式仍以 .doc 视图为准，改字阶先改这里与
   * ui_components.css 的 .doc-body（两处，写进 docs/design/artifacts.md）。 */
  const DOC_CSS = [
    ":root{--ink:#1b1b1f;--muted:#6b6b76;--line:#e6e6ea;--fill:#f2f2f5;--code:#f5f5f7;--accent:#2f6bff}",
    "*{box-sizing:border-box}",
    "body{margin:0;background:#f6f6f7;color:var(--ink);font:14px/1.72 -apple-system,BlinkMacSystemFont,'PingFang SC','Segoe UI',Roboto,sans-serif}",
    ".wrap{max-width:760px;margin:0 auto;padding:40px 24px 80px}",
    ".paper{background:#fff;border:1px solid var(--line);border-radius:14px;padding:34px 40px 44px}",
    ".doc-title{margin:0 0 10px;font-size:24px;font-weight:650;letter-spacing:-.01em}",
    ".doc-metas{display:flex;flex-wrap:wrap;gap:6px;padding-bottom:14px;border-bottom:1px solid var(--line)}",
    ".doc-chip{font-size:11.5px;line-height:1.5;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:1px 9px}",
    ".doc-body{margin-top:16px}",
    ".doc-body h1{font-size:22px;font-weight:650;margin:20px 0 10px}",
    ".doc-body h2{font-size:17px;font-weight:650;margin:26px 0 8px}",
    ".doc-body h3{font-size:14.5px;font-weight:650;margin:20px 0 6px}",
    ".doc-body p{margin:9px 0}",
    ".doc-body ul,.doc-body ol{margin:6px 0 12px;padding-left:22px}",
    ".doc-body li{margin:3px 0}",
    ".doc-body code{padding:1px 5px;border-radius:5px;background:var(--fill);font-size:12.5px}",
    ".doc-body pre{margin:10px 0;padding:12px 14px;border-radius:10px;background:var(--code);overflow:auto}",
    ".doc-body pre code{background:transparent;padding:0}",
    ".doc-body blockquote{margin:10px 0;padding:4px 14px;color:var(--muted);border-left:2px solid rgba(47,107,255,.5)}",
    ".doc-body table{width:100%;margin:12px 0 16px;border-collapse:collapse;font-size:13px;display:block;overflow-x:auto}",
    ".doc-body th,.doc-body td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;white-space:nowrap}",
    ".doc-body th{font-weight:600;color:var(--muted)}",
    ".doc-body a{color:var(--accent)}",
    ".doc-body hr{margin:18px 0;border:0;border-top:1px solid var(--line)}",
    ".doc-pre{white-space:pre-wrap;word-break:break-word;font-size:12.5px;line-height:1.6}",
    "@media (max-width:640px){.wrap{padding:16px 12px 40px}.paper{padding:20px 18px 28px;border-radius:10px}}",
  ].join("\n");

  /* markdown → 可独立打开的 HTML（分享、导出走这一条，不再另写一套版式）。 */
  function toStandaloneHtml(text, opts) {
    const o = opts || {};
    const type = typeOf(o.path || "doc.md", o.mime || "text/markdown");
    const doc = render(type, text);
    const meta = doc.meta || {};
    const title = String(o.title || meta.title || "文档").trim();
    const chips = [];
    if (meta.status) chips.push(String(meta.status));
    if (meta.version) chips.push("v" + String(meta.version));
    if (meta.room) chips.push(String(meta.room));
    if (meta.updated) chips.push(String(meta.updated).replace("T", " ").replace(/\.\d+Z$|Z$/, "").slice(0, 16));
    const hasH1 = /<h1[\s>]/i.test(doc.html || "");
    const head =
      (hasH1 ? "" : '<h1 class="doc-title">' + escapeHtml(title) + "</h1>") +
      (chips.length
        ? '<div class="doc-metas">' +
          chips.map((c) => '<span class="doc-chip">' + escapeHtml(c) + "</span>").join("") +
          "</div>"
        : "");
    return (
      '<!DOCTYPE html><html lang="' + (o.lang || "zh-CN") + '"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      "<title>" + escapeHtml(title) + "</title><style>" + DOC_CSS + "</style></head>" +
      '<body><div class="wrap"><article class="paper"><header>' + head + "</header>" +
      '<div class="doc-body">' + (doc.html || "") + "</div></article></div></body></html>"
    );
  }

  window.MdDoc = {
    typeOf,
    canRender,
    render,
    toStandaloneHtml,
    DOC_CSS,
    splitFrontmatter,
    register(type, fn) {
      if (!type || typeof fn !== "function") return false;
      DOC_RENDERERS[String(type)] = fn;
      if (DOC_TYPES.indexOf(String(type)) < 0) DOC_TYPES.push(String(type));
      return true;
    },
  };
})();
