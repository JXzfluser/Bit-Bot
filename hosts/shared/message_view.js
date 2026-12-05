"use strict";

/**
 * message_view.js — 一份 Markdown 渲染，两个工作面共用。
 *
 * 为什么要有这个文件：
 *   PC 对话面用 vendored marked + DOMPurify（`index.html` 里的 renderMarkdownBody），
 *   手机 `/m` 另手写了一套 renderRich。两套一旦分头修，就会出现「桌面表格对了、
 *   手机还是竖线」这种漂移（之前代码块、折行、表格各修过不同的一边）。
 *   这里先把「一段模型输出 → DOM」收成同一个实现，手机先接上；桌面侧下一次动
 *   渲染时再切过来，不一次性翻掉已经验收过的桌面排版。
 *
 * 安全口径（比「marked + sanitizer」更窄的一层）：
 *   - 全程只用 createElement / createTextNode 建节点，**不拼 HTML 字符串**，
 *     所以模型输出里的 `<script>`、`<img onerror>` 永远只是文本；
 *   - 链接只认 http(s)，其余（javascript:、data:、相对路径）退化成文字；
 *     外链带 rel="noopener noreferrer" target="_blank"；
 *   - 图片语法不渲染成 <img>（会触发渲染进程去拉远端），保留成文字。
 *
 * 测试口径：renderInto(container, text, doc) 的 doc 可注入，`prove_message_view.js`
 *   用一个最小 DOM 假件在 Node 里断言结构，不需要真浏览器。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BitBotMessageView = api;
})(typeof self !== "undefined" ? self : this, function () {
  function createRenderer(doc) {
    function node(tag, cls) {
      var n = doc.createElement(tag);
      if (cls) n.className = cls;
      return n;
    }

    /* 行内：**粗体**、`代码`、[文字](http…)。
       用 split 的捕获组保证「不匹配的部分」原样走文本节点，不会被当标签。 */
    function inline(parent, text) {
      var parts = String(text == null ? "" : text).split(
        /(\*\*[^*\n]+\*\*|`[^`\n]+`|!?\[[^\]\n]+\]\([^)\s]*\))/g,
      );
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        if (!p) continue;
        if (p.slice(0, 2) === "**" && p.slice(-2) === "**" && p.length > 4) {
          var b = node("strong");
          b.appendChild(doc.createTextNode(p.slice(2, -2)));
          parent.appendChild(b);
          continue;
        }
        if (p.charAt(0) === "`" && p.slice(-1) === "`" && p.length > 2) {
          var c = node("code");
          c.appendChild(doc.createTextNode(p.slice(1, -1)));
          parent.appendChild(c);
          continue;
        }
        var img = p.match(/^!\[([^\]\n]+)\]\(([^)\s]*)\)$/);
        if (img) {
          /* 图片语法不建 <img>（渲染进程会去拉远端）。留「说明：地址」给人看。 */
          parent.appendChild(doc.createTextNode(img[1] + "：" + img[2]));
          continue;
        }
        var m = p.match(/^\[([^\]\n]+)\]\(([^)\s]*)\)$/);
        if (m) {
          var href = String(m[2] || "");
          /* 只认 http(s)：javascript:/data:/相对路径一律退化成文字，不给点。 */
          if (/^https?:\/\/[^\s]+$/i.test(href)) {
            var a = node("a");
            a.setAttribute("href", href);
            a.setAttribute("target", "_blank");
            a.setAttribute("rel", "noopener noreferrer");
            a.appendChild(doc.createTextNode(m[1]));
            parent.appendChild(a);
          } else {
            parent.appendChild(doc.createTextNode(p));
          }
          continue;
        }
        parent.appendChild(doc.createTextNode(p));
      }
    }

    function renderInto(container, text) {
      var lines = String(text == null ? "" : text).split(/\r?\n/);
      var stack = [];
      var inCode = false;
      var codeBuf = [];
      var codeLang = "";

      function flushList() {
        stack = [];
      }
      function closeDeeper(indent) {
        while (stack.length && stack[stack.length - 1].indent > indent) stack.pop();
      }
      function addItem(indent, tag, body) {
        closeDeeper(indent);
        var top = stack[stack.length - 1];
        if (!top || top.indent < indent) {
          var host = top ? top.lastLi || top.el : container;
          var child = node(tag);
          child.className = "md-list";
          host.appendChild(child);
          stack.push({ indent: indent, tag: tag, el: child, lastLi: null });
        } else if (top.tag !== tag) {
          /* 同一层从无序切到有序：另起一个列表，不混在 <ul> 里 */
          stack.pop();
          var parent = stack.length ? stack[stack.length - 1].lastLi : container;
          var fresh = node(tag);
          fresh.className = "md-list";
          (parent || container).appendChild(fresh);
          stack.push({ indent: indent, tag: tag, el: fresh, lastLi: null });
        }
        var cur = stack[stack.length - 1];
        var li = node("li");
        inline(li, body);
        cur.el.appendChild(li);
        cur.lastLi = li;
      }

      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];

        if (/^\s*```/.test(line)) {
          if (inCode) {
            var pre = node("pre");
            if (codeLang) pre.setAttribute("data-lang", codeLang);
            pre.appendChild(doc.createTextNode(codeBuf.join("\n")));
            container.appendChild(pre);
            inCode = false;
            codeBuf = [];
            codeLang = "";
          } else {
            flushList();
            inCode = true;
            codeLang = String(line.trim().replace(/^```+/, "")).slice(0, 16);
          }
          continue;
        }
        if (inCode) {
          codeBuf.push(line);
          continue;
        }
        if (!line.trim()) {
          flushList();
          continue;
        }

        var h = line.match(/^(#{1,6})\s+(.*)$/);
        if (h) {
          flushList();
          var hd = node("div", "md-h md-h" + h[1].length);
          inline(hd, h[2]);
          container.appendChild(hd);
          continue;
        }
        if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
          flushList();
          container.appendChild(node("div", "md-hr"));
          continue;
        }
        if (/^>\s?/.test(line)) {
          flushList();
          var q = node("div", "md-q");
          inline(q, line.replace(/^>\s?/, ""));
          container.appendChild(q);
          continue;
        }

        /* 表格：本行有 | 且下一行是 |---| 分隔 ⇒ 表头 + 数据行，横向可滚 */
        if (line.indexOf("|") >= 0 && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
          flushList();
          var wrap = node("div", "md-tablewrap");
          var table = node("table", "md-table");
          var headRow = line.replace(/^\s*\||\|\s*$/g, "").split("|");
          var thead = node("thead");
          var trh = node("tr");
          headRow.forEach(function (cell) {
            var th = node("th");
            inline(th, cell.trim());
            trh.appendChild(th);
          });
          thead.appendChild(trh);
          table.appendChild(thead);
          var tbody = node("tbody");
          var j = i + 2;
          while (j < lines.length && lines[j].indexOf("|") >= 0 && lines[j].trim()) {
            var row = lines[j].replace(/^\s*\||\|\s*$/g, "").split("|");
            var tr = node("tr");
            row.forEach(function (cell) {
              var td = node("td");
              inline(td, cell.trim());
              tr.appendChild(td);
            });
            tbody.appendChild(tr);
            j++;
          }
          table.appendChild(tbody);
          wrap.appendChild(table);
          container.appendChild(wrap);
          i = j - 1;
          continue;
        }

        var ul = line.match(/^(\s*)[-*·]\s+(.*)$/);
        var ol = line.match(/^(\s*)\d+[.)、]\s+(.*)$/);
        if (ul || ol) {
          var indent = ((ul || ol)[1] || "").replace(/\t/g, "  ").length;
          addItem(indent, ul ? "ul" : "ol", ul ? ul[2] : ol[2]);
          continue;
        }

        flushList();
        var pe = node("div", "md-p");
        inline(pe, line);
        container.appendChild(pe);
      }

      flushList();
      if (inCode && codeBuf.length) {
        var tail = node("pre");
        if (codeLang) tail.setAttribute("data-lang", codeLang);
        tail.appendChild(doc.createTextNode(codeBuf.join("\n")));
        container.appendChild(tail);
      }
      return container;
    }

    return { renderInto: renderInto, inline: inline };
  }

  var defaultRenderer = null;
  return {
    createRenderer: createRenderer,
    renderInto: function (container, text, doc) {
      var d = doc || (typeof document !== "undefined" ? document : null);
      if (!d) throw new Error("message_view: 没有可用的 document");
      if (doc) return createRenderer(d).renderInto(container, text);
      if (!defaultRenderer) defaultRenderer = createRenderer(d);
      return defaultRenderer.renderInto(container, text);
    },
  };
});
