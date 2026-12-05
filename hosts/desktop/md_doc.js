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

  window.MdDoc = {
    typeOf,
    canRender,
    render,
    splitFrontmatter,
    register(type, fn) {
      if (!type || typeof fn !== "function") return false;
      DOC_RENDERERS[String(type)] = fn;
      if (DOC_TYPES.indexOf(String(type)) < 0) DOC_TYPES.push(String(type));
      return true;
    },
  };
})();
