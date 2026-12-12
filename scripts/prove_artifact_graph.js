"use strict";

/**
 * Gate: Artifact Graph v0.
 *
 * 证明八件事：
 *   1. artifact 按 room 存储，A/B 不串；
 *   2. 版本只追加，不覆盖旧内容；
 *   3. 回滚也是追加，保留审计轨迹；
 *   4. content hash 稳定，内容变 hash 变；
 *   5. blocking 评审不能 approved；
 *   6. 无 blocking 才能 approved；
 *   7. source_refs / cost 可查询；
 *   8. 密钥不进 artifact。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const graph = require(path.join(ROOT, "hosts/shared/artifact_graph"));
const SECRET = "sk-live-artifact-0123456789";
process.env.BITBOT_ARTIFACT_API_KEY = SECRET;

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-art-"));
  const dataRoot = path.join(root, "data");

  const a = graph.createArtifact(dataRoot, "room-1", {
    artifact_id: "post-1",
    type: "text/markdown",
    title: "公众号初稿",
    owner_bot: "bot-a",
    task_sig: "room-1|m1",
    text: "# 初稿\n\n这是第一版",
    source_refs: [{ kind: "message", id: "m1" }, { kind: "file", path: "data/workspace/post.md" }],
    cost: { tokens_in: 100, tokens_out: 50, usd: 0.0012 },
  });
  check(a.ok && a.artifact.current_version === 1, "A1 创建 artifact，当前 v1", JSON.stringify(a.artifact));
  const hash1 = a.artifact.versions[0].content_hash;
  check(hash1 === graph.hashContent("# 初稿\n\n这是第一版"), "A2 content hash 稳定", hash1);
  check(a.artifact.versions[0].source_refs.length === 2, "A3 source refs 保留", JSON.stringify(a.artifact.versions[0].source_refs));

  const v2 = graph.addVersion(dataRoot, "room-1", "post-1", {
    by: "bot-a",
    text: "# 初稿\n\n这是第二版，改了开头",
    note: "按主编意见改开头",
  });
  check(v2.ok && v2.artifact.current_version === 2, "A4 追加 v2", JSON.stringify(v2.artifact));
  check(v2.artifact.versions.length === 2, "A5 旧版本没有被覆盖", v2.artifact.versions.length);
  check(v2.artifact.versions[0].content_hash !== v2.artifact.versions[1].content_hash, "A6 内容变 hash 变");
  check(v2.artifact.review.state === "pending", "A7 新版本自动进入 pending 评审", v2.artifact.review.state);

  const blocked = graph.reviewArtifact(dataRoot, "room-1", "post-1", {
    state: "blocked",
    reviewer: "bot-b",
    blocking: ["开头仍然没有钩子", "缺少数据来源"],
    suggestions: ["补一个数字"],
  });
  check(blocked.ok && blocked.artifact.review.state === "blocked", "A8 评审可以标 blocked");
  check(blocked.artifact.review.blocking.length === 2, "A9 blocking 被保留");

  const illegal = graph.reviewArtifact(dataRoot, "room-1", "post-1", {
    state: "approved",
    reviewer: "bot-b",
    blocking: ["还有 blocking"],
  });
  check(!illegal.ok && illegal.error === "blocking_review_cannot_approve", "A10 有 blocking 不能 approved", JSON.stringify(illegal));

  const approved = graph.reviewArtifact(dataRoot, "room-1", "post-1", {
    state: "approved",
    reviewer: "bot-b",
    blocking: [],
    suggestions: ["下一版可以加图"],
  });
  check(approved.ok && approved.artifact.review.state === "approved", "A11 清掉 blocking 后才能 approved", JSON.stringify(approved.artifact.review));

  const rollback = graph.rollbackArtifact(dataRoot, "room-1", "post-1", 1, { by: "bot-a" });
  check(rollback.ok && rollback.artifact.current_version === 3, "A12 回滚是追加 v3，不是删版本", JSON.stringify(rollback.artifact));
  check(rollback.artifact.versions[2].text.includes("第一版") && rollback.artifact.versions[2].note === "rollback to v1", "A13 回滚内容与来源正确");
  check(rollback.artifact.review.state === "pending", "A14 回滚后重新进入评审");

  const other = graph.createArtifact(dataRoot, "room-2", { artifact_id: "post-1", title: "另一个房间的稿", owner_bot: "bot-c", text: "x" });
  check(other.ok, "A15 同 artifact_id 在不同房间可独立存在");
  check(graph.listArtifacts(dataRoot, "room-1").length === 1 && graph.listArtifacts(dataRoot, "room-2").length === 1, "A16 列表按 room 隔离");

  graph.createArtifact(dataRoot, "room-1", { artifact_id: "secret", title: "密钥稿", text: "token=" + SECRET });
  const raw = fs.readFileSync(graph.artifactPath(dataRoot, "room-1", "secret"), "utf8");
  check(!raw.includes(SECRET), "A17 artifact 里没有原样密钥");
  check(raw.includes("[redacted]"), "A18 密钥被替换成占位符");

  const list = graph.listArtifacts(dataRoot, "room-1");
  const summary = graph.summarizeArtifacts(list);
  check(summary.total === 2 && summary.usd > 0, "A19 汇总能给出数量与成本", JSON.stringify(summary));

  console.log("prove_artifact_graph pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main();
