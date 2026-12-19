/* features/cockpit.js — 自定义驾驶舱（我的工作台）Phase 0（第 215 轮）。
 *
 * 三原语：航道 Track × 卡片 Widget × 视图 View；声明式 cockpit.json 由主进程读写，
 * 本模块只做渲染与交互。注册表：卡片类型 → 渲染适配器；未接入类型显示诚实占位态。
 *
 * 通信：只经 window.bitbot.cockpitRead / cockpitSave；测试钩子 window.__bbCockpit。
 * 不新增同步 IPC，不增长 app_main.js。
 */
(function () {
  "use strict";

  const state = {
    open: false,
    view: "all",
    editing: false,
    drawer: false,
    cockpit: null,
    seq: 0,
  };

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function T(key, params) {
    return typeof window.t === "function" ? window.t(key, params) : key;
  }
  function clear(node) { if (node) node.textContent = ""; }

  const TEMPLATES = [
    { type: "track", key: "wbTplTrack" },
    { type: "metric", key: "wbTplMetric" },
    { type: "timeline", key: "wbTplTimeline" },
    { type: "watchlist", key: "wbTplWatchlist" },
    { type: "heat", key: "wbTplHeat" },
    { type: "ops-funnel", key: "wbTplOpsFunnel" },
    { type: "decide", key: "wbTplDecide" },
    { type: "learn", key: "wbTplLearn" },
    { type: "sources", key: "wbTplSources" },
    { type: "link", key: "wbTplLink" },
  ];

  /* 图标名对应共享注册表 features/botark_icons.js（botark-design references/icons.md）。 */
  const TYPE_ICON = {
    track: "flag",
    metric: "bar-chart",
    timeline: "clock",
    watchlist: "trend-up",
    heat: "flame",
    "ops-funnel": "funnel",
    decide: "circle-check",
    learn: "book",
    sources: "database",
    link: "link",
  };
  const VIEW_ICON = {
    all: "layout-grid",
    invest: "trend-up",
    content: "file-text",
    track: "target",
    learn: "book",
  };

  function icon(name, size) {
    return typeof window.__arkIcon === "function" ? window.__arkIcon(name, size) : "";
  }
  function iconButton(name, size, label, extraClass) {
    const b = el("button", "cp-icon-btn" + (extraClass ? " " + extraClass : ""));
    b.innerHTML = icon(name, size);
    b.title = label;
    b.setAttribute("aria-label", label);
    return b;
  }

  /* ---------------- 数据 ---------------- */

  async function load() {
    if (!window.bitbot || typeof window.bitbot.cockpitRead !== "function") return;
    const r = await window.bitbot.cockpitRead();
    if (r && r.ok) state.cockpit = r.cockpit;
  }

  async function saveAction(action) {
    if (!window.bitbot || typeof window.bitbot.cockpitSave !== "function") return;
    const r = await window.bitbot.cockpitSave({ action });
    if (r && r.ok) { state.cockpit = r.cockpit; render(); }
  }

  function views() {
    return (state.cockpit && state.cockpit.views) || [];
  }
  function widgets() {
    const vid = state.view;
    return ((state.cockpit && state.cockpit.widgets) || []).filter(
      (w) => !w.hidden && w.views.includes(vid)
    );
  }
  function trackOf(w) {
    if (!w.trackId || !state.cockpit) return null;
    return state.cockpit.tracks.find((t) => t.id === w.trackId) || null;
  }

  /* ---------------- 卡片渲染适配器 ---------------- */

  function renderDecide(w, body) {
    const items = Array.isArray(w.items) ? w.items : [];
    if (!items.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbDecideEmpty")));
      return;
    }
    for (const it of items) {
      const row = el("div", "cp-row");
      row.appendChild(el("span", "cp-row-text", String(it.text || "")));
      if (it.action) row.appendChild(el("span", "cp-row-pill", String(it.action)));
      body.appendChild(row);
    }
  }

  function renderTrack(w, body) {
    const track = trackOf(w);
    if (!track) {
      body.appendChild(el("div", "cp-empty-line", T("wbPlaceholder")));
      return;
    }
    if (track.goal) {
      const goal = el("p", "cp-track-goal", track.goal);
      body.appendChild(goal);
    }
    const milestones = Array.isArray(track.milestones) ? track.milestones : [];
    if (milestones.length) {
      const row = el("div", "cp-milestones");
      for (const m of milestones) {
        const node = el("span", "cp-ms cp-ms-" + String(m.state || "todo"), String(m.label || ""));
        row.appendChild(node);
      }
      body.appendChild(row);
    }
    const logs = Array.isArray(track.logs) ? track.logs.slice(-2) : [];
    if (!logs.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbNoLogs")));
    } else {
      for (const log of logs) {
        const li = el("div", "cp-log");
        li.appendChild(el("span", "cp-log-at", String(log.at || "")));
        li.appendChild(el("span", "cp-log-text", String(log.text || "")));
        body.appendChild(li);
      }
    }
    const foot = el("div", "cp-track-foot");
    if (track.next_check) foot.appendChild(el("span", "cp-foot-item", T("wbTrackNextCheck") + "：" + track.next_check));
    if (track.budget) foot.appendChild(el("span", "cp-foot-item", T("wbTrackBudget") + "：" + track.budget));
    if (foot.childNodes.length) body.appendChild(foot);
  }

  function renderMetric(w, body) {
    const tiles = Array.isArray(w.tiles) ? w.tiles : [];
    if (!tiles.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbPlaceholder")));
      return;
    }
    const grid = el("div", "cp-tiles");
    for (const t of tiles) {
      const tile = el("div", "cp-tile");
      tile.appendChild(el("div", "cp-tile-value", String(t.value || "–")));
      tile.appendChild(el("div", "cp-tile-label", String(t.label || "")));
      if (t.hint) tile.appendChild(el("div", "cp-tile-hint", String(t.hint)));
      grid.appendChild(tile);
    }
    body.appendChild(grid);
  }

  function renderLearn(w, body) {
    const items = Array.isArray(w.items) ? w.items : [];
    if (!items.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbLearnEmpty")));
      return;
    }
    for (const it of items) {
      const node = el("div", "cp-learn");
      node.appendChild(el("div", "cp-learn-text", String(it.text || "")));
      const tags = Array.isArray(it.tags) ? it.tags : [];
      if (tags.length) {
        const tagRow = el("div", "cp-learn-tags");
        for (const tag of tags) tagRow.appendChild(el("span", "cp-tag", String(tag)));
        node.appendChild(tagRow);
      }
      body.appendChild(node);
    }
  }

  const RENDERERS = {
    decide: renderDecide,
    track: renderTrack,
    metric: renderMetric,
    learn: renderLearn,
  };

  function tplKey(type) {
    return "wbTpl" + type.charAt(0).toUpperCase() + type.slice(1).replace(/-(.)/g, (_, c) => c.toUpperCase());
  }
  function viewLabel(v) {
    const id = String((v && v.id) || "");
    const key = "wbView" + id.charAt(0).toUpperCase() + id.slice(1);
    const t = T(key);
    return t === key ? (v.name || id) : t;
  }

  function renderCard(w) {
    const card = el("article", "cp-card");
    card.dataset.widget = w.id;
    card.dataset.span = String(w.span || 6);
    card.style.setProperty("--span", String(w.span || 6));

    const head = el("div", "cp-card-head");
    const iconWrap = el("span", "cp-card-icon");
    iconWrap.innerHTML = icon(TYPE_ICON[w.type] || "link", 15);
    head.appendChild(iconWrap);
    head.appendChild(el("span", "cp-card-title", w.title || T(tplKey(w.type))));
    card.appendChild(head);

    const body = el("div", "cp-card-body");
    const renderer = RENDERERS[w.type];
    if (renderer) renderer(w, body);
    else body.appendChild(el("div", "cp-empty-line", T("wbPlaceholder")));
    card.appendChild(body);

    if (state.editing) {
      const foot = el("div", "cp-edit-foot");
      const nextSpan = nextSpanOf(w.span);
      const spanBtn = el("button", "cp-edit-pill");
      spanBtn.innerHTML = icon("columns", 14);
      spanBtn.appendChild(el("span", "cp-edit-num", String(w.span)));
      const spanLabel = T("wbSpan") + " · " + T("wbSpanNext") + " " + nextSpan;
      spanBtn.title = spanLabel;
      spanBtn.setAttribute("aria-label", spanLabel);
      spanBtn.addEventListener("click", () => cycleSpan(w));
      const hideBtn = iconButton("eye-off", 15, T("wbHideCard"), "cp-icon-btn-sm cp-icon-btn-danger");
      hideBtn.addEventListener("click", () => saveAction({ op: "setHidden", id: w.id, hidden: true }));
      foot.appendChild(spanBtn);
      foot.appendChild(hideBtn);
      card.appendChild(foot);
    }
    return card;
  }

  function nextSpanOf(span) {
    const order = [4, 6, 8, 12];
    return order[(order.indexOf(span) + 1) % order.length];
  }

  function cycleSpan(w) {
    saveAction({ op: "setSpan", id: w.id, span: nextSpanOf(w.span) });
  }

  /* ---------------- 抽屉 ---------------- */

  function renderDrawer() {
    const drawer = document.getElementById("cockpit-drawer");
    if (!drawer) return;
    clear(drawer);
    const head = el("div", "cp-drawer-head");
    head.appendChild(el("span", "cp-drawer-title", T("wbAddCard")));
    const closeBtn = iconButton("close", 15, T("settingsClose"), "cp-icon-btn-sm");
    closeBtn.addEventListener("click", () => { state.drawer = false; render(); });
    head.appendChild(closeBtn);
    drawer.appendChild(head);
    const list = el("div", "cp-drawer-list");
    for (const tpl of TEMPLATES) {
      const row = el("div", "cp-tpl");
      const tplIcon = el("span", "cp-tpl-icon");
      tplIcon.innerHTML = icon(TYPE_ICON[tpl.type] || "link", 16);
      row.appendChild(tplIcon);
      const meta = el("div", "cp-tpl-meta");
      meta.appendChild(el("div", "cp-tpl-name", T(tpl.key)));
      row.appendChild(meta);
      list.appendChild(row);
      const add = el("button", "cp-tpl-add");
      add.innerHTML = icon("plus", 15);
      add.title = T("wbAddCard") + " · " + T(tpl.key);
      add.setAttribute("aria-label", add.title);
      add.addEventListener("click", () => addTemplate(tpl.type));
      row.appendChild(add);
    }
    drawer.appendChild(list);
  }

  function addTemplate(type) {
    const id = "w-" + type + "-" + Date.now().toString(36);
    saveAction({
      op: "upsertWidget",
      widget: {
        id,
        type,
        span: 6,
        views: [state.view],
        source: { kind: "manual" },
        items: [],
        tiles: [],
      },
    });
  }

  /* ---------------- 渲染 ---------------- */

  function render() {
    const shell = document.getElementById("cockpit-modal");
    if (!shell) return;
    state.seq += 1;

    const topbar = shell.querySelector(".cp-topbar");
    clear(topbar);
    topbar.appendChild(el("span", "cp-title", T("wbTitle")));

    const seg = el("div", "cp-seg");
    for (const v of views()) {
      const btn = el("button", "cp-seg-item" + (v.id === state.view ? " is-on" : ""), viewLabel(v));
      btn.dataset.view = v.id;
      btn.addEventListener("click", () => { state.view = v.id; render(); });
      seg.appendChild(btn);
    }
    topbar.appendChild(seg);

    const actions = el("div", "cp-top-actions");
    const refresh = iconButton("refresh", 16, T("csRefresh"));
    refresh.addEventListener("click", () => load().then(render));
    actions.appendChild(refresh);

    const editLabel = state.editing ? T("wbEditDone") : T("wbEditLayout");
    const editBtn = iconButton(state.editing ? "check" : "layout", 16, editLabel);
    editBtn.setAttribute("aria-pressed", state.editing ? "true" : "false");
    if (state.editing) editBtn.classList.add("is-on");
    editBtn.addEventListener("click", () => { state.editing = !state.editing; render(); });
    actions.appendChild(editBtn);

    const addBtn = iconButton("plus", 17, T("wbAddCard"), "cp-icon-btn-primary");
    addBtn.setAttribute("aria-expanded", state.drawer ? "true" : "false");
    if (state.drawer) addBtn.classList.add("is-on");
    addBtn.addEventListener("click", () => { state.drawer = !state.drawer; render(); });
    actions.appendChild(addBtn);
    topbar.appendChild(actions);

    const body = shell.querySelector(".cp-body");
    clear(body);

    const greeting = el("div", "cp-greeting");
    greeting.appendChild(el("h2", "cp-greeting-h", T("wbGreeting")));
    greeting.appendChild(el("p", "cp-greeting-sub", T("wbGreetingSub")));
    body.appendChild(greeting);

    const capsules = el("div", "cp-capsules");
    const tracks = (state.cockpit && state.cockpit.tracks) || [];
    const activeTracks = tracks.filter((t) => t.status === "active" || t.status === "watching").length;
    const decideCount = widgets().filter((w) => w.type === "decide").reduce((n, w) => n + (Array.isArray(w.items) ? w.items.length : 0), 0);
    const learnCount = widgets().filter((w) => w.type === "learn").reduce((n, w) => n + (Array.isArray(w.items) ? w.items.length : 0), 0);
    capsules.appendChild(el("span", "cp-capsule", T("wbCapsuleTracks", { n: activeTracks })));
    capsules.appendChild(el("span", "cp-capsule", T("wbCapsuleDecide", { n: decideCount })));
    capsules.appendChild(el("span", "cp-capsule", T("wbCapsuleLearn", { n: learnCount })));
    body.appendChild(capsules);

    const grid = el("div", "cp-grid");
    const list = widgets();
    if (!list.length) {
      const empty = el("div", "cp-empty");
      empty.appendChild(el("div", "cp-empty-title", T("wbEmptyTitle")));
      empty.appendChild(el("div", "cp-empty-desc", T("wbEmptyDesc")));
      const cta = el("button", "cp-btn-primary");
      cta.innerHTML = icon("plus", 15);
      cta.appendChild(el("span", null, T("wbEmptyCta")));
      cta.addEventListener("click", () => { state.drawer = true; render(); });
      empty.appendChild(cta);
      body.appendChild(empty);
    } else {
      for (const w of list) grid.appendChild(renderCard(w));
      body.appendChild(grid);
    }

    const drawer = document.getElementById("cockpit-drawer");
    if (drawer) {
      drawer.classList.toggle("is-open", state.drawer);
      if (state.drawer) renderDrawer();
    }
  }

  function ensureShell() {
    let shell = document.getElementById("cockpit-modal");
    if (shell) return shell;
    shell = el("div", "cockpit-inline");
    shell.id = "cockpit-modal";
    shell.setAttribute("role", "dialog");
    shell.setAttribute("aria-label", T("wbTitle"));
    shell.appendChild(el("div", "cp-topbar"));
    shell.appendChild(el("div", "cp-body"));
    const drawer = el("aside", "cp-drawer");
    drawer.id = "cockpit-drawer";
    shell.appendChild(drawer);
    const main = document.getElementById("main");
    (main || document.body).appendChild(shell);
    return shell;
  }

  async function open() {
    ensureShell();
    document.body.classList.add("ark-cockpit-inline");
    state.open = true;
    await load();
    render();
  }

  function close() {
    document.body.classList.remove("ark-cockpit-inline");
    state.open = false;
    state.editing = false;
    state.drawer = false;
  }

  function wire() {
    /* 捕获阶段接管「工作台」入口，阻止旧内容工作台的冒泡监听同时打开。 */
    document.addEventListener("click", (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;
      const b = t.closest("#app-rail-studio");
      if (!b) return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      open();
    }, true);

    document.addEventListener("click", (ev) => {
      const t = ev.target;
      if (!t || !t.closest || !state.open) return;
      const b = t.closest("#app-rail button, #app-rail [role='button'], #app-rail a");
      if (!b || b.id === "app-rail-studio") return;
      close();
    }, true);

    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || !state.open) return;
      ev.preventDefault();
      close();
    }, true);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();

  window.__bbCockpit = { open, close, render: render };
})();
