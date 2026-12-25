/* features/model_center.js — 模型中心 v2（第 266 轮：按 Magpie 的五个页签推翻重写）。
 *
 * 为什么推倒重来：257–265 轮一直是在旧的三页签壳子上打补丁——凭证区还在调用
 * app_main 遗留的旧供应商行、本机接入 / 实验模式藏进折叠、网关与 Agent 混在
 * 第三页，一级信息架构（模型从哪来 / 怎么路由 / 给谁用 / 怎么对外 / 花了多少）
 * 一直没立起来。这一轮对齐 Magpie 的 IA，固定五个页签、互不串台：
 *
 *   选用   (models)    给每个「用模型的地方」选模型：BitBot 对话（当前模型 + 更换
 *                      选择器）＋ 本机 Coding Agent（Claude Code / Codex / Pi / OpenCode）
 *   供应商 (providers) 模型从哪来：已配置的供应商（展开看模型 / 填清密钥 / 刷新
 *                      实时清单）＋「添加供应商」（本机服务 / 本机账号授权 / 自定义端点）
 *   路由   (routing)   三档路由组（默认 / 省钱 / 高质量）：主选 → 备用 → 自动兜底
 *                      的顺序链 + 统一模型池
 *   网关   (gateway)   本机 127.0.0.1 回环网关：启停 / 出口密钥 / 多账号会话
 *   用量   (usage)     各供应商账号的登录态与余额额度
 *
 * 约定：
 *   - 只经 window.__bbModelCenter.render(ctx) 与 app_main 通信；只调 window.bitbot；
 *   - 可见文案一律走 T()（三语进 i18n_dict.js），不在 JS 里写死中文；
 *   - CSS 全部收在 #model-modal 作用域下（不再与移动端弹窗的 .mc-* 撞名）；
 *   - 状态分两层：数据（R / LS / EXP / LA / AR / GP / GW / GA / Q / PROVM）与 UI
 *     状态（S）。任何状态变化都走 paint()：按当前页签从状态重建整块 pane，输入
 *     焦点与滚动位置在 paint() 里保留（data-fk）。
 */
