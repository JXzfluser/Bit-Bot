/* features/model_center.js — 模型中心（Magpie 式：账号池 → 统一模型池 → 有序优先规则）。
 *
 * 第 214 轮：把 WorkBuddy / 豆包 / 千问等账号下的模型汇到一个统一池子；
 * 用户可以「设为当前」，也可以把模型加进某一档位（默认 / 省钱 / 高质量）的
 * 备用顺序；回退链 = 当前主选 → 规则内已登录模型（按顺序）→ 其余已登录模型兜底。
 * 跨家回退的执行仍在 Host FFI（llmFallbackConfigs），本模块只持久化用户的优先意图。
 *
 * 第 257 轮：从 8 张平铺卡收敛成 3 个页签（接入 / 选用 / Agent）——
 *   接入：账号与额度（含「当前使用」+ 测试当前模型）/ 模型与凭证 / 本机已登录账号（折叠）/ 实验功能（折叠）
 *   选用：模型池与优先规则（三档优先链）
 *   Agent（第 258 轮，Magpie 式）：一行网关状态 + 每个本机 Coding Agent 一行（状态 / 模型下拉 / 接入片段）；
 *         网关密钥与账号会话收进折叠区，不再整屏铺开
 * 「当前使用」不再单独占卡（与账号额度读的是同一个当前）；「本地 Coding Agent 外援引擎」
 * 不再单独占卡（与 Agent 页讲的是同一批 CLI）。
 * 只经 window.__bbModelCenter 与 app_main.js 通信，不直接碰内部闭包。
 */
