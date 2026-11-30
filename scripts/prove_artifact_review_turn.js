"use strict";

/**
 * Gate: Review Gate 走真 Bot 回合。
 *
 * 证明五件事：
 *   1. reviewer 收到的是 artifact 正文，不是只收到 id；
 *   2. pass + 无 blocking ⇒ approved；
 *   3. blocking ⇒ blocked，lead 不能把它综合成完成；
 *   4. reviewer 没配 ⇒ 明确失败，不假装评审过；
 *   5. reviewer 失败/坏 JSON ⇒ artifact 状态不变。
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

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-rt-"));
  const surface = createProductSurface(root);
  const roomId = "room-review-turn";
  const created = graph.createArtifact(path.join(root, "data"), roomId, {
    artifact_id: "post-1",
    title: "公众号终稿",
    text: "# 终稿\n\n这是需要评审的正文。",
  });
  check(created.ok, "T1 准备 artifact");

  const seen = [];
  const runner = async (botId, prompt) => {
    seen.push({ botId, prompt });
    return { ok: true, text: '{"pass":true,"blocking":[],"suggestions":["可以加图"]}' };
  };
  const approved = await surface.reviewArtifactByBot(
    { room_id: roomId, artifact_id: "post-1", reviewer_bot_id: "bot-reviewer" },
    { runResponderTurn: runner },
  );
  check(approved && approved.ok && approved.artifact.review.state === "approved", "T2 reviewer pass → approved", JSON.stringify(approved));
  check(seen.length === 1 && seen[0].botId === "bot-reviewer", "T3 reviewer 真的被调用");
  check(seen[0].prompt.includes("这是需要评审的正文"), "T4 reviewer 拿到正文，不是只拿到 id");

  const blocked = await surface.reviewArtifactByBot(
    { room_id: roomId, artifact_id: "post-1", reviewer_bot_id: "bot-reviewer" },
    { runResponderTurn: async () => ({ ok: true, text: '{"pass":false,"blocking":["缺数据来源"],"suggestions":[]}' }) },
  );
  check(blocked && blocked.ok && blocked.artifact.review.state === "blocked", "T5 blocking → blocked", JSON.stringify(blocked.artifact && blocked.artifact.review));
  check(blocked.artifact.review.blocking.includes("缺数据来源"), "T6 blocking 内容保留");

  const noDeps = await surface.reviewArtifactByBot({ room_id: roomId, artifact_id: "post-1", reviewer_bot_id: "bot-reviewer" }, {});
  check(!noDeps.ok && noDeps.error === "reviewer_not_configured", "T7 没配 reviewer ⇒ 明确失败", JSON.stringify(noDeps));

  const before = graph.getArtifact(path.join(root, "data"), roomId, "post-1");
  const badReply = await surface.reviewArtifactByBot(
    { room_id: roomId, artifact_id: "post-1", reviewer_bot_id: "bot-reviewer" },
    { runResponderTurn: async () => ({ ok: true, text: "我觉得还行" }) },
  );
  check(!badReply.ok && badReply.error === "review_json_not_found", "T8 坏 JSON ⇒ parse_error", JSON.stringify(badReply));
  const after = graph.getArtifact(path.join(root, "data"), roomId, "post-1");
  check(after.review.state === before.review.state, "T9 坏回复不改状态");

  console.log("prove_artifact_review_turn pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); });