(function () {
  "use strict";

  const TABS = ["models", "providers", "routing", "gateway", "usage"];
  const TAB_KEY = {
    models: "mcTabModels",
    providers: "mcTabProviders",
    routing: "mcTabRouting",
    gateway: "mcTabGateway",
    usage: "mcTabUsage",
  };
  const PROFILE_IDS = ["default", "cheap", "quality"];

  /* ---------- 模块状态 ---------- */
  let C = null;            // app_main 传入的 render ctx
  let HOST = null;         // #model-body
  let PANE = null;         // .mc-pane（当前页签内容容器）
  let TAB = "models";      // 当前页签

  let R = null;            // llmRouter 回显：{ routing, pool, profiles, active }
  let LS = null;           // llmLocalSources：{ ok, sources }
  let EXP = null;          // llmExperimental：{ ok, enabled, imports }
  let LA = null;           // localAgentsProbe：{ ok, agents }
  let WBACC = null;        // 本机 WorkBuddy 账号与内置模型清单（workbuddyAccount 回显，只读）
  let WBCLOUD = null;      // BitBot 自己的 WorkBuddy 官方 OAuth 授权状态（不含 token）
  let wbAuthPollTimer = null;
  let wbAuthPollState = "";
  let wbAuthBusy = false;
  let AR = {};             // llmAgentRoutes：{ claude: "default" | ... }
  let GP = null;           // gateway agentPresets 回显
  let GW = null;           // llmGateway 状态
  let GA = null;           // llmAccounts 回显
  let Q = null;            // llmQuota 回显
  let qAt = 0;
  let qBusy = false;
  let qErr = "";
  let PROVM = {};          // providerId -> { models, source, residual, at }（展开行时拉的清单）
  let gwBusy = false;
  let arBusy = false;
  let lsBusy = false;
  let expBusy = false;
  /* 第 268 轮：采样参数（温度 / 最大 token）从设置页迁到这里 —— 模型配置只留
     模型中心一个入口。SM.temperature / SM.max_tokens 是盘上值，draft* 是输入框草稿。 */
  let SM = { loaded: false, temperature: "", max_tokens: 0, tempDraft: "", maxDraft: "", busy: false, note: null };
  let smInflight = false;

  const inflight = { router: false, ls: false, exp: false, la: false, ar: false, gw: false, gp: false, ga: false, wba: false, pm: {} };

  const S = {
    profile: "default",
    pickerOpen: false,
    pickerQ: "",
    wbModelsOpen: false,
    openProv: {},           // providerId -> bool
    provDraft: {},          // providerId -> 正在输入的密钥
    provNote: {},           // providerId -> { text, kind }
    provBusy: {},           // providerId -> bool
    addOpen: false,
    openAgent: {},          // agentId -> bool
    gwNewKey: null,         // { id, key, label } 新建出口密钥的明文（只这一次）
    testState: null,        // { text, kind }
    testBusy: false,
    samplingOpen: false,    // 采样参数折叠区展开态（paint 重建 DOM 时保留）
    showUnconfigured: false, // 第 292 轮：供应商页默认只列已配置，未配置的收进「更多」
    chainExpanded: {},       // 第 297 轮：长顺序链按路由组折叠，默认只露主选 + 3 条
    poolExpanded: false,     // 第 297 轮：长模型池默认只露前 5 条
    expDraft: { label: "", base_url: "", model: "", token: "" },
  };

  /* ---------- 基础工具 ---------- */
  function T(key, vars) {
    if (C && typeof C.t === "function") return C.t(key, vars);
    if (typeof window.bitbotT === "function") return window.bitbotT(key, vars);
    return key;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }

  function icon(name, size) {
    return typeof window.__arkIcon === "function" ? String(window.__arkIcon(name, size || 16)) : "";
  }

  function iconCircle(name, extra) {
    const c = el("span", "mc-ic" + (extra ? " " + extra : ""));
    c.innerHTML = icon(name, 16);
    c.setAttribute("aria-hidden", "true");
    return c;
  }

  function btn(text, cls, fn) {
    const b = el("button", "mc-btn " + (cls || ""), text);
    b.type = "button";
    if (typeof fn === "function") b.addEventListener("click", fn);
    return b;
  }

  function iconBtn(name, label, fn, cls) {
    const b = el("button", "mc-icon-btn" + (cls ? " " + cls : ""));
    b.type = "button";
    b.innerHTML = icon(name, 16);
    b.title = label;
    b.setAttribute("aria-label", label);
    if (typeof fn === "function") b.addEventListener("click", fn);
    return b;
  }

  function pill(text, kind) {
    const p = el("span", "mc-pill", text);
    if (kind) p.dataset.kind = kind;
    return p;
  }

  function noteEl(text, kind) {
    const n = el("div", "mc-note", text);
    if (kind) n.dataset.kind = kind;
    return n;
  }

  function secHead(title, sub, right) {
    const h = el("div", "mc-sec-head");
    const box = el("div", "mc-sec-titles");
    box.appendChild(el("div", "mc-sec-title", title));
    if (sub) box.appendChild(el("div", "mc-sec-sub", sub));
    h.appendChild(box);
    if (right) h.appendChild(right);
    return h;
  }

  function hhmm(ts) {
    const d = new Date(Number(ts) || Date.now());
    const p = (n) => (n < 10 ? "0" + n : String(n));
    return p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function money(currency, n) {
    if (n == null || !Number.isFinite(Number(n))) return "—";
    const cur = String(currency || "").toUpperCase();
    const sym = cur === "CNY" ? "¥" : cur === "USD" ? "$" : cur ? cur + " " : "";
    return sym + Number(n).toFixed(2);
  }

  function sourceLabel(source) {
    if (source === "live") return T("modelSourceLive");
    if (source === "cache_stale") return T("modelSourceStale");
    if (source === "cache") return T("modelSourceCache");
    return T("modelSourceCatalog");
  }

  /* ---------- 目录 / 数据访问 ---------- */
  function catalogProviders() {
    const cat = (C && C.catalog) || {};
    return Array.isArray(cat.providers) ? cat.providers.filter(Boolean) : [];
  }

  function activeInfo() {
    const cat = (C && C.catalog) || {};
    return cat.active || {};
  }

  function providerById(id) {
    const want = String(id || "").toLowerCase();
    return catalogProviders().find((p) => String(p.id || "").toLowerCase() === want) || null;
  }

  function poolEntries() {
    if (R && Array.isArray(R.pool) && R.pool.length) return R.pool;
    /* 老版本 Host 没有 llmRouter 通道：用目录声明就地兜底，不编造清单。 */
    const a = activeInfo();
    const out = [];
    const seen = new Set();
    for (const p of catalogProviders()) {
      if (!p || !p.id) continue;
      const ids = Array.isArray(p.models) && p.models.length ? p.models : (p.model ? [p.model] : []);
      for (const m of ids) {
        const key = String(p.id).toLowerCase() + "::" + String(m);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          key: key,
          provider_id: String(p.id).toLowerCase(),
          label: p.label || p.id,
          model: String(m),
          signed_in: Boolean(p.key_configured || p.active),
          requires_login: Boolean(p.auth_mode === "workbuddy_account" || p.requires_public_config),
          current: p.id === a.provider_id && String(m) === String(a.model || ""),
          gateway: Boolean(p.gateway),
          source: "catalog",
        });
      }
    }
    return out;
  }

  function chainEntriesFor(pid) {
    if (R && R.profiles && Array.isArray(R.profiles[pid])) return R.profiles[pid];
    const pool = poolEntries();
    return pool.filter((e) => e.signed_in).map((e) => Object.assign({}, e, { role: e.current ? "primary" : "auto" }));
  }

  function ruleKeys() {
    return (R && R.routing && R.routing.profiles && R.routing.profiles[S.profile]) || [];
  }

  /* ---------- 加载器（全局数据，inflight 去重；完成后统一 paint） ---------- */
  async function loadRouter() {
    if (inflight.router) return;
    inflight.router = true;
    try {
      if (!window.bitbot || typeof window.bitbot.llmRouter !== "function") {
        R = null;
      } else {
        const r = await window.bitbot.llmRouter();
        R = r && r.ok ? r : null;
      }
    } catch (_) {
      R = null;
    }
    inflight.router = false;
    paint();
  }

  async function loadLocalSources() {
    if (inflight.ls) return;
    inflight.ls = true;
    try {
      if (!window.bitbot || typeof window.bitbot.llmLocalSources !== "function") {
        LS = { ok: false, sources: [], error: "host_too_old" };
      } else {
        const r = await window.bitbot.llmLocalSources();
        LS = r && r.ok ? { ok: true, sources: r.sources || [] } : { ok: false, sources: [], error: (r && r.error) || "" };
      }
    } catch (e) {
      LS = { ok: false, sources: [], error: String((e && e.message) || e) };
    }
    inflight.ls = false;
    paintLocalSources();
  }

  async function loadExperimental() {
    if (inflight.exp) return;
    inflight.exp = true;
    try {
      if (!window.bitbot || typeof window.bitbot.llmExperimental !== "function") {
        EXP = { ok: false, error: "host_too_old", imports: [] };
      } else {
        const r = await window.bitbot.llmExperimental();
        EXP = r && r.ok ? r : { ok: false, error: (r && (r.error || r.error_code)) || "", imports: [] };
      }
    } catch (e) {
      EXP = { ok: false, error: String((e && e.message) || e), imports: [] };
    }
    inflight.exp = false;
    paintExperimental();
  }

  async function loadLocalAgents() {
    if (inflight.la) return;
    inflight.la = true;
    try {
      if (!window.bitbot || typeof window.bitbot.localAgentsProbe !== "function") {
        LA = { ok: false, agents: [], error: "host_too_old" };
      } else {
        const r = await window.bitbot.localAgentsProbe();
        LA = r && r.ok ? { ok: true, agents: r.agents || [] } : { ok: false, agents: [], error: (r && r.error) || "" };
      }
    } catch (e) {
      LA = { ok: false, agents: [], error: String((e && e.message) || e) };
    }
    inflight.la = false;
    paint();
  }

  async function loadWorkbuddyAccount() {
    if (inflight.wba) return;
    inflight.wba = true;
    try {
      if (!window.bitbot || typeof window.bitbot.llmGateway !== "function") {
        WBACC = { ok: false, installed: false, logged_in: false, models: [], error: "host_too_old" };
      } else {
        const r = await window.bitbot.llmGateway({ action: { op: "workbuddyAccount" } });
        WBACC = r && r.ok ? r : { ok: false, installed: false, logged_in: false, models: [], error: (r && (r.error || r.error_code)) || "" };
      }
    } catch (e) {
      WBACC = { ok: false, installed: false, logged_in: false, models: [], error: String((e && e.message) || e) };
    }
    inflight.wba = false;
    if (TAB === "usage" || TAB === "models") paint();
  }

  async function loadWorkbuddyCloudAuth() {
    try {
      if (!window.bitbot || typeof window.bitbot.llmGateway !== "function") { WBCLOUD = null; }
      else {
        const r = await window.bitbot.llmGateway({ action: { op: "workbuddyAuthStatus" } });
        WBCLOUD = r && r.ok ? r : null;
      }
    } catch (_) { WBCLOUD = null; }
    if (TAB === "providers") paint();
  }

  async function startWorkbuddyLogin(providerId) {
    const pid = String(providerId || "workbuddy-cloud");
    if (wbAuthBusy) return;
    wbAuthBusy = true;
    S.provNote[pid] = { text: T("mcWbLoginStarting"), kind: "info" };
    paint();
    let r = null;
    try {
      r = await window.bitbot.llmGateway({ action: { op: "workbuddyAuthStart" } });
    } catch (e) {
      r = { ok: false, error: String((e && e.message) || e) };
    }
    if (!r || !r.ok || !r.state || !r.auth_url) {
      wbAuthBusy = false;
      S.provNote[pid] = { text: T("mcWbLoginFail", { e: String((r && r.error) || "auth_start_failed").slice(0, 120) }), kind: "err" };
      paint();
      return;
    }
    /* 第 300 轮：preload 暴露的是 window.bitbot.links.open（统一外链 IPC，
       会记录 links 审计并只允许 http/https）。此前误调不存在的
       window.bitbot.openExternal，判断存在性失败后静默跳过，浏览器根本没打开，
       界面却一直显示「请在浏览器完成登录」，用户看到的是一直等待。 */
    var opened = { ok: false, error: "open_link_unavailable" };
    try {
      if (window.bitbot && window.bitbot.links && typeof window.bitbot.links.open === "function") {
        opened = await window.bitbot.links.open({ url: r.auth_url, source: "workbuddy-auth" });
      }
    } catch (e) {
      opened = { ok: false, error: String((e && e.message) || e) };
    }
    if (!opened || (!opened.ok && !opened.recorded)) {
      wbAuthBusy = false;
      S.provNote[pid] = { text: T("mcWbOpenAuthFail", { e: String((opened && opened.error) || "open_failed").slice(0, 120) }), kind: "err" };
      paint();
      return;
    }
    wbAuthPollState = r.state;
    S.provNote[pid] = { text: T("mcWbLoginWaiting"), kind: "info" };
    paint();
    const state = r.state;
    const pollOnce = async function () {
      if (wbAuthPollState !== state) return;
      let pr = null;
      try {
        pr = await window.bitbot.llmGateway({ action: { op: "workbuddyAuthPoll", state: state } });
      } catch (e) {
        pr = { ok: false, error: String((e && e.message) || e) };
      }
      if (wbAuthPollState !== state) return;
      if (pr && pr.ok && pr.pending) {
        wbAuthPollTimer = setTimeout(pollOnce, 1200);
        return;
      }
      wbAuthPollTimer = null;
      wbAuthPollState = "";
      wbAuthBusy = false;
      if (pr && pr.ok && pr.pending === false) {
        S.provNote[pid] = { text: T("mcWbLoginOk", { account: pr.account || "" }), kind: "ok" };
        PROVM = {};
        if (C && typeof C.refresh === "function") { try { await C.refresh(); } catch (_) { /* ignore */ } }
        await loadWorkbuddyCloudAuth();
        await loadRouter();
        await loadProvModels(pid, true);
        paint();
      } else {
        S.provNote[pid] = { text: T("mcWbLoginFail", { e: String((pr && (pr.error || pr.error_code)) || "unknown").slice(0, 120) }), kind: "err" };
        paint();
      }
    };
    wbAuthPollTimer = setTimeout(pollOnce, 1000);
  }

  async function signOutWorkbuddy(providerId) {
    const pid = String(providerId || "workbuddy-cloud");
    if (S.provBusy[pid]) return;
    S.provBusy[pid] = true;
    paint();
    try {
      const r = await window.bitbot.llmGateway({ action: { op: "workbuddySignOut" } });
      if (r && r.ok) {
        S.provNote[pid] = { text: T("mcWbLogout"), kind: "ok" };
        PROVM[pid] = null;
        if (C && typeof C.refresh === "function") { try { await C.refresh(); } catch (_) { /* ignore */ } }
        await loadWorkbuddyCloudAuth();
        await loadRouter();
      } else {
        S.provNote[pid] = { text: T("mcWbLoginFail", { e: String((r && r.error) || "sign_out_failed") }), kind: "err" };
      }
    } catch (e) {
      S.provNote[pid] = { text: T("mcWbLoginFail", { e: String((e && e.message) || e) }), kind: "err" };
    }
    S.provBusy[pid] = false;
    paint();
  }

  async function loadAgentRoutes() {
    if (inflight.ar) return;
    inflight.ar = true;
    try {
      if (!window.bitbot || typeof window.bitbot.llmAgentRoutes !== "function") {
        AR = {};
      } else {
        const r = await window.bitbot.llmAgentRoutes();
        AR = r && r.ok && r.routes ? r.routes : {};
      }
    } catch (_) {
      AR = {};
    }
    inflight.ar = false;
    paint();
  }

  async function loadAgentPresets() {
    if (inflight.gp) return;
    inflight.gp = true;
    try {
      if (!window.bitbot || typeof window.bitbot.llmGateway !== "function") {
        GP = { ok: false, error: "host_too_old", presets: [] };
      } else {
        const r = await window.bitbot.llmGateway({ action: { op: "agentPresets", key: S.gwNewKey && S.gwNewKey.key ? S.gwNewKey.key : "" } });
        GP = r && r.ok ? r : { ok: false, error: (r && (r.error || r.error_code)) || "", presets: [] };
      }
    } catch (e) {
      GP = { ok: false, error: String((e && e.message) || e), presets: [] };
    }
    inflight.gp = false;
    paint();
  }

  async function loadGateway() {
    if (inflight.gw) return;
    inflight.gw = true;
    try {
      if (!window.bitbot || typeof window.bitbot.llmGateway !== "function") {
        GW = { ok: false, error: "host_too_old", keys: [] };
      } else {
        const r = await window.bitbot.llmGateway();
        GW = r && r.ok ? r : { ok: false, error: (r && (r.error || r.error_code)) || "", keys: [] };
      }
    } catch (e) {
      GW = { ok: false, error: String((e && e.message) || e), keys: [] };
    }
    inflight.gw = false;
    if (GW && GW.ok && GW.running) await loadAgentPresets();
    else GP = null;
    paint();
  }

  async function loadAccounts(refresh) {
    if (inflight.ga) return;
    inflight.ga = true;
    try {
      if (!window.bitbot || typeof window.bitbot.llmAccounts !== "function") {
        GA = null;
      } else {
        const r = await window.bitbot.llmAccounts(refresh ? { action: { op: "refresh" } } : {});
        if (r && r.ok) GA = r;
        else if (C && typeof C.status === "function") {
          C.status("gateway", T("mcGwOpFail", { e: String((r && (r.error || r.error_code)) || "") }), "err");
        }
      }
    } catch (_) { /* 保留上次回显 */ }
    inflight.ga = false;
    paint();
  }

  /* ======================================================================
   * 页签 1：选用 —— 给每个「用模型的地方」选模型
   * ==================================================================== */

  async function runTestCurrent() {
    if (S.testBusy) return;
    S.testBusy = true;
    S.testState = { text: T("mcTesting"), kind: "info" };
    paint();
    try {
      const r = (window.bitbot && window.bitbot.secrets) ? await window.bitbot.secrets.probeLlm() : null;
      if (r && r.ok) {
        S.testState = { text: T("mcTestOk"), kind: "ok" };
      } else {
        const err = String((r && (r.error || (r.result && r.result.error))) || "").slice(0, 80);
        S.testState = { text: T("mcTestFail") + (err ? "：" + err : ""), kind: "err" };
      }
    } catch (_) {
      S.testState = { text: T("mcTestFail"), kind: "err" };
    }
    S.testBusy = false;
    paint();
  }

  /* ---------- 采样参数（从设置页迁入；写 active.json） ---------- */
  async function loadSampling(force) {
    if (smInflight || (SM.loaded && !force)) return;
    smInflight = true;
    try {
      const ls = (window.bitbot && typeof window.bitbot.llmStatus === "function")
        ? await window.bitbot.llmStatus()
        : null;
      if (ls) {
        SM.temperature = ls.temperature != null ? String(ls.temperature) : "";
        SM.max_tokens = Number(ls.max_tokens) > 0 ? Math.floor(Number(ls.max_tokens)) : 0;
        SM.tempDraft = SM.temperature;
        SM.maxDraft = SM.max_tokens > 0 ? String(SM.max_tokens) : "";
        SM.loaded = true;
      }
    } catch (_) { /* 读不到就保持占位，不假装有值 */ }
    smInflight = false;
    if (TAB === "models") paint();
  }

  function samplingSummary() {
    return T("mcSamplingSummary", {
      t: SM.temperature || "0.3",
      m: SM.max_tokens > 0 ? String(SM.max_tokens) : T("mcSamplingDefault"),
    });
  }

  function samplingProblem() {
    const tRaw = String(SM.tempDraft == null ? "" : SM.tempDraft).trim();
    const mRaw = String(SM.maxDraft == null ? "" : SM.maxDraft).trim();
    if (tRaw !== "") {
      const t = Number(tRaw);
      if (!Number.isFinite(t) || t < 0 || t > 2) return T("mcSamplingBadTemp");
    }
    if (mRaw !== "") {
      const m = Number(mRaw);
      if (!Number.isFinite(m) || m < 0 || !Number.isInteger(m)) return T("mcSamplingBadMax");
    }
    return "";
  }

  async function saveSampling() {
    if (SM.busy) return;
    const bad = samplingProblem();
    if (bad) {
      SM.note = { text: bad, kind: "err" };
      paint();
      return;
    }
    if (!window.bitbot || typeof window.bitbot.llmSaveSampling !== "function") {
      SM.note = { text: T("mcSamplingSaveFail"), kind: "err" };
      paint();
      return;
    }
    SM.busy = true;
    SM.note = null;
    paint();
    try {
      const tRaw = String(SM.tempDraft == null ? "" : SM.tempDraft).trim();
      const mRaw = String(SM.maxDraft == null ? "" : SM.maxDraft).trim();
      const payload = { max_tokens: mRaw === "" ? 0 : Math.floor(Number(mRaw)) };
      if (tRaw !== "") payload.temperature = Number(tRaw);
      const r = await window.bitbot.llmSaveSampling(payload);
      if (r && r.ok) {
        const a = (r && r.active) || {};
        if (a.temperature != null) SM.temperature = String(a.temperature);
        if (a.max_tokens != null) SM.max_tokens = Number(a.max_tokens) > 0 ? Math.floor(Number(a.max_tokens)) : 0;
        SM.tempDraft = SM.temperature;
        SM.maxDraft = SM.max_tokens > 0 ? String(SM.max_tokens) : "";
        SM.note = { text: T("mcSamplingSaved"), kind: "ok" };
        if (C && typeof C.status === "function") C.status("models", T("mcSamplingSaved"), "ok");
      } else {
        SM.note = { text: T("mcSamplingSaveFail"), kind: "err" };
      }
    } catch (_) {
      SM.note = { text: T("mcSamplingSaveFail"), kind: "err" };
    }
    SM.busy = false;
    paint();
  }

  function buildSamplingCard() {
    const card = el("section", "mc-card mc-sampling" + (S.samplingOpen ? " is-open" : ""));
    const head = el("button", "mc-sampling-head");
    head.type = "button";
    head.setAttribute("aria-expanded", S.samplingOpen ? "true" : "false");
    head.addEventListener("click", function () {
      S.samplingOpen = !S.samplingOpen;
      paint();
    });
    head.appendChild(el("span", "mc-sampling-title", T("mcSamplingTitle")));
    head.appendChild(el("span", "mc-sampling-val", samplingSummary()));
    const chev = el("span", "mc-sampling-chev");
    chev.innerHTML = icon("chevron-down", 16);
    chev.setAttribute("aria-hidden", "true");
    head.appendChild(chev);
    card.appendChild(head);

    if (S.samplingOpen) {
      const body = el("div", "mc-sampling-body");
      const mkField = function (labelKey, hintKey, draftKey, fk, min, max, step, ph) {
        const wrap = el("label", "mc-sampling-field");
        wrap.appendChild(el("span", "mc-sampling-label", T(labelKey)));
        const inp = el("input", "mc-input mc-sampling-in");
        inp.type = "number";
        inp.min = String(min);
        inp.max = String(max);
        inp.step = String(step);
        inp.placeholder = ph;
        inp.value = SM[draftKey] == null ? "" : String(SM[draftKey]);
        inp.setAttribute("data-fk", fk);
        inp.setAttribute("aria-label", T(labelKey));
        inp.addEventListener("input", function () { SM[draftKey] = inp.value; });
        inp.addEventListener("keydown", function (ev) { if (ev && ev.key === "Enter") saveSampling(); });
        wrap.appendChild(inp);
        wrap.appendChild(el("span", "mc-sampling-hint", T(hintKey)));
        body.appendChild(wrap);
      };
      mkField("mcSamplingTemp", "mcSamplingTempHint", "tempDraft", "sampling-temp", 0, 2, 0.1, "0.3");
      mkField("mcSamplingMax", "mcSamplingMaxHint", "maxDraft", "sampling-max", 0, 1000000, 256, "0");
      const foot = el("div", "mc-sampling-foot");
      const save = btn(T(SM.busy ? "modelSaving" : "mcSamplingSave"), "mc-btn mc-btn-primary mc-sampling-save", function () { saveSampling(); });
      save.disabled = Boolean(SM.busy);
      foot.appendChild(save);
      if (SM.note) foot.appendChild(noteEl(SM.note.text, SM.note.kind));
      body.appendChild(foot);
      card.appendChild(body);
    }
    return card;
  }

  /* ---------- 密钥粘贴卫生（与设置页同规则，随配置入口迁到模型中心） ----------
     key 是从聊天窗口 / 厂商控制台里粘进来的，经常不是纯 key：带 `Authorization: Bearer`
     头写法、复制到界面掩码 `****3k7q`、夹换行/中文、只粘了 `sk-`。能安全归一的就地
     归一并在栏下说明；归一不了又必然错的当场点名、挡住保存。 */
  function normalizeSecretInput(raw) {
    const s = String(raw == null ? "" : raw);
    let v = s.trim();
    let note = "";
    const stripped = v.replace(/^(authorization\s*:)?\s*(bearer\s+)+/i, "");
    if (stripped !== v) {
      v = stripped.trim();
      note = T("mcKeyStrippedBearer");
    } else if (raw !== v) {
      note = T("mcKeyTrimmed");
    }
    return { value: v, note: note };
  }

  function secretInputProblem(v) {
    if (!v) return "";
    if (/\*{2,}/.test(v)) return T("mcKeyErrMasked");
    if (/[\u3400-\u9fff\uff00-\uffef]/.test(v)) return T("mcKeyErrCjk");
    if (/\s/.test(v)) return T("mcKeyErrSpace");
    if (v.length < 8) return T("mcKeyErrShort");
    return "";
  }

  async function chooseModel(providerId, model) {
    const pid = String(providerId || "");
    const m = String(model || "");
    S.pickerOpen = false;
    S.pickerQ = "";
    if (C && typeof C.switchTo === "function") {
      try { await C.switchTo({ id: pid }, m); } catch (_) { /* 切换失败时下面仍重画真状态 */ }
    }
    if (C && typeof C.status === "function") C.status("models", T("modelSwitchModelOk") + "：" + m, "ok");
    await loadRouter();
    paint();
  }

  function buildChatHero() {
    const a = activeInfo();
    const card = el("section", "mc-card mc-hero");
    const main = el("div", "mc-hero-main");
    main.appendChild(iconCircle("sparkles", "mc-hero-ic"));
    const box = el("div", "mc-hero-id");
    box.appendChild(el("div", "mc-hero-eyebrow", T("mcChatTitle")));
    const nameLine = el("div", "mc-hero-name-line");
    nameLine.appendChild(el("div", "mc-hero-name", a.model || T("modelNone")));
    if (a.provider_id) {
      const ok = Boolean(a.key_configured);
      nameLine.appendChild(pill(ok ? T("modelConnected") : T("modelUnconfigured"), ok ? "ok" : "warn"));
    }
    box.appendChild(nameLine);
    const bits = [];
    if (a.label) bits.push(a.label);
    if (a.provider_id) bits.push(String(a.provider_id) + (a.model ? "::" + a.model : ""));
    if (!a.provider_id) bits.push(T("mcProvNoKeyHint"));
    box.appendChild(el("div", "mc-hero-meta", bits.join(" · ")));
    main.appendChild(box);
    card.appendChild(main);

    const acts = el("div", "mc-hero-acts");
    const test = btn(T("mcTestCurrent"), "mc-btn mc-hero-test", function () { runTestCurrent(); });
    if (!a.provider_id || S.testBusy) test.disabled = true;
    acts.appendChild(test);
    acts.appendChild(btn(T(S.pickerOpen ? "mcPickerClose" : "mcChangeModel"), "mc-btn mc-btn-primary mc-hero-change", function () {
      S.pickerOpen = !S.pickerOpen;
      S.pickerQ = "";
      if (S.pickerOpen && !R) loadRouter();
      paint();
      if (S.pickerOpen) {
        const inp = document.querySelector('#model-body [data-fk="picker-q"]');
        if (inp && typeof inp.focus === "function") inp.focus();
      }
    }));
    card.appendChild(acts);

    if (S.testState) card.appendChild(noteEl(S.testState.text, S.testState.kind));
    return card;
  }

  function buildPicker() {
    const box = el("div", "mc-picker");
    box.appendChild(el("div", "mc-picker-title", T("mcPickerTitle")));

    const sw = el("div", "mc-search");
    const ic = el("span", "mc-search-ic");
    ic.innerHTML = icon("search", 16);
    ic.setAttribute("aria-hidden", "true");
    sw.appendChild(ic);
    const input = el("input", "mc-search-in");
    input.type = "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = T("mcPickerSearchPh");
    input.setAttribute("data-fk", "picker-q");
    input.setAttribute("aria-label", T("mcPickerSearchPh"));
    input.value = S.pickerQ || "";
    input.addEventListener("input", function () {
      S.pickerQ = input.value;
      paint();
    });
    sw.appendChild(input);
    box.appendChild(sw);

    const q = String(S.pickerQ || "").trim().toLowerCase();
    const rows = poolEntries().filter(function (e) {
      if (!q) return true;
      return String(e.model || "").toLowerCase().indexOf(q) >= 0
        || String(e.label || "").toLowerCase().indexOf(q) >= 0
        || String(e.provider_id || "").toLowerCase().indexOf(q) >= 0;
    });

    const list = el("div", "mc-picker-list");
    if (!rows.length) {
      list.appendChild(el("div", "mc-empty", T("mcPickerEmpty")));
    } else {
      let curPid = null;
      let curGrp = null;
      for (const e of rows) {
        if (e.provider_id !== curPid) {
          curPid = e.provider_id;
          curGrp = el("div", "mc-pick-group");
          curGrp.appendChild(el("div", "mc-pick-group-head", e.label || e.provider_id || ""));
          list.appendChild(curGrp);
        }
        const row = el("button", "mc-pick-row" + (e.current ? " is-on" : ""));
        row.type = "button";
        row.dataset.key = e.key || "";
        const m = el("span", "mc-pick-main");
        m.appendChild(el("span", "mc-pick-name", e.model));
        m.appendChild(el("code", "mc-pick-id", e.key || ""));
        row.appendChild(m);
        const tags = el("span", "mc-pick-tags");
        if (e.current) tags.appendChild(pill(T("modelCurrentBadge"), "current"));
        else if (!e.signed_in) tags.appendChild(pill(e.requires_login ? T("mcProvNeedsAuth") : T("modelUnconfigured"), "muted"));
        row.appendChild(tags);
        row.addEventListener("click", function () {
          if (!e.signed_in) { focusProviderKey(e.provider_id); return; }
          chooseModel(e.provider_id, e.model);
        });
        curGrp.appendChild(row);
      }
    }
    box.appendChild(list);
    return box;
  }

  /* ---- 本机 Coding Agent（原第 258 轮 Agent 页，第 266 轮并入「选用」） ---- */
  const LA_NAME = { claude: "laNameClaude", pi: "laNamePi", codex: "laNameCodex", opencode: "laNameOpencode", workbuddy: "laNameWorkbuddy" };
  const LA_STATE = { ready: "laReady", not_found: "laNotFound", unavailable: "laUnavailable" };
  const LA_TONE = { ready: "ok", not_found: "muted", unavailable: "warn" };

  function buildLocalAgents() {
    return el("div", "mc-agent-list mc-agents-body");
  }

  function modelLabel(m) {
    const v = String(m || "default");
    if (v === "default") return T("mcAgentModelDefault");
    if (v === "cheap") return T("mcAgentModelCheap");
    if (v === "quality") return T("mcAgentModelQuality");
    return v;
  }

  function fillAgentModels(select, agentId) {
    const cur = (AR && AR[agentId]) || "default";
    let found = false;
    const add = (parent, value, label) => {
      const o = el("option", "", label);
      o.value = value;
      if (value === cur) { o.selected = true; o.setAttribute("selected", "selected"); found = true; }
      parent.appendChild(o);
    };
    add(select, "default", T("mcAgentModelDefault"));
    add(select, "cheap", T("mcAgentModelCheap"));
    add(select, "quality", T("mcAgentModelQuality"));
    const signed = poolEntries().filter((e) => e && e.signed_in && e.key);
    if (signed.length) {
      const grp = el("optgroup");
      grp.setAttribute("label", T("mcAgentModelPoolGroup"));
      for (const e of signed) add(grp, e.key, (e.label || e.provider_id || "") + " · " + (e.model || ""));
      select.appendChild(grp);
    }
    if (!found) add(select, cur, modelLabel(cur));
    select.value = cur;
    return select;
  }

  async function setAgentModel(agentId, model) {
    if (arBusy || !window.bitbot || typeof window.bitbot.llmAgentRoutes !== "function") return;
    arBusy = true;
    try {
      const r = await window.bitbot.llmAgentRoutes({ action: { op: "set", agent: agentId, model: model } });
      if (r && r.ok) {
        AR = r.routes || AR || {};
        if (C && typeof C.status === "function") C.status("models", T("mcAgentModelSaved"), "ok");
        await loadAgentPresets();
      } else if (C && typeof C.status === "function") {
        C.status("models", T("mcAgentModelFail"), "err");
      }
    } catch (_) {
      if (C && typeof C.status === "function") C.status("models", T("mcAgentModelFail"), "err");
    }
    arBusy = false;
    paint();
  }

  function copyAgentSnippet(text, button) {
    const val = String(text || "");
    const done = function (ok) {
      if (C && typeof C.status === "function") {
        C.status("gateway", T(ok ? "mcGwAgentCopied" : "mcGwAgentCopyFail"), ok ? "ok" : "err");
      }
      if (button && ok) {
        const old = button.textContent;
        button.textContent = T("mcGwAgentCopiedShort");
        setTimeout(function () { try { button.textContent = old; } catch (_) { /* ignore */ } }, 1400);
      }
    };
    const legacy = function () {
      try {
        const ta = document.createElement("textarea");
        ta.value = val;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return !!ok;
      } catch (_) {
        return false;
      }
    };
    /* Electron 自定义协议下渲染端 navigator.clipboard 会拒绝写入；优先走主进程已暴露的剪贴板桥，失败再降级。 */
    try {
      if (window.bitbot && typeof window.bitbot.clipboardWriteRich === "function") {
        window.bitbot.clipboardWriteRich({ text: val }).then(function (r) {
          if (r && r.ok) done(true);
          else done(legacy());
        }, function () { done(legacy()); });
        return;
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard.writeText(val).then(function () { done(true); }, function () { done(legacy()); });
        return;
      }
    } catch (_) { /* fall through */ }
    done(legacy());
  }

  function agentSnippetBlock(id) {
    const box = el("div", "mc-agent-snippet");
    if (!GP) { box.appendChild(el("div", "mc-empty", T("mcAgentShareNotRunning"))); return box; }
    if (!GP.ok) { box.appendChild(el("div", "mc-empty", T("mcGwOpFail", { e: String(GP.error || "") }))); return box; }
    const pr = (Array.isArray(GP.presets) ? GP.presets : []).find((x) => x && x.id === id);
    if (!pr) { box.appendChild(el("div", "mc-empty", T("mcAgentShareNotRunning"))); return box; }
    if (!GP.key_included) box.appendChild(el("div", "mc-gw-note", T("mcAgentShareNoKey")));
    const top = el("div", "mc-gw-agent-head");
    top.appendChild(pill(pr.protocol === "anthropic" ? T("mcAgentProtoAnthropic") : T("mcAgentProtoOpenAI"), pr.protocol === "anthropic" ? "info" : "muted"));
    const copy = btn(T("mcGwAgentCopy"), "mc-btn mc-gw-agent-copy", function () { copyAgentSnippet(pr.snippet, copy); });
    copy.disabled = gwBusy;
    top.appendChild(copy);
    box.appendChild(top);
    box.appendChild(el("pre", "mc-gw-agent-snippet", String(pr.snippet || "")));
    box.appendChild(el("div", "mc-gw-note", T("mcAgentShareNote")));
    return box;
  }

  function agentRow(a) {
    const id = a.id || "";
    const installed = a.status === "ready";
    const row = el("div", "mc-agent-row");
    row.dataset.agent = id;
    row.dataset.state = a.status || "";
    row.dataset.installed = installed ? "on" : "off";
    row.appendChild(iconCircle("code", "mc-agent-ic"));

    const main = el("div", "mc-agent-main");
    const nameLine = el("div", "mc-agent-name-line");
    nameLine.appendChild(el("span", "mc-agent-name", T(LA_NAME[id] || "laTitle")));
    const stateTxt = installed
      ? (a.version ? T("laVersion", { v: a.version }) : T("laReady"))
      : T(LA_STATE[a.status] || "laNotFound");
    nameLine.appendChild(pill(stateTxt, LA_TONE[a.status] || "muted"));
    main.appendChild(nameLine);
    if (id === "workbuddy") {
      /* 第 298 轮：只读展示 WorkBuddy 内置模型，不再把 BitBot 模型写进 WorkBuddy。 */
      row.dataset.wb = "builtin";
      const acc = WBACC;
      const models = acc && Array.isArray(acc.models) ? acc.models : [];
      let meta = T("mcWbLoading");
      if (acc) {
        if (!acc.ok || !acc.installed) meta = T("mcWbNotInstalled");
        else if (models.length) meta = T("mcWbBuiltinMeta", { n: models.length });
        else meta = T("mcWbNotLoggedIn");
      }
      main.appendChild(el("div", "mc-agent-meta mc-agent-wb-meta", installed ? meta : T("mcAgentNotInstalled")));
      row.appendChild(main);
      if (installed && acc && acc.ok && acc.installed) {
        const ctl = el("div", "mc-agent-ctl mc-agent-wb-ctl");
        if (models.length) {
          const view = btn(T("mcWbViewBuiltin"), "mc-btn mc-agent-wb-view", function () { switchTab("usage"); });
          ctl.appendChild(view);
          row.appendChild(ctl);
        }
        row.appendChild(el("div", "mc-gw-note mc-agent-wb-note", T("mcWbReadOnlyNote")));
      }
      return row;
    }
    const curModel = (AR && AR[id]) || "default";
    main.appendChild(el("div", "mc-agent-meta", installed ? T("mcAgentRouteLine", { m: modelLabel(curModel) }) : T("mcAgentNotInstalled")));
    row.appendChild(main);

    if (installed) {
      const ctl = el("div", "mc-agent-ctl");
      const select = el("select", "mc-agent-model mc-select");
      select.setAttribute("aria-label", T("mcAgentModelAria") + " · " + T(LA_NAME[id] || "laTitle"));
      select.addEventListener("change", function () { setAgentModel(id, select.value); });
      fillAgentModels(select, id);
      ctl.appendChild(select);
      const open = Boolean(S.openAgent[id]);
      const more = btn(T(open ? "mcAgentSnippetHide" : "mcAgentSnippetShow"), "mc-btn mc-agent-more", function () {
        S.openAgent[id] = !S.openAgent[id];
        if (S.openAgent[id] && !GP) loadAgentPresets();
        paintLocalAgents();
      });
      more.setAttribute("aria-expanded", open ? "true" : "false");
      ctl.appendChild(more);
      row.appendChild(ctl);
      if (open) row.appendChild(agentSnippetBlock(id));
    }
    return row;
  }

  function paintLocalAgents() {
    const body = document.querySelector("#model-body .mc-agents-body");
    if (!body) return;
    body.innerHTML = "";
    if (!LA) { body.appendChild(el("div", "mc-empty", T("laScanning"))); return; }
    if (!LA.ok) { body.appendChild(el("div", "mc-empty", T("laError"))); return; }
    if (!LA.agents.length) { body.appendChild(el("div", "mc-empty", T("laNotFound"))); return; }
    for (const a of LA.agents) body.appendChild(agentRow(a));
  }

  /* 给「选用」页的 Agents 段落填内容（rescan + 列表 + 说明）。 */
  function paintAgentShare() {
    const slot = document.querySelector("#model-body .mc-agents-slot");
    if (!slot) return;
    slot.innerHTML = "";
    const head = el("div", "mc-subhead");
    const box = el("div", "mc-subhead-titles");
    box.appendChild(el("div", "mc-sec-title", T("mcAgentShareTitle")));
    box.appendChild(el("div", "mc-sec-sub", T("mcAgentShareSub")));
    head.appendChild(box);
    const rescan = iconBtn("refresh", T("laRefresh"), function () { loadLocalAgents(); }, "mc-agents-scan");
    head.appendChild(rescan);
    slot.appendChild(head);
    slot.appendChild(buildLocalAgents());
    paintLocalAgents();
    if (!GW || !GW.running) slot.appendChild(el("div", "mc-note", T("mcAgentShareNotRunning")));
    slot.appendChild(el("div", "mc-gw-note", T("laNote")));
  }

  function buildAgentsCard() {
    const card = el("section", "mc-card mc-agents");
    card.appendChild(el("div", "mc-agents-slot"));
    return card;
  }

  /* ======================================================================
   * 页签 2：供应商 —— 模型从哪来
   * ==================================================================== */

  function providerHost(p) {
    try {
      return String(p.base_url || "").replace(/^https?:\/\//, "").replace(/\/v1\/?$/, "").replace(/\/+$/, "");
    } catch (_) {
      return "";
    }
  }

  async function fetchProvModels(p, force) {
    if (C && typeof C.loadModels === "function") {
      const r = await Promise.resolve(C.loadModels(p, force)).catch(() => null);
      if (r) {
        return {
          models: Array.isArray(r.models) ? r.models : [],
          source: r.source || "catalog",
          residual: r.residual || "",
          at: r.at || Date.now(),
        };
      }
    }
    try {
      const r = await window.bitbot.llmModels(p.id, { force: Boolean(force) });
      const ids = ((r && r.models) || []).map(function (m) { return m && (m.id || m); }).filter(Boolean);
      return { models: ids, source: (r && r.source) || "catalog", residual: (r && r.residual) || "", at: Date.now() };
    } catch (e) {
      return { models: [], source: "catalog", residual: String((e && e.message) || e), at: Date.now() };
    }
  }

  async function loadProvModels(id, force) {
    const pid = String(id || "");
    if (!pid || inflight.pm[pid]) return;
    const p = providerById(pid) || { id: pid, label: pid };
    inflight.pm[pid] = true;
    paint();
    const r = await fetchProvModels(p, force);
    inflight.pm[pid] = false;
    PROVM[pid] = r;
    if (force) {
      S.provNote[pid] = r.residual
        ? { text: T("mcProvRefreshFail", { e: String(r.residual).slice(0, 120) }), kind: "err" }
        : { text: T("mcProvRefreshed", { src: sourceLabel(r.source) }), kind: "ok" };
      if (C && typeof C.refresh === "function") { try { await C.refresh(); } catch (_) { /* 目录刷新失败不打断 */ } }
    } else if (r.residual) {
      S.provNote[pid] = { text: T("mcProvRefreshFail", { e: String(r.residual).slice(0, 120) }), kind: "err" };
    }
    paint();
  }

  async function saveProviderKey(p) {
    const id = String(p.id || "");
    const v = String(S.provDraft[id] || "").trim();
    if (v) {
      const bad = secretInputProblem(v);
      if (bad) {
        S.provNote[id] = { text: bad, kind: "err" };
        paint();
        return;
      }
    }
    if (!v) {
      S.provNote[id] = { text: T("modelNoKeyYet"), kind: "warn" };
      paint();
      const inp = document.querySelector('#model-body [data-fk="prov-key-' + id.replace(/"/g, "") + '"]');
      if (inp && typeof inp.focus === "function") inp.focus();
      return;
    }
    if (S.provBusy[id]) return;
    S.provBusy[id] = true;
    S.provNote[id] = { text: T("modelSaving"), kind: "info" };
    paint();
    try {
      const r = await window.bitbot.secrets.set({ [p.key_env || "BITBOT_LLM_API_KEY"]: v });
      if (r && r.ok) {
        S.provDraft[id] = "";
        S.provNote[id] = { text: T("modelSaved"), kind: "ok" };
        PROVM[id] = null;
        if (C && typeof C.refresh === "function") { try { await C.refresh(); } catch (_) { /* ignore */ } }
        S.provBusy[id] = false;
        await loadProvModels(id, true);
        return;
      }
      const err = String((r && r.error) || "").slice(0, 80);
      S.provNote[id] = { text: T("modelSaveFail") + (err ? "：" + err : ""), kind: "err" };
    } catch (e) {
      S.provNote[id] = { text: T("modelSaveFail"), kind: "err" };
    }
    S.provBusy[id] = false;
    paint();
  }

  async function clearProviderKey(p) {
    const id = String(p.id || "");
    if (S.provBusy[id]) return;
    S.provBusy[id] = true;
    paint();
    try {
      const r = await window.bitbot.secrets.remove(p.key_env || "BITBOT_LLM_API_KEY");
      if (r && r.ok) {
        S.provNote[id] = { text: T("modelCleared"), kind: "ok" };
        PROVM[id] = null;
        if (C && typeof C.refresh === "function") { try { await C.refresh(); } catch (_) { /* ignore */ } }
      } else {
        S.provNote[id] = { text: T("modelClearFail"), kind: "err" };
      }
    } catch (_) {
      S.provNote[id] = { text: T("modelClearFail"), kind: "err" };
    }
    S.provBusy[id] = false;
    paint();
  }

  function isWbLocked(p) {
    return Boolean(p && p.auth_mode === "workbuddy_account" && !p.key_configured);
  }

  function providerBody(p, decl) {
    const id = String(p.id || "");
    const box = el("div", "mc-prov-body");
    const wbLocked = isWbLocked(p);

    /* --- 模型（声明清单 + 展开时拉的实时清单；WorkBuddy 未登录先不刷清单，避免噪音报错） --- */
    if (!wbLocked) {
    const pm = PROVM[id];
    const models = pm && Array.isArray(pm.models) && pm.models.length ? pm.models : decl;
    const src = pm ? pm.source : "catalog";
    const mhead = el("div", "mc-prov-subhead");
    mhead.appendChild(el("span", "mc-prov-subtitle", T("mcProvModelsTitle")));
    mhead.appendChild(pill(sourceLabel(src), src === "live" ? "ok" : src === "cache" ? "info" : "muted"));
    const rf = iconBtn("refresh", T("modelRefresh"), function () { loadProvModels(id, true); }, "mc-prov-refresh");
    rf.disabled = Boolean(inflight.pm[id]);
    mhead.appendChild(rf);
    box.appendChild(mhead);

    if (models.length) {
      const chips = el("div", "mc-prov-chips");
      for (const mid of models) {
        const cur = Boolean(p.active) && String(p.model || "") === String(mid);
        const chip = el("button", "mc-chip" + (cur ? " is-on" : ""));
        chip.type = "button";
        chip.dataset.model = mid;
        chip.title = T("modelSetCurrent") + " · " + mid;
        chip.appendChild(el("span", "mc-chip-name", mid));
        if (cur) {
          const ck = el("span", "mc-chip-check");
          ck.innerHTML = icon("check", 13);
          ck.setAttribute("aria-hidden", "true");
          chip.appendChild(ck);
        }
        chip.addEventListener("click", function () { chooseModel(id, mid); });
        chips.appendChild(chip);
      }
      box.appendChild(chips);
    } else {
      box.appendChild(el("div", "mc-empty", T("modelNoModels")));
    }

    const host = providerHost(p);
    if (host) box.appendChild(el("code", "mc-prov-url", host));
    }

    /* --- 密钥 / 账号授权 --- */
    const keyBox = el("div", "mc-prov-key");
    if (p.auth_mode === "workbuddy_account") {
      keyBox.appendChild(el("div", "mc-prov-note", T("mcProvWorkbuddyNote")));
      if (p.key_configured) {
        const acc = WBCLOUD && WBCLOUD.account ? String(WBCLOUD.account) : "";
        if (acc) keyBox.appendChild(el("div", "mc-prov-note", T("mcWbSignedInAs", { account: acc })));
        const outBtn = btn(T("mcWbLogout"), "mc-btn mc-btn-quiet mc-wb-logout", function () { signOutWorkbuddy(id); });
        outBtn.disabled = Boolean(S.provBusy[id]);
        keyBox.appendChild(outBtn);
      } else {
        const inBtn = btn(T("mcWbLogin"), "mc-btn mc-btn-primary mc-wb-login", function () { startWorkbuddyLogin(id); });
        inBtn.disabled = Boolean(wbAuthBusy);
        keyBox.appendChild(inBtn);
        keyBox.appendChild(el("div", "mc-prov-note", T("mcWbLoginHint")));
      }
    } else if (!p.key_configured) {
      const input = el("input", "mc-input mc-prov-key-in");
      input.type = "password";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = T("modelKeyPh");
      input.setAttribute("data-fk", "prov-key-" + id);
      input.setAttribute("aria-label", T("modelKeyPh") + " · " + (p.label || id));
      input.value = S.provDraft[id] || "";
      /* 粘贴卫生：归一化带 HTTP 头写法的粘贴，并在栏下当场说清；归一不了又必然
         错的（掩码 / 中文 / 中间空白 / 太短）就红字点名，保存键也按住。 */
      const keyErr = el("div", "mc-note mc-prov-key-note");
      keyErr.hidden = true;
      let seenVal = null;
      let lastNote = "";
      const paintKeyHygiene = function () {
        const raw = input.value;
        const sameValue = seenVal === raw;
        const n = normalizeSecretInput(raw);
        if (n.value !== raw) input.value = n.value;
        const msg = secretInputProblem(n.value);
        const keep = !msg && !n.note && sameValue ? lastNote : (msg || n.note);
        seenVal = input.value;
        lastNote = keep;
        S.provDraft[id] = input.value;
        keyErr.hidden = !keep;
        keyErr.textContent = keep;
        keyErr.dataset.kind = msg ? "err" : "info";
      };
      input.addEventListener("input", paintKeyHygiene);
      input.addEventListener("change", paintKeyHygiene);
      input.addEventListener("paste", function () { setTimeout(paintKeyHygiene, 0); });
      input.addEventListener("keydown", function (ev) {
        if (ev && ev.key === "Enter") {
          paintKeyHygiene();
          saveProviderKey(p);
        }
      });
      keyBox.appendChild(input);
      keyBox.appendChild(keyErr);
      const save = btn(T("mcProvSaveKey"), "mc-btn mc-btn-primary mc-prov-save", function () { saveProviderKey(p); });
      save.disabled = Boolean(S.provBusy[id]);
      keyBox.appendChild(save);
      keyBox.appendChild(el("div", "mc-prov-note", T("mcProvNoKeyHint")));
    } else {
      const clr = btn(T("mcProvClearKey"), "mc-btn mc-btn-quiet mc-prov-clear", function () { clearProviderKey(p); });
      clr.disabled = Boolean(S.provBusy[id]);
      keyBox.appendChild(clr);
    }
    box.appendChild(keyBox);

    const nt = S.provNote[id];
    if (nt) box.appendChild(noteEl(nt.text, nt.kind));
    return box;
  }

  function providerRow(p) {
    const id = String(p.id || "");
    const open = Boolean(S.openProv[id]);
    const row = el("div", "mc-prov" + (p.active ? " is-current" : ""));
    row.dataset.providerId = id;
    row.dataset.open = open ? "on" : "off";

    const head = el("button", "mc-prov-head");
    head.type = "button";
    head.setAttribute("aria-expanded", open ? "true" : "false");
    head.addEventListener("click", function () {
      S.openProv[id] = !S.openProv[id];
      if (S.openProv[id] && !PROVM[id] && !inflight.pm[id] && !isWbLocked(p)) loadProvModels(id, false);
      paint();
    });
    const mark = el("span", "mc-prov-mark", String(p.label || id || "?").trim().charAt(0).toUpperCase());
    mark.setAttribute("aria-hidden", "true");
    head.appendChild(mark);

    const main = el("span", "mc-prov-main");
    const nameLine = el("span", "mc-prov-name-line");
    nameLine.appendChild(el("span", "mc-prov-name", p.label || id));
    if (p.active) nameLine.appendChild(pill(T("modelCurrentBadge"), "current"));
    if (p.key_configured) nameLine.appendChild(pill(T("modelConnected"), "ok"));
    else if (p.auth_mode === "workbuddy_account") nameLine.appendChild(pill(T("mcProvNeedsAuth"), "warn"));
    else nameLine.appendChild(pill(T("modelUnconfigured"), "muted"));
    main.appendChild(nameLine);

    const decl = Array.isArray(p.models) && p.models.length ? p.models : (p.model ? [p.model] : []);
    const bits = [];
    if (decl.length) bits.push(T("mcProvModelsN", { n: decl.length }));
    const host = providerHost(p);
    if (host) bits.push(host);
    if (p.gateway) bits.push(T("mcProvGatewayTag"));
    main.appendChild(el("span", "mc-prov-meta", bits.join(" · ")));
    head.appendChild(main);

    const chev = el("span", "mc-prov-chev");
    chev.innerHTML = icon("chevron-down", 16);
    chev.setAttribute("aria-hidden", "true");
    head.appendChild(chev);
    row.appendChild(head);

    if (open) row.appendChild(providerBody(p, decl));
    return row;
  }

  function buildProvidersCard() {
    const providers = catalogProviders().filter(Boolean);
    const card = el("section", "mc-card mc-providers");
    const right = el("div", "mc-head-acts");
    right.appendChild(pill(T("mcProviderCount", { n: providers.length }), "count"));
    const addCls = S.addOpen ? "mc-btn mc-prov-add" : "mc-btn mc-btn-primary mc-prov-add";
    const add = btn(T(S.addOpen ? "mcProvAddClose" : "mcProvAdd"), addCls, function () {
      S.addOpen = !S.addOpen;
      if (S.addOpen) {
        if (!LS) loadLocalSources();
        if (!EXP) loadExperimental();
      }
      paint();
    });
    add.setAttribute("aria-expanded", S.addOpen ? "true" : "false");
    right.appendChild(add);
    card.appendChild(secHead(T("mcProvTitle"), T("mcProvSub"), right));
    if (!providers.length) {
      card.appendChild(el("div", "mc-empty", T("modelEmpty")));
      return card;
    }
    /* 第 292 轮：默认只列已配置（或当前在用）的供应商，未配置的收进「更多」，
       避免 6 家空供应商占满首屏；展开态由 S.showUnconfigured 保留。 */
    const ready = providers.filter((p) => p && (p.key_configured || p.active || p.auth_mode === "workbuddy_account"));
    const idle = providers.filter((p) => ready.indexOf(p) < 0);
    const list = el("div", "mc-prov-list");
    for (const p of ready) list.appendChild(providerRow(p));
    card.appendChild(list);
    if (idle.length) {
      const more = btn(T(S.showUnconfigured ? "mcProvLessUnconfigured" : "mcProvMoreUnconfigured", { n: idle.length }), "mc-btn mc-btn-quiet mc-prov-more", function () {
        S.showUnconfigured = !S.showUnconfigured;
        paint();
      });
      more.setAttribute("aria-expanded", S.showUnconfigured ? "true" : "false");
      card.appendChild(more);
      if (S.showUnconfigured) {
        const idleList = el("div", "mc-prov-list mc-prov-list-idle");
        for (const p of idle) idleList.appendChild(providerRow(p));
        card.appendChild(idleList);
      }
    }
    return card;
  }

  /* ---- 添加供应商：本机服务 / 本机账号授权 / 自定义端点 ---- */
  const LS_ICON = { workbuddy: "book", doubao: "sparkles", qwen: "flame", iflow: "link", ollama: "database", magpie: "settings" };
  const LS_NAME = {
    workbuddy: "mcLocalNameWorkbuddy", doubao: "mcLocalNameDoubao", qwen: "mcLocalNameQwen",
    iflow: "mcLocalNameIflow", ollama: "mcLocalNameOllama", magpie: "mcLocalNameMagpie",
  };
  const LS_HINT = {
    workbuddy: "mcLocalHintWorkbuddy", doubao: "mcLocalHintDoubao", qwen: "mcLocalHintQwen",
    iflow: "mcLocalHintIflow", ollama: "mcLocalHintOllama", magpie: "mcLocalHintMagpie",
  };
  const LS_STATE = {
    available: "mcLocalStateAvailable", linked: "mcLocalStateLinked", encrypted: "mcLocalStateEncrypted",
    sandboxed: "mcLocalStateSandboxed", not_logged_in: "mcLocalStateNotLoggedIn", not_found: "mcLocalStateNotFound",
    down: "mcLocalStateDown", checking: "mcLocalStateChecking",
  };
  const LS_TONE = { linked: "ok", available: "info", down: "warn", encrypted: "warn", sandboxed: "warn", not_logged_in: "warn" };

  function localRow(s) {
    const row = el("div", "mc-src mc-local-row");
    row.dataset.source = s.id || "";
    row.dataset.state = s.state || "";
    if (lsBusy) row.classList.add("is-busy");
    const ic = el("span", "mc-ic mc-local-ic");
    ic.setAttribute("aria-hidden", "true");
    ic.innerHTML = icon(LS_ICON[s.id] || "link", 16);
    row.appendChild(ic);

    const main = el("div", "mc-src-main mc-local-main");
    const head = el("div", "mc-src-head");
    head.appendChild(el("span", "mc-src-name", T(LS_NAME[s.id] || "mcLocalTitle")));
    head.appendChild(pill(T(LS_STATE[s.state] || "mcLocalStateNotFound"), LS_TONE[s.state] || "muted"));
    main.appendChild(head);

    const metaBits = [];
    if (s.account) metaBits.push(T("mcLocalAccount", { id: s.account }));
    if (Array.isArray(s.models) && s.models.length) metaBits.push(T("mcLocalModels", { n: s.models.length }));
    /* 第 265 轮：linked 服务模型清单与本机现状有差异时，在元信息里点出新增/下线数量。 */
    if (s.state === "linked" && s.stale) {
      if (Array.isArray(s.stale_added) && s.stale_added.length) metaBits.push(T("mcLocalSyncAdded", { n: s.stale_added.length }));
      if (Array.isArray(s.stale_removed) && s.stale_removed.length) metaBits.push(T("mcLocalSyncRemoved", { n: s.stale_removed.length }));
    }
    if (metaBits.length) main.appendChild(el("div", "mc-src-meta", metaBits.join(" · ")));

    /* 第 264 轮：本地小模型（如 gemma2:2b）只声明 completion —— 如实标出「不支持工具调用」，
       对话里会自动降级为纯聊天，不让用户以为是「模型不行」。 */
    const noTools = Array.isArray(s.no_tools) ? s.no_tools.filter(Boolean) : [];
    if (noTools.length) main.appendChild(el("div", "mc-src-hint mc-local-caps", T("mcLocalNoTools", { list: noTools.join(", ") })));
    main.appendChild(el("div", "mc-src-hint", T(LS_HINT[s.id] || "mcLocalTitle")));
    row.appendChild(main);

    const acts = el("div", "mc-src-acts");
    if (s.state === "linked") {
      if (s.stale) {
        const bSync = btn(T("mcLocalSync"), "mc-btn mc-btn-quiet mc-local-act", function () { mutateLocal("sync", s); });
        bSync.title = T("mcLocalSync");
        acts.appendChild(bSync);
      }
      acts.appendChild(btn(T("mcLocalUnlink"), "mc-btn mc-btn-quiet mc-local-act", function () { mutateLocal("unlink", s); }));
    } else if (s.state === "available") {
      acts.appendChild(btn(T("mcLocalLink"), "mc-btn mc-btn-primary mc-local-act", function () { mutateLocal("link", s); }));
    }
    if (acts.children.length) row.appendChild(acts);
    return row;
  }

  function buildLocalSources() {
    const root = el("div", "mc-local");
    for (const kind of ["service", "credential"]) {
      const grp = el("div", "mc-add-group");
      grp.appendChild(el("div", "mc-add-group-title", T(kind === "service" ? "mcProvGroupService" : "mcProvGroupAccount")));
      const body = el("div", "mc-local-body");
      body.dataset.kind = kind;
      grp.appendChild(body);
      root.appendChild(grp);
    }
    root.appendChild(el("div", "mc-note", T("mcLocalNote")));
    return root;
  }

  function paintLocalSources() {
    const bodies = document.querySelectorAll("#model-body .mc-local-body");
    if (!bodies || !bodies.length) return;
    for (const body of bodies) {
      const kind = body.dataset.kind || "";
      body.innerHTML = "";
      if (!LS) { body.appendChild(el("div", "mc-empty", T("mcLocalScanning"))); continue; }
      if (!LS.ok) { body.appendChild(el("div", "mc-empty", T("mcLocalError"))); continue; }
      const items = (LS.sources || []).filter((s) => (s.kind || "") === kind);
      if (!items.length) { body.appendChild(el("div", "mc-empty", T("mcLocalError"))); continue; }
      const grid = el("div", "mc-src-grid");
      for (const s of items) grid.appendChild(localRow(s));
      body.appendChild(grid);
    }
  }

  async function mutateLocal(op, s) {
    if (lsBusy || !window.bitbot || typeof window.bitbot.llmLocalSources !== "function") return;
    lsBusy = true;
    paintLocalSources();
    const name = T(LS_NAME[s.id] || "mcLocalTitle");
    try {
      const r = await window.bitbot.llmLocalSources({ action: { op: op, source: s.id }, label: name });
      if (r && r.ok) {
        LS = { ok: true, sources: r.sources || [] };
        if (C && typeof C.refresh === "function") {
          try { await C.refresh(); } catch (_) { /* 目录刷新失败不打断 */ }
        }
        await loadRouter();
        if (C && typeof C.status === "function") {
          C.status("local", op === "link" ? T("mcLocalLinkedOk", { name: name }) : op === "sync" ? T("mcLocalSyncOk") : T("mcLocalUnlinkedOk", { name: name }), "ok");
        }
      } else {
        LS = { ok: true, sources: (r && r.sources) || (LS && LS.sources) || [] };
        if (C && typeof C.status === "function") {
          C.status("local", T("mcLocalLinkFail", { e: String((r && (r.error || r.error_code)) || "") }), "err");
        }
      }
    } catch (e) {
      if (C && typeof C.status === "function") C.status("local", T("mcLocalLinkFail", { e: String((e && e.message) || e) }), "err");
    }
    lsBusy = false;
    paint();
  }

  /* ---- 自定义端点（原第 228 轮「个人实验模式」，收进「添加供应商」第三组） ---- */
  function buildExperimental() {
    const card = el("div", "mc-exp mc-exp-card");
    card.appendChild(el("div", "mc-exp-body", T("mcExpLoading")));
    return card;
  }

  async function expCall(payload, okKey, failKey) {
    if (expBusy || !window.bitbot || typeof window.bitbot.llmExperimental !== "function") return null;
    expBusy = true;
    paintExperimental();
    let out = null;
    try {
      const r = await window.bitbot.llmExperimental(payload);
      if (r && r.ok) {
        EXP = r;
        out = r;
        if (C && typeof C.status === "function") C.status("experimental", T(okKey), "ok");
        if (C && typeof C.refresh === "function") {
          try { await C.refresh(); } catch (_) { /* 目录刷新失败不打断 */ }
        }
        await loadRouter();
      } else {
        if (r && Array.isArray(r.imports)) EXP = Object.assign({}, r, { ok: true });
        if (C && typeof C.status === "function") {
          C.status("experimental", T(failKey, { e: String((r && (r.error || r.error_code)) || "") }), "err");
        }
      }
    } catch (e) {
      if (C && typeof C.status === "function") {
        C.status("experimental", T(failKey, { e: String((e && e.message) || e) }), "err");
      }
    }
    expBusy = false;
    await loadExperimental();
    return out;
  }

  function expField(labelKey, placeholderKey, draftKey, type, wide) {
    const wrap = el("div", "mc-exp-field" + (wide ? " is-wide" : ""));
    const lab = el("label", "mc-exp-label", T(labelKey));
    const inp = el("input", "mc-exp-input mc-input");
    inp.type = type || "text";
    inp.placeholder = T(placeholderKey);
    inp.value = S.expDraft[draftKey] || "";
    inp.autocomplete = "off";
    inp.spellcheck = false;
    inp.setAttribute("data-fk", "exp-" + draftKey);
    inp.setAttribute("aria-label", T(labelKey));
    inp.addEventListener("input", function () { S.expDraft[draftKey] = inp.value; });
    wrap.appendChild(lab);
    wrap.appendChild(inp);
    return wrap;
  }

  function expImportRow(it) {
    const row = el("div", "mc-exp-import");
    row.dataset.importId = it.id || "";
    const main = el("div", "mc-exp-import-main");
    main.appendChild(el("div", "mc-exp-import-name", it.label || it.provider_id));
    const meta = [];
    if (it.masked_key) meta.push(it.masked_key);
    if (it.model) meta.push(it.model);
    if (it.base_url) meta.push(it.base_url);
    main.appendChild(el("div", "mc-exp-import-meta", meta.join(" · ")));
    row.appendChild(main);
    const rm = btn(T("mcExpRemove"), "mc-btn mc-btn-quiet mc-gw-act", function () {
      expCall({ action: { op: "remove", id: it.id } }, "mcExpRemoved", "mcExpOpFail");
    });
    rm.disabled = expBusy;
    row.appendChild(rm);
    return row;
  }

  function paintExperimental() {
    const body = document.querySelector("#model-body .mc-exp-body");
    if (!body) return;
    body.innerHTML = "";
    if (!EXP) { body.appendChild(el("div", "mc-empty", T("mcExpLoading"))); return; }
    if (!EXP.ok) {
      body.appendChild(el("div", "mc-empty", T("mcExpOpFail", { e: String(EXP.error || "") })));
      return;
    }

    const titles = el("div", "mc-exp-titles");
    titles.appendChild(el("div", "mc-exp-title", T("mcExpTitle")));
    titles.appendChild(el("div", "mc-exp-sub", T("mcExpSub")));
    body.appendChild(titles);
    body.appendChild(el("div", "mc-exp-warn", T("mcExpRisk")));

    if (!EXP.enabled) {
      body.appendChild(el("div", "mc-exp-hint", T("mcExpDisabledHint")));
      const acts = el("div", "mc-exp-acts");
      const on = btn(T("mcExpEnable"), "mc-btn mc-btn-primary mc-gw-act", function () {
        expCall({ action: { op: "enable", accept_risk: true } }, "mcExpEnableOk", "mcExpOpFail");
      });
      on.disabled = expBusy;
      acts.appendChild(on);
      body.appendChild(acts);
      body.appendChild(el("div", "mc-exp-note", T("mcExpNote")));
      return;
    }

    const acts = el("div", "mc-exp-acts");
    const off = btn(T("mcExpDisable"), "mc-btn mc-btn-quiet mc-gw-act", function () {
      expCall({ action: { op: "disable" } }, "mcExpDisabledOk", "mcExpOpFail");
    });
    off.disabled = expBusy;
    acts.appendChild(off);
    body.appendChild(acts);

    const form = el("div", "mc-exp-form");
    form.appendChild(el("div", "mc-exp-form-title", T("mcExpFormTitle")));
    form.appendChild(expField("mcExpLabel", "mcExpLabelPh", "label", "text", false));
    form.appendChild(expField("mcExpModel", "mcExpModelPh", "model", "text", false));
    form.appendChild(expField("mcExpUrl", "mcExpUrlPh", "base_url", "text", true));
    form.appendChild(expField("mcExpToken", "mcExpTokenPh", "token", "password", true));
    const formActs = el("div", "mc-exp-form-acts");
    const imp = btn(T("mcExpImport"), "mc-btn mc-btn-primary mc-gw-act", function () {
      const payload = {
        action: {
          op: "import",
          label: S.expDraft.label,
          base_url: S.expDraft.base_url,
          model: S.expDraft.model,
          token: S.expDraft.token,
        },
      };
      expCall(payload, "mcExpImportOk", "mcExpImportFail").then(function (r) {
        S.expDraft.token = "";
        if (r && r.ok) S.expDraft.model = "";
        paintExperimental();
      });
    });
    imp.disabled = expBusy;
    formActs.appendChild(imp);
    form.appendChild(formActs);
    body.appendChild(form);

    const head = el("div", "mc-subhead");
    head.appendChild(el("div", "mc-exp-form-title", T("mcExpImportsTitle")));
    body.appendChild(head);
    const imports = Array.isArray(EXP.imports) ? EXP.imports : [];
    if (!imports.length) body.appendChild(el("div", "mc-empty", T("mcExpNoImports")));
    else {
      const list = el("div", "mc-exp-imports");
      for (const it of imports) list.appendChild(expImportRow(it));
      body.appendChild(list);
    }
    body.appendChild(el("div", "mc-exp-note", T("mcExpNote")));
  }

  function buildAddProvider() {
    const card = el("section", "mc-card mc-addprov");
    card.appendChild(secHead(T("mcProvAddTitle")));
    card.appendChild(buildLocalSources());
    const custom = el("div", "mc-add-group mc-add-custom");
    custom.appendChild(buildExperimental());
    card.appendChild(custom);
    paintLocalSources();
    paintExperimental();
    return card;
  }

  /* ======================================================================
   * 页签 3：路由 —— 三档路由组 + 顺序链 + 统一模型池
   * ==================================================================== */

  function profileLabel(pid) {
    if (pid === "default") return T("mcProfileDefault");
    if (pid === "cheap") return T("mcProfileCheap");
    return T("mcProfileQuality");
  }

  async function mutateRouter(action) {
    if (!window.bitbot || typeof window.bitbot.llmRouter !== "function") return;
    try {
      const r = await window.bitbot.llmRouter({ action: action });
      if (r && r.ok) R = r;
    } catch (_) { /* 规则写失败不打断界面；下次刷新重拉 */ }
    await loadRouter();
  }

  /** 已配密钥的供应商才去拉实时清单；目录/缓存清单始终留着，不因断网清空。 */
  async function refreshLiveModels() {
    const usable = poolEntries().filter((e) => e.signed_in && !e.gateway).slice(0, 6);
    if (usable.length && C && typeof C.loadModels === "function") {
      const byProvider = new Map();
      for (const e of usable) {
        const p = providerById(e.provider_id);
        if (p) byProvider.set(p.id, p);
      }
      await Promise.all(Array.from(byProvider.values()).map((p) => Promise.resolve(C.loadModels(p, true)).catch(() => null)));
    }
    if (C && typeof C.status === "function") C.status("routing", T("mcGatewaySaved"), "ok");
    await loadRouter();
  }

  function buildRouteGroups() {
    const wrap = el("div", "mc-groups");
    wrap.setAttribute("role", "tablist");
    wrap.setAttribute("aria-label", T("mcProfileAria"));
    for (const pid of PROFILE_IDS) {
      const on = S.profile === pid;
      const ch = chainEntriesFor(pid);
      const b = el("button", "mc-group" + (on ? " is-on" : ""));
      b.type = "button";
      b.dataset.profile = pid;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", on ? "true" : "false");
      const head = el("span", "mc-group-head");
      head.appendChild(el("span", "mc-group-name", profileLabel(pid)));
      head.appendChild(el("span", "mc-group-count", T("mcGroupMembers", { n: ch.length })));
      b.appendChild(head);
      const preview = ch.length ? (ch[0].model || "") + (ch.length > 1 ? " → +" + (ch.length - 1) : "") : "—";
      b.appendChild(el("span", "mc-group-preview", preview));
      b.appendChild(el("code", "mc-group-id", "profile/" + pid));
      b.addEventListener("click", function () {
        if (S.profile === pid) return;
        S.profile = pid;
        paint();
      });
      wrap.appendChild(b);
    }
    return wrap;
  }

  function rolePill(role) {
    if (role === "primary") return pill(T("mcRolePrimary"), "current");
    if (role === "backup") return pill(T("mcRoleBackup"), "info");
    return pill(T("mcRoleAuto"), "count");
  }

  function buildChainCard() {
    const card = el("section", "mc-card mc-chain-card");
    const right = el("div", "mc-head-acts");
    right.appendChild(pill(T("mcRuleStrategy"), "info"));
    card.appendChild(secHead(profileLabel(S.profile), T("mcCurrentFallback"), right));

    const chain = chainEntriesFor(S.profile);
    const box = el("div", "mc-chain");
    const chainLimit = 4;
    const chainExpanded = Boolean(S.chainExpanded[S.profile]);
    const visibleChain = chainExpanded ? chain : chain.slice(0, chainLimit);
    if (!chain.length) {
      box.appendChild(el("div", "mc-empty", T("mcChainEmpty")));
    } else {
      const rules = ruleKeys();
      visibleChain.forEach(function (e, i) {
        const row = el("div", "mc-chain-row" + (e.role === "primary" ? " is-current" : ""));
        row.dataset.key = e.key || "";
        row.dataset.role = e.role || "";
        row.appendChild(el("span", "mc-chain-order", String(i + 1)));
        const meta = el("div", "mc-row-meta");
        meta.appendChild(el("div", "mc-row-name", e.model));
        meta.appendChild(el("code", "mc-row-id", (e.label || e.provider_id || "") + " · " + (e.key || "")));
        row.appendChild(meta);
        row.appendChild(rolePill(e.role));
        const acts = el("div", "mc-chain-acts");
        if (e.role === "backup") {
          const idx = rules.indexOf(e.key);
          const up = iconBtn("chevron-right", T("mcMoveUp"), function () { mutateRouter({ op: "move", profile: S.profile, key: e.key, dir: "up" }); }, "mc-icon-sm mc-rot-up");
          up.disabled = idx <= 0;
          const down = iconBtn("chevron-right", T("mcMoveDown"), function () { mutateRouter({ op: "move", profile: S.profile, key: e.key, dir: "down" }); }, "mc-icon-sm mc-rot-down");
          down.disabled = idx < 0 || idx >= rules.length - 1;
          const rm = iconBtn("trash", T("mcRemoveRule"), function () { mutateRouter({ op: "remove", profile: S.profile, key: e.key }); }, "mc-icon-sm");
          acts.appendChild(up);
          acts.appendChild(down);
          acts.appendChild(rm);
        }
        row.appendChild(acts);
        box.appendChild(row);
      });
    }
    card.appendChild(box);
    if (chain.length > chainLimit) {
      const more = btn(chainExpanded ? T("mcShowLess") : T("mcShowMoreN", { n: chain.length - chainLimit }), "mc-btn mc-btn-quiet mc-list-more mc-chain-more", function () {
        S.chainExpanded[S.profile] = !chainExpanded;
        paint();
      });
      more.setAttribute("aria-expanded", chainExpanded ? "true" : "false");
      card.appendChild(more);
    }
    return card;
  }

  function buildPoolCard() {
    const card = el("section", "mc-card mc-pool");
    const right = el("div", "mc-head-acts");
    right.appendChild(iconBtn("refresh", T("mcRefreshModels"), function () { refreshLiveModels(); }));
    card.appendChild(secHead(T("mcChainPoolTitle"), T("mcPoolSubtitle"), right));

    const list = el("div", "mc-model-list mc-pool-list");
    const rows = poolEntries();
    const poolLimit = 5;
    const visibleRows = S.poolExpanded ? rows : rows.slice(0, poolLimit);
    if (!rows.length) {
      list.appendChild(el("div", "mc-empty", T("mcPoolEmpty")));
    } else {
      const rules = ruleKeys();
      for (const e of visibleRows) {
        const row = el("div", "mc-model-row mc-pool-row" + (e.current ? " is-current" : ""));
        row.dataset.key = e.key || "";
        const mark = el("span", "mc-row-mark", String(e.model || "M").split(/[/.:-]/).pop().charAt(0).toUpperCase() || "M");
        mark.setAttribute("aria-hidden", "true");
        row.appendChild(mark);
        const meta = el("div", "mc-row-meta");
        meta.appendChild(el("div", "mc-row-name", e.model));
        meta.appendChild(el("code", "mc-row-id", (e.label || e.provider_id || "") + " · " + (e.key || "")));
        row.appendChild(meta);

        const tags = el("div", "mc-tags");
        tags.appendChild(pill(sourceLabel(e.source), e.source === "live" ? "ok" : "muted"));
        if (e.current) tags.appendChild(pill(T("modelCurrentBadge"), "current"));
        row.appendChild(tags);

        const acts = el("div", "mc-pool-acts");
        if (e.current) {
          /* 当前模型：只留一份徽章，不重复渲染切换按钮。 */
        } else if (!e.signed_in) {
          const go = btn(T("mcAccountLogin"), "mc-btn mc-pool-login", function () { focusProviderKey(e.provider_id); });
          go.title = T("mcAccountLoginHint");
          acts.appendChild(go);
        } else {
          const set = btn(T("modelSetCurrent"), "mc-btn mc-pool-set", async function () {
            if (C && typeof C.status === "function") C.status(e.provider_id, T("modelSwitchModelOk") + "：" + e.model, "ok");
            if (C && typeof C.switchTo === "function") await C.switchTo({ id: e.provider_id }, e.model);
            await loadRouter();
          });
          acts.appendChild(set);
          if (rules.includes(e.key)) {
            acts.appendChild(btn(T("mcRemoveRule"), "mc-btn mc-btn-quiet mc-pool-rule", function () {
              mutateRouter({ op: "remove", profile: S.profile, key: e.key });
            }));
          } else {
            acts.appendChild(btn(T("mcAddBackup"), "mc-btn mc-btn-quiet mc-pool-rule", function () {
              mutateRouter({ op: "add", profile: S.profile, key: e.key });
            }));
          }
        }
        row.appendChild(acts);
        list.appendChild(row);
      }
    }
    card.appendChild(list);
    if (rows.length > poolLimit) {
      const more = btn(S.poolExpanded ? T("mcShowLess") : T("mcShowMoreN", { n: rows.length - poolLimit }), "mc-btn mc-btn-quiet mc-list-more mc-pool-more", function () {
        S.poolExpanded = !S.poolExpanded;
        paint();
      });
      more.setAttribute("aria-expanded", S.poolExpanded ? "true" : "false");
      card.appendChild(more);
    }
    return card;
  }

  /* ======================================================================
   * 页签 4：网关 —— 本机回环网关 / 出口密钥 / 多账号会话
   * ==================================================================== */
  const GW_STATE = {
    ready: "mcGwStateReady",
    cooldown: "mcGwStateCooldown",
    requires_login: "mcGwStateRequiresLogin",
    requires_official_login: "mcGwStateOfficial",
    disabled: "mcGwStateDisabled",
  };
  const GW_TONE = {
    ready: "ok",
    cooldown: "info",
    requires_login: "warn",
    requires_official_login: "warn",
    disabled: "muted",
  };

  function buildGateway() {
    const root = el("section", "mc-card mc-gateway");
    const acts = el("div", "mc-head-acts");
    acts.appendChild(iconBtn("refresh", T("mcGwRefresh"), function () {
      loadGateway();
      loadAccounts(true);
    }, "mc-gw-refresh"));
    root.appendChild(secHead(T("mcGwTitle"), T("mcGwSub"), acts));
    root.appendChild(el("div", "mc-gw-body", T("mcGwLoading")));
    return root;
  }

  async function gwCall(payload, okKey, failKey) {
    if (gwBusy || !window.bitbot || typeof window.bitbot.llmGateway !== "function") return null;
    gwBusy = true;
    paint();
    let out = null;
    try {
      const r = await window.bitbot.llmGateway(payload);
      if (r && r.ok) {
        GW = r.status && typeof r.status === "object" ? r.status : r;
        if (C && typeof C.status === "function") C.status("gateway", T(okKey), "ok");
        out = r;
      } else if (C && typeof C.status === "function") {
        C.status("gateway", T(failKey, { e: String((r && (r.error || r.error_code)) || "") }), "err");
      }
    } catch (e) {
      if (C && typeof C.status === "function") C.status("gateway", T(failKey, { e: String((e && e.message) || e) }), "err");
    }
    gwBusy = false;
    await loadGateway();
    return out;
  }

  async function resetAccount(id) {
    if (gwBusy || !window.bitbot || typeof window.bitbot.llmAccounts !== "function") return;
    gwBusy = true;
    paint();
    try {
      const r = await window.bitbot.llmAccounts({ action: { op: "reset", id: id } });
      if (r && r.ok) {
        GA = r;
        if (C && typeof C.status === "function") C.status("gateway", T("mcGwResetOk"), "ok");
      } else if (C && typeof C.status === "function") {
        C.status("gateway", T("mcGwOpFail", { e: String((r && (r.error || r.error_code)) || "") }), "err");
      }
    } catch (e) {
      if (C && typeof C.status === "function") C.status("gateway", T("mcGwOpFail", { e: String((e && e.message) || e) }), "err");
    }
    gwBusy = false;
    paint();
  }

  function gwKeyRow(k) {
    const row = el("div", "mc-gw-key");
    row.dataset.keyId = k.id || "";
    row.dataset.revoked = k.revoked_at ? "on" : "off";
    const main = el("div", "mc-gw-key-main");
    main.appendChild(el("div", "mc-gw-row-name", k.label || k.id));
    const meta = [];
    meta.push("****" + String(k.tail || ""));
    if (k.requests) meta.push(T("mcGwRequests", { n: k.requests }));
    if (k.last_used_at) meta.push(T("mcGwLastUsed", { t: hhmm(k.last_used_at) }));
    main.appendChild(el("div", "mc-gw-row-meta", meta.join(" · ")));
    row.appendChild(main);
    if (!k.revoked_at) {
      const b = btn(T("mcGwRevoke"), "mc-btn mc-btn-quiet mc-gw-act", function () {
        gwCall({ action: { op: "revokeKey", id: k.id } }, "mcGwKeyRevoked", "mcGwOpFail");
      });
      b.disabled = gwBusy;
      row.appendChild(b);
    } else {
      row.appendChild(pill(T("mcGwRevoked"), "muted"));
    }
    return row;
  }

  function gwAccountRow(a) {
    const row = el("div", "mc-gw-acct");
    row.dataset.accountId = a.id || "";
    row.dataset.state = a.state || "";
    const mark = el("span", "mc-row-mark", String(a.label || a.provider_id || "?").trim().charAt(0).toUpperCase());
    mark.setAttribute("aria-hidden", "true");
    row.appendChild(mark);
    const main = el("div", "mc-gw-acct-main");
    const head = el("div", "mc-gw-acct-head");
    head.appendChild(el("span", "mc-gw-row-name", a.label || a.provider_id));
    head.appendChild(pill(T(GW_STATE[a.state] || "mcGwStateDisabled"), GW_TONE[a.state] || "muted"));
    main.appendChild(head);
    const meta = [];
    if (a.masked_key) meta.push(a.masked_key);
    if (Array.isArray(a.models) && a.models.length) meta.push(T("mcGwModels", { n: a.models.length }));
    if (a.last_used_at) meta.push(T("mcGwLastUsed", { t: hhmm(a.last_used_at) }));
    if (a.state === "cooldown" && a.cooldown_until) meta.push(T("mcGwCooldownUntil", { t: hhmm(a.cooldown_until) }));
    if (a.last_error_code) meta.push(String(a.last_error_code).slice(0, 40));
    if (meta.length) main.appendChild(el("div", "mc-gw-row-meta", meta.join(" · ")));
    const hintKey = a.state === "ready" ? "mcGwHintReady"
      : a.state === "cooldown" ? "mcGwHintCooldown"
        : a.state === "requires_login" ? "mcGwHintRequiresLogin"
          : a.state === "requires_official_login" ? "mcGwHintOfficial" : "mcGwHintDisabled";
    main.appendChild(el("div", "mc-gw-row-hint", T(hintKey)));
    row.appendChild(main);
    if (a.state === "cooldown" || a.state === "requires_login") {
      const b = btn(T("mcGwReset"), "mc-btn mc-btn-quiet mc-gw-act", function () { resetAccount(a.id); });
      b.disabled = gwBusy;
      row.appendChild(b);
    }
    return row;
  }

  /* 把「本机网关 / 出口密钥 / 多账号会话」三段画进 .mc-gw-body（同一张卡内用 hairline 分段）。 */
  function paintGateway() {
    const body = document.querySelector("#model-body .mc-gw-body");
    if (!body) return;
    body.innerHTML = "";
    if (!GW) { body.appendChild(el("div", "mc-empty", T("mcGwLoading"))); return; }
    if (!GW.ok) {
      body.appendChild(el("div", "mc-empty", T("mcGwOpFail", { e: String(GW.error || "") })));
      return;
    }

    /* 1) 本机网关状态条 */
    const strip = el("div", "mc-gw-strip");
    const st = el("div", "mc-gw-status");
    st.appendChild(pill(GW.running ? T("mcGwRunning") : T("mcGwStopped"), GW.running ? "ok" : "muted"));
    if (GW.running && GW.url) st.appendChild(el("code", "mc-gw-url", GW.url));
    strip.appendChild(st);
    if (GW.stats && Number(GW.stats.requests) > 0) {
      strip.appendChild(el("div", "mc-gw-stats", T("mcGwStats", { n: GW.stats.requests, ok: GW.stats.ok || 0, failed: GW.stats.failed || 0 })));
    }
    const acts = el("div", "mc-gw-hero-acts");
    if (GW.running) {
      const stop = btn(T("mcGwStop"), "mc-btn mc-gw-act", function () {
        gwCall({ action: { op: "stop" } }, "mcGwStoppedOk", "mcGwOpFail");
      });
      stop.disabled = gwBusy;
      acts.appendChild(stop);
    } else {
      const start = btn(T("mcGwStart"), "mc-btn mc-btn-primary mc-gw-act", function () {
        gwCall({ action: { op: "start" } }, "mcGwStartedOk", "mcGwOpFail");
      });
      start.disabled = gwBusy;
      acts.appendChild(start);
    }
    strip.appendChild(acts);
    body.appendChild(strip);
    body.appendChild(el("div", "mc-note", T("mcGwLoopbackNote")));

    /* 2) 出口密钥 */
    const keys = Array.isArray(GW.keys) ? GW.keys : [];
    const keysSec = el("div", "mc-gw-sec mc-gw-key-sec");
    const khead = el("div", "mc-gw-sec-head");
    khead.appendChild(el("div", "mc-gw-sec-title", T("mcGwKeysTitle")));
    khead.appendChild(pill(T("mcGwCount", { n: keys.filter((k) => !k.revoked_at).length }), "count"));
    const add = btn(T("mcGwCreateKey"), "mc-btn mc-gw-addkey", function () {
      gwCall({ action: { op: "createKey", label: T("mcGwDefaultKeyLabel") } }, "mcGwKeyCreated", "mcGwOpFail").then(function (r) {
        if (r && r.key) {
          S.gwNewKey = { id: r.id, key: r.key, label: r.label || "" };
          loadAgentPresets();
          paint();
        }
      });
    });
    add.disabled = gwBusy;
    khead.appendChild(add);
    keysSec.appendChild(khead);

    if (S.gwNewKey && S.gwNewKey.key) {
      const box = el("div", "mc-gw-newkey");
      box.appendChild(el("div", "mc-gw-newkey-title", T("mcGwKeyOnce")));
      const input = el("input", "mc-gw-newkey-val");
      input.type = "text";
      input.readOnly = true;
      input.spellcheck = false;
      input.value = S.gwNewKey.key;
      input.setAttribute("aria-label", T("mcGwKeyOnce"));
      box.appendChild(input);
      const done = btn(T("mcGwKeyOnceDone"), "mc-btn mc-gw-act", function () {
        S.gwNewKey = null;
        loadAgentPresets();
        paint();
      });
      done.disabled = gwBusy;
      box.appendChild(done);
      keysSec.appendChild(box);
    }

    const liveKeys = keys.filter((k) => !k.revoked_at);
    const revokedCount = keys.length - liveKeys.length;
    if (!liveKeys.length) {
      keysSec.appendChild(el("div", "mc-empty", T("mcGwNoKeys")));
    } else {
      const list = el("div", "mc-gw-key-list");
      for (const k of liveKeys) list.appendChild(gwKeyRow(k));
      keysSec.appendChild(list);
    }
    /* 第 292 轮：已吊销的旧密钥不再逐条占位，只留一行数量提示。 */
    if (revokedCount > 0) keysSec.appendChild(el("div", "mc-note mc-gw-hidden", T("mcGwRevokedHidden", { n: revokedCount })));
    keysSec.appendChild(el("div", "mc-note", T("mcGwKeyNote")));

    /* 3) 多账号会话 */
    const accts = (GA && Array.isArray(GA.accounts)) ? GA.accounts : [];
    /* 第 292 轮：多账号会话默认只列可用 / 冷却中的账号；未登录 / 待绑定的收成一行计数。 */
    const liveAccts = accts.filter((a) => a && (a.state === "ready" || a.state === "cooldown"));
    const idleAccts = accts.filter((a) => liveAccts.indexOf(a) < 0);
    const acctSec = el("div", "mc-gw-sec mc-gw-acct-sec");
    const ahead = el("div", "mc-gw-sec-head");
    ahead.appendChild(el("div", "mc-gw-sec-title", T("mcGwAcctTitle")));
    ahead.appendChild(pill(T("mcGwCount", { n: liveAccts.length }), "count"));
    const resync = btn(T("mcGwAcctRefresh"), "mc-btn mc-gw-act mc-gw-acct-refresh", function () { loadAccounts(true); });
    resync.disabled = gwBusy;
    ahead.appendChild(resync);
    acctSec.appendChild(ahead);
    acctSec.appendChild(el("div", "mc-note", T("mcGwAcctSub")));
    if (!liveAccts.length) {
      acctSec.appendChild(el("div", "mc-empty", T("mcGwAcctEmpty")));
    } else {
      const list = el("div", "mc-gw-acct-list");
      for (const a of liveAccts) list.appendChild(gwAccountRow(a));
      acctSec.appendChild(list);
    }
    if (idleAccts.length) acctSec.appendChild(el("div", "mc-note mc-gw-hidden", T("mcGwIdleHidden", { n: idleAccts.length })));
    acctSec.appendChild(el("div", "mc-note", T("mcGwAcctNote")));

    /* 第 297 轮：网关状态作为顶部概览，下面两栏并排（密钥 / 会话），不再纵向拉长。 */
    const grid = el("div", "mc-gw-grid");
    grid.appendChild(keysSec);
    grid.appendChild(acctSec);
    body.appendChild(grid);
  }

  /* ======================================================================
   * 页签 5：用量 —— 账号登录态与额度
   * ==================================================================== */
  function quotaNote(it) {
    const q = (it && it.quota) || { status: "signed_out" };
    if (q.status === "ok") {
      const parts = [];
      if (q.topped_up != null) parts.push(T("mcQuotaToppedUp", { v: money(q.currency, q.topped_up) }));
      if (q.granted != null) parts.push(T("mcQuotaGranted", { v: money(q.currency, q.granted) }));
      if (q.cash != null) parts.push(T("mcQuotaCash", { v: money(q.currency, q.cash) }));
      if (q.voucher != null) parts.push(T("mcQuotaVoucher", { v: money(q.currency, q.voucher) }));
      if (q.credits != null && q.used != null) parts.push(T("mcQuotaUsedOf", { used: money(q.currency, q.used), total: money(q.currency, q.credits) }));
      if (q.available === false) parts.push(T("mcQuotaInsufficient"));
      return parts.join(" · ");
    }
    if (q.status === "error") return T("mcQuotaError", { e: q.error || "?" });
    if (q.status === "unsupported") return T("mcQuotaUnsupported");
    if (q.status === "requires_login") return T("mcAccountRequiresLoginHint");
    return T("mcQuotaNeedLogin");
  }

  function quotaHeadline(it) {
    const q = (it && it.quota) || { status: "signed_out" };
    if (q.status === "ok") return money(q.currency, q.total);
    if (q.status === "requires_login") return T("mcAccountRequiresLogin");
    if (q.status === "signed_out") return T("mcAccountSignedOut");
    return T("mcQuotaUnavailable");
  }

  function heroRow(it) {
    const wrap = el("div", "mc-acct-hero");
    const mark = el("span", "mc-acct-mark", String(it.label || it.provider_id || "?").trim().charAt(0).toUpperCase());
    mark.setAttribute("aria-hidden", "true");
    wrap.appendChild(mark);

    const idbox = el("div", "mc-acct-id");
    idbox.appendChild(el("div", "mc-acct-eyebrow", T("mcAccountCurrent")));
    const nameLine = el("div", "mc-acct-name");
    nameLine.appendChild(document.createTextNode(String(it.label || it.provider_id || "")));
    nameLine.appendChild(pill(it.signed_in ? T("mcAccountSignedIn") : T("mcAccountSignedOut"), it.signed_in ? "ok" : "muted"));
    idbox.appendChild(nameLine);
    idbox.appendChild(el("div", "mc-acct-hint",
      it.signed_in && it.account_hint ? T("mcAccountKeyHint", { v: it.account_hint }) : T("mcAccountSignedOutHint")));
    wrap.appendChild(idbox);

    const q = (it && it.quota) || { status: "signed_out" };
    const qbox = el("div", "mc-quota");
    qbox.appendChild(el("div", "mc-quota-label", T("mcQuotaTitle")));
    const num = el("div", "mc-quota-num", quotaHeadline(it));
    num.dataset.state = q.status !== "ok" ? "muted" : q.available === false ? "warn" : "ok";
    qbox.appendChild(num);
    const note = quotaNote(it);
    if (note) qbox.appendChild(el("div", "mc-quota-sub", note));
    if (q.status === "ok" && q.fetched_at) qbox.appendChild(el("div", "mc-quota-at", T("mcQuotaUpdated", { t: hhmm(q.fetched_at) })));
    wrap.appendChild(qbox);
    return wrap;
  }

  function accountRow(it) {
    const q = (it && it.quota) || { status: "signed_out" };
    const row = el("div", "mc-acct-row");
    row.dataset.signed = it.signed_in ? "on" : "off";
    const dot = el("span", "mc-acct-dot");
    dot.setAttribute("aria-hidden", "true");
    row.appendChild(dot);
    row.appendChild(el("span", "mc-acct-row-name", it.label || it.provider_id));
    row.appendChild(el("span", "mc-acct-row-state", it.signed_in ? T("mcAccountSignedIn") : T("mcAccountSignedOut")));
    const mini = q.status === "ok" ? money(q.currency, q.total)
      : q.status === "error" || q.status === "unsupported" ? T("mcQuotaUnavailable") : "—";
    const miniEl = el("span", "mc-acct-row-quota", mini);
    miniEl.title = quotaNote(it);
    row.appendChild(miniEl);
    if (!it.signed_in && q.status !== "requires_login") {
      const go = btn(T("mcAccountLogin"), "mc-btn mc-acct-login", function () { focusProviderKey(it.provider_id); });
      go.title = T("mcAccountLoginHint");
      row.appendChild(go);
    }
    return row;
  }

  function paintAccount() {
    const body = document.querySelector("#model-body .mc-account-body");
    if (!body) return;
    body.innerHTML = "";
    if (qBusy && !Q) {
      body.appendChild(el("div", "mc-account-loading", T("mcAccountRefreshing")));
      return;
    }
    const items = (Q && Array.isArray(Q.items) && Q.items) || [];
    if (!items.length) {
      body.appendChild(el("div", "mc-empty", qErr ? T("mcQuotaError", { e: qErr }) : T("mcAccountEmpty")));
      return;
    }
    const cat = (C && C.catalog) || {};
    const activeId = String((cat.active && cat.active.provider_id) || "");
    const cur = items.find((i) => i.provider_id === activeId) || items.find((i) => i.signed_in) || items[0];
    body.appendChild(heroRow(cur));
    if (qErr) body.appendChild(noteEl(T("mcQuotaError", { e: qErr }), "err"));
    body.appendChild(el("div", "mc-acct-list-title", T("mcAccountAll")));
    const list = el("div", "mc-acct-list");
    for (const it of items) list.appendChild(accountRow(it));
    body.appendChild(list);
  }

  async function refreshQuota() {
    if (qBusy) return;
    qBusy = true;
    qErr = "";
    paint();
    if (C && typeof C.status === "function") C.status("usage", T("mcAccountRefreshing"), "info");
    try {
      if (!window.bitbot || typeof window.bitbot.llmQuota !== "function") {
        Q = { ok: false, items: [] };
        qErr = "host_too_old";
      } else {
        const r = await window.bitbot.llmQuota();
        Q = r && r.ok ? r : { ok: false, items: (r && Array.isArray(r.items) && r.items) || [], error: (r && r.error) || "" };
        if (!Q.ok) qErr = String(Q.error || "");
      }
    } catch (e) {
      Q = { ok: false, items: [] };
      qErr = String((e && e.message) || e);
    }
    qAt = Date.now();
    qBusy = false;
    paint();
    if (C && typeof C.status === "function") C.status("usage", qErr ? T("mcAccountRefreshFail") : T("mcAccountRefreshed"), qErr ? "err" : "ok");
  }

  function buildUsageCard() {
    const card = el("section", "mc-card mc-account");
    const acts = el("div", "mc-head-acts");
    const refresh = btn(T("mcAccountRefresh"), "mc-btn mc-account-refresh", function () { refreshQuota(); });
    refresh.disabled = qBusy;
    acts.appendChild(refresh);
    card.appendChild(secHead(T("mcAccountTitle"), T("mcAccountSubtitle"), acts));
    card.appendChild(el("div", "mc-account-body"));
    card.appendChild(el("div", "mc-note", T("mcAccountWorkbuddyNote")));
    return card;
  }

  /* 第 292 轮：用量页的 WorkBuddy 区块 —— 读本机 WorkBuddy 登录态 + 缓存的模型清单
     （含每个模型的积分倍率）；剩余积分不落本机也不解密凭据，只如实指出到客户端查看。 */
  function wbDay(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return "";
    const d = new Date(n);
    const p = (x) => (x < 10 ? "0" + x : String(x));
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function buildWorkbuddyUsageCard() {
    const card = el("section", "mc-card mc-wb-usage");
    card.appendChild(secHead(T("mcWbUsageTitle"), T("mcWbUsageSub"), null));
    card.appendChild(el("div", "mc-wb-body"));
    return card;
  }

  function paintWorkbuddyUsage() {
    const body = document.querySelector("#model-body .mc-wb-body");
    if (!body) return;
    body.innerHTML = "";
    if (!WBACC) { body.appendChild(el("div", "mc-empty", T("mcAccountRefreshing"))); return; }
    if (!WBACC.ok) { body.appendChild(el("div", "mc-empty", T("mcWbNotInstalled"))); return; }
    if (!WBACC.installed) { body.appendChild(el("div", "mc-empty", T("mcWbNotInstalled"))); return; }
    const logged = Boolean(WBACC.logged_in);
    const acct = WBACC.account && typeof WBACC.account === "object" ? WBACC.account : null;
    const wrap = el("div", "mc-acct-hero mc-wb-hero");
    const mark = el("span", "mc-acct-mark", "W");
    mark.setAttribute("aria-hidden", "true");
    wrap.appendChild(mark);
    const idbox = el("div", "mc-acct-id");
    idbox.appendChild(el("div", "mc-acct-eyebrow", "WorkBuddy"));
    const nameLine = el("div", "mc-acct-name");
    nameLine.appendChild(document.createTextNode(T("mcWbAccountName")));
    nameLine.appendChild(pill(logged ? T("mcAccountSignedIn") : T("mcAccountSignedOut"), logged ? "ok" : "muted"));
    idbox.appendChild(nameLine);
    const hintBits = [];
    if (logged && acct) {
      if (acct.nickname) hintBits.push(String(acct.nickname));
      if (acct.uid_tail) hintBits.push(T("mcWbUidTail", { id: acct.uid_tail }));
      if (acct.expires_at) hintBits.push(T("mcWbExpiresAt", { d: wbDay(acct.expires_at) }));
    }
    idbox.appendChild(el("div", "mc-acct-hint", hintBits.length ? hintBits.join(" · ") : T("mcWbNotLoggedIn")));
    wrap.appendChild(idbox);
    const qbox = el("div", "mc-quota");
    qbox.appendChild(el("div", "mc-quota-label", T("mcWbQuotaTitle")));
    const num = el("div", "mc-quota-num", T("mcWbQuotaClient"));
    num.dataset.state = "muted";
    qbox.appendChild(num);
    if (WBACC.quota && WBACC.quota.status === "local_only") qbox.appendChild(el("div", "mc-quota-sub", T("mcWbQuotaClientHint")));
    wrap.appendChild(qbox);
    body.appendChild(wrap);

    const models = Array.isArray(WBACC.models) ? WBACC.models : [];
    if (models.length) {
      const list = el("div", "mc-wb-models");
      const head = el("div", "mc-wb-models-head");
      head.appendChild(el("div", "mc-acct-list-title", T("mcWbModelsN", { n: models.length })));
      if (models.length > 6) {
        const more = btn(S.wbModelsOpen ? T("mcShowLess") : T("mcWbShowAll", { n: models.length }), "mc-btn mc-btn-quiet mc-wb-more", function () {
          S.wbModelsOpen = !S.wbModelsOpen;
          paint();
        });
        more.setAttribute("aria-expanded", S.wbModelsOpen ? "true" : "false");
        head.appendChild(more);
      }
      list.appendChild(head);
      if (S.wbModelsOpen) {
        const grid = el("div", "mc-wb-model-list");
        for (const m of models) {
          const row = el("div", "mc-wb-model-row");
          row.appendChild(el("span", "mc-wb-model-name", String(m.name || m.id || "")));
          if (m.credits) row.appendChild(el("span", "mc-wb-model-meta", String(m.credits)));
          grid.appendChild(row);
        }
        list.appendChild(grid);
      } else {
        const chips = el("div", "mc-tags mc-wb-chips");
        const shown = models.slice(0, 6);
        for (const m of shown) {
          const label = String(m.name || m.id || "") + (m.credits ? " · " + String(m.credits) : "");
          chips.appendChild(pill(label, "muted"));
        }
        if (models.length > shown.length) chips.appendChild(pill("+" + (models.length - shown.length), "count"));
        list.appendChild(chips);
      }
      body.appendChild(list);
    }
    body.appendChild(el("div", "mc-note", logged ? T("mcWbLocalOnly") : T("mcWbNotLoggedIn")));
  }

  /* ======================================================================
   * 壳：页签条 / 整块重画 / 渲染入口
   * ==================================================================== */
  function buildTabbar() {
    const bar = el("div", "mc-tabbar");
    const tabs = el("div", "mc-tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", T("mcTabsAria"));
    for (const id of TABS) {
      const b = el("button", "mc-tab" + (id === TAB ? " is-on" : ""), T(TAB_KEY[id]));
      b.type = "button";
      b.dataset.tab = id;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", id === TAB ? "true" : "false");
      b.addEventListener("click", function () { switchTab(id); });
      tabs.appendChild(b);
    }
    bar.appendChild(tabs);
    const acts = el("div", "mc-tab-acts");
    acts.appendChild(iconBtn("refresh", T("mcRefreshAll"), function () { refreshAll(); }));
    bar.appendChild(acts);
    return bar;
  }

  function updateTabs() {
    const tabs = document.querySelectorAll("#model-body .mc-tab");
    for (const b of tabs) {
      const on = (b.dataset && b.dataset.tab) === TAB;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    }
  }

  function switchTab(id) {
    if (TABS.indexOf(id) < 0 || id === TAB) return;
    TAB = id;
    updateTabs();
    paint();
    loadTab(TAB);
  }

  function loadTab(tab) {
    if (tab === "models") {
      loadGateway();
      loadLocalAgents();
      if (!WBACC && !inflight.wba) loadWorkbuddyAccount();
      loadAgentRoutes();
      loadRouter();
      loadSampling(false);
    } else if (tab === "providers") {
      if (!WBCLOUD) loadWorkbuddyCloudAuth();
      if (S.addOpen) {
        if (!LS) loadLocalSources();
        if (!EXP) loadExperimental();
      }
      /* 已展开的行（例如从「选用」/「用量」页跳过来聚焦密钥）补拉一次实时清单。 */
      for (const p of catalogProviders()) {
        const id = String(p.id || "");
        if (S.openProv[id] && !PROVM[id] && !inflight.pm[id] && !isWbLocked(p)) loadProvModels(id, false);
      }
    } else if (tab === "routing") {
      loadRouter();
    } else if (tab === "gateway") {
      loadGateway();
      loadAccounts(false);
    } else if (tab === "usage") {
      if (!WBACC && !inflight.wba) loadWorkbuddyAccount();
      if (qBusy) return;
      if (!Q || Date.now() - qAt > 20000) refreshQuota();
    }
  }

  function refreshAll() {
    PROVM = {};
    R = null;
    LS = null;
    EXP = null;
    LA = null;
    GW = null;
    GA = null;
    WBACC = null;
    WBCLOUD = null;
    S.wbModelsOpen = false;
    Q = null;
    qAt = 0;
    SM.loaded = false;
    loadSampling(true);
    if (C && typeof C.refresh === "function") {
      try { Promise.resolve(C.refresh()).then(function () { loadTab(TAB); paint(); }, function () { loadTab(TAB); paint(); }); } catch (_) { /* ignore */ }
    } else {
      loadTab(TAB);
    }
    paint();
  }

  /* 池子里「登录」在当前页签找不到密钥行时：切到「供应商」页、展开该家并滚动聚焦密钥框。 */
  function focusProviderKey(providerId) {
    const id = String(providerId || "").replace(/"/g, "");
    if (!id) return;
    const p = providerById(id);
    const pid = (p && p.id) || id;
    S.openProv[pid] = true;
    /* 第 292 轮：未配置供应商默认收在「更多」里，聚焦密钥框前自动展开，否则找不到行。 */
    if (p && !(p.key_configured || p.active || p.auth_mode === "workbuddy_account")) S.showUnconfigured = true;
    S.addOpen = false;
    S.pickerOpen = false;
    S.pickerQ = "";
    const was = TAB;
    TAB = "providers";
    if (was !== "providers") updateTabs();
    paint();
    if (!PROVM[pid] && !inflight.pm[pid] && !isWbLocked(p)) loadProvModels(pid, false);
    const row = document.querySelector('#model-body .mc-prov[data-provider-id="' + pid.replace(/"/g, "") + '"]');
    if (!row) return;
    if (typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "center", behavior: "smooth" });
    const input = row.querySelector(".mc-prov-key-in");
    if (input && typeof input.focus === "function") input.focus();
    else {
      const login = row.querySelector(".mc-wb-login");
      if (login && typeof login.focus === "function") login.focus();
    }
  }

  function buildPane(pane) {
    if (TAB === "models") {
      pane.appendChild(buildChatHero());
      pane.appendChild(buildSamplingCard());
      if (S.pickerOpen) pane.appendChild(buildPicker());
      pane.appendChild(buildAgentsCard());
      paintAgentShare();
      pane.appendChild(el("div", "mc-note", T("mcChatRouteHint")));
    } else if (TAB === "providers") {
      pane.appendChild(buildProvidersCard());
      if (S.addOpen) {
        pane.appendChild(buildAddProvider());
        /* 追加进文档后再填一次：追加之前 querySelector 找不到本机源 / 实验模式的容器。 */
        paintLocalSources();
        paintExperimental();
      }
    } else if (TAB === "routing") {
      pane.appendChild(buildRouteGroups());
      pane.appendChild(buildChainCard());
      pane.appendChild(buildPoolCard());
    } else if (TAB === "gateway") {
      pane.appendChild(buildGateway());
      paintGateway();
    } else if (TAB === "usage") {
      pane.appendChild(buildUsageCard());
      pane.appendChild(buildWorkbuddyUsageCard());
      paintAccount();
      paintWorkbuddyUsage();
    }
  }

  /* 按当前页签从状态整块重画；保留输入焦点与滚动位置（data-fk）。 */
  function paint() {
    if (!PANE) return;
    const host = HOST || document.getElementById("model-body");
    const ae = document.activeElement;
    const fk = ae && typeof ae.getAttribute === "function" ? ae.getAttribute("data-fk") : "";
    let sel = null;
    if (fk) {
      try { if (typeof ae.selectionStart === "number") sel = [ae.selectionStart, ae.selectionEnd]; } catch (_) { /* ignore */ }
    }
    const scroll = host && typeof host.scrollTop === "number" ? host.scrollTop : 0;
    PANE.dataset.tab = TAB;
    PANE.innerHTML = "";
    buildPane(PANE);
    if (host && typeof host.scrollTop === "number") host.scrollTop = scroll;
    if (fk) {
      const n = PANE.querySelector('[data-fk="' + fk.replace(/"/g, "") + '"]');
      if (n && typeof n.focus === "function") {
        n.focus();
        if (sel && typeof n.setSelectionRange === "function") {
          try { n.setSelectionRange(sel[0], sel[1]); } catch (_) { /* ignore */ }
        }
      }
    }
  }

  function render(ctx) {
    C = ctx || C;
    const host = document.getElementById("model-body");
    if (!host) return;
    HOST = host;
    host.innerHTML = "";
    host.className = "mc-root";
    host.appendChild(buildTabbar());
    PANE = el("div", "mc-pane");
    PANE.dataset.tab = TAB;
    host.appendChild(PANE);
    paint();
    loadTab(TAB);
  }

  window.__bbModelCenter = {
    render: render,
    getTab: function () { return TAB; },
  };
})();