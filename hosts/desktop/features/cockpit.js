/* features/cockpit.js — 自定义驾驶舱（我的工作台）：Phase 0（第 215 轮）+ Phase 1a（第 217 轮）+ 数据源（第 218 轮）。
 *
 * 三原语：航道 Track × 卡片 Widget × 视图 View；声明式 cockpit.json 由主进程读写，
 * 本模块只做渲染与交互。写操作统一走 bitbot.cockpitSave({action}) → cockpit_store.applyAction。
 *
 * 扩展点（加新能力不改壳）：
 *   新卡片类型 → RENDERERS（渲染）+ EDITORS（编辑表单）+ TYPE_ICON（图标）+ 三语键；
 *   新整舱模板 → cockpit_store.COCKPIT_TEMPLATES（主进程数据）+ 下方 COCKPIT_TPL（图标镜像）+ 三语键；
 *   新数据源 → hosts/shared/cockpit_sources.registerSource(kind)（主进程采集）+ 下方 studioModel 的
 *             映射（若该源要喂给已有卡片类型）；卡片只声明 source.kind，不改壳；
 *   新领域只是「视图 + 模板」的组合，不做新页面。
 *
 * 通信：只经 window.bitbot.cockpitRead / cockpitSave（read 同时回数据源快照 sources）；测试钩子 window.__bbCockpit。
 * 不新增同步 IPC，不增长 app_main.js。
 */
