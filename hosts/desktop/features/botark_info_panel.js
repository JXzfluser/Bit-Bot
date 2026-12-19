/* botark_info_panel.js — 第 196 轮：BotArk InfoPanel 复刻（右侧 300px 详情抽屉）
 *
 * 对照来源（/tmp/botark/src/renderer/src/）：
 *   components/layout/AppShell.tsx  → aside 300px 弹性列，border-left hairline，bg-main
 *   components/chat/ChatHeader.tsx  → 对话头居中胶囊是「进入详情」的入口（点击 toggleInfoPanel）
 *   components/info/InfoPanel.tsx   → PaneHeader（仅右侧关闭图标）+ BotHero（头像/名/状态点·平台）
 *                                      + 分段 Tabs（bg-hover 槽 + 滑块 thumb）+ Collapsible Section
 *   components/info/Section.tsx     → 折叠标题行（chevron 旋转 / 计数胶囊 / hover tint）+ 圆角卡
 *
 * 交互：单聊里点对话头胶囊开合；Esc / 再点胶囊 / 关闭按钮收起；与既有右栏（body[data-panel]）互斥。
 * 数据：只读既有真实接口 —— bots.detail / memory.list / activity.list / agents.state / bots.notify；
 *       读不到就给诚实空态 / 错误态，不编造数字。
 * 文案：全部走 i18n_dict.js 的 arkIp* 三语键。
 * 不改 app_main.js（AH-05 基线）、不改既有 id。
 */
