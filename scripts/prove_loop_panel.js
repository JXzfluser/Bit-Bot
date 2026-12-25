#!/usr/bin/env node
"use strict";

/**
 * prove_loop_panel.js — 收件箱面板：把「起一条流程」「固化为流程」挂到界面（第 349 轮）。
 *
 * 前七轮把引擎做出来了（条件路由 / 子流程 / 外援 Bot / 固化），但界面只能看「要你决定的事」：
 * 起一条 LOOP 得走命令行，把跑成功的 run 固化成 LOOP 也得走命令行。这一轮把这两件事接到
 * 收件箱面板上，数据来自 listInbox 新增的 loops / promotable，动作仍走已有的 IPC：
 *   loopInbox.start({loopId})  → bitbot:loop-inbox:start
 *   loopInbox.promote({runId}) → bitbot:loop-inbox:promote
 *
 * LP-01 listInbox.loops：内置模板在前（needs 标得对：wechat-content=model、ext-bot-handoff=local_agent、其余空）；
 *       库里固化同 id 后变成 library 且只有一条（库版本盖过内置，不重复）
 * LP-02 listInbox.promotable：只列 done 且没固化过的 run（带 steps / artifacts / 标题）；
 *       停在 gate / 失败的 run 不进去；固化后消失；同 id 再固化一次，先前那条也不冒回来
 * LP-03 走真 IPC：list → start(platform-check) → 停在 gate、列表里有审批卡 → approve → done
 *       → promotable 出现这条 → promote → promotable 清空、loops 里平台自检变 library
 * LP-04 错误如实回：未知流程 unknown_loop；要模型的 wechat-content 在模型网关没就绪时回
 *       model_gateway_unavailable + hint（第 352 轮起模型回合已接上，不再是 model_turn_unavailable）
 * LP-05 界面静态合同：loop_inbox.js 有起流程 bar（#loop-inbox-start / #loop-inbox-pick / #loop-inbox-start-go）、
 *       调 window.bitbot.loopInbox.start / promote、有 doneCard；CSS 有 .loop-inbox-start 与 [hidden] 规则；
 *       index.html 的 ?v= 与 CSS 一致（已 bump）
 * LP-06 三语文案：新增 13 个键 zh-CN / zh-TW / en 都在，en 里无中文
 * LP-07 门禁已登记
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const inbox = require("../hosts/shared/loop/inbox_service");

const REPO = path.resolve(__dirname, "..");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 500))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-panel-" + tag + "-"));
}

function fakeIpc(dataRoot) {
  const handlers = {};
  require("../hosts/desktop/ipc/index.js").registerAll({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, dataRoot, repoRoot: REPO }, { only: ["loop_inbox.js"] });
  return handlers;
}

const NEW_KEYS = [
  "loopInboxStartLabel", "loopInboxStartPick", "loopInboxStartBtn", "loopInboxStarted",
  "loopInboxStartNeedsModel", "loopInboxStartFailed", "loopInboxNeedsModel", "loopInboxNeedsAgent",
  "loopInboxSecDone", "loopInboxBadgeDone", "loopInboxDoneDetail", "loopInboxPromote", "loopInboxPromoted",
];

async function main() {
  console.log("== LP-01 listInbox.loops ==");
  {
    const dataRoot = tmpRoot("loops");
    const rep = inbox.listInbox({ dataRoot });
    const loops = Array.isArray(rep.loops) ? rep.loops : [];
    check(loops.length === 7, "LP-01 空库时列出 7 条内置模板", JSON.stringify(loops.map((l) => l.id)));
    check(loops.every((l) => l.source === "builtin" && l.title && l.id), "LP-01 每条带 id / 标题 / 来源=内置");
    const byId = new Map(loops.map((l) => [l.id, l]));
    check(byId.get("wechat-content").needs === "model", "LP-01 wechat-content 标成「要模型」", byId.get("wechat-content").needs);
    check(byId.get("ext-bot-handoff").needs === "local_agent", "LP-01 ext-bot-handoff 标成「要本机 Agent」", byId.get("ext-bot-handoff").needs);
    check(byId.get("platform-check").needs === "" && byId.get("draft-route").needs === "", "LP-01 脚本类模板标成能直接跑");
    check(loops[0].id === "platform-check", "LP-01 默认排在第一的是能直接跑的 platform-check", loops[0].id);

    const run = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", gate: async () => ({ decision: "approve" }) });
    check(run.ok && run.run.status === "done", "LP-01 先跑完一条 platform-check", run.ok ? run.run.status : run.error);
    const pr = inbox.promoteRun({ dataRoot, runId: run.run.id });
    check(pr.ok, "LP-01 固化成功", pr.error);
    const rep2 = inbox.listInbox({ dataRoot });
    const same = rep2.loops.filter((l) => l.id === "platform-check");
    check(same.length === 1 && same[0].source === "library" && same[0].version === 2, "LP-01 固化后同 id 只有一条且是库版本 v2（库盖过内置）", JSON.stringify(same));
    check(rep2.loops.length === 7, "LP-01 列表没有长出重复项", String(rep2.loops.length));
    check(rep2.loops[0].id === "platform-check" && rep2.loops[0].source === "library", "LP-01 库版本留在原来位置（不跑到末尾）", rep2.loops[0].id + "/" + rep2.loops[0].source);
  }

  console.log("== LP-02 listInbox.promotable ==");
  {
    const dataRoot = tmpRoot("promotable");
    const waiting = await inbox.startLoopRun({ dataRoot, loopId: "platform-check" });
    check(waiting.ok && waiting.run.status === "waiting", "LP-02 先起一条停在 gate 的");
    let rep = inbox.listInbox({ dataRoot });
    check(Array.isArray(rep.promotable) && rep.promotable.length === 0, "LP-02 停在 gate 的 run 不进「跑完了」区", JSON.stringify(rep.promotable));

    const done = await inbox.startLoopRun({ dataRoot, loopId: "quiet-check", input: {} });
    check(done.ok && done.run.status === "done", "LP-02 再跑一条纯脚本的（直接 done）", done.ok ? done.run.status : done.error);
    rep = inbox.listInbox({ dataRoot });
    check(rep.promotable.length === 1 && rep.promotable[0].runId === done.run.id, "LP-02 跑完的这条出现在 promotable", JSON.stringify(rep.promotable));
    const item = rep.promotable[0];
    check(item.loopId === "quiet-check" && item.steps > 0 && item.artifacts >= 1 && item.title, "LP-02 条目带 流程 id / 步数 / 产物数 / 标题", JSON.stringify(item));

    const p1 = inbox.promoteRun({ dataRoot, runId: done.run.id });
    check(p1.ok, "LP-02 固化成功", p1.error);
    rep = inbox.listInbox({ dataRoot });
    check(rep.promotable.length === 0, "LP-02 固化后从 promotable 消失", JSON.stringify(rep.promotable));

    const done2 = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", gate: async () => ({ decision: "approve" }) });
    check(done2.ok && done2.run.status === "done", "LP-02 再跑完一条 platform-check");
    const p2 = inbox.promoteRun({ dataRoot, runId: done2.run.id });
    check(p2.ok, "LP-02 第二次固化成功", p2.error);
    rep = inbox.listInbox({ dataRoot });
    check(rep.promotable.length === 0, "LP-02 同 id 再固化一次，先前固化过的 run 也不冒回来", JSON.stringify(rep.promotable));
  }

  console.log("== LP-03 走真 IPC（list → start → approve → promote） ==");
  {
    const dataRoot = tmpRoot("ipc");
    const h = fakeIpc(dataRoot);
    const list1 = await h["bitbot:loop-inbox:list"](null, { limit: 20 });
    check(list1.ok && Array.isArray(list1.loops) && list1.loops.length === 7 && Array.isArray(list1.promotable), "LP-03 IPC list 带回 loops / promotable");
    const st = await h["bitbot:loop-inbox:start"](null, { loopId: "platform-check" });
    check(st.ok && st.run && st.run.status === "waiting", "LP-03 IPC start 起得来，停在 gate", st.error || (st.run && st.run.status));
    const list2 = await h["bitbot:loop-inbox:list"](null, { limit: 20 });
    check(list2.items.some((x) => x.kind === "gate" && x.runId === st.run.id), "LP-03 停住后收件箱里有这条审批卡");
    const ans = await h["bitbot:loop-inbox:answer"](null, { runId: st.run.id, action: "approve" });
    check(ans.ok && ans.run.status === "done", "LP-03 IPC approve 跑到 done", ans.error || (ans.run && ans.run.status));
    const list3 = await h["bitbot:loop-inbox:list"](null, { limit: 20 });
    check(list3.promotable.some((x) => x.runId === st.run.id), "LP-03 跑完后出现在 promotable");
    const pm = await h["bitbot:loop-inbox:promote"](null, { runId: st.run.id });
    check(pm.ok && pm.definition && pm.definition.id === "platform-check", "LP-03 IPC promote 固化成功", pm.error);
    const list4 = await h["bitbot:loop-inbox:list"](null, { limit: 20 });
    check(list4.promotable.length === 0 && list4.loops.some((l) => l.id === "platform-check" && l.source === "library"), "LP-03 固化后 promotable 清空、loops 里换成库版本");
  }

  console.log("== LP-04 错误如实回 ==");
  {
    const dataRoot = tmpRoot("err");
    const h = fakeIpc(dataRoot);
    const r1 = await h["bitbot:loop-inbox:start"](null, { loopId: "nope-loop" });
    check(r1 && r1.ok === false && r1.error === "unknown_loop", "LP-04 起不存在的流程 → unknown_loop", r1 && r1.error);
    const r2 = await h["bitbot:loop-inbox:start"](null, { loopId: "wechat-content" });
    /* 第 352 轮：桌面 IPC 已接模型回合（model_turn.js）——模型网关没就绪时如实回
       model_gateway_unavailable + hint（不再是旧口径 model_turn_unavailable）。 */
    check(r2 && r2.ok === false && r2.error === "model_gateway_unavailable" && typeof r2.hint === "string" && r2.hint.length > 0, "LP-04 起要模型的流程（网关没就绪）→ model_gateway_unavailable + hint", JSON.stringify(r2));
    const rep = inbox.listInbox({ dataRoot });
    check(rep.items.every((x) => x.kind !== "gate"), "LP-04 没起起来的不留半截审批卡");
  }

  console.log("== LP-05 界面静态合同 ==");
  {
    const js = fs.readFileSync(path.join(REPO, "hosts", "desktop", "features", "loop_inbox.js"), "utf8");
    check(js.includes("loop-inbox-start") && js.includes("loop-inbox-pick") && js.includes("loop-inbox-start-go"), "LP-05 面板有「起一条流程」bar 的三个锚点");
    check(/window\.bitbot\.loopInbox\.start\(/.test(js) && /window\.bitbot\.loopInbox\.promote\(/.test(js), "LP-05 起流程 / 固化都走 window.bitbot.loopInbox（被接口账本登记）");
    check(js.includes("loopInboxDoneDetail") && js.includes("loopInboxPromote") && js.includes("loopInboxSecDone"), "LP-05 跑完区与固化按钮文案都走词典键");
    check(/loopInboxStartNeedsModel/.test(js) && /loopInboxStartNeedsGateway/.test(js), "LP-05 要模型的失败有专门人话提示（网关没就绪 / 没接模型各一条，不直接贴 error 码）");
    const css = fs.readFileSync(path.join(REPO, "hosts", "desktop", "features", "loop_inbox.css"), "utf8");
    check(css.includes(".loop-inbox-start") && css.includes(".loop-inbox-start[hidden]") && css.includes(".loop-inbox-pill.is-done"), "LP-05 CSS 有起流程 bar、hidden 规则与「跑完了」徽章");
    check(/display:\s*flex;\s*flex-direction:\s*column;/.test(css), "LP-05 面板改纵向 flex（头下多一条 bar 不靠 grid 行号）");
    check(!/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, "")) && !/rgba?\(/.test(css), "LP-05 CSS 没写裸色值（全走 --ark-* token）");
    const html = fs.readFileSync(path.join(REPO, "hosts", "desktop", "index.html"), "utf8");
    const m = html.match(/loop_inbox\.css\?v=([0-9a-z]+)/);
    check(Boolean(m) && m[1] !== "20261225a", "LP-05 index.html 的 loop_inbox.css 版本号已 bump", m && m[1]);
  }

  console.log("== LP-06 三语文案 ==");
  {
    const src = fs.readFileSync(path.join(REPO, "hosts", "desktop", "i18n_dict.js"), "utf8");
    const iTw = src.indexOf('"zh-TW": {');
    const iEn = src.indexOf("\n      en: {");
    check(iTw > 0 && iEn > iTw, "LP-06 词典三语块定位得到");
    const zhSec = src.slice(0, iTw);
    const twSec = src.slice(iTw, iEn);
    const enSec = src.slice(iEn);
    const val = (sec, k) => {
      const m = sec.match(new RegExp(k + ':\\s*"((?:[^"\\\\]|\\\\.)*)"'));
      return m ? m[1] : null;
    };
    const missing = NEW_KEYS.filter((k) => val(zhSec, k) === null || val(twSec, k) === null || val(enSec, k) === null);
    check(missing.length === 0, "LP-06 新增 13 个键 zh-CN / zh-TW / en 三语齐全", JSON.stringify(missing));
    const zhInEn = NEW_KEYS.filter((k) => /[\u4e00-\u9fff]/.test(val(enSec, k) || ""));
    check(zhInEn.length === 0, "LP-06 英文词典里没有中文", JSON.stringify(zhInEn));
    check(val(zhSec, "loopInboxStartLabel") === "起一条流程" && val(enSec, "loopInboxPromote") === "Save as flow", "LP-06 抽查两条文案内容对得上");
  }

  console.log("== LP-07 门禁已登记 ==");
  {
    const gateSrc = fs.readFileSync(path.join(REPO, "scripts", "gate.js"), "utf8");
    check(/prove_loop_panel:\s*"prove_loop_panel\.js"/.test(gateSrc), "LP-07 scripts/gate.js 已登记 prove_loop_panel");
  }

  console.log(`\nprove_loop_panel: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });