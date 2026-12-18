#!/usr/bin/env node
"use strict";

/**
 * prove_decision_loop — 「你答一句，任务真的往下走」
 *
 * 用户的诉求原话（2026-12-05）：
 *   「感觉没看到有实质性的东西呢」
 *
 * 指的不是功能少，是**答了没反应**：waiting 任务在指挥台上给你一个问题，
 * 你回了、也重跑了，侧栏和指挥台的「待拍板」数字却一动不动 ——
 * 因为 Task 实体从来没被写回 running（task_view.js 的注释里把它记成 R-12）。
 *
 * 这份门禁证明三件事，全部走产品路径（appendRoomTranscript / replanRoomTask）：
 *   A. 有人停下来问 ⇒ Task 是 waiting，问题原文在。
 *   B. 你答一句 ⇒ 同一个 Task 变成 running、问题清空、答复留档（answered_at/answer）。
 *   C. 四桶聚合里它从 needs_you 挪到 working —— 界面上的数字因此会动。
 *
 * 负向对照（必须能红）：把 B 的写回换回旧行为（只改 task 文本、state 不动），
 * A 仍绿、B/C 立刻红。见 --inject-stuck。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { readUiSource } = require("./lib_ui_source");
const { createProductSurface } = require("../hosts/desktop/product_surface");
const tv = require("../hosts/shared/task_view");
const { aggregate } = tv;
const { settleAnsweredWaits } = require("../hosts/desktop/task_settle");

const SOURCE = path.join(__dirname, "..", "hosts", "desktop", "product_surface.js");

const BOTS = {
  version: 1,
  primary_id: "b1",
  bots: [
    { id: "b1", name: "内容主笔", job: "写稿", description: "把选题写成稿", hidden: false },
    { id: "b2", name: "事实编辑", job: "审校", description: "核事实", hidden: false },
  ],
};
const ROOMS = {
  version: 1,
  rooms: [{ id: "room-dl", title: "测试小组", members: ["b1", "b2"], created_at: "t", transcript: [] }],
};

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${detail ? " — " + detail : ""}`);
  }
}

/* 负向对照：把「写 running」那一行拿掉（= 旧行为：state 不动），其余一字不动。
   只改**临时副本**，源文件一个字节都不动。 */
function mutateToStuck(dir) {
  const src = fs.readFileSync(SOURCE, "utf8");
  const anchor = '          state: "running",\n          question: "",\n          waiting_since: "",';
  if (src.indexOf(anchor) < 0) throw new Error("mutate_anchor_missing");
  const out = src.replace(anchor, '          question: "",\n          waiting_since: "",');
  /* 副本必须放在原文件隔壁：它按相对路径 require("./room_orchestrator") 等。 */
  const p = path.join(path.dirname(SOURCE), `.dl_stuck_${process.pid}_${Date.now()}.js`);
  fs.writeFileSync(p, out);
  return p;
}

function mkSurface(factoryPath) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dl-"));
  const dir = path.join(root, "data", "desktop");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "bots.json"), JSON.stringify(BOTS));
  fs.writeFileSync(path.join(dir, "rooms.json"), JSON.stringify(ROOMS));
  const mod = require(factoryPath || SOURCE);
  return { surface: mod.createProductSurface(root), root };
}

