#!/usr/bin/env node
"use strict";

/**
 * prove_issue_card_behavior.js — 对话内需求卡的行为级门禁。
 *
 * 旧 D29–D35 主要是静态字符串断言，容易出现“壳里有这段文案/代码”但按钮真点下去
 * 不走内核对接口的自我满足。这道门用最小 DOM 桩直接加载 issue_card_ui.js：
 *   1. 点「建单」真的调用 `issue.open(title, body)`；
 *   2. 成功后草稿卡折叠并挂上单号；本地记忆只存单号；
 *   3. 没连上运行时不建单、不假装成功；
 *   4. 标题空 / 正文太薄时不发 `issue.open`。
 *
 * 不依赖 jsdom，不碰真 GitHub；runtime 调用是内存桩。
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "..");
const ISSUE_CARD = require(path.join(REPO, "hosts/shared/issue_card.js"));
const CARD_UI_SRC = fs.readFileSync(
  path.join(REPO, "hosts/desktop/features/issue_card_ui.js"),
  "utf8",
);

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

function classNameList(el) {
  return String(el.className || "").split(/\s+/).filter(Boolean);
}

function tokenMatches(el, token) {
  const attrMatch = token.match(/\[([^=]+)="([^"]+)"\]/);
  if (attrMatch) token = token.replace(attrMatch[0], "");
  const dotIndex = token.indexOf(".");
  const tag = dotIndex < 0 ? token : token.slice(0, dotIndex);
  const classes = dotIndex < 0 ? [] : token.slice(dotIndex + 1).split(".").filter(Boolean);
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  if (attrMatch && String(el.dataset[attrMatch[1]] || "") !== attrMatch[2]) return false;
  return classes.every((c) => classNameList(el).includes(c));
}

function selectorMatches(el, selector) {
  const parts = selector.trim().split(/\s+/).filter(Boolean);
  if (!tokenMatches(el, parts[parts.length - 1])) return false;
  for (let node = el.parent, i = parts.length - 2; node && i >= 0; node = node.parent, i -= 1) {
    if (!tokenMatches(node, parts[i])) return false;
  }
  return true;
}

function walk(root, cb) {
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
    className: "",
    style: {},
    classList: {
      add() {},
      remove() {},
      toggle(_, force) { if (force) this.add(); else this.remove(); },
      contains() { return false; },
    },
    textContent: "",
    value: "",
    hidden: false,
    disabled: false,
    title: "",
    type: "",
    appendChild(child) {
      child.parent = el;
      el.children.push(child);
      return child;
    },
    setAttribute(k, v) {
      el.attrs[k] = String(v);
    },
    addEventListener(type, fn) {
      (el.listeners[type] = el.listeners[type] || []).push(fn);
    },
    focus() {},
    scrollIntoView() {},
    querySelector(selector) {
      let found = null;
      walk(el, (node) => {
        if (found || !selectorMatches(node, selector)) return;
        found = node;
      });
      return found;
    },
    querySelectorAll(selector) {
      const out = [];
      walk(el, (node) => {
        if (selectorMatches(node, selector)) out.push(node);
      });
      return out;
    },
    click() {
      const ev = { target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} };
      (el.listeners.click || []).forEach((fn) => fn(ev));
    },
  };
  return el;
}

function makeSandbox(runtimeCalls, runtimeEnabled) {
  const log = makeEl("div");
  const head = makeEl("head");
  const localStorageMap = new Map();
  const sandbox = {
    console,
    Date,
    JSON,
    Array,
    Object,
    String,
    Number,
    Promise,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    localStorage: {
      getItem(k) { return localStorageMap.has(k) ? localStorageMap.get(k) : null; },
      setItem(k, v) { localStorageMap.set(k, String(v)); },
      removeItem(k) { localStorageMap.delete(k); },
    },
    document: {
      head,
      body: makeEl("body"),
      getElementById(id) { return id === "log" ? log : null; },
      createElement: makeEl,
      addEventListener() {},
    },
    window: null,
  };
  sandbox.window = sandbox;
  sandbox.__bitbotIssueCard = ISSUE_CARD;
  sandbox.t = (k) => k;
  sandbox.bitbot = {
    runtime: {
      info: () => ({ enabled: runtimeEnabled }),
      call(action, ...args) {
        runtimeCalls.push({ action, args });
        if (action === "issue.get") return Promise.resolve({ ok: false, issue: null });
        return Promise.resolve({ ok: true, number: 123, url: "https://mock/123" });
      },
    },
  };
  const context = vm.createContext(sandbox);
  return { sandbox: context, log, localStorageMap };
}

function loadUi(sandbox) {
  vm.runInContext(CARD_UI_SRC, sandbox, { filename: "issue_card_ui.js" });
  return sandbox.__bitbotIssueCardUi;
}

async function flushMicrotasks(times = 5) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function run() {
process.stdout.write("prove_issue_card_behavior\n");

/* 场景 1：已连上运行时，合法草稿 → 真点建单 → 挂单号。 */
const openCalls1 = [];
const s1 = makeSandbox(openCalls1, true);
const ui1 = loadUi(s1.sandbox);
const card1 = ui1.appendCard({ title: "旧标题", body: "旧正文" });
const title1 = card1.querySelector("input.bic-title");
const body1 = card1.querySelector("textarea.bic-body");
title1.value = "需求卡行为测试标题";
body1.value = "这是一段足够长的正文，用于确认建单按钮真的发起 issue.open。";
card1.querySelector(".bic-btn.bic-primary").click();
await flushMicrotasks();

