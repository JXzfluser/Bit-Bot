#!/usr/bin/env node
"use strict";

/**
 * prove_bot_session_scope.js — 「会话归哪个 Bot」的统一口径 + 侧栏「这个 Bot 的对话」（第 271 轮）。
 *
 * 用户真机反馈：点「公号主理人」，进去的是另一条 `公号主理人 · DM`，真聊过的
 * 「公号主理人 · 今晚一篇…」只能去最近对话 / 会话弹层里点开才看得到。
 * 根因是归属散在多处、只按 `title === "<Bot> · DM"` 猜；而场景包建的会话只在
 * `assistant.id` 上写了 Bot，`sessions.list()` 又把这个字段丢了。
 *
 * 这道门锁三件事：
 *   BS-01 存储：sessions.list() 带 assistant 元数据（只有 id/name/job；没有就不带）。
 *   BS-02 归属：sessionOwnerBotId / sessionsForBot / pickBotSession（assistant.id 优先，
 *         旧 DM 标题兜底；助理包不归 Bot）。
 *   BS-03 侧栏：renderRecentSessions 按选中 Bot 收口（非默认 Bot 只列它名下会话，
 *         head 写「「X」的对话」；默认 Bit Bot 保持「最近对话」含无归属会话；
 *         点行调 open(id)）。
 *   BS-04 接线：index.html 载入 session_identity.js；features/index.js 导入
 *         session_recent.js；app_main 各处改走 sessionOwnerId / pickBotSession，
 *         点 Bot 新建会话带 assistant 元数据；三语 sbBotChats 齐全。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
let PASS = 0;
let FAIL = 0;
const ok = (id, msg) => { PASS += 1; console.log("  ✓ " + id + " " + msg); };
const bad = (id, msg) => { FAIL += 1; console.log("  ✗ " + id + " " + msg); };
const check = (id, cond, msg) => (cond ? ok(id, msg) : bad(id, msg));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-bot-scope-"));

function makeDom() {
  const all = [];
  function makeEl(tag) {
    const el = {
      tagName: String(tag || "div").toUpperCase(),
      id: "",
      className: "",
      hidden: false,
      dataset: {},
      children: [],
      listeners: {},
      _text: "",
      _parent: null,
      get parentNode() { return this._parent; },
      set parentNode(p) { this._parent = p; },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v == null ? "" : v); if (this._text === "") this.children = []; },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      insertBefore(c, ref) {
        const i = ref ? this.children.indexOf(ref) : -1;
        c.parentNode = this;
        if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
        return c;
      },
      addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
      click() { for (const fn of this.listeners.click || []) fn({}); },
    };
    all.push(el);
    return el;
  }
  const document = {
    createElement: makeEl,
    getElementById(id) { return all.find((e) => e.id === String(id)) || null; },
  };
  const agents = makeEl("div");
  agents.id = "agents";
  const botList = makeEl("details");
  botList.id = "bot-list";
  agents.appendChild(botList);
  return { document, agents, botList };
}

const BOTS = [
  { id: "agent-bit", name: "Bit Bot", job: "通用助手" },
  { id: "bot-4b3a7e", name: "公号主理人", job: "公众号运营" },
  { id: "bot-6e9206", name: "测试bot", job: "" },
];

const ROWS = [
  {
    id: "sess-dm",
    title: "公号主理人 · DM",
    updated_at: "2026-12-20T13:27:40.515Z",
    message_count: 2,
    preview: "今天的盘后复盘做不了…",
  },
  {
    id: "sess-scene",
    title: "公号主理人 · 今晚一篇 12-20 21:16",
    updated_at: "2026-12-20T13:16:59.970Z",
    message_count: 2,
    preview: "先说一件要紧的事…",
    assistant: { id: "bot-4b3a7e", name: "公号主理人", job: "公众号运营" },
  },
  {
    id: "sess-plain",
    title: "新建对话",
    updated_at: "2026-12-20T14:00:00.000Z",
    message_count: 3,
    preview: "帮我看下今天的稿子",
  },
  {
    id: "sess-empty",
    title: "空白测试",
    updated_at: "2026-12-20T12:00:00.000Z",
    message_count: 0,
    preview: "",
  },
  {
    id: "sess-pack",
    title: "每日复盘",
    updated_at: "2026-12-20T11:00:00.000Z",
    message_count: 2,
    preview: "复盘一下",
    assistant: { id: "example.daily-review", name: "复盘教练", job: "复盘教练" },
  },
];

try {
  /* ---- BS-01 存储：list() 带 assistant 元数据 -------------------------- */
  {
    const { createSessionStore } = require(path.join(REPO, "hosts/desktop/sessions.js"));
    const dataRoot = path.join(TMP, "data");
    fs.mkdirSync(dataRoot, { recursive: true });
    const store = createSessionStore(TMP, { dataRoot });
    const a = store.create("公号主理人 · 今晚一篇", { assistant: { id: "bot-4b3a7e", name: "公号主理人", job: "公众号运营", extra: "drop" } });
    const b = store.create("普通会话");
    const list = store.list();
    const rowA = (list.sessions || []).find((r) => r.id === a.session.id);
    const rowB = (list.sessions || []).find((r) => r.id === b.session.id);
    check("BS-01", !!(rowA && rowA.assistant && rowA.assistant.id === "bot-4b3a7e" && rowA.assistant.name === "公号主理人"),
      "sessions.list() 返回 assistant 元数据（id/name 保留）");
    check("BS-02", !!(rowA && rowA.assistant && !("extra" in rowA.assistant) && Object.keys(rowA.assistant).sort().join(",") === "id,job,name"),
      "assistant 只带 id/name/job（多余字段被清洗）");
    check("BS-03", !!(rowB && !("assistant" in rowB)), "没有 assistant 的会话不在 list 行里凭空造 assistant");
  }

  /* ---- BS-02/03 渲染层：session_identity.js + session_recent.js ------ */
  {
    const dom = makeDom();
    const sandbox = { window: {}, document: dom.document, console };
    sandbox.window.document = dom.document;
    vm.runInNewContext(read("hosts/shared/session_identity.js"), sandbox, { filename: "session_identity.js" });
    vm.runInNewContext(read("hosts/desktop/features/session_recent.js"), sandbox, { filename: "session_recent.js" });
    const api = sandbox.window.__bbSessionIdentity;
    const render = sandbox.window.__bbRenderRecentSessions;
    check("BS-04", !!(api && typeof api.sessionOwnerBotId === "function" && typeof api.pickBotSession === "function"),
      "渲染层拿到 window.__bbSessionIdentity（同一份纯函数）");
    check("BS-05", !!(typeof render === "function"), "features/session_recent.js 挂出 window.__bbRenderRecentSessions");

    const T = (key, params) => {
      if (key === "sbBotChats") return "「" + ((params && params.name) || "") + "」的对话";
      if (key === "sbRecentChats") return "最近对话";
      if (key === "newChat") return "新对话";
      return key;
    };
    const opened = [];
    const ctxBase = { bots: BOTS, t: T, open: (id) => opened.push(id) };

    /* 选中「公号主理人」→ 只列它名下的两条（assistant 场景会话 + 旧 DM），head 换名 */
    render(ROWS, Object.assign({ activeBotId: "bot-4b3a7e", activeSessionId: "sess-scene" }, ctxBase));
    const box = dom.document.getElementById("sb-recent-sessions");
    check("BS-06", !!box && box.hidden === false, "选中非默认 Bot 时对话列表可见");
    const head = box && box.children.find((c) => c.className === "sb-recent-head");
    check("BS-07", !!head && head.textContent === "「公号主理人」的对话", "head 写「「公号主理人」的对话」：" + (head && head.textContent));
    const rows = (box ? box.children.filter((c) => c.className.includes("sb-recent-row")) : []);
    const ids = rows.map((r) => r.dataset.sessionId);
    check("BS-08", ids.join(",") === "sess-dm,sess-scene", "只列该 Bot 名下会话（新→旧，含场景会话），不含无归属/助理包：" + ids.join(","));
    const act = rows.find((r) => r.dataset.sessionId === "sess-scene");
    check("BS-09", !!(act && / active\b/.test(act.className)), "当前会话行有 active 标记");
    check("BS-10", !!(rows[0] && rows[0].children[0] && rows[0].children[0].textContent === "今天的盘后复盘做不了…"),
      "DM 会话行显示最新摘要，不显示「公号主理人 · DM」");
    check("BS-11", !!(rows[1] && rows[1].children[0] && rows[1].children[0].textContent === "公号主理人 · 今晚一篇 12-20 21:16"),
      "场景会话行显示自己的标题");
    rows[1].click();
    check("BS-12", opened.length === 1 && opened[0] === "sess-scene", "点行调用 open(sessionId)");

    /* 选中默认 Bit Bot → 回到「最近对话」：无归属的普通会话 + Bit Bot 名下的 */
    render(ROWS, Object.assign({ activeBotId: "agent-bit", activeSessionId: "sess-plain" }, ctxBase));
    const head2 = box.children.find((c) => c.className === "sb-recent-head");
    check("BS-13", !!head2 && head2.textContent === "最近对话", "默认 Bit Bot 仍是「最近对话」");
    const ids2 = box.children.filter((c) => c.className.includes("sb-recent-row")).map((r) => r.dataset.sessionId);
    check("BS-14", ids2.join(",") === "sess-plain", "默认 Bit Bot 只列无归属普通会话（不含别的 Bot 的、不含 0 消息空会话、不含助理包）：" + ids2.join(","));

    /* 选中「测试bot」（没有任何会话）→ 列表隐藏，不显示别人的对话 */
    render(ROWS, Object.assign({ activeBotId: "bot-6e9206", activeSessionId: "" }, ctxBase));
    check("BS-15", box.hidden === true && box.children.length === 0, "没有会话的 Bot：列表隐藏，不串别人的对话");

    /* 不属于任何 Bot 的会话再验证 scopeRows 纯函数 */
    const scoped = sandbox.window.__bbSessionRecentScope(ROWS, Object.assign({ activeBotId: "bot-4b3a7e", activeSessionId: "" }, ctxBase));
    check("BS-16", scoped && scoped.isDefault === false && scoped.list.length === 2, "scopeRows：非默认 Bot 只取它名下 2 条");
  }

  /* ---- BS-04 接线：index.html / features/index.js / app_main / i18n -- */
  {
    const html = read("hosts/desktop/index.html");
    const feIndex = read("hosts/desktop/features/index.js");
    const appMain = read("hosts/desktop/app_main.js");
    check("BS-17", /<script src="\.\.\/shared\/session_identity\.js\?v=20261220a"><\/script>/.test(html),
      "index.html 在 app_main 之前载入 shared/session_identity.js");
    check("BS-18", /<script src="\.\/app_main\.js\?v=20261220b"><\/script>/.test(html) && /features\/index\.js\?v=20261221h/.test(html),
      "index.html 版本串已 bump（app_main.js / features/index.js）");
    check("BS-19", /import "\.\/session_recent\.js";/.test(feIndex), "features/index.js 导入 session_recent.js");
    check("BS-20",
      appMain.includes("function sessionOwnerId(row)") &&
      appMain.includes("api.sessionOwnerBotId(row, botsForOwner())") &&
      appMain.includes("idApi.pickBotSession(allRows, b.id, botsForOwner(), activeSessionId)"),
      "app_main 归属判定走 sessionOwnerId / pickBotSession（不再各处拆标题）");
    check("BS-21",
      appMain.includes('sessions.create(dmTitle, { assistant: assistantMeta })') &&
      appMain.includes("const assistantMeta = { id: String(b.id || \"\"), name: String(b.name || b.id), job: String(b.job || \"\") };"),
      "点 Bot 新建的 DM 会话带 assistant 元数据（以后不再靠标题猜）");
    check("BS-22",
      !/function renderRecentSessions\(rows\) \{\n\s*const botList/.test(appMain) &&
      appMain.includes("window.__bbRenderRecentSessions") &&
      appMain.includes("bots: botsForOwner(),"),
      "renderRecentSessions 已委托给 features/session_recent.js（app_main 不再自己长这段）");
    const dict = fs.readFileSync(path.join(REPO, "hosts/desktop/i18n_dict.js"), "utf8");
    const hasKey = (block) => new RegExp(block + '[\\s\\S]{0,400}?sbBotChats:').test(dict);
    check("BS-23", hasKey('zh-CN') || (dict.includes('sbBotChats: "「{{name}}」的对话"') && dict.includes('sbBotChats: "「{{name}}」的對話"') && dict.includes('sbBotChats: "Chats with {{name}}"')),
      "sbBotChats 三语齐全（zh-CN / zh-TW / en）");
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`prove_bot_session_scope: PASS=${PASS} FAIL=${FAIL}`);
process.exit(FAIL === 0 ? 0 : 1);