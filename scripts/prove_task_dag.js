"use strict";

/**
 * Gate: Task DAG v0 + room event bus。
 *
 * 证明群任务不是“一张汇总卡”：
 *   1. 依赖缺失 / 重复 / 成环都在建图时拒绝；
 *   2. 依赖没 done，下游不能 start；
 *   3. artifact 评审 blocked 的节点只能是 blocked；
 *   4. blocked 节点会卡住下游，不会让 lead 假装完成；
 *   5. retry 只重置失败节点，已完成节点保留；
 *   6. 同 task_sig 重跑复用原 DAG，不重置进度；
 *   7. 每次状态变化追加 room event，且事件里的密钥被脱敏。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { readUiSource } = require("./lib_ui_source");
const dag = require(path.resolve(__dirname, "../hosts/shared/task_dag"));

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (c, name, d) => (c ? ok(name) : bad(name, d));

const NODES = [
  { id: "research", title: "查资料", owner_bot: "bot-a" },
  { id: "draft", title: "写初稿", owner_bot: "bot-b", depends_on: ["research"] },
  { id: "review", title: "评审", owner_bot: "bot-c", depends_on: ["draft"] },
];

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-dag-"));
  const room = "room-dag";

  const badDup = dag.createDag(root, room, { dag_id: "d0", nodes: [{ id: "a" }, { id: "a" }] });
  check(badDup.error === "duplicate_node", "T1 duplicate node rejected", JSON.stringify(badDup));
  const badMissing = dag.createDag(root, room, { dag_id: "d0", nodes: [{ id: "a", depends_on: ["ghost"] }] });
  check(badMissing.error === "missing_dependency", "T2 missing dependency rejected", JSON.stringify(badMissing));
  const badCycle = dag.createDag(root, room, { dag_id: "d0", nodes: [{ id: "a", depends_on: ["b"] }, { id: "b", depends_on: ["a"] }] });
  check(badCycle.error === "cycle_detected", "T3 cycle rejected", JSON.stringify(badCycle));

  const made = dag.createDag(root, room, { dag_id: "d1", task_sig: "room|msg", title: "content", nodes: NODES });
  check(made.ok && made.dag.nodes.length === 3, "T4 DAG created", JSON.stringify(made).slice(0, 200));

  const startB = dag.startNode(root, room, "d1", "draft");
  check(startB.error === "dependency_not_done" && startB.dependency === "research", "T5 downstream cannot start early", JSON.stringify(startB));

  const completePending = dag.completeNode(root, room, "d1", "research", { ok: true });
  check(completePending.error === "node_not_running", "T6 pending cannot complete", JSON.stringify(completePending));

  const startA = dag.startNode(root, room, "d1", "research");
  check(startA.ok && startA.node.status === "running", "T7 A starts", JSON.stringify(startA.node));
  const doneA = dag.completeNode(root, room, "d1", "research", { ok: true, artifact_id: "art-research" });
  check(doneA.ok && doneA.node.status === "done", "T8 A done", JSON.stringify(doneA.node));

  const startB2 = dag.startNode(root, room, "d1", "draft");
  check(startB2.ok, "T9 B starts after A", JSON.stringify(startB2));
  const blockedB = dag.completeNode(root, room, "d1", "draft", { ok: true, artifact_id: "art-draft", artifact_review: "blocked" });
  check(blockedB.ok && blockedB.node.status === "blocked", "T10 blocked artifact makes node blocked", JSON.stringify(blockedB.node));

  const startC = dag.startNode(root, room, "d1", "review");
  check(startC.error === "dependency_not_done" && startC.status === "blocked", "T11 blocked upstream stops downstream", JSON.stringify(startC));

  const retryB = dag.retryNode(root, room, "d1", "draft");
  check(retryB.ok && retryB.node.status === "pending", "T12 retry blocked node", JSON.stringify(retryB.node));
  const startB3 = dag.startNode(root, room, "d1", "draft");
  const doneB = dag.completeNode(root, room, "d1", "draft", { ok: true, artifact_id: "art-draft", artifact_review: "approved" });
  check(startB3.ok && doneB.ok && doneB.node.status === "done", "T13 approved retry becomes done", JSON.stringify(doneB.node));

  const startC2 = dag.startNode(root, room, "d1", "review");
  check(startC2.ok, "T14 C starts after B", JSON.stringify(startC2));
  const doneC = dag.completeNode(root, room, "d1", "review", { ok: true, artifact_id: "art-review", artifact_review: "approved" });
  check(doneC.ok && doneC.node.status === "done", "T15 C done", JSON.stringify(doneC.node));

  const view = dag.getDag(root, room, "d1");
  check(view.ok && view.dag.nodes.every((n) => n.status === "done"), "T16 all nodes done", JSON.stringify(view.dag.nodes));
  check(view.ready.length === 0, "T17 no ready nodes left", JSON.stringify(view.ready));

  const again = dag.createDag(root, room, { dag_id: "d1", task_sig: "room|msg", nodes: NODES });
  check(again.ok && again.existing === true && again.dag.nodes.every((n) => n.status === "done"), "T18 rerun reuses done DAG", JSON.stringify(again).slice(0, 200));
  const conflict = dag.createDag(root, room, { dag_id: "d1", task_sig: "room|other", nodes: NODES });
  check(conflict.error === "dag_task_sig_conflict", "T19 different task_sig cannot reuse dag id", JSON.stringify(conflict));

  const events = dag.readEvents(root, room, { dag_id: "d1" });
  check(events.ok && events.events.length >= 9, "T20 event bus has history", String(events.events && events.events.length));
  check(events.events.some((e) => e.kind === "node.blocked"), "T21 blocked event visible", JSON.stringify(events.events.map((e) => e.kind)));
  check(events.events.some((e) => e.kind === "node.retry"), "T22 retry event visible");

  process.env.BITBOT_DAG_TEST_SECRET = "sk-live-dag-secret";
  dag.appendEvent(root, room, { kind: "note", dag_id: "d1", note: "api_key=sk-live-dag-secret" });
  delete process.env.BITBOT_DAG_TEST_SECRET;
  const last = dag.readEvents(root, room, { limit: 1 }).events[0];
  check(!JSON.stringify(last).includes("sk-live-dag-secret"), "T23 event secret scrubbed", JSON.stringify(last));

  const list = dag.listDags(root, room);
  check(list.ok && list.dags.length === 1 && list.dags[0].done === 3, "T24 summary sees done=3", JSON.stringify(list));

  // T25: relay → sequential DAG, blocked artifact on last node.
  const relayed = dag.recordRelayDag(root, room, {
    task_sig: "room|relay",
    relay: [
      { bot_id: "b1", name: "Alice", ok: true, summary: "research" },
      { bot_id: "b2", name: "Bob", ok: true, summary: "draft" },
      { bot_id: "b3", name: "Cara", ok: true, summary: "review" },
    ],
    artifact_id: "art-final",
    artifact_review: "blocked",
  });
  check(relayed.ok && relayed.dag.nodes.length === 3, "T25 relay creates DAG", JSON.stringify(relayed).slice(0, 200));
  check(relayed.dag.nodes[1].depends_on[0] === relayed.dag.nodes[0].id, "T26 relay nodes are sequential", JSON.stringify(relayed.dag.nodes.map((n) => n.depends_on)));
  check(relayed.dag.nodes[2].status === "blocked" && relayed.dag.nodes[0].status === "done", "T27 last blocked, upstream done", JSON.stringify(relayed.dag.nodes.map((n) => n.status)));
  const synced = dag.syncArtifactReview(root, room, "art-final", "approved");
  check(synced.ok && synced.updated >= 1, "T28 review approval writes back to DAG", JSON.stringify(synced));
  const afterSync = dag.getDag(root, room, relayed.dag.dag_id);
  check(afterSync.dag.nodes[2].status === "done" && afterSync.dag.nodes[2].artifact_review === "approved", "T29 DAG node follows approved artifact", JSON.stringify(afterSync.dag.nodes[2]));

  const relayAgain = dag.recordRelayDag(root, room, { task_sig: "room|relay", relay: [{ bot_id: "b1", name: "Alice", ok: true }] });
  check(relayAgain.ok && relayAgain.existing === true, "T30 relay rerun reuses DAG", JSON.stringify(relayAgain).slice(0, 100));

  // T31-T32：任务图不只是数字；汇报卡要能点开看节点。
  const idx = /* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，断言读 index.html + 外置词典。 */
readUiSource(process.cwd());
  check((idx.match(/roomDagShow:/g) || []).length === 3, "T31 DAG labels exist in all 3 locales");
  check(idx.includes('window.bitbot.dags.get({') && idx.includes('rr-dag-detail'), "T32 report card can open DAG nodes");
  check(idx.includes('dagStatusLabel(n.status)') && idx.includes('dagReviewLabel(n.artifact_review)'), "T33 DAG nodes show localized status/review");

  console.log("prove_task_dag pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main();
