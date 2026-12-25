"use strict";

/**
 * message_view.js — 一份 Markdown 渲染，两个工作面共用。
 *
 * 为什么要有这个文件：
 *   PC 对话面原来用 vendored marked + DOMPurify（`index.html` 的 renderMarkdownBody），
 *   手机 `/m` 另手写一套 renderRich。两套一旦分头修，就会出现「桌面表格对了、
 *   手机还是竖线」这种漂移（代码块、折行、表格各修过不同的一边）。
 *   现在桌面与手机都走这里，输出同一套 DOM。
 *
 * 输出契约（两个页面都按这个写 CSS）：
 *   <p class="md-p">、<h1..6 class="md-h md-hN">、<ul|ol class="md-list">、
 *   <div class="md-tablewrap"><table class="md-table">、<blockquote class="md-q">、
 *   <hr class="md-hr">、<div class="md-codewrap"><pre data-lang><code class="language-x">。
 *   语义标签（p/ul/pre）+ class 同时给：桌面原有 `.msg-body p` 那套样式继续生效，
 *   手机用 `.md-*` 控制细节。
 *
 * 安全口径（比「marked + sanitizer」更窄的一层）：
 *   - 全程只用 createElement / createTextNode 建节点，**不拼 HTML 字符串**，
 *     所以模型输出里的 `<script>`、`<img onerror>` 永远只是文本；
 *   - 链接只认 http(s)（也认 mailto），其余（javascript:、data:、相对路径）退化成文字；
 *   - 图片语法不渲染成 <img>（会触发渲染进程去拉远端），合法 http(s) 地址降级成外链卡片（.md-extimg），其余保留文本；
 *   - 围栏/行内代码里的字符原样保留，不再解析。
 *
 * 测试口径：renderInto(container, text, doc) 的 doc 可注入，`prove_message_view.js`
 *   用一个最小 DOM 假件在 Node 里断言结构，不需要真浏览器。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BitBotMessageView = api;
})(typeof self !== "undefined" ? self : this, function () {
  function createRenderer(doc, opts) {
    var o = opts || {};
    /* breaks: 单个换行是否变成 <br>（聊天场景默认是）。 */
    var breaks = o.breaks !== false;

    function node(tag, cls) {
      var n = doc.createElement(tag);
      if (cls) n.className = cls;
      return n;
    }

    /* 行内：**粗体**、*斜体*、~~删除~~、`代码`、[文字](url)、裸 http 链接。
       split 的捕获组保证不匹配的部分永远走文本节点，不会被当标签。 */
    var INLINE_RE =
      /(\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|`[^`\n]+`|!?\[[^\]\n]+\]\([^)\s]*\)|https?:\/\/[^\s<>"'，。；：！？、（）【】「」『』]+)/g;

    function safeHref(href) {
      return /^(?:https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(href);
    }
    function anchor(href, label) {
      var a = node("a");
      a.setAttribute("href", href);
      a.setAttribute("rel", "noopener noreferrer");
      a.appendChild(doc.createTextNode(label));
      return a;
    }

    function inline(parent, text) {
      var parts = String(text == null ? "" : text).split(INLINE_RE);
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        if (!p) continue;
        if (p.slice(0, 2) === "**" && p.slice(-2) === "**" && p.length > 4) {
          var b = node("strong");
          b.appendChild(doc.createTextNode(p.slice(2, -2)));
          parent.appendChild(b);
          continue;
        }
        if (p.slice(0, 2) === "~~" && p.slice(-2) === "~~" && p.length > 4) {
          var del = node("del");
          del.appendChild(doc.createTextNode(p.slice(2, -2)));
          parent.appendChild(del);
          continue;
        }
        if (p.charAt(0) === "*" && p.slice(-1) === "*" && p.length > 2) {
          var em = node("em");
          em.appendChild(doc.createTextNode(p.slice(1, -1)));
          parent.appendChild(em);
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
          /* 第 296 轮：Markdown 图片仍不生成 <img>（不触发远端拉取 / 不泄露访问行为），
             但把「说明：地址」的裸文本升级成安全的外链卡片：alt + 站点 + 点击交给 Host 用系统浏览器打开。 */
          var imgSrc = String(img[2] || "");
          if (safeHref(imgSrc)) {
            var card = node("a", "md-extimg");
            card.setAttribute("href", imgSrc);
            card.setAttribute("rel", "noopener noreferrer");
            var ic = node("span", "md-extimg-ic");
            ic.setAttribute("aria-hidden", "true");
            card.appendChild(ic);
            card.appendChild(node("span", "md-extimg-alt")).appendChild(doc.createTextNode(img[1]));
            var host = "";
            try {
              host = imgSrc.replace(/^https?:\/\//i, "").split(/[/?#]/)[0] || "";
            } catch (_) { host = ""; }
            if (host) card.appendChild(node("span", "md-extimg-host")).appendChild(doc.createTextNode(host));
            parent.appendChild(card);
          } else {
            parent.appendChild(doc.createTextNode(img[1] + "：" + img[2]));
          }
          continue;
        }
        var m = p.match(/^\[([^\]\n]+)\]\(([^)\s]*)\)$/);
        if (m) {
          var href = String(m[2] || "");
          if (safeHref(href)) parent.appendChild(anchor(href, m[1]));
          else parent.appendChild(doc.createTextNode(p));
          continue;
        }
        if (/^https?:\/\//i.test(p)) {
          /* 裸链接：结尾标点别吃进去 */
          var bare = p.replace(/[.,;:!?)\]，。；：！？、）】」』"']+$/, "");
          parent.appendChild(anchor(bare, bare));
          if (bare.length !== p.length) parent.appendChild(doc.createTextNode(p.slice(bare.length)));
          continue;
        }
        parent.appendChild(doc.createTextNode(p));
      }
    }

    function codeblock(code, lang) {
      var wrap = node("div", "md-codewrap");
      var pre = node("pre");
      if (lang) pre.setAttribute("data-lang", lang);
      var codeEl = node("code", lang ? "language-" + lang : "");
      codeEl.appendChild(doc.createTextNode(code));
      pre.appendChild(codeEl);
      wrap.appendChild(pre);
      return wrap;
    }

    function renderInto(container, text) {
      var lines = String(text == null ? "" : text).split(/\r?\n/);
      var stack = [];
      var inCode = false;
      var codeBuf = [];
      var codeLang = "";
      var para = null;

      function flushList() {
        stack = [];
      }
      function flushPara() {
        if (para) {
          container.appendChild(para);
          para = null;
        }
      }
      function addParaLine(line) {
        if (!para) {
          para = node("p", "md-p");
        } else if (breaks) {
          para.appendChild(node("br"));
        } else {
          flushPara();
          para = node("p", "md-p");
        }
        inline(para, line);
      }
      function closeDeeper(indent) {
        while (stack.length && stack[stack.length - 1].indent > indent) stack.pop();
      }
      function addItem(indent, tag, body) {
        closeDeeper(indent);
        var top = stack[stack.length - 1];
        if (!top || top.indent < indent) {
          var host = top ? top.lastLi || top.el : container;
          var child = node(tag, "md-list");
          host.appendChild(child);
          stack.push({ indent: indent, tag: tag, el: child, lastLi: null });
        } else if (top.tag !== tag) {
          stack.pop();
          var parent = stack.length ? stack[stack.length - 1].lastLi : container;
          var fresh = node(tag, "md-list");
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

        if (/^\s*(```|~~~)/.test(line)) {
          if (inCode) {
            container.appendChild(codeblock(codeBuf.join("\n"), codeLang));
            inCode = false;
            codeBuf = [];
            codeLang = "";
          } else {
            flushPara();
            flushList();
            inCode = true;
            codeLang = String(line.trim().replace(/^(```+|~~~+)/, "")).trim().slice(0, 16);
          }
          continue;
        }
        if (inCode) {
          codeBuf.push(line);
          continue;
        }
        if (!line.trim()) {
          flushPara();
          flushList();
          continue;
        }

        var h = line.match(/^(#{1,6})\s+(.*)$/);
        if (h) {
          flushPara();
          flushList();
          var hd = node("h" + h[1].length, "md-h md-h" + h[1].length);
          inline(hd, h[2]);
          container.appendChild(hd);
          continue;
        }
        if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
          flushPara();
          flushList();
          container.appendChild(node("hr", "md-hr"));
          continue;
        }
        if (/^>\s?/.test(line)) {
          flushPara();
          flushList();
          var q = node("blockquote", "md-q");
          inline(q, line.replace(/^>\s?/, ""));
          container.appendChild(q);
          continue;
        }

        /* 表格：本行有 | 且下一行是 |---| 分隔 */
        if (line.indexOf("|") >= 0 && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
          flushPara();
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
          flushPara();
          var indent = ((ul || ol)[1] || "").replace(/\t/g, "  ").length;
          addItem(indent, ul ? "ul" : "ol", ul ? ul[2] : ol[2]);
          continue;
        }

        flushList();
        addParaLine(line);
      }

      flushPara();
      flushList();
      if (inCode && codeBuf.length) container.appendChild(codeblock(codeBuf.join("\n"), codeLang));
      return container;
    }

    return { renderInto: renderInto, inline: inline };
  }

  var defaultRenderer = null;
  return {
    createRenderer: createRenderer,
    /* 支持的选项：{ breaks: boolean } */
    renderInto: function (container, text, doc, opts) {
      var d = doc || (typeof document !== "undefined" ? document : null);
      if (!d) throw new Error("message_view: 没有可用的 document");
      if (doc) return createRenderer(d, opts).renderInto(container, text);
      if (!defaultRenderer) defaultRenderer = createRenderer(d, opts);
      return defaultRenderer.renderInto(container, text);
    },

    /* 带外部内容围栏的一条消息怎么排。
       选项：{ untrusted: untrustedApi, quoteLabel: string }
       规则：围栏内的文字**保持纯文本**（放进 quote 块，标来源），围栏外的
       文字照常按 markdown 排。返回 { quoted }。
       为什么不是「有围栏就整条退化成纯文本」：一份正常的长交付只要引用了
       一句外部原话，整篇就会变成 ## 与 ** 原样暴露的文字墙，读者没法看。
       这里把安全边界画在**围栏那一段**上，而不是整条消息上。 */
    renderMixedInto: function (container, text, doc, opts) {
      var d = doc || (typeof document !== "undefined" ? document : null);
      if (!d) throw new Error("message_view: 没有可用的 document");
      var o = opts || {};
      var raw = String(text == null ? "" : text);
      var api = o.untrusted;
      var slices = null;
      if (api && typeof api.parse === "function") {
        try {
          slices = api.parse(raw);
        } catch (e) {
          slices = null;
        }
      }
      if (!slices || !slices.length) {
        this.renderInto(container, raw, doc, o);
        return { quoted: 0 };
      }
      var quoted = 0;
      for (var i = 0; i < slices.length; i += 1) {
        var sl = slices[i] || {};
        if (sl.kind === "fenced") {
          var box = d.createElement("div");
          box.className = "ub-quote";
          var src = d.createElement("div");
          src.className = "ub-quote-src";
          src.textContent = (o.quoteLabel || "Quoted source") + " · " + (sl.source || "external");
          var qbody = d.createElement("div");
          qbody.className = "ub-quote-body";
          qbody.textContent = String(sl.text || "");
          box.appendChild(src);
          box.appendChild(qbody);
          container.appendChild(box);
          quoted += 1;
          continue;
        }
        var piece = String(sl.text || "");
        if (!piece.trim()) continue;
        this.renderInto(container, piece, doc, o);
      }
      return { quoted: quoted };
    },
  };
});
