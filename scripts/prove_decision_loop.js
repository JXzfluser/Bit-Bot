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
const { createProductSurface } = require("../hosts/desktop/product_surface");
const { aggregate } = require("../hosts/shared/task_view");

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

  console.log(`\nprove_decision_loop pass=${pass} fail=${fail}`);
  if (fail > 0 || !negOk) process.exit(1);
})();