(function () {
  "use strict";

  let C = null;
  let renderSeq = 0;
  let R = null;            // llmRouter 回显：{ routing, pool, profiles, active }
  let profile = "default";
  let tab = "connect";     // 页签：connect 接入 / use 选用 / share 共享
  const TABS = ["connect", "use", "agents"];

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

  function btn(text, cls, fn) {
    const b = el("button", "mc-btn " + (cls || ""), text);
    b.type = "button";
    if (typeof fn === "function") b.addEventListener("click", fn);
    return b;
  }

  function pill(text, kind) {
    const p = el("span", "mc-pill", text);
    if (kind) p.dataset.kind = kind;
    return p;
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

  /* ===== 模型池 / 规则数据 ============================================== */

  async function loadRouter(seq) {
    if (!window.bitbot || typeof window.bitbot.llmRouter !== "function") {
      R = null;
      repaintPool();
      return;
    }
    try {
      const r = await window.bitbot.llmRouter();
      if (seq !== renderSeq) return;
      R = r && r.ok ? r : null;
      repaintPool();
    } catch (_) {
      R = null;
      repaintPool();
    }
  }

  async function mutateRouter(action) {
    if (!window.bitbot || typeof window.bitbot.llmRouter !== "function") return;
    try {
      const r = await window.bitbot.llmRouter({ action: action });
      if (r && r.ok) R = r;
      /* 规则落盘后整包重拉一次：界面链与路由文件保持一致，不沿用旧 R。 */
      await loadRouter(renderSeq);
    } catch (_) { /* 规则写失败不打断界面；下次刷新重拉 */ }
  }

  function poolEntries() {
    if (R && Array.isArray(R.pool) && R.pool.length) return R.pool;
    /* 老版本 Host 没有 llmRouter 通道：用目录声明就地兜底，不编造清单。 */
    const cat = (C && C.catalog) || {};
    const a = cat.active || {};
    const out = [];
    const seen = new Set();
    for (const p of (cat.providers || [])) {
      if (!p || !p.id) continue;
      const ids = Array.isArray(p.models) && p.models.length ? p.models : (p.model ? [p.model] : []);
      for (const m of ids) {
        const key = String(p.id).toLowerCase() + "::" + String(m);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          key: key, provider_id: String(p.id).toLowerCase(), label: p.label || p.id,
          model: String(m), signed_in: Boolean(p.key_configured || p.active),
          requires_login: Boolean(p.auth_mode === "workbuddy_account" || p.requires_public_config),
          current: p.id === a.provider_id && String(m) === String(a.model || ""),
          gateway: Boolean(p.gateway), source: "catalog",
        });
      }
    }
    return out;
  }

  function chainEntries() {
    if (R && R.profiles && Array.isArray(R.profiles[profile])) return R.profiles[profile];
    const pool = poolEntries();
    return pool.filter((e) => e.signed_in).map((e) => Object.assign({}, e, { role: e.current ? "primary" : "auto" }));
  }

  function ruleKeys() {
    return (R && R.routing && R.routing.profiles && R.routing.profiles[profile]) || [];
  }

  function providerById(id) {
    const cat = (C && C.catalog) || {};
    return (cat.providers || []).find((p) => String(p.id).toLowerCase() === String(id).toLowerCase());
  }

  /* ===== 第 1 页「接入」：账号与额度（含「当前使用」） =================
   *
   * 第 257 轮：原「当前使用」卡并入本卡。当前生效模型、登录态、额度与「测试当前
   * 模型」在同一块里给全，不再让用户在两块卡里读同一个「当前」。 */

  function buildTestCurrentBtn() {
    const test = btn(T("mcTestCurrent"), "mc-btn-quiet mc-current-test", async function () {
      test.disabled = true;
      if (C && typeof C.status === "function") C.status("route", T("mcTesting"), "info");
      try {
        const r = (window.bitbot && window.bitbot.secrets) ? await window.bitbot.secrets.probeLlm() : null;
        if (C && typeof C.status === "function") {
          C.status("route", r && r.ok ? T("mcTestOk") : T("mcTestFail") + "：" + String((r && (r.error || (r.result && r.result.error))) || "").slice(0, 80), r && r.ok ? "ok" : "err");
        }
      } catch (_) {
        if (C && typeof C.status === "function") C.status("route", T("mcTestFail"), "err");
      } finally {
        test.disabled = false;
      }
    });
    return test;
  }

  function buildAccount() {
    const root = el("section", "mc-card mc-account");
    const acts = el("div", "mc-head-acts");
    acts.appendChild(buildTestCurrentBtn());
    const refresh = btn(T("mcAccountRefresh"), "mc-btn-quiet mc-account-refresh", function () { refreshQuota(); });
    acts.appendChild(refresh);
    root.appendChild(secHead(T("mcAccountTitle"), T("mcAccountSubtitle"), acts));
    root.appendChild(el("div", "mc-account-body"));
    root.appendChild(el("div", "mc-note", T("mcCurrentFallback") + " · " + T("mcCurrentHint")));
    return root;
  }

  function buildCredentials() {
    const root = el("section", "mc-card mc-providers");
    const providers = ((C && C.catalog && C.catalog.providers) || []).filter((p) => p && !p.gateway);
    root.appendChild(secHead(T("mcCredTitle"), T("mcCredSubtitle"), pill(T("mcProviderCount", { n: providers.length }), "count")));
    const list = el("div", "mc-provider-list");
    for (const p of providers) {
      const wrap = el("div", "mc-provider-wrap");
      if (C && typeof C.legacyRow === "function") {
        try {
          const row = C.legacyRow(p);
          const mark = el("span", "ms-vendor-mark", String(p.label || p.id || "?").trim().charAt(0).toUpperCase());
          mark.setAttribute("aria-hidden", "true");
          row.insertBefore(mark, row.firstChild);
          wrap.appendChild(row);
        } catch (_) {
          wrap.appendChild(el("div", "ms-empty", p.label || p.id));
        }
      } else {
        wrap.appendChild(el("div", "ms-empty", p.label || p.id));
      }
      list.appendChild(wrap);
    }
    if (!providers.length) list.appendChild(el("div", "mc-empty", T("modelEmpty")));
    root.appendChild(list);
    return root;
  }

  /* ===== 第 2b 段：本机账号 / 本机模型「授权接入」（第 220 轮，Magpie 式） =====
   *
   * 把本机已登录的 WorkBuddy / 豆包 / 千问 / iFlow CLI 与 Ollama / Magpie 网关
   * 通过「授权接入」变成统一模型池里的 provider（借用用户已有的账号额度）。
   * 只读本机明文凭据与本机服务；加密信封 / 应用沙箱 Cookie 如实标状态、不假装接通。 */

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
  let LS = null;
  let lsBusy = false;

  /* ===== 本机 Coding Agent 探测（第 224 轮只读探测；第 257 轮并入共享区一行状态） =====
   *
   * 只探测本机已安装的命令行 Coding Agent（Claude Code / Pi / Codex / OpenCode），
   * 回路径 / 版本 / 状态；不读取登录凭据、不在这里执行任务。
   * 第 257 轮起不再单独占一张卡：它和「共享给本机 Coding Agent」说的是同一批 CLI，
   * 收成一行只读状态条挂在四张接入卡上方，重新检测按钮也挪到这行。 */
  const LA_NAME = { claude: "laNameClaude", pi: "laNamePi", codex: "laNameCodex", opencode: "laNameOpencode" };
  const LA_STATE = { ready: "laReady", not_found: "laNotFound", unavailable: "laUnavailable" };
  const LA_TONE = { ready: "online", not_found: "muted", unavailable: "warn" };
  let LA = null;

  /* 第 258 轮（Magpie 式 Agent 页）：每个本机 Coding Agent 一行 —— 安装态 + 模型下拉 + 可展开的接入片段。
     「模型」是统一模型池里的一项：路由档位 default/cheap/quality，或池内具体模型 provider::model。
     只渲染三份真回显：LA（安装探测）、AR（每个 Agent 选的模型）、GP（网关按模型拼的接入片段）。 */
  let AR = null;
  let arBusy = false;
  const AG_OPEN = {};
  const GW_OPEN = { keys: false, acct: false };

  function buildLocalAgents() {
    return el("div", "mc-agent-list mc-agents-body");
  }

  async function loadLocalAgents(seq) {
    const want = seq === undefined ? renderSeq : seq;
    if (!window.bitbot || typeof window.bitbot.localAgentsProbe !== "function") {
      LA = { ok: false, agents: [], error: "host_too_old" };
      paintLocalAgents();
      return;
    }
    try {
      const r = await window.bitbot.localAgentsProbe();
      if (want !== renderSeq) return;
      LA = r && r.ok ? { ok: true, agents: r.agents || [] } : { ok: false, agents: [], error: (r && r.error) || "" };
    } catch (e) {
      LA = { ok: false, agents: [], error: String((e && e.message) || e) };
    }
    paintAgents();
  }

  async function loadAgentRoutes(seq) {
    const want = seq === undefined ? renderSeq : seq;
    if (!window.bitbot || typeof window.bitbot.llmAgentRoutes !== "function") {
      AR = {};
      paintAgents();
      return;
    }
    try {
      const r = await window.bitbot.llmAgentRoutes();
      if (want !== renderSeq) return;
      AR = r && r.ok && r.routes ? r.routes : {};
    } catch (_) {
      AR = {};
    }
    paintAgents();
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
    if (!found) add(select, cur, cur);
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
        if (C && typeof C.status === "function") C.status("gateway", T("mcAgentModelSaved"), "ok");
        await loadAgentPresets(renderSeq);
      } else if (C && typeof C.status === "function") {
        C.status("gateway", T("mcAgentModelFail"), "err");
      }
    } catch (_) {
      if (C && typeof C.status === "function") C.status("gateway", T("mcAgentModelFail"), "err");
    }
    arBusy = false;
    paintAgents();
  }

  /* 在 Agent 页就整块重画网关卡（含 Agent 列表）；别的页签只画列表本身。 */
  function paintAgents() {
    if (document.querySelector("#model-body .mc-gw-body")) paintGateway();
    else paintLocalAgents();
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
    const copy = btn(T("mcGwAgentCopy"), "mc-btn mc-btn-quiet mc-gw-agent-copy", function () {
      copyAgentSnippet(pr.snippet, copy);
    });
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
    const ic = el("span", "mc-agent-ic", String(T(LA_NAME[id] || "laTitle")).trim().slice(0, 1).toUpperCase());
    ic.setAttribute("aria-hidden", "true");
    row.appendChild(ic);
    const main = el("div", "mc-agent-main");
    const nameLine = el("div", "mc-agent-name-line");
    nameLine.appendChild(el("span", "mc-agent-name", T(LA_NAME[id] || "laTitle")));
    const stateTxt = installed
      ? (a.version ? T("laVersion", { v: a.version }) : T("laReady"))
      : T(LA_STATE[a.status] || "laNotFound");
    nameLine.appendChild(pill(stateTxt, LA_TONE[a.status] || "muted"));
    main.appendChild(nameLine);
    const curModel = (AR && AR[id]) || "default";
    main.appendChild(el("div", "mc-agent-meta", installed ? T("mcAgentRouteLine", { m: modelLabel(curModel) }) : T("mcAgentNotInstalled")));
    row.appendChild(main);
    if (installed) {
      const ctl = el("div", "mc-agent-ctl");
      const select = el("select", "mc-agent-model bb-field");
      select.setAttribute("aria-label", T("mcAgentModelAria") + " · " + T(LA_NAME[id] || "laTitle"));
      select.addEventListener("change", function () { setAgentModel(id, select.value); });
      fillAgentModels(select, id);
      ctl.appendChild(select);
      const open = Boolean(AG_OPEN[id]);
      const more = btn(T(open ? "mcAgentSnippetHide" : "mcAgentSnippetShow"), "mc-btn mc-btn-quiet mc-agent-more", function () {
        AG_OPEN[id] = !AG_OPEN[id];
        paintAgents();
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

  function lsIcon(name) {
    return typeof window.__arkIcon === "function" ? String(window.__arkIcon(name, 16)) : "";
  }

  function buildLocalSources() {
    /* 第 258 轮：本机已登录账号是可选接入方式，默认折起，首屏只剩「账号与额度 / 模型与凭证」两件事。 */
    const root = el("section", "mc-card mc-local");
    const fold = el("details", "mc-fold mc-local-fold");
    const sum = el("summary", "mc-fold-sum");
    const titles = el("div", "mc-fold-titles");
    titles.appendChild(el("span", "mc-fold-title", T("mcLocalTitle")));
    titles.appendChild(el("span", "mc-fold-sub", T("mcLocalSub")));
    sum.appendChild(titles);
    fold.appendChild(sum);
    fold.appendChild(el("div", "mc-local-body", T("mcLocalScanning")));
    root.appendChild(fold);
    return root;
  }

  async function loadLocalSources(seq) {
    const want = seq === undefined ? renderSeq : seq;
    if (!window.bitbot || typeof window.bitbot.llmLocalSources !== "function") {
      LS = { ok: false, sources: [], error: "host_too_old" };
      paintLocalSources();
      return;
    }
    const body = document.querySelector("#model-body .mc-local-body");
    if (body && !LS) body.textContent = T("mcLocalChecking");
    try {
      const r = await window.bitbot.llmLocalSources();
      if (want !== renderSeq) return;
      LS = r && r.ok ? { ok: true, sources: r.sources || [] } : { ok: false, sources: [], error: (r && r.error) || "" };
    } catch (e) {
      LS = { ok: false, sources: [], error: String((e && e.message) || e) };
    }
    paintLocalSources();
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
        await loadRouter(seqNow());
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
    paintLocalSources();
  }

  function seqNow() { return renderSeq; }

  function localRow(s) {
    const row = el("div", "mc-local-row");
    row.dataset.source = s.id || "";
    row.dataset.state = s.state || "";
    if (lsBusy) row.classList.add("is-busy");
    const ic = el("span", "mc-local-ic");
    ic.setAttribute("aria-hidden", "true");
    ic.innerHTML = lsIcon(LS_ICON[s.id] || "link");
    row.appendChild(ic);
    const main = el("div", "mc-local-main");
    const head = el("div", "mc-local-head");
    head.appendChild(el("span", "mc-local-name", T(LS_NAME[s.id] || "mcLocalTitle")));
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
    if (metaBits.length) main.appendChild(el("div", "mc-local-meta", metaBits.join(" · ")));
    // 第 264 轮：本地小模型（如 gemma2:2b）只声明 completion —— 如实标出「不支持工具调用」，
    // 对话里会自动降级为纯聊天，不让用户以为是「模型不行」。
    const noTools = Array.isArray(s.no_tools) ? s.no_tools.filter(Boolean) : [];
    if (noTools.length) main.appendChild(el("div", "mc-local-hint mc-local-caps", T("mcLocalNoTools", { list: noTools.join(", ") })));
    main.appendChild(el("div", "mc-local-hint", T(LS_HINT[s.id] || "mcLocalTitle")));
    row.appendChild(main);
    if (s.state === "linked") {
      if (s.stale) {
        const bSync = btn(T("mcLocalSync"), "mc-btn mc-btn-quiet mc-local-act", function () { mutateLocal("sync", s); });
        bSync.title = T("mcLocalSync");
        row.appendChild(bSync);
      }
      const b = btn(T("mcLocalUnlink"), "mc-btn mc-btn-quiet mc-local-act", function () { mutateLocal("unlink", s); });
      row.appendChild(b);
    } else if (s.state === "available") {
      const b = btn(T("mcLocalLink"), "mc-btn mc-btn-primary mc-local-act", function () { mutateLocal("link", s); });
      row.appendChild(b);
    }
    return row;
  }

  function paintLocalSources() {
    const body = document.querySelector("#model-body .mc-local-body");
    if (!body) return;
    body.innerHTML = "";
    if (!LS) { body.appendChild(el("div", "mc-empty", T("mcLocalScanning"))); return; }
    if (!LS.ok) { body.appendChild(el("div", "mc-empty", T("mcLocalError"))); return; }
    const list = el("div", "mc-local-list");
    for (const s of LS.sources) list.appendChild(localRow(s));
    if (!LS.sources.length) list.appendChild(el("div", "mc-empty", T("mcLocalError")));
    body.appendChild(list);
    body.appendChild(el("div", "mc-note", T("mcLocalNote")));
  }

  /* ===== 第 227 轮：标准协议出口 + 多账号会话池（Magpie 式模型总管） =====
   *
   * 出口 = 桌面主进程的 127.0.0.1 回环 OpenAI 兼容网关（默认关闭，显式启动）；
   * 密钥只回尾 4 位，明文只在新建那一次显示在界面上。
   * 账号会话 = 每家供应商各自的绑定/冷却/待重登状态，失败自动换下一个可用账号。 */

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
  let GW = null;
  let GA = null;
  let gwBusy = false;
  let gwNewKey = null;
  let GP = null;

  function buildGateway() {
    const root = el("section", "mc-card mc-gateway");
    const acts = el("div", "mc-head-acts");
    const refresh = btn("", "mc-btn mc-btn-quiet mc-gw-refresh", function () {
      loadGateway(renderSeq);
      loadAccounts(true);
      loadLocalAgents(renderSeq);
      loadAgentRoutes(renderSeq);
    });
    refresh.innerHTML = lsIcon("refresh");
    refresh.title = T("mcGwRefresh");
    refresh.setAttribute("aria-label", T("mcGwRefresh"));
    acts.appendChild(refresh);
    root.appendChild(secHead(T("mcGwTitle"), T("mcGwSub"), acts));
    root.appendChild(el("div", "mc-gw-body", T("mcGwLoading")));
    return root;
  }

  async function loadGateway(seq) {
    const want = seq === undefined ? renderSeq : seq;
    if (!window.bitbot || typeof window.bitbot.llmGateway !== "function") {
      GW = { ok: false, error: "host_too_old" };
      paintGateway();
      return;
    }
    try {
      const r = await window.bitbot.llmGateway();
      if (want !== renderSeq) return;
      GW = r && r.ok ? r : { ok: false, error: (r && (r.error || r.error_code)) || "", keys: [] };
    } catch (e) {
      if (want !== renderSeq) return;
      GW = { ok: false, error: String((e && e.message) || e), keys: [] };
    }
    if (GW.ok && GW.running) await loadAgentPresets(want);
    else GP = null;
    if (want !== renderSeq) return;
    paintGateway();
  }

  /* 第 253 轮：把账号池/路由别名拼成 Claude Code / Codex / Pi / OpenCode 的接入片段。
     只在网关运行时取；key 明文只来自本次新建（gwNewKey），不落盘、不读旧 key。 */
  async function loadAgentPresets(seq) {
    const want = seq === undefined ? renderSeq : seq;
    if (!window.bitbot || typeof window.bitbot.llmGateway !== "function") {
      GP = { ok: false, error: "host_too_old", presets: [] };
      return;
    }
    try {
      const r = await window.bitbot.llmGateway({ action: { op: "agentPresets", key: gwNewKey && gwNewKey.key ? gwNewKey.key : "" } });
      if (want !== renderSeq) return;
      GP = r && r.ok ? r : { ok: false, error: (r && (r.error || r.error_code)) || "", presets: [] };
    } catch (e) {
      if (want !== renderSeq) return;
      GP = { ok: false, error: String((e && e.message) || e), presets: [] };
    }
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

  function paintAgentShare(body) {
    const head = el("div", "mc-gw-subhead");
    head.appendChild(el("div", "mc-gw-subtitle", T("mcAgentShareTitle")));
    const rescan = btn("", "mc-btn mc-btn-quiet mc-agents-scan", function () { loadLocalAgents(renderSeq); });
    rescan.innerHTML = lsIcon("refresh");
    rescan.title = T("laRefresh");
    rescan.setAttribute("aria-label", T("laRefresh"));
    head.appendChild(rescan);
    body.appendChild(head);
    body.appendChild(el("div", "mc-gw-note", T("mcAgentShareSub")));
    body.appendChild(buildLocalAgents());
    paintLocalAgents();
    body.appendChild(el("div", "mc-gw-note", T("laNote")));
  }

  async function loadAccounts(refresh) {
    if (!window.bitbot || typeof window.bitbot.llmAccounts !== "function") {
      GA = null;
      paintGateway();
      return;
    }
    try {
      const r = await window.bitbot.llmAccounts(refresh ? { action: { op: "refresh" } } : {});
      if (r && r.ok) {
        GA = r;
      } else if (C && typeof C.status === "function") {
        C.status("gateway", T("mcGwOpFail", { e: String((r && (r.error || r.error_code)) || "") }), "err");
      }
    } catch (_) { /* 保留上次回显 */ }
    paintGateway();
  }

  async function gwCall(payload, okKey, failKey) {
    if (gwBusy || !window.bitbot || typeof window.bitbot.llmGateway !== "function") return null;
    gwBusy = true;
    paintGateway();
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
    await loadGateway(renderSeq);
    return out;
  }

  async function resetAccount(id) {
    if (gwBusy || !window.bitbot || typeof window.bitbot.llmAccounts !== "function") return;
    gwBusy = true;
    paintGateway();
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
    paintGateway();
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
    const mark = el("span", "mc-gw-acct-mark", String(a.label || a.provider_id || "?").trim().charAt(0).toUpperCase());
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

  function gwFoldSummary(titleKey, count) {
    const sum = el("summary", "mc-gw-fold-sum");
    sum.appendChild(el("span", "mc-gw-fold-title", T(titleKey)));
    if (count !== undefined) sum.appendChild(pill(T("mcGwCount", { n: count }), "count"));
    return sum;
  }

  function paintGateway() {
    const body = document.querySelector("#model-body .mc-gw-body");
    if (!body) return;
    body.innerHTML = "";
    if (!GW) { body.appendChild(el("div", "mc-empty", T("mcGwLoading"))); return; }
    if (!GW.ok) {
      body.appendChild(el("div", "mc-empty", T("mcGwOpFail", { e: String(GW.error || "") })));
      return;
    }

    /* 一行网关状态：运行中 / 未启动 + 地址 + 启停；密钥与账号会话收进下面的折叠区，不占首屏。 */
    const strip = el("div", "mc-gw-strip");
    const statusBox = el("div", "mc-gw-status");
    statusBox.appendChild(pill(GW.running ? T("mcGwRunning") : T("mcGwStopped"), GW.running ? "ok" : "muted"));
    if (GW.running && GW.url) statusBox.appendChild(el("code", "mc-gw-url", GW.url));
    strip.appendChild(statusBox);
    const acts = el("div", "mc-gw-hero-acts");
    if (GW.running) {
      const stop = btn(T("mcGwStop"), "mc-btn mc-btn-quiet mc-gw-act", function () {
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
    if (!GW.running) body.appendChild(el("div", "mc-gw-note", T("mcGwLoopbackNote")));

    paintAgentShare(body);

    /* 网关密钥（折叠） */
    const keys = Array.isArray(GW.keys) ? GW.keys : [];
    const keysFold = el("details", "mc-gw-fold");
    keysFold.open = Boolean(GW_OPEN.keys);
    keysFold.addEventListener("toggle", function () { GW_OPEN.keys = Boolean(keysFold.open); });
    keysFold.appendChild(gwFoldSummary("mcGwKeysTitle", keys.filter((k) => !k.revoked_at).length));
    const keysBody = el("div", "mc-gw-fold-body");
    const add = btn(T("mcGwCreateKey"), "mc-btn mc-btn-quiet mc-gw-act mc-gw-addkey", function () {
      gwCall({ action: { op: "createKey", label: T("mcGwDefaultKeyLabel") } }, "mcGwKeyCreated", "mcGwOpFail").then(function (r) {
        if (r && r.key) {
          gwNewKey = { id: r.id, key: r.key, label: r.label || "" };
          GW_OPEN.keys = true;
          loadAgentPresets(renderSeq).then(paintGateway);
        }
      });
    });
    add.disabled = gwBusy;
    keysBody.appendChild(add);
    if (gwNewKey && gwNewKey.key) {
      const box = el("div", "mc-gw-newkey");
      box.appendChild(el("div", "mc-gw-newkey-title", T("mcGwKeyOnce")));
      const input = el("input", "mc-gw-newkey-val");
      input.type = "text";
      input.readOnly = true;
      input.spellcheck = false;
      input.value = gwNewKey.key;
      box.appendChild(input);
      const done = btn(T("mcGwKeyOnceDone"), "mc-btn mc-btn-quiet mc-gw-act", function () {
        gwNewKey = null;
        loadAgentPresets(renderSeq).then(paintGateway);
      });
      done.disabled = gwBusy;
      box.appendChild(done);
      keysBody.appendChild(box);
    }
    if (!keys.length) keysBody.appendChild(el("div", "mc-empty", T("mcGwNoKeys")));
    else {
      const list = el("div", "mc-gw-key-list");
      for (const k of keys) list.appendChild(gwKeyRow(k));
      keysBody.appendChild(list);
    }
    keysBody.appendChild(el("div", "mc-gw-note", T("mcGwKeyNote")));
    keysFold.appendChild(keysBody);
    body.appendChild(keysFold);

    /* 账号会话（折叠） */
    const accts = (GA && Array.isArray(GA.accounts)) ? GA.accounts : [];
    const acctFold = el("details", "mc-gw-fold");
    acctFold.open = Boolean(GW_OPEN.acct);
    acctFold.addEventListener("toggle", function () { GW_OPEN.acct = Boolean(acctFold.open); });
    acctFold.appendChild(gwFoldSummary("mcGwAcctTitle", accts.length));
    const acctBody = el("div", "mc-gw-fold-body");
    const resync = btn(T("mcGwAcctRefresh"), "mc-btn mc-btn-quiet mc-gw-act mc-gw-acct-refresh", function () { loadAccounts(true); });
    resync.disabled = gwBusy;
    acctBody.appendChild(resync);
    acctBody.appendChild(el("div", "mc-gw-note", T("mcGwAcctSub")));
    if (!accts.length) acctBody.appendChild(el("div", "mc-empty", T("mcGwAcctEmpty")));
    else {
      const list = el("div", "mc-gw-acct-list");
      for (const a of accts) list.appendChild(gwAccountRow(a));
      acctBody.appendChild(list);
    }
    acctBody.appendChild(el("div", "mc-gw-note", T("mcGwAcctNote")));
    acctFold.appendChild(acctBody);
    body.appendChild(acctFold);
  }

  /* ===== 第 228 轮：个人实验模式 · 会话凭据导入（默认关闭，风险自担） =====
   *
   * 只接受用户自己填的 OpenAI 兼容端点 + 会话 token；不破解加密信封、不读
   * 应用沙箱 Cookie、不内置平台私有接口。token 只落 .env.local，界面只回掩码。 */

  let EXP = null;
  let expBusy = false;
  const expDraft = { label: "", base_url: "", model: "", token: "" };

  function buildExperimental() {
    const root = el("section", "mc-card mc-exp mc-exp-card");
    root.appendChild(el("div", "mc-exp-body", T("mcExpLoading")));
    return root;
  }

  /* 第 257 轮：实验模式默认收起在「接入」页底部，标题与风险说明就在折叠头上；
     展开后才看到开关、表单与已导入会话，普通配置流程不再被它打断。 */
  function buildExperimentalFold() {
    const fold = el("details", "mc-exp-fold");
    const sum = el("summary", "mc-exp-sum");
    const titles = el("div", "mc-exp-sum-titles");
    titles.appendChild(el("span", "mc-exp-sum-title", T("mcExpTitle")));
    titles.appendChild(el("span", "mc-exp-sum-sub", T("mcExpSub")));
    sum.appendChild(titles);
    sum.appendChild(el("span", "mc-exp-mark", ""));
    sum.lastChild.setAttribute("aria-hidden", "true");
    fold.appendChild(sum);
    fold.appendChild(buildExperimental());
    return fold;
  }

  async function loadExperimental(seq) {
    const want = seq === undefined ? renderSeq : seq;
    if (!window.bitbot || typeof window.bitbot.llmExperimental !== "function") {
      EXP = { ok: false, error: "host_too_old", imports: [] };
      paintExperimental();
      return;
    }
    try {
      const r = await window.bitbot.llmExperimental();
      if (want !== renderSeq) return;
      EXP = r && r.ok ? r : { ok: false, error: (r && (r.error || r.error_code)) || "", imports: [] };
    } catch (e) {
      if (want !== renderSeq) return;
      EXP = { ok: false, error: String((e && e.message) || e), imports: [] };
    }
    paintExperimental();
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
        await loadRouter(renderSeq);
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
    await loadExperimental(renderSeq);
    return out;
  }

  function expField(labelKey, placeholderKey, draftKey, type, wide) {
    const wrap = el("div", "mc-exp-field" + (wide ? " is-wide" : ""));
    const lab = el("label", "mc-exp-label", T(labelKey));
    const inp = el("input", "mc-exp-input");
    inp.type = type || "text";
    inp.placeholder = T(placeholderKey);
    inp.value = expDraft[draftKey] || "";
    inp.autocomplete = "off";
    inp.spellcheck = false;
    inp.setAttribute("aria-label", T(labelKey));
    inp.addEventListener("input", function () { expDraft[draftKey] = inp.value; });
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
          label: expDraft.label,
          base_url: expDraft.base_url,
          model: expDraft.model,
          token: expDraft.token,
        },
      };
      expCall(payload, "mcExpImportOk", "mcExpImportFail").then(function (r) {
        expDraft.token = "";
        if (r && r.ok) expDraft.model = "";
        paintExperimental();
      });
    });
    imp.disabled = expBusy;
    formActs.appendChild(imp);
    form.appendChild(formActs);
    body.appendChild(form);

    const head = el("div", "mc-gw-subhead");
    head.appendChild(el("div", "mc-gw-subtitle", T("mcExpImportsTitle")));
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

  /* ===== 第 3 段：模型池与优先规则 ==================================== */

  function buildPool() {
    const root = el("section", "mc-card mc-pool");
    const refresh = btn(T("mcRefreshModels"), "mc-btn-quiet", function () { refreshLiveModels(); });
    root.appendChild(secHead(T("mcPoolTitle"), T("mcPoolSubtitle"), refresh));

    const seg = el("div", "mc-seg");
    for (const pid of ["default", "cheap", "quality"]) {
      const s = btn(T("mcProfile" + pid.charAt(0).toUpperCase() + pid.slice(1)), "mc-seg-item" + (pid === profile ? " is-on" : ""), function () {
        profile = pid;
        repaintPool();
      });
      seg.appendChild(s);
    }
    root.appendChild(seg);

    const chain = el("div", "mc-chain");
    root.appendChild(chain);

    const poolTitle = el("div", "mc-pool-title", T("mcChainPoolTitle"));
    root.appendChild(poolTitle);
    const list = el("div", "mc-model-list mc-pool-list");
    root.appendChild(list);
    return { root: root, chain: chain, list: list };
  }

  function roleBadge(role) {
    if (role === "primary") return pill(T("mcRolePrimary"), "current");
    if (role === "backup") return pill(T("mcRoleBackup"), "online");
    return pill(T("mcRoleAuto"), "count");
  }

  function paintChain(chainEl) {
    chainEl.innerHTML = "";
    const chain = chainEntries();
    if (!chain.length) {
      chainEl.appendChild(el("div", "mc-empty", T("mcChainEmpty")));
      return;
    }
    const rules = ruleKeys();
    chain.forEach((e, i) => {
      const row = el("div", "mc-chain-row" + (e.role === "primary" ? " is-current" : ""));
      const order = el("span", "mc-chain-order", String(i + 1));
      row.appendChild(order);
      const meta = el("div", "mc-model-meta");
      meta.appendChild(el("div", "mc-model-name", e.model));
      meta.appendChild(el("code", "mc-model-id", e.label + " · " + e.key));
      row.appendChild(meta);
      row.appendChild(roleBadge(e.role));

      const acts = el("div", "mc-chain-acts");
      if (e.role === "backup") {
        const idx = rules.indexOf(e.key);
        const up = btn("↑", "mc-btn mc-icon", function () { mutateRouter({ op: "move", profile: profile, key: e.key, dir: "up" }); });
        up.title = T("mcMoveUp");
        up.disabled = idx <= 0;
        const down = btn("↓", "mc-btn mc-icon", function () { mutateRouter({ op: "move", profile: profile, key: e.key, dir: "down" }); });
        down.title = T("mcMoveDown");
        down.disabled = idx < 0 || idx >= rules.length - 1;
        const rm = btn("✕", "mc-btn mc-icon", function () { mutateRouter({ op: "remove", profile: profile, key: e.key }); });
        rm.title = T("mcRemoveRule");
        acts.appendChild(up); acts.appendChild(down); acts.appendChild(rm);
      }
      row.appendChild(acts);
      chainEl.appendChild(row);
    });
  }

  function paintPool(listEl) {
    listEl.innerHTML = "";
    const rows = poolEntries();
    if (!rows.length) {
      listEl.appendChild(el("div", "mc-empty", T("mcPoolEmpty")));
      return;
    }
    const rules = ruleKeys();
    for (const e of rows) {
      const row = el("div", "mc-model-row" + (e.current ? " is-current" : ""));
      const mark = el("span", "mc-model-mark", String(e.model).split(/[/.:-]/).pop().charAt(0).toUpperCase() || "M");
      mark.setAttribute("aria-hidden", "true");
      row.appendChild(mark);
      const meta = el("div", "mc-model-meta");
      meta.appendChild(el("div", "mc-model-name", e.model));
      meta.appendChild(el("code", "mc-model-id", e.label + " · " + e.key));
      row.appendChild(meta);

      const tags = el("div", "mc-tags");
      tags.appendChild(pill(sourceLabel(e.source), e.source === "live" ? "live" : ""));
      if (e.current) tags.appendChild(pill(T("modelCurrentBadge"), "current"));
      row.appendChild(tags);

      const acts = el("div", "mc-pool-acts");
      if (e.current) {
        /* 当前模型：只留一份徽章，不重复渲染切换按钮。 */
      } else if (!e.signed_in) {
        const go = btn(T("mcAccountLogin"), "mc-btn-primary", function () {
          const p = providerById(e.provider_id);
          focusProviderKey(p ? p.id : e.provider_id);
        });
        acts.appendChild(go);
      } else {
        const set = btn(T("modelSetCurrent"), "mc-btn-primary", async function () {
          if (C && typeof C.status === "function") C.status(e.provider_id, T("modelSwitchModelOk") + "：" + e.model, "ok");
          if (C && typeof C.switchTo === "function") await C.switchTo({ id: e.provider_id }, e.model);
          await loadRouter(renderSeq);
        });
        acts.appendChild(set);
        if (rules.includes(e.key)) {
          const rm = btn(T("mcRemoveRule"), "mc-btn-quiet", function () {
            mutateRouter({ op: "remove", profile: profile, key: e.key });
          });
          acts.appendChild(rm);
        } else {
          const add = btn(T("mcAddBackup"), "mc-btn-quiet", function () {
            mutateRouter({ op: "add", profile: profile, key: e.key });
          });
          acts.appendChild(add);
        }
      }
      row.appendChild(acts);
      listEl.appendChild(row);
    }
  }

  function repaintPool() {
    const chain = document.querySelector("#model-body .mc-chain");
    const list = document.querySelector("#model-body .mc-pool-list");
    if (chain) paintChain(chain);
    if (list) paintPool(list);
    if (tab === "agents" && GW) paintGateway();
  }

  function sourceLabel(source) {
    if (source === "live") return T("modelSourceLive");
    if (source === "cache_stale") return T("modelSourceStale");
    if (source === "cache") return T("modelSourceCache");
    return T("modelSourceCatalog");
  }

  /** 已配密钥的供应商才去拉实时清单；目录/缓存清单始终留着，不因断网清空。 */
  async function refreshLiveModels() {
    const usable = poolEntries().filter((e) => e.signed_in && !e.gateway).slice(0, 6);
    if (!usable.length || !C || typeof C.loadModels !== "function") {
      if (C && typeof C.status === "function") C.status("router", T("mcGatewaySaved"), "ok");
      return;
    }
    const byProvider = new Map();
    for (const e of usable) {
      const p = providerById(e.provider_id);
      if (p) byProvider.set(p.id, p);
    }
    const jobs = Array.from(byProvider.values()).map((p) => Promise.resolve(C.loadModels(p, true)).catch(() => null));
    await Promise.all(jobs);
    await loadRouter(renderSeq);
    if (C && typeof C.status === "function") C.status("router", T("mcGatewaySaved"), "ok");
  }

  /* ===== 账号与额度（第 211 轮，保留） =================================
   * 一家供应商 + 一份凭据 = 一个模型账号：绑定密钥即已登录，没绑定即未登录。
   * 额度只向供应商自己的余额接口查（Host 侧 llm_quota 一拍返回）；查不到
   * （未登录 / 没有余额接口 / 查失败）就如实写出来 —— 不填 0、不编数字。 */
  let Q = null;      // 最近一次 bitbot.llmQuota() 的返回
  let qAt = 0;       // 上次查询时间：20 秒内不重复打
  let qBusy = false;
  let qErr = "";

  function money(currency, n) {
    if (n == null || !Number.isFinite(Number(n))) return "—";
    const cur = String(currency || "").toUpperCase();
    const sym = cur === "CNY" ? "¥" : cur === "USD" ? "$" : cur ? cur + " " : "";
    return sym + Number(n).toFixed(2);
  }

  function hhmm(ts) {
    const d = new Date(Number(ts) || Date.now());
    const p = (n) => (n < 10 ? "0" + n : String(n));
    return p(d.getHours()) + ":" + p(d.getMinutes());
  }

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
    nameLine.appendChild(pill(it.signed_in ? T("mcAccountSignedIn") : T("mcAccountSignedOut"), it.signed_in ? "online" : ""));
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
      const go = btn(T("mcAccountLogin"), "mc-btn-primary mc-acct-login", function () {
        focusProviderKey(it.provider_id);
      });
      go.title = T("mcAccountLoginHint");
      row.appendChild(go);
    }
    return row;
  }

  function paintAccount() {
    const body = document.querySelector("#model-body .mc-account-body");
    if (!body) return;
    const refreshBtn = document.querySelector("#model-body .mc-account-refresh");
    if (refreshBtn) refreshBtn.disabled = qBusy;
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
    if (qErr) body.appendChild(el("div", "mc-note", T("mcQuotaError", { e: qErr })));
    const list = el("div", "mc-acct-list");
    list.appendChild(el("div", "mc-acct-list-title", T("mcAccountAll")));
    for (const it of items) list.appendChild(accountRow(it));
    body.appendChild(list);
    body.appendChild(el("div", "mc-note", T("mcAccountWorkbuddyNote")));
  }

  async function refreshQuota() {
    if (qBusy) return;
    if (!window.bitbot || typeof window.bitbot.llmQuota !== "function") {
      Q = { ok: false, items: [] };
      qErr = "host_too_old";
      qAt = Date.now();
      paintAccount();
      return;
    }
    qBusy = true;
    qErr = "";
    paintAccount();
    if (C && typeof C.status === "function") C.status("account", T("mcAccountRefreshing"), "info");
    try {
      const r = await window.bitbot.llmQuota();
      Q = r && r.ok ? r : { ok: false, items: (r && Array.isArray(r.items) && r.items) || [], error: (r && r.error) || "" };
      if (!Q.ok) qErr = String(Q.error || "");
    } catch (e) {
      Q = { ok: false, items: [] };
      qErr = String((e && e.message) || e);
    }
    qAt = Date.now();
    qBusy = false;
    paintAccount();
    if (C && typeof C.status === "function") C.status("account", qErr ? T("mcAccountRefreshFail") : T("mcAccountRefreshed"), qErr ? "err" : "ok");
  }

  /* 池子里「登录 / 设为当前」在同一页签内找不到密钥行时，先切到「接入」页再滚动聚焦；
     第 257 轮三页签后，密钥行只在「接入」页。 */
  function focusProviderKey(providerId) {
    const id = String(providerId || "").replace(/"/g, "");
    if (!id) return;
    if (tab !== "connect") {
      tab = "connect";
      render(C);
    }
    const card = document.querySelector('#model-body .ms-card[data-provider-id="' + id + '"]');
    if (!card) return;
    card.scrollIntoView({ block: "center", behavior: "smooth" });
    const input = card.querySelector(".ms-key");
    if (input) input.focus();
  }

  function buildTabs() {
    const bar = el("div", "mc-tabs");
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", T("mcTabsAria"));
    for (const id of TABS) {
      const key = "mcTab" + id.charAt(0).toUpperCase() + id.slice(1);
      const b = btn(T(key), "mc-tab" + (id === tab ? " is-on" : ""), function () {
        if (tab === id) return;
        tab = id;
        render(C);
      });
      b.dataset.tab = id;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", id === tab ? "true" : "false");
      bar.appendChild(b);
    }
    return bar;
  }

  function render(ctx) {
    C = ctx || C;
    const body = document.getElementById("model-body");
    if (!body) return;
    const seq = ++renderSeq;
    body.innerHTML = "";
    body.classList.add("mc-root");

    body.appendChild(buildTabs());
    const pane = el("div", "mc-pane");
    pane.dataset.tab = tab;

    if (tab === "connect") {
      pane.appendChild(buildAccount());
      pane.appendChild(buildCredentials());
      pane.appendChild(buildLocalSources());
      pane.appendChild(buildExperimentalFold());
      body.appendChild(pane);
      paintAccount();
      if (!qBusy && (!Q || Date.now() - qAt > 20000)) refreshQuota();
      loadLocalSources(seq);
      loadExperimental(seq);
    } else if (tab === "use") {
      const pool = buildPool();
      pane.appendChild(pool.root);
      body.appendChild(pane);
      loadRouter(seq);
    } else {
      pane.appendChild(buildGateway());
      body.appendChild(pane);
      loadLocalAgents(seq);
      loadAgentRoutes(seq);
      loadRouter(seq);
      loadGateway(seq);
      loadAccounts(false);
    }
  }

  window.__bbModelCenter = { render: render };
})();
