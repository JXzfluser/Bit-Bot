#!/usr/bin/env node
"use strict";

/**
 * prove_model_center_tabs.js — 模型中心 v2（第 266 轮：Magpie 五页签 IA）行为级门禁。
 *
 * 静态字符串断言拦不住「页签点了不换页 / 换页还在渲染别页的卡 / 收起后旧卡又回来 / CSS 漏出
 * #model-modal 撞移动端弹窗」。这道门用最小 DOM 桩直接加载 hosts/desktop/features/model_center.js：
 *   T-01 顶栏五个页签 models / providers / routing / gateway / usage，默认「选用」；
 *   T-02 选用页 = BitBot 对话 hero（当前模型 + 状态 + meta + 测试/更换两个按钮）+ Agent 卡；
 *   T-03 更换模型 → 内联搜索选择器：搜索过滤、未登录行跳供应商页聚焦密钥框、已登录行真调 switchTo；
 *   T-04 Agent 列表：已安装行 = 模型下拉 + 「接入片段」；未安装行没有控件；
 *   T-05 展开接入片段 → pre.mc-gw-agent-snippet + 复制按钮 + 协议徽章；
 *   T-06 给 Agent 换模型 → 真调 llmAgentRoutes set，回来后下拉值跟着变；
 *   T-07 供应商页：默认只列已配置家 + 未配置收进「更多」、展开看模型 chip / 填密钥、保存真调 secrets.set；
 *   T-08 添加供应商：分「本机服务 / 本机账号」两组渲染本机源；同步按钮真调 llmLocalSources sync，
 *        no_tools / stale 差异如实上屏；
 *   T-09 自定义端点：默认关闭只给启用按钮；启用后出现风险条 + 表单 + 导入列表；
 *   T-10 路由页：三张路由组卡可切换，顺序链显示主选/备用并真调 llmRouter move，
 *        模型池给未登录行「登录」、给已登录非当前行「设为当前 / 加为备用」；
 *   T-11 网关页：状态条 + 出口密钥（新建密钥一次性明文）+ 多账号会话，一段卡内三段不折叠；
 *   T-12 用量页：hero 显示额度、账号行列表、未登录行「登录」跳供应商页并聚焦密钥框；
 *        WorkBuddy 额度卡读本机账号/模型清单（含积分倍率）；
 *   T-13 Host 太旧（window.bitbot = {}）时五个页签都能渲染不抛错；
 *   T-14 静态反例：旧三页签键 / legacyRow / ms-card / details 折叠不再回来；
 *   T-15 CSS 全量收在 #model-modal 作用域内（不再与 #mobile-control-modal 的 .mc-* 撞名）。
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
    readOnly: false,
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
      const ev = { target: el, currentTarget: el, key: "", preventDefault() {}, stopPropagation() {} };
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
  active: { provider_id: "agnes", label: "Agnes", model: "agnes-1", key_configured: true },
  providers: [
    { id: "agnes", label: "Agnes", model: "agnes-1", models: ["agnes-1", "agnes-2"], key_configured: true, active: true, key_env: "BITBOT_LLM_AGNES_API_KEY", base_url: "https://api.agnes.example/v1" },
    { id: "qwen", label: "Qwen", model: "qwen-max", models: ["qwen-max", "qwen-plus"], key_configured: false, key_env: "BITBOT_LLM_QWEN_API_KEY", base_url: "https://dashscope.example/v1" },
  ],
};

function makeSandbox(hostOverrides) {
  const body = makeEl("div");
  body.id = "model-body";
  const root = makeEl("html");
  root.appendChild(body);
  root.id = "html-root";
  const calls = [];
  const routes = { claude: "default", codex: "default", pi: "default", opencode: "default" };
  const routerState = {
    routing: { profiles: { default: ["agnes::agnes-1", "agnes::agnes-2"], cheap: [], quality: [] } },
    pool: [
      { key: "agnes::agnes-1", provider_id: "agnes", label: "Agnes", model: "agnes-1", signed_in: true, current: true, source: "catalog" },
      { key: "agnes::agnes-2", provider_id: "agnes", label: "Agnes", model: "agnes-2", signed_in: true, current: false, source: "catalog" },
      { key: "qwen::qwen-max", provider_id: "qwen", label: "Qwen", model: "qwen-max", signed_in: false, current: false, source: "catalog" },
    ],
    /** 从 routing 默认组 + pool 拼出 profiles 回显（与真 Host llm_router 形状一致）。 */
    profilesView(profileId) {
      const keys = routerState.routing.profiles[profileId] || [];
      const out = [];
      for (const k of keys) {
        const e = routerState.pool.find((p) => p.key === k);
        if (e) out.push(Object.assign({}, e, { role: e.current ? "primary" : "backup" }));
      }
      for (const e of routerState.pool) {
        if (!keys.includes(e.key) && e.signed_in) out.push(Object.assign({}, e, { role: e.current ? "primary" : "auto" }));
      }
      return out;
    },
  };
  const gwState = { ok: true, running: true, url: "http://127.0.0.1:18789", keys: [], stats: { requests: 3, ok: 2, failed: 1 } };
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
      get activeElement() {
        let found = null;
        walk(root, (node) => { if (!found && node !== root && node._focused) found = node; });
        return found;
      },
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
  const expState = { ok: true, enabled: false, imports: [] };
  const bits = {
    llmQuota: () => {
      calls.push("llmQuota");
      return Promise.resolve({ ok: true, items: [
        { provider_id: "agnes", label: "Agnes", signed_in: true, quota: { status: "ok", total: 12.5, currency: "CNY", fetched_at: Date.now(), topped_up: 10, granted: 2.5, available: true } },
        { provider_id: "qwen", label: "Qwen", signed_in: false, quota: { status: "signed_out" } },
      ] });
    },
    llmLocalSources: (payload) => {
      const op = payload && payload.action && payload.action.op;
      calls.push(op ? "llmLocalSources:" + op + ":" + payload.action.source : "llmLocalSources");
      const sources = [
        { id: "ollama", kind: "service", state: "linked", account: "default", models: ["gemma2:2b"], stale: true, stale_added: ["qwen2:0.5b"], stale_removed: ["llama3:8b"], no_tools: ["gemma2:2b"] },
        { id: "magpie", kind: "service", state: "available", models: [] },
        { id: "workbuddy", kind: "credential", state: "not_logged_in" },
        { id: "doubao", kind: "credential", state: "available" },
      ];
      if (op === "sync") sources[0].stale = false, sources[0].models = ["gemma2:2b", "qwen2:0.5b"];
      return Promise.resolve({ ok: true, sources });
    },
    llmExperimental: (payload) => {
      const op = payload && payload.action && payload.action.op;
      calls.push(op ? "llmExperimental:" + op : "llmExperimental");
      if (op === "enable") { expState.enabled = true; return Promise.resolve({ ok: true, enabled: true, imports: [] }); }
      if (op === "disable") { expState.enabled = false; return Promise.resolve({ ok: true, enabled: false, imports: [] }); }
      if (op === "import") {
        expState.imports.push({ id: "exp1", label: payload.action.label || "x", provider_id: "exp1", masked_key: "sk-…1234", model: payload.action.model, base_url: payload.action.base_url });
        return Promise.resolve({ ok: true, enabled: true, imports: expState.imports.slice() });
      }
      return Promise.resolve(Object.assign({ ok: true }, expState, { imports: expState.imports.slice() }));
    },
    llmRouter: (payload) => {
      const a = payload && payload.action;
      calls.push(a ? "llmRouter:" + a.op + (a.profile ? ":" + a.profile : "") : "llmRouter");
      if (a) {
        const arr = routerState.routing.profiles[a.profile] || [];
        routerState.routing.profiles[a.profile] = arr;
        if (a.op === "add" && !arr.includes(a.key)) arr.push(a.key);
        else if (a.op === "remove") { const ri = arr.indexOf(a.key); if (ri >= 0) arr.splice(ri, 1); }
        else if (a.op === "move") {
          const i = arr.indexOf(a.key);
          const j = a.dir === "up" ? i - 1 : i + 1;
          if (i >= 0 && j >= 0 && j < arr.length) { arr[i] = arr[j]; arr[j] = a.key; }
        }
        routerState.routing.profiles[a.profile] = arr;
        return Promise.resolve({ ok: true, routing: { profiles: routerState.routing.profiles } });
      }
      return Promise.resolve({
        ok: true,
        routing: { profiles: routerState.routing.profiles },
        profiles: {
          default: routerState.profilesView("default"),
          cheap: routerState.profilesView("cheap"),
          quality: routerState.profilesView("quality"),
        },
        pool: routerState.pool.slice(),
      });
    },
    llmGateway: (req) => {
      const op = req && req.action && req.action.op;
      calls.push(op ? "llmGateway:" + op : "llmGateway");
      if (op === "workbuddyAccount") return Promise.resolve({
        ok: true, installed: true, logged_in: true, expired: false,
        account: { uid_tail: "9f3a", uin_tail: "1234", nickname: "", nickname_encrypted: true, expires_at: Date.now() + 86400000 },
        models: [
          { id: "fast-model", name: "快速", credits: "x0.15", context_tokens: 300000 },
          { id: "pro-model", name: "专业", credits: "x1.00", context_tokens: 300000 },
          { id: "max-model", name: "旗舰", credits: "x0.53", context_tokens: 1000000 },
        ],
        models_at: Date.now(), quota: { status: "local_only", balance: null },
      });
      if (op === "agentPresets") return Promise.resolve(presetsFor());
      if (op === "createKey") {
        gwState.keys.push({ id: "k1", label: "默认", tail: "1234", requests: 0 });
        return Promise.resolve({ ok: true, id: "k1", key: "bbgw_secret_once_1234", label: "默认", status: Object.assign({}, gwState) });
      }
      if (op === "revokeKey") {
        gwState.keys = gwState.keys.map((k) => k.id === req.action.id ? Object.assign({}, k, { revoked_at: Date.now() }) : k);
        return Promise.resolve({ ok: true, status: Object.assign({}, gwState) });
      }
      if (op === "stop") { gwState.running = false; gwState.url = ""; return Promise.resolve({ ok: true, status: Object.assign({}, gwState) }); }
      if (op === "start") { gwState.running = true; gwState.url = "http://127.0.0.1:18789"; return Promise.resolve({ ok: true, status: Object.assign({}, gwState) }); }
      return Promise.resolve(Object.assign({ ok: true }, gwState));
    },
    llmAccounts: (req) => {
      const op = req && req.action && req.action.op;
      calls.push(op ? "llmAccounts:" + op : "llmAccounts");
      const accounts = [
        { id: "a1", provider_id: "agnes", label: "work", masked_key: "sk-…aaa", models: 2, state: "ready" },
        { id: "a2", provider_id: "agnes", label: "backup", masked_key: "sk-…bbb", models: 2, state: "cooldown", cooldown_until: Date.now() + 60000, last_error_code: "rate_limited" },
      ];
      if (op === "reset") accounts[1].state = "ready";
      return Promise.resolve({ ok: true, accounts: accounts.slice() });
    },
    localAgentsProbe: () => {
      calls.push("localAgentsProbe");
      return Promise.resolve({ ok: true, agents: [
        { id: "claude", status: "ready", version: "1.2.3" },
        { id: "pi", status: "not_found" },
        { id: "codex", status: "not_found" },
        { id: "opencode", status: "not_found" },
      ] });
    },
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
    llmModels: (id, opts) => {
      calls.push("llmModels:" + id + (opts && opts.force ? ":force" : ""));
      return Promise.resolve({ ok: true, models: [{ id: "qwen-max" }, { id: "qwen-plus" }, { id: "qwen-turbo" }], source: "live" });
    },
    secrets: {
      probeLlm: () => { calls.push("probeLlm"); return Promise.resolve({ ok: true }); },
      set: (payload) => { calls.push("secrets.set:" + Object.keys(payload || {}).join(",")); return Promise.resolve({ ok: true }); },
      remove: (key) => { calls.push("secrets.remove:" + key); return Promise.resolve({ ok: true }); },
    },
  };
  Object.assign(bits, hostOverrides || {});
  sandbox.bitbot = bits;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(SRC, ctx, { filename: "model_center.js" });
  return { sandbox: ctx, body, calls, routes, routerState, gwState };
}

