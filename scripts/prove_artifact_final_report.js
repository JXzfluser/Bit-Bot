"use strict";

/**
 * Gate: final_report → Artifact Graph。
 *
 * 证明四件事：
 *   1. 一次成功的 final_report 会落成 artifact（不是只停在聊天转录）；
 *   2. 同 task_sig 重跑 ⇒ 追加版本，不覆盖旧版本；
 *   3. partial / open_questions ⇒ blocked，不冒充完成；
 *   4. 没有 returned 的失败汇报不产 artifact，避免空壳。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const { createProductSurface } = require(path.join(ROOT, "hosts/desktop/product_surface"));
const graph = require(path.join(ROOT, "hosts/shared/artifact_graph"));

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-fr-"));
  const surface = createProductSurface(root);
  const roomId = "room-fr";
  const taskSig = roomId + "|m1";

  const fr1 = {
    kind: "final_report", room_id: roomId, task_sig: taskSig,
    task: "把这篇稿子改到能发", task_title: "公众号终稿",
    returned: 2, total: 2, partial: false,
    sections: [
      { bot_id: "b1", name: "Alice", ok: true, summary: "补了三条数据" },
      { bot_id: "b2", name: "Bob", ok: true, summary: "改了开头和结尾" },
    ],
    artifacts: [{ path: "data/workspace/post.md" }],
    open_questions: [],
  };
  const a1 = surface.ingestFinalReport(fr1);
  check(a1 && a1.ok, "F1 final_report 落成 artifact", JSON.stringify(a1));
  const got1 = graph.getArtifact(path.join(root, "data"), roomId, "report-" + taskSig.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80));
  check(got1 && got1.current_version === 1, "F2 artifact 当前 v1", JSON.stringify(got1 && got1.current_version));
  check(got1 && got1.versions[0].text.includes("补了三条数据") && got1.versions[0].text.includes("改了开头"), "F3 成员结果进了正文");
  check(got1 && got1.versions[0].source_refs.some((r) => r.path === "data/workspace/post.md"), "F4 artifact 路径进 source_refs");
  check(got1 && got1.review.state === "pending", "F5 完整汇报进入 pending 评审");

  const fr2 = { ...fr1, sections: fr1.sections.map((s) => ({ ...s, summary: s.summary + "（第二版）" })) };
  const a2 = surface.ingestFinalReport(fr2);
  check(a2 && a2.ok && a2.artifact.current_version === 2, "F6 同 task_sig 重跑追加 v2", JSON.stringify(a2 && a2.artifact && a2.artifact.current_version));
  check(a2.artifact.versions.length === 2 && a2.artifact.versions[0].text.includes("补了三条数据"), "F7 旧版本没被覆盖");

  const partial = {
    ...fr1, partial: true, returned: 1,
    sections: [{ bot_id: "b1", name: "Alice", ok: true, summary: "只做了一半" }],
    open_questions: [{ bot_id: "b2", name: "Bob", question: "数据来源还没给" }],
  };
  const a3 = surface.ingestFinalReport(partial);
  check(a3 && a3.ok, "F8 partial 汇报也落 artifact");
  const got3 = graph.getArtifact(path.join(root, "data"), roomId, a3.artifact.artifact_id);
  check(got3 && got3.review.state === "blocked", "F9 partial 自动 blocked，不冒充完成", JSON.stringify(got3 && got3.review));
  check(got3 && got3.review.blocking.some((b) => b.includes("数据来源")), "F10 open_question 进 blocking", JSON.stringify(got3 && got3.review.blocking));

  const empty = surface.ingestFinalReport({ ...fr1, returned: 0, sections: [] });
  check(empty === null, "F11 没有 returned 的失败汇报不产空壳 artifact");

  const list = graph.listArtifacts(path.join(root, "data"), roomId);
  const summary = graph.summarizeArtifacts(list);
  check(list.length === 1 && summary.total === 1, "F12 同一 task_sig 只有一个 artifact 实体", JSON.stringify(summary));

  console.log("prove_artifact_final_report pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main();