(function () {
  "use strict";

  const state = {
    open: false,
    view: "all",
    editing: false,
    drawer: null, // null | {kind:"add"} | {kind:"newView"} | {kind:"edit", id} | {kind:"detail", id}
    newView: { name: "", icon: "layout-grid" },
    dragId: null,
    drop: null, // { id: string|null, after: boolean }
    cockpit: null,
    sources: {},
    hotBusy: false, // 第 261 轮：正在抓取热点源
    hotMsg: null, // {key, n?, m?, k?, bad} 抓取结果那行人话
    wxBusy: false, // 第 296 轮：正在同步公众号远程数据
    wxErr: "", // 同步/导入失败的人话
    wxImportBusy: false, // 第 301 轮：正在导入后台导出表
    wxMsg: "", // 导入成功回执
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
    /* 第 285 轮：AI 热点卡可手动加回（绑定 hot 源；与手动「热点追踪」模板分开，不动用户已排好的其他卡）。 */
    { type: "heat", key: "wbTplAihot", source: "hot" },
    { type: "ops-funnel", key: "wbTplOpsFunnel" },
    { type: "decide", key: "wbTplDecide" },
    { type: "learn", key: "wbTplLearn" },
    /* 数据源健康卡默认读注册表本身（第 218 轮）；手动登记改 source.kind = "manual"。 */
    { type: "sources", key: "wbTplSources", source: "registry" },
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
    if (r && r.ok) {
      state.cockpit = r.cockpit;
      /* 数据源快照随 read 一起回（第 218 轮）：刷新 = 重新 read，读数永远现采。 */
      state.sources = r.sources && typeof r.sources === "object" ? r.sources : {};
    }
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
    const list = ((state.cockpit && state.cockpit.widgets) || []).filter(
      (w) => !w.hidden && w.views.includes(vid)
    );
    const v = views().find((x) => x.id === vid);
    const order = v && Array.isArray(v.order) ? v.order : [];
    if (!order.length) return list;
    const byId = new Map(list.map((w) => [w.id, w]));
    const out = [];
    for (const id of order) {
      if (byId.has(id)) { out.push(byId.get(id)); byId.delete(id); }
    }
    for (const w of list) if (byId.has(w.id)) out.push(w);
    return out;
  }
  function trackOf(w) {
    if (!w.trackId || !state.cockpit) return null;
    return state.cockpit.tracks.find((t) => t.id === w.trackId) || null;
  }
  function widgetById(id) {
    return ((state.cockpit && state.cockpit.widgets) || []).find((w) => w.id === String(id)) || null;
  }
  /** 切换视图后回到内容顶部（不然从长列表底部切过去会停在半截）。 */
  function switchView(id) {
    state.view = String(id || "all");
    render();
    const body = document.querySelector("#cockpit-modal .cp-body");
    if (body) body.scrollTop = 0;
  }

  /* ---------------- 数据源（第 218 轮：只读快照，现采于主进程 cockpit_sources.js） ---------------- */

  /* 能直接吃 studio 源（公众号）的卡片类型；新卡种要吃新源 = 在这里补一个映射分支。 */
  const STUDIO_TYPES = ["metric", "ops-funnel", "decide"];
  /* 第 260 轮：能直接吃 hot 源（热点事件热榜）的卡片类型。 */
  const HOT_TYPES = ["heat"];
  const HOT_TREND_KEYS = { new: "wbHotTrendNew", up: "wbHotTrendUp", down: "wbHotTrendDown", flat: "wbHotTrendFlat" };
  const SOURCE_KEYS = { manual: "wbSrcManual", studio: "wbSrcStudio", hot: "wbSrcHot", registry: "wbSrcRegistry" };

  function srcKind(w) {
    const s = w && w.source && typeof w.source === "object" ? w.source : null;
    const k = String((s && s.kind) || "manual");
    return ["manual", "studio", "hot", "registry"].includes(k) ? k : "manual";
  }
  function srcEntry(kind) {
    const e = (state.sources || {})[kind];
    return e && typeof e === "object" ? e : null;
  }
  function srcLabel(kind) {
    const key = SOURCE_KEYS[kind];
    const t = key ? T(key) : "";
    return t && t !== key ? t : kind;
  }
  function fmtClock(iso) {
    const d = new Date(String(iso || ""));
    if (isNaN(d.getTime())) return "";
    const p = (n) => (n < 10 ? "0" + n : String(n));
    return p(d.getHours()) + ":" + p(d.getMinutes());
  }
  /** studio 源 → 各卡片类型的展示模型；源失败 / 无数据 / 卡种不吃 studio 都返 null（走诚实空态）。 */
  function studioModel(w) {
    if (!w || !STUDIO_TYPES.includes(w.type)) return null;
    const e = srcEntry("studio");
    const d = e && e.ok && e.data ? e.data : null;
    if (!d) return null;
    const c = d.counts || {};
    if (w.type === "metric") {
      const ops = d.ops && d.ops.ok ? d.ops : null;
      const hasReads = Boolean(ops && ops.status === "ready");
      const reads = hasReads
        ? (ops.reads_median != null ? ops.reads_median : ops.reads_sum)
        : (c.reads_n ? (c.reads_value != null ? c.reads_value : c.reads_n) : "–");
      return {
        tiles: [
          { value: String(c.need_you != null ? c.need_you : 0), label: T("wbStudioTileDraftBox") },
          { value: String(c.published_week != null ? c.published_week : 0), label: T("wbStudioTilePublished") },
          { value: String(reads), label: T(hasReads ? "wbOpsMedian" : "wbStudioTileReads") },
          { value: String(c.topics_pool != null ? c.topics_pool : 0), label: T("wbStudioTilePool") },
        ],
      };
    }
    if (w.type === "ops-funnel") {
      const steps = (d.funnel && d.funnel.steps) || [];
      let frontier = -1;
      steps.forEach((s, i) => { if (Number(s.n) > 0) frontier = i; });
      return {
        tiles: [
          { value: String(c.need_you != null ? c.need_you : 0), label: T("wbStudioTileDraftBox") },
          { value: String(c.machine_ready != null ? c.machine_ready : 0), label: T("wbStudioTileReady") },
          { value: String(c.published_week != null ? c.published_week : 0), label: T("wbStudioTilePublished") },
        ],
        steps: steps.map((s, i) => ({
          label: String(s.label || s.key || "") + " " + String(s.n != null ? s.n : 0),
          state: Number(s.n) <= 0 ? "todo" : i === frontier ? "now" : "done",
        })),
      };
    }
    if (w.type === "decide") {
      return {
        items: (d.need_you || []).map((r) => ({
          text: String(r.title || r.id || ""),
          sub: r.source === "wechat_remote"
            ? T("wbWxDraftSub") + (r.brief ? " · " + r.brief : "")
            : String(r.brief || ""),
          action: T("wbStudioDecidePill"),
        })),
      };
    }
    return null;
  }

  /** 第 301 轮：studio 源里的运营数据快照（阅读/最高最低/带图对比/建议）。 */
  function studioOps() {
    const e = srcEntry("studio");
    const d = e && e.ok && e.data ? e.data : null;
    return d && d.ops && d.ops.ok ? d.ops : null;
  }

  /** 第 296 轮：studio 源里的公众号远程同步信息（草稿箱真数据 / 接口是否开放）。 */
  function studioRemote() {
    const e = srcEntry("studio");
    const d = e && e.ok && e.data ? e.data : null;
    return d && d.remote ? d.remote : null;
  }

  /** hot 源 → 热点卡展示模型（第 260 轮）：热榜条目折成 heat 卡的 word / heat / signal 三列；无读数返 null（走诚实空态）。
      第 263 轮：多带 digest（今日 AI 热点摘要，确定性、不调模型；没成形事件时为 null，摘要块不占位）。 */
  function hotModel(w) {
    if (!w || !HOT_TYPES.includes(w.type)) return null;
    const e = srcEntry("hot");
    const d = e && e.ok && e.data ? e.data : null;
    if (!d || !Array.isArray(d.entries) || !d.entries.length) return null;
    return {
      digest: hotDigest(d),
      items: d.entries.slice(0, 6).map((it) => ({
        id: it.id,
        word: String(it.title || ""),
        heat: T("wbHotHeat", { n: it.heat }),
        signal: T("wbHotSources", { n: it.participants }) + " · " + T(HOT_TREND_KEYS[it.trend] || "wbHotTrendFlat"),
        /* 第 290 轮：热点卡左侧日历线（日期 + 星期），时间只取真实 latest_at/first_at；没有就不画日历列。 */
        at: String(it.latest_at || it.first_at || ""),
      })),
    };
  }

  /** 今日 AI 热点摘要（第 263 轮）：只把 hot 快照里 digestHot 算好的事实折成句子（不调模型、不写观点、不读时钟）；
      没有成形事件 → null（摘要块不出现、不占位）。 */
  function hotDigest(d) {
    const g = d && d.digest && typeof d.digest === "object" ? d.digest : null;
    if (!g || !(Number(g.count) > 0) || !g.lead) return null;
    const lead = g.lead;
    const t = g.trends || {};
    const moves = [];
    if (Number(t.new) > 0) moves.push(T("wbHotDigestNew", { n: Number(t.new) }));
    if (Number(t.up) > 0) moves.push(T("wbHotDigestUp", { n: Number(t.up) }));
    if (Number(t.down) > 0) moves.push(T("wbHotDigestDown", { n: Number(t.down) }));
    const hours = Number(d.window_hours) > 0 ? Number(d.window_hours) : 48;
    return {
      asOf: fmtClock(d.at),
      lead: T("wbHotDigestLead", {
        h: hours,
        n: Number(g.count),
        title: String(lead.title || ""),
        heat: lead.heat != null ? lead.heat : "–",
        src: Number(lead.participants) || 0,
        trend: T(HOT_TREND_KEYS[lead.trend] || "wbHotTrendFlat"),
      }),
      moves: moves.join(" · "),
    };
  }

  /** 数据源健康卡：读注册表本身（collectAll 的读数）→ [{name, state, detail}]。 */
  function registryRows() {
    const out = [];
    const s = state.sources || {};
    for (const kind of Object.keys(s)) {
      const e = s[kind];
      if (!e || kind === "manual") continue;
      const st = e.ok ? (e.state === "ok" ? "ok" : ["warn", "fail"].includes(e.state) ? e.state : "ok") : "fail";
      out.push({
        name: srcLabel(kind),
        state: st,
        detail: st === "fail" ? T("wbSrcFailHint") : fmtClock(e.updatedAt),
      });
    }
    return out;
  }

  /* ---------------- 卡片渲染适配器（10 类全接入） ---------------- */

  function renderDecide(w, body, ctx) {
    const items = ctx && ctx.model ? (ctx.model.items || []) : (Array.isArray(w.items) ? w.items : []);
    if (!items.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbDecideEmpty")));
      return;
    }
    for (const it of items) {
      const row = el("div", "cp-row");
      const main = el("div", "cp-row-main");
      main.appendChild(el("span", "cp-row-text", String(it.text || "")));
      if (it.sub) main.appendChild(el("span", "cp-row-sub", String(it.sub)));
      row.appendChild(main);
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

  function renderMetric(w, body, ctx) {
    const tiles = ctx && ctx.model ? (ctx.model.tiles || []) : (Array.isArray(w.tiles) ? w.tiles : []);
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

  /** 抓取热点（第 261 轮）：显式动作才联网（RSS/JSON 源 → events.json），再重读快照。 */
  async function fetchHot() {
    if (!window.bitbot || typeof window.bitbot.cockpitHotCollect !== "function") return;
    if (state.hotBusy) return;
    state.hotBusy = true;
    state.hotMsg = null;
    render();
    let r = null;
    try { r = await window.bitbot.cockpitHotCollect({}); } catch (_) { r = null; }
    state.hotBusy = false;
    if (r && r.ok) {
      const failed = Array.isArray(r.sources) ? r.sources.filter((x) => !x.ok).length : 0;
      state.hotMsg = { key: failed > 0 ? "wbHotFetchDonePartial" : "wbHotFetchDone", n: Number(r.events) || 0, m: Number(r.qualified) || 0, k: failed, bad: false };
      await load();
    } else {
      const code = r && r.code ? String(r.code) : "all_failed";
      const key = code === "no_sources" ? "wbHotNoSources" : code === "bad_config" ? "wbHotBadConfig" : "wbHotFetchFail";
      state.hotMsg = { key, bad: true };
    }
    render();
  }

  /** 把一条热榜热点加进选题池（第 262 轮）；结果写进热点卡结果行，只入池不立稿。 */
  async function addHotTopic(id) {
    if (!id || !window.bitbot || !window.bitbot.wx || typeof window.bitbot.wx.run !== "function") return;
    state.hotMsg = null;
    let r = null;
    try { r = await window.bitbot.wx.run({ action: "hotTopic", hot_id: String(id) }); } catch (_) { r = null; }
    if (r && r.ok && r.added) state.hotMsg = { key: "wbHotAdded", bad: false };
    else if (r && r.ok && r.reason === "dup") state.hotMsg = { key: "wbHotAddDup", bad: false };
    else state.hotMsg = { key: "wbHotAddFail", bad: true };
    render();
  }

  /** 热点卡的抓取条：一个 ghost 胶囊（复用 cp-quick-chip）+ 一行结果人话；不伪造读数。 */
  function renderHotBar(card) {
    const bar = el("div", "cp-quick-chips cp-hot-bar");
    const btn = el("button", "cp-quick-chip cp-hot-fetch");
    btn.type = "button";
    btn.disabled = state.hotBusy === true;
    btn.innerHTML = icon("refresh", 13);
    btn.appendChild(el("span", null, T(state.hotBusy ? "wbHotFetching" : "wbHotFetch")));
    btn.addEventListener("click", () => { fetchHot(); });
    bar.appendChild(btn);
    const msg = state.hotMsg;
    if (msg && msg.key) {
      const text = String(msg.key).startsWith("wbHotFetchDone")
        ? T(msg.key, { n: msg.n || 0, m: msg.m || 0, k: msg.k || 0 })
        : T(msg.key);
      bar.appendChild(el("span", "cp-hot-msg" + (msg.bad ? " cp-src-err" : ""), text));
    }
    card.appendChild(bar);
  }

  /** 第 263 轮：今日 AI 热点摘要块——确定性事实句（不调模型），有数据才出、没数据不占位。 */
  function renderHotDigest(body, dg) {
    if (!dg) return;
    const box = el("div", "cp-hot-digest");
    const head = el("div", "cp-hot-digest-head");
    head.appendChild(el("span", "cp-hot-digest-title", T("wbHotDigestTitle")));
    if (dg.asOf) head.appendChild(el("span", "cp-hot-digest-at", T("wbHotDigestAsOf", { time: dg.asOf })));
    box.appendChild(head);
    box.appendChild(el("p", "cp-hot-digest-lead", dg.lead));
    if (dg.moves) box.appendChild(el("div", "cp-hot-digest-moves", dg.moves));
    box.appendChild(el("div", "cp-hot-digest-note", T("wbHotDigestNote")));
    body.appendChild(box);
  }

  function renderHeat(w, body, ctx) {
    const items = ctx && ctx.model ? (ctx.model.items || []) : (Array.isArray(w.items) ? w.items : []);
    if (!items.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbEmptyHeat")));
      return;
    }
    /* 第 263 轮：摘要只跟着成形热榜一起出（上面已 return 空态，无数据不占位）。 */
    if (ctx && ctx.model && ctx.model.digest) renderHotDigest(body, ctx.model.digest);
    /* 第 290 轮：只要有任意条目带真实时间，就整列画「日历线」（日期大字 + 星期小字 + 竖向连线），
       仿 AIHOT 日报往期的日期栏；手动 heat 卡没有时间，整列不画，保持旧样式。 */
    const hasCal = items.some((x) => x && x.at);
    const list = el("div", "cp-heat-list" + (hasCal ? " is-cal" : ""));
    for (const it of items) {
      /* 第 287 轮：热榜条目整行可点开「热点详情」抽屉（排名 / 热度 / 来源清单 / 打开原文 / 加入选题池）。 */
      const hasId = Boolean(it.id);
      const row = el("div", "cp-heat-row");
      if (hasCal) {
        const cal = el("span", "cp-heat-cal");
        const dt = it.at ? new Date(it.at) : null;
        if (dt && !isNaN(dt.getTime())) {
          cal.appendChild(el("span", "cp-heat-cal-d", String(dt.getDate()).padStart(2, "0")));
          cal.appendChild(el("span", "cp-heat-cal-w", T("wbDow" + dt.getDay())));
          cal.title = it.at;
        } else {
          cal.appendChild(el("span", "cp-heat-cal-d cp-heat-cal-na", "·"));
        }
        row.appendChild(cal);
      }
      const main = el(hasId ? "button" : "div", "cp-heat-main" + (hasId ? " is-click" : ""));
      if (hasId) {
        main.type = "button";
        main.title = T("wbHotDetailTitle");
        main.setAttribute("aria-label", T("wbHotDetailTitle") + " · " + String(it.word || ""));
        main.addEventListener("click", () => { state.drawer = { kind: "hotItem", id: String(it.id) }; render(); });
      }
      if (hasCal) {
        /* 第 290 轮：带日历线时改两行——第一行标题（最多两行）+ 右箭头，第二行热度/来源/趋势，避免窄卡里挤成一团。 */
        const top = el("span", "cp-heat-top");
        top.appendChild(el("span", "cp-heat-word", String(it.word || "")));
        if (hasId) {
          const go = el("span", "cp-heat-go");
          go.innerHTML = icon("chevron-right", 13);
          top.appendChild(go);
        }
        main.appendChild(top);
        const meta = el("span", "cp-heat-meta");
        if (it.heat) meta.appendChild(el("span", "cp-tag", String(it.heat)));
        if (it.signal) meta.appendChild(el("span", "cp-heat-signal", String(it.signal)));
        if (meta.childNodes.length) main.appendChild(meta);
      } else {
        main.appendChild(el("span", "cp-heat-word", String(it.word || "")));
        if (it.heat) main.appendChild(el("span", "cp-tag", String(it.heat)));
        if (it.signal) main.appendChild(el("span", "cp-heat-signal", String(it.signal)));
        if (hasId) {
          const go = el("span", "cp-heat-go");
          go.innerHTML = icon("chevron-right", 13);
          main.appendChild(go);
        }
      }
      row.appendChild(main);
      /* 第 262 轮：热点条目可一句话收进选题池；手动 heat 卡没有 id，不出现这个钮。 */
      if (hasId) {
        const add = iconButton("plus", 13, T("wbHotAddTopic"), "cp-icon-btn-sm");
        add.addEventListener("click", () => addHotTopic(String(it.id)));
        row.appendChild(add);
      }
      list.appendChild(row);
    }
    body.appendChild(list);
  }

  function renderSteps(steps, body) {
    if (!steps.length) return;
    const box = el("div", "cp-steps");
    for (const st of steps) {
      const s = ["done", "now", "todo"].includes(String(st.state)) ? String(st.state) : "todo";
      const node = el("span", "cp-step is-" + s, String(st.label || ""));
      node.title = T("wbStep" + cap(s));
      box.appendChild(node);
    }
    body.appendChild(box);
  }

  function renderFunnel(w, body, ctx) {
    const model = ctx && ctx.model ? ctx.model : null;
    const tiles = model ? (model.tiles || []) : (Array.isArray(w.tiles) ? w.tiles : []);
    const steps = model ? (model.steps || []) : (Array.isArray(w.items) ? w.items : []);
    if (!tiles.length && !steps.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbEmptyOps")));
      return;
    }
    if (tiles.length) body.appendChild(tilesGrid(tiles));
    renderSteps(steps, body);
    if (srcKind(w) === "studio") { renderOpsData(body); renderStudioSync(body); }
  }

  /** 第 301 轮：工作台运营数据区 —— 有阅读样本时摊开真数字；没有时诚实空态 + 导入后台导出表。 */
  function renderOpsData(body) {
    const ops = studioOps();
    if (!ops) return;
    const box = el("div", "cp-ops-data");
    const head = el("div", "cp-ops-subhead");
    head.appendChild(el("span", null, T("wbOpsTitle")));
    if (ops.synced_at) head.appendChild(el("span", "cp-ops-sync-at", T("wbOpsUpdatedAt", { t: fmtClock(ops.synced_at) })));
    box.appendChild(head);
    if (ops.status === "ready") {
      const tiles = el("div", "cp-tiles");
      const addTile = (value, label) => {
        const t = el("div", "cp-tile");
        t.appendChild(el("div", "cp-tile-value", String(value)));
        t.appendChild(el("div", "cp-tile-label", label));
        tiles.appendChild(t);
      };
      addTile(ops.published, T("wbOpsPublished"));
      addTile(ops.with_read, T("wbOpsWithRead"));
      addTile(ops.reads_median != null ? ops.reads_median : "–", T("wbOpsMedian"));
      box.appendChild(tiles);
      if (ops.best) {
        const line = el("div", "cp-ops-line");
        line.appendChild(el("span", "cp-ops-line-label", T("wbOpsBest")));
        line.appendChild(el("span", "cp-ops-line-val", "《" + String(ops.best.title || "").slice(0, 28) + "》 " + (ops.best.read != null ? ops.best.read : "—")));
        box.appendChild(line);
      }
      const wc = ops.formats && ops.formats.with_cards ? ops.formats.with_cards : null;
      const nc = ops.formats && ops.formats.no_cards ? ops.formats.no_cards : null;
      if (wc && nc && wc.n > 0 && nc.n > 0) {
        box.appendChild(el("div", "cp-ops-note", T("wbOpsFormats", { a: wc.n, x: wc.avg_read != null ? wc.avg_read : "—", b: nc.n, y: nc.avg_read != null ? nc.avg_read : "—" })));
      }
      const advice = Array.isArray(ops.advice) && ops.advice[0] ? String(ops.advice[0]) : "";
      if (advice) box.appendChild(el("div", "cp-ops-note", advice));
    } else {
      const text = ops.status === "no_reads"
        ? T("wbOpsNoReads", { n: ops.published || 0 })
        : T("wbOpsEmpty");
      const empty = el("div", "cp-ops-empty");
      empty.appendChild(el("div", "cp-ops-empty-text", text));
      box.appendChild(empty);
    }
    const act = el("div", "cp-ops-actions");
    const imp = el("button", "cp-ops-sync cp-ops-import" + (ops.status === "ready" ? "" : " is-primary"));
    imp.type = "button";
    imp.disabled = !!state.wxImportBusy;
    imp.innerHTML = icon("download", 13);
    imp.appendChild(el("span", null, T(state.wxImportBusy ? "wbOpsImporting" : ops.status === "ready" ? "wbOpsImportAgain" : "wbOpsImport")));
    imp.addEventListener("click", importWechatOps);
    act.appendChild(imp);
    if (state.wxMsg) act.appendChild(el("span", "cp-ops-sync-at", state.wxMsg));
    box.appendChild(act);
    body.appendChild(box);
  }

  async function importWechatOps() {
    if (state.wxImportBusy) return;
    const api = window.bitbot && window.bitbot.wx;
    if (!api || typeof api.importHistory !== "function") {
      state.wxErr = T("wbOpsImportUnavailable");
      render();
      return;
    }
    state.wxImportBusy = true;
    state.wxErr = "";
    state.wxMsg = "";
    render();
    try {
      const r = await api.importHistory();
      if (r && r.canceled) {
        /* 用户取消选择：不报错 */
      } else if (r && r.ok) {
        state.wxMsg = T("wbOpsImportDone", { n: r.with_read != null ? r.with_read : (r.total || 0) });
        await load();
      } else {
        state.wxErr = T("wbOpsImportFailMsg", { msg: String((r && (r.hint || r.error)) || T("wbOpsImportFail")) });
      }
    } catch (err) {
      state.wxErr = T("wbOpsImportFailMsg", { msg: String((err && err.message) || T("wbOpsImportFail")) });
    }
    state.wxImportBusy = false;
    render();
  }

  /** 第 296 轮：工作台「同步公众号」——拉草稿箱真数据并刷新 studio 源；读不到的接口如实说。 */
  function renderStudioSync(body) {
    const remote = studioRemote();
    const row = el("div", "cp-ops-actions");
    const btn = el("button", "cp-ops-sync");
    btn.type = "button";
    btn.disabled = !!state.wxBusy;
    btn.innerHTML = icon("refresh", 13);
    btn.appendChild(el("span", null, T(state.wxBusy ? "wbWxSyncing" : "wbWxSync")));
    btn.addEventListener("click", syncWechat);
    row.appendChild(btn);
    if (remote && remote.synced_at) {
      row.appendChild(el("span", "cp-ops-sync-at", T("wbWxSyncedAt", { t: fmtClock(remote.synced_at) })));
    }
    body.appendChild(row);
    let note = "";
    if (remote && remote.synced_at) {
      const bits = [];
      if (remote.drafts_ok) bits.push(T("wbWxSyncDone", { n: remote.drafts_total || 0 }));
      if (!remote.stats_ok) bits.push(T("wbWxSyncStatsHint"));
      note = bits.join(" · ");
    }
    if (state.wxErr) note = state.wxErr;
    if (note) body.appendChild(el("div", "cp-ops-note" + (state.wxErr ? " cp-src-err" : ""), note));
  }

  async function syncWechat() {
    if (state.wxBusy) return;
    if (!window.bitbot || !window.bitbot.wx || typeof window.bitbot.wx.sync !== "function") {
      state.wxErr = T("wbWxSyncUnavailable");
      render();
      return;
    }
    state.wxBusy = true;
    state.wxErr = "";
    render();
    try {
      const r = await window.bitbot.wx.sync();
      if (!(r && r.ok)) {
        state.wxErr = T("wbWxSyncFailMsg", { msg: String((r && (r.hint || r.error)) || T("wbWxSyncFail")) });
      }
      await load();
    } catch (err) {
      state.wxErr = T("wbWxSyncFailMsg", { msg: String((err && err.message) || T("wbWxSyncFail")) });
    }
    state.wxBusy = false;
    render();
  }

  function renderSources(w, body, ctx) {
    const fromRegistry = !!(ctx && ctx.registry);
    const items = fromRegistry ? ctx.registry : (Array.isArray(w.items) ? w.items : []);
    if (!items.length) {
      body.appendChild(el("div", "cp-empty-line", T(fromRegistry ? "wbRegistryEmpty" : "wbEmptySources")));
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
    /* 第 218 轮：源卡（studio / registry）只读，数据由 cockpit_sources 现采，不给手动编辑入口。 */
    if (srcKind(w) !== "manual") return null;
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
      add.addEventListener("click", () => addTemplate(tpl));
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
    const editingView = Boolean(state.drawer && state.drawer.kind === "newView" && state.drawer.id);
    create.appendChild(el("span", null, T(editingView ? "wbEditSave" : "wbCreateView")));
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

  const DRAWER_TITLE = { add: "wbAddCard", newView: "wbNewView", edit: "wbEditContent", detail: "wbSourceDetail", hotItem: "wbHotDetailTitle", confirmDelView: "wbDelView" };

  /** 详情抽屉的行（第 218 轮）：studio 源卡把真读数摊开；registry 卡列出各源健康；失败如实写错误。 */
  function detailRows(w) {
    const kind = srcKind(w);
    if (kind === "registry") {
      return registryRows().map((r) => ({ label: r.name, value: T("wbSrc" + cap(r.state)), sub: r.detail }));
    }
    const e = srcEntry(kind);
    if (!e || !e.ok || !e.data) {
      return [{ label: srcLabel(kind) + " · " + T("wbSrcFail"), value: "", sub: T("wbSrcFailHint") }];
    }
    const d = e.data;
    const rows = [];
    if (w.type === "decide") {
      for (const it of d.need_you || []) {
        const remoteDraft = it.source === "wechat_remote";
        rows.push({
          label: String(it.title || it.id || ""),
          value: remoteDraft ? T("wbStudioDecidePill") : String(it.status || ""),
          sub: remoteDraft ? (T("wbWxDraftSub") + (it.brief ? " · " + it.brief : "")) : String(it.brief || it.you_do || ""),
        });
      }
      return rows;
    }
    const c = d.counts || {};
    if (w.type === "metric") {
      rows.push({ label: T("wbStudioTileDraftBox"), value: String(c.need_you != null ? c.need_you : 0) });
      rows.push({ label: T("wbStudioTileReady"), value: String(c.machine_ready != null ? c.machine_ready : 0) });
      rows.push({ label: T("wbStudioTilePublished"), value: String(c.published_week != null ? c.published_week : 0) });
      const ops = d.ops && d.ops.ok ? d.ops : null;
      if (ops && ops.status === "ready") {
        rows.push({ label: T("wbOpsMedian"), value: ops.reads_median != null ? String(ops.reads_median) : "–", sub: T("wbOpsPublished") + " " + ops.published + " · " + T("wbOpsWithRead") + " " + ops.with_read });
      } else {
        rows.push({ label: T("wbStudioTileReads"), value: "–" });
      }
      rows.push({ label: T("wbStudioTilePool"), value: String(c.topics_pool != null ? c.topics_pool : 0) });
      return rows;
    }
    if (w.type === "ops-funnel") {
      const fn = d.funnel || {};
      rows.push({ label: T("wbStudioFunnel"), value: "", sub: String(fn.summary || "") });
      for (const s of fn.steps || []) {
        rows.push({
          label: String(s.label || s.key || ""),
          value: String(s.n != null ? s.n : 0) + (s.rate == null ? "" : " · " + s.rate + "%"),
        });
      }
      const rm = d.remote;
      if (rm && rm.synced_at) {
        rows.push({
          label: T("wbWxRemoteDetail"),
          value: T("wbWxSyncDone", { n: rm.drafts_total || 0 }),
          sub: T("wbWxSyncedAt", { t: fmtClock(rm.synced_at) }) + (rm.stats_ok ? "" : " · " + T("wbWxSyncStatsHint")),
        });
      }
      const ops = d.ops && d.ops.ok ? d.ops : null;
      if (ops) {
        rows.push({ label: T("wbOpsTitle"), value: ops.status === "ready" ? String(ops.reads_median != null ? ops.reads_median : "–") : T(ops.status === "no_reads" ? "wbOpsNoReadsShort" : "wbOpsEmptyShort"), sub: ops.source ? String(ops.source) : "" });
        if (ops.best) rows.push({ label: T("wbOpsBest"), value: String(ops.best.read != null ? ops.best.read : "—"), sub: String(ops.best.title || "") });
        for (const a of (ops.advice || []).slice(0, 2)) rows.push({ label: T("wbOpsAdvice"), value: "", sub: String(a) });
      }
      return rows;
    }
    if (kind === "hot") {
      const m = hotModel(w);
      if (!m) rows.push({ label: T("wbHotEmpty"), value: "", sub: "" });
      else for (const it of m.items || []) rows.push({ label: it.word, value: it.heat, sub: it.signal });
      return rows;
    }
    return rows;
  }

  function renderDelViewDrawer(drawer) {
    const v = views().find((x) => x.id === (state.drawer && state.drawer.id));
    const body = el("div", "cp-drawer-body");
    if (!v) {
      body.appendChild(el("div", "cp-empty-line", T("wbPlaceholder")));
      drawer.appendChild(body);
      return;
    }
    const name = viewLabel(v);
    body.appendChild(el("p", "cp-confirm-text", T("wbDelViewConfirmDesc", { name })));
    const actions = el("div", "cp-form-actions");
    const del = el("button", "cp-btn-danger cp-delview-confirm");
    del.type = "button";
    del.innerHTML = icon("trash", 14);
    del.appendChild(el("span", null, T("wbDelViewConfirmBtn")));
    del.addEventListener("click", () => { deleteView(v.id); });
    actions.appendChild(del);
    const cancel = el("button", "cp-btn-text", T("wbEditCancel"));
    cancel.type = "button";
    cancel.addEventListener("click", () => { state.drawer = null; render(); });
    actions.appendChild(cancel);
    body.appendChild(actions);
    drawer.appendChild(body);
  }

  function renderDetailDrawer(drawer, widgetId) {
    const w = widgetById(widgetId);
    const body = el("div", "cp-drawer-body");
    const rows = w ? detailRows(w) : [];
    if (!rows.length) {
      body.appendChild(el("div", "cp-empty-line", T("wbDetailEmpty")));
    } else {
      for (const r of rows) {
        const row = el("div", "cp-det-row");
        const top = el("div", "cp-det-top");
        top.appendChild(el("span", "cp-det-label", String(r.label || "")));
        if (r.value) top.appendChild(el("span", "cp-det-value", String(r.value)));
        row.appendChild(top);
        if (r.sub) row.appendChild(el("div", "cp-det-sub", String(r.sub)));
        body.appendChild(row);
      }
    }
    drawer.appendChild(body);
  }

  /** 第 287 轮：按事件 id 取当前热榜条目（真实读数，不从卡片 DOM 反推）。 */
  function hotEntryById(id) {
    const e = srcEntry("hot");
    const d = e && e.ok && e.data ? e.data : null;
    const list = d && Array.isArray(d.entries) ? d.entries : [];
    return list.find((x) => String(x && x.id) === String(id)) || null;
  }

  /** 第 287 轮：热点详情抽屉——标题、排名/热度/趋势、参与来源清单、最近更新时间；主 CTA 打开原文，次按钮加入选题池。 */
  function renderHotDetailDrawer(drawer, id) {
    const body = el("div", "cp-drawer-body");
    const it = hotEntryById(id);
    if (!it) {
      body.appendChild(el("div", "cp-empty-line", T("wbHotDetailGone")));
      drawer.appendChild(body);
      return;
    }
    const box = el("div", "cp-hot-det");
    box.appendChild(el("div", "cp-hot-det-title", String(it.title || "")));
    const meta = el("div", "cp-hot-det-meta");
    if (it.rank) meta.appendChild(el("span", "cp-tag", T("wbHotDetailRank", { n: it.rank })));
    meta.appendChild(el("span", "cp-tag", T("wbHotHeat", { n: it.heat })));
    meta.appendChild(el("span", "cp-tag", T("wbHotSources", { n: it.participants || 0 }) + " · " + T(HOT_TREND_KEYS[it.trend] || "wbHotTrendFlat")));
    box.appendChild(meta);
    const names = Array.isArray(it.source_names) ? it.source_names : [];
    if (names.length) {
      box.appendChild(el("div", "cp-drawer-sec", T("wbHotDetailSources")));
      const srcs = el("div", "cp-hot-det-srcs");
      for (const nm of names) srcs.appendChild(el("span", "cp-row-pill", String(nm)));
      box.appendChild(srcs);
    }
    if (it.latest_at) box.appendChild(el("div", "cp-hot-det-time", T("wbHotDetailTime", { time: fmtClock(it.latest_at) })));
    body.appendChild(box);
    const msg = state.hotMsg;
    if (msg && msg.key) {
      const text = String(msg.key).startsWith("wbHotFetchDone")
        ? T(msg.key, { n: msg.n || 0, m: msg.m || 0, k: msg.k || 0 })
        : T(msg.key);
      body.appendChild(el("div", "cp-hot-msg" + (msg.bad ? " cp-src-err" : ""), text));
    }
    const actions = el("div", "cp-form-actions");
    if (it.url) {
      const open = el("button", "cp-btn-primary");
      open.type = "button";
      open.innerHTML = icon("link", 14);
      open.appendChild(el("span", null, T("wbHotDetailOpen")));
      open.addEventListener("click", () => {
        try {
          if (window.bitbot && window.bitbot.links && typeof window.bitbot.links.open === "function") {
            window.bitbot.links.open({ url: String(it.url), source: "cockpit-hot" });
          }
        } catch (_) {}
      });
      actions.appendChild(open);
    }
    const add = el("button", "cp-btn-text");
    add.type = "button";
    add.textContent = T("wbHotAddTopic");
    add.addEventListener("click", () => addHotTopic(String(id)));
    actions.appendChild(add);
    body.appendChild(actions);
    drawer.appendChild(body);
  }

  function renderDrawer() {
    const drawer = document.getElementById("cockpit-drawer");
    if (!drawer) return;
    clear(drawer);
    const d = state.drawer;
    if (!d) return;
    const titleKey = d.kind === "newView" && d.id ? "wbEditView" : (DRAWER_TITLE[d.kind] || "wbAddCard");
    drawerHead(drawer, titleKey);
    if (d.kind === "add") renderAddDrawer(drawer);
    else if (d.kind === "newView") renderNewViewDrawer(drawer);
    else if (d.kind === "edit") renderEditDrawer(drawer, d.id);
    else if (d.kind === "detail") renderDetailDrawer(drawer, d.id);
    else if (d.kind === "hotItem") renderHotDetailDrawer(drawer, d.id);
    else if (d.kind === "confirmDelView") renderDelViewDrawer(drawer);
  }

  async function applyCockpit(tplId) {
    const r = await saveAction({ op: "applyTemplate", templateId: tplId });
    if (r && r.viewId) {
      state.drawer = null;
      switchView(r.viewId);
    }
  }

  async function createView() {
    const name = String(state.newView.name || "").trim();
    if (!name) return;
    const editId = state.drawer && state.drawer.kind === "newView" ? state.drawer.id : null;
    const view = editId ? { id: editId, name, icon: state.newView.icon } : { name, icon: state.newView.icon };
    const r = await saveAction({ op: "upsertView", view });
    if (r && r.viewId) {
      state.drawer = null;
      state.newView = { name: "", icon: "layout-grid" };
      switchView(r.viewId);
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

  /* 第 285 轮：模板自带源（registry / hot）要跟着落到新卡上；默认 manual。
     模板对象直接传入（旧调用传 type 字符串仍兼容），这样同类型的「热点追踪」与「AI 热点」各自绑各的源。 */
  function addTemplate(tpl) {
    const def = tpl && typeof tpl === "object" ? tpl : TEMPLATES.find((t) => t.type === String(tpl));
    const type = String((def && def.type) || tpl || "");
    const kind = def && (def.source === "registry" || def.source === "hot") ? def.source : "manual";
    const id = "w-" + type + "-" + Date.now().toString(36);
    saveAction({
      op: "upsertWidget",
      widget: {
        id,
        type,
        span: 6,
        views: [state.view],
        source: { kind },
        items: [],
        tiles: [],
      },
    });
  }

  /* ---------------- 卡片外壳 / 视图标签 ---------------- */

  function tplKey(type) {
    return "wbTpl" + cap(type).replace(/-(.)/g, (_, c) => c.toUpperCase());
  }

  const DEFAULT_VIEW_NAMES = ["总览", "投资", "内容", "追踪", "经验"];

  function viewLabel(v) {
    const id = String((v && v.id) || "");
    const custom = Boolean(v && v.name && !DEFAULT_VIEW_NAMES.includes(v.name));
    if (v && v.template) {
      if (custom) return v.name;
      const key = "wbCockpit" + cap(v.template);
      const t = T(key);
      const base = t === key ? v.template : t;
      const same = views().filter((x) => x.template === v.template);
      const idx = same.findIndex((x) => x.id === v.id);
      return idx > 0 ? base + " " + (idx + 1) : base;
    }
    const key = "wbView" + cap(id);
    const t = T(key);
    if (t !== key) return custom ? v.name : t;
    return (v && v.name) || id;
  }

  function nextSpanOf(span) {
    const order = [4, 6, 8, 12];
    return order[(order.indexOf(span) + 1) % order.length];
  }

  function cycleSpan(w) {
    saveAction({ op: "setSpan", id: w.id, span: nextSpanOf(w.span) });
  }

  /* 航道状态四档（顺序与 cockpit_store.TRACK_STATES 一致）：卡片头上的状态胶囊点一下切下一档。 */
  const ST_ORDER = ["active", "watching", "decided", "paused"];
  const ST_KEYS = { active: "wbStActive", watching: "wbStWatching", decided: "wbStDecided", paused: "wbStPaused" };
  function nextStatusOf(st) {
    return ST_ORDER[(ST_ORDER.indexOf(st) + 1) % ST_ORDER.length];
  }

  /** 源卡脚注：数据源名 + 状态点 + 更新时间；点开「数据源详情」抽屉（真读数摊开）。 */
  function renderSourceFoot(card, w) {
    const kind = srcKind(w);
    const e = srcEntry(kind);
    const st = !e ? "warn" : e.ok ? (e.state === "ok" ? "ok" : ["warn", "fail"].includes(e.state) ? e.state : "ok") : "fail";
    const btn = el("button", "cp-src-foot");
    btn.type = "button";
    btn.appendChild(el("span", "cp-src-dot is-" + st));
    btn.appendChild(el("span", "cp-src-foot-name", srcLabel(kind)));
    btn.appendChild(el("span", "cp-src-foot-time", e ? (st === "fail" ? T("wbSrcFail") : fmtClock(e.updatedAt)) : ""));
    btn.appendChild(el("span", "cp-src-foot-more", T("wbSrcDetail")));
    btn.title = T("wbSourceDetail");
    btn.setAttribute("aria-label", T("wbSourceDetail") + " · " + srcLabel(kind));
    btn.addEventListener("click", () => { state.drawer = { kind: "detail", id: w.id }; render(); });
    card.appendChild(btn);
  }

  /* ---------------- 卡片拖拽排序 / 一句话交给 Bot（第 251 轮） ---------------- */

  function clearDropMarks() {
    document.querySelectorAll(".cp-card.drop-before, .cp-card.drop-after").forEach((n) => {
      n.classList.remove("drop-before", "drop-after");
    });
    document.querySelectorAll(".cp-grid.is-drop-end").forEach((n) => n.classList.remove("is-drop-end"));
  }

  function orderAfterMove(dragId, targetId, after) {
    const ids = widgets().map((w) => w.id).filter((id) => id !== dragId);
    if (!targetId) { ids.push(dragId); return ids; }
    let idx = ids.indexOf(targetId);
    if (idx < 0) idx = ids.length - 1;
    else if (after) idx += 1;
    ids.splice(idx, 0, dragId);
    return ids;
  }

  function finishDrop() {
    const dragId = state.dragId;
    const drop = state.drop;
    state.dragId = null;
    state.drop = null;
    clearDropMarks();
    if (!dragId || !drop || dragId === drop.id) { render(); return; }
    const order = orderAfterMove(dragId, drop.id, Boolean(drop.after));
    saveAction({ op: "setViewOrder", viewId: state.view, order });
  }

  function moveCard(w, dir) {
    const ids = widgets().map((x) => x.id);
    const i = ids.indexOf(w.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    ids[i] = ids[j];
    ids[j] = w.id;
    saveAction({ op: "setViewOrder", viewId: state.view, order: ids });
  }

  function handToBot(text) {
    const prompt = String(text || "").trim();
    if (!prompt) return;
    close();
    try {
      const chat = document.querySelector('#app-rail .app-rail-item[data-app-domain="chat"]');
      if (chat) chat.click();
    } catch (_) {}
    setTimeout(() => {
      const box = document.querySelector("#composer #text");
      if (!box) return;
      box.value = prompt;
      try { box.dispatchEvent(new Event("input", { bubbles: true })); } catch (_) {}
      try { box.focus(); box.setSelectionRange(box.value.length, box.value.length); } catch (_) {}
    }, 160);
  }

  function renderQuickBar(body) {
    const quick = el("section", "cp-quick");
    quick.appendChild(el("div", "cp-quick-title", T("wbQuickTitle")));
    const row = el("div", "cp-quick-row");
    const input = el("input", "cp-quick-input");
    input.type = "text";
    input.placeholder = T("wbQuickPh");
    input.setAttribute("aria-label", T("wbQuickTitle"));
    const send = el("button", "cp-btn-primary cp-quick-send");
    send.type = "button";
    send.innerHTML = icon("send", 15);
    send.appendChild(el("span", null, T("wbQuickSend")));
    const submit = () => { const v = input.value.trim(); if (v) handToBot(v); };
    send.addEventListener("click", submit);
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && !ev.isComposing) { ev.preventDefault(); submit(); } });
    row.appendChild(input);
    row.appendChild(send);
    quick.appendChild(row);
    const chips = el("div", "cp-quick-chips");
    const presets = [
      ["wbQuickTrack", "帮我在工作台新建一条航道：先说清要追什么、怎么算有结果，再建卡。"],
      ["wbQuickReview", "帮我做今天的盘后复盘：按 3 个问题复盘，并把结论记进工作台。"],
      ["wbQuickHot", "帮我追踪今天的热点：先给我 3 个值得跟的线索，并建一条追踪航道。"],
      ["wbQuickLearn", "帮我记一条经验：从今天做过的事里提炼一条可复用的结论。"],
    ];
    for (const [key, prompt] of presets) {
      const chip = el("button", "cp-quick-chip", T(key));
      chip.type = "button";
      chip.addEventListener("click", () => { input.value = prompt; input.focus(); });
      chips.appendChild(chip);
    }
    quick.appendChild(chips);
    body.appendChild(quick);
  }

  function renderCard(w, index, total) {
    const card = el("article", "cp-card");
    card.dataset.widget = w.id;
    card.dataset.type = w.type;
    card.dataset.span = String(w.span || 6);
    card.style.setProperty("--span", String(w.span || 6));

    const kind = srcKind(w);
    const studioCapable = kind === "studio" && STUDIO_TYPES.includes(w.type);
    const hotCapable = kind === "hot" && HOT_TYPES.includes(w.type);

    const head = el("div", "cp-card-head");
    const iconWrap = el("span", "cp-card-icon");
    iconWrap.innerHTML = icon(TYPE_ICON[w.type] || "link", 15);
    head.appendChild(iconWrap);
    const track = w.type === "track" ? trackOf(w) : null;
    /* 航道卡用航道标题（两张航道卡不再同名「航道进展」）；其它卡仍走 title / 类型名。 */
    /* 第 285 轮：hot 源的 heat 卡（种子 w-aihot 与手动加的 AI 热点）统一叫「AI 热点」；手动 heat 卡仍是「热点追踪」。 */
    const cardTitle = (track && track.title) || w.title || (srcKind(w) === "hot" && w.type === "heat" ? T("wbTplAihot") : T(tplKey(w.type)));
    head.appendChild(el("span", "cp-card-title", cardTitle));
    if (w.type === "track") {
      /* 航道状态胶囊：点一下切到下一档（active → watching → decided → paused → active），落 cockpit.json。 */
      if (track) {
        const cur = ST_ORDER.includes(track.status) ? track.status : "active";
        const next = nextStatusOf(cur);
        const pill = el("button", "cp-status-pill is-" + cur);
        pill.type = "button";
        pill.appendChild(el("span", "cp-status-dot"));
        pill.appendChild(el("span", null, T(ST_KEYS[cur])));
        const label = T("wbTrackStatus") + " · " + T(ST_KEYS[next]);
        pill.title = label;
        pill.setAttribute("aria-label", label);
        pill.addEventListener("click", () => saveAction({ op: "setTrackStatus", trackId: track.id, status: next }));
        head.appendChild(pill);
      }
    }
    /* 拖拽手柄：按住六点拖到目标卡左/右半区，落 setViewOrder；编辑态外也可用。 */
    const grip = iconButton("grip", 14, T("wbDragCard"), "cp-drag-handle");
    grip.draggable = true;
    grip.addEventListener("dragstart", (ev) => {
      state.dragId = w.id;
      state.drop = null;
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = "move";
        try { ev.dataTransfer.setData("text/plain", w.id); } catch (_) {}
      }
      card.classList.add("is-dragging");
    });
    grip.addEventListener("dragend", () => {
      card.classList.remove("is-dragging");
      state.dragId = null;
      state.drop = null;
      clearDropMarks();
    });
    head.appendChild(grip);
    card.appendChild(head);

    card.addEventListener("dragover", (ev) => {
      if (!state.dragId || state.dragId === w.id) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
      const rect = card.getBoundingClientRect();
      const after = ev.clientX > rect.left + rect.width / 2;
      if (state.drop && state.drop.id === w.id && state.drop.after === after) return;
      clearDropMarks();
      card.classList.add(after ? "drop-after" : "drop-before");
      state.drop = { id: w.id, after };
    });
    card.addEventListener("dragleave", (ev) => {
      if (ev.relatedTarget && card.contains(ev.relatedTarget)) return;
      card.classList.remove("drop-before", "drop-after");
    });
    card.addEventListener("drop", (ev) => {
      if (!state.dragId) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (state.dragId === w.id) { state.dragId = null; state.drop = null; clearDropMarks(); return; }
      finishDrop();
    });

    const body = el("div", "cp-card-body");
    const renderer = RENDERERS[w.type];
    const ctx = {
      model: studioCapable ? studioModel(w) : hotCapable ? hotModel(w) : null,
      registry: kind === "registry" ? registryRows() : null,
    };
    if (studioCapable && !ctx.model) {
      /* 源失败 / 无读数：如实说，不拿「还没有内容」冒充；技术原因只留在详情抽屉，不把路径/错误码甩给用户。 */
      body.appendChild(el("div", "cp-empty-line cp-src-err", T("wbSrcFailHint")));
    } else if (hotCapable && !ctx.model) {
      /* 热点源没读数（没接入 / 窗口内没有成形事件）：说人话，不伪造热榜。 */
      const e = srcEntry("hot");
      if (e && !e.ok) body.appendChild(el("div", "cp-empty-line cp-src-err", T("wbSrcFailHint")));
      else body.appendChild(el("div", "cp-empty-line", T("wbHotEmpty")));
    } else if (renderer) {
      renderer(w, body, ctx);
    } else {
      body.appendChild(el("div", "cp-empty-line", T("wbPlaceholder")));
    }
    card.appendChild(body);
    if (hotCapable) renderHotBar(card);
    if (studioCapable || hotCapable || kind === "registry") renderSourceFoot(card, w);

    if (state.editing) {
      const foot = el("div", "cp-edit-foot");
      const prevBtn = iconButton("chevron-left", 15, T("wbMovePrev"), "cp-icon-btn-sm cp-move-btn");
      prevBtn.disabled = index <= 0;
      prevBtn.addEventListener("click", () => moveCard(w, -1));
      foot.appendChild(prevBtn);
      const nextBtn = iconButton("chevron-right", 15, T("wbMoveNext"), "cp-icon-btn-sm cp-move-btn");
      nextBtn.disabled = index >= total - 1;
      nextBtn.addEventListener("click", () => moveCard(w, 1));
      foot.appendChild(nextBtn);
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
    shell.classList.toggle("is-editing", Boolean(state.editing));
    state.seq += 1;
    if (views().length && !views().some((v) => v.id === state.view)) state.view = "all";

    const topbar = shell.querySelector(".cp-topbar");
    clear(topbar);
    topbar.appendChild(el("span", "cp-title", T("wbTitle")));

    const seg = el("div", "cp-seg");
    seg.setAttribute("role", "tablist");
    seg.setAttribute("aria-label", T("wbTitle"));
    for (const v of views()) {
      const tab = el("button", "cp-seg-item" + (v.id === state.view ? " is-on" : ""));
      tab.type = "button";
      tab.dataset.view = v.id;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", v.id === state.view ? "true" : "false");
      /* 段控 = 视图图标 + 文字（文字保留，图标帮着一眼认视图）。 */
      const tabIcon = el("span", "cp-seg-ic");
      tabIcon.innerHTML = icon(v.icon || "layout-grid", 14);
      tab.appendChild(tabIcon);
      tab.appendChild(el("span", "cp-seg-tx", viewLabel(v)));
      tab.addEventListener("click", () => { switchView(v.id); });
      if (state.editing && v.id !== "all") {
        const wrap = el("span", "cp-seg-wrap");
        wrap.appendChild(tab);
        const rename = iconButton("pencil", 11, T("wbEditView"), "cp-icon-btn-sm cp-seg-x cp-seg-rename");
        rename.addEventListener("click", (ev) => {
          ev.stopPropagation();
          state.newView = { name: viewLabel(v), icon: v.icon || "layout-grid" };
          state.drawer = { kind: "newView", id: v.id };
          render();
        });
        wrap.appendChild(rename);
        const del = iconButton("close", 11, T("wbDelView"), "cp-icon-btn-sm cp-seg-x");
        del.addEventListener("click", (ev) => {
          ev.stopPropagation();
          state.drawer = { kind: "confirmDelView", id: v.id };
          render();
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
    refresh.addEventListener("click", () => {
      /* 刷新 = 重新 read：布局 + 数据源快照（studio 源）一起现采；转起来给个忙态。 */
      refresh.classList.add("is-busy");
      load().then(() => { refresh.classList.remove("is-busy"); render(); });
    });
    actions.appendChild(refresh);

    const editLabel = state.editing ? T("wbEditDone") : T("wbEditLayout");
    const editBtn = iconButton(state.editing ? "check" : "layout", 16, editLabel);
    editBtn.setAttribute("aria-pressed", state.editing ? "true" : "false");
    if (state.editing) editBtn.classList.add("is-on");
    editBtn.addEventListener("click", () => { state.editing = !state.editing; render(); });
    actions.appendChild(editBtn);

    const addOpen = !!state.drawer && state.drawer.kind === "add";
    const addBtn = iconButton("plus", 17, T("wbAddCard"));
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

    if (!state.editing) renderQuickBar(body);

    const capsules = el("div", "cp-capsules");
    const tracks = (state.cockpit && state.cockpit.tracks) || [];
    const activeTracks = tracks.filter((t) => t.status === "active" || t.status === "watching").length;
    const list = widgets();
    const decideCount = list.filter((w) => w.type === "decide").reduce((n, w) => {
      /* studio 源的待拍板卡读真读数（等你发表的稿数），不读本地空 items。 */
      if (srcKind(w) === "studio") {
        const mdl = studioModel(w);
        return n + (mdl && mdl.items ? mdl.items.length : 0);
      }
      return n + (Array.isArray(w.items) ? w.items.length : 0);
    }, 0);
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
      grid.addEventListener("dragover", (ev) => {
        if (!state.dragId) return;
        if (ev.target && ev.target.closest && ev.target.closest(".cp-card")) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
        if (state.drop && state.drop.id == null) return;
        clearDropMarks();
        grid.classList.add("is-drop-end");
        state.drop = { id: null, after: true };
      });
      grid.addEventListener("drop", (ev) => {
        if (!state.dragId) return;
        ev.preventDefault();
        finishDrop();
      });
      for (let i = 0; i < list.length; i++) grid.appendChild(renderCard(list[i], i, list.length));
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
    const shell = ensureShell();
    shell.classList.add("is-open");
    document.body.classList.add("ark-cockpit-inline");
    state.open = true;
    await load();
    render();
  }

  function close() {
    const shell = document.getElementById("cockpit-modal");
    if (shell) shell.classList.remove("is-open", "is-editing");
    document.body.classList.remove("ark-cockpit-inline");
    state.open = false;
    state.editing = false;
    state.drawer = null;
    state.dragId = null;
    state.drop = null;
  }

  async function deleteView(viewId) {
    const r = await saveAction({ op: "removeView", id: viewId });
    if (!r) return;
    if (state.view === viewId) switchView("all");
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

  /* 第 289 轮：首次进入项目默认落地就是工作台（首页）。
     只自动落一次（localStorage 记一笔）；之后用户自己关掉/切去对话，重启不再强拉；
     点侧栏工作台 / 左轨工作台照旧随时能开。等壳节点和 preload 桥都就绪再开，最多等 10s。 */
  const HOME_SEEN_KEY = "bb.home.workbench.v1";
  function homeSeen() {
    try { return localStorage.getItem(HOME_SEEN_KEY) === "1"; } catch (_) { return true; }
  }
  function markHomeSeen() {
    try { localStorage.setItem(HOME_SEEN_KEY, "1"); } catch (_) { /* 隐私模式忽略 */ }
  }
  function landHomeOnce() {
    if (homeSeen()) return;
    markHomeSeen();
    if (!state.open) open();
  }
  function scheduleLandHome() {
    if (homeSeen()) return;
    let tries = 0;
    const tick = () => {
      tries += 1;
      const skip = window.bitbot && window.bitbot.bootEnv && window.bitbot.bootEnv.skipHomeLanding;
      const ready = document.getElementById("agents") && document.getElementById("main")
        && window.bitbot && typeof window.bitbot.cockpitRead === "function";
      if (skip) return;
      if (!ready) {
        if (tries < 40) setTimeout(tick, 250);
        return;
      }
      landHomeOnce();
    };
    setTimeout(tick, 300);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scheduleLandHome);
  else scheduleLandHome();

  window.__bbCockpit = { open, close, render: render };
})();