async function flush(times = 12) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < times; i += 1) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
}

function makeCtx() {
  const statuses = [];
  const switches = [];
  return {
    statuses,
    switches,
    catalog: CATALOG,
    t: (k, vars) => k + (vars ? "|" + JSON.stringify(vars) : ""),
    refresh: async () => {},
    switchTo: async (provider, model) => { switches.push((provider && provider.id) + "::" + model); },
    loadModels: async () => null,
    status: (zone, text, kind) => { statuses.push({ zone, text, kind }); },
    legacyRow: () => { throw new Error("legacyRow must not be used by model_center v2"); },
  };
}

function activeTab(body) {
  const on = body.querySelector(".mc-tab.is-on");
  return on ? on.dataset.tab : "";
}
function paneTab(body) {
  const p = body.querySelector(".mc-pane");
  return p ? p.dataset.tab : "";
}
function clickTab(body, id) {
  const t = body.querySelector('.mc-tab[data-tab="' + id + '"]');
  if (t) t.click();
  return Boolean(t);
}

async function run() {
  process.stdout.write("prove_model_center_tabs (v2 五页签)\n");

  /* ===== 场景 1：默认进「选用」页 + 更换模型选择器 ===== */
  let s1 = makeSandbox();
  let ctx1 = makeCtx();
  s1.sandbox.__bbModelCenter.render(ctx1);
  await flush();

  const tabs = s1.body.querySelectorAll(".mc-tab");
  ok("T-01a 顶栏五个页签（models / providers / routing / gateway / usage）", tabs.length === 5 &&
    tabs.map((b) => b.dataset.tab).join(",") === "models,providers,routing,gateway,usage", tabs.map((b) => b.dataset.tab).join(","));
  ok("T-01b 默认选中「选用」，pane 跟着是 models", activeTab(s1.body) === "models" && paneTab(s1.body) === "models", activeTab(s1.body) + "/" + paneTab(s1.body));
  ok("T-01c 页签条右侧有整页刷新图标钮（无文字按钮）", Boolean(s1.body.querySelector(".mc-tab-acts .mc-icon-btn")));

  const hero = s1.body.querySelector(".mc-card.mc-hero");
  ok("T-02a 选用页第一张卡是 BitBot 对话 hero", Boolean(hero));
  ok("T-02b hero 显示当前模型名 + 已连接徽章", Boolean(hero) && hero.querySelector(".mc-hero-name").textContent === "agnes-1" &&
    hero.querySelector(".mc-pill[data-kind=\"ok\"]").textContent.startsWith("modelConnected"));
  ok("T-02c hero meta 写 label + provider::model", Boolean(hero) && hero.querySelector(".mc-hero-meta").textContent.includes("agnes::agnes-1"));
  ok("T-02d hero 有「测试当前模型」与主 CTA「更换模型」，且默认无选择器", Boolean(hero) &&
    Boolean(hero.querySelector(".mc-hero-test")) && Boolean(hero.querySelector(".mc-btn-primary.mc-hero-change")) &&
    !s1.body.querySelector(".mc-picker"));
  ok("T-02e 选用页还有 Agent 卡（.mc-agents-body）与指向路由页的提示", Boolean(s1.body.querySelector(".mc-card.mc-agents .mc-agents-body")) &&
    s1.body.textContent.includes("mcChatRouteHint"));

  hero.querySelector(".mc-hero-change").click();
  await flush();
  ok("T-03a 点「更换模型」→ 内联选择器出现，带搜索框与按供应商分组的行", Boolean(s1.body.querySelector(".mc-picker")) &&
    Boolean(s1.body.querySelector('input[data-fk="picker-q"]')) &&
    s1.body.querySelectorAll(".mc-pick-group").length === 2 && s1.body.querySelectorAll(".mc-pick-row").length === 3);
  ok("T-03b 当前模型行有 is-on + 当前徽章；未登录行挂未配置徽章", Boolean(s1.body.querySelector('.mc-pick-row.is-on[data-key="agnes::agnes-1"]')) &&
    s1.body.querySelector('.mc-pick-row[data-key="qwen::qwen-max"]').textContent.includes("modelUnconfigured"));
  const q = s1.body.querySelector('input[data-fk="picker-q"]');
  q.value = "qwen";
  q.fire("input");
  await flush();
  ok("T-03c 搜索框输入 qwen → 只剩 qwen 行", s1.body.querySelectorAll(".mc-pick-row").length === 1 &&
    s1.body.querySelector(".mc-pick-row").dataset.key === "qwen::qwen-max");
  s1.body.querySelector(".mc-pick-row").click();
  await flush();
  ok("T-03d 点未登录行 → 跳供应商页、展开该家并聚焦密钥框", paneTab(s1.body) === "providers" &&
    Boolean(s1.body.querySelector('.mc-prov[data-provider-id="qwen"][data-open="on"]')) &&
    (() => { const i = s1.body.querySelector('input[data-fk="prov-key-qwen"]'); return Boolean(i && i._focused); })());

  /* 切回选用，测已登录行真调 switchTo */
  clickTab(s1.body, "models");
  await flush();
  s1.body.querySelector(".mc-hero-change").click();
  await flush();
  s1.body.querySelector('.mc-pick-row[data-key="agnes::agnes-2"]').click();
  await flush();
  ok("T-03e 点已登录行 → 真调 switchTo({id}, model) 并收起选择器", ctx1.switches.includes("agnes::agnes-2") &&
    !s1.body.querySelector(".mc-picker"));
  s1.body.querySelector(".mc-hero-test").click();
  await flush();
  ok("T-03f 点「测试当前模型」→ 真调 secrets.probeLlm 并给出结果提示", s1.calls.includes("probeLlm") &&
    Boolean(s1.body.querySelector(".mc-hero .mc-note[data-kind=\"ok\"]")));

  /* ===== 场景 2：Agent 列表 + 片段 + 换模型 ===== */
  const agentRows = s1.body.querySelectorAll(".mc-agent-row");
  ok("T-04a 四个 Agent 一行一个，仅已安装的 claude 有下拉与「接入片段」", agentRows.length === 4 &&
    agentRows[0].dataset.agent === "claude" && agentRows[0].dataset.installed === "on" &&
    Boolean(agentRows[0].querySelector(".mc-agent-model")) && Boolean(agentRows[0].querySelector(".mc-agent-more")) &&
    agentRows[1].dataset.installed === "off" && !agentRows[1].querySelector(".mc-agent-model"));
  const sel = agentRows[0].querySelector(".mc-agent-model");
  ok("T-04b 模型下拉首项 default / cheap / quality + 已登录模型池分组", sel.children[0].value === "default" &&
    sel.children[1].value === "cheap" && sel.children[2].value === "quality" &&
    sel.children[3].tagName === "OPTGROUP" && sel.children[3].children.length === 2);

  agentRows[0].querySelector(".mc-agent-more").click();
  await flush();
  const snip = s1.body.querySelector(".mc-agent-snippet");
  ok("T-05 展开接入片段 → pre.mc-gw-agent-snippet + 复制按钮 + 协议徽章", Boolean(snip) &&
    Boolean(snip.querySelector("pre.mc-gw-agent-snippet")) && snip.querySelector("pre.mc-gw-agent-snippet").textContent === "claude::default" &&
    Boolean(snip.querySelector(".mc-gw-agent-copy")) && Boolean(snip.querySelector(".mc-pill")));

  const sel2 = s1.body.querySelector(".mc-agent-model");
  sel2.value = "cheap";
  sel2.fire("change");
  await flush();
  ok("T-06 给 claude 换模型 → 真调 llmAgentRoutes set，回来后下拉值 = cheap", s1.calls.includes("llmAgentRoutes:set") &&
    s1.routes.claude === "cheap" && s1.body.querySelector(".mc-agent-model").value === "cheap" &&
    ctx1.statuses.some((x) => x.text === "mcAgentModelSaved"));

  /* ===== 场景 3：供应商页（新沙箱，走干净展开路径） ===== */
  const s3 = makeSandbox();
  const ctx3 = makeCtx();
  s3.sandbox.__bbModelCenter.render(ctx3);
  await flush();
  clickTab(s3.body, "providers");
  await flush();
  s1 = s3; ctx1 = ctx3;
  ok("T-07a 供应商页：默认只列已配置的 1 家 + 未配置收进「更多」折叠钮 + 「＋ 添加供应商」主按钮", paneTab(s1.body) === "providers" &&
    s1.body.querySelectorAll(".mc-prov-list .mc-prov").length === 1 &&
    Boolean(s1.body.querySelector(".mc-prov-more")) && s1.body.querySelector(".mc-prov-more").textContent.includes("mcProvMoreUnconfigured") &&
    s1.body.textContent.includes("mcProvAdd") && Boolean(s1.body.querySelector(".mc-btn-primary.mc-prov-add")));
  s1.body.querySelector(".mc-prov-more").click();
  await flush();
  ok("T-07a2 点「更多未配置的供应商」→ qwen 行出现，折叠文案切到 mcProvLessUnconfigured", s1.body.querySelectorAll(".mc-prov-list .mc-prov").length === 2 &&
    Boolean(s1.body.querySelector('.mc-prov[data-provider-id="qwen"]')) &&
    s1.body.querySelector(".mc-prov-more").textContent.includes("mcProvLessUnconfigured"));
  const qwenHead = s1.body.querySelector('.mc-prov[data-provider-id="qwen"] .mc-prov-head');
  qwenHead.click();
  ok("T-07b 展开 qwen（展开瞬间先用声明清单）→ 2 个模型 chips + 密钥输入 + 保存按钮", Boolean(s1.body.querySelector('.mc-prov[data-provider-id="qwen"][data-open="on"]')) &&
    s1.body.querySelectorAll('.mc-prov[data-provider-id="qwen"] .mc-chip').length === 2 &&
    Boolean(s1.body.querySelector('input[data-fk="prov-key-qwen"]')) &&
    Boolean(s1.body.querySelector('.mc-prov[data-provider-id="qwen"] .mc-prov-save')));
  await flush();
  ok("T-07c 展开即拉实时清单（未传 force）→ 回来后 chips 换成本地 3 个 + 实时来源徽章", s1.calls.includes("llmModels:qwen") &&
    s1.body.querySelectorAll('.mc-prov[data-provider-id="qwen"] .mc-chip').length === 3 &&
    s1.body.querySelector('.mc-prov[data-provider-id="qwen"] .mc-prov-subhead .mc-pill').dataset.kind === "ok");
  const keyIn = s1.body.querySelector('input[data-fk="prov-key-qwen"]');
  keyIn.value = "sk-qwen-demo";
  keyIn.fire("input");
  s1.body.querySelector('.mc-prov[data-provider-id="qwen"] .mc-prov-save').click();
  await flush();
  ok("T-07d 保存密钥 → 真调 secrets.set(key_env) 并刷新实时清单", s1.calls.includes("secrets.set:BITBOT_LLM_QWEN_API_KEY") &&
    s1.calls.includes("llmModels:qwen:force") &&
    Boolean(s1.body.querySelector('.mc-prov[data-provider-id="qwen"] .mc-note[data-kind="ok"]')));
  ok("T-07e 刷新后模型 chips 用实时清单（3 个）并挂实时来源徽章", s1.body.querySelectorAll('.mc-prov[data-provider-id="qwen"] .mc-chip').length === 3 &&
    s1.body.querySelector('.mc-prov[data-provider-id="qwen"] .mc-prov-subhead .mc-pill').dataset.kind === "ok");
  /* 已连接行：移除密钥 */
  s1.body.querySelector('.mc-prov[data-provider-id="agnes"] .mc-prov-head').click();
  await flush();
  ok("T-07f 已配置密钥的行有「移除密钥」没有输入框", Boolean(s1.body.querySelector('.mc-prov[data-provider-id="agnes"] .mc-prov-clear')) &&
    !s1.body.querySelector('input[data-fk="prov-key-agnes"]'));
  s1.body.querySelector('.mc-prov[data-provider-id="agnes"] .mc-prov-clear').click();
  await flush();
  ok("T-07g 移除密钥 → 真调 secrets.remove(key_env)", s1.calls.includes("secrets.remove:BITBOT_LLM_AGNES_API_KEY"));

  /* ===== 场景 4：添加供应商（本机源 + 自定义端点） ===== */
  s1.body.querySelector(".mc-prov-add").click();
  await flush();
  const addCard = s1.body.querySelector(".mc-card.mc-addprov");
  ok("T-08a 点「添加供应商」→ 展开添加卡（再点收起的文案切到 mcProvAddClose）", Boolean(addCard) &&
    s1.body.querySelector(".mc-prov-add").textContent === "mcProvAddClose" && s1.calls.includes("llmLocalSources"));
  const svcBody = s1.body.querySelector('.mc-local-body[data-kind="service"]');
  const credBody = s1.body.querySelector('.mc-local-body[data-kind="credential"]');
  ok("T-08b 本机源按「本机服务 / 本机账号」两组渲染（2 + 2）", Boolean(svcBody) && Boolean(credBody) &&
    svcBody.querySelectorAll(".mc-local-row").length === 2 && credBody.querySelectorAll(".mc-local-row").length === 2);
  const ollama = svcBody.querySelector('.mc-local-row[data-source="ollama"]');
  ok("T-08c linked 且 stale 的 ollama 行：差异计数 + 同步按钮 + 不支持工具提示",
    Boolean(ollama) && ollama.textContent.includes("mcLocalSyncAdded") && ollama.textContent.includes("mcLocalSyncRemoved") &&
    Boolean(ollama.querySelector(".mc-local-caps")) && ollama.textContent.includes("mcLocalNoTools") &&
    Boolean(ollama.querySelector(".mc-local-act")));
  const wb = credBody.querySelector('.mc-local-row[data-source="workbuddy"]');
  const db = credBody.querySelector('.mc-local-row[data-source="doubao"]');
  ok("T-08d 账号源：未登录行无按钮，可接入行有主按钮 mc-local-act", Boolean(wb) && !wb.querySelector(".mc-local-act") &&
    Boolean(db) && db.querySelector(".mc-local-act").className.includes("mc-btn-primary mc-local-act"));
  ollama.querySelector(".mc-local-act").click();
  await flush();
  ok("T-08e 点「同步模型」→ 真调 llmLocalSources sync + 状态提示 + 差异消失", s1.calls.includes("llmLocalSources:sync:ollama") &&
    ctx1.statuses.some((x) => x.text === "mcLocalSyncOk") &&
    !s1.body.querySelector('.mc-local-row[data-source="ollama"]').textContent.includes("mcLocalSyncAdded"));

  ok("T-09a 自定义端点默认关闭：只有启用按钮 + 风险说明，没有表单", Boolean(addCard) &&
    Boolean(s1.body.querySelector(".mc-exp-warn")) && !s1.body.querySelector(".mc-exp-form") &&
    s1.body.querySelector(".mc-exp-body").textContent.includes("mcExpRisk"));
  const expEnable = s1.body.querySelectorAll(".mc-exp-acts .mc-btn").map((b) => b)[0];
  expEnable.click();
  await flush();
  ok("T-09b 点启用 → 真调 llmExperimental enable(accept_risk)，出现表单 4 字段", s1.calls.includes("llmExperimental:enable") &&
    Boolean(s1.body.querySelector(".mc-exp-form")) && s1.body.querySelectorAll(".mc-exp-form .mc-exp-field").length === 4 &&
    Boolean(s1.body.querySelector('input[data-fk="exp-token"]')) && Boolean(s1.body.querySelector('input[data-fk="exp-base_url"]')));
  ok("T-09c 启用后显示「导入」与「关闭」两个动作", s1.body.querySelectorAll(".mc-exp-acts .mc-btn").length === 1 &&
    s1.body.querySelector(".mc-exp-form-acts .mc-btn-primary") !== null);

  /* ===== 场景 5：路由页 ===== */
  clickTab(s1.body, "routing");
  await flush();
  ok("T-10a 路由页 = 三张路由组卡 + 链卡 + 模型池卡", paneTab(s1.body) === "routing" &&
    s1.body.querySelectorAll(".mc-groups .mc-group").length === 3 &&
    Boolean(s1.body.querySelector(".mc-card.mc-chain-card")) && Boolean(s1.body.querySelector(".mc-card.mc-pool")));
  ok("T-10b 默认选中 default 组，三卡含成员数 / 策略 / 当前回退说明", activeTab(s1.body) === "routing" &&
    s1.body.querySelector('.mc-group[data-profile="default"]').classList.contains("is-on") &&
    s1.body.querySelector(".mc-sec-sub").textContent === "mcCurrentFallback");
  ok("T-10b2 路由组卡头部把名称与成员数收在同一行，减少大卡留白", Boolean(s1.body.querySelector(".mc-group .mc-group-head .mc-group-name")) &&
    Boolean(s1.body.querySelector(".mc-group .mc-group-head .mc-group-count")));
  s1.body.querySelector('.mc-group[data-profile="cheap"]').click();
  await flush();
  ok("T-10c 点 cheap 组 → 选中态切过去", s1.body.querySelector('.mc-group[data-profile="cheap"]').classList.contains("is-on") &&
    !s1.body.querySelector('.mc-group[data-profile="default"]').classList.contains("is-on"));
  s1.body.querySelector('.mc-group[data-profile="default"]').click();
  await flush();
  const chainRows = s1.body.querySelectorAll(".mc-chain-row");
  ok("T-10d default 链 = 主选 agnes-1 + 备用 agnes-2（带 is-current / 角色徽章）", chainRows.length === 2 &&
    chainRows[0].dataset.role === "primary" && chainRows[0].classList.contains("is-current") &&
    chainRows[1].dataset.role === "backup" && chainRows[1].querySelectorAll(".mc-chain-acts .mc-icon-btn").length === 3);
  const backupBtns = chainRows[1].querySelectorAll(".mc-chain-acts .mc-icon-btn");
  ok("T-10e 备用行排序钮边界：已在末位时下移 disabled，上移/移除可用", backupBtns[0].disabled === false && backupBtns[1].disabled === true && backupBtns[2].disabled === false);
  backupBtns[0].click();
  await flush();
  ok("T-10f 点备用行上移 → 真调 llmRouter move(dir=up)", s1.calls.includes("llmRouter:move:default") &&
    s1.calls.includes("llmRouter"));
  const backupRow2 = s1.body.querySelector('.mc-chain-row[data-role="backup"]');
  ok("T-10f2 上移后备用行仍是 agnes-2（mock 已交换顺序）", Boolean(backupRow2) && backupRow2.dataset.key === "agnes::agnes-2");
  backupRow2.querySelectorAll(".mc-chain-acts .mc-icon-btn")[2].click();
  await flush();
  ok("T-10f3 点备用行移除 → 真调 llmRouter remove，该条降级为自动兜底（role=auto）",
    s1.calls.includes("llmRouter:remove:default") &&
    Boolean(s1.body.querySelector('.mc-chain-row[data-key="agnes::agnes-2"][data-role="auto"]')));
  const poolRows = s1.body.querySelectorAll(".mc-pool-row");
  ok("T-10g 模型池 3 行：当前行只有徽章；已登录非当前行给「设为当前 / 加为备用」；未登录行给「登录」",
    poolRows.length === 3 &&
    !poolRows[0].querySelector(".mc-pool-acts .mc-btn") &&
    Boolean(poolRows[1].querySelector(".mc-pool-set")) && Boolean(poolRows[1].querySelector(".mc-pool-rule")) &&
    Boolean(poolRows[2].querySelector(".mc-pool-login")) && !poolRows[2].querySelector(".mc-pool-set"));
  poolRows[1].querySelector(".mc-pool-rule").click();
  await flush();
  ok("T-10h 点「加为备用」→ 真调 llmRouter add(default, agnes::agnes-2)，按钮变「移出规则」",
    s1.calls.includes("llmRouter:add:default") &&
    s1.body.querySelectorAll(".mc-pool-row")[1].querySelector(".mc-pool-rule").textContent === "mcRemoveRule");
  const poolSet = s1.body.querySelectorAll(".mc-pool-row")[1].querySelector(".mc-pool-set");
  poolSet.click();
  await flush();
  ok("T-10i 点「设为当前」→ 真调 switchTo", ctx1.switches.includes("agnes::agnes-2"));

  /* ===== 场景 6：网关页 ===== */
  clickTab(s1.body, "gateway");
  await flush();
  ok("T-11a 网关页：状态条（运行中 + url）+ 累计统计 + 停/启按钮", paneTab(s1.body) === "gateway" &&
    Boolean(s1.body.querySelector(".mc-gw-strip")) &&
    s1.body.querySelector(".mc-gw-url").textContent === "http://127.0.0.1:18789" &&
    s1.body.textContent.includes("mcGwStats") && Boolean(s1.body.querySelector(".mc-gw-act")));
  const gwSecs = s1.body.querySelectorAll(".mc-gw-sec");
  ok("T-11b 同一张卡内三段（网关 / 出口密钥 / 多账号会话）平铺，不再 details 折叠", gwSecs.length === 2 &&
    Boolean(s1.body.querySelector(".mc-gw-key-sec .mc-gw-addkey")) &&
    Boolean(s1.body.querySelector(".mc-gw-acct-sec .mc-gw-acct-list")) &&
    s1.body.querySelectorAll(".mc-gw-acct").length === 2);
  ok("T-11b2 网关两个分区收进 .mc-gw-grid 两栏布局，不再上下拉长", Boolean(s1.body.querySelector(".mc-gw-grid .mc-gw-key-sec")) &&
    Boolean(s1.body.querySelector(".mc-gw-grid .mc-gw-acct-sec")));
  ok("T-11c 账号会话：cooldown 行挂「重试」、ready 行无按钮", Boolean(s1.body.querySelector('.mc-gw-acct[data-state="cooldown"] .mc-btn')) &&
    !s1.body.querySelector('.mc-gw-acct[data-state="ready"] .mc-btn'));
  s1.body.querySelector(".mc-gw-addkey").click();
  await flush();
  ok("T-11d 新建出口密钥 → 真调 createKey，一次性明文显示在 .mc-gw-newkey", s1.calls.includes("llmGateway:createKey") &&
    Boolean(s1.body.querySelector(".mc-gw-newkey")) &&
    s1.body.querySelector(".mc-gw-newkey input").value === "bbgw_secret_once_1234");
  s1.body.querySelector(".mc-gw-newkey .mc-btn").click();
  await flush();
  ok("T-11e 点「我已保存」→ 明文收起，密钥行列表出现 + 吊销按钮", !s1.body.querySelector(".mc-gw-newkey") &&
    s1.body.querySelectorAll(".mc-gw-key").length === 1 && Boolean(s1.body.querySelector(".mc-gw-key .mc-btn")));
  s1.body.querySelector(".mc-gw-key .mc-btn").click();
  await flush();
  ok("T-11f 吊销密钥 → 真调 revokeKey，已吊销行不再占列表，只留一行隐藏计数", s1.calls.includes("llmGateway:revokeKey") &&
    s1.body.querySelectorAll(".mc-gw-key").length === 0 &&
    Boolean(s1.body.querySelector(".mc-gw-key-sec .mc-gw-hidden")) &&
    s1.body.querySelector(".mc-gw-key-sec .mc-gw-hidden").textContent.includes("mcGwRevokedHidden"));
  s1.body.querySelector(".mc-gw-hero-acts .mc-gw-act").click();
  await flush();
  ok("T-11g 停网关后状态变未运行，按钮切回「启动本机网关」(primary)", s1.calls.includes("llmGateway:stop") &&
    !s1.body.querySelector(".mc-gw-url") && s1.body.querySelector(".mc-gw-hero-acts .mc-btn-primary") !== null);
  const retryBtn = s1.body.querySelector('.mc-gw-acct[data-state="cooldown"] .mc-btn');
  if (retryBtn) retryBtn.click();
  await flush();
  ok("T-11h 点重试 → 真调 llmAccounts reset", s1.calls.includes("llmAccounts:reset"));

  /* ===== 场景 7：用量页 ===== */
  clickTab(s1.body, "usage");
  await flush();
  ok("T-12a 用量页：点开即拉 llmQuota，hero 显示额度 ¥12.50", paneTab(s1.body) === "usage" && s1.calls.includes("llmQuota") &&
    Boolean(s1.body.querySelector(".mc-acct-hero")) && s1.body.querySelector(".mc-quota-num").textContent === "¥12.50");
  ok("T-12b 账号行列表 2 行，未登录行有「登录」按钮", s1.body.querySelectorAll(".mc-acct-row").length === 2 &&
    Boolean(s1.body.querySelector('.mc-acct-row[data-signed="off"] .mc-acct-login')) &&
    !s1.body.querySelector('.mc-acct-row[data-signed="on"] .mc-acct-login'));
  ok("T-12b2 账号列表改用 .mc-acct-list 网格，标题不占网格单元", Boolean(s1.body.querySelector(".mc-account-body .mc-acct-list-title")) &&
    s1.body.querySelectorAll(".mc-acct-list .mc-acct-row").length === 2);
  const wbCard = s1.body.querySelector(".mc-card.mc-wb-usage");
  ok("T-12d 用量页 WorkBuddy 额度卡：已登录 + 账号尾号 + 3 个模型（带积分倍率）+ 本地额度说明", Boolean(wbCard) &&
    s1.calls.includes("llmGateway:workbuddyAccount") &&
    wbCard.textContent.includes("mcAccountSignedIn") && wbCard.textContent.includes("mcWbUidTail") &&
    wbCard.querySelectorAll(".mc-wb-chips .mc-pill").length === 3 &&
    wbCard.textContent.includes("x0.15") && wbCard.textContent.includes("mcWbLocalOnly"));
  s1.body.querySelector('.mc-acct-row[data-signed="off"] .mc-acct-login').click();
  await flush();
  ok("T-12c 点未登录行「登录」→ 跳供应商页、展开 qwen 并聚焦密钥框", paneTab(s1.body) === "providers" &&
    Boolean(s1.body.querySelector('.mc-prov[data-provider-id="qwen"][data-open="on"]')) &&
    (() => { const i = s1.body.querySelector('input[data-fk="prov-key-qwen"]'); return Boolean(i && i._focused); })());

  /* ===== 场景 8：Host 太旧也不炸 ===== */
  const s2 = makeSandbox({ llmRouter: undefined, llmGateway: undefined, llmAccounts: undefined, llmLocalSources: undefined, llmExperimental: undefined, localAgentsProbe: undefined, llmAgentRoutes: undefined, llmQuota: undefined });
  const ctx2 = makeCtx();
  let threw = "";
  try {
    s2.sandbox.__bbModelCenter.render(ctx2);
    await flush();
    for (const id of ["models", "providers", "routing", "gateway", "usage"]) {
      clickTab(s2.body, id);
      await flush();
      if (paneTab(s2.body) !== id) threw += "tab:" + id + " ";
    }
    s2.sandbox.__bbModelCenter.render(ctx2);
    await flush();
  } catch (e) {
    threw += String(e && e.message || e);
  }
  ok("T-13 Host 太旧（桥缺方法）时五个页签与重渲染都不抛错", threw === "", threw);

  /* ===== 静态契约 ===== */
  for (const bad of ["legacyRow", "ms-card", "mcTabConnect", "mcTabUse", "mcTabAgents", "mc-gw-fold", "mcCred"]) {
    ok("T-14 旧版残留串不再出现：" + bad, !SRC.includes(bad));
  }
  ok("T-14b 旧三页签 i18n 键已从词典删掉", (() => {
    const dict = fs.readFileSync(path.join(REPO, "hosts/desktop/i18n_dict.js"), "utf8");
    return !/\bmcTabConnect\s*:/.test(dict) && !/\bmcTabUse\s*:/.test(dict) && !/\bmcTabAgents\s*:/.test(dict);
  })());

  /* ===== CSS 作用域 ===== */
  const css = fs.readFileSync(path.join(REPO, "hosts/desktop/features/model_center.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const unscoped = [];
  for (const block of css.split("}")) {
    const head = block.split("{")[0];
    for (const raw of head.split(",")) {
      const sel = raw.trim();
      if (!sel || sel.startsWith("@")) continue;
      if (!sel.startsWith("#model-modal")) unscoped.push(sel.slice(0, 70));
    }
  }
  ok("T-15 model_center.css 每条选择器都以 #model-modal 起头（不与移动端弹窗撞名）", unscoped.length === 0, unscoped.slice(0, 6).join(" | "));
  const cno = css;
  ok("T-15b CSS 无裸 hex / !important / transition: all", (cno.match(/#[0-9a-fA-F]{3,8}\b/g) || []).length === 0 &&
    !/!important/.test(cno) && !/transition\s*:\s*all/.test(cno));

  /* ===== 场景 9：WorkBuddy 账号只读模块（第 292 轮） ===== */
  const os = require("os");
  const llmWorkbuddyAccount = require(path.join(REPO, "hosts/shared/llm_workbuddy_account.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wb-acc-"));
  fs.mkdirSync(path.join(tmp, "auth"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "cache"), { recursive: true });
  const future = Date.now() + 86400000;
  fs.writeFileSync(path.join(tmp, "auth", "workbuddy-desktop.info"), JSON.stringify({
    account: { uid: "u-123456789f3a", uin: "o-998877", nickname: { $wbEncrypted: 1, envelope: "SECRET_ENVELOPE" } },
    auth: { accessToken: { $wbEncrypted: 1, envelope: "SECRET_TOKEN" }, sessionState: "s1", expiresAt: future },
  }));
  fs.writeFileSync(path.join(tmp, "cache", "acc-product-config-v3-1.json"), JSON.stringify({
    models: [
      { id: "fast-model", name: "快速", credits: "x0.15", maxInputTokens: 300000, supportsImages: true, supportsToolCall: true },
      { id: "pro-model", name: "专业", credits: "x1.00", maxInputTokens: 300000, supportsReasoning: true },
    ],
  }));
  const wb1 = llmWorkbuddyAccount.readStatus({ home: tmp, now: Date.now() });
  const wbJson = JSON.stringify(wb1);
  ok("T-16a WorkBuddy 只读模块：读到已登录账号尾号与 2 个模型（含积分倍率）", wb1.ok && wb1.logged_in &&
    wb1.account && wb1.account.uid_tail === "9f3a" && wb1.account.nickname_encrypted === true &&
    wb1.models.length === 2 && wb1.models[0].credits === "x0.15" && wb1.models[0].context_tokens === 300000 &&
    wb1.quota.status === "local_only" && wb1.quota.balance === null);
  ok("T-16b WorkBuddy 只读模块：加密信封信密文/令牌绝不回传", !wbJson.includes("SECRET_ENVELOPE") && !wbJson.includes("SECRET_TOKEN") &&
    !/accessToken|refreshToken|envelope/.test(wbJson));
  fs.writeFileSync(path.join(tmp, "auth", "workbuddy-desktop.info"), JSON.stringify({
    account: { uid: "u-123456789f3a" },
    auth: { accessToken: { $wbEncrypted: 1, envelope: "x" }, sessionState: "s1", expiresAt: Date.now() - 1000 },
  }));
  const wb2 = llmWorkbuddyAccount.readStatus({ home: tmp, now: Date.now() });
  ok("T-16c WorkBuddy 只读模块：登录过期 → logged_in=false、expired=true、仍然列出模型", wb2.logged_in === false && wb2.expired === true && wb2.models.length === 2);
  const wb3 = llmWorkbuddyAccount.readStatus({ home: path.join(tmp, "nope"), now: Date.now() });
  ok("T-16d WorkBuddy 只读模块：缺目录不抛错，login=false / models=[]", wb3.ok === true && wb3.logged_in === false && wb3.models.length === 0);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }

  console.log("\nprove_model_center_tabs: " + pass + " pass, " + fail + " fail");
  process.exit(fail ? 1 : 0);
}

run().catch((e) => { console.error("prove_model_center_tabs crashed:", e && e.stack || e); process.exit(1); });