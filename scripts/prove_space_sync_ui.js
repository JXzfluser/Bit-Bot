#!/usr/bin/env node
"use strict";

/**
 * prove_space_sync_ui.js — 第 235 轮：设置 → 数据仓库 + 侧栏同步状态条（ADR 0018 P2 桌面 UI）。
 *
 * 用自带的最小 DOM 桩真跑 features/space_sync.js（不引第三方依赖）：
 *   SU-01 挂载：侧栏状态条在 .bb-split 前；设置多出「数据仓库」页签与 #st-space 面板（默认隐藏）
 *   SU-02 未连接：状态条「仅本机模式」(idle)；面板显示引导卡 5 步 + 密码框 + 连接主按钮
 *   SU-03 空令牌点连接：不发 IPC，直接报「请先粘贴令牌」
 *   SU-04 连接中：按钮禁用并显示「正在校验令牌并连接…」
 *   SU-05 连接成功：清空令牌输入、切到已连接视图（仓库/设备/上次同步 + 立即同步/断开），DOM 里不残留令牌
 *   SU-06 立即同步：成功给 ok 提示；network 失败给「连不上 GitHub」人话
 *   SU-07 连接失败 token_invalid：报「令牌无效或已过期」，输入框保留以便重试
 *   SU-08 断开：调 disconnect 回到仅本机模式（引导卡回来）
 *   SU-09 切语言：bitbot:lang 后页签/状态条/面板重绘成新语言
 *   SU-10 其它设置页签被点：本面板收起、页签取消激活
 *   SU-11 静态契约：三语键齐全且等量、JS 无硬编码中文/无 localStorage/无 console.log、CSS 走 token、index.html/features/index.js 接入
 *   SU-12 账号未连接视图：登录模式表单（昵称/口令/设备名，无加入码）；空昵称不发 IPC 报「请先填昵称」
 *   SU-13 登录成功（owner）：角色徽章「空间主人」+ 昵称 + 邀请成员/绑定仓库区；密码框不再留在 DOM
 *   SU-14 邀请成员：生成一次性加入码展示 + 有效时间；owner_only 失败报人话且清掉旧码
 *   SU-15 绑定仓库：空仓库不发 IPC；私有仓勾选 → allowPrivate:true；repo_not_found 报人话且保留输入
 *   SU-16 成员视图：加入码为空报错不发 IPC；加入成功显示「成员」徽章 + 成员说明、无 invite 按钮；密码不留 DOM
 *   SU-17 切英文后账号卡标题也走三语
 *   SU-18 空间成员列表：owner 登录后显示成员（角色徽章 + 「你」标记）；成员列表读取失败给一句人话且不显示旧列表
 *   SU-19 退出账号：只清控制面登录（回到登录表单 + 提示），数据仓库连接保持不变
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const UI_SRC = read("hosts/desktop/features/space_sync.js");
const CSS_SRC = read("hosts/desktop/features/space_sync.css");
const dictSrc = read("hosts/desktop/i18n_dict.js");
const DICT = new Function("window", dictSrc + "\nreturn window.__bitbotI18nDict;")({});

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 300) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };
const tick = () => new Promise((r) => setImmediate(r));
const flush = async (n = 4) => { for (let i = 0; i < n; i++) await tick(); };

/* ---------- 最小 DOM 桩 ---------- */
function makeDom() {
  const observers = [];
  class Node {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentElement = null;
      this.style = {};
      this.dataset = {};
      this.attrs = {};
      this._text = "";
      this._listeners = [];
      this.value = "";
      this.className = "";
      this.id = "";
      this.disabled = false;
      this.hidden = false;
    }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); }
    appendChild(c) { if (c.parentElement) c.parentElement.removeChild(c); c.parentElement = this; this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentElement = null; return c; }
    insertBefore(c, ref) {
      if (c.parentElement) c.parentElement.removeChild(c);
      c.parentElement = this;
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
      return c;
    }
    replaceChildren(...nodes) { for (const c of this.children) c.parentElement = null; this.children = []; for (const n of nodes) this.appendChild(n); }
    setAttribute(k, v) {
      v = String(v);
      this.attrs[k] = v;
      if (k === "id") this.id = v;
      else if (k === "class") this.className = v;
      else if (k.startsWith("data-")) {
        const d = k.slice(5).replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
        this.dataset[d] = v;
      }
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    querySelectorAll(sel) { return selectAll(this, sel); }
    querySelector(sel) { return selectAll(this, sel)[0] || null; }
    closest(sel) { return closestNode(this, sel); }
    get classList() {
      const self = this;
      const list = () => self.className.split(/\s+/).filter(Boolean);
      return {
        contains: (c) => list().includes(c),
        add: (c) => { const s = new Set(list()); s.add(c); self.className = [...s].join(" "); },
        remove: (c) => { self.className = list().filter((x) => x !== c).join(" "); },
        toggle: (c, on) => {
          const want = on === undefined ? !list().includes(c) : Boolean(on);
          if (want) self.classList.add(c); else self.classList.remove(c);
          return want;
        },
      };
    }
    addEventListener(type, fn, opts) {
      const capture = opts === true || (opts && opts.capture === true);
      const once = Boolean(opts && opts.once);
      this._listeners.push({ type, fn, capture, once });
    }
    removeEventListener(type, fn) {
      this._listeners = this._listeners.filter((l) => !(l.type === type && l.fn === fn));
    }
  }
  function matchSimple(n, part) {
    if (!n || !part) return false;
    if (part.startsWith("#")) {
      const rest = part.slice(1);
      const bits = rest.split(".");
      if (n.id !== bits[0]) return false;
      return bits.slice(1).every((c) => c === "" || n.classList.contains(c));
    }
    if (part.startsWith(".")) return part.slice(1).split(".").every((c) => c && n.classList.contains(c));
    if (/^[a-zA-Z]+$/.test(part)) return n.tagName === part.toUpperCase();
    return false;
  }
  function matchChain(n, parts) {
    if (!matchSimple(n, parts[parts.length - 1])) return false;
    let cur = n.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && !matchSimple(cur, parts[i])) cur = cur.parentElement;
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  }
  function walk(node, fn) {
    fn(node);
    for (const c of node.children) walk(c, fn);
  }
  function selectAll(root, sel) {
    const out = [];
    for (const group of String(sel).split(",")) {
      const parts = group.trim().split(/\s+/).filter(Boolean);
      if (!parts.length) continue;
      walk(root, (n) => {
        if (n === root) return;
        if (matchChain(n, parts) && !out.includes(n)) out.push(n);
      });
    }
    return out;
  }
  const doc = {
    readyState: "complete",
    createElement: (tag) => new Node(tag),
    getElementById: (id) => {
      let hit = null;
      walk(doc.body, (n) => { if (!hit && n.id === id) hit = n; });
      return hit;
    },
    querySelectorAll: (sel) => selectAll(doc.body, sel),
    querySelector: (sel) => selectAll(doc.body, sel)[0] || null,
    addEventListener: () => {},
  };
  doc.body = new Node("body");
  doc.body.doc = doc;

  function pathOf(n) { const p = []; let cur = n; while (cur) { p.unshift(cur); cur = cur.parentElement; } return p; }
  function fire(node, type, ev) {
    const e = Object.assign({ target: node, currentTarget: node }, ev || {});
    const p = pathOf(node);
    for (const n of p) {
      for (const l of [...n._listeners]) if (l.type === type && l.capture) { l.fn(e); if (l.once) n.removeEventListener(type, l.fn); }
    }
    for (const n of [...p].reverse()) {
      for (const l of [...n._listeners]) if (l.type === type && !l.capture) { l.fn(e); if (l.once) n.removeEventListener(type, l.fn); }
    }
  }
  function closestNode(node, sel) {
    let cur = node;
    while (cur) { if (matchChain(cur, sel.trim().split(/\s+/))) return cur; cur = cur.parentElement; }
    return null;
  }
  class MutationObserver {
    constructor(cb) { this.cb = cb; }
    observe(el) { observers.push({ el, cb: this.cb }); }
    disconnect() {}
  }
  return { doc, Node, MutationObserver, fire, closest: closestNode, observers, fireObservers: () => observers.forEach((o) => o.cb([], o)) };
}

