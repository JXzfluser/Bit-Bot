"use strict";

/**
 * Gate: Review Gate v0。
 *
 * 证明五件事：
 *   1. pass=true + 无 blocking ⇒ approved；
 *   2. 有 blocking ⇒ blocked，即使模型写 pass=true；
 *   3. pass=false ⇒ blocked；
 *   4. 非 JSON / 空回复 ⇒ parse_error，artifact 状态不变；
 *   5. review prompt 带当前版本正文，不是只给标题。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const graph = require(path.join(ROOT, "hosts/shared/artifact_graph"));
const review = require(path.join(ROOT, "hosts/shared/artifact_review"));

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-review-"));
  const dataRoot = path.join(root, "data");
  const roomId = "room-review";
  const created = graph.createArtifact(dataRoot, roomId, {
    artifact_id: "post-1",
    title: "公众号终稿",
    owner_bot: "bot-a",
    text: "# 终稿\n\n正文第一段。",
  });
  check(created.ok, "R1 准备 artifact");

  const prompt = review.buildReviewPrompt(created.artifact);
  check(prompt.includes("正文第一段") && prompt.includes("blocking"), "R2 review prompt 带当前正文与结构化要求");

  const okReply = '{"pass":true,"blocking":[],"suggestions":["可以加一张图"]}';
  const approved = review.applyReview(dataRoot, roomId, "post-1", okReply, "bot-b");
  check(approved.ok && approved.artifact.review.state === "approved", "R3 pass 且无 blocking → approved", JSON.stringify(approved.artifact && approved.artifact.review));

  const badReply = '{"pass":true,"blocking":["缺少数据来源"],"suggestions":[]}';
  const conflict = review.applyReview(dataRoot, roomId, "post-1", badReply, "bot-b");
  check(!conflict.ok && conflict.error === "pass_with_blocking", "R4 模型说 pass 但有 blocking ⇒ 拒绝应用", JSON.stringify(conflict));
  const still = graph.getArtifact(dataRoot, roomId, "post-1");
  check(still.review.state === "approved", "R5 冲突回复没有偷偷改成 approved");

  const blocked = review.applyReview(dataRoot, roomId, "post-1", JSON.stringify({ pass: false, blocking: ["开头没钩子"], suggestions: [] }), "bot-b");
  check(blocked.ok && blocked.artifact.review.state === "blocked", "R6 pass=false ⇒ blocked", JSON.stringify(blocked.artifact && blocked.artifact.review));
  check(blocked.artifact.review.blocking.includes("开头没钩子"), "R7 blocking 原文保留");

  const before = graph.getArtifact(dataRoot, roomId, "post-1");
  const malformed = review.applyReview(dataRoot, roomId, "post-1", "我觉得还行", "bot-b");
  check(!malformed.ok && malformed.error === "review_json_not_found", "R8 非 JSON ⇒ parse_error", JSON.stringify(malformed));
  const after = graph.getArtifact(dataRoot, roomId, "post-1");
  check(after.review.state === before.review.state, "R9 parse_error 不改状态");

  const codeFence = '```json\n{"pass":true,"blocking":[],"suggestions":[]}\n```';
  const fenced = review.applyReview(dataRoot, roomId, "post-1", codeFence, "bot-b");
  check(fenced.ok && fenced.artifact.review.state === "approved", "R10 兼容 ```json 围栏", JSON.stringify(fenced.parsed));

  /* 系统阻塞不是评审意见：partial 不能靠 reviewer 一句 pass 洗白。 */
  const sys = graph.createArtifact(dataRoot, roomId, {
    artifact_id: "partial-1",
    title: "部分失败交付",
    text: "B 没完成",
    review: { state: "blocked", reviewer: "system", blocking: ["本轮有成员未成功（partial）"] },
  });
  check(sys.ok, "R11 准备系统阻塞 artifact");
  const sysPrompt = review.buildReviewPrompt(sys.artifact);
  check(sysPrompt.includes("已有阻塞") && sysPrompt.includes("partial"), "R12 review prompt 带已有系统阻塞");
  const sysPass = review.applyReview(dataRoot, roomId, "partial-1", '{"pass":true,"blocking":[],"suggestions":[]}', "bot-b");
  check(sysPass.ok && sysPass.artifact.review.state === "blocked", "R13 reviewer pass 也不能洗掉系统阻塞", JSON.stringify(sysPass.artifact.review));
  check(sysPass.forced_blocked === true && sysPass.artifact.review.blocking.includes("本轮有成员未成功（partial）"), "R14 forced_blocked 与系统阻塞都保留");

  const codeArt = graph.createArtifact(dataRoot, roomId, {
    artifact_id: "code-1",
    title: "代码修复",
    type: "text/x-diff",
    text: "diff --git a/x b/x",
    source_refs: [{ kind: "workspace", id: "bot-a/task-1" }],
  });
  const codePrompt = review.buildReviewPrompt(codeArt.artifact);
  check(review.reviewWorkspaceRef(codeArt.artifact).workspace_id === "task-1" && codePrompt.includes("workspace: bot-a/task-1"), "R15 来源工位能解析并进 prompt");

  console.log("prove_artifact_review pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main();