function run(factoryPath, label) {
  console.log(`\n[${label}]`);
  const { surface } = mkSurface(factoryPath);
  const SIG = "room-dl|msg-1";
  surface.appendRoomTranscript("room-dl", {
    kind: "confirm_request",
    room_id: "room-dl",
    task_sig: SIG,
    task: "封面副标",
    question: "封面副标定哪一条：A 日活和年化收入 / B 日活和收入？",
    at: "2026-12-05T10:00:00.000Z",
  });
  const wait = surface.listTasks().find((t) => t.id === SIG) || {};
  check("A1 停下问人 ⇒ state=waiting", wait.state === "waiting", `state=${wait.state}`);
  check("A2 问题原文在", /封面副标定哪一条/.test(String(wait.question || "")), String(wait.question || "").slice(0, 30));

  const before = aggregate(surface.loadRooms().rooms, surface.listTasks());
  const bBefore = (before.find((t) => t.task_sig === SIG) || {}).bucket;
  check("A3 四桶里在 needs_you", bBefore === "needs_you", `bucket=${bBefore}`);

  surface.replanRoomTask(SIG, "room-dl", "B，选 B");
  const after = surface.listTasks().find((t) => t.id === SIG) || {};
  check("B1 答完 ⇒ state=running", after.state === "running", `state=${after.state}`);
  check("B2 那一问被清空", !after.question, `question=${after.question}`);
  check("B3 答复留档", String(after.answer || "") === "B，选 B", `answer=${after.answer}`);
  check("B4 answered_at 有值", !!after.answered_at, `answered_at=${after.answered_at}`);

  const view = aggregate(surface.loadRooms().rooms, surface.listTasks());
  const bAfter = (view.find((t) => t.task_sig === SIG) || {}).bucket;
  check("C1 四桶里挪到 working", bAfter === "working", `bucket=${bAfter}`);

  const needs = aggregate(surface.loadRooms().rooms, surface.listTasks()).filter((t) => t.bucket === "needs_you").length;
  check("C2 待拍板计数 1 → 0", needs === 0, `needs_you=${needs}`);

  /* E. 历史遗留的 waiting：答过了就得结案，别再冒充「要你拍板」。
     判据用**同一份纯函数**（task_settle.js），脚本和门禁不许各写一遍。 */
  const staleTasks = [
    { id: "r|old", room_id: "room-dl", state: "waiting", question: "旧问题", waiting_since: "2026-01-01T00:00:00.000Z" },
    { id: "r|real", room_id: "room-dl", state: "waiting", question: "真问题", waiting_since: "2026-12-31T00:00:00.000Z" },
  ];
  const staleRooms = [{ id: "room-dl", title: "测试小组", transcript: [
    { kind: "confirm_request", task_sig: "r|old", question: "旧问题", at: "2026-01-01T00:00:00.000Z" },
    { kind: "user", text: "我答了", at: "2026-01-02T00:00:00.000Z" },
  ] }];
  const beforeE = aggregate(staleRooms, staleTasks);
  const needBeforeE = beforeE.filter((t) => t.bucket === "needs_you").length;
  /* 聚合本身已经会判「转录里答过」⇒ 现场只剩 1 条真问题；另一条已被标 answered。 */
  check("E1 聚合就只留真问题（2 条里 1 条判为已答）", needBeforeE === 1, `needs_you=${needBeforeE}`);
  const preCard = beforeE.find((t) => t.task_sig === "r|old") || {};
  check("E1b 已答那条在聚合里就是 answered/closed", preCard.bucket === "closed" && preCard.state === "answered", `bucket=${preCard.bucket} state=${preCard.state}`);
  const settled = settleAnsweredWaits(staleRooms, staleTasks, { now: "2026-12-05T00:00:00.000Z" });
  check("E2 有答复的那条结案", (settled.settled || []).length === 1, `settled=${(settled.settled || []).length}`);
  check("E3 没答复的那条保持 waiting", (settled.kept || []).length === 1, `kept=${(settled.kept || []).length}`);
  const afterE = aggregate(staleRooms, settled.tasks);
  const needE = afterE.filter((t) => t.bucket === "needs_you").length;
  check("E4 结案后只剩真问题（2 → 1）", needE === 1, `needs_you=${needE}`);
  const answeredCard = afterE.find((t) => t.task_sig === "r|old") || {};
  check("E5 结案那条进 closed 桶，且状态是 answered", answeredCard.bucket === "closed" && answeredCard.state === "answered", `bucket=${answeredCard.bucket} state=${answeredCard.state}`);

  /* F. 只有转录、**没有 Task 记录**的老卡：聚合必须自己判出「答过了」。
     以前这条判定只在桌面渲染层，Node/手机侧没有 ⇒ 同一份数据两份清单
     （实拍：桌面 0 件待你、task_view 7 件）。 */
  const txOnly = aggregate(staleRooms, []);
  const txCard = txOnly.find((t) => t.task_sig === "r|old") || {};
  check("F1 无记录的旧卡也能判出已答", txCard.bucket === "closed", `bucket=${txCard.bucket}`);
  const txNew = aggregate([{ id: "room-dl", title: "x", transcript: [
    { kind: "confirm_request", task_sig: "r|new", question: "新问题", at: "2026-12-04T00:00:00.000Z" },
  ] }], []);
  const txNewCard = txNew.find((t) => t.task_sig === "r|new") || {};
  check("F2 没人答的新卡仍然是 needs_you", txNewCard.bucket === "needs_you", `bucket=${txNewCard.bucket}`);
  return { pass, fail };
}