function buildDom(D) {
  const body = D.doc.body;
  const footer = body.appendChild(new D.Node("div"));
  footer.id = "sidebar-footer";
  const split = footer.appendChild(new D.Node("div"));
  split.className = "bb-split";
  const sbtn = split.appendChild(new D.Node("button"));
  sbtn.id = "sidebar-settings-btn";

  const panel = body.appendChild(new D.Node("div"));
  panel.id = "settings-panel";
  panel.style.display = "none";
  const tabs = panel.appendChild(new D.Node("div"));
  tabs.id = "settings-tabs";
  const gtab = tabs.appendChild(new D.Node("button"));
  gtab.className = "settings-tab-btn";
  gtab.setAttribute("data-stab", "general");
  gtab.textContent = "GENERAL";
  const atab = tabs.appendChild(new D.Node("button"));
  atab.className = "settings-tab-btn";
  atab.setAttribute("data-stab", "account");
  atab.id = "settings-tab-account";
  atab.textContent = "ACCOUNT";
  const adv = tabs.appendChild(new D.Node("button"));
  adv.id = "settings-adv-toggle";
  const anchors = panel.appendChild(new D.Node("div"));
  anchors.id = "settings-anchors";
  const gpane = panel.appendChild(new D.Node("div"));
  gpane.id = "st-general";
  gpane.className = "settings-tab";
  gpane.style.display = "block";
  /* 第 245 轮：设置 → 账户页签（多端账号摘要卡注入处） */
  const acctPane = panel.appendChild(new D.Node("div"));
  acctPane.id = "st-account";
  acctPane.className = "settings-tab settings-tab-pane";
  acctPane.style.display = "none";
  const acctTitle = acctPane.appendChild(new D.Node("div"));
  acctTitle.className = "st-title";
  acctTitle.textContent = "ACCOUNT";
  /* 第 248 轮：账户页旧「本机配置档案」表单与通知邮箱行（验证多档案退场、只保留邮箱） */
  const acctLocalLabel = acctPane.appendChild(new D.Node("div"));
  acctLocalLabel.className = "gp-label";
  const acctLocalLabelTx = acctLocalLabel.appendChild(new D.Node("span"));
  acctLocalLabelTx.id = "gp-account-section-label";
  acctLocalLabelTx.setAttribute("data-i18n", "accountSection");
  acctLocalLabelTx.textContent = "LOCAL";
  const acctProfileRow = acctPane.appendChild(new D.Node("div"));
  acctProfileRow.className = "gp-row gp-account-row";
  const acctState = acctPane.appendChild(new D.Node("div"));
  acctState.id = "gp-account-state";
  const acctEmailRow = acctPane.appendChild(new D.Node("div"));
  acctEmailRow.className = "gp-row gp-account-email-row";
  const acctEmail = acctEmailRow.appendChild(new D.Node("input"));
  acctEmail.id = "gp-account-email";
  /* 第 246 轮：移动端远程控制弹窗（多端账号带注入点） */
  const mcModal = body.appendChild(new D.Node("div"));
  mcModal.id = "mobile-control-modal";
  mcModal.style.display = "none";
  const mcSheet = mcModal.appendChild(new D.Node("div"));
  mcSheet.className = "bb-sheet";
  const mcGrid = mcSheet.appendChild(new D.Node("div"));
  mcGrid.className = "mc-grid";
  const mcRoster = mcSheet.appendChild(new D.Node("ul"));
  mcRoster.id = "mc-roster-list";
  return { panel, tabs, gtab, atab, adv, anchors, footer, split, gpane, acctPane, acctTitle, acctProfileRow, acctState, acctEmailRow, acctEmail, sbtn, mcModal, mcSheet, mcGrid, mcRoster };
}

async function main() {
  const D = makeDom();
  const nodes = buildDom(D);
  let lang = "zh-CN";
  const T = (k, p) => {
    let s = (DICT[lang] && DICT[lang][k]) || (DICT["zh-CN"] && DICT["zh-CN"][k]) || k;
    if (p) s = s.replace(/\{(\w+)\}/g, (m, key) => (Object.prototype.hasOwnProperty.call(p, key) ? String(p[key]) : m));
    return s;
  };
  const calls = { connect: [], now: 0, disconnect: 0, status: 0 };
  let statusRes = { ok: true, connected: false, mode: "local-only", dir: "/tmp/x" };
  let connectRes = { ok: true, pull: { ok: true } };
  let nowRes = { ok: true };
  let resolvePending = null;
  const ctlCalls = { status: 0, invite: 0, join: [], login: [], bindRepo: [], members: 0, logout: 0 };
  let ctlRes = { ok: true, connected: false };
  let inviteRes = { ok: true, code: "ABCDEFGH", expires_at: "2026-12-20T05:10:00.000Z", ttl_sec: 600 };
  let joinRes = { ok: true };
  let loginRes = { ok: true };
  let bindRes = { ok: true, repo: "JXzfluser/bitbot-space", verified: false };
  const MEMBERS = [
    { id: "mem-0", name: "张三", role: "owner", createdAt: "2026-12-20T01:00:00.000Z" },
    { id: "mem-1", name: "李四", role: "member", createdAt: "2026-12-20T02:00:00.000Z" },
  ];
  let membersRes = { ok: false, code: "not_connected" };
  const CT = {
    status: async () => { ctlCalls.status++; return ctlRes; },
    invite: async () => { ctlCalls.invite++; return inviteRes; },
    members: async () => { ctlCalls.members++; return membersRes; },
    logout: async () => {
      ctlCalls.logout++;
      ctlRes = { ok: true, connected: false };
      membersRes = { ok: false, code: "not_connected" };
      return { ok: true, connected: false, repoStillConnected: true };
    },
    join: async (p) => {
      ctlCalls.join.push(p);
      if (joinRes.ok) {
        ctlRes = { ok: true, connected: true, role: "member", name: "李四", memberId: "mem-1", deviceId: "dev-x", spaceId: "space-1" };
        membersRes = { ok: true, members: MEMBERS, devices: [] };
      }
      return joinRes;
    },
    login: async (p) => {
      ctlCalls.login.push(p);
      if (loginRes.ok) {
        ctlRes = { ok: true, connected: true, role: "owner", name: "张三", memberId: "mem-0", deviceId: "dev-own", spaceId: "space-1" };
        membersRes = { ok: true, members: MEMBERS, devices: [] };
      }
      return loginRes;
    },
    bindRepo: async (p) => { ctlCalls.bindRepo.push(p); return bindRes; },
  };
  const SB = {
    status: async () => { calls.status++; return statusRes; },
    connect: (p) => {
      calls.connect.push(p);
      if (connectRes && connectRes._deferred) {
        return new Promise((res) => { resolvePending = () => res(connectRes); });
      }
      return Promise.resolve(connectRes);
    },
    now: async () => { calls.now++; return nowRes; },
    disconnect: async () => {
      calls.disconnect++;
      statusRes = { ok: true, connected: false, mode: "local-only", dir: "/tmp/x" };
      return { ok: true, connected: false, mode: "local-only" };
    },
  };
  const win = {
    bitbot: { space: { sync: SB, control: CT } },
    t: T,
    _listeners: [],
    addEventListener(type, fn) { this._listeners.push({ type, fn }); },
    dispatchEvent(ev) { (this._listeners || []).filter((l) => l.type === ev.type).forEach((l) => l.fn(ev)); },
    __bitbotOpenSettings() { nodes.panel.style.display = "flex"; nodes.gpane.style.display = "block"; },
  };
  const run = new Function("window", "document", "MutationObserver", UI_SRC);
  run(win, D.doc, D.MutationObserver);
  await flush();

  /* SU-01 */
  const strip = D.doc.getElementById("space-sync-strip");
  check(Boolean(strip) && strip.parentElement === nodes.footer && nodes.footer.children.indexOf(strip) < nodes.footer.children.indexOf(nodes.split), "SU-01 状态条挂在侧栏底部、位于设置按钮组之前");
  const tab = D.doc.getElementById("settings-tab-space");
  check(!tab, "SU-01 不再另起独立「账号与同步」页签（与账户页去重合并）");
  const pane = D.doc.getElementById("st-space");
  check(Boolean(pane) && pane.parentElement === nodes.acctPane && Boolean(pane.classList.contains("space-sync-section")) && pane.style.display !== "none", "SU-01 #st-space 已并入「账户」页签成为同步区块");

  /* SU-02 */
  check(strip.dataset.state === "idle" && strip.textContent === "" && D.doc.getElementById("space-sync-strip-tx").textContent === DICT["zh-CN"].spaceSyncLocalOnly, "SU-02 未连接时状态条显示「仅本机模式」(idle)", D.doc.getElementById("space-sync-strip-tx").textContent);
  const input0 = D.doc.getElementById("space-sync-token");
  const connectBtn0 = D.doc.getElementById("space-sync-connect");
  check(Boolean(input0) && input0.type === "password" && input0.id === "space-sync-token", "SU-02 令牌输入框是 password 类型");
  check(Boolean(connectBtn0) && pane.textContent === "" && pane.children.length > 0, "SU-02 未连接视图有引导卡与连接主按钮");
  const steps = pane.queryAll ? pane.queryAll("li") : null;
  const lis = [];
  (function walkL(n) { n.children.forEach((c) => { if (c.tagName === "LI") lis.push(c); walkL(c); }); })(pane);
  check(lis.length === 5, "SU-02 引导卡列出 5 步（PAT 指引）", lis.length);
  const txtOf = (n) => (n.textContent || "") + n.children.map(txtOf).join(" ");
  const paneText = () => txtOf(pane);
  check(paneText().includes(DICT["zh-CN"].spaceSyncGuideTitle) && paneText().includes(DICT["zh-CN"].spaceSyncTokenGuard), "SU-02 面板含引导标题与安全提示");
  const linkEl = (function findLink(n) { for (const c of n.children) { if (c.tagName === "A") return c; const r = findLink(c); if (r) return r; } return null; })(pane);
  check(Boolean(linkEl && /^https:\/\/github\.com\/settings\/personal-access-tokens\/new$/.test(linkEl.href) && linkEl.target === "_blank" && linkEl.rel.includes("noopener")), "SU-02 GitHub 令牌页链接外开且带 noopener");

  /* SU-03 */
  const beforeCalls = calls.connect.length;
  D.fire(connectBtn0, "click");
  await flush();
  check(calls.connect.length === beforeCalls, "SU-03 空令牌不调用 IPC");
  check(paneText().includes(DICT["zh-CN"].spaceSyncErrTokenMissing), "SU-03 空令牌报「请先粘贴令牌」", paneText().slice(0, 120));

  /* SU-04 / SU-05 */
  const input1 = D.doc.getElementById("space-sync-token");
  input1.value = "github_pat_supersecret_value";
  connectRes = { ok: true, pull: { ok: true }, _deferred: true };
  D.fire(D.doc.getElementById("space-sync-connect"), "click");
  await flush();
  const pendingBtn = D.doc.getElementById("space-sync-connect");
  check(Boolean(pendingBtn) && pendingBtn.disabled === true && pendingBtn.textContent === DICT["zh-CN"].spaceSyncConnecting, "SU-04 连接中按钮禁用并显示「正在校验…」", pendingBtn && pendingBtn.textContent);
  check(calls.connect.length === 1 && calls.connect[0].token === "github_pat_supersecret_value", "SU-04 connect 只提交 token 字段");
  statusRes = { ok: true, connected: true, configured: true, mode: "synced", owner: "alice", repo: "bitbot-space", fullName: "alice/bitbot-space", deviceId: "dev-abcd1234", role: "owner", lastSyncAt: "2026-12-20T04:05:00.000Z", lastError: null, conflict: false };
  resolvePending();
  await flush(6);
  const d05 = new Date("2026-12-20T04:05:00.000Z"); const hm05 = String(d05.getHours()).padStart(2, "0") + ":" + String(d05.getMinutes()).padStart(2, "0");
  check(strip.dataset.state === "ok" && D.doc.getElementById("space-sync-strip-tx").textContent.includes(hm05), "SU-05 连接成功后状态条变 ok 并显示同步时间", D.doc.getElementById("space-sync-strip-tx").textContent);
  check(!D.doc.getElementById("space-sync-token") && Boolean(D.doc.getElementById("space-sync-now")) && Boolean(D.doc.getElementById("space-sync-disconnect")), "SU-05 切到已连接视图：令牌输入框消失，出现立即同步/断开");
  const pText5 = paneText();
  check(pText5.includes("alice/bitbot-space") && pText5.includes("dev-abcd1234") && pText5.includes(DICT["zh-CN"].spaceSyncLastSyncLabel), "SU-05 已连接视图展示仓库/设备/上次同步");
  check(!pText5.includes("github_pat_supersecret_value") && !strip._text.includes("github_pat"), "SU-05 令牌不进 DOM/状态条");
  check(pText5.includes(DICT["zh-CN"].spaceSyncConnectedOk), "SU-05 显示「已连接数据仓库」成功提示");

  /* SU-06 */
  nowRes = { ok: true, pushedMessages: 0, mergedMessages: 0, localSessions: 4 };
  D.fire(D.doc.getElementById("space-sync-now"), "click");
  await flush(6);
  check(calls.now === 1 && !paneText().includes(DICT["zh-CN"].spaceSyncErrNetwork), "SU-06 立即同步成功");
  check(paneText().includes("本机 4 段对话都在 GitHub 空间里"), "SU-06a 立即同步 0/0 时明说已是最新，不让用户以为没同步", paneText().slice(-160));
  const repoLink = D.doc.getElementById("space-sync-open-repo");
  check(Boolean(repoLink) && repoLink.href === "https://github.com/alice/bitbot-space" && repoLink.target === "_blank" && repoLink.rel.includes("noopener"), "SU-06b 已连接视图给 GitHub 空间仓库链接，方便直接核对", repoLink && repoLink.href);
  nowRes = { ok: false, error: "network" };
  D.fire(D.doc.getElementById("space-sync-now"), "click");
  await flush(6);
  check(calls.now === 2 && paneText().includes(DICT["zh-CN"].spaceSyncErrNetwork), "SU-06 同步网络失败给「连不上 GitHub」人话", paneText().slice(-80));

  /* SU-07 */
  // 断开后连接失败（token_invalid）
  D.fire(D.doc.getElementById("space-sync-disconnect"), "click");
  await flush(6);
  check(calls.disconnect === 1 && strip.dataset.state === "idle" && Boolean(D.doc.getElementById("space-sync-token")), "SU-08 断开后回到仅本机模式（引导卡回来）");
  const input2 = D.doc.getElementById("space-sync-token");
  input2.value = "github_pat_bad_token";
  connectRes = { ok: false, code: "token_invalid" };
  D.fire(D.doc.getElementById("space-sync-connect"), "click");
  await flush(6);
  check(statusRes.connected === false && paneText().includes(DICT["zh-CN"].spaceSyncErrTokenInvalid), "SU-07 令牌无效报「令牌无效或已过期」");
  const input3 = D.doc.getElementById("space-sync-token");
  check(Boolean(input3) && input3.value === "github_pat_bad_token", "SU-07 失败后保留输入方便重试");

  /* SU-09 切语言 */
  lang = "en";
  win.dispatchEvent({ type: "bitbot:lang" });
  await flush(2);
  check(!D.doc.getElementById("settings-tab-space") && D.doc.getElementById("space-sync-strip-tx").textContent === DICT.en.spaceSyncLocalOnly && paneText().includes(DICT.en.spaceSyncConnectBtn) && paneText().includes(DICT.en.spaceSyncSectionTitle), "SU-09 切语言后状态条/合并区块重绘为英文（无独立页签）", [D.doc.getElementById("space-sync-strip-tx").textContent]);
  lang = "zh-CN";
  win.dispatchEvent({ type: "bitbot:lang" });
  await flush(2);

  /* SU-10 其它页签被点 → 只由账户页承载，切换后账户页隐藏；点状态条直接回账户页 */
  D.fire(strip, "click");
  await flush(4);
  check(nodes.acctPane.style.display === "block" && nodes.atab.classList.contains("active") && nodes.panel.style.display === "flex" && pane.style.display !== "none", "SU-10 点状态条打开设置并落到「账户」页签的同步区块");
  D.fire(nodes.gtab, "click");
  await flush(2);
  check(nodes.acctPane.style.display === "none", "SU-10 点其它页签后账户页隐藏");

  /* SU-12 账号未连接视图（登录模式） */
  const submitBtn0 = D.doc.getElementById("space-acct-submit");
  check(Boolean(D.doc.getElementById("space-acct-mode-login")) && Boolean(D.doc.getElementById("space-acct-mode-join")) && Boolean(submitBtn0) && submitBtn0.textContent === DICT["zh-CN"].spaceSyncLoginBtn, "SU-12 未连接控制面显示账号卡：登录/加入码两个模式 + 登录主按钮", submitBtn0 && submitBtn0.textContent);
  check(Boolean(D.doc.getElementById("space-acct-name")) && Boolean(D.doc.getElementById("space-acct-pass")) && D.doc.getElementById("space-acct-pass").type === "password" && Boolean(D.doc.getElementById("space-acct-device")) && !D.doc.getElementById("space-acct-code"), "SU-12 登录模式有昵称/密码框/设备名，无加入码输入框");
  D.fire(submitBtn0, "click");
  await flush();
  check(ctlCalls.login.length === 0 && paneText().includes(DICT["zh-CN"].spaceSyncErrNameRequired), "SU-12 空昵称不发 IPC，报「请先填昵称」", paneText().slice(-60));

  /* SU-13 登录成功（owner 视图） */
  D.doc.getElementById("space-acct-name").value = "张三";
  D.doc.getElementById("space-acct-pass").value = "correct-horse-battery-1";
  D.doc.getElementById("space-acct-device").value = "桌面 · 测试";
  D.fire(D.doc.getElementById("space-acct-submit"), "click");
  await flush(6);
  check(ctlCalls.login.length === 1 && ctlCalls.login[0].name === "张三" && ctlCalls.login[0].password === "correct-horse-battery-1" && ctlCalls.login[0].deviceName === "桌面 · 测试", "SU-13 登录只提交昵称/口令/设备名", ctlCalls.login[0]);
  check(paneText().includes(DICT["zh-CN"].spaceSyncRoleOwner) && paneText().includes("张三") && Boolean(D.doc.getElementById("space-invite-btn")) && Boolean(D.doc.getElementById("space-bind-repo-btn")), "SU-13 登录成功显示空间主人徽章 + 邀请成员/绑定仓库区");
  check(!D.doc.getElementById("space-acct-pass") && !paneText().includes("correct-horse-battery-1"), "SU-13 密码框已销毁、DOM 不残留口令");
  check(paneText().includes(DICT["zh-CN"].spaceSyncLoggedInOk), "SU-13 显示「已登录账号」提示");

  /* SU-20 账号体现：侧栏底栏头像首字+昵称+角色；设置 → 账户页签顶部多端账号摘要卡 */
  {
    const av = D.doc.getElementById("space-sync-avatar");
    const role = D.doc.getElementById("space-sync-strip-role");
    check(strip.dataset.state === "idle" && D.doc.getElementById("space-sync-strip-tx").textContent === "张三" && Boolean(av) && av.hidden === false && av.textContent === "张" && Boolean(role) && role.hidden === false && role.textContent === DICT["zh-CN"].spaceSyncRoleOwner, "SU-20 登录后侧栏底栏显示头像首字+昵称+空间主人", { state: strip.dataset.state, tx: D.doc.getElementById("space-sync-strip-tx").textContent, av: av && av.textContent, role: role && role.textContent });
    check(strip.getAttribute("title").includes("张三") && strip.getAttribute("title").includes(DICT["zh-CN"].spaceSyncRoleOwner) && strip.getAttribute("aria-label").includes(DICT["zh-CN"].tabSpaceRepo), "SU-20 状态条 title/aria 带账号与角色", strip.getAttribute("title"));
    const box = D.doc.getElementById("space-account-summary");
    const boxTxt = box ? (box.textContent || "") + box.children.map(txtOf).join(" ") : "";
    check(Boolean(box) && box.parentElement === nodes.acctPane && box.previousElementSibling === undefined && nodes.acctPane.children.indexOf(box) === nodes.acctPane.children.indexOf(nodes.acctTitle) + 1, "SU-20 多端账号卡挂在设置「账户」页签标题下方");
    check(boxTxt.includes(DICT["zh-CN"].spaceSyncAcctSummaryTitle) && boxTxt.includes("张三") && boxTxt.includes(DICT["zh-CN"].spaceSyncRoleOwner) && boxTxt.includes(DICT["zh-CN"].spaceSyncAcctNoRepoHint), "SU-20 账户页签显示多端账号：头像/昵称/空间主人/未连仓库提示", boxTxt.slice(0, 160));
    const mg = D.doc.getElementById("space-account-manage");
    check(!mg, "SU-20 账号摘要卡不再重复放「管理账号与同步」按钮");
    check(pane.parentElement === nodes.acctPane && nodes.acctPane.children.indexOf(pane) === nodes.acctPane.children.indexOf(box) + 1, "SU-20 同步区块紧跟在多端账号摘要卡下方，同页可管理");
  }

  /* SU-14 邀请成员 */
  D.fire(D.doc.getElementById("space-invite-btn"), "click");
  await flush(4);
  const codeEl = D.doc.getElementById("space-invite-code");
  check(ctlCalls.invite === 1 && Boolean(codeEl) && codeEl.textContent === "ABCDEFGH", "SU-14 生成加入码并展示 8 位码", codeEl && codeEl.textContent);
  check(paneText().includes("05:10") || paneText().includes("13:10") || /:/.test(DICT["zh-CN"].spaceSyncInviteOnce), "SU-14 加入码附有效时间提示");
  inviteRes = { ok: false, code: "owner_only" };
  D.fire(D.doc.getElementById("space-invite-btn"), "click");
  await flush(4);
  check(ctlCalls.invite === 2 && paneText().includes(DICT["zh-CN"].spaceSyncErrOwnerOnly) && !D.doc.getElementById("space-invite-code"), "SU-14 owner_only 失败报人话并清掉旧加入码", paneText().slice(-80));
  inviteRes = { ok: true, code: "ABCDEFGH", expires_at: "2026-12-20T05:10:00.000Z", ttl_sec: 600 };

  /* SU-15 绑定仓库 */
  D.fire(D.doc.getElementById("space-bind-repo-btn"), "click");
  await flush(4);
  check(ctlCalls.bindRepo.length === 0 && paneText().includes(DICT["zh-CN"].spaceSyncErrRepoMissing), "SU-15 空仓库不发 IPC，报「请先填仓库名」");
  D.doc.getElementById("space-bind-repo").value = "JXzfluser/bitbot-space";
  D.doc.getElementById("space-bind-private").checked = true;
  D.fire(D.doc.getElementById("space-bind-repo-btn"), "click");
  await flush(4);
  check(ctlCalls.bindRepo.length === 1 && ctlCalls.bindRepo[0].repo === "JXzfluser/bitbot-space" && ctlCalls.bindRepo[0].allowPrivate === true, "SU-15 绑定仓库：私有仓勾选 → allowPrivate:true", ctlCalls.bindRepo[0]);
  check(paneText().includes(DICT["zh-CN"].spaceSyncBoundPrivateOk) && paneText().includes(DICT["zh-CN"].spaceSyncBoundRepoLabel), "SU-15 绑定成功显示「私有仓未公开核验」+ 当前绑定");
  bindRes = { ok: false, code: "repo_not_found" };
  D.fire(D.doc.getElementById("space-bind-repo-btn"), "click");
  await flush(4);
  check(paneText().includes(DICT["zh-CN"].spaceSyncErrRepoNotFound) && D.doc.getElementById("space-bind-repo") && D.doc.getElementById("space-bind-repo").value === "JXzfluser/bitbot-space", "SU-15 repo_not_found 报人话且保留输入", paneText().slice(-80));
  bindRes = { ok: true, repo: "JXzfluser/bitbot-space", verified: false };

  /* SU-16 成员加入流程 */
  ctlRes = { ok: true, connected: false };
  await win.__spaceSyncRefresh();
  await flush(4);
  D.fire(D.doc.getElementById("space-acct-mode-join"), "click");
  await flush(2);
  check(Boolean(D.doc.getElementById("space-acct-code")) && D.doc.getElementById("space-acct-submit").textContent === DICT["zh-CN"].spaceSyncJoinBtn, "SU-16 切到加入码模式：出现加入码框 + 加入空间按钮");
  D.doc.getElementById("space-acct-code").value = "";
  D.doc.getElementById("space-acct-name").value = "李四";
  D.doc.getElementById("space-acct-pass").value = "correct-horse-battery-1";
  D.fire(D.doc.getElementById("space-acct-submit"), "click");
  await flush(4);
  check(ctlCalls.join.length === 0 && paneText().includes(DICT["zh-CN"].spaceSyncErrCodeMissing), "SU-16 空加入码不发 IPC，报「请先填加入码」");
  D.doc.getElementById("space-acct-code").value = "ABCDEFGH";
  D.doc.getElementById("space-acct-device").value = "手机 · 李四";
  D.fire(D.doc.getElementById("space-acct-submit"), "click");
  await flush(6);
  check(ctlCalls.join.length === 1 && ctlCalls.join[0].code === "ABCDEFGH" && ctlCalls.join[0].name === "李四" && ctlCalls.join[0].deviceName === "手机 · 李四", "SU-16 join 提交加入码/昵称/口令/设备名", ctlCalls.join[0]);
  check(paneText().includes(DICT["zh-CN"].spaceSyncRoleMember) && paneText().includes(DICT["zh-CN"].spaceSyncMemberHint) && !D.doc.getElementById("space-invite-btn"), "SU-16 加入后显示成员徽章与说明、无邀请按钮");
  check(paneText().includes(DICT["zh-CN"].spaceSyncJoinedOk) && !D.doc.getElementById("space-acct-pass"), "SU-16 显示「已加入空间」，密码框已销毁");

  /* SU-17 切英文账号卡走三语 */
  lang = "en";
  win.dispatchEvent({ type: "bitbot:lang" });
  await flush(2);
  check(paneText().includes(DICT.en.spaceSyncAccountTitle) && paneText().includes(DICT.en.spaceSyncRoleMember) && paneText().includes(DICT.en.spaceSyncMemberHint), "SU-17 切英文后账号卡标题/角色/说明走英文");
  lang = "zh-CN";
  win.dispatchEvent({ type: "bitbot:lang" });
  await flush(2);

  /* SU-18 空间成员列表（owner 登录后） */
  ctlRes = { ok: true, connected: false };
  membersRes = { ok: false, code: "not_connected" };
  await win.__spaceSyncRefresh();
  await flush(4);
  D.fire(D.doc.getElementById("space-acct-mode-login"), "click");
  await flush(2);
  D.doc.getElementById("space-acct-name").value = "张三";
  D.doc.getElementById("space-acct-pass").value = "correct-horse-battery-1";
  D.doc.getElementById("space-acct-device").value = "桌面 · 测试";
  D.fire(D.doc.getElementById("space-acct-submit"), "click");
  await flush(8);
  const mlist = D.doc.getElementById("space-members-list");
  const mrows = [];
  (function walkM(n) { n.children.forEach((c) => { if (c.classList && c.classList.contains("space-sync-member")) mrows.push(c); walkM(c); }); })(pane);
  check(Boolean(mlist) && mrows.length === 2 && ctlCalls.members >= 1, "SU-18 owner 登录后显示空间成员列表（2 人）", mrows.length);
  const rowTxt = (n) => (n.textContent || "") + n.children.map(rowTxt).join(" ");
  check(Boolean(mrows[0]) && mrows[0].getAttribute("data-role") === "owner" && rowTxt(mrows[0]).includes("张三") && rowTxt(mrows[0]).includes(DICT["zh-CN"].spaceSyncYouTag) && rowTxt(mrows[0]).includes(DICT["zh-CN"].spaceSyncRoleOwner), "SU-18 自己那一行带「你」标记 + 空间主人徽章", mrows[0] && rowTxt(mrows[0]));
  check(Boolean(mrows[1]) && mrows[1].getAttribute("data-role") === "member" && rowTxt(mrows[1]).includes("李四") && !rowTxt(mrows[1]).includes(DICT["zh-CN"].spaceSyncYouTag) && rowTxt(mrows[1]).includes(DICT["zh-CN"].spaceSyncRoleMember), "SU-18 其他成员行不带「你」、显示成员徽章", mrows[1] && rowTxt(mrows[1]));
  membersRes = { ok: false, code: "network" };
  await win.__spaceSyncRefresh();
  await flush(4);
  check(!D.doc.getElementById("space-members-list") && paneText().includes(DICT["zh-CN"].spaceSyncMembersFail), "SU-18 成员列表读取失败：不显示旧列表，给「取不到成员列表」人话", paneText().slice(-120));
  membersRes = { ok: true, members: MEMBERS, devices: [] };

  /* SU-19 退出账号：只清控制面登录，数据仓库连接保持 */
  statusRes = { ok: true, connected: true, configured: true, mode: "synced", owner: "alice", repo: "bitbot-space", fullName: "alice/bitbot-space", deviceId: "dev-abcd1234", role: "owner", lastSyncAt: "2026-12-20T04:05:00.000Z", lastError: null, conflict: false };
  await win.__spaceSyncRefresh();
  await flush(4);
  D.fire(D.doc.getElementById("space-acct-logout"), "click");
  await flush(8);
  check(ctlCalls.logout === 1 && Boolean(D.doc.getElementById("space-acct-submit")) && !D.doc.getElementById("space-acct-logout") && !D.doc.getElementById("space-members-list"), "SU-19 退出账号后回到登录表单，成员列表/退出按钮消失");
  check(paneText().includes(DICT["zh-CN"].spaceSyncLoggedOutOk), "SU-19 退出账号后显示「已退出账号」提示");
  check(Boolean(D.doc.getElementById("space-sync-now")) && Boolean(D.doc.getElementById("space-sync-disconnect")) && strip.dataset.state === "ok", "SU-19 退出账号不影响数据仓库连接（仍显示立即同步/断开，状态条 ok）");
  {
    const av = D.doc.getElementById("space-sync-avatar");
    const role = D.doc.getElementById("space-sync-strip-role");
    check(av && av.hidden === true && role && role.hidden === true && D.doc.getElementById("space-sync-strip-tx").textContent.includes(":"), "SU-20 退出账号后底栏隐藏头像/角色，退回同步时间文案", { tx: D.doc.getElementById("space-sync-strip-tx").textContent });
    const box = D.doc.getElementById("space-account-summary");
    const boxTxt = box ? (box.textContent || "") + box.children.map(txtOf).join(" ") : "";
    check(boxTxt.includes(DICT["zh-CN"].spaceSyncAcctNotLoggedIn) && boxTxt.includes(DICT["zh-CN"].spaceSyncAcctNoLoginHint), "SU-20 退出账号后账户页签显示「未登录多端账号」+ 说明", boxTxt.slice(0, 160));
    const mg = D.doc.getElementById("space-account-manage");
    check(!mg, "SU-20 未登录时同样不重复放入口按钮，直接本页登录/连接");
  }

  /* SU-21 移动端远程控制弹窗与账号体系同一身份 */
  {
    ctlRes = { ok: true, connected: true, role: "owner", name: "张三", memberId: "mem-0", deviceId: "dev-own", spaceId: "space-1" };
    membersRes = { ok: true, members: MEMBERS, devices: [
      { id: "dev-own", name: "桌面 · MacBook", revoked: false },
      { id: "dev-2", name: "手机网页", revoked: false },
      { id: "dev-4", name: "桌面 · MacBook", revoked: false },
      { id: "dev-5", name: "客厅电脑", revoked: false },
      { id: "dev-6", name: "旧手机", revoked: false },
      { id: "dev-3", name: "旧手机", revoked: true },
    ] };
    await win.__spaceSyncRefresh();
    await flush(4);
    const txtAll = (n) => (n.textContent || "") + n.children.map(txtAll).join(" ");
    const band = D.doc.getElementById("mc-account-band");
    check(Boolean(band) && band.parentElement === nodes.mcSheet && band.parentElement.children.indexOf(band) < band.parentElement.children.indexOf(nodes.mcGrid), "SU-21 账号带注入远程控制弹窗（在配对卡网格之前）");
    const bt = band ? txtAll(band) : "";
    check(bt.includes(DICT["zh-CN"].mcAccountBandTitle) && bt.includes("张三") && bt.includes(DICT["zh-CN"].spaceSyncRoleOwner), "SU-21 已登录时账号带显示多端账号/昵称/空间主人徽章", bt.slice(0, 140));
    const dev = D.doc.getElementById("mc-account-band-devices");
    check(Boolean(dev) && dev.textContent.includes("桌面 · MacBook 1（本机）") && dev.textContent.includes("桌面 · MacBook 2") && dev.textContent.includes("手机网页") && dev.textContent.includes("另有 1 台已登录设备") && !dev.textContent.includes("旧手机"), "SU-21 账号带列出控制面已登录设备（标本机、重名编号、超 4 台折叠、排除已吊销）", dev && dev.textContent);
    const bandBtn = D.doc.getElementById("mc-account-band-btn");
    check(Boolean(bandBtn) && bandBtn.textContent === DICT["zh-CN"].mcAccountBandManage, "SU-21 已登录时入口文案为「账号与同步」", bandBtn && bandBtn.textContent);
    D.fire(bandBtn, "click");
    await flush(4);
    const sp = D.doc.getElementById("st-space");
    check(Boolean(sp) && sp.style.display !== "none" && nodes.acctPane.style.display === "block" && nodes.atab.classList.contains("active"), "SU-21 点账号带入口直接跳到「账户」页签的同步区块", sp && sp.style.display);
    ctlRes = { ok: true, connected: false };
    membersRes = { ok: false, code: "not_connected" };
    await win.__spaceSyncRefresh();
    await flush(4);
    const bt2 = band ? txtAll(band) : "";
    check(bt2.includes(DICT["zh-CN"].mcAccountBandNotLoggedIn) && bt2.includes(DICT["zh-CN"].mcAccountBandHintOut) && !D.doc.getElementById("mc-account-band-devices"), "SU-21 未登录时账号带诚实说明配对只记在本机，且不列设备", bt2.slice(0, 160));
    const bandBtn2 = D.doc.getElementById("mc-account-band-btn");
    check(Boolean(bandBtn2) && bandBtn2.textContent === DICT["zh-CN"].mcAccountBandLogin, "SU-21 未登录时入口文案为「去登录 / 连接」", bandBtn2 && bandBtn2.textContent);
  }

  /* SU-22 第 247 轮：远程控制弹窗同名类碰撞修复 + 设备名册有效设备前置（不丢行） */
  {
    const css = CSS_SRC.replace(/\/\*[\s\S]*?\*\//g, "");
    check(/#mobile-control-modal \.mc-state\s*\{[^}]*white-space: normal/s.test(css) && /#mobile-control-modal \.mc-state::before\s*\{[^}]*display: none/s.test(css), "SU-22 弹窗状态行收回 Sand 口径（可换行、去 model_center 胶囊圆点），不与按钮重叠");
    check(/#mobile-control-modal \.mc-sheet\s*\{[^}]*--sheet-w: 920px/s.test(css) && /#mobile-control-modal \.mc-roster-row\s*\{[^}]*display: grid/s.test(css), "SU-22 弹窗加宽到 920px，设备行改两行网格（名称+元信息 / 右侧吊销键）");
    const before = nodes.mcRoster.children.length;
    const rev1 = nodes.mcRoster.appendChild(new D.Node("li")); rev1.className = "mc-roster-row is-revoked";
    const active = nodes.mcRoster.appendChild(new D.Node("li")); active.className = "mc-roster-row";
    const rev2 = nodes.mcRoster.appendChild(new D.Node("li")); rev2.className = "mc-roster-row is-revoked";
    D.observers.filter((o) => o.el === nodes.mcRoster).forEach((o) => o.cb([], o));
    const order = nodes.mcRoster.children.slice(before);
    check(order.length === 3 && order[0] === active && order[1] === rev1 && order[2] === rev2, "SU-22 设备名册把未吊销的排前、已吊销的排后，行数不变（不丢行）", order.map((n) => n.className));
  }

  /* SU-23 第 248 轮：账户页签旧「本机配置档案」多档案表单退场，只保留通知邮箱（仅本机） */
  {
    const label = D.doc.getElementById("gp-account-section-label");
    check(Boolean(label) && label.textContent === DICT["zh-CN"].spaceSyncLocalEmailTitle, "SU-23 账户页旧「本机配置档案」标题改为「通知邮箱（仅本机）」", label && label.textContent);
    check(Boolean(nodes.acctProfileRow) && nodes.acctProfileRow.classList.contains("space-account-legacy-hidden") && Boolean(nodes.acctState) && nodes.acctState.classList.contains("space-account-legacy-hidden"), "SU-23 多档案切换行与档案状态行隐藏（旧档案表单退场）");
    const hint = nodes.acctPane.querySelector(".space-account-email-hint");
    check(Boolean(hint) && hint.textContent === DICT["zh-CN"].spaceSyncLocalEmailHint && Boolean(D.doc.getElementById("gp-account-email")), "SU-23 保留邮箱输入并写明「仅本机、不随账号同步」", hint && hint.textContent);
  }

  /* SU-24 第 248 轮：已吊销设备行出现「移除」按钮，点击调用 devices.remove 并移除该行 */
  {
    const removedIds = [];
    win.bitbot.devices = { remove: async (id) => { removedIds.push(id); return { ok: true, removed: id }; } };
    const list = nodes.mcRoster;
    while (list.children.length) list.removeChild(list.children[0]);
    const r1 = list.appendChild(new D.Node("li")); r1.className = "mc-roster-row is-revoked"; r1.dataset.deviceId = "dev-old-1";
    const r2 = list.appendChild(new D.Node("li")); r2.className = "mc-roster-row"; r2.dataset.deviceId = "dev-live-1";
    D.observers.filter((o) => o.el === list).forEach((o) => o.cb([], o));
    const removeBtn = r1.querySelector(".mc-roster-remove");
    const liveBtn = r2.querySelector(".mc-roster-remove");
    check(Boolean(removeBtn) && removeBtn.textContent === DICT["zh-CN"].mcRosterRemove && !liveBtn, "SU-24 只有已吊销设备行出现「移除」按钮（有效设备仍走吊销）");
    if (removeBtn) {
      D.fire(removeBtn, "click");
      await flush(4);
      check(removedIds.length === 1 && removedIds[0] === "dev-old-1" && list.children.length === 1 && list.children[0] === r2, "SU-24 点「移除」调用 devices.remove 并删除该行，保留有效设备行", { removedIds, left: list.children.length });
    }
  }

  /* SU-11 静态契约 */
  const keys = Object.keys(DICT["zh-CN"]).filter((k) => /^spaceSync|^tabSpaceRepo$/.test(k));
  const tw = DICT["zh-TW"], en = DICT.en, zh = DICT["zh-CN"];
  const miss = keys.filter((k) => !(k in tw) || !(k in en) || !String(zh[k] || "").trim() || !String(tw[k] || "").trim() || !String(en[k] || "").trim());
  check(keys.length >= 46 && miss.length === 0, "SU-11 账号与同步三语词条齐全且无空串", miss);
  const cjkTw = keys.filter((k) => /[一-鿿]/.test(String(en[k] || "")));
  check(cjkTw.length === 0, "SU-11 en 词条不含中文", cjkTw);
  const referenced = new Set([...UI_SRC.matchAll(/T\("([A-Za-z0-9_]+)"/g)].map((m) => m[1]));
  for (const m of UI_SRC.matchAll(/"([a-z][A-Za-z0-9]*spaceSync[A-Za-z0-9]*|spaceSync[A-Za-z0-9]+)"/g)) referenced.add(m[1]);
  const unused = keys.filter((k) => !referenced.has(k) && !new RegExp('"' + k + '"').test(UI_SRC));
  check(unused.length === 0, "SU-11 每个词条都在 space_sync.js 里被用到", unused);
  const codeOnly = UI_SRC.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/(^|[^:])\/\/.*$/, "$1")).join("\n");
  check(!/[一-鿿]/.test(codeOnly), "SU-11 space_sync.js 代码里没有硬编码中文（注释除外）", (codeOnly.match(/.{0,20}[一-鿿].{0,20}/) || [""])[0]);
  check(!/localStorage|sessionStorage|console\.(log|info|warn|error)\(/.test(UI_SRC), "SU-11 不落 localStorage、不打印日志");
  check(!/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(CSS_SRC.replace(/\/\*[\s\S]*?\*\//g, "")), "SU-11 CSS 无裸色值（走 token）");
  const html = read("hosts/desktop/index.html");
  check(/features\/space_sync\.css\?v=20261227b/.test(html) && /features\/index\.js\?v=20261222e/.test(html), "SU-11 index.html 引入样式并升级模块版本号");
  check(/getElementById\("ark-sb-footer"\)/.test(UI_SRC) && /#ark-sb-footer #space-sync-strip/.test(CSS_SRC), "SU-11 状态条优先挂进可见的 BotArk 侧栏底栏（#ark-sb-footer）");
  const preloadSrc = read("hosts/desktop/preload.js");
  check(/bitbot:space:control:login/.test(preloadSrc) && /bitbot:space:control:members/.test(preloadSrc) && /bitbot:space:control:logout/.test(preloadSrc) && /space:control:invite/.test(preloadSrc), "SU-11 preload 暴露控制面通道（含 login/members/logout）");
  check(/import\s+"\.\/space_sync\.js";/.test(read("hosts/desktop/features/index.js")), "SU-11 features/index.js 导入 space_sync.js");
  check(/bitbot:space:sync:status/.test(read("hosts/desktop/preload.js")) && typeof SB.connect === "function", "SU-11 与 preload 通道名一致（space.sync.*）");
  const errCodes = [...UI_SRC.matchAll(/([a-z_]+):\s*"spaceSyncErr/g)].map((m) => m[1]);
  const syncSrc = read("hosts/shared/space_sync_client.js");
  const missingCodes = ["token_missing", "token_invalid", "forbidden", "no_write", "network", "manifest_invalid"].filter((c) => !syncSrc.includes('"' + c + '"') || !errCodes.includes(c));
  check(missingCodes.length === 0, "SU-11 UI 错误码映射与客户端 code 对齐", missingCodes);

  console.log(`\nprove_space_sync_ui: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error("prove_space_sync_ui crashed:", e); process.exit(2); });