(function () {
  "use strict";

  var ROOT_ID = "ark-info";
  var TABS = ["overview", "activity", "memory"];
  var SECTION_KEY = "bb.ark.ip.sections";

  var state = {
    open: false,
    botId: "",
    tab: "overview",
    seq: 0,
    loading: false,
    failed: false,
    data: null,
    bound: false,
  };

  /* ---------- 小工具 ---------- */
  function T(key, params) {
    var dict = (window.__bitbotI18nDict) || {};
    var lang = "";
    try { lang = String(document.documentElement.lang || ""); } catch (_) { lang = ""; }
    var d = dict[lang] || dict["zh-CN"] || {};
    var s = d[key];
    if (s == null) s = (dict["zh-CN"] || {})[key];
    if (s == null) s = key;
    if (params) {
      s = s.replace(/\{\{\s*(\w+)\s*\}\}|\{\s*(\w+)\s*\}/g, function (m, a, b) {
        var v = params[a || b];
        return v == null ? m : String(v);
      });
    }
    return s;
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function clear(n) { if (n) n.textContent = ""; }
  function svgClose() {
    return '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  }
  function svgChevron() {
    return '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  }
  function svgPencil() {
    return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
  }
  function svgXSmall() {
    return '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  }
  /* 与 app_main 的保存表单同一套编码：空格 → "+"（Host 反向还原） */
  function encField(v) { return String(v == null ? "" : v).replace(/ +/g, "+"); }
  function refreshSidebar() {
    try {
      if (window.__botIdentity && typeof window.__botIdentity.refreshSidebar === "function") {
        window.__botIdentity.refreshSidebar();
      }
    } catch (_) { /* 侧栏刷新失败不拦详情更新 */ }
  }
  function fmtTime(v) {
    if (!v) return "";
    var d = new Date(v);
    if (isNaN(d.getTime())) return "";
    try { return d.toLocaleString([], { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); }
    catch (_) { return d.toISOString().slice(5, 16).replace("T", " "); }
  }
  function readOpenMap() {
    try { return JSON.parse(localStorage.getItem(SECTION_KEY) || "{}") || {}; } catch (_) { return {}; }
  }
  function isSectionOpen(id, fallback) {
    var map = readOpenMap();
    return typeof map[id] === "boolean" ? map[id] : fallback;
  }
  function setSectionOpen(id, open) {
    try {
      var map = readOpenMap();
      map[id] = !!open;
      localStorage.setItem(SECTION_KEY, JSON.stringify(map));
    } catch (_) { /* 存不了就只在本次会话里生效 */ }
  }

  /* ---------- DOM 骨架（一次建好，之后只重绘内容） ---------- */
  function ensureDom() {
    var root = document.getElementById(ROOT_ID);
    if (root) return root;
    root = el("aside");
    root.id = ROOT_ID;
    root.setAttribute("role", "complementary");
    root.setAttribute("aria-label", T("arkIpDetails"));

    var head = el("div", "ark-ip-head");
    var closeBtn = el("button", "ark-ip-close");
    closeBtn.type = "button";
    closeBtn.id = "ark-ip-close";
    closeBtn.setAttribute("aria-label", T("arkIpClose"));
    closeBtn.title = T("arkIpCloseTitle");
    closeBtn.innerHTML = svgClose();
    closeBtn.addEventListener("click", function () { close(); });
    head.appendChild(closeBtn);
    root.appendChild(head);

    var scroll = el("div", "ark-ip-scroll");
    var hero = el("div", "ark-ip-hero");
    hero.id = "ark-ip-hero";
    scroll.appendChild(hero);
    var heroNote = el("div", "ark-ip-note ark-ip-hero-note");
    heroNote.id = "ark-ip-hero-note";
    heroNote.setAttribute("role", "status");
    scroll.appendChild(heroNote);

    var tabs = el("div", "ark-ip-tabs");
    tabs.id = "ark-ip-tabs";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", T("arkIpDetails"));
    var thumb = el("span", "ark-ip-thumb");
    thumb.id = "ark-ip-thumb";
    thumb.setAttribute("aria-hidden", "true");
    tabs.appendChild(thumb);
    var labels = { overview: "arkIpOverview", activity: "arkIpActivity", memory: "arkIpMemory" };
    TABS.forEach(function (id) {
      var b = el("button", "ark-ip-tab", T(labels[id]));
      b.type = "button";
      b.setAttribute("role", "tab");
      b.dataset.arkTab = id;
      b.setAttribute("aria-selected", id === state.tab ? "true" : "false");
      b.tabIndex = id === state.tab ? 0 : -1;
      b.addEventListener("click", function () { switchTab(id); });
      tabs.appendChild(b);
    });
    tabs.addEventListener("keydown", function (ev) {
      if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
      var order = Array.prototype.slice.call(tabs.querySelectorAll(".ark-ip-tab"));
      var cur = -1;
      for (var i = 0; i < order.length; i++) if (order[i].getAttribute("aria-selected") === "true") cur = i;
      var next = order[(cur + (ev.key === "ArrowRight" ? 1 : order.length - 1)) % order.length];
      if (next) { switchTab(next.dataset.arkTab); next.focus(); }
      ev.preventDefault();
    });
    scroll.appendChild(tabs);

    var body = el("div", "ark-ip-body");
    body.id = "ark-ip-body";
    body.setAttribute("role", "tabpanel");
    scroll.appendChild(body);

    root.appendChild(scroll);
    document.body.appendChild(root);
    if (!state.bound) {
      state.bound = true;
      window.addEventListener("resize", function () { if (state.open) positionThumb(); });
      /* 列宽从 0 → 300px 的同一帧里量出来的是压扁的中间值：跟着 tabs 的尺寸变化重摆滑块 */
      try {
        if (typeof ResizeObserver === "function") {
          var ro = new ResizeObserver(function () { if (state.open) positionThumb(); });
          ro.observe(document.getElementById("ark-ip-tabs"));
        }
      } catch (_) {}
    }
    return root;
  }

  function switchTab(id) {
    if (TABS.indexOf(id) < 0 || state.tab === id) return;
    state.tab = id;
    syncTabs();
    renderBody();
    positionThumb();
  }
  function syncTabs() {
    var tabs = document.getElementById("ark-ip-tabs");
    if (!tabs) return;
    Array.prototype.forEach.call(tabs.querySelectorAll(".ark-ip-tab"), function (b) {
      var on = b.dataset.arkTab === state.tab;
      b.setAttribute("aria-selected", on ? "true" : "false");
      b.tabIndex = on ? 0 : -1;
    });
    var body = document.getElementById("ark-ip-body");
    if (body) body.dataset.arkTab = state.tab;
  }
  function positionThumb() {
    var tabs = document.getElementById("ark-ip-tabs");
    var thumb = document.getElementById("ark-ip-thumb");
    if (!tabs || !thumb) return;
    var active = tabs.querySelector('.ark-ip-tab[aria-selected="true"]');
    if (!active) return;
    thumb.style.width = active.offsetWidth + "px";
    thumb.style.transform = "translateX(" + active.offsetLeft + "px)";
  }

  /* ---------- 状态与开关 ---------- */
  function dmActive() {
    if (document.body.classList.contains("v16-room-active")) return false;
    if (document.body.classList.contains("v16-view-rooms")) return false;
    var rt = document.getElementById("v16-room-title");
    if (rt && !rt.hidden) return false;
    var cmd = document.getElementById("v16-cmd-block");
    if (cmd && !cmd.hidden) return false;
    return true;
  }
  function currentBotId() {
    var pill = document.getElementById("bot-pill");
    var id = pill && pill.dataset ? String(pill.dataset.botId || "") : "";
    return id;
  }
  function otherPanelsQuiet() {
    try {
      if (window.__appRailCtx && typeof window.__appRailCtx.panel === "function") {
        if (window.__appRailCtx.panel() !== "none" && typeof window.__appRailCtx.setPanel === "function") {
          window.__appRailCtx.setPanel("none");
        }
      }
      if (document.body.dataset.gp === "open") {
        var c = document.getElementById("gp-panel-close");
        if (c) c.click();
      }
    } catch (_) { /* 关不掉旧的也不拦着开新面板 */ }
  }
  function setCapsuleExpanded(on) {
    var cap = document.querySelector("#main #v16-chat-head .v16-id-block");
    if (cap) cap.setAttribute("aria-expanded", on ? "true" : "false");
  }

  function open(botId) {
    var id = String(botId || currentBotId() || "").trim();
    if (!id) return;
    ensureDom();
    var switched = state.botId !== id;
    state.botId = id;
    if (switched) { state.tab = "overview"; state.data = null; }
    state.open = true;
    otherPanelsQuiet();
    document.body.classList.add("ark-info-open");
    syncTabs();
    setCapsuleExpanded(true);
    positionThumb();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(positionThumb);
    load();
  }
  function close() {
    if (!state.open && !document.body.classList.contains("ark-info-open")) return;
    state.open = false;
    state.seq++; // 让在途请求的回包作废
    document.body.classList.remove("ark-info-open");
    setCapsuleExpanded(false);
  }
  function toggle() {
    if (state.open) { close(); return; }
    open(currentBotId());
  }

  /* ---------- 取数（真实接口，失败给错误态） ---------- */
  async function load() {
    var seq = ++state.seq;
    var id = state.botId;
    state.loading = true;
    state.failed = false;
    renderHero(null);
    renderBody();
    positionThumb();
    var bb = window.bitbot || {};
    var detail = null, memory = null, activity = null, agent = null;
    try { detail = await bb.bots.detail(id); } catch (_) { detail = null; }
    function callSafe(fn) {
      try { return Promise.resolve(fn()).catch(function () { return null; }); }
      catch (_) { return Promise.resolve(null); }
    }
    var rest = await Promise.all([
      callSafe(function () { return bb.memory && bb.memory.list ? bb.memory.list({ bot_id: id }) : null; }),
      callSafe(function () { return bb.activity && bb.activity.list ? bb.activity.list({ bot_id: id, limit: 8 }) : null; }),
      callSafe(function () { return bb.agents && bb.agents.state ? bb.agents.state({ bot_id: id }) : null; }),
    ]);
    if (seq !== state.seq) return;
    memory = rest[0]; activity = rest[1]; agent = rest[2];
    state.loading = false;
    if (!detail || !detail.ok || !detail.bot) {
      state.failed = true;
      state.data = null;
    } else {
      state.data = {
        detail: detail,
        memory: (memory && memory.ok) ? memory : null,
        activity: (activity && activity.ok !== false && Array.isArray(activity.actions)) ? activity : null,
        agent: (agent && agent.ok && agent.state) ? agent.state : null,
      };
    }
    renderHero(state.data);
    renderBody();
    positionThumb();
  }

  /* ---------- Hero：头像 + 名 + 状态点 · 平台/团队（BotArk BotHero） ---------- */
  function statusInfo(data) {
    var st = data && data.agent ? String(data.agent.status || "") : "";
    if (!data) return { cls: "is-muted", text: T("arkIpStatusOffline") };
    if (st === "running" || st === "busy" || st === "working" || st === "thinking") return { cls: "is-accent", text: T("arkIpStatusBusy") };
    if (st === "error" || st === "failed") return { cls: "is-bad", text: T("arkIpStatusError") };
    if (st === "offline" || !st) return { cls: "is-muted", text: T("arkIpStatusOffline") };
    return { cls: "is-good", text: T("arkIpStatusIdle") };
  }
  function renderHero(data) {
    var hero = document.getElementById("ark-ip-hero");
    if (!hero) return;
    clear(hero);
    var bot = data && data.detail && data.detail.bot ? data.detail.bot : null;
    if (!bot) {
      hero.appendChild(el("span", "ark-ip-avatar is-empty", "·"));
      var t = el("div", "ark-ip-hero-txt");
      t.appendChild(el("p", "ark-ip-name", state.loading ? T("arkIpLoading") : T("arkIpDetails")));
      hero.appendChild(t);
      return;
    }
    var av = el("span", "ark-ip-avatar");
    if (bot.avatar_data_url) {
      var img = document.createElement("img");
      img.src = bot.avatar_data_url;
      img.alt = "";
      av.appendChild(img);
    } else {
      av.textContent = String(bot.name || "B").trim().slice(0, 1) || "B";
    }
    hero.appendChild(av);
    var txt = el("div", "ark-ip-hero-txt");
    txt.appendChild(el("p", "ark-ip-name", bot.name || bot.id || ""));
    var st = statusInfo(data);
    var line = el("p", "ark-ip-status");
    line.appendChild(el("span", "ark-ip-dot " + st.cls));
    line.appendChild(el("span", "ark-ip-status-txt", st.text));
    line.appendChild(el("span", "ark-ip-sep", "·"));
    line.appendChild(el("span", "ark-ip-plat", bot.group ? String(bot.group) : T("arkIpPlatform")));
    txt.appendChild(line);
    hero.appendChild(txt);
    var rename = el("button", "ark-ip-iconbtn ark-ip-rename");
    rename.type = "button";
    rename.id = "ark-ip-rename";
    rename.setAttribute("aria-label", T("arkIpRename"));
    rename.title = T("arkIpRename");
    rename.innerHTML = svgPencil();
    rename.addEventListener("click", function () { startRename(bot); });
    hero.appendChild(rename);
  }

  /* ---------- Hero 重命名（BotArk BotHero 的铅笔 + InlineEdit） ---------- */
  var heroNoteTimer = 0;
  function heroNote(text, kind) {
    var n = document.getElementById("ark-ip-hero-note");
    if (!n) return;
    if (heroNoteTimer) { clearTimeout(heroNoteTimer); heroNoteTimer = 0; }
    n.textContent = text || "";
    n.dataset.kind = kind || "";
    if (text) {
      heroNoteTimer = setTimeout(function () {
        var cur = document.getElementById("ark-ip-hero-note");
        if (cur) { cur.textContent = ""; cur.dataset.kind = ""; }
        heroNoteTimer = 0;
      }, 3500);
    }
  }
  function startRename(bot) {
    var hero = document.getElementById("ark-ip-hero");
    if (!hero || !bot) return;
    var nameEl = hero.querySelector(".ark-ip-name");
    if (!nameEl || hero.querySelector(".ark-ip-name-input")) return;
    var pencil = hero.querySelector(".ark-ip-rename");
    if (pencil) pencil.disabled = true;
    var input = document.createElement("input");
    input.type = "text";
    input.className = "ark-ip-name-input";
    input.value = String(bot.name || "");
    input.maxLength = 60;
    input.placeholder = T("arkIpRenamePh");
    input.setAttribute("aria-label", T("arkIpRename"));
    nameEl.replaceWith(input);
    input.focus();
    try { input.select(); } catch (_) {}
    var done = false;
    function cancel() {
      if (done) return; done = true;
      renderHero(state.data);
    }
    async function commit() {
      if (done) return;
      var next = String(input.value || "").trim();
      if (!next || next === String(bot.name || "")) { cancel(); return; }
      done = true;
      input.disabled = true;
      var phrase = "update bot " + state.botId + " name=" + encField(next) +
        " job=" + encField(bot.job || "") + " description=" + encField(bot.description || "");
      var r = null;
      try { r = await window.bitbot.bots.op({ phrase: phrase }); } catch (_) { r = null; }
      if (r && r.ok) {
        await load();
        heroNote(T("arkIpRenameSaved", { name: next }), "ok");
        refreshSidebar();
      } else {
        heroNote(T("arkIpRenameFail"), "bad");
        renderHero(state.data);
      }
    }
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); commit(); }
      else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); cancel(); }
    });
    input.addEventListener("blur", function () { commit(); });
  }

  /* ---------- 分区组件（BotArk Section：折叠头 + 圆角卡） ---------- */
  function buildSection(id, titleText, count, defaultOpen, fill) {
    var sec = el("section", "ark-ip-sec");
    var open = isSectionOpen(id, defaultOpen);
    var head = el("button", "ark-ip-sec-head");
    head.type = "button";
    head.setAttribute("aria-expanded", open ? "true" : "false");
    var chev = el("span", "ark-ip-sec-chev" + (open ? " is-open" : ""));
    chev.innerHTML = svgChevron();
    head.appendChild(chev);
    head.appendChild(el("span", "ark-ip-sec-title", titleText));
    if (count != null && count > 0) head.appendChild(el("span", "ark-ip-sec-count", String(count)));
    sec.appendChild(head);
    var card = el("div", "ark-ip-sec-card");
    if (!open) { card.hidden = true; sec.classList.add("is-collapsed"); }
    sec.appendChild(card);
    head.addEventListener("click", function () {
      open = !open;
      head.setAttribute("aria-expanded", open ? "true" : "false");
      chev.classList.toggle("is-open", open);
      card.hidden = !open;
      sec.classList.toggle("is-collapsed", !open);
      setSectionOpen(id, open);
    });
    if (fill) fill(card);
    return sec;
  }
  function buildEmpty(text) {
    return el("div", "ark-ip-empty", text);
  }
  function buildTile(value, label) {
    var t = el("div", "ark-ip-tile");
    t.appendChild(el("span", "ark-ip-tile-v", value == null ? "—" : String(value)));
    t.appendChild(el("span", "ark-ip-tile-l", label));
    return t;
  }

  /* ---------- 概览 ---------- */
  function renderOverview(body, data) {
    var detail = data.detail;
    var bot = detail.bot || {};
    var tiles = el("div", "ark-ip-tiles");
    tiles.appendChild(buildTile(detail.sessions_total, T("arkIpStatSessions")));
    tiles.appendChild(buildTile(detail.routines_active != null ? detail.routines_active : (detail.routines_total || 0), T("arkIpStatRoutines")));
    tiles.appendChild(buildTile(detail.memory_entries != null ? detail.memory_entries : 0, T("arkIpStatMemory")));
    body.appendChild(tiles);

    body.appendChild(buildSection("about", T("arkIpAbout"), null, true, function (card) {
      var has = (bot.description || bot.job) && String(bot.description || bot.job).trim();
      if (!has) { card.appendChild(buildEmpty(T("arkIpNoAbout"))); return; }
      if (bot.job) card.appendChild(el("div", "ark-ip-about-job", bot.job));
      if (bot.description) card.appendChild(el("div", "ark-ip-about-desc", bot.description));
    }));

    body.appendChild(buildSection("notify", T("arkIpNotify"), null, true, function (card) {
      var row = el("div", "ark-ip-notify-row");
      var copy = el("div", "ark-ip-notify-copy");
      copy.appendChild(el("div", "ark-ip-notify-label", T("arkIpNotify")));
      copy.appendChild(el("div", "ark-ip-notify-hint", T("arkIpNotifyHint")));
      row.appendChild(copy);
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.id = "ark-ip-notify";
      cb.className = "ark-ip-notify-cb";
      cb.checked = !!detail.notifications;
      cb.setAttribute("aria-label", T("arkIpNotify"));
      row.appendChild(cb);
      card.appendChild(row);
      var note = el("div", "ark-ip-note");
      note.setAttribute("role", "status");
      card.appendChild(note);
      cb.addEventListener("change", async function () {
        var want = Boolean(cb.checked);
        cb.disabled = true;
        var r = null;
        try { r = await window.bitbot.bots.notify(state.botId, want); } catch (_) { r = null; }
        cb.disabled = false;
        if (r && r.ok) {
          detail.notifications = want;
          note.textContent = T("arkIpNotifySaved", { v: T(want ? "arkIpNotifyOn" : "arkIpNotifyOff") });
          note.dataset.kind = "ok";
        } else {
          cb.checked = !want;
          note.textContent = T("arkIpNotifyFail");
          note.dataset.kind = "bad";
        }
      });
    }));

    body.appendChild(buildSection("manage", T("arkIpManage"), null, true, function (card) {
      card.appendChild(el("div", "ark-ip-manage-hint", T("arkIpManageHint")));
      var row = el("div", "ark-ip-manage-row");
      var cur = data.detail.bot || {};
      function addAct(label, phrase) {
        var b = el("button", "ark-ip-act", label);
        b.type = "button";
        b.addEventListener("click", async function () {
          b.disabled = true;
          var ok = false;
          try {
            /* 走静默通道 bots.op（skipSession）——不在对话流里留下「已完成。」气泡，与设置页命令同路 */
            var rr = await window.bitbot.bots.op({ phrase: phrase });
            ok = !!(rr && rr.ok);
          } catch (_) { ok = false; }
          b.disabled = false;
          if (ok) {
            refreshSidebar();
            await load();
            var n1 = document.getElementById("ark-ip-manage-note");
            if (n1) { n1.textContent = T("arkIpOpDone"); n1.dataset.kind = "ok"; }
          } else {
            var n2 = document.getElementById("ark-ip-manage-note");
            if (n2) { n2.textContent = T("arkIpOpFail"); n2.dataset.kind = "bad"; }
          }
        });
        row.appendChild(b);
      }
      addAct(cur.pinned ? T("menuUnpin") : T("menuPin"), (cur.pinned ? "unpin bot " : "pin bot ") + state.botId);
      addAct(T("menuDuplicate"), "duplicate bot " + state.botId);
      addAct(cur.hidden ? T("menuUnhide") : T("menuHide"), (cur.hidden ? "unhide bot " : "hide bot ") + state.botId);
      if (!data.detail.is_primary) addAct(T("menuPrimary"), "set primary bot " + state.botId);
      card.appendChild(row);
      var note = el("div", "ark-ip-note");
      note.id = "ark-ip-manage-note";
      note.setAttribute("role", "status");
      card.appendChild(note);
    }));

    var recent = flatMemory(data.memory).slice(0, 3);
    body.appendChild(buildSection("recentMemory", T("arkIpRecentMemory"), recent.length, true, function (card) {
      if (!recent.length) { card.appendChild(buildEmpty(T("arkIpNoMemory"))); return; }
      recent.forEach(function (e) { card.appendChild(memoryRow(e)); });
    }));
  }

  /* ---------- 活动 ---------- */
  function activityLabel(a) {
    var kind = String(a.kind || a.type || "");
    var map = {
      "room.turn.start": "群回合开始",
      "room.turn.end": "群回合结束",
      "bot.responder.start": "Bot 开始回应",
      "bot.responder.end": "Bot 回应结束",
    };
    return a.title || a.summary || a.label || map[kind] || kind || T("arkIpActivity");
  }
  function renderActivity(body, data) {
    var actions = data.activity && Array.isArray(data.activity.actions) ? data.activity.actions : [];
    if (!actions.length) {
      body.appendChild(buildEmpty(T("arkIpNoActivity")));
      return;
    }
    var card = el("div", "ark-ip-list-card");
    actions.forEach(function (a) {
      var row = el("div", "ark-ip-act-row");
      var st = String(a.status || a.state || a.result || "");
      var dot = el("span", "ark-ip-dot " + (st === "failed" || st === "error" ? "is-bad" : (st === "ok" || st === "done" ? "is-good" : "is-muted")));
      row.appendChild(dot);
      var txt = el("div", "ark-ip-act-txt");
      txt.appendChild(el("div", "ark-ip-act-title", activityLabel(a)));
      var when = fmtTime(a.at || a.ts || a.started_at || a.created_at || a.time);
      if (when) txt.appendChild(el("div", "ark-ip-act-meta", when));
      row.appendChild(txt);
      card.appendChild(row);
    });
    body.appendChild(card);
  }

  /* ---------- 记忆 ---------- */
  function flatMemory(mem) {
    var out = [];
    if (!mem || !mem.layers) return out;
    ["semantic", "procedural", "episodic"].forEach(function (layer) {
      (mem.layers[layer] || []).forEach(function (e) { if (e) out.push(e); });
    });
    out.sort(function (a, b) {
      return String(b.last_seen_at || b.created_at || "").localeCompare(String(a.last_seen_at || a.created_at || ""));
    });
    return out;
  }
  function layerLabel(layer) {
    var map = { semantic: "arkIpLayerSemantic", procedural: "arkIpLayerProcedural", episodic: "arkIpLayerEpisodic" };
    return T(map[String(layer || "")] || "arkIpLayerSemantic");
  }
  function memoryRow(e, editable) {
    var row = el("div", "ark-ip-mem-row");
    row.appendChild(el("span", "ark-ip-mem-tag", layerLabel(e.layer)));
    row.appendChild(el("span", "ark-ip-mem-text", String(e.text || "")));
    if (editable) {
      var del = el("button", "ark-ip-mem-del");
      del.type = "button";
      del.setAttribute("aria-label", T("arkIpMemoryDelete"));
      del.title = T("arkIpMemoryDelete");
      del.innerHTML = svgXSmall();
      del.addEventListener("click", async function () {
        del.disabled = true;
        var r = null;
        try { r = await window.bitbot.memory.forget({ bot_id: state.botId, memory_id: String(e.id) }); } catch (_) { r = null; }
        if (r && r.ok) {
          await load();
          memNote(T("arkIpMemoryDeleted"), "ok");
        } else {
          del.disabled = false;
          memNote(T("arkIpMemoryDeleteFail"), "bad");
        }
      });
      row.appendChild(del);
    }
    return row;
  }
  function memNote(text, kind) {
    var n = document.getElementById("ark-ip-mem-note");
    if (!n) return;
    n.textContent = text || "";
    n.dataset.kind = kind || "";
  }
  function renderMemory(body, data) {
    /* 第 199 轮（A6）：记忆可增可删（BotArk MemoryEditor 的最小真实版）—— 走 memory.add / memory.forget */
    var add = el("div", "ark-ip-mem-add");
    var sel = document.createElement("select");
    sel.className = "ark-ip-mem-layer";
    sel.setAttribute("aria-label", T("arkIpMemory"));
    ["semantic", "procedural", "episodic"].forEach(function (k) {
      var o = document.createElement("option");
      o.value = k;
      o.textContent = layerLabel(k);
      sel.appendChild(o);
    });
    var inp = document.createElement("input");
    inp.type = "text";
    inp.className = "ark-ip-mem-input";
    inp.maxLength = 500;
    inp.placeholder = T("arkIpMemoryAdd");
    inp.setAttribute("aria-label", T("arkIpMemoryAdd"));
    var save = el("button", "ark-ip-mem-save", T("brMemorySave"));
    save.type = "button";
    save.addEventListener("click", async function () {
      var text = String(inp.value || "").trim();
      if (!text) { inp.focus(); return; }
      save.disabled = true;
      inp.disabled = true;
      var r = null;
      try { r = await window.bitbot.memory.add({ bot_id: state.botId, layer: sel.value, text: text }); } catch (_) { r = null; }
      if (r && r.ok) {
        inp.value = "";
        await load();
        memNote(T("arkIpMemoryAdded"), "ok");
        var again = document.getElementById("ark-ip-mem-input");
        if (again) again.focus();
      } else {
        save.disabled = false;
        inp.disabled = false;
        memNote(T("arkIpMemoryAddFail"), "bad");
      }
    });
    inp.id = "ark-ip-mem-input";
    inp.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); save.click(); }
    });
    add.appendChild(sel);
    add.appendChild(inp);
    add.appendChild(save);
    body.appendChild(add);
    var note = el("div", "ark-ip-note ark-ip-mem-note");
    note.id = "ark-ip-mem-note";
    note.setAttribute("role", "status");
    body.appendChild(note);

    var flat = flatMemory(data.memory);
    if (!flat.length) {
      body.appendChild(buildEmpty(T("arkIpNoMemory")));
      return;
    }
    var card = el("div", "ark-ip-list-card");
    flat.forEach(function (e) { card.appendChild(memoryRow(e, true)); });
    body.appendChild(card);
  }

  /* ---------- body 总渲染（loading / failed / tabs） ---------- */
  function renderBody() {
    var body = document.getElementById("ark-ip-body");
    if (!body) return;
    clear(body);
    if (state.loading && !state.data) {
      body.appendChild(el("div", "ark-ip-loading", T("arkIpLoading")));
      return;
    }
    if (state.failed || !state.data) {
      var box = el("div", "ark-ip-empty is-err");
      box.appendChild(el("div", "ark-ip-empty-txt", T("arkIpLoadFail")));
      var retry = el("button", "ark-ip-retry", T("arkIpRetry"));
      retry.type = "button";
      retry.addEventListener("click", function () { load(); });
      box.appendChild(retry);
      body.appendChild(box);
      return;
    }
    if (state.tab === "activity") renderActivity(body, state.data);
    else if (state.tab === "memory") renderMemory(body, state.data);
    else renderOverview(body, state.data);
  }

  /* ---------- 互斥：别的右栏 / 设置 / 工作台开了就收起本面板（BotArk infoPanelOpen && !settingsOpen） ---------- */
  function autoCloseIfForeignOpen() {
    if (!state.open) return;
    var b = document.body;
    if (b.dataset.panel && b.dataset.panel !== "none") { close(); return; }
    if (b.classList.contains("ark-studio-inline") || b.classList.contains("v16-issues-view")) { close(); return; }
    var sp = document.getElementById("settings-panel");
    if (sp && sp.style && sp.style.display && sp.style.display !== "none") { close(); return; }
  }
  function watchForeign() {
    try {
      new MutationObserver(autoCloseIfForeignOpen).observe(document.body, { attributes: true, attributeFilter: ["data-panel", "class"] });
    } catch (_) { /* 没有 MutationObserver 就算了，纯增强 */ }
    var sp = document.getElementById("settings-panel");
    if (sp) {
      try { new MutationObserver(autoCloseIfForeignOpen).observe(sp, { attributes: true, attributeFilter: ["style", "class"] }); } catch (_) {}
    }
  }

  /* ---------- 入口：点对话头居中胶囊开合（BotArk ChatHeader capsule → toggleInfoPanel） ---------- */
  function wire() {
    ensureDom();
    document.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      var cap = t.closest("#main #v16-chat-head .v16-id-block");
      if (!cap) return;
      if (!dmActive()) return;
      ev.preventDefault();
      toggle();
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key !== "Escape" || !state.open) return;
      close();
    });
    /* 胶囊本身是 div：补上可点的语义/告知（app_main 更新胶囊文字时不改这些属性） */
    var cap = document.querySelector("#main #v16-chat-head .v16-id-block");
    if (cap) {
      if (!cap.getAttribute("role")) cap.setAttribute("role", "button");
      if (!cap.getAttribute("tabindex")) cap.setAttribute("tabindex", "0");
      cap.setAttribute("aria-expanded", "false");
      cap.addEventListener("keydown", function (ev) {
        if (!dmActive()) return;
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(); }
      });
    }
    watchForeign();
    /* 切换 Bot / 换会话后胶囊仍是同一个容器；若正开着而当前 Bot 变了，跟着换内容 */
    setInterval(function () {
      if (!state.open) return;
      if (!dmActive()) { close(); return; }
      var id = currentBotId();
      if (id && id !== state.botId) open(id);
    }, 900);
  }

  window.__bitbotArkInfoPanel = { open: open, close: close, toggle: toggle, state: state };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();
})();