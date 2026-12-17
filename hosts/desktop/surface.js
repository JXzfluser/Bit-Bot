"use strict";

/* v17 surface runtime.
 *
 * The markup in surface.html is copied from docs/design/v16-chat-surface/
 * mockup.html. Nothing here patches the legacy index.html DOM. This file only
 * pours real Host data into that shell and wires the actions that already
 * exist through preload.
 */

(() => {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const dm = $('[data-screen="dm"]');
  const room = $('[data-screen="room"]');
  if (!dm || !room) return;

  const overlays = $("#overlayRoot");
  const toastEl = $("#toast");
  const toastText = $("#toastText");

  const state = {
    bots: [],
    sessions: [],
    rooms: [],
    tasks: [],
    activeSessionId: "",
    activeBotId: "",
    activeRoomId: "",
    view: "dm",
    sending: false,
    stream: null,
    pendingRoom: null,
  };

  const AVATAR = [
    ["#efe6d8", "#7a5a2e"],
    ["#f6e2ea", "#8e3f5f"],
    ["#e3efe8", "#2f6b4f"],
    ["#e8e5f5", "#5b4b9e"],
    ["#e4edf4", "#2f5a7a"],
    ["#f3e4e4", "#8a3f3f"],
    ["#f1efe8", "#6b644c"],
    ["#e7eef0", "#35606a"],
    ["#f4eadf", "#7a5330"],
    ["#ece9f2", "#5d5470"],
  ];

  function hash(str) {
    let h = 0;
    for (let i = 0; i < String(str || "").length; i++) {
      h = (h * 31 + String(str || "").charCodeAt(i)) >>> 0;
    }
    return h;
  }

  function colorFor(id) {
    return AVATAR[hash(id) % AVATAR.length];
  }

  function avatarText(name) {
    const s = String(name || "").trim();
    if (!s) return "·";
    const first = Array.from(s)[0] || "·";
    return first.toUpperCase();
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function asDate(v) {
    const d = new Date(v || 0);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function hhmm(v) {
    const d = asDate(v);
    if (!d) return "";
    return pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function dayKey(v) {
    const d = asDate(v);
    if (!d) return "";
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function weekday(d) {
    return "星期" + "日一二三四五六".charAt(d.getDay());
  }

  function dayLabel(v) {
    const d = asDate(v);
    if (!d) return "";
    const now = new Date();
    const a = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const b = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const diff = Math.round((a - b) / 86400000);
    if (diff === 0) return "今天 · " + (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 · " + weekday(d);
    if (diff === 1) return "昨天 · " + (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 · " + weekday(d);
    if (d.getFullYear() === now.getFullYear()) {
      return (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 · " + weekday(d);
    }
    return d.getFullYear() + " 年 " + (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 · " + weekday(d);
  }

  function rowTime(v) {
    const d = asDate(v);
    if (!d) return "";
    const now = new Date();
    const a = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const b = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const diff = Math.round((a - b) / 86400000);
    if (diff <= 0) return hhmm(d);
    if (diff === 1) return "昨天";
    return pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function clean(s) {
    return String(s || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#*_>`~]/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function preview(s, n = 46) {
    const t = clean(s);
    return t.length > n ? t.slice(0, n) + "…" : t;
  }

  function toast(msg) {
    if (!toastEl || !toastText) return;
    toastText.textContent = String(msg || "");
    toastEl.classList.add("on");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.remove("on"), 2200);
  }

  function setAvatar(node, name, id, round = true) {
    if (!node) return;
    const c = colorFor(id || name);
    node.style.background = c[0];
    node.style.color = c[1];
    node.textContent = avatarText(name);
    if (round) node.classList.add("av");
  }

  /* ---------------------------------------------------------------- markdown */
  function inline(s) {
    let t = esc(s);
    t = t.replace(/`([^`]+)`/g, "<code>$1</code>");
    t = t.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
    t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>");
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|file:\/\/[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
    return t;
  }

  function renderMarkdown(text) {
    const src = String(text == null ? "" : text).replace(/\r\n/g, "\n");
    const out = [];
    let list = null;
    function flushList() {
      if (list) {
        out.push("</" + list + ">");
        list = null;
      }
    }
    const lines = src.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      if (/^\s*```/.test(raw)) {
        flushList();
        const code = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
        out.push("<pre><code>" + esc(code.join("\n")) + "</code></pre>");
        continue;
      }
      if (!raw.trim()) {
        flushList();
        continue;
      }
      const table = raw.trim().startsWith("|") && raw.trim().endsWith("|");
      if (table) {
        flushList();
        const cells = raw.trim().slice(1, -1).split("|").map((x) => x.trim());
        if (cells.every((x) => /^:?-{2,}:?$/.test(x))) continue;
        out.push("<p>" + cells.map(inline).join(" · ") + "</p>");
        continue;
      }
      const ul = raw.match(/^\s*[-*+•]\s+(.*)$/);
      const ol = raw.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        const tag = ul ? "ul" : "ol";
        if (list !== tag) {
          flushList();
          out.push("<" + tag + ">");
          list = tag;
        }
        out.push("<li>" + inline((ul || ol)[1]) + "</li>");
        continue;
      }
      flushList();
      const h = raw.match(/^\s*#{1,6}\s+(.*)$/);
      if (h) {
        out.push("<p><b>" + inline(h[1]) + "</b></p>");
        continue;
      }
      out.push("<p>" + inline(raw.trim()) + "</p>");
    }
    flushList();
    return out.join("");
  }

  function fillBody(node, text, opts = {}) {
    if (!node) return;
    node.innerHTML = renderMarkdown(text);
    if (opts.clamp !== false) {
      /* The node is often built before it is inserted into the thread; measure
         after the next frame, otherwise scrollHeight is 0 and nothing clamps. */
      requestAnimationFrame(() => applyClamp(node));
    }
  }

  function applyClamp(body) {
    body.classList.remove("clamped");
    const old = body.parentElement && body.parentElement.querySelector(".msg-expand");
    if (old) old.remove();
    if (body.scrollHeight <= 250) return;
    body.classList.add("clamped");
    const btn = el("button", "msg-expand");
    btn.type = "button";
    btn.textContent = "展开全文";
    btn.addEventListener("click", () => {
      const open = body.classList.toggle("clamped");
      btn.textContent = open ? "展开全文" : "收起";
    });
    body.insertAdjacentElement("afterend", btn);
  }

  /* ------------------------------------------------------------------- data */
  function sessionBotName(title) {
    const t = String(title || "");
    return t.replace(/\s*·\s*DM\s*$/i, "").replace(/\s*·\s*对话\s*$/, "").trim();
  }

  function latestSessionForBot(bot) {
    const name = String((bot && bot.name) || "");
    return state.sessions
      .filter((s) => sessionBotName(s.title) === name)
      .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")))[0] || null;
  }

  function botById(id) {
    return state.bots.find((b) => b && b.id === id) || null;
  }

  function taskStatsForRoom(roomId) {
    const rows = state.tasks.filter((t) => t && t.room_id === roomId);
    /* 第 134 轮（第七轮走查 P0-2）：房间统计与指挥台读同一把尺子 ——
       成功 = 真交回可用产物（returned>=total）；0/1 份的失败批次算「没跑通」。 */
    const tv = (typeof window !== "undefined" && window.__bitbotTaskView) || null;
    const outcome = (t) => {
      if (tv && typeof tv.outcomeOf === "function") return tv.outcomeOf(t);
      if (String(t.state || "") === "done") return Number(t.total || 0) > 0 && Number(t.returned || 0) < Number(t.total || 0) ? "failed" : "success";
      if (String(t.state || "") === "waiting") return "waiting_for_you";
      return "queued";
    };
    const done = rows.filter((t) => outcome(t) === "success").length;
    const failed = rows.filter((t) => outcome(t) === "failed").length;
    const waiting = rows.filter((t) => t.state === "waiting").length;
    return { rows, done, failed, waiting, total: rows.length };
  }

  function lastTranscriptAt(r) {
    const tr = Array.isArray(r && r.transcript) ? r.transcript : [];
    return tr.length ? tr[tr.length - 1].at : r.created_at;
  }

  function roomLastLine(r) {
    const tr = Array.isArray(r && r.transcript) ? r.transcript : [];
    for (let i = tr.length - 1; i >= 0; i--) {
      const x = tr[i];
      if (!x) continue;
      if (x.kind === "user" && x.text) return x.text;
      if (x.kind === "bot_reply" && x.text) return x.text;
      if (x.kind === "system" && x.text) return x.text;
      if (x.kind === "final_report") return "群协作汇总已生成";
    }
    return "";
  }

  /* 这一层在渲染进程里拼群行的副标题/预览。以前全是中文硬编码：EN 界面上
     左边一列仍是「6 位成员 / 群协作已收齐 · 2 件完成」。t 由 index.html 露在
     window.bitbotT 上（带变量替换）；没露出来时按中文原样退，不显示键名。 */
  const say = (key, params, fallback) => {
    const f = typeof window.bitbotT === "function" ? window.bitbotT : null;
    if (!f) return fallback;
    const out = f(key, params);
    return out === key ? fallback : out;
  };

  function roomSubtitle(r) {
    const st = taskStatsForRoom(r.id);
    const n = (r.members || []).length;
    if (st.waiting > 0) {
      return say("roomSubWaiting", { n: n, k: st.waiting }, n + " 位成员 · " + st.waiting + " 件待拍板");
    }
    if (st.done > 0 && st.failed > 0) {
      return say("roomSubMixed", { n: n, a: st.done, k: st.failed }, n + " 位成员 · " + st.done + " 件成功 · " + st.failed + " 件没跑通");
    }
    if (st.failed > 0) {
      return say("roomSubFailed", { n: n, k: st.failed }, n + " 位成员 · " + st.failed + " 件没跑通");
    }
    if (st.done > 0) {
      return say("roomSubDone", { n: n, k: st.done }, n + " 位成员 · " + st.done + " 件成功");
    }
    return say("roomSubMembers", { n: n }, n + " 位成员");
  }

  function roomPreview(r) {
    const st = taskStatsForRoom(r.id);
    if (st.waiting > 0) {
      return say("roomPreviewWaiting", { k: st.waiting }, "群协作 · " + st.waiting + " 件等你拍板");
    }
    if (st.done > 0 && st.failed > 0) {
      return say("roomPreviewMixed", { a: st.done, k: st.failed }, "群协作 · " + st.done + " 件成功 · " + st.failed + " 件没跑通");
    }
    if (st.failed > 0) {
      return say("roomPreviewFailed", { k: st.failed }, "群协作 · " + st.failed + " 件没跑通");
    }
    if (st.done > 0) {
      return say("roomPreviewDone", { k: st.done }, "群协作已收齐 · " + st.done + " 件成功");
    }
    return preview(roomLastLine(r) || say("roomEmptyTask", {}, "还没有群任务"), 40);
  }

  function artifactRowsForRoom(r) {
    const out = [];
    const seen = new Set();
    for (const x of (Array.isArray(r.transcript) ? r.transcript : [])) {
      if (!x) continue;
      const add = (a) => {
        if (!a || !a.path || seen.has(a.path)) return;
        seen.add(a.path);
        out.push(a);
      };
      if (x.kind === "final_report" && x.deliverable) add(x.deliverable);
      if (Array.isArray(x.artifacts)) x.artifacts.forEach(add);
    }
    return out;
  }

  function roomHasMention(text) {
    return /^@|(^|\s)@\S/.test(String(text || ""));
  }

  /* ---------------------------------------------------------------- sidebar */
  const GROUP_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">' +
    '<circle cx="9" cy="8" r="2.8"></circle><path d="M3.8 19v-1a4.2 4.2 0 0 1 4.2-4.2h2a4.2 4.2 0 0 1 4.2 4.2v1"></path>' +
    '<circle cx="16.6" cy="9" r="2.2"></circle><path d="M15.6 14.2h.8a3.6 3.6 0 0 1 3.6 3.6v1"></path></svg>';

  function botRow(bot, active) {
    const row = el("div", "row" + (active ? " on" : ""));
    row.dataset.bot = bot.id;
    const av = el("span", "av");
    setAvatar(av, bot.name, bot.id);
    const rt = el("div", "rt");
    rt.appendChild(el("div", "name", bot.name || "未命名 Bot"));
    rt.appendChild(el("div", "sub", preview(bot.job || bot.description || "通用助手", 32)));
    const end = el("div", "end");
    const ses = latestSessionForBot(bot);
    if (ses && ses.updated_at) end.appendChild(el("span", "time", rowTime(ses.updated_at)));
    row.appendChild(av);
    row.appendChild(rt);
    row.appendChild(end);
    row.addEventListener("click", () => openDm(bot));
    return row;
  }

  function renderBotPane(screen, activeBotId) {
    const pane = $('[data-pane="bots"]', screen);
    if (!pane) return;
    pane.innerHTML = "";
    const visible = state.bots.filter((b) => b && !b.hidden);
    const pinned = visible.filter((b) => b.pinned);
    const common = pinned.length ? pinned : visible.slice(0, 1);
    const rest = visible.filter((b) => !common.some((x) => x.id === b.id));

    const commonSect = el("div", "sect");
    commonSect.appendChild(el("b", "", "常用"));
    commonSect.appendChild(el("span", "count", String(common.length)));
    if (common.length) commonSect.appendChild(el("span", "more", "置顶"));
    pane.appendChild(commonSect);
    common.forEach((b) => pane.appendChild(botRow(b, b.id === activeBotId)));

    const allSect = el("div", "sect");
    allSect.appendChild(el("b", "", "全部"));
    allSect.appendChild(el("span", "count", String(rest.length)));
    if (rest.length) allSect.appendChild(el("span", "more", "最近使用"));
    pane.appendChild(allSect);
    rest.forEach((b) => pane.appendChild(botRow(b, b.id === activeBotId)));
  }

  function groupRow(r, active) {
    const row = el("div", "row grp" + (active ? " on" : ""));
    row.dataset.room = r.id;
    const gav = el("span", "gav");
    gav.innerHTML = GROUP_ICON;
    const rt = el("div", "rt");
    rt.appendChild(el("div", "name", r.title || "未命名群组"));
    rt.appendChild(el("div", "sub", roomPreview(r)));
    const end = el("div", "end");
    end.appendChild(el("span", "time", rowTime(lastTranscriptAt(r))));
    row.appendChild(gav);
    row.appendChild(rt);
    row.appendChild(end);
    row.addEventListener("click", () => openRoom(r));
    return row;
  }

  function renderGroupPane(screen, activeRoomId) {
    const pane = $('[data-pane="groups"]', screen);
    if (!pane) return;
    pane.innerHTML = "";
    if (!state.rooms.length) {
      pane.appendChild(el("div", "ctx-empty", "还没有群组"));
      return;
    }
    state.rooms.forEach((r) => pane.appendChild(groupRow(r, r.id === activeRoomId)));
  }

  function setTab(screen, tab) {
    $$('[data-tab]', screen).forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    $$('[data-pane]', screen).forEach((p) => p.classList.toggle("on", p.dataset.pane === tab));
    $$('[data-for]', screen).forEach((f) => {
      f.hidden = f.getAttribute("data-for") !== tab;
    });
  }

  function syncCounts(screen) {
    const botsN = state.bots.filter((b) => b && !b.hidden).length;
    const roomsN = state.rooms.length;
    const botTab = $('[data-tab="bots"] span', screen);
    const roomTab = $('[data-tab="groups"] span', screen);
    if (botTab) botTab.textContent = String(botsN);
    if (roomTab) roomTab.textContent = String(roomsN);
  }

  function renderSidebars() {
    [dm, room].forEach((screen) => {
      syncCounts(screen);
      renderBotPane(screen, state.activeBotId);
      renderGroupPane(screen, state.activeRoomId);
    });
  }

  /* ----------------------------------------------------------------- header */
  function setDmHeader(bot) {
    const id = $(".tb-main .id", dm);
    if (!id) return;
    const av = $(".av", id);
    setAvatar(av, bot && bot.name, bot && bot.id);
    const dot = $(".id-name .dot", id);
    if (dot) dot.remove();
    $(".id-name", id).textContent = (bot && bot.name) || "Bit Bot";
    $(".id-sub", id).textContent = [
      (bot && (bot.job || bot.description)) || "通用助手",
      "DeepSeek",
      "本机运行",
    ].join(" · ");
  }

  function setRoomHeader(r) {
    const id = $(".tb-main .id", room);
    if (!id) return;
    const gav = $(".gav.lg", id) || $(".gav", id);
    if (gav) gav.innerHTML = GROUP_ICON;
    $(".id-name", id).textContent = r.title || "群组";
    $(".id-sub", id).textContent = roomSubtitle(r);
  }

  function showScreen(name) {
    state.view = name;
    $$(".screen", document).forEach((s) => s.classList.toggle("on", s.getAttribute("data-screen") === name));
    $$(".screen .rail-item", document).forEach((b) => {
      const label = $("span", b);
      b.classList.toggle("on", !label || label.textContent === "对话");
    });
    const sc = $('.screen[data-screen="' + name + '"]');
    if (sc) {
      const active = $(".rail-item.on", sc);
      if (active) active.classList.add("on");
    }
  }

  function setCtx(open) {
    const body = $(".body", room);
    if (!body) return;
    body.classList.toggle("with-ctx", !!open);
    const btn = $('.head-actions .ctx-toggle', room);
    if (btn) btn.classList.toggle("on", !!open);
  }

  /* -------------------------------------------------------------------- DM */
  async function openDm(bot) {
    if (!bot) return;
    state.view = "dm";
    state.activeBotId = bot.id;
    setDmHeader(bot);
    showScreen("dm");
    let ses = latestSessionForBot(bot);
    if (!ses) {
      try {
        const cr = await window.bitbot.sessions.create(bot.name + " · DM");
        if (cr && cr.ok && cr.session) {
          state.sessions.unshift({
            id: cr.session.id,
            title: cr.session.title,
            updated_at: cr.session.updated_at || cr.session.created_at,
            message_count: 0,
            preview: "",
          });
          ses = latestSessionForBot(bot);
        }
      } catch (_) {
        /* no session is still a valid empty state */
      }
    }
    state.activeSessionId = ses ? ses.id : "";
    renderSidebars();
    if (ses) {
      try {
        const r = await window.bitbot.sessions.get(ses.id);
        if (r && r.session) renderDmMessages(r.session.messages || []);
      } catch (_) {
        renderDmMessages([]);
      }
    } else {
      renderDmMessages([]);
    }
    const input = $(".pill .input", dm);
    if (input) {
      input.textContent = "";
      input.dataset.placeholder = "给 " + (bot.name || "Bit Bot") + " 发消息…";
      input.focus();
    }
  }

  function threadOf(screen) {
    return $(".thread", screen);
  }

  function addDay(thread, iso) {
    const key = dayKey(iso);
    const last = $(".date", thread);
    if (last && last.dataset.day === key) return;
    const d = el("div", "date", dayLabel(iso));
    d.dataset.day = key;
    thread.appendChild(d);
  }

  function msgAvatar(name, id) {
    const av = el("div", "av");
    setAvatar(av, name, id);
    return av;
  }

  function addActions(parent, text) {
    const acts = el("div", "msg-actions");
    const copy = el("button", "");
    copy.type = "button";
    copy.title = "复制";
    copy.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 5H6a2 2 0 0 0-2 2v9"/></svg>';
    copy.addEventListener("click", () => {
      navigator.clipboard.writeText(String(text || "")).then(() => toast("已复制"));
    });
    acts.appendChild(copy);
    parent.appendChild(acts);
    return acts;
  }

  function dmMessage(m, bot) {
    const wrap = el("div", "msg " + (m.role === "user" ? "user" : "bot"));
    if (m.role === "user") {
      const main = el("div", "msg-main");
      const bubble = el("div", "bubble");
      bubble.textContent = String(m.text || "");
      const meta = el("div", "meta");
      meta.appendChild(el("span", "", hhmm(m.at)));
      meta.appendChild(el("span", "tick", "✓"));
      main.appendChild(bubble);
      main.appendChild(meta);
      wrap.appendChild(main);
      return wrap;
    }
    const av = msgAvatar(bot && bot.name, bot && bot.id);
    const main = el("div", "msg-main");
    const head = el("div", "msg-head");
    head.appendChild(el("span", "msg-name", (bot && bot.name) || "Bit Bot"));
    head.appendChild(el("span", "msg-role", (bot && (bot.job || bot.description)) || "通用助手"));
    if (m.at) head.appendChild(el("span", "msg-time", hhmm(m.at)));
    main.appendChild(head);
    addActions(main, m.text);
    const body = el("div", "msg-body");
    main.appendChild(body);
    fillBody(body, m.text);
    wrap.appendChild(av);
    wrap.appendChild(main);
    return wrap;
  }

  /* 首屏不是「还没有消息」，是「今天需要你点头的有几件」。
     数据来自 wx.pipeline.statusBoard（真账：谁在等你、草稿箱几篇、卡在哪）。
     拿不到板就退回旧提示——不假装有数据。 */
  function todayDateLine() {
    const d = new Date();
    const wd = "日一二三四五六"[d.getDay()];
    return (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 · 周" + wd;
  }

  function fillComposer(screen, text) {
    const input = composerInput(screen);
    if (!input) return;
    input.textContent = text;
    input.focus();
    try {
      const r = document.createRange();
      r.selectNodeContents(input);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    } catch (_) { /* 光标定位失败不影响输入 */ }
  }

  function renderTodayCard(thread, board) {
    thread.innerHTML = "";
    const box = el("div", "today");
    box.appendChild(el("div", "today-k", "今天 · " + todayDateLine()));

    const need = Array.isArray(board.need_you) ? board.need_you.filter((x) => x && x.title) : [];
    /* 第 137 轮（G-06）：今日卡上的数也走全站唯一的 pendingInventory（可发但未发）。 */
    let inv = null;
    try {
      const hb = window.__bitbotHumanBoard;
      if (hb && typeof hb.pendingInventory === "function") inv = hb.pendingInventory(board);
    } catch (_) { inv = null; }
    const n = inv ? inv.total : need.length;
    const pendingRows = inv ? inv.pending : [];
    /* 「只有 N 件」只在真少的时候说。9 篇排队不叫「只有」——那是在撒谎。 */
    const lead = el("div", "today-lead");
    if (!n) lead.innerHTML = "机器这边没有等你的事。";
    else if (n === 1) lead.innerHTML = "需要你点头的，只有 <em>1 件</em>。";
    else lead.innerHTML = "<em>" + n + " 篇待发</em>在等同一个动作：点发表。";
    box.appendChild(lead);

    const sub = el("div", "today-sub",
      !n ? (board.headline || "在下面说一句要写什么，我从选题开始。")
        : n === 1 ? "其余步骤机器已经跑完。跑不完的会停下来找你，不会假装完成。"
          : (inv ? "可发但未发：已进微信草稿箱 " + inv.draft_box + " 篇、本机已排版 " + inv.local_ready + " 篇。" : "")
            + "不是 " + n + " 个决定，是 " + n + " 次同样的点击。发完回来跟我说标题，我回填阅读。");
    box.appendChild(sub);

    if (n) {
      const first = need[0] || pendingRows[0] || null;
      if (!first) { /* 没有可展示的第一篇就不画卡片 */ } else {
      const card = el("div", "today-card");
      const row = el("div", "today-row");
      row.appendChild(el("span", "today-tag", "发表"));
      row.appendChild(el("span", "today-title", String(first.title)));
      card.appendChild(row);
      if (first.you_do) card.appendChild(el("div", "today-do", String(first.you_do)));
      const acts = el("div", "today-acts");
      const copy = el("button", "today-btn", "复制标题");
      copy.type = "button";
      copy.addEventListener("click", () => {
        navigator.clipboard.writeText(String(first.title || "")).then(() => toast("标题已复制，去后台搜它"));
      });
      acts.appendChild(copy);
      const look = el("button", "today-btn ghost", "让它给我讲讲这篇");
      look.type = "button";
      look.addEventListener("click", () => fillComposer(dm, "讲讲《" + String(first.title) + "》这篇：图在哪、正文多长、我发之前该核对什么"));
      acts.appendChild(look);
      card.appendChild(acts);
      box.appendChild(card);

      if (n > 1) {
        box.appendChild(el("div", "today-more", "待发共 " + n + " 篇（已进微信草稿箱 " + (inv ? inv.draft_box : 0) + " · 本机已排版 " + (inv ? inv.local_ready : 0) + "），发完这篇还有 " + (n - 1) + " 篇。"));
      }
      }
    }

    const chips = el("div", "today-chips");
    const asks = n
      ? ["草稿箱还能发几篇？", "这周该发什么？", "给我出一张结构图"]
      : ["发一篇：为什么我的稿子进了草稿箱却一张图都没有", "这周该发什么？", "草稿箱里现在有什么？"];
    for (const a of asks) {
      const b = el("button", "today-chip", a);
      b.type = "button";
      b.addEventListener("click", () => fillComposer(dm, a));
      chips.appendChild(b);
    }
    box.appendChild(chips);

    const box_n = inv ? inv.total : (Number(board.human_draft_box_count) || 0);
    if (box_n) box.appendChild(el("div", "today-foot", "待发 " + box_n + " 篇（已进微信草稿箱 " + (inv ? inv.draft_box : box_n) + " · 本机已排版 " + (inv ? inv.local_ready : 0) + "） · 已发布 " + (inv ? inv.published : 0) + " 篇 · 这个数不会替你美化"));
    thread.appendChild(box);
  }

  async function paintToday(thread) {
    let board = null;
    try {
      const r = await window.bitbot.wx.board();
      if (r && r.ok !== false) board = r;
    } catch (_) { /* 没有板就走旧提示 */ }
    if (board && Array.isArray(board.need_you)) return renderTodayCard(thread, board);
    const hint = el("div", "sys");
    hint.innerHTML = "<b>Bit Bot</b> · 还没有消息，直接发一条开始";
    thread.innerHTML = "";
    thread.appendChild(hint);
  }

  function renderDmMessages(messages) {
    const thread = threadOf(dm);
    if (!thread) return;
    thread.innerHTML = "";
    const rows = Array.isArray(messages) ? messages : [];
    if (!rows.length) {
      paintToday(thread);
      return;
    }
    let lastDay = "";
    for (const m of rows) {
      const key = dayKey(m.at);
      if (key && key !== lastDay) {
        addDay(thread, m.at);
        lastDay = key;
      }
      if (m.role === "user" || m.role === "assistant") {
        thread.appendChild(dmMessage(m, state.view === "dm" ? botById(state.activeBotId) : null));
      }
    }
    scrollThread(thread);
  }

  function scrollThread(thread) {
    if (!thread) return;
    const toBottom = () => { thread.scrollTop = thread.scrollHeight; };
    toBottom();
    requestAnimationFrame(toBottom);
    setTimeout(toBottom, 260);
  }

  /* ------------------------------------------------------------------ room */
  async function openRoom(r) {
    if (!r) return;
    state.view = "room";
    state.activeRoomId = r.id;
    state.activeBotId = "";
    setRoomHeader(r);
    showScreen("room");
    setCtx(true);
    renderSidebars();
    renderRoomMessages(r);
    renderRoomContext(r);
    const input = $(".pill .input", room);
    if (input) {
      input.textContent = "";
      input.dataset.placeholder = "在群里发消息…  @ 提及成员";
  }
    const sc = $(".screen.on", document);
    if (sc) {
      $$('[data-tab]', sc).forEach((b) => b.classList.toggle("on", b.dataset.tab === "groups"));
      $$('[data-pane]', sc).forEach((p) => p.classList.toggle("on", p.dataset.pane === "groups"));
      $$('[data-for]', sc).forEach((f) => {
        f.hidden = f.getAttribute("data-for") !== "groups";
      });
    }
  }

  function roomSpeaker(name, time, stateText) {
    const head = el("div", "msg-head");
    head.appendChild(el("span", "msg-name", name));
    if (stateText) head.appendChild(el("span", "msg-role", stateText));
    if (time) head.appendChild(el("span", "msg-time", hhmm(time)));
    return head;
  }

  function openArtifact(artifact) {
    if (!artifact || !artifact.path) return;
    if (window.bitbot && window.bitbot.openArtifact) {
      window.bitbot.openArtifact(artifact.path).catch(() => toast("打开失败"));
    }
  }

  function artifactRow(a) {
    const row = el("div", "artifact clickable");
    const ic = el("span", "ic");
    ic.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
    const tx = el("div");
    tx.appendChild(el("div", "nm", a.name || "产物"));
    tx.appendChild(el("div", "mt", (a.bytes ? Math.max(1, Math.round(a.bytes / 1024)) + " KB · " : "") + "本地产物"));
    const open = el("span", "open", "打开");
    row.appendChild(ic);
    row.appendChild(tx);
    row.appendChild(open);
    row.addEventListener("click", () => openArtifact(a));
    return row;
  }

  function roomUserMessage(e) {
    const wrap = el("div", "msg user");
    const main = el("div", "msg-main");
    const bubble = el("div", "bubble");
    bubble.textContent = String(e.text || "");
    const meta = el("div", "meta");
    meta.appendChild(el("span", "", hhmm(e.at)));
    meta.appendChild(el("span", "tick", "✓"));
    main.appendChild(bubble);
    main.appendChild(meta);
    wrap.appendChild(main);
    return wrap;
  }

  function roomBotMessage(e) {
    const name = e.name || (botById(e.bot_id) || {}).name || e.bot_id || "成员";
    const info = botById(e.bot_id);
    const wrap = el("div", "msg bot");
    wrap.appendChild(msgAvatar(name, e.bot_id || name));
    const main = el("div", "msg-main");
    main.appendChild(roomSpeaker(name, e.at, (info && (info.job || info.description)) || "群成员"));
    addActions(main, e.text);
    const body = el("div", "msg-body");
    main.appendChild(body);
    fillBody(body, e.text || "");
    if (Array.isArray(e.artifacts) && e.artifacts.length) {
      e.artifacts.forEach((a) => main.appendChild(artifactRow(a)));
    }
    wrap.appendChild(main);
    return wrap;
  }

  function roomFinalReport(e) {
    const wrap = el("div", "msg bot");
    wrap.appendChild(msgAvatar("汇", "summary"));
    const main = el("div", "msg-main");
    const head = el("div", "msg-head");
    head.appendChild(el("span", "msg-name", "群协作汇总"));
    head.appendChild(el("span", "msg-role",
      say("roomSummaryRole", { n: e.returned || 0 }, (e.returned || 0) + " 位成员 · 自动汇总")));
    if (e.at) head.appendChild(el("span", "msg-time", hhmm(e.at)));
    main.appendChild(head);
    const card = el("div", "card summary");
    const ch = el("div", "card-head");
    ch.appendChild(el("span", "kicker", "任务"));
    const chip = e.partial || (e.returned || 0) < (e.total || 0) ? el("span", "chip warn", (e.returned || 0) + "/" + (e.total || 0) + " 部分收齐") : el("span", "chip ok", (e.returned || 0) + "/" + (e.total || 0) + " 收齐");
    ch.appendChild(chip);
    if (e.at) ch.appendChild(el("span", "at", hhmm(e.at)));
    card.appendChild(ch);
    card.appendChild(el("div", "card-title", e.task_title || e.task || "群协作"));
    const rows = el("div", "sum-rows");
    const sections = Array.isArray(e.sections) ? e.sections : [];
    sections.slice(0, 8).forEach((s) => {
      const row = el("div", "sum-row");
      row.appendChild(msgAvatar(s.name || (botById(s.bot_id) || {}).name || "成员", s.bot_id || s.name));
      row.appendChild(el("span", "who", s.name || (botById(s.bot_id) || {}).name || "成员"));
      row.appendChild(el("span", "what", preview(s.summary || (s.ok === false ? "未交付" : ""), 90)));
      rows.appendChild(row);
    });
    if (!sections.length && e.synthesis && e.synthesis.text) {
      const p = el("div", "card-body");
      p.appendChild(el("p", "", preview(e.synthesis.text, 240)));
      card.appendChild(p);
    }
    card.appendChild(rows);
    if (e.deliverable) card.appendChild(artifactRow(e.deliverable));
    main.appendChild(card);
    wrap.appendChild(main);
    return wrap;
  }

  function roomConfirm(e) {
    const wrap = el("div", "msg bot");
    wrap.appendChild(msgAvatar(e.bot_id ? (e.name || e.bot_id) : "系", e.bot_id || "system"));
    const main = el("div", "msg-main");
    main.appendChild(roomSpeaker(e.name || "群协作", e.at, "等你确认"));
    const card = el("div", "card");
    const ch = el("div", "card-head");
    ch.appendChild(el("span", "kicker", "待拍板"));
    ch.appendChild(el("span", "chip warn", "需要你回复"));
    card.appendChild(ch);
    card.appendChild(el("div", "card-title", "这一棒需要你补一句"));
    const b = el("div", "card-body");
    b.appendChild(el("p", "", e.question || ""));
    card.appendChild(b);
    const foot = el("div", "card-foot");
    foot.appendChild(el("span", "note", "回复后继续同一棒"));
    const btn = el("button", "btn primary", "去回复");
    btn.type = "button";
    btn.addEventListener("click", () => $(".pill .input", room).focus());
    foot.appendChild(btn);
    card.appendChild(foot);
    main.appendChild(card);
    wrap.appendChild(main);
    return wrap;
  }

  function renderRoomMessages(r) {
    const thread = threadOf(room);
    if (!thread) return;
    thread.innerHTML = "";
    const entries = Array.isArray(r.transcript) ? r.transcript : [];
    if (!entries.length) {
      const hint = el("div", "sys");
      hint.innerHTML = "<b>系统</b> · 这个群还没有消息";
      thread.appendChild(hint);
      return;
    }
    let lastDay = "";
    for (const e of entries) {
      const key = dayKey(e.at);
      if (key && key !== lastDay) {
        addDay(thread, e.at);
        lastDay = key;
      }
      if (e.kind === "user") {
        thread.appendChild(roomUserMessage(e));
      } else if (e.kind === "bot_reply") {
        thread.appendChild(roomBotMessage(e));
      } else if (e.kind === "bot_reply_error") {
        const x = roomBotMessage(e);
        $(".msg-body", x).classList.add("error");
        thread.appendChild(x);
      } else if (e.kind === "final_report") {
        thread.appendChild(roomFinalReport(e));
      } else if (e.kind === "confirm_request") {
        thread.appendChild(roomConfirm(e));
      } else if (e.kind === "system") {
        const s = el("div", "sys");
        s.innerHTML = "<b>系统</b> · " + esc(hhmm(e.at)) + " · " + esc(preview(e.text, 70));
        thread.appendChild(s);
      }
    }
    scrollThread(thread);
  }

  function memberLine(b) {
    const raw = String((b && (b.job || b.description)) || "群成员");
    return preview(raw.split(/[。\n]/)[0], 24);
  }

  function ctxSection(title, count) {
    const s = el("div", "ctx-sect");
    const h = el("h4", "", title + " ");
    h.appendChild(el("span", "", String(count)));
    s.appendChild(h);
    return s;
  }

  function renderRoomContext(r) {
    const scroll = $(".ctx-scroll", room);
    if (!scroll) return;
    scroll.innerHTML = "";
    const members = (r.members || []).map((id) => botById(id)).filter(Boolean);
    const st = taskStatsForRoom(r.id);
    const artifacts = artifactRowsForRoom(r);

    const memSect = ctxSection("成员", members.length);
    members.forEach((b) => {
      const row = el("div", "mem");
      const av = el("span", "av");
      setAvatar(av, b.name, b.id);
      const tx = el("div");
      const n = el("div", "n");
      n.appendChild(el("span", "dot"));
      n.appendChild(el("span", "", b.name || "未命名"));
      tx.appendChild(n);
      tx.appendChild(el("div", "s", memberLine(b)));
      row.appendChild(av);
      row.appendChild(tx);
      memSect.appendChild(row);
    });
    scroll.appendChild(memSect);

    const taskSect = ctxSection("任务", st.rows.length);
    if (!st.rows.length) {
      taskSect.appendChild(el("div", "ctx-empty", "还没有群任务"));
    } else {
      st.rows.slice().sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""))).slice(0, 6).forEach((t) => {
        const item = el("div", "ctx-item");
        const top = el("div", "top");
        top.appendChild(el("span", "chip " + (t.state === "done" ? "ok" : "warn"), t.state === "done" ? "完成" : "待拍板"));
        top.appendChild(el("span", "ti", t.title || t.task || "群任务"));
        item.appendChild(top);
        const sub = el("div", "sub");
        sub.appendChild(el("span", "", rowTime(t.created_at || t.waiting_since)));
        sub.appendChild(el("span", "", t.state === "done" ? (t.total || 0) + "/" + (t.total || 0) : "等你回复"));
        item.appendChild(sub);
        taskSect.appendChild(item);
      });
    }
    scroll.appendChild(taskSect);

    const artSect = ctxSection("产物", artifacts.length);
    if (!artifacts.length) {
      artSect.appendChild(el("div", "ctx-empty", "还没有落盘产物"));
    } else {
      artifacts.slice(0, 8).forEach((a) => {
        const file = el("div", "file clickable");
        const ic = el("span", "ic");
        ic.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
        const tx = el("div");
        tx.appendChild(el("div", "nm", a.name || "产物"));
        tx.appendChild(el("div", "mt", a.bytes ? Math.max(1, Math.round(a.bytes / 1024)) + " KB · 本地产物" : "本地产物"));
        file.appendChild(ic);
        file.appendChild(tx);
        file.addEventListener("click", () => openArtifact(a));
        artSect.appendChild(file);
      });
    }
    scroll.appendChild(artSect);
  }

  async function refreshRoom(roomId) {
    try {
      const res = await window.bitbot.rooms.list();
      const list = res && res.rooms ? (Array.isArray(res.rooms) ? res.rooms : res.rooms.rooms || []) : [];
      state.rooms = list;
      const r = list.find((x) => x && x.id === roomId);
      if (!r) return;
      setRoomHeader(r);
      renderRoomMessages(r);
      renderRoomContext(r);
      renderSidebars();
    } catch (_) {
      /* keep the painted rows */
    }
  }

  /* ------------------------------------------------------------ create flows */
  function freshInput(id, value) {
    const input = $("#" + id, overlays);
    if (input) input.value = value || "";
    return input;
  }

  async function reloadBots() {
    const r = await window.bitbot.bots.list().catch(() => null);
    if (r && Array.isArray(r.bots)) {
      state.bots = r.bots.filter((b) => b && b.id && !b.hidden);
      renderSidebars();
    }
  }

  async function openNewBot() {
    freshInput("nbName", "");
    freshInput("nbJob", "");
    freshInput("nbDesc", "");
    const count = $("#nbDescCount", overlays);
    if (count) count.textContent = "0 字";
    openOverlay("newbot");
    const name = $("#nbName", overlays);
    if (name) name.focus();
  }

  async function submitNewBot() {
    const name = ($("#nbName", overlays) || {}).value || "";
    const job = ($("#nbJob", overlays) || {}).value || "";
    const desc = ($("#nbDesc", overlays) || {}).value || "";
    const btn = $('[data-submit="newbot"]', overlays);
    if (btn) btn.disabled = true;
    const phrase =
      "create bot " + encodeURIComponent(name.trim() || "新 Bot") +
      " job=" + encodeURIComponent(job.trim()) +
      " description=" + encodeURIComponent(desc.trim());
    const r = await window.bitbot.bots.op({ phrase }).catch(() => null);
    if (btn) btn.disabled = false;
    if (!r || !r.ok) {
      toast("创建 Bot 失败：" + String((r && (r.error || (r.turn && r.turn.error))) || "unknown"));
      return;
    }
    closeOverlays();
    await reloadBots();
    toast("Bot 已创建");
  }

  const ng = { selected: [] };

  function renderNewGroup() {
    const selected = ng.selected;
    const chips = $("#ngChips", overlays);
    const list = $("#ngList", overlays);
    const count = $("#ngCount", overlays);
    const create = $("#ngCreate", overlays);
    if (!chips || !list) return;
    chips.innerHTML = "";
    selected.forEach((id) => {
      const bot = botById(id);
      if (!bot) return;
      const chip = el("span", "ng-chip");
      chip.appendChild(document.createTextNode(bot.name || "Bot"));
      const x = el("button", "", "×");
      x.type = "button";
      x.addEventListener("click", () => {
        ng.selected = ng.selected.filter((v) => v !== id);
        renderNewGroup();
      });
      chip.appendChild(x);
      chips.appendChild(chip);
    });
    const q = (($("#ngSearch", overlays) || {}).value || "").trim().toLowerCase();
    const rows = state.bots.filter((b) => !q || String(b.name || "").toLowerCase().includes(q) || String(b.job || "").toLowerCase().includes(q));
    list.innerHTML = "";
    if (!rows.length) {
      list.appendChild(el("div", "ng-empty", "没有匹配的 Bot"));
    } else {
      rows.forEach((b) => {
        const row = el("button", "ng-row");
        row.type = "button";
        const av = el("span", "av");
        setAvatar(av, b.name, b.id);
        const tx = el("span", "tx");
        tx.appendChild(el("span", "nm", b.name || "Bot"));
        tx.appendChild(el("span", "rl", memberLine(b)));
        const add = el("span", "add", selected.includes(b.id) ? "已加入" : ng.selected.length >= 6 ? "已满 6 人" : "加入");
        row.appendChild(av);
        row.appendChild(tx);
        row.appendChild(add);
        row.addEventListener("click", () => {
          if (selected.includes(b.id)) ng.selected = ng.selected.filter((v) => v !== b.id);
          else if (ng.selected.length < 6) ng.selected.push(b.id);
          else toast("一个群最多 6 位成员");
          renderNewGroup();
        });
        list.appendChild(row);
      });
    }
    if (count) count.textContent = selected.length + " / 6";
    if (create) create.disabled = selected.length < 2;
  }

  function openNewGroup() {
    ng.selected = [];
    freshInput("ngName", "");
    const search = freshInput("ngSearch", "");
    renderNewGroup();
    openOverlay("newgroup");
    if (search) search.focus();
  }

  async function submitNewGroup() {
    if (ng.selected.length < 2) {
      toast("至少选 2 位成员");
      return;
    }
    const title = (($("#ngName", overlays) || {}).value || "").trim();
    const btn = $("#ngCreate", overlays);
    if (btn) btn.disabled = true;
    const phrase = "create group chat bots=" + ng.selected.join(",") + " title=" + encodeURIComponent(title);
    const r = await window.bitbot.bots.op({ phrase }).catch(() => null);
    if (btn) btn.disabled = false;
    if (!r || !r.ok) {
      toast("建群失败：" + String((r && (r.error || (r.turn && r.turn.error))) || "unknown"));
      return;
    }
    closeOverlays();
    await reloadRooms();
    const sc = $(".screen.on");
    if (sc) setTab(sc, "groups");
    toast("群组已创建");
  }

  async function reloadRooms() {
    const r = await window.bitbot.rooms.list().catch(() => null);
    const list = r && r.rooms ? (Array.isArray(r.rooms) ? r.rooms : r.rooms.rooms || []) : [];
    state.rooms = list;
    renderSidebars();
  }

  /* ------------------------------------------------------------------ send */
  async function ensureSession(bot) {
    let ses = latestSessionForBot(bot);
    if (ses) return ses;
    const cr = await window.bitbot.sessions.create((bot && bot.name ? bot.name : "Bit Bot") + " · DM");
    if (!cr || !cr.ok || !cr.session) throw new Error((cr && cr.error) || "create session failed");
    state.sessions.unshift({
      id: cr.session.id,
      title: cr.session.title,
      updated_at: cr.session.updated_at || cr.session.created_at,
      message_count: 0,
      preview: "",
    });
    return latestSessionForBot(bot);
  }

  async function sendDm(text) {
    if (state.sending) return;
    const bot = botById(state.activeBotId);
    if (!bot) return;
    state.sending = true;
    const thread = threadOf(dm);
    const ses = await ensureSession(bot);
    state.activeSessionId = ses.id;
    const now = new Date().toISOString();
    addDay(thread, now);
    const um = el("div", "msg user");
    const main = el("div", "msg-main");
    const bubble = el("div", "bubble", text);
    const meta = el("div", "meta");
    meta.appendChild(el("span", "", hhmm(now)));
    meta.appendChild(el("span", "tick", "·"));
    main.appendChild(bubble);
    main.appendChild(meta);
    um.appendChild(main);
    thread.appendChild(um);
    scrollThread(thread);

    const stream = el("div", "msg bot streaming");
    stream.appendChild(msgAvatar(bot.name, bot.id));
    const sm = el("div", "msg-main");
    const head = el("div", "msg-head");
    head.appendChild(el("span", "msg-name", bot.name || "Bit Bot"));
    head.appendChild(el("span", "msg-role", bot.job || bot.description || "通用助手"));
    head.appendChild(el("span", "msg-time", hhmm(now)));
    sm.appendChild(head);
    const body = el("div", "msg-body");
    sm.appendChild(body);
    stream.appendChild(sm);
    thread.appendChild(stream);
    scrollThread(thread);
    state.stream = { el: stream, body, sessionId: ses.id };

    let result = null;
    try {
      result = await window.bitbot.turn(text, { sessionId: ses.id, botId: bot.id, enter_epoch_ms: Date.now() });
    } catch (err) {
      result = { ok: false, error: String((err && err.message) || err) };
    }
    state.stream = null;
    state.sending = false;
    if (result && result.ok === false) {
      body.textContent = "发送失败：" + String(result.error || "unknown");
      stream.classList.remove("streaming");
    }
    try {
      const got = await window.bitbot.sessions.get(ses.id);
      if (got && got.session) renderDmMessages(got.session.messages || []);
      const list = await window.bitbot.sessions.list();
      if (list && Array.isArray(list.sessions)) {
        state.sessions = list.sessions;
        renderSidebars();
      }
    } catch (_) {
      /* leave the optimistic messages */
    }
  }

  async function sendRoom(text) {
    if (state.sending) return;
    const r = state.rooms.find((x) => x.id === state.activeRoomId);
    if (!r) return;
    state.sending = true;
    const thread = threadOf(room);
    addDay(thread, new Date().toISOString());
    thread.appendChild(roomUserMessage({ text, at: new Date().toISOString() }));
    const working = el("div", "room-working");
    working.innerHTML = "<i></i>群成员正在处理这条消息";
    thread.appendChild(working);
    scrollThread(thread);
    let result = null;
    try {
      result = await window.bitbot.rooms.orchestrate({ room_id: r.id, text });
    } catch (err) {
      result = { ok: false, error: String((err && err.message) || err) };
    }
    state.sending = false;
    if (working.parentNode) working.remove();
    if (result && result.ok === false) toast("群消息失败：" + String(result.error || "unknown"));
    await refreshRoom(r.id);
  }

  function composerInput(screen) {
    return $(".pill .input", screen);
  }

  function setComposerBusy(screen, busy) {
    const send = $(".pill .send", screen);
    if (send) send.disabled = !!busy;
  }

  function wireComposer(screen, sendFn) {
    const input = composerInput(screen);
    if (!input) return;
    input.setAttribute("contenteditable", "true");
    input.setAttribute("role", "textbox");
    input.setAttribute("aria-label", "输入消息");
    input.spellcheck = false;
    input.addEventListener("paste", (ev) => {
      ev.preventDefault();
      const text = (ev.clipboardData || window.clipboardData).getData("text/plain");
      document.execCommand("insertText", false, text);
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        const text = input.textContent.trim();
        if (!text) return;
        input.textContent = "";
        sendFn(text);
      }
    });
    input.addEventListener("input", () => {
      const send = $(".pill .send", screen);
      if (send) send.disabled = !input.textContent.trim() && !state.sending;
    });
    const plus = $(".pill .plus", screen);
    if (plus) {
      plus.addEventListener("click", () => {
        const pop = $("#popRoot [data-pop='attach']");
        if (pop) pop.classList.add("on");
        const attach = pop;
        if (attach) {
          const r = plus.getBoundingClientRect();
          attach.style.left = Math.max(12, r.left) + "px";
          attach.style.top = Math.max(12, r.top - attach.offsetHeight - 10) + "px";
        }
      });
    }
    const send = $(".pill .send", screen);
    if (send) {
      send.addEventListener("click", () => {
        const text = input.textContent.trim();
        if (!text) return;
        input.textContent = "";
        sendFn(text);
      });
    }
  }

  /* --------------------------------------------------------------- overlays */
  function openOverlay(name) {
    if (!overlays) return;
    $$(".ov", overlays).forEach((o) => o.classList.toggle("on", o.getAttribute("data-ov") === name));
  }

  function closeOverlays() {
    if (!overlays) return;
    $$(".ov", overlays).forEach((o) => o.classList.remove("on"));
    $$(".pop.on").forEach((o) => o.classList.remove("on"));
  }

  function wireOverlays() {
    if (!overlays) return;
    $$('[data-close="all"]', overlays).forEach((b) => b.addEventListener("click", closeOverlays));
    $$(".ov .ov-x", overlays).forEach((b) => b.addEventListener("click", closeOverlays));
    $$(".set-nav button[data-set]", overlays).forEach((b) => {
      b.addEventListener("click", () => {
        $$(".set-nav button[data-set]", overlays).forEach((x) => x.classList.toggle("on", x === b));
        $$("[data-setpane]", overlays).forEach((p) => p.classList.toggle("on", p.getAttribute("data-setpane") === b.dataset.set));
      });
    });
    $$("[data-open]", document).forEach((b) => {
      b.addEventListener("click", () => openOverlay(b.dataset.open));
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeOverlays();
    });
  }

  /* ----------------------------------------------------------------- wiring */
  function wireChrome() {
    $$('[data-tab]', document).forEach((b) => {
      b.addEventListener("click", () => setTab(b.closest(".screen"), b.dataset.tab));
    });

    $$('.screen .rail-item', document).forEach((b) => {
      const label = $("span", b);
      const text = label ? label.textContent.trim() : "";
      if (text === "设置") {
        b.addEventListener("click", () => openOverlay("settings"));
      } else if (text === "对话") {
        b.addEventListener("click", () => {
          const bot = botById(state.activeBotId) || state.bots.find((x) => x.pinned) || state.bots[0];
          if (bot) openDm(bot);
        });
      } else if (text === "指挥") {
        b.addEventListener("click", () => toast("指挥台在下一轮接"));
      }
    });

    const ctxBtn = $('.head-actions .ctx-toggle', room);
    if (ctxBtn) {
      ctxBtn.addEventListener("click", () => {
        const body = $(".body", room);
        setCtx(!body.classList.contains("with-ctx"));
      });
    }
    const ctxClose = $(".ctx-head .icon-btn", room);
    if (ctxClose) ctxClose.addEventListener("click", () => setCtx(false));

    $$(".screen").forEach((screen) => {
      const isDm = screen.getAttribute("data-screen") === "dm";
      const plus = $('.tb-side .icon-btn[title="新建对话"]', screen);
      if (plus) plus.addEventListener("click", () => (isDm ? openNewBot() : openNewGroup()));
      const create = $(".list-foot .create", screen);
      if (create) create.addEventListener("click", () => (isDm ? openNewBot() : openNewGroup()));
      const newGroup = $('.filters[data-for="groups"] .mng', screen);
      if (newGroup) newGroup.addEventListener("click", openNewGroup);
    });

    $$(".nb-tpl button", overlays).forEach((b) => {
      b.addEventListener("click", () => {
        freshInput("nbName", b.dataset.name || "");
        freshInput("nbJob", b.dataset.job || "");
        freshInput("nbDesc", b.dataset.desc || "");
        const count = $("#nbDescCount", overlays);
        if (count) count.textContent = String((b.dataset.desc || "").length) + " 字";
      });
    });

    $$('[data-submit="newbot"]', overlays).forEach((b) => b.addEventListener("click", submitNewBot));
    $$('[data-submit="newgroup"]', overlays).forEach((b) => b.addEventListener("click", submitNewGroup));
    const ngSearch = $("#ngSearch", overlays);
    if (ngSearch) ngSearch.addEventListener("input", renderNewGroup);
    const nbDesc = $("#nbDesc", overlays);
    if (nbDesc) {
      nbDesc.addEventListener("input", () => {
        const count = $("#nbDescCount", overlays);
        if (count) count.textContent = String(nbDesc.value.length) + " 字";
      });
    }
    $$(".ctx-foot .danger", document).forEach((b) => {
      b.addEventListener("click", () => toast("退出群聊还没有真实接口，先不假装执行"));
    });
  }

  function wireEvents() {
    if (window.bitbot.onLlmStream) {
      window.bitbot.onLlmStream((chunk) => {
        if (!chunk || !state.stream) return;
        if (chunk.session_id && state.stream.sessionId && chunk.session_id !== state.stream.sessionId) return;
        const body = state.stream.body;
        if (!body) return;
        if (chunk.phase === "delta" || chunk.phase === "partial" || chunk.phase === "end") {
          body.textContent = String(chunk.partial || body.textContent + (chunk.text || ""));
          const thread = threadOf(dm);
          if (thread) scrollThread(thread);
        }
        if (chunk.phase === "error") {
          body.textContent = "发送失败：" + String(chunk.error || "unknown");
          state.stream.el.classList.remove("streaming");
        }
      });
    }
    if (window.bitbot.rooms && window.bitbot.rooms.onRoomUpdated) {
      let t = null;
      window.bitbot.rooms.onRoomUpdated((ev) => {
        if (!ev || !ev.room_id || ev.room_id !== state.activeRoomId) return;
        clearTimeout(t);
        t = setTimeout(() => refreshRoom(ev.room_id), 350);
      });
    }
    if (window.bitbot.rooms && window.bitbot.rooms.onRoomsChanged) {
      window.bitbot.rooms.onRoomsChanged(() => {
        window.bitbot.rooms.list().then((res) => {
          const list = res && res.rooms ? (Array.isArray(res.rooms) ? res.rooms : res.rooms.rooms || []) : [];
          state.rooms = list;
          renderSidebars();
        }).catch(() => {});
      });
    }
    if (window.bitbot.onSessionsChanged) {
      window.bitbot.onSessionsChanged((list) => {
        if (Array.isArray(list)) {
          state.sessions = list;
          renderSidebars();
        }
      });
    }
  }

  function clearMockRows() {
    [dm, room].forEach((screen) => {
      const botPane = $('[data-pane="bots"]', screen);
      const groupPane = $('[data-pane="groups"]', screen);
      if (botPane) botPane.innerHTML = "";
      if (groupPane) groupPane.innerHTML = "";
    });
    [dm, room].forEach((screen) => {
      const thread = threadOf(screen);
      if (thread) thread.innerHTML = "";
    });
  }

  function hideFakeChrome() {
    $$(".rail-item .badge", document).forEach((b) => (b.style.display = "none"));
    $$(".winlights", document).forEach((x) => (x.style.display = "none"));
    $$(".pill .files, .pill .tok, .pill .stream-note", document).forEach((x) => x.remove());
    const arrow = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 19.5V5"/><path d="M5.8 11.2 12 5l6.2 6.2"/></svg>';
    $$(".pill .send", document).forEach((b) => {
      b.classList.remove("stop");
      b.title = "发送";
      b.innerHTML = arrow;
    });
  }

  async function boot() {
    hideFakeChrome();
    clearMockRows();
    wireOverlays();
    wireChrome();
    wireComposer(dm, sendDm);
    wireComposer(room, sendRoom);
    setComposerBusy(dm, false);
    setComposerBusy(room, false);

    try {
      await window.bitbot.boot();
    } catch (_) {
      /* the list APIs still work; boot banner was a legacy surface */
    }

    const results = await Promise.allSettled([
      window.bitbot.bots.list(),
      window.bitbot.sessions.list(),
      window.bitbot.rooms.list(),
      window.bitbot.tasks.list(),
    ]);
    const botRes = results[0].status === "fulfilled" ? results[0].value : null;
    const sesRes = results[1].status === "fulfilled" ? results[1].value : null;
    const roomRes = results[2].status === "fulfilled" ? results[2].value : null;
    const taskRes = results[3].status === "fulfilled" ? results[3].value : null;

    state.bots = (botRes && Array.isArray(botRes.bots) ? botRes.bots : []).filter((b) => b && b.id && !b.hidden);
    state.sessions = (sesRes && Array.isArray(sesRes.sessions) ? sesRes.sessions : []);
    state.activeSessionId = (sesRes && sesRes.active_id) || "";
    state.rooms = roomRes && roomRes.rooms ? (Array.isArray(roomRes.rooms) ? roomRes.rooms : roomRes.rooms.rooms || []) : [];
    state.tasks = (taskRes && Array.isArray(taskRes.tasks) ? taskRes.tasks : []);

    renderSidebars();
    wireEvents();

    const bitBot = state.bots.find((b) => b.name === "Bit Bot") || state.bots.find((b) => b.pinned) || state.bots[0];
    if (bitBot) {
      await openDm(bitBot);
    } else {
      renderDmMessages([]);
    }

    const roomTarget = state.rooms.find((r) => r.title === "今日头条自媒体团队") || state.rooms[0];
    if (roomTarget) {
      renderGroupPane(room, state.activeRoomId);
    }
  }

  boot().catch((err) => {
    const thread = threadOf(dm);
    if (thread) {
      thread.innerHTML = "";
      const s = el("div", "sys");
      s.textContent = "启动失败：" + String((err && err.message) || err);
      thread.appendChild(s);
    }
  });
})();
