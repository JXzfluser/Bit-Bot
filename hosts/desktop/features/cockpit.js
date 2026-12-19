/* features/cockpit.js — 自定义驾驶舱（我的工作台）：Phase 0（第 215 轮）+ Phase 1a（第 217 轮）。
 *
 * 三原语：航道 Track × 卡片 Widget × 视图 View；声明式 cockpit.json 由主进程读写，
 * 本模块只做渲染与交互。写操作统一走 bitbot.cockpitSave({action}) → cockpit_store.applyAction。
 *
 * 扩展点（加新能力不改壳）：
 *   新卡片类型 → RENDERERS（渲染）+ EDITORS（编辑表单）+ TYPE_ICON（图标）+ 三语键；
 *   新整舱模板 → cockpit_store.COCKPIT_TEMPLATES（主进程数据）+ 下方 COCKPIT_TPL（图标镜像）+ 三语键；
 *   新领域只是「视图 + 模板」的组合，不做新页面。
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
    drawer: null, // null | {kind:"add"} | {kind:"newView"} | {kind:"edit", id}
    newView: { name: "", icon: "layout-grid" },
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
  function cap(s) { const t = String(s || ""); return t ? t.charAt(0).toUpperCase() + t.slice(1) : ""; }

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

  /* 整舱模板图标镜像（id 必须与 cockpit_store.COCKPIT_TEMPLATES 一致，prove_cockpit C-12 守护）。 */
  const COCKPIT_TPL = [
    { id: "stock", icon: "trend-up" },
    { id: "hot", icon: "flame" },
    { id: "wechat", icon: "file-text" },
    { id: "study", icon: "book" },
  ];

  const ICON_CHOICES = ["layout-grid", "trend-up", "file-text", "target", "book", "flame", "clock", "folder"];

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

  function icon(name, size) {
    return typeof window.__arkIcon === "function" ? window.__arkIcon(name, size) : "";
  }
  function iconButton(name, size, label, extraClass) {
    const b = el("button", "cp-icon-btn" + (extraClass ? " " + extraClass : ""));
    b.type = "button";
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

  async function saveActions(actions) {
    if (!window.bitbot || typeof window.bitbot.cockpitSave !== "function") return null;
    let last = null;
    for (const action of actions) {
      const r = await window.bitbot.cockpitSave({ action });
      if (!r || !r.ok) { render(); return null; }
      state.cockpit = r.cockpit;
      last = r;
    }
    render();
    return last;
  }
  function saveAction(action) {
    return saveActions([action]);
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
  function widgetById(id) {
    return ((state.cockpit && state.cockpit.widgets) || []).find((w) => w.id === String(id)) || null;
  }

  /* ---------------- 卡片渲染适配器（10 类全接入） ---------------- */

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

  function tilesGrid(tiles) {
    const grid = el("div", "cp-tiles");
    for (const t of tiles) {
      const tile = el("div", "cp-tile");
      tile.appendChild(el("div", "cp-tile-value", String(t.value || "–")));
      tile.appendChild(el("div", "cp-tile-label", String(t.label || "")));
      if (t.hint) tile.appendChild(el("div", "cp-tile-hint", String(t.hint)));
      grid.appendChild(tile);
    }
    return grid;
  }

  function renderMetric(w, body) {
    const tiles = Array.isArray(w.tiles) ? w.tiles : [];
    if (!tiles.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbEmptyMetric")));
      return;
    }
    body.appendChild(tilesGrid(tiles));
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

  function renderTimeline(w, body) {
    const logs = w.trackId
      ? ((trackOf(w) || {}).logs || [])
      : (Array.isArray(w.items) ? w.items : []);
    if (!logs.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbEmptyTimeline")));
      return;
    }
    for (const log of logs) {
      const li = el("div", "cp-log");
      li.appendChild(el("span", "cp-log-at", String(log.at || "")));
      li.appendChild(el("span", "cp-log-text", String(log.text || "")));
      body.appendChild(li);
    }
  }

  function renderWatchlist(w, body) {
    const items = Array.isArray(w.items) ? w.items : [];
    if (!items.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbEmptyWatchlist")));
      return;
    }
    for (const it of items) {
      const row = el("div", "cp-wl-row");
      const name = el("div", "cp-wl-name");
      name.appendChild(el("span", "cp-wl-label", String(it.name || "")));
      if (it.code) name.appendChild(el("span", "cp-wl-code", String(it.code)));
      row.appendChild(name);
      if (it.price != null && it.price !== "") row.appendChild(el("span", "cp-wl-price", String(it.price)));
      const d = String(it.delta || "");
      const cls = d.charAt(0) === "-" ? " is-down" : (/^\+/.test(d) || /^\d/.test(d)) ? " is-up" : "";
      row.appendChild(el("span", "cp-delta" + cls, d || "–"));
      body.appendChild(row);
    }
    body.appendChild(el("div", "cp-disclaimer", T("wbDisclaimer")));
  }

  function renderHeat(w, body) {
    const items = Array.isArray(w.items) ? w.items : [];
    if (!items.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbEmptyHeat")));
      return;
    }
    for (const it of items) {
      const row = el("div", "cp-heat-row");
      row.appendChild(el("span", "cp-heat-word", String(it.word || "")));
      if (it.heat) row.appendChild(el("span", "cp-tag", String(it.heat)));
      if (it.signal) row.appendChild(el("span", "cp-heat-signal", String(it.signal)));
      body.appendChild(row);
    }
  }

  function renderFunnel(w, body) {
    const tiles = Array.isArray(w.tiles) ? w.tiles : [];
    const steps = Array.isArray(w.items) ? w.items : [];
    if (!tiles.length && !steps.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbEmptyOps")));
      return;
    }
    if (tiles.length) body.appendChild(tilesGrid(tiles));
    if (steps.length) {
      const box = el("div", "cp-steps");
      for (const st of steps) {
        const s = ["done", "now", "todo"].includes(String(st.state)) ? String(st.state) : "todo";
        const node = el("span", "cp-step is-" + s, String(st.label || ""));
        node.title = T("wbStep" + cap(s));
        box.appendChild(node);
      }
      body.appendChild(box);
    }
  }

  function renderSources(w, body) {
    const items = Array.isArray(w.items) ? w.items : [];
    if (!items.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbEmptySources")));
      return;
    }
    for (const it of items) {
      const st = ["ok", "warn", "fail"].includes(String(it.state)) ? String(it.state) : "warn";
      const row = el("div", "cp-src-row");
      row.appendChild(el("span", "cp-src-dot is-" + st));
      row.appendChild(el("span", "cp-src-name", String(it.name || "")));
      row.appendChild(el("span", "cp-src-state", T("wbSrc" + cap(st))));
      if (it.detail) row.appendChild(el("span", "cp-src-detail", String(it.detail)));
      body.appendChild(row);
    }
  }

  function renderLinks(w, body) {
    const items = Array.isArray(w.items) ? w.items : [];
    if (!items.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbEmptyLinks")));
      return;
    }
    for (const it of items) {
      const row = el("div", "cp-link-row");
      row.appendChild(el("div", "cp-link-title", String(it.title || it.url || "")));
      if (it.url) row.appendChild(el("div", "cp-link-url", String(it.url)));
      body.appendChild(row);
    }
  }

  const RENDERERS = {
    decide: renderDecide,
    track: renderTrack,
    metric: renderMetric,
    learn: renderLearn,
    timeline: renderTimeline,
    watchlist: renderWatchlist,
    heat: renderHeat,
    "ops-funnel": renderFunnel,
    sources: renderSources,
    link: renderLinks,
  };

  /* ---------------- 编辑内容（手动记录）---------------- */

  const EDITORS = {
    decide: { op: "setWidgetItems", fields: [{ dataKey: "items", ph: "wbPhDecide", keys: ["text", "action"] }] },
    learn: { op: "setWidgetItems", fields: [{ dataKey: "items", ph: "wbPhLearn", keys: ["text", "tags"], list: [1] }] },
    watchlist: { op: "setWidgetItems", fields: [{ dataKey: "items", ph: "wbPhWatchlist", keys: ["name", "code", "price", "delta"] }] },
    heat: { op: "setWidgetItems", fields: [{ dataKey: "items", ph: "wbPhHeat", keys: ["word", "heat", "signal"] }] },
    sources: { op: "setWidgetItems", fields: [{ dataKey: "items", ph: "wbPhSources", keys: ["name", "state", "detail"] }] },
    link: { op: "setWidgetItems", fields: [{ dataKey: "items", ph: "wbPhLink", keys: ["title", "url"] }] },
    metric: { op: "setWidgetTiles", fields: [{ dataKey: "tiles", ph: "wbPhMetric", keys: ["value", "label"] }] },
    "ops-funnel": {
      fields: [
        { op: "setWidgetTiles", dataKey: "tiles", ph: "wbPhOpsTiles", keys: ["value", "label"] },
        { op: "setWidgetItems", dataKey: "items", ph: "wbPhOpsSteps", keys: ["label", "state"] },
      ],
    },
    timeline: { op: "setWidgetItems", fields: [{ dataKey: "items", ph: "wbPhTimeline", keys: ["at", "text"] }] },
    track: { track: true, fields: [{ dataKey: "logs", ph: "wbPhTrackLogs", keys: ["at", "text"] }] },
  };

  function editorTarget(w) {
    const ed = EDITORS[w.type];
    if (!ed) return null;
    const asTrack = !!ed.track || (w.type === "timeline" && !!w.trackId);
    const track = asTrack ? trackOf(w) : null;
    if (asTrack && !track) return null;
    return { ed, track };
  }

  function serialize(list, field) {
    return (Array.isArray(list) ? list : [])
      .map((it) => {
        const o = it && typeof it === "object" ? it : {};
        return field.keys
          .map((k) => {
            const v = o[k];
            if (Array.isArray(v)) return v.join(",");
            return v == null ? "" : String(v);
          })
          .join(" | ");
      })
      .join("\n");
  }

  function parseText(text, field) {
    const out = [];
    for (const raw of String(text || "").split("\n")) {
      if (!raw.trim()) continue;
      const parts = raw.split("|").map((s) => s.trim());
      const obj = {};
      let has = false;
      field.keys.forEach((k, i) => {
        if (field.list && field.list.includes(i)) {
          const arr = (parts[i] || "").split(/[,，]/).map((s) => s.trim()).filter(Boolean);
          if (arr.length) { has = true; obj[k] = arr; }
          return;
        }
        const v = parts[i] || "";
        if (v) { has = true; obj[k] = v; }
      });
      if (has) out.push(obj);
    }
    return out;
  }

  /* ---------------- 抽屉：加卡片 / 新建视图 / 编辑内容 ---------------- */

  function drawerHead(drawer, titleKey) {
    const head = el("div", "cp-drawer-head");
    head.appendChild(el("span", "cp-drawer-title", T(titleKey)));
    const closeBtn = iconButton("close", 15, T("settingsClose"), "cp-icon-btn-sm");
    closeBtn.addEventListener("click", () => { state.drawer = null; render(); });
    head.appendChild(closeBtn);
    drawer.appendChild(head);
  }

  function renderAddDrawer(drawer) {
    const body = el("div", "cp-drawer-body");

    body.appendChild(el("div", "cp-drawer-sec", T("wbTplSectionCockpit")));
    const tplList = el("div", "cp-drawer-list");
    for (const tpl of COCKPIT_TPL) {
      const label = T("wbCockpit" + cap(tpl.id));
      const row = el("div", "cp-tpl");
      const tplIcon = el("span", "cp-tpl-icon");
      tplIcon.innerHTML = icon(tpl.icon, 16);
      row.appendChild(tplIcon);
      const meta = el("div", "cp-tpl-meta");
      meta.appendChild(el("div", "cp-tpl-name", label));
      meta.appendChild(el("div", "cp-tpl-desc", T("wbCockpit" + cap(tpl.id) + "Desc")));
      row.appendChild(meta);
      const add = el("button", "cp-tpl-add");
      add.type = "button";
      add.innerHTML = icon("plus", 15);
      add.title = label;
      add.setAttribute("aria-label", label);
      add.addEventListener("click", () => applyCockpit(tpl.id));
      row.appendChild(add);
      tplList.appendChild(row);
    }
    body.appendChild(tplList);

    body.appendChild(el("div", "cp-drawer-sec", T("wbTplSectionCards")));
    const list = el("div", "cp-drawer-list");
    for (const tpl of TEMPLATES) {
      const row = el("div", "cp-tpl");
      const tplIcon = el("span", "cp-tpl-icon");
      tplIcon.innerHTML = icon(TYPE_ICON[tpl.type] || "link", 16);
      row.appendChild(tplIcon);
      const meta = el("div", "cp-tpl-meta");
      meta.appendChild(el("div", "cp-tpl-name", T(tpl.key)));
      row.appendChild(meta);
      const add = el("button", "cp-tpl-add");
      add.type = "button";
      add.innerHTML = icon("plus", 15);
      add.title = T("wbAddCard") + " · " + T(tpl.key);
      add.setAttribute("aria-label", add.title);
      add.addEventListener("click", () => addTemplate(tpl.type));
      row.appendChild(add);
      list.appendChild(row);
    }
    body.appendChild(list);
    drawer.appendChild(body);
  }

  function renderNewViewDrawer(drawer) {
    const body = el("div", "cp-drawer-body");
    const form = el("div", "cp-form");
    const input = el("input", "cp-input");
    input.type = "text";
    input.placeholder = T("wbViewNamePh");
    input.setAttribute("aria-label", T("wbViewNamePh"));
    input.value = state.newView.name || "";
    input.addEventListener("input", () => { state.newView.name = input.value; });
    form.appendChild(input);

    form.appendChild(el("div", "cp-drawer-sec", T("wbViewIcon")));
    const pick = el("div", "cp-icon-pick");
    for (const name of ICON_CHOICES) {
      const b = el("button", "cp-pick" + (state.newView.icon === name ? " is-on" : ""));
      b.type = "button";
      b.innerHTML = icon(name, 16);
      b.title = name;
      b.setAttribute("aria-label", name);
      b.addEventListener("click", () => { state.newView.icon = name; render(); });
      pick.appendChild(b);
    }
    form.appendChild(pick);
    body.appendChild(form);

    const actions = el("div", "cp-form-actions");
    const create = el("button", "cp-btn-primary");
    create.type = "button";
    create.innerHTML = icon("check", 15);
    create.appendChild(el("span", null, T("wbCreateView")));
    create.addEventListener("click", () => createView());
    actions.appendChild(create);
    const cancel = el("button", "cp-btn-text", T("wbEditCancel"));
    cancel.type = "button";
    cancel.addEventListener("click", () => { state.drawer = null; render(); });
    actions.appendChild(cancel);
    body.appendChild(actions);
    drawer.appendChild(body);
  }

  function renderEditDrawer(drawer, widgetId) {
    const w = widgetById(widgetId);
    const target = w ? editorTarget(w) : null;
    if (!w || !target) {
      drawer.appendChild(el("div", "cp-empty-line", T("wbPlaceholder")));
      return;
    }
    const body = el("div", "cp-drawer-body");
    const form = el("div", "cp-form");
    const inputs = [];
    for (const field of target.ed.fields) {
      const ta = el("textarea", "cp-textarea");
      ta.rows = 6;
      ta.placeholder = T(field.ph);
      ta.setAttribute("aria-label", T(field.ph));
      const list = target.track ? target.track.logs : w[field.dataKey];
      ta.value = serialize(list, field);
      form.appendChild(ta);
      inputs.push({ field, ta });
    }
    body.appendChild(form);

    const actions = el("div", "cp-form-actions");
    const save = el("button", "cp-btn-primary");
    save.type = "button";
    save.innerHTML = icon("check", 15);
    save.appendChild(el("span", null, T("wbEditSave")));
    save.addEventListener("click", () => saveEdit(w, target, inputs));
    actions.appendChild(save);
    const cancel = el("button", "cp-btn-text", T("wbEditCancel"));
    cancel.type = "button";
    cancel.addEventListener("click", () => { state.drawer = null; render(); });
    actions.appendChild(cancel);
    body.appendChild(actions);
    drawer.appendChild(body);
  }

  function renderDrawer() {
    const drawer = document.getElementById("cockpit-drawer");
    if (!drawer) return;
    clear(drawer);
    const d = state.drawer;
    if (!d) return;
    drawerHead(drawer, d.kind === "add" ? "wbAddCard" : d.kind === "newView" ? "wbNewView" : "wbEditContent");
    if (d.kind === "add") renderAddDrawer(drawer);
    else if (d.kind === "newView") renderNewViewDrawer(drawer);
    else if (d.kind === "edit") renderEditDrawer(drawer, d.id);
  }

  async function applyCockpit(tplId) {
    const r = await saveAction({ op: "applyTemplate", templateId: tplId });
    if (r && r.viewId) {
      state.view = r.viewId;
      state.drawer = null;
      render();
    }
  }

  async function createView() {
    const name = String(state.newView.name || "").trim();
    if (!name) return;
    const r = await saveAction({ op: "upsertView", view: { name, icon: state.newView.icon } });
    if (r && r.viewId) {
      state.view = r.viewId;
      state.drawer = null;
      state.newView = { name: "", icon: "layout-grid" };
      render();
    }
  }

  async function saveEdit(w, target, inputs) {
    const actions = [];
    if (target.track) {
      actions.push({ op: "setTrackLogs", trackId: target.track.id, logs: parseText(inputs[0].ta.value, inputs[0].field) });
    } else {
      for (const { field, ta } of inputs) {
        const op = field.op || target.ed.op;
        const payload = { op, id: w.id };
        payload[field.dataKey] = parseText(ta.value, field);
        actions.push(payload);
      }
    }
    const r = await saveActions(actions);
    if (r) { state.drawer = null; render(); return; }
    /* 保存失败：如实提示，不悄悄关掉抽屉让人以为已存。 */
    const drawer = document.getElementById("cockpit-drawer");
    const form = drawer && drawer.querySelector(".cp-form");
    if (form && !form.querySelector(".cp-form-error")) form.appendChild(el("div", "cp-form-error", T("wbSaveFail")));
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

  /* ---------------- 卡片外壳 / 视图标签 ---------------- */

  function tplKey(type) {
    return "wbTpl" + cap(type).replace(/-(.)/g, (_, c) => c.toUpperCase());
  }

  function viewLabel(v) {
    const id = String((v && v.id) || "");
    if (v && v.template) {
      const key = "wbCockpit" + cap(v.template);
      const t = T(key);
      const base = t === key ? v.template : t;
      const same = views().filter((x) => x.template === v.template);
      const idx = same.findIndex((x) => x.id === v.id);
      return idx > 0 ? base + " " + (idx + 1) : base;
    }
    const key = "wbView" + cap(id);
    const t = T(key);
    if (t !== key) return t;
    return (v && v.name) || id;
  }

  function nextSpanOf(span) {
    const order = [4, 6, 8, 12];
    return order[(order.indexOf(span) + 1) % order.length];
  }

  function cycleSpan(w) {
    saveAction({ op: "setSpan", id: w.id, span: nextSpanOf(w.span) });
  }

  function renderCard(w) {
    const card = el("article", "cp-card");
    card.dataset.widget = w.id;
    card.dataset.type = w.type;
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
      spanBtn.type = "button";
      spanBtn.innerHTML = icon("columns", 14);
      spanBtn.appendChild(el("span", "cp-edit-num", String(w.span)));
      const spanLabel = T("wbSpan") + " · " + T("wbSpanNext") + " " + nextSpan;
      spanBtn.title = spanLabel;
      spanBtn.setAttribute("aria-label", spanLabel);
      spanBtn.addEventListener("click", () => cycleSpan(w));
      foot.appendChild(spanBtn);

      if (editorTarget(w)) {
        const editBtn = iconButton("pencil", 15, T("wbEditContent"), "cp-icon-btn-sm");
        editBtn.addEventListener("click", () => { state.drawer = { kind: "edit", id: w.id }; render(); });
        foot.appendChild(editBtn);
      }

      const hideBtn = iconButton("eye-off", 15, T("wbHideCard"), "cp-icon-btn-sm cp-icon-btn-danger");
      hideBtn.addEventListener("click", () => saveAction({ op: "setHidden", id: w.id, hidden: true }));
      foot.appendChild(hideBtn);
      card.appendChild(foot);
    }
    return card;
  }

  /* ---------------- 渲染 ---------------- */

  function render() {
    const shell = document.getElementById("cockpit-modal");
    if (!shell) return;
    state.seq += 1;
    if (views().length && !views().some((v) => v.id === state.view)) state.view = "all";

    const topbar = shell.querySelector(".cp-topbar");
    clear(topbar);
    topbar.appendChild(el("span", "cp-title", T("wbTitle")));

    const seg = el("div", "cp-seg");
    for (const v of views()) {
      const tab = el("button", "cp-seg-item" + (v.id === state.view ? " is-on" : ""), viewLabel(v));
      tab.type = "button";
      tab.dataset.view = v.id;
      tab.addEventListener("click", () => { state.view = v.id; render(); });
      if (state.editing && v.id !== "all") {
        const wrap = el("span", "cp-seg-wrap");
        wrap.appendChild(tab);
        const del = iconButton("close", 11, T("wbDelView"), "cp-icon-btn-sm cp-seg-x");
        del.addEventListener("click", (ev) => {
          ev.stopPropagation();
          deleteView(v.id);
        });
        wrap.appendChild(del);
        seg.appendChild(wrap);
      } else {
        seg.appendChild(tab);
      }
    }
    const newViewBtn = iconButton("plus", 14, T("wbNewView"), "cp-icon-btn-sm cp-seg-add");
    newViewBtn.addEventListener("click", () => {
      state.newView = { name: "", icon: "layout-grid" };
      state.drawer = { kind: "newView" };
      render();
    });
    seg.appendChild(newViewBtn);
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

    const addOpen = !!state.drawer && state.drawer.kind === "add";
    const addBtn = iconButton("plus", 17, T("wbAddCard"), "cp-icon-btn-primary");
    addBtn.setAttribute("aria-expanded", addOpen ? "true" : "false");
    if (addOpen) addBtn.classList.add("is-on");
    addBtn.addEventListener("click", () => {
      state.drawer = addOpen ? null : { kind: "add" };
      render();
    });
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
    const list = widgets();
    const decideCount = list.filter((w) => w.type === "decide").reduce((n, w) => n + (Array.isArray(w.items) ? w.items.length : 0), 0);
    const learnCount = list.filter((w) => w.type === "learn").reduce((n, w) => n + (Array.isArray(w.items) ? w.items.length : 0), 0);
    capsules.appendChild(el("span", "cp-capsule", T("wbCapsuleTracks", { n: activeTracks })));
    capsules.appendChild(el("span", "cp-capsule", T("wbCapsuleDecide", { n: decideCount })));
    capsules.appendChild(el("span", "cp-capsule", T("wbCapsuleLearn", { n: learnCount })));
    body.appendChild(capsules);

    const grid = el("div", "cp-grid");
    if (!list.length) {
      const empty = el("div", "cp-empty");
      empty.appendChild(el("div", "cp-empty-title", T("wbEmptyTitle")));
      empty.appendChild(el("div", "cp-empty-desc", T("wbEmptyDesc")));
      const cta = el("button", "cp-btn-primary");
      cta.type = "button";
      cta.innerHTML = icon("plus", 15);
      cta.appendChild(el("span", null, T("wbEmptyCta")));
      cta.addEventListener("click", () => { state.drawer = { kind: "add" }; render(); });
      empty.appendChild(cta);
      body.appendChild(empty);
    } else {
      for (const w of list) grid.appendChild(renderCard(w));
      body.appendChild(grid);
    }

    const drawer = document.getElementById("cockpit-drawer");
    if (drawer) {
      drawer.classList.toggle("is-open", !!state.drawer);
      if (state.drawer) renderDrawer();
      else clear(drawer);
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
    state.drawer = null;
  }

  async function deleteView(viewId) {
    const r = await saveAction({ op: "removeView", id: viewId });
    if (!r) return;
    if (state.view === viewId) { state.view = "all"; render(); }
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
      /* Esc 先收抽屉（加卡/新建视图/编辑内容），再按才退出驾驶舱。 */
      if (state.drawer) { state.drawer = null; render(); return; }
      close();
    }, true);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();

  window.__bbCockpit = { open, close, render: render };
})();