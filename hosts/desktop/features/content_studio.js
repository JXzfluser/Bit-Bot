/* content_studio.js — 内容工作台三屏（今天 / 稿子 / 草稿箱）
 *
 * 产品一页纸（docs/product/one-pager.md）要求把公众号闭环收成三个屏：
 *   1. 今天：一条主 CTA + 几个事实数字（本周待发 / 已发 / 阅读样本）
 *   2. 稿子：一篇稿的全貌——正文、配图、审稿原文、标题；3 分钟决定发 / 改 / 毙
 *   3. 草稿箱：本机稿 ↔ 公众号草稿箱对照 + 发表后回填阅读
 *
 * 只读既有真实接口：
 *   window.bitbot.wx.board / wx.article / wx.metrics / copyArticleBody
 *   window.__bitbotHumanBoard.pendingInventory / publishHandoff
 *   window.__bbOpenWxArticlePreview
 * 不新增数据源、不伪造状态；读不到就直说读不到。
 */
(function () {
  "use strict";

  const hb = window.__bitbotHumanBoard || {};
  const state = {
    open: false,
    tab: "today",
    board: null,
    inv: null,
    selectedId: "",
    detailSeq: 0,
    statusTimer: 0,
    readiness: null,
    galleryState: "all",
    galleryQuery: "",
  };

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function T(key, params) {
    return (typeof window.t === "function") ? window.t(key, params) : key;
  }
  function clear(node) { if (node) node.textContent = ""; }
  function toastLine(msg, kind) {
    const box = document.getElementById("cs-status");
    if (!box) return;
    box.textContent = String(msg || "");
    box.dataset.kind = kind || "info";
    box.hidden = !msg;
    clearTimeout(state.statusTimer);
    if (msg) state.statusTimer = setTimeout(() => { box.hidden = true; }, 4200);
  }
  function stageLabel(item) {
    const st = String((item && item.state) || "");
    if (st === "draft_box") return "已进微信草稿箱";
    if (st === "local_ready") return "本机已排版";
    if (st === "broken") return "缺件";
    if (st === "published") return "已发布";
    if (st === "removed") return "已从草稿箱移除";
    return "还在写";
  }
  function issueText(x) {
    if (x == null) return "";
    if (typeof x === "string") return x;
    if (typeof x === "object") return String(x.message || x.reason || x.text || x.code || JSON.stringify(x));
    return String(x);
  }
  function sanitizeHtml(html) {
    let doc = null;
    try { doc = new DOMParser().parseFromString(String(html || ""), "text/html"); } catch (_) { doc = null; }
    if (!doc || !doc.body) return "";
    doc.querySelectorAll("script,style,iframe,object,embed,form,link,meta,base").forEach((n) => n.remove());
    doc.querySelectorAll("*").forEach((node) => {
      const attrs = Array.from(node.attributes || []);
      for (const a of attrs) {
        const name = String(a.name || "").toLowerCase();
        if (/^on/.test(name) || name === "srcdoc") node.removeAttribute(a.name);
        else if ((name === "href" || name === "src") && /^\s*javascript:/i.test(String(a.value || ""))) node.removeAttribute(a.name);
      }
    });
    return doc.body.innerHTML || "";
  }
  function inventoryOf(board) {
    if (hb && typeof hb.pendingInventory === "function") return hb.pendingInventory(board || {});
    return { ok: true, total: 0, pending: [], items: [], draft_box: 0, local_ready: 0, broken: 0, writing: 0, published: 0, removed: 0, summary: "" };
  }

  function llmGapKeys(llm) {
    const gaps = [];
    if (!llm || llm.ok === false) return ["llm_status"];
    if (!llm.key_configured) gaps.push("llm_key");
    if (!llm.provider_id) gaps.push("llm_provider");
    if (!llm.model) gaps.push("llm_model");
    return gaps;
  }

  function wxGapKeys(wx) {
    const cfg = (wx && wx.config) || {};
    const gaps = [];
    if (!wx || wx.ok === false) return ["wx_status"];
    if (!cfg.appid_set) gaps.push("wx_appid");
    if (!cfg.secret_set) gaps.push("wx_secret");
    return gaps;
  }

  function channelCondition(wx) {
    if (!wx || wx.ok === false) return "unknown";
    const cfg = wx.config || {};
    const caps = wx.capabilities || {};
    if (!cfg.appid_set || !cfg.secret_set) return "missing";
    if (cfg.dry_run) return "dry_run";
    if (Number(caps.errcode) === 40164) return "ip_whitelist";
    if (caps.can_draft === false) return "blocked";
    return "ready";
  }

  function classifyReadiness(llm, wx, inv, opts) {
    const options = opts || {};
    const dryRun = Boolean(wx && wx.config && wx.config.dry_run);
    const rows = ((inv && inv.items) || []).filter((x) => x.state !== "removed");
    if (options.boardAvailable === false) {
      return { state: "unavailable", gaps: ["setup_status"], boardAvailable: false, dryRun, ready: false };
    }
    const llmOk = llm && llm.ok !== false && llm.key_configured && llm.provider_id && llm.model;
    const wxOk = wx && wx.ok !== false && wx.config && wx.config.appid_set && wx.config.secret_set;
    if (!llmOk) return { state: "setup-model", gaps: llmGapKeys(llm), boardAvailable: true, dryRun, ready: false };
    if (!wxOk) return { state: "setup-channel", gaps: wxGapKeys(wx), boardAvailable: true, dryRun, ready: false };

    const condition = channelCondition(wx);
    const restricted = condition === "dry_run" || condition === "ip_whitelist" || condition === "blocked";
    if (!rows.length) {
      const state = condition === "dry_run" ? "channel-dry" : condition === "ip_whitelist" ? "channel-ip" : condition === "blocked" ? "channel-blocked" : "empty-content";
      return {
        state,
        condition,
        restricted,
        gaps: restricted ? [condition] : ["content_empty"],
        boardAvailable: true,
        dryRun,
        ready: false,
      };
    }
    return { state: "ready", condition, restricted, gaps: [], boardAvailable: true, dryRun, ready: true };
  }

  async function callWithTimeout(fn, ms) {
    if (typeof fn !== "function") return { ok: false, error: "unavailable" };
    return Promise.race([
      Promise.resolve(fn()).catch((_) => ({ ok: false, error: "unavailable" })),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: "timeout" }), ms)),
    ]);
  }

  async function loadReadiness() {
    const llm = await callWithTimeout(window.bitbot && typeof window.bitbot.llmStatus === "function" ? () => window.bitbot.llmStatus() : null, 1200);
    const wx = await callWithTimeout(window.bitbot && window.bitbot.wx && typeof window.bitbot.wx.status === "function" ? () => window.bitbot.wx.status() : null, 1200);
    const boardAvailable = Boolean(state.board && state.inv);
    state.readiness = classifyReadiness(llm, wx, state.inv, { boardAvailable });
    state.readiness.raw = { llm: llm && { ok: llm.ok, provider_id: llm.provider_id, model: llm.model, key_configured: llm.key_configured }, wx: wx && { ok: wx.ok, config: wx.config } };
    return state.readiness;
  }

  /* ---------- modal shell ---------- */
  let modal = null;
  function ensureModal() {
    if (modal && document.body.contains(modal)) return modal;
    modal = el("div", "cs-modal");
    modal.id = "studio-modal";
    modal.hidden = true;
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "内容工作台");

    const panel = el("div", "cs-panel");
    /* 用 div 不用 header：全局 body.grok-ui header 把聊天头隐藏，会连带藏掉工作台头。 */
    const head = el("div", "cs-head");
    const brand = el("div", "cs-brand");
    brand.appendChild(el("span", "cs-brand-dot", "B"));
    brand.appendChild(el("span", "cs-brand-name", "内容工作台"));
    head.appendChild(brand);

    const tabs = el("nav", "cs-tabs");
    tabs.setAttribute("role", "tablist");
    for (const [id, label] of [["today", "今天"], ["articles", "稿子"], ["drafts", "草稿箱"]]) {
      const b = el("button", "cs-tab" + (id === "today" ? " is-active" : ""), label);
      b.type = "button";
      b.dataset.csTab = id;
      b.setAttribute("role", "tab");
      b.addEventListener("click", () => { state.tab = id; render(); });
      const count = el("span", "cs-tab-count");
      count.dataset.csCount = id;
      count.hidden = true;
      b.appendChild(count);
      tabs.appendChild(b);
    }
    head.appendChild(tabs);

    const right = el("div", "cs-head-right");
    const status = el("span", "cs-status");
    status.id = "cs-status";
    status.hidden = true;
    right.appendChild(status);
    const refresh = el("button", "cs-icon-btn", "刷新");
    refresh.type = "button";
    refresh.title = "重新读取内容进度";
    refresh.addEventListener("click", () => loadAndRender(true));
    right.appendChild(refresh);
    /* 第 168 轮：这里原来叫 close，把同名的关窗函数遮蔽了 —— 点「关闭」实际
       是在调用一个 button 对象，工作台弹层永远关不掉（真机实测）。 */
    const closeBtn = el("button", "cs-icon-btn cs-close", "关闭");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => close());
    right.appendChild(closeBtn);
    head.appendChild(right);
    panel.appendChild(head);

    const body = el("div", "cs-body");
    body.id = "cs-body";
    panel.appendChild(body);
    modal.appendChild(panel);
    modal.addEventListener("click", (ev) => { if (ev.target === modal && !document.body.classList.contains("ark-studio-inline")) close(); });
    document.body.appendChild(modal);
    return modal;
  }

  function syncTabs() {
    if (!modal) return;
    modal.querySelectorAll(".cs-tab").forEach((b) => {
      const on = b.dataset.csTab === state.tab;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    const inv = state.inv;
    const setCount = (id, n) => {
      const c = modal.querySelector('[data-cs-count="' + id + '"]');
      if (!c) return;
      c.textContent = n > 0 ? String(n) : "";
      c.hidden = !(n > 0);
    };
    if (inv) {
      setCount("articles", (inv.items || []).filter((x) => x.state !== "removed").length);
      setCount("drafts", (inv.draft_box || 0) + (inv.local_ready || 0));
    }
  }

  async function loadAndRender(force) {
    const body = document.getElementById("cs-body");
    if (force && state.open) toastLine("正在刷新…", "info");
    let board = null;
    try {
      if (window.bitbot && window.bitbot.wx && typeof window.bitbot.wx.board === "function") {
        board = await window.bitbot.wx.board();
      }
    } catch (_) { board = null; }
    if (!state.open) return;
    if (!board || board.ok === false) {
      state.board = null;
      state.inv = null;
    } else {
      state.board = board;
      state.inv = inventoryOf(board);
    }
    await loadReadiness();
    render();
  }

  async function openStudio(opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const m = ensureModal();
    /* 第 186 轮：工作台不再是盖在主界面上的弹框，而是主区的一页（BotArk AppShell 的 Workspace 视图）。
       modal 挂进 #main，body 加 ark-studio-inline 让主区只显示工作台；左轨与侧栏原样保留。 */
    const main = document.getElementById("main");
    if (main && m.parentElement !== main) main.appendChild(m);
    document.body.classList.add("ark-studio-inline");
    m.hidden = false;
    state.open = true;
    state.tab = o.tab || "today";
    if (o.articleId) state.selectedId = String(o.articleId);
    syncTabs();
    const body = document.getElementById("cs-body");
    if (body) {
      clear(body);
      body.appendChild(el("div", "cs-loading", "正在读取内容进度…"));
    }
    await loadAndRender(false);
    if (o.articleId) loadArticleDetail(String(o.articleId));
    return { ok: true, tab: state.tab };
  }

  function close() {
    if (modal) modal.hidden = true;
    document.body.classList.remove("ark-studio-inline");
    state.open = false;
    toastLine("", "info");
  }

  /* 第 229 轮（新用户走查）：凭据已配齐后（模型 + 公众号 appid/secret），只有两类情况还该占满整屏
     「首启配置」卡：真缺配置（setup-model / setup-channel / unavailable）或通道彻底不可用（channel-blocked）。
     出口 IP 白名单（channel-ip）、dry-run（channel-dry）只是「不能直接推箱」，写稿链路照常；
     没有稿件（empty-content）更是正常空态。这三种都回「今天」页，受限态用顶部非打断提示条说明。 */
  const SOFT_READINESS_STATES = { "channel-ip": true, "channel-dry": true, "empty-content": true };

  function render() {
    const body = document.getElementById("cs-body");
    if (!body) return;
    syncTabs();
    clear(body);
    const r = state.readiness;
    const soft = Boolean(r && SOFT_READINESS_STATES[r.state]);
    if (!state.board || !state.inv || !r || (!r.ready && !soft)) {
      renderSetup(body);
      return;
    }
    if (state.tab === "articles") renderArticles(body);
    else if (state.tab === "drafts") renderDrafts(body);
    else renderToday(body);
  }

  function setupGapLabel(key) {
    const map = {
      llm_status: "csSetupGapStatus",
      llm_key: "csSetupGapLlmKey",
      llm_provider: "csSetupGapLlmProvider",
      llm_model: "csSetupGapLlmModel",
      wx_status: "csSetupGapStatus",
      setup_status: "csSetupGapStatus",
      wx_appid: "csSetupGapWxAppid",
      wx_secret: "csSetupGapWxSecret",
      content_empty: "csSetupGapContentEmpty",
      dry_run: "csSetupDryRun",
      ip_whitelist: "csSetupIpGap",
      blocked: "csSetupRestrictedGap",
    };
    return T(map[key] || "csSetupGapStatus");
  }

  function setupPrimaryAction() {
    const r = state.readiness;
    if (!r) return;
    if (r.state === "unavailable") {
      loadAndRender(true);
    } else if (r.state === "setup-model") {
      close();
      setTimeout(() => { const btn = document.querySelector("#model-entry"); if (btn) btn.click(); }, 120);
    } else if (r.state === "setup-channel") {
      close();
      setTimeout(() => { const btn = document.querySelector("#app-rail-apps") || document.querySelector("#connect-apps-btn"); if (btn) btn.click(); }, 120);
    } else if (r.state === "empty-content") {
      startWriting();
    } else if (r.state === "channel-dry" || r.state === "channel-ip") {
      startWriting();
    } else if (r.state === "channel-blocked") {
      close();
      setTimeout(() => { const btn = document.querySelector("#app-rail-apps") || document.querySelector("#connect-apps-btn"); if (btn) btn.click(); }, 120);
    }
  }

  function renderSetup(body) {
    const r = state.readiness || { state: "setup-model", gaps: ["llm_status"], dryRun: false };
    const copy = {
      "setup-model": ["csSetupModelTitle", "csSetupModelDesc"],
      "setup-channel": ["csSetupChannelTitle", "csSetupChannelDesc"],
      "empty-content": ["csSetupEmptyTitle", "csSetupEmptyDesc"],
      "channel-dry": ["csSetupDryTitle", "csSetupDryDesc"],
      "channel-ip": ["csSetupIpTitle", "csSetupIpDesc"],
      "channel-blocked": ["csSetupRestrictedTitle", "csSetupRestrictedDesc"],
    }[r.state] || ["csSetupUnavailableTitle", "csSetupUnavailableDesc"];
    const wrap = el("div", "cs-setup");
    const card = el("section", "cs-setup-card" + (r.restricted ? " is-restricted" : ""));
    card.appendChild(el("div", "cs-eyebrow", T("csSetupEyebrow")));
    card.appendChild(el("h1", "cs-setup-title", T(copy[0])));
    card.appendChild(el("p", "cs-setup-desc", T(copy[1])));
    const gaps = el("ul", "cs-setup-gaps");
    for (const g of r.gaps || []) gaps.appendChild(el("li", "cs-setup-gap", setupGapLabel(g)));
    if (r.dryRun && r.state !== "channel-dry") gaps.appendChild(el("li", "cs-setup-gap", T("csSetupDryRun")));
    card.appendChild(gaps);
    const acts = el("div", "cs-actions cs-setup-actions");
    const primaryKey = {
      "setup-model": "csSetupModelAction",
      "setup-channel": "csSetupChannelAction",
      "empty-content": "csTodayWrite",
      "channel-dry": "csTodayWrite",
      "channel-ip": "csTodayWrite",
      "channel-blocked": "csSetupChannelAction",
    }[r.state] || "csRefresh";
    const primary = el("button", "cs-btn cs-btn-primary", T(primaryKey));
    primary.type = "button";
    primary.addEventListener("click", setupPrimaryAction);
    acts.appendChild(primary);
    if (r.state === "channel-dry" || r.state === "channel-ip") {
      const secondary = el("button", "cs-btn", T("csSetupCheckConnection"));
      secondary.type = "button";
      secondary.addEventListener("click", () => {
        close();
        setTimeout(() => { const btn = document.querySelector("#app-rail-apps") || document.querySelector("#connect-apps-btn"); if (btn) btn.click(); }, 120);
      });
      acts.appendChild(secondary);
    } else {
      const refresh = el("button", "cs-btn", T("csRefresh"));
      refresh.type = "button";
      refresh.addEventListener("click", () => loadAndRender(true));
      acts.appendChild(refresh);
    }
    card.appendChild(acts);
    card.appendChild(el("div", "cs-setup-note", T("csSetupNote")));
    wrap.appendChild(card);
    body.appendChild(wrap);
  }

  /* ---------- 今天 ---------- */
  function restrictedNotice(r) {
    /* 第 229 轮：channel-ip / channel-dry 的空稿件态也回「今天」页了，受限提示条要跟着出现（不再只认 ready）。 */
    const soft = Boolean(r && (r.state === "channel-ip" || r.state === "channel-dry"));
    if (!r || !r.restricted || (r.state !== "ready" && !soft)) return null;
    const condition = r.condition === "dry_run" ? "dry_run" : r.condition === "ip_whitelist" ? "ip_whitelist" : "blocked";
    const textKey = condition === "dry_run" ? "csTodayRestrictedDry"
      : condition === "ip_whitelist" ? "csTodayRestrictedIp" : "csTodayRestrictedBlocked";
    const box = el("aside", "cs-restricted-note is-" + condition);
    box.dataset.condition = condition;
    const dot = el("span", "cs-restricted-dot");
    const body = el("div", "cs-restricted-body");
    body.appendChild(el("div", "cs-restricted-title", T("csTodayRestrictedTitle")));
    body.appendChild(el("div", "cs-restricted-text", T(textKey)));
    box.appendChild(dot);
    box.appendChild(body);
    const secondary = el("button", "cs-btn cs-restricted-btn", T("csSetupCheckConnection"));
    secondary.type = "button";
    secondary.addEventListener("click", () => {
      close();
      setTimeout(() => {
        const btn = document.querySelector("#app-rail-apps") || document.querySelector("#connect-apps-btn");
        if (btn) btn.click();
      }, 120);
    });
    box.appendChild(secondary);
    return box;
  }

  /* 第 190 轮：BotArk ArtifactsGallery 的筛选段 —— 搜索框 + 分段控件（全部/本机排版/草稿箱/已发布）+ 计数。
     对照真源 `ArtifactsGallery.tsx` 的 filterArtifacts + SegmentedControl，状态字段映射到 BitBot 真实稿件状态。 */
  var GALLERY_SEGS = [
    ["all", "全部"],
    ["local_ready", "本机排版"],
    ["draft_box", "草稿箱"],
    ["published", "已发布"],
    ["other", "其他"]
  ];

  function galleryItems() {
    return ((state.inv && state.inv.items) || []).filter((x) => x.state !== "removed");
  }
  function galleryKind(it) {
    var st = String((it && it.state) || "");
    return (st === "local_ready" || st === "draft_box" || st === "published") ? st : "other";
  }
  function buildGallery() {
    var all = galleryItems();
    var gal = el("section", "cs-canvas-card ark-gallery");
    gal.id = "ark-gallery";
    var gh = el("div", "cs-canvas-head");
    gh.appendChild(el("span", "cs-canvas-title", "产物"));
    var countEl = el("span", "cs-canvas-count", "");
    gh.appendChild(countEl);
    gal.appendChild(gh);

    if (!all.length) {
      countEl.textContent = "0";
      gal.appendChild(el("div", "cs-canvas-empty", "还没有产物。写下一篇后，稿子和配图会收进这里。"));
      return gal;
    }

    var bar = el("div", "ark-gal-bar");
    var search = el("input", "ark-gal-search");
    search.type = "search";
    search.id = "ark-gal-search";
    search.placeholder = "搜产物标题…";
    search.setAttribute("aria-label", "搜产物标题");
    search.value = state.galleryQuery || "";
    bar.appendChild(search);
    var segs = el("div", "ark-gal-segs");
    segs.setAttribute("role", "tablist");
    segs.setAttribute("aria-label", "按状态筛选产物");
    bar.appendChild(segs);
    gal.appendChild(bar);

    var body = el("div", "ark-gal-body");
    gal.appendChild(body);

    function paint() {
      var counts = { all: all.length, local_ready: 0, draft_box: 0, published: 0, other: 0 };
      for (var i = 0; i < all.length; i++) counts[galleryKind(all[i])] += 1;
      if (!counts[state.galleryState] && state.galleryState !== "all") state.galleryState = "all";
      segs.textContent = "";
      for (var s = 0; s < GALLERY_SEGS.length; s++) {
        (function (segKey, segLabel) {
          var n = counts[segKey];
          if (segKey === "other" && n === 0) return;
          var b = el("button", "ark-gal-seg" + (state.galleryState === segKey ? " is-on" : ""));
          b.type = "button";
          b.dataset.seg = segKey;
          b.setAttribute("role", "tab");
          b.setAttribute("aria-selected", state.galleryState === segKey ? "true" : "false");
          b.appendChild(el("span", "ark-gal-seg-l", segLabel));
          b.appendChild(el("span", "ark-gal-seg-n", String(n)));
          b.addEventListener("click", function () {
            state.galleryState = segKey;
            paint();
          });
          segs.appendChild(b);
        })(GALLERY_SEGS[s][0], GALLERY_SEGS[s][1]);
      }
      var q = String(state.galleryQuery || "").trim().toLowerCase();
      var hits = all.filter(function (it) {
        if (state.galleryState !== "all" && galleryKind(it) !== state.galleryState) return false;
        if (!q) return true;
        return (String(it.title || "") + " " + String(it.detail || "")).toLowerCase().indexOf(q) >= 0;
      });
      countEl.textContent = hits.length === all.length ? String(all.length) : hits.length + " / " + all.length;
      body.textContent = "";
      if (!hits.length) {
        body.appendChild(el("div", "cs-canvas-empty", "没有符合条件的产物。换个词，或点「全部」看看。"));
        return;
      }
      var shown = hits.slice(0, 12);
      var grid = el("div", "ark-gallery-grid");
      for (var k = 0; k < shown.length; k++) {
        (function (art) {
          var card = el("button", "ark-art-card");
          card.type = "button";
          card.dataset.articleId = art.id;
          var main = el("div", "ark-art-card-main");
          main.appendChild(el("div", "ark-art-card-title", art.title));
          main.appendChild(el("div", "ark-art-card-meta", art.detail || stageLabel(art)));
          card.appendChild(main);
          card.appendChild(el("span", "cs-chip cs-chip-" + (art.state || "writing"), stageLabel(art)));
          card.addEventListener("click", function () {
            state.selectedId = String(art.id || "");
            state.tab = "articles";
            render();
            loadArticleDetail(state.selectedId);
          });
          grid.appendChild(card);
        })(shown[k]);
      }
      body.appendChild(grid);
      if (hits.length > shown.length) {
        var more = el("button", "ark-gal-more", "还有 " + (hits.length - shown.length) + " 篇，去「稿子」看全部 →");
        more.type = "button";
        more.id = "ark-gal-more";
        more.addEventListener("click", function () {
          state.tab = "articles";
          render();
        });
        body.appendChild(more);
      }
    }

    search.addEventListener("input", function () {
      state.galleryQuery = search.value || "";
      paint();
    });
    paint();
    return gal;
  }

  function renderToday(body) {
    const board = state.board;
    const inv = state.inv;
    const north = board.north && typeof board.north === "object" ? board.north : {};
    const handoff = hb && typeof hb.publishHandoff === "function" ? hb.publishHandoff(board) : null;
    const wrap = el("div", "cs-today");
    const notice = restrictedNotice(state.readiness);
    if (notice) wrap.appendChild(notice);

    const hero = el("section", "cs-hero");
    hero.appendChild(el("div", "cs-eyebrow", "今天"));
    const h1 = el("h1", "cs-hero-title");
    if (handoff) h1.textContent = handoff.mode === "box" ? T("csHandoffBox") : T("csHandoffLocal");
    else h1.textContent = T("csTodayWrite");
    hero.appendChild(h1);
    const sub = el("p", "cs-hero-sub", board.headline || "一句话题目进去，一篇能直接发的稿子出来。");
    hero.appendChild(sub);

    const facts = el("div", "cs-facts");
    const fact = (n, label, tone) => {
      const card = el("div", "cs-fact" + (tone ? " is-" + tone : ""));
      card.appendChild(el("div", "cs-fact-n", String(Number(n) || 0)));
      card.appendChild(el("div", "cs-fact-l", label));
      facts.appendChild(card);
    };
    fact(inv.draft_box, "已进微信草稿箱", "primary");
    fact(inv.local_ready, "本机已排版");
    fact(north.published_this_week, "本周已发布", "ok");
    fact(north.reads_n, "阅读样本");
    hero.appendChild(facts);
    wrap.appendChild(hero);

    /* 第 187 轮：BotArk WorkspaceCanvas QuickBriefComposer 直译 —— 一句话交给 Bot。
       提交后回到对话，把这句话填进既有输入条并点发送（复用同一条真实链路）。 */
    const qb = el("section", "ark-quickbrief");
    qb.id = "ark-quickbrief";
    const qf = el("form", "ark-quickbrief-form");
    const qi = el("input", "ark-quickbrief-input");
    qi.type = "text";
    qi.placeholder = "一句话交给 Bot：今天想写什么？";
    qi.setAttribute("aria-label", "一句话交给 Bot");
    const qgo = el("button", "ark-quickbrief-go", "交给 Bot");
    qgo.type = "submit";
    qf.appendChild(qi);
    qf.appendChild(qgo);
    qb.appendChild(qf);
    qb.appendChild(el("div", "ark-quickbrief-hint", "写清楚主题和读者，Bot 去选题、写稿、排版；写不好它会自己退回重来。"));
    qf.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const brief = String(qi.value || "").trim() || "帮我挑一个今天最值得写的选题并写下一篇公众号";
      submitQuickBrief(brief);
    });
    wrap.appendChild(qb);

    /* 第 187 轮：BotArk AccountsHealthCard 直译 —— 账号健康（只读 readiness.raw，不新增接口）。 */
    const raw = (state.readiness && state.readiness.raw) || {};
    const llm = raw.llm || {};
    const wxc = (raw.wx && raw.wx.config) || {};
    const health = el("section", "cs-canvas-card ark-health");
    health.id = "ark-health";
    const hh = el("div", "cs-canvas-head");
    hh.appendChild(el("span", "cs-canvas-title ark-health-title", "账号健康"));
    health.appendChild(hh);
    const hlist = el("div", "ark-health-list");
    const hrow = (name, ok, detail) => {
      const r = el("div", "ark-health-row" + (ok ? " is-ok" : " is-warn"));
      r.appendChild(el("span", "ark-health-dot"));
      r.appendChild(el("span", "ark-health-name", name));
      r.appendChild(el("span", "ark-health-detail", detail));
      hlist.appendChild(r);
    };
    const llmOk = Boolean(llm.ok !== false && llm.key_configured && llm.model);
    hrow("模型", llmOk, llmOk ? [(llm.provider_id || ""), llm.model].filter(Boolean).join(" · ") : "还没配好模型，写稿前先去设置里填上");
    const wxOk = Boolean(wxc.appid_set && wxc.secret_set);
    /* 第 229 轮：账号健康说的是「当前能不能推箱」，不能只认凭据在不在 ——
       ip_whitelist / blocked 时写「已配置」但要点出受限，别和顶部「连接受限」提示条打架。 */
    const rcond = state.readiness && state.readiness.condition;
    const wxRestricted = rcond === "ip_whitelist" || rcond === "blocked";
    const wxDetail = !wxOk ? "还没配公众号，进草稿箱前先连上"
      : wxc.dry_run ? "已配置 · 干跑模式（不会真发）"
      : rcond === "ip_whitelist" ? "已配置 · 出口 IP 不在白名单，暂不能直接推箱"
      : rcond === "blocked" ? "已配置 · 通道受限，暂不能直接推箱"
      : "已配置 · 可进草稿箱";
    hrow("公众号", wxOk && !wxRestricted, wxDetail);
    health.appendChild(hlist);
    wrap.appendChild(health);

    /* 第 188/190 轮：BotArk ArtifactsGallery 直译 —— 产物画廊（搜索 + 分段筛选 + 卡片网格）。
       数据源与稿子屏同源 `state.inv.items`，不新增接口；点卡片进稿子详情。 */
    wrap.appendChild(buildGallery());

    /* 第 185 轮：BotArk WorkspaceCanvas 直译 —— 「需要你拍板 / Bot 正在做」两张卡。
       数据只读 board.need_you / board.bot_doing（与草稿箱同源），不新增接口、不造假数据。 */
    const needYou = Array.isArray(board.need_you) ? board.need_you : [];
    const botDoing = Array.isArray(board.bot_doing) ? board.bot_doing : [];
    const canvas = el("div", "cs-canvas");
    canvas.id = "cs-canvas";

    const ny = el("section", "cs-canvas-card cs-needyou");
    ny.id = "cs-needyou";
    const nyHead = el("div", "cs-canvas-head");
    nyHead.appendChild(el("span", "cs-canvas-title", "需要你拍板"));
    nyHead.appendChild(el("span", "cs-canvas-count", String(needYou.length)));
    ny.appendChild(nyHead);
    if (!needYou.length) {
      ny.appendChild(el("div", "cs-canvas-empty", "没有等你的事，Bot 在往下跑。"));
    } else {
      const nyList = el("div", "cs-canvas-list");
      needYou.slice(0, 4).forEach((it) => {
        const row = el("div", "cs-canvas-row");
        const info = el("div", "cs-canvas-info");
        info.appendChild(el("div", "cs-canvas-row-title", String(it.title || it.id || "")));
        const meta = [it.status, it.you_do].filter(Boolean).join(" · ");
        if (meta) info.appendChild(el("div", "cs-canvas-row-meta", meta));
        row.appendChild(info);
        if (it.id) {
          const go = el("button", "cs-btn cs-canvas-go", "看这篇");
          go.type = "button";
          go.addEventListener("click", () => {
            state.selectedId = String(it.id);
            state.tab = "articles";
            render();
            loadArticleDetail(state.selectedId);
          });
          row.appendChild(go);
        }
        nyList.appendChild(row);
      });
      ny.appendChild(nyList);
    }
    canvas.appendChild(ny);

    const wn = el("section", "cs-canvas-card cs-workingnow");
    wn.id = "cs-workingnow";
    const wnHead = el("div", "cs-canvas-head");
    wnHead.appendChild(el("span", "cs-canvas-title", "Bot 正在做"));
    wnHead.appendChild(el("span", "cs-canvas-count", String(botDoing.length)));
    wn.appendChild(wnHead);
    if (!botDoing.length) {
      wn.appendChild(el("div", "cs-canvas-empty", "现在没有在跑的稿子。点「写下一篇」交给 Bot。"));
    } else {
      const wnList = el("div", "cs-canvas-list");
      botDoing.slice(0, 4).forEach((it) => {
        const row = el("div", "cs-canvas-row");
        const info = el("div", "cs-canvas-info");
        info.appendChild(el("div", "cs-canvas-row-title", String(it.title || it.id || "")));
        const meta = [it.status, it.detail].filter(Boolean).join(" · ");
        if (meta) info.appendChild(el("div", "cs-canvas-row-meta", meta));
        row.appendChild(info);
        wnList.appendChild(row);
      });
      wn.appendChild(wnList);
    }
    canvas.appendChild(wn);
    wrap.appendChild(canvas);

    const action = el("section", "cs-next");
    if (handoff) {
      const tag = el("div", "cs-next-tag", handoff.mode === "box" ? "只差你在公众号后台点发表" : "本机已排版 · 还没推进微信草稿箱");
      action.appendChild(tag);
      action.appendChild(el("div", "cs-next-title", handoff.title));
      const why = handoff.why || handoff.brief || "";
      if (why) action.appendChild(el("div", "cs-next-why", why));
      const acts = el("div", "cs-actions");
      const primary = el("button", "cs-btn cs-btn-primary", handoff.mode === "box" ? "看这篇 · 去发表" : "看这篇 · 怎么发");
      primary.type = "button";
      primary.id = "cs-today-primary";
      primary.addEventListener("click", () => {
        state.selectedId = String(handoff.id || "");
        state.tab = "articles";
        render();
        loadArticleDetail(state.selectedId);
      });
      acts.appendChild(primary);
      const write = el("button", "cs-btn", "写下一篇");
      write.type = "button";
      write.id = "cs-today-write";
      write.addEventListener("click", () => startWriting());
      acts.appendChild(write);
      action.appendChild(acts);
    } else {
      action.appendChild(el("div", "cs-next-tag", "还没有待发稿"));
      action.appendChild(el("div", "cs-next-title", "从一句话题目开始，跑完找题 → 成稿 → 审稿 → 排版配图"));
      const acts = el("div", "cs-actions");
      const primary = el("button", "cs-btn cs-btn-primary", "写下一篇");
      primary.type = "button";
      primary.id = "cs-today-primary";
      primary.addEventListener("click", () => startWriting());
      acts.appendChild(primary);
      action.appendChild(acts);
    }
    wrap.appendChild(action);

    const how = el("section", "cs-steps");
    how.appendChild(el("div", "cs-sec-title", "发一篇，人只做两次判断"));
    const ol = el("ol", "cs-step-list");
    const steps = [
      "点上面主按钮，看稿子屏：正文、配图、审稿原文一屏看完，决定发、改还是毙。",
      "只差这一步：打开微信公众号后台 → 草稿箱 → 搜标题找到这篇 → 核对后点「发表」。",
      "发完回来，在草稿箱屏底部「已发布」里贴一下后台阅读数（例：阅读 1.2万 · 在看 23），这一篇就闭环了。",
    ];
    for (const s of steps) {
      const li = el("li", "cs-step");
      li.appendChild(el("span", "cs-step-dot"));
      li.appendChild(el("span", "cs-step-text", s));
      ol.appendChild(li);
    }
    how.appendChild(ol);
    wrap.appendChild(how);
    body.appendChild(wrap);
  }

  function submitQuickBrief(brief) {
    const text = "帮我写下一篇公众号：" + String(brief || "").trim();
    close();
    try {
      const chat = document.querySelector('#app-rail .app-rail-item[data-app-domain="chat"]');
      if (chat) chat.click();
    } catch (_) { /* ignore */ }
    setTimeout(() => {
      const box = document.querySelector("#composer #text");
      if (!box) return;
      box.value = text;
      try { box.dispatchEvent(new Event("input", { bubbles: true })); } catch (_) { /* ignore */ }
      try { box.focus(); box.setSelectionRange(box.value.length, box.value.length); } catch (_) { /* ignore */ }
      const send = document.querySelector("#composer #send");
      if (send) send.click();
    }, 160);
  }

  function startWriting() {
    const prompt = "帮我写下一篇公众号：先给我 3 个有依据的候选选题（说清为什么值得写），我挑一个再进入写稿。";
    close();
    try {
      const chat = document.querySelector('#app-rail .app-rail-item[data-app-domain="chat"]');
      if (chat) chat.click();
    } catch (_) { /* ignore */ }
    setTimeout(() => {
      const box = document.querySelector("#composer #text");
      if (!box) return;
      box.value = prompt;
      try { box.dispatchEvent(new Event("input", { bubbles: true })); } catch (_) { /* ignore */ }
      try { box.focus(); box.setSelectionRange(box.value.length, box.value.length); } catch (_) { /* ignore */ }
      try { document.getElementById("composer").scrollIntoView({ block: "nearest" }); } catch (_) { /* ignore */ }
    }, 120);
  }

  /* ---------- 稿子 ---------- */
  function renderArticles(body) {
    const inv = state.inv;
    const rows = (inv.items || []).filter((x) => x.state !== "removed");
    const wrap = el("div", "cs-articles");
    const list = el("aside", "cs-art-list");
    const detail = el("section", "cs-art-detail");
    detail.id = "cs-article-detail";

    if (!rows.length) {
      list.appendChild(el("div", "cs-empty-d", "还没有稿子。回到「今天」点「写下一篇」。"));
      wrap.appendChild(list);
      wrap.appendChild(detail);
      body.appendChild(wrap);
      return;
    }
    if (!state.selectedId || !rows.some((r) => r.id === state.selectedId)) {
      const first = rows.find((r) => r.bucket === "pending") || rows[0];
      state.selectedId = String(first.id || "");
    }
    for (const item of rows) {
      const b = el("button", "cs-art-row" + (item.id === state.selectedId ? " is-active" : ""));
      b.type = "button";
      b.dataset.articleId = item.id;
      b.addEventListener("click", () => {
        state.selectedId = item.id;
        render();
        loadArticleDetail(item.id);
      });
      const main = el("div", "cs-art-row-main");
      main.appendChild(el("div", "cs-art-row-title", item.title));
      main.appendChild(el("div", "cs-art-row-meta", item.detail || stageLabel(item)));
      b.appendChild(main);
      b.appendChild(el("span", "cs-chip cs-chip-" + (item.state || "writing"), stageLabel(item)));
      list.appendChild(b);
    }
    detail.appendChild(el("div", "cs-loading", "正在读稿…"));
    wrap.appendChild(list);
    wrap.appendChild(detail);
    body.appendChild(wrap);
    const active = list.querySelector(".cs-art-row.is-active");
    if (active) { try { active.scrollIntoView({ block: "nearest" }); } catch (_) { /* ignore */ } }
    if (state.selectedId) loadArticleDetail(state.selectedId);
  }

  async function loadArticleDetail(id) {
    const box = document.getElementById("cs-article-detail");
    if (!box) return;
    const seq = ++state.detailSeq;
    clear(box);
    box.appendChild(el("div", "cs-loading", "正在读稿…"));
    let res = null;
    try {
      if (window.bitbot && window.bitbot.wx && typeof window.bitbot.wx.article === "function") {
        res = await window.bitbot.wx.article(id);
      }
    } catch (e) { res = { ok: false, error: String(e && e.message ? e.message : e) }; }
    if (seq !== state.detailSeq) return;
    if (!document.body.contains(box) || !state.open || state.tab !== "articles") return;
    clear(box);
    const item = ((state.inv && state.inv.items) || []).find((x) => x.id === id) || { id, title: id, state: "writing" };
    if (!res || res.ok === false) {
      const err = el("div", "cs-empty");
      err.appendChild(el("div", "cs-empty-t", "这篇还读不到正文"));
      err.appendChild(el("div", "cs-empty-d", String((res && (res.hint || res.error)) || "没有返回稿件内容")));
      if (item.detail) err.appendChild(el("div", "cs-empty-d", item.detail));
      const acts = el("div", "cs-actions cs-actions-center");
      acts.appendChild(makeWriteBtn(item));
      err.appendChild(acts);
      box.appendChild(err);
      return;
    }
    const article = res.article || {};
    const meta = res.meta || {};
    const review = res.review || {};
    const stats = review.stats || {};
    const titleText = String(article.title || meta.title || item.title || id).trim();

    const head = el("div", "cs-detail-head");
    const titleRow = el("div", "cs-detail-title-row");
    titleRow.appendChild(el("h2", "cs-detail-title", titleText));
    titleRow.appendChild(el("span", "cs-chip cs-chip-" + (item.state || "writing"), stageLabel(item)));
    head.appendChild(titleRow);
    const metaRow = el("div", "cs-detail-meta");
    const chars = Number(stats.chars) || String(res.draft || "").replace(/\s+/g, "").length;
    const paragraphs = Number(stats.paragraphs) || 0;
    const imgs = (String(res.html || "").match(/<img\b/gi) || []).length;
    metaRow.textContent = [
      chars ? "正文 " + chars + " 字" : "",
      paragraphs ? paragraphs + " 段" : "",
      imgs ? "配图 " + imgs + " 张" : "未配图",
      stats.tables ? stats.tables + " 张表" : "",
      item.detail || "",
    ].filter(Boolean).join(" · ");
    head.appendChild(metaRow);

    const acts = el("div", "cs-actions");
    const prev = el("button", "cs-btn cs-btn-primary", "预览成稿");
    prev.type = "button";
    prev.addEventListener("click", () => {
      if (item.id && typeof window.__bbOpenWxArticlePreview === "function") {
        close();
        window.__bbOpenWxArticlePreview(item.id, titleText).catch(() => {});
      }
    });
    acts.appendChild(prev);
    const copy = el("button", "cs-btn", "复制正文");
    copy.type = "button";
    copy.addEventListener("click", () => copyBody(item.id, copy));
    acts.appendChild(copy);
    const copyTitle = el("button", "cs-btn", "复制标题");
    copyTitle.type = "button";
    copyTitle.addEventListener("click", () => copyText(titleText, copyTitle));
    acts.appendChild(copyTitle);
    acts.appendChild(makeWriteBtn(item));
    head.appendChild(acts);
    box.appendChild(head);

    const cols = el("div", "cs-detail-cols");
    const paperWrap = el("div", "cs-paper-wrap");
    const paper = el("article", "cs-paper");
    const safe = sanitizeHtml(res.html || "");
    if (safe) {
      paper.innerHTML = safe;
      paper.querySelectorAll("img").forEach((im) => {
        im.loading = "lazy";
        im.addEventListener("error", () => { im.classList.add("is-missing"); });
      });
    } else {
      paper.appendChild(el("pre", "cs-plain", String(res.draft || "这篇还没有正文")));
    }
    paperWrap.appendChild(paper);
    cols.appendChild(paperWrap);

    const side = el("aside", "cs-review");
    side.appendChild(el("div", "cs-sec-title", "审稿结果"));
    const blockers = Array.isArray(review.blockers) ? review.blockers : [];
    const warns = Array.isArray(review.warns) ? review.warns : [];
    const verdict = el("div", "cs-verdict " + (blockers.length ? "is-bad" : (warns.length ? "is-warn" : "is-ok")));
    verdict.textContent = blockers.length ? "还不能发：" + blockers.length + " 个拦截项"
      : (warns.length ? "可发，但有 " + warns.length + " 条提醒" : "审稿通过，可以发");
    side.appendChild(verdict);
    if (blockers.length) {
      side.appendChild(el("div", "cs-sub-title", "必须先改"));
      const ul = el("ul", "cs-issues cs-issues-bad");
      for (const b of blockers) ul.appendChild(el("li", "", issueText(b)));
      side.appendChild(ul);
    }
    if (warns.length) {
      side.appendChild(el("div", "cs-sub-title", "建议看一眼"));
      const ul = el("ul", "cs-issues cs-issues-warn");
      for (const w of warns) ul.appendChild(el("li", "", issueText(w)));
      side.appendChild(ul);
    }
    const hum = review.humanness || {};
    if (hum && typeof hum === "object") {
      side.appendChild(el("div", "cs-sub-title", "人味检查"));
      const line = el("div", "cs-hum-line", "人味 " + (Number(hum.score) || 0) + (hum.ok ? " · 通过" : " · 没过"));
      side.appendChild(line);
      if (Array.isArray(hum.reasons) && hum.reasons.length) {
        const ul = el("ul", "cs-issues cs-issues-warn");
        for (const r of hum.reasons) ul.appendChild(el("li", "", issueText(r)));
        side.appendChild(ul);
      }
      if (Array.isArray(hum.positives) && hum.positives.length) {
        const ul = el("ul", "cs-issues cs-issues-ok");
        for (const p of hum.positives) ul.appendChild(el("li", "", issueText(p)));
        side.appendChild(ul);
      }
    }
    if (!review || (!blockers.length && !warns.length && !hum.score)) {
      side.appendChild(el("div", "cs-empty-d", "这篇还没有审稿记录。"));
    }
    cols.appendChild(side);
    box.appendChild(cols);
  }

  function makeWriteBtn(item) {
    const b = el("button", "cs-btn", "去改这篇");
    b.type = "button";
    b.addEventListener("click", () => {
      const title = String((item && item.title) || "").trim();
      const prompt = title ? "帮我改这篇公众号稿《" + title + "》：我想改的地方是 " : "帮我改一篇公众号稿：";
      close();
      try {
        const chat = document.querySelector('#app-rail .app-rail-item[data-app-domain="chat"]');
        if (chat) chat.click();
      } catch (_) { /* ignore */ }
      setTimeout(() => {
        const box = document.querySelector("#composer #text");
        if (!box) return;
        box.value = prompt;
        try { box.dispatchEvent(new Event("input", { bubbles: true })); } catch (_) { /* ignore */ }
        try { box.focus(); box.setSelectionRange(box.value.length, box.value.length); } catch (_) { /* ignore */ }
      }, 120);
    });
    return b;
  }

  async function copyText(text, btn) {
    const fallback = () => {
      const ta = document.createElement("textarea");
      ta.value = String(text || "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      if (!ok) throw new Error("clipboard unavailable");
    };
    try {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(String(text || ""));
        else fallback();
      } catch (_) {
        fallback();
      }
      toastLine("已复制标题", "ok");
    } catch (e) {
      toastLine("复制失败：" + String(e && e.message ? e.message : e), "warn");
    }
    if (btn) btn.focus();
  }

  async function copyBody(id, btn) {
    if (!window.bitbot || typeof window.bitbot.copyArticleBody !== "function") {
      toastLine("复制接口不可用（重启应用）", "warn");
      return;
    }
    if (btn && btn.disabled) return;
    const old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = T("csCopyDoing"); }
    try {
      const r = await window.bitbot.copyArticleBody(id);
      if (!r || !r.ok) {
        toastLine("读不到正文：" + String((r && r.error) || "unknown"), "warn");
        return;
      }
      const miss = Array.isArray(r.images_missing) ? r.images_missing.length : 0;
      const imgs = Number(r.images) || 0;
      if (miss) toastLine("已复制正文，但 " + miss + " 张图找不到——粘完手动补一张", "warn");
      else if (imgs) toastLine("已复制正文 · 带 " + imgs + " 张图 · 直接粘进公众号草稿箱", "ok");
      else toastLine("已复制正文 · 粘到公众号草稿箱即可", "ok");
    } catch (e) {
      toastLine("复制失败：" + String(e && e.message ? e.message : e), "warn");
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || T("wbCopyBodyBtn"); }
    }
  }

  /* ---------- 草稿箱 ---------- */
  function renderDrafts(body) {
    const inv = state.inv;
    const board = state.board;
    const wrap = el("div", "cs-drafts");
    const items = inv.items || [];
    const draftBox = items.filter((x) => x.state === "draft_box");
    const local = items.filter((x) => x.state === "local_ready");
    const writing = items.filter((x) => x.state === "writing" || x.state === "broken");
    const published = items.filter((x) => x.state === "published");

    const top = el("div", "cs-drafts-note");
    top.appendChild(el("div", "", "打开微信公众号后台 → 草稿箱 → 搜标题找到这篇 → 核对后点「发表」。"));
    top.appendChild(el("div", "cs-drafts-note-2", "发完回来，在最下面「已发布 · 回填阅读」贴一下后台那一行（例：阅读 1.2万 · 在看 23），也可以直接对 Bot 说标题。"));
    wrap.appendChild(top);

    const section = (label, rows, kind) => {
      if (!rows.length) return;
      const sec = el("section", "cs-draft-sec");
      sec.dataset.kind = kind;
      sec.appendChild(el("div", "cs-sec-title", label + " · " + rows.length));
      for (const it of rows) sec.appendChild(draftRow(it, kind));
      wrap.appendChild(sec);
    };
    section("微信草稿箱 · 等你发表", draftBox, "draft_box");
    section("本机已排版 · 还没推进微信草稿箱", local, "local_ready");
    section("还在写 / 缺件", writing, "writing");
    section("已发布 · 回填阅读", published, "published");

    if (!items.filter((x) => x.state !== "removed").length) {
      wrap.appendChild(el("div", "cs-empty-d", "草稿箱是空的。回到「今天」写下一篇。"));
    }
    body.appendChild(wrap);
  }

  function draftRow(it, kind) {
    const row = el("div", "cs-draft-row");
    row.dataset.articleId = it.id || "";
    const main = el("div", "cs-draft-main");
    const titleLine = el("div", "cs-draft-title-line");
    titleLine.appendChild(el("div", "cs-draft-title", it.title));
    titleLine.appendChild(el("span", "cs-chip cs-chip-" + (it.state || "writing"), stageLabel(it)));
    main.appendChild(titleLine);
    const metaBits = [it.detail, it.you_do].filter(Boolean);
    if (metaBits.length) main.appendChild(el("div", "cs-draft-meta", metaBits.join(" · ")));
    row.appendChild(main);

    const acts = el("div", "cs-draft-acts");
    const view = el("button", "cs-btn cs-btn-sm", "看稿");
    view.type = "button";
    view.addEventListener("click", () => {
      state.selectedId = it.id;
      state.tab = "articles";
      render();
      loadArticleDetail(it.id);
    });
    acts.appendChild(view);

    if (kind === "draft_box" || kind === "local_ready") {
      const copy = el("button", "cs-btn cs-btn-sm", "复制正文");
      copy.type = "button";
      copy.addEventListener("click", () => copyBody(it.id, copy));
      acts.appendChild(copy);
    }
    if (kind === "published") {
      const box = el("div", "cs-read-box");
      const input = el("input", "cs-read-input");
      input.type = "text";
      input.placeholder = "粘后台那一行：阅读 1.2万 · 在看 23";
      input.setAttribute("aria-label", "回填这篇的阅读数");
      const save = el("button", "cs-btn cs-btn-sm cs-btn-primary", "记下");
      save.type = "button";
      save.addEventListener("click", () => saveReads(it.id, input, save));
      input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); saveReads(it.id, input, save); } });
      box.appendChild(input);
      box.appendChild(save);
      acts.appendChild(box);
    }
    row.appendChild(acts);
    return row;
  }

  async function saveReads(id, input, btn) {
    const raw = String((input && input.value) || "").trim();
    const readsMod = window.__bitbotWechatReads;
    const p = readsMod && typeof readsMod.parse === "function" ? readsMod.parse(raw) : (/^\d+$/.test(raw) ? { ok: true, read: Number(raw), share: null, approx: false, at_least: false } : { ok: false });
    if (!raw || !p || !p.ok) {
      toastLine("没认出阅读数：直接粘后台那一行（例：阅读 1.2万 · 在看 23）", "warn");
      if (input) input.focus();
      return;
    }
    if (!window.bitbot || !window.bitbot.wx || typeof window.bitbot.wx.metrics !== "function") {
      toastLine("回填接口不可用（重启应用）", "warn");
      return;
    }
    if (btn && btn.disabled) return;
    const old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = T("wbReadDoing"); }
    try {
      const payload = { read: p.read };
      if (typeof p.share === "number") payload.share = p.share;
      if (typeof p.comment === "number") payload.comment = p.comment;
      if (typeof p.new_followers === "number") payload.new_followers = p.new_followers;
      if (p.approx) payload.approx = true;
      if (p.at_least) payload.at_least = true;
      const r = await window.bitbot.wx.metrics(id, payload);
      if (!r || !r.ok) {
        toastLine("没记成：" + String((r && (r.hint || r.error)) || "unknown"), "warn");
        return;
      }
      const said = readsMod && typeof readsMod.describe === "function" ? readsMod.describe(p) : String(p.read);
      toastLine("记下了 " + said + " · 这周的闭环齐了", "ok");
      if (input) input.value = "";
      await loadAndRender(false);
    } catch (e) {
      toastLine("没记成：" + String(e && e.message ? e.message : e), "warn");
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || T("wbReadSave"); }
    }
  }

  /* ---------- wiring ---------- */
  function wire() {
    /* 欢迎页主 CTA 原本直接开旧待发清单；现在统一进内容工作台（捕获阶段接管，
       不能再让旧处理函数同时把 pending-sheet 打开盖在上面）。 */
    document.addEventListener("click", (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;
      const cta = t.closest("#welcome-workbench-cta");
      if (!cta) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      openStudio({ tab: "today" });
    }, true);
    document.addEventListener("click", (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;
      const b = t.closest("#app-rail-studio");
      if (!b) return;
      ev.preventDefault();
      ev.stopPropagation();
      openStudio({ tab: "today" });
    });
    /* 内嵌模式下点左轨其它入口（对话/指挥台/需求台/连接应用/设置）要回到原主区，别让工作台继续盖着。 */
    document.addEventListener("click", (ev) => {
      const t = ev.target;
      if (!t || !t.closest || !state.open) return;
      const b = t.closest("#app-rail button, #app-rail [role='button'], #app-rail a");
      if (!b || b.id === "app-rail-studio") return;
      close();
    }, true);
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || !state.open) return;
      /* 成稿预览等高层弹层开着时，Esc 先关那层，不把工作台一起收掉。 */
      const others = Array.from(document.querySelectorAll(".bb-modal")).some((m) => {
        if (m.id === "studio-modal") return false;
        const cs = window.getComputedStyle(m);
        return cs.display !== "none" && cs.visibility !== "hidden";
      });
      if (others) return;
      ev.preventDefault();
      close();
    }, true);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();

  /* 首屏落点（第 198 轮修正）：不再在启动/刷新后自动接管主区。
     第 173 轮曾要求「每天打开 App 第一屏落在今天屏」，第 186 轮把弹框改成内嵌主区页，
     但实测每次 reload 都自动打开工作台（body 残留 ark-studio-inline），用户反馈
     「一进主页还这样弹框出来」。BotArk 的默认落点是对话（侧栏 + 对话 + 右详情），
     工作台属于用户主动进入的视图（侧栏「工作台」行 / 左轨入口 / 欢迎卡 CTA）。
     所以这里保留 openStudio 入口，启动时不调用；清掉可能被旧逻辑留下的内嵌态。 */
  function clearBootStale() {
    try { document.body.classList.remove("ark-studio-inline"); } catch (_) { /* 无 body 就算了 */ }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", clearBootStale);
  else clearBootStale();

  window.__bitbotContentStudio = {
    open: openStudio,
    close,
    refresh: () => loadAndRender(true),
    state: () => ({ open: state.open, tab: state.tab, selectedId: state.selectedId, inv: state.inv, readiness: state.readiness, raw: state.readiness && state.readiness.raw ? state.readiness.raw : null }),
    debug: { classifyReadiness, llmGapKeys, wxGapKeys, channelCondition, restrictedNotice },
  };
  window.__bbOpenContentStudio = openStudio;
})();