const open1 = openCalls1.filter((c) => c.action === "issue.open");
ok("B-01 点「建单」真的调用 issue.open", open1.length === 1, JSON.stringify(openCalls1));
ok(
  "B-02 issue.open 带上标题与正文",
  open1[0] && open1[0].args[0] === "需求卡行为测试标题" &&
    open1[0] && /足够长/.test(open1[0].args[1] || ""),
  JSON.stringify(open1[0] && open1[0].args),
);
ok("B-03 成功后卡片挂上单号", card1.dataset.hasIssue === "123", card1.dataset.hasIssue);
ok(
  "B-04 本地记忆只存单号与时间",
  (() => {
    const raw = s1.localStorageMap.get("bitbot.issueCards.v1");
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    const list = Object.values(parsed)[0] || [];
    return list.length === 1 && Number(list[0].num) === 123 && !list[0].title;
  })(),
  String(s1.localStorageMap.get("bitbot.issueCards.v1")),
);
const chip1 = card1.querySelector(".bic-chip");
ok("B-05 状态胶囊显示已建待巡检", chip1 && chip1.textContent === "已建，等巡检接", chip1 && chip1.textContent);

/* 场景 2：没连上运行时 → 不发 issue.open，卡和字保留。 */
const openCalls2 = [];
const s2 = makeSandbox(openCalls2, false);
const ui2 = loadUi(s2.sandbox);
const card2 = ui2.appendCard({ title: "未连接标题", body: "未连接时正文也要保留在卡里。" });
card2.querySelector(".bic-btn.bic-primary").click();
await flushMicrotasks();
ok("B-06 未连接时不调用 issue.open", openCalls2.length === 0, JSON.stringify(openCalls2));
const state2 = card2.querySelector(".bic-state");
ok("B-07 未连接时人话提示且不假装成功", Boolean(state2 && /没连上/.test(state2.textContent)), state2 && state2.textContent);
ok("B-08 未连接草稿卡仍保留", card2.parent && card2.parent.children.length === 1, "");

/* 场景 3：标题空 / 正文太薄 → 不发 issue.open。 */
const openCalls3 = [];
const s3 = makeSandbox(openCalls3, true);
const ui3 = loadUi(s3.sandbox);
const card3 = ui3.appendCard({ title: "", body: "太短" });
card3.querySelector(".bic-btn.bic-primary").click();
await flushMicrotasks();
ok("B-09 标题空时不调用 issue.open", openCalls3.length === 0, JSON.stringify(openCalls3));

const openCalls4 = [];
const s4 = makeSandbox(openCalls4, true);
const ui4 = loadUi(s4.sandbox);
const card4 = ui4.appendCard({ title: "正文太短标题", body: "太短" });
card4.querySelector("textarea.bic-body").value = "太短";
card4.querySelector(".bic-btn.bic-primary").click();
await flushMicrotasks();
ok("B-10 正文太薄时不调用 issue.open", openCalls4.length === 0, JSON.stringify(openCalls4));

process.stdout.write(`prove_issue_card_behavior: ${pass} pass, ${fail} fail\n`);
return fail;
}

run()
  .then((code) => process.exit(code || 0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