(async () => {
  console.log("prove_decision_loop — 答一句，任务真的往下走");
  /* 计数器按「这一次 run」结算：负向对照的 fail 是**预期**的，
     不能算成本门禁的失败（否则加了 --inject-stuck 这条门禁永远是红的）。 */
  const base = { pass, fail };
  const mainRes = run(null, "真实 product_surface");
  pass = base.pass + mainRes.pass;
  fail = base.fail + mainRes.fail;

  let negOk = true;
  if (process.argv.includes("--inject-stuck")) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dl-mut-"));
    const mutated = mutateToStuck(dir);
    let neg;
    try {
      const b2 = { pass, fail };
      neg = run(mutated, "负向对照：写回换回旧行为");
      pass = b2.pass;
      fail = b2.fail;
    } finally {
      try { fs.unlinkSync(mutated); } catch (_) { /* 临时副本删不掉不挡门禁 */ }
    }
    negOk = neg.fail > 0;
    check("D1 负向对照成立（换回旧行为 ⇒ 真的会红）", negOk, `fail=${neg.fail}`);
  }

  /* ── 第 134 轮（第七轮走查 P0-2）：任务终态统一口径（成功 / 没跑通 / 在跑 / 等你） ── */
  {
    const stDone = { state: "done", total: 1, returned: 0, stages: [{ name: "情报侦察员", pass: false, ok: false, reason: "交付内容末尾缺少【交接】四行（完成了 / 证据在 / 还缺 / 下一棒只做）—— 下一棒只看这四行开工" }] };
    const stOk = { state: "done", total: 1, returned: 1, stages: [{ name: "内容主笔", pass: true, ok: true }] };
    const stLegacy = { state: "done" };
    const stCancel = { state: "cancelled", reason: "用户停掉" };
    check("P02-1 state=done 但只交回 0/1 ⇒ outcome=failed（不再算已完）", tv.outcomeOf(stDone) === "failed", tv.outcomeOf(stDone));
    check("P02-2 失败原因一句话（带人名）且不出现「交接 / 下一棒」行话",
      /情报侦察员/.test(tv.outcomeReason(stDone)) && !/交接|下一棒/.test(tv.outcomeReason(stDone)),
      tv.outcomeReason(stDone));
    check("P02-3 真交回 1/1 ⇒ outcome=success；无条数老记录按 state；cancelled ⇒ failed",
      tv.outcomeOf(stOk) === "success" && tv.outcomeOf(stLegacy) === "success" && tv.outcomeOf(stCancel) === "failed",
      JSON.stringify([tv.outcomeOf(stOk), tv.outcomeOf(stLegacy), tv.outcomeOf(stCancel)]));
    const agg = aggregate([{ id: "r-x", title: "x", transcript: [
      { kind: "final_report", task_sig: "r-x|m1", task: "A", task_title: "A", total: 1, returned: 0, at: "2026-12-17T01:00:00Z",
        stage_results: [{ name: "情报侦察员", ok: false, pass: false, reason: "缺收尾" }] },
      { kind: "final_report", task_sig: "r-x|m2", task: "B", task_title: "B", total: 1, returned: 1, at: "2026-12-17T02:00:00Z",
        stage_results: [{ name: "内容主笔", ok: true, pass: true }] },
    ] }], [
      { id: "r-x|m1", room_id: "r-x", state: "done", total: 1, returned: 0, stages: [{ name: "情报侦察员", pass: false, ok: false, reason: "缺收尾" }] },
    ]);
    const stats = tv.outcomeStats(agg);
    check("P02-4 聚合每张卡都带 outcome/outcome_reason，统计把成功与没跑通分开",
      agg.every((t) => t.outcome) && stats.success === 1 && stats.failed === 1,
      JSON.stringify(stats));

    const cc = fs.readFileSync(path.join(__dirname, "..", "hosts", "desktop", "command_center.js"), "utf8");
    const ui = fs.readFileSync(path.join(__dirname, "..", "hosts", "desktop", "ui_v16.js"), "utf8");
    const html = /* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，断言读 index.html + 外置词典。 */
readUiSource(path.join(__dirname, ".."));
    const surf = fs.readFileSync(path.join(__dirname, "..", "hosts", "desktop", "surface.js"), "utf8");
    check("P02-5 指挥台：顶部/副标题同用 cmdOutcomeStats；任务行读 outcome 并单列「没跑通」+ 原因；已完成区只收 success",
      (cc.match(/cmdOutcomeStats\(/g) || []).length >= 3
      && /data-outcome="/.test(cc)
      && /cmdSuccessState/.test(cc) && /cmdFailedState/.test(cc)
      && /outcome_reason/.test(cc)
      && /outcomeOf\(x\) !== "success"/.test(cc),
      JSON.stringify({ ocUses: (cc.match(/cmdOutcomeStats\(/g) || []).length }));
    check("P02-6 胶囊/侧栏与 surface 房间统计改读同一把尺子（outcomeOf + v16Failed）",
      /outcomeOf/.test(ui) && /v16Failed/.test(ui) && /outcomeOf/.test(surf));
    check("P02-7 三语：成功 / 没跑通 / 已结束齐全，顶部口径已去掉「件已完」且带 {f}",
      (html.match(/cmdSuccessState:/g) || []).length === 3
      && (html.match(/cmdFailedState:/g) || []).length === 3
      && (html.match(/cmdClosed: /g) || []).length === 3 && !/cmdClosed: "(已完|已完)"/.test(html)
      && !/件已完/.test(html) && (html.match(/\{f\} 件没跑通/g) || []).length === 3,
      JSON.stringify({ succ: (html.match(/cmdSuccessState:/g) || []).length, f: (html.match(/\{f\} 件没跑通/g) || []).length }));
  }

  console.log(`\nprove_decision_loop pass=${pass} fail=${fail}`);
  if (fail > 0 || !negOk) process.exit(1);
})();
