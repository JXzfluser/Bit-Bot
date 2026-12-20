#!/usr/bin/env node
"use strict";

/**
 * prove_model_center_tabs.js — 模型中心三页签 + Magpie 式 Agent 页（第 257/258 轮）行为级门禁。
 *
 * 静态字符串断言拦不住「页签点了不换页 / 换页还在渲染别页的卡 / 合并后旧卡又回来」。
 * 这道门用最小 DOM 桩直接加载 hosts/desktop/features/model_center.js：
 *   T-01 默认进「接入」页：只有账号与额度 / 模型与凭证 / 本机账号（折叠）/ 实验折叠四块；
 *   T-02 原「当前使用」独立卡已并入账号卡（测试当前模型按钮在账号卡头里）；
 *   T-03 接入页没有独立「本地 Coding Agent 外援引擎」卡；
 *   T-04 实验模式默认收起；本机账号接入默认折起（第 258 轮）；
 *   T-05 点「选用」→ 只渲染模型池与优先规则；
 *   T-06 点「Agent」→ 只渲染「本机 Agent 与网关」卡：一行网关状态 + Agent 列表 + 两个折叠区；
 *   T-07 Agent 列表：已安装的 Agent 一行 = 状态 + 模型下拉 + 「接入片段」；未安装的只有一行灰字；
 *   T-08 在选用页点未登录模型行「登录」→ 自动切回接入页并聚焦密钥框；
 *   T-09 Host 太旧时三个页签都能渲染不抛错；
 *   T-10 静态反例：旧卡 / 旧共享页签不再回来；
 *   T-11 给某个 Agent 换模型 → 真调 llmAgentRoutes set，回来后下拉/说明跟着变，并重新拉接入片段；
 *   T-12 展开「接入片段」→ 出现 pre.mc-gw-agent-snippet + 复制按钮，片段里是该 Agent 自己的模型；
 *   T-13 未安装的 Agent 没有模型下拉与片段按钮；
 *   T-14 网关密钥 / 账号会话默认折叠在 details.mc-gw-fold 里（不再整屏铺开）。
 * 不依赖 jsdom、不碰真 Host：runtime 调用是内存桩。
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "..");
const SRC = fs.readFileSync(path.join(REPO, "hosts/desktop/features/model_center.js"), "utf8");

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) {
    pass += 1;
    process.stdout.write("  ✓ " + name + "\n");
  } else {
    fail += 1;
    process.stdout.write("  ✗ " + name + (detail ? "  → " + detail : "") + "\n");
  }
}

function attrOf(el, name) {
  if (el.attrs && Object.prototype.hasOwnProperty.call(el.attrs, name)) return String(el.attrs[name]);
  if (name.startsWith("data-")) {
    const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (el.dataset && el.dataset[camel] != null) return String(el.dataset[camel]);
  }
  if (name === "id" && el.id) return String(el.id);
  return "";
}

function classNameList(el) {
  return String(el.className || "").split(/\s+/).filter(Boolean);
}

function tokenMatches(el, token) {
  let rest = token;
  let tag = "";
  const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
  if (tagMatch) { tag = tagMatch[0]; rest = rest.slice(tag.length); }
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  const attrRe = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
  let m;
  while ((m = attrRe.exec(rest))) {
    if (m[2] === undefined) {
      if (m[1] === "open") { if (!el.open) return false; }
      else if (!attrOf(el, m[1])) return false;
    } else if (attrOf(el, m[1]) !== m[2]) return false;
  }
  rest = rest.replace(/\[[^\]]*\]/g, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch) {
    if ((el.id || attrOf(el, "id")) !== idMatch[1]) return false;
    rest = rest.replace(idMatch[0], "");
  }
  const classes = rest.split(".").filter(Boolean);
  return classes.every((c) => classNameList(el).includes(c));
}

function selectorMatches(el, selector) {
  const parts = selector.trim().split(/\s+/).filter(Boolean);
  if (!tokenMatches(el, parts[parts.length - 1])) return false;
  let i = parts.length - 2;
  for (let node = el.parent; node && i >= 0; node = node.parent) {
    if (tokenMatches(node, parts[i])) i -= 1;
  }
  return i < 0;
}

function walk(root, cb) {
  if (!root) return;
  cb(root);
  for (const child of root.children || []) walk(child, cb);
}

function makeEl(tag) {
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    children: [],
    parent: null,
    attrs: {},
    dataset: {},
    listeners: {},
    style: {},
    className: "",
    id: "",
    type: "",
    title: "",
    value: "",
    disabled: false,
    open: false,
    selected: false,
    _text: "",
    _html: "",
    _focused: false,
    get textContent() {
      if (el.children.length) return el.children.map((c) => c.textContent).join("");
      return el._text;
    },
    set textContent(v) {
      el._text = String(v == null ? "" : v);
      el.children = [];
    },
    get innerHTML() { return el._html; },
    set innerHTML(v) { el._html = String(v == null ? "" : v); el.children = []; el._text = ""; },
    get lastChild() { return el.children.length ? el.children[el.children.length - 1] : null; },
    get firstChild() { return el.children.length ? el.children[0] : null; },
    insertBefore(node, ref) {
      node.parent = el;
      const idx = ref && el.children.includes(ref) ? el.children.indexOf(ref) : el.children.length;
      el.children.splice(idx, 0, node);
      return node;
    },
    appendChild(child) {
      child.parent = el;
      el.children.push(child);
      return child;
    },
    setAttribute(k, v) {
      el.attrs[k] = String(v);
      if (k === "value") el.value = String(v);
    },
    getAttribute(k) { return attrOf(el, k); },
    addEventListener(type, fn) { (el.listeners[type] = el.listeners[type] || []).push(fn); },
    focus() { el._focused = true; },
    scrollIntoView() { el._scrolled = true; },
    fire(type) {
      const ev = { target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} };
      (el.listeners[type] || []).forEach((fn) => fn(ev));
    },
    querySelector(selector) {
      let found = null;
      walk(el, (node) => {
        if (found || node === el || !selectorMatches(node, selector)) return;
        found = node;
      });
      return found;
    },
    querySelectorAll(selector) {
      const out = [];
      walk(el, (node) => {
        if (node !== el && selectorMatches(node, selector)) out.push(node);
      });
      return out;
    },
    click() {
      if (el.disabled) return;
      el.fire("click");
    },
  };
  Object.defineProperty(el, "classList", {
    value: {
      add(c) {
        const list = classNameList(el);
        if (!list.includes(c)) el.className = (list.concat(c)).join(" ");
      },
      remove(c) { el.className = classNameList(el).filter((x) => x !== c).join(" "); },
      toggle(c, force) { if (force) this.add(c); else this.remove(c); },
      contains(c) { return classNameList(el).includes(c); },
    },
  });
  return el;
}

const CATALOG = {
  active: { provider_id: "agnes", model: "agnes-1" },
  providers: [
    { id: "agnes", label: "Agnes", model: "agnes-1", models: ["agnes-1"], key_configured: true, active: true },
    { id: "qwen", label: "Qwen", model: "qwen-max", models: ["qwen-max"], key_configured: false },
  ],
};

function legacyRow(p) {
  const row = makeEl("div");
  row.className = "ms-card";
  row.dataset.providerId = p.id || "";
  if (!p.key_configured) {
    const key = makeEl("input");
    key.type = "password";
    key.className = "bb-field ms-key";
    row.appendChild(key);
  }
  return row;
}

function makeSandbox(hostOverrides) {
  const body = makeEl("div");
  body.id = "model-body";
  const root = makeEl("html");
  root.appendChild(body);
  root.id = "html-root";
  const calls = [];
  const routes = { claude: "default", codex: "default", pi: "default", opencode: "default" };
  const sandbox = {
    console,
    Date,
    JSON,
    Array,
    Object,
    String,
    Number,
    Math,
    Promise,
    Set,
    Map,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    document: {
      head: makeEl("head"),
      body: makeEl("body"),
      getElementById(id) { return id === "model-body" ? body : null; },
      createElement: makeEl,
      createTextNode(t) { const n = makeEl("#text"); n.textContent = String(t); return n; },
      querySelector(sel) {
        let found = null;
        walk(root, (node) => { if (found || !selectorMatches(node, sel)) return; found = node; });
        return found;
      },
      querySelectorAll(sel) {
        const out = [];
        walk(root, (node) => { if (selectorMatches(node, sel)) out.push(node); });
        return out;
      },
      addEventListener() {},
    },
    window: null,
  };
  sandbox.window = sandbox;
  const presetsFor = () => ({
    ok: true,
    key_included: false,
    aliases: ["default", "cheap", "quality"],
    routes: Object.assign({}, routes),
    presets: ["claude", "codex", "pi", "opencode"].map((id) => ({
      id,
      protocol: id === "claude" ? "anthropic" : "openai",
      snippet: id + "::" + routes[id],
    })),
  });
  const bits = {
    llmQuota: () => { calls.push("llmQuota"); return Promise.resolve({ ok: true, items: [
      { provider_id: "agnes", label: "Agnes", signed_in: true, quota: { status: "ok", total: 12.5, currency: "CNY", fetched_at: Date.now() } },
      { provider_id: "qwen", label: "Qwen", signed_in: false, quota: { status: "signed_out" } },
    ] }); },
    llmLocalSources: () => { calls.push("llmLocalSources"); return Promise.resolve({ ok: true, sources: [{ id: "ollama", label: "Ollama", status: "absent" }] }); },
    llmExperimental: () => { calls.push("llmExperimental"); return Promise.resolve({ ok: true, enabled: false, imports: [] }); },
    llmRouter: () => { calls.push("llmRouter"); return Promise.resolve({ ok: true,
      routing: { profiles: { default: ["agnes::agnes-1"], cheap: [], quality: [] } },
      profiles: { default: [], cheap: [], quality: [] },
      pool: [
        { key: "agnes::agnes-1", provider_id: "agnes", label: "Agnes", model: "agnes-1", signed_in: true, current: true, source: "catalog" },
        { key: "qwen::qwen-max", provider_id: "qwen", label: "Qwen", model: "qwen-max", signed_in: false, current: false, source: "catalog" },
      ] }); },
    llmGateway: (req) => {
      const op = req && req.action && req.action.op;
      calls.push(op ? "llmGateway:" + op : "llmGateway");
      if (op === "agentPresets") return Promise.resolve(presetsFor());
      return Promise.resolve({ ok: true, running: true, url: "http://127.0.0.1:18789", keys: [] });
    },
    llmAccounts: () => { calls.push("llmAccounts"); return Promise.resolve({ ok: true, accounts: [{ id: "a1", label: "work", signed_in: true, state: "ready" }] }); },
    localAgentsProbe: () => { calls.push("localAgentsProbe"); return Promise.resolve({ ok: true, agents: [
      { id: "claude", status: "ready", version: "1.2.3" },
      { id: "pi", status: "not_found" },
      { id: "codex", status: "not_found" },
      { id: "opencode", status: "not_found" },
    ] }); },
    llmAgentRoutes: (payload) => {
      const op = payload && payload.action && payload.action.op;
      calls.push(op ? "llmAgentRoutes:" + op : "llmAgentRoutes");
      if (op === "set") {
        if (!Object.prototype.hasOwnProperty.call(routes, payload.action.agent)) {
          return Promise.resolve({ ok: false, error_code: "unknown_agent", routes: Object.assign({}, routes) });
        }
        routes[payload.action.agent] = String(payload.action.model || "default");
        return Promise.resolve({ ok: true, routes: Object.assign({}, routes) });
      }
      return Promise.resolve({ ok: true, routes: Object.assign({}, routes) });
    },
    secrets: { probeLlm: () => Promise.resolve({ ok: true }) },
  };
  Object.assign(bits, hostOverrides || {});
  sandbox.bitbot = bits;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(SRC, ctx, { filename: "model_center.js" });
  return { sandbox: ctx, body, calls, routes };
}

async function flush(times = 8) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
}

function makeCtx() {
  const statuses = [];
  return {
    statuses,
    catalog: CATALOG,
    t: (k) => k,
    refresh: async () => {},
    switchTo: async () => {},
    loadModels: async () => null,
    status: (zone, text, kind) => { statuses.push({ zone, text, kind }); },
    legacyRow,
  };
}

async function run() {
  process.stdout.write("prove_model_center_tabs\n");

  /* ===== 场景 1：默认进「接入」页 ===== */
  const s1 = makeSandbox();
  const ctx1 = makeCtx();
  s1.sandbox.__bbModelCenter.render(ctx1);
  await flush();

  const tabs1 = s1.body.querySelectorAll(".mc-tab");
  ok("T-01a 顶部渲染三个页签（接入 / 选用 / Agent）", tabs1.length === 3 &&
    tabs1.map((b) => b.dataset.tab).join(",") === "connect,use,agents", tabs1.map((b) => b.dataset.tab).join(","));
  const on1 = tabs1.find((b) => b.dataset.tab === "connect");
  ok("T-01b 默认选中「接入」页签（is-on + aria-selected）",
    on1 && on1.classList.contains("is-on") && on1.attrs["aria-selected"] === "true",
    on1 && JSON.stringify(on1.attrs));
  const pane1 = s1.body.querySelector(".mc-pane");
  ok("T-01c 当前面板是接入页", pane1 && pane1.dataset.tab === "connect", pane1 && pane1.dataset.tab);
  const cards1 = s1.body.querySelectorAll(".mc-card");
  ok("T-02a 接入页只保留四块：账号 / 凭证 / 本机账号（折叠）/ 实验折叠",
    !!s1.body.querySelector(".mc-card.mc-account") &&
      !!s1.body.querySelector(".mc-card.mc-providers") &&
      !!s1.body.querySelector(".mc-card.mc-local") &&
      !!s1.body.querySelector("details.mc-exp-fold .mc-card.mc-exp-card") &&
      cards1.length === 4, cards1.map((c) => c.className).join(" | "));
  ok("T-02b 原「当前使用」独立卡已删除（不再有 mc-current 卡）",
    s1.body.querySelectorAll(".mc-current").length === 0, String(s1.body.querySelectorAll(".mc-current").length));
  const acctHead = s1.body.querySelector(".mc-card.mc-account .mc-head-acts");
  ok("T-02c 测试当前模型按钮并入账号卡头（mc-current-test + 刷新额度）",
    !!acctHead && !!acctHead.querySelector(".mc-current-test") && !!acctHead.querySelector(".mc-account-refresh"),
    acctHead ? acctHead.querySelectorAll("button").map((b) => b.className).join(" | ") : "no header");
  ok("T-02d 账号卡底部保留回退链提示（mc-note）", !!s1.body.querySelector(".mc-card.mc-account .mc-note"));
  ok("T-03 接入页不再有独立「本地 Coding Agent 外援引擎」卡（mc-agents 卡 / 探测行都不在接入页）",
    s1.body.querySelectorAll(".mc-card.mc-agents").length === 0 &&
      s1.body.querySelectorAll(".mc-agents-body").length === 0);
  const fold = s1.body.querySelector("details.mc-exp-fold");
  ok("T-04a 实验模式默认收起（details 无 open），标题/风险说明在折叠头",
    !!fold && !fold.open && !!fold.querySelector("summary .mc-exp-sum-title") && !!fold.querySelector("summary .mc-exp-sum-sub") && !!fold.querySelector("summary .mc-exp-mark"));
  ok("T-04b 实验卡本体仍在折叠体内（展开后可操作）", !!fold && !!fold.querySelector(".mc-exp-card .mc-exp-body"));
  const localFold = s1.body.querySelector(".mc-card.mc-local details.mc-local-fold");
  ok("T-04c 本机账号接入默认折起（details 无 open），折叠体内仍有 .mc-local-body",
    !!localFold && !localFold.open && !!localFold.querySelector(".mc-local-body"));
  ok("T-04d 接入页没有渲染网关与模型池", s1.body.querySelectorAll(".mc-gateway").length === 0 && s1.body.querySelectorAll(".mc-pool").length === 0);

  /* ===== 场景 2：点「选用」→ 只渲染模型池 ===== */
  s1.body.querySelector('.mc-tab[data-tab="use"]').click();
  await flush();
  const pane2 = s1.body.querySelector(".mc-pane");
  const on2 = s1.body.querySelector('.mc-tab[data-tab="use"]');
  ok("T-05a 点「选用」切到模型池页（pane tab=use，页签高亮跟随）",
    pane2 && pane2.dataset.tab === "use" && on2 && on2.classList.contains("is-on") &&
      s1.body.querySelector('.mc-tab[data-tab="connect"]').attrs["aria-selected"] === "false");
  ok("T-05b 选用页只有模型池卡（三档优先级 + 池列表），不含接入/Agent 的块",
    !!s1.body.querySelector(".mc-pool") && s1.body.querySelectorAll(".mc-card").length === 1 &&
      s1.body.querySelectorAll(".mc-account").length === 0 &&
      s1.body.querySelectorAll(".mc-providers").length === 0 &&
      s1.body.querySelectorAll(".mc-gateway").length === 0 &&
      s1.body.querySelectorAll(".mc-exp-fold").length === 0);
  const rows = s1.body.querySelectorAll(".mc-model-row");
  ok("T-05c 模型池渲染两条候选（含当前模型徽章）", rows.length === 2 && s1.body.querySelectorAll(".mc-model-row.is-current").length === 1,
    String(rows.length));

  /* ===== 场景 3：从「选用」点登录 → 自动回「接入」并聚焦密钥框 ===== */
  const loginBtn = s1.body.querySelector(".mc-model-row .mc-pool-acts .mc-btn-primary");
  ok("T-08a 未登录模型行有「登录」主按钮", !!loginBtn, loginBtn ? loginBtn.textContent : "none");
  if (loginBtn) loginBtn.click();
  await flush();
  const pane3 = s1.body.querySelector(".mc-pane");
  const qwenCard = s1.body.querySelector('.ms-card[data-provider-id="qwen"]');
  const keyInput = qwenCard && qwenCard.querySelector(".ms-key");
  ok("T-08b 点「登录」自动切回「接入」页", pane3 && pane3.dataset.tab === "connect", pane3 && pane3.dataset.tab);
  ok("T-08c 切回后滚动并聚焦对应供应商的密钥输入框",
    !!qwenCard && qwenCard._scrolled === true && !!keyInput && keyInput._focused === true,
    JSON.stringify({ scrolled: qwenCard && qwenCard._scrolled, focused: keyInput && keyInput._focused }));

  /* ===== 场景 4：点「Agent」→ Magpie 式 Agent 页 ===== */
  s1.body.querySelector('.mc-tab[data-tab="agents"]').click();
  await flush();
  const pane4 = s1.body.querySelector(".mc-pane");
  ok("T-06a 点「Agent」切到本机 Agent 页，只有网关这一张卡", pane4 && pane4.dataset.tab === "agents" &&
    !!s1.body.querySelector(".mc-card.mc-gateway") && s1.body.querySelectorAll(".mc-card").length === 1);
  const strip = s1.body.querySelector(".mc-gw-body .mc-gw-strip");
  ok("T-06b 首屏一行网关状态：运行中 + 地址 + 停止按钮",
    !!strip && !!strip.querySelector(".mc-gw-status .mc-gw-url") && !!strip.querySelector(".mc-gw-hero-acts .mc-gw-act"),
    strip ? strip.textContent : "no strip");
  ok("T-06c Agent 页数据都走真 Host 桩（llmGateway + agentPresets + llmAccounts + localAgentsProbe + llmAgentRoutes）",
    s1.calls.includes("llmGateway") && s1.calls.includes("llmGateway:agentPresets") && s1.calls.includes("llmAccounts") &&
      s1.calls.includes("localAgentsProbe") && s1.calls.includes("llmAgentRoutes"), JSON.stringify(s1.calls));
  const agentRows = s1.body.querySelectorAll(".mc-agent-row");
  ok("T-07a Agent 列表四个本机 Agent 各一行（claude 就绪，其余未安装）",
    agentRows.length === 4 && agentRows[0].dataset.agent === "claude" && agentRows[0].dataset.installed === "on" &&
      agentRows.slice(1).every((r) => r.dataset.installed === "off"),
    agentRows.map((r) => r.dataset.agent + ":" + r.dataset.installed).join(","));
  const claudeRow = agentRows[0];
  const modelSel = claudeRow.querySelector("select.mc-agent-model");
  ok("T-07b 已安装的 Agent 有模型下拉（三档路由 + 池内已登录模型）与「接入片段」按钮",
    !!modelSel && !!claudeRow.querySelector(".mc-agent-more") &&
      modelSel.querySelectorAll("option").map((o) => o.value).join(",") === "default,cheap,quality,agnes::agnes-1" &&
      !!claudeRow.querySelector("optgroup"),
    modelSel ? modelSel.querySelectorAll("option").map((o) => o.value).join(",") : "no select");
  ok("T-07c 未安装的 Agent 没有下拉/片段按钮，说明写「没检测到」",
    !agentRows[1].querySelector("select.mc-agent-model") && !agentRows[1].querySelector(".mc-agent-more") &&
      !!agentRows[1].querySelector(".mc-agent-meta"));
  const folds = s1.body.querySelectorAll("details.mc-gw-fold");
  ok("T-14a 网关密钥与账号会话默认折叠（两个 details 都无 open）",
    folds.length === 2 && folds.every((f) => !f.open) && folds[0].querySelectorAll(".mc-gw-key").length >= 0 &&
      folds[0].querySelector(".mc-gw-fold-sum .mc-gw-fold-title") && folds[1].querySelector(".mc-gw-acct-list .mc-gw-acct"),
    String(folds.length));
  ok("T-06d Agent 页不渲染接入/选用页的块", s1.body.querySelectorAll(".mc-account").length === 0 &&
    s1.body.querySelectorAll(".mc-providers").length === 0 && s1.body.querySelectorAll(".mc-pool").length === 0);

  /* ===== 场景 5：给某个 Agent 换模型 ===== */
  modelSel.value = "cheap";
  modelSel.fire("change");
  await flush();
  ok("T-11a 改模型真调 llmAgentRoutes set（agent=claude, model=cheap）",
    s1.calls.filter((c) => c === "llmAgentRoutes:set").length === 1 && s1.routes.claude === "cheap",
    JSON.stringify({ calls: s1.calls, routes: s1.routes }));
  const rowAfter = s1.body.querySelector('.mc-agent-row[data-agent="claude"]');
  const selAfter = rowAfter.querySelector("select.mc-agent-model");
  const metaAfter = rowAfter.querySelector(".mc-agent-meta").textContent;
  ok("T-11b 回来后下拉选中 cheap、说明行写成跟谁，并重新拉了接入片段",
    selAfter.value === "cheap" && /mcAgentRouteLine/.test(metaAfter) &&
      s1.calls.filter((c) => c === "llmGateway:agentPresets").length >= 2, selAfter.value + " | " + metaAfter);
  ok("T-11c 别的 Agent 选择不受影响（codex 仍 default）", s1.routes.codex === "default" && s1.routes.pi === "default");

  /* ===== 场景 6：展开该 Agent 的接入片段 ===== */
  rowAfter.querySelector(".mc-agent-more").click();
  await flush();
  const rowOpen = s1.body.querySelector('.mc-agent-row[data-agent="claude"]');
  const moreBtn = rowOpen.querySelector(".mc-agent-more");
  const snippet = rowOpen.querySelector(".mc-agent-snippet");
  const pre = snippet && snippet.querySelector("pre.mc-gw-agent-snippet");
  ok("T-12a 点「接入片段」在该行展开片段（aria-expanded=true）",
    moreBtn.attrs["aria-expanded"] === "true" && !!snippet && !!snippet.querySelector(".mc-gw-agent-copy"));
  ok("T-12b 片段内容是该 Agent 自己选的模型（claude::cheap），不是别家的",
    !!pre && pre.textContent === "claude::cheap", pre ? pre.textContent : "no pre");
  ok("T-13 只有已安装的那个 Agent 展开了片段，未安装的没有",
    s1.body.querySelectorAll(".mc-agent-snippet").length === 1);

  /* ===== 场景 7：Host 太旧（没有这些通道）也不崩 ===== */
  const s2 = makeSandbox({
    llmQuota: undefined, llmLocalSources: undefined, llmExperimental: undefined,
    llmRouter: undefined, llmGateway: undefined, llmAccounts: undefined, localAgentsProbe: undefined, llmAgentRoutes: undefined,
  });
  let crashed = null;
  try {
    s2.sandbox.__bbModelCenter.render(makeCtx());
    await flush();
    s2.body.querySelector('.mc-tab[data-tab="use"]').click();
    await flush();
    s2.body.querySelector('.mc-tab[data-tab="agents"]').click();
    await flush();
  } catch (e) { crashed = String((e && e.stack) || e); }
  ok("T-09a Host 太旧时三个页签都能渲染不抛错", crashed === null, crashed || "");
  ok("T-09b Host 太旧时 Agent 页仍给出空态不白屏", !!s2.body.querySelector(".mc-gw-body"));

  /* ===== 静态反例：旧卡不会悄悄回来 ===== */
  ok("T-10a 源码里不再有 mc-card mc-current 旧卡工厂", !/mc-card mc-current\b/.test(SRC));
  ok("T-10b 源码里不再有 mc-card mc-agents 独立卡工厂", !/mc-card mc-agents\b/.test(SRC));
  ok("T-10c 源码保留三页签、聚焦回切与按 Agent 选模型通道", /mc-tabs/.test(SRC) && /focusProviderKey/.test(SRC) && /llmAgentRoutes/.test(SRC) && /setAgentModel/.test(SRC));
  ok("T-10d 源码里没有「共享」页签旧 id", !/"share"/.test(SRC));

  process.stdout.write("prove_model_center_tabs: PASS=" + pass + " FAIL=" + fail + "\n");
  process.exit(fail ? 1 : 0);
}

run().catch((e) => {
  console.error("prove_model_center_tabs crashed:", e && e.stack || e);
  process.exit(1);
});