/* 第 185 轮：BotArk CommandPalette 直译（/tmp/botark/src/renderer/src/components/palette/CommandPalette.tsx）。
   ⌘K / Ctrl+K 打开：分组列出「会话与群 / 命令 / 当前对话消息」，支持输入过滤、↑↓ 选择、Enter 执行、Esc 关闭。
   数据全部取自页面现有 DOM（侧栏行、左轨按钮、#log 消息），本文件不新增业务状态，也不碰 app_main.js。 */
(function () {
  "use strict";
  if (window.__bbCommandPalette) return;

  var MAX_MESSAGE_HITS = 20;
  var overlay = null;
  var panel = null;
  var input = null;
  var listEl = null;
  var rows = [];
  var active = 0;
  var isOpen = false;
  var lastFocus = null;

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function highlight(text, q) {
    var raw = String(text == null ? "" : text);
    if (!q) return esc(raw);
    var at = raw.toLowerCase().indexOf(q);
    if (at < 0) return esc(raw);
    return esc(raw.slice(0, at)) + "<mark>" + esc(raw.slice(at, at + q.length)) + "</mark>" + esc(raw.slice(at + q.length));
  }

  function snippetAround(text, q) {
    var raw = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
    var at = raw.toLowerCase().indexOf(q);
    if (at < 0) return raw.slice(0, 60);
    var from = Math.max(0, at - 16);
    var out = raw.slice(from, from + 64);
    return (from > 0 ? "…" : "") + out + (from + 64 < raw.length ? "…" : "");
  }

  function visible(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function textOf(el, sel) {
    var n = sel ? el.querySelector(sel) : el;
    return n ? String(n.textContent || "").replace(/\s+/g, " ").trim() : "";
  }

  function clickLater(el) {
    if (!el) return;
    requestAnimationFrame(function () { try { el.click(); } catch (_) { /* ignore */ } });
  }

  /* 会话与群：直接读侧栏现有行（#agents 里的 .sess-row / .agent-item），点了就是原点击逻辑。 */
  function collectConversations(wanted) {
    var out = [];
    var seen = {};
    var nodes = document.querySelectorAll("#agents .sess-row, #agents .agent-item");
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var title = textOf(node, ".n, .name, .agent-name, .sess-title") || textOf(node, ".txt");
      if (!title) continue;
      var sub = textOf(node, ".m, .prev, .preview, .agent-sub, .sess-preview");
      var key = "sess:" + i + ":" + title;
      if (seen[key]) continue;
      seen[key] = 1;
      if (wanted && (title + " " + sub).toLowerCase().indexOf(wanted) < 0) continue;
      out.push({
        key: key,
        title: title,
        subtitle: sub,
        lead: "sess",
        badges: node.classList.contains("active") ? "当前" : "",
        run: (function (n) { return function () { clickLater(n); }; })(node),
      });
    }
    return out;
  }

  /* 命令：左轨现有入口 + 常用动作，全部复用既有按钮，不新造路由。 */
  function collectCommands(wanted) {
    var defs = [
      { key: "cmd:studio", title: "打开内容工作台", kbd: "", lead: "grid", sel: "#app-rail-studio" },
      { key: "cmd:command", title: "打开指挥台", kbd: "", lead: "grid", sel: "#app-rail-command" },
      { key: "cmd:issues", title: "打开需求台", kbd: "", lead: "grid", sel: "#app-rail-issue-desk" },
      { key: "cmd:apps", title: "连接应用", kbd: "⌘⇧M", lead: "plug", sel: "#app-rail-apps" },
      { key: "cmd:settings", title: "打开设置", kbd: "", lead: "gear", sel: '#app-rail [data-app-domain="settings"]' },
      { key: "cmd:chat", title: "回到对话", kbd: "", lead: "chat", sel: '#app-rail [data-app-domain="chat"]' },
      { key: "cmd:new", title: "新建对话", kbd: "⌘N", lead: "plus", sel: "#sess-new" },
      { key: "cmd:search", title: "搜索会话…", kbd: "", lead: "search", sel: "#sb-search", focus: true },
      { key: "cmd:more", title: "更多功能…", kbd: "", lead: "more", sel: "#rail-more-btn" },
    ];
    var out = [];
    for (var i = 0; i < defs.length; i++) {
      var d = defs[i];
      var el = document.querySelector(d.sel);
      if (!el) continue;
      if (wanted && d.title.toLowerCase().indexOf(wanted) < 0) continue;
      out.push({
        key: d.key,
        title: d.title,
        subtitle: "",
        lead: d.lead,
        kbd: d.kbd || "",
        run: d.focus
          ? function () { /* 面板关掉后再聚焦已有搜索框（沿用 ⌘K 原有落点） */
              setTimeout(function () { try { el.focus(); el.select && el.select(); } catch (_) { /* ignore */ } }, 60);
            }
          : (function (n) { return function () { clickLater(n); }; })(el),
      });
    }
    return out;
  }

  /* 当前对话消息：只在 query ≥ 2 时搜，命中后滚到那条并闪一下。 */
  function collectMessages(wanted) {
    var out = [];
    if (!wanted || wanted.length < 2) return out;
    var nodes = document.querySelectorAll("#log .msg .body, #log .msg .body *");
    var seen = {};
    for (var i = 0; i < nodes.length && out.length < MAX_MESSAGE_HITS; i++) {
      var node = nodes[i];
      /* 第 193 轮：只跳过「含文本的子元素」的容器；<br> 等空元素不算子内容，
         否则带换行的段落（p 里两个 <br>）会被误判成容器、整条消息搜不到。 */
      if (node.children && node.children.length) {
        var hasTextChild = false;
        for (var c = 0; c < node.children.length; c++) {
          if (String(node.children[c].textContent || "").trim()) { hasTextChild = true; break; }
        }
        if (hasTextChild) continue;
      }
      var raw = String(node.textContent || "").trim();
      if (!raw || raw.toLowerCase().indexOf(wanted) < 0) continue;
      var msg = node.closest ? node.closest(".msg") : null;
      if (!msg || !visible(msg) || seen[raw.slice(0, 40)]) continue;
      seen[raw.slice(0, 40)] = 1;
      out.push({
        key: "msg:" + i,
        title: snippetAround(raw, wanted),
        subtitle: msg.classList.contains("user") ? "你" : "助手",
        lead: "msg",
        run: (function (m) {
          return function () {
            try {
              m.scrollIntoView({ block: "center", behavior: "smooth" });
              m.classList.add("cp-flash");
              setTimeout(function () { m.classList.remove("cp-flash"); }, 1200);
            } catch (_) { /* ignore */ }
          };
        })(msg),
      });
    }
    return out;
  }

  function buildSections(wanted) {
    var sections = [];
    var convs = collectConversations(wanted);
    if (convs.length) sections.push({ title: "会话与群", items: convs });
    var cmds = collectCommands(wanted);
    if (cmds.length) sections.push({ title: "命令", items: cmds });
    var msgs = collectMessages(wanted);
    if (msgs.length) sections.push({ title: "对话消息", items: msgs });
    return sections;
  }

  function iconFor(kind) {
    var ICONS = {
      sess: '<circle cx="12" cy="8" r="3.4"/><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6"/>',
      grid: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      gear: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2-1.2L14.2 3h-4.4l-.4 2.6a7 7 0 0 0-2 1.2l-2.3-.9-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2 1.2l.4 2.6h4.4l.4-2.6a7 7 0 0 0 2-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z"/>',
      chat: '<path d="M21 12a8 8 0 0 1-8 8H8l-4 3v-5.5A8 8 0 1 1 21 12z"/>',
      search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.2 4.2"/>',
      plug: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>',
      more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
      msg: '<path d="M4 6h16v10H9l-5 4z"/>',
    };
    var p = ICONS[kind] || ICONS.msg;
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + p + "</svg>";
  }

  function render() {
    if (!listEl) return;
    var wanted = String(input.value || "").trim().toLowerCase();
    var sections = buildSections(wanted);
    rows = [];
    for (var s = 0; s < sections.length; s++) {
      for (var i = 0; i < sections[s].items.length; i++) rows.push(sections[s].items[i]);
    }
    if (active >= rows.length) active = Math.max(rows.length - 1, 0);
    var html = "";
    if (!rows.length) {
      html = '<div class="cp-empty"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.2 4.2"/></svg><p>没有匹配的结果</p></div>';
    } else {
      var idx = -1;
      for (var s2 = 0; s2 < sections.length; s2++) {
        html += '<div class="cp-sec"><p class="cp-sec-title">' + esc(sections[s2].title) + "</p>";
        for (var j = 0; j < sections[s2].items.length; j++) {
          idx += 1;
          var r = sections[s2].items[j];
          html += '<button type="button" role="option" data-idx="' + idx + '" aria-selected="' + (idx === active ? "true" : "false") + '" class="cp-row' + (r.subtitle ? " has-sub" : "") + '">' +
            '<span class="cp-ic' + (r.lead === "sess" ? " is-sess" : "") + '">' + (r.lead === "sess" ? esc((r.title || "?").slice(0, 1)) : iconFor(r.lead)) + "</span>" +
            '<span class="cp-txt"><span class="cp-title">' + highlight(r.title, wanted) + "</span>" +
            (r.subtitle ? '<span class="cp-sub">' + highlight(r.subtitle, wanted) + "</span>" : "") + "</span>" +
            (r.badges ? '<span class="cp-badge">' + esc(r.badges) + "</span>" : "") +
            (r.kbd ? '<span class="cp-hint">' + esc(r.kbd) + "</span>" : "") +
            "</button>";
        }
        html += "</div>";
      }
    }
    listEl.innerHTML = html;
    var sel = listEl.querySelector('[aria-selected="true"]');
    if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: "nearest" });
  }

  function setActive(next) {
    if (!rows.length) return;
    active = Math.max(0, Math.min(next, rows.length - 1));
    var all = listEl.querySelectorAll(".cp-row");
    for (var i = 0; i < all.length; i++) {
      all[i].setAttribute("aria-selected", i === active ? "true" : "false");
    }
    var sel = listEl.querySelector('[aria-selected="true"]');
    if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: "nearest" });
  }

  function choose(row) {
    if (!row) return;
    close();
    requestAnimationFrame(function () { try { row.run(); } catch (err) { console.error("[command_palette]", err); } });
  }

  function onKey(ev) {
    if (ev.isComposing) return;
    if (ev.key === "ArrowDown") { ev.preventDefault(); setActive(active + 1); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); setActive(active - 1); }
    else if (ev.key === "Enter") { ev.preventDefault(); choose(rows[active]); }
    else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); close(); }
  }

  function ensureDom() {
    if (overlay) return;
    overlay = document.createElement("div");
    overlay.className = "cp-overlay";
    overlay.hidden = true;
    overlay.innerHTML =
      '<div class="cp-panel" role="dialog" aria-modal="true" aria-label="搜索会话、群、消息和命令">' +
        '<div class="cp-head">' +
          '<svg class="cp-search-ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.2 4.2"/></svg>' +
          '<input class="cp-input" type="text" role="combobox" aria-expanded="true" autocomplete="off" spellcheck="false" placeholder="搜索会话、群、消息和命令" aria-label="搜索"/>' +
          '<button type="button" class="cp-clear" aria-label="清空搜索" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>' +
        "</div>" +
        '<div class="cp-results" role="listbox" aria-label="结果"></div>' +
        '<div class="cp-foot"><span>↑↓ 选择</span><span>Enter 打开</span><span>Esc 关闭</span></div>' +
      "</div>";
    document.body.appendChild(overlay);
    panel = overlay.querySelector(".cp-panel");
    input = overlay.querySelector(".cp-input");
    listEl = overlay.querySelector(".cp-results");
    var clearBtn = overlay.querySelector(".cp-clear");

    overlay.addEventListener("mousedown", function (ev) {
      if (ev.target === overlay) close();
    });
    input.addEventListener("input", function () {
      active = 0;
      clearBtn.hidden = !input.value;
      render();
    });
    input.addEventListener("keydown", onKey);
    clearBtn.addEventListener("click", function () {
      input.value = "";
      active = 0;
      clearBtn.hidden = true;
      render();
      try { input.focus(); } catch (_) { /* ignore */ }
    });
    listEl.addEventListener("mousemove", function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest(".cp-row") : null;
      if (!btn) return;
      var idx = Number(btn.getAttribute("data-idx"));
      if (Number.isFinite(idx) && idx !== active) setActive(idx);
    });
    listEl.addEventListener("click", function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest(".cp-row") : null;
      if (!btn) return;
      var idx = Number(btn.getAttribute("data-idx"));
      if (Number.isFinite(idx)) choose(rows[idx]);
    });
  }

  function open() {
    ensureDom();
    lastFocus = document.activeElement;
    isOpen = true;
    overlay.hidden = false;
    panel.classList.remove("cp-in");
    void panel.offsetWidth;
    panel.classList.add("cp-in");
    input.value = "";
    var clearBtn = overlay.querySelector(".cp-clear");
    if (clearBtn) clearBtn.hidden = true;
    active = 0;
    render();
    try { input.focus(); } catch (_) { /* ignore */ }
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    if (overlay) overlay.hidden = true;
    if (lastFocus && typeof lastFocus.focus === "function") {
      try { lastFocus.focus(); } catch (_) { /* ignore */ }
    }
    lastFocus = null;
  }

  function toggle() { if (isOpen) close(); else open(); }

  /* 捕获阶段接管 ⌘K / Ctrl+K：先于 app_main.js 的冒泡监听，避免同时展开侧栏搜索；
     「搜索会话…」命令仍可回到原搜索框（⌘K 原有落点不丢）。 */
  document.addEventListener("keydown", function (ev) {
    var meta = ev.metaKey || ev.ctrlKey;
    if (!meta || ev.altKey || ev.shiftKey) return;
    var k = String(ev.key || "").toLowerCase();
    if (k === "k") {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      toggle();
    } else if (k === "escape" && isOpen) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      close();
    }
  }, true);

  window.__bbCommandPalette = {
    open: open,
    close: close,
    toggle: toggle,
    isOpen: function () { return isOpen; },
    debug: { buildSections: buildSections },
  };
})();