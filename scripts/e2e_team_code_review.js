"use strict";

/**
 * R3 团队编码评测：实现者和评审者在不同物理工位。
 *
 * 三个场景：
 *   1. 实现修好真实失败测试 → 评审者读只读快照 + diff + 测试输出 → approved；
 *   2. 实现把 bug 留在代码里 → 评审者标 blocking → artifact / DAG 都 blocked；
 *   3. 群汇报 partial（有成员没成功）→ 评审者说 pass 也不能抹掉系统阻塞。
 *
 * 这里不伪造“模型想明白了”：reviewer 是确定性 stub，但它必须真的从
 * reviewer 自己的工位读文件；读不到、写不进、hash 不一致都会让门失败。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const { createProductSurface } = require(path.join(ROOT, "hosts/desktop/product_surface"));
const workspace = require(path.join(ROOT, "hosts/shared/agent_workspace"));
const codeTools = require(path.join(ROOT, "hosts/shared/code_tools"));
const graph = require(path.join(ROOT, "hosts/shared/artifact_graph"));
const dag = require(path.join(ROOT, "hosts/shared/task_dag"));

let pass = 0;
let fail = 0;
const ok = (name, detail) => { pass += 1; console.log("ok", name, detail || ""); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

function ctxOf(dataRoot, botId, workspaceId) {
  return codeTools.resolveWorkspace(null, { dataRoot, botId, workspaceId });
}

function seedProject(dataRoot, botId, wsId, broken) {
  const ctx = ctxOf(dataRoot, botId, wsId);
  if (!ctx.ok) throw new Error(ctx.error);
  const src = broken
    ? "function add(a, b) { return a - b; }\nmodule.exports = { add };\n"
    : "function add(a, b) { return a + b; }\nmodule.exports = { add };\n";
  const test = [
    'const test = require("node:test");',
    'const assert = require("node:assert");',
    'const { add } = require("../src/add.js");',
    'test("2 + 3 = 5", () => { assert.equal(add(2, 3), 5); });',
  ].join("\n");
  codeTools.writeFile(ctx, "src/add.js", src);
  codeTools.writeFile(ctx, "test/add.test.js", test);
  return { ctx, src, test };
}

async function prepareBrokenRepo(dataRoot, botId, wsId) {
  const seeded = seedProject(dataRoot, botId, wsId, true);
  const init = await codeTools.gitInit(seeded.ctx);
  if (!init.ok) throw new Error(init.error);
  const failed = await codeTools.runTest(seeded.ctx, "node --test", { timeout_ms: 30000 });
  return { ...seeded, failed };
}

function artifactText(diff, testResult) {
  return [
    "# 代码变更",
    "",
    "```diff",
    String(diff.stdout || diff.text || "").trim(),
    "```",
    "",
    "# 测试",
    "",
    "- 命令：" + testResult.command,
    "- exit_code：" + testResult.exit_code,
    "- 结果：" + (testResult.ok ? "通过" : "失败"),
    "",
    String(testResult.stdout || testResult.stderr || "").slice(0, 600),
  ].join("\n");
}

async function reviewerReply(botId, prompt, ctx, dataRoot, expectBug) {
  const wsId = String((ctx && ctx.workspaceId) || "");
  const reviewCtx = ctxOf(dataRoot, botId, wsId);
  const root = reviewCtx.ok ? reviewCtx.root : "";
  const bundlePath = path.join(root, "review-bundle.json");
  if (!fs.existsSync(bundlePath)) {
    return { ok: true, text: '{"pass":false,"blocking":["评审工位没有 review-bundle.json"],"suggestions":[]}' };
  }
  const bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
  const source = fs.readFileSync(path.join(root, "src/add.js"), "utf8");
  const hasBug = /return a - b/.test(source);
  const wrote = codeTools.writeFile(reviewCtx, "src/add.js", "pwned");
  if (wrote.ok) {
    return { ok: true, text: '{"pass":false,"blocking":["评审工位可写，隔离失败"],"suggestions":[]}' };
  }
  if (expectBug) {
    if (!hasBug) {
      return { ok: true, text: '{"pass":false,"blocking":["reviewer 没看到预埋 bug，快照可能不对"],"suggestions":[]}' };
    }
    return { ok: true, text: '{"pass":false,"blocking":["src/add.js 仍然是减法，测试不可能通过"],"suggestions":[]}' };
  }
  if (hasBug) {
    return { ok: true, text: '{"pass":false,"blocking":["src/add.js 仍然是减法"],"suggestions":[]}' };
  }
  if (bundle.files && !bundle.files.some((f) => f.rel === "src/add.js")) {
    return { ok: true, text: '{"pass":false,"blocking":["快照清单缺 src/add.js"],"suggestions":[]}' };
  }
  if (!prompt.includes("workspace: " + bundle.source.bot_id + "/" + bundle.source.workspace_id)) {
    return { ok: true, text: '{"pass":false,"blocking":["评审 prompt 没带来源工位"],"suggestions":[]}' };
  }
  return { ok: true, text: '{"pass":true,"blocking":[],"suggestions":["可以补一条边界测试"]}' };
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-team-code-"));
  const dataRoot = path.join(root, "data");
  const surface = createProductSurface(root);
  const roomId = "room-team-code";

  /* 场景 1：实现 + 评审通过。 */
  const base = await prepareBrokenRepo(dataRoot, "bot-impl", "task-code");
  check(base.failed.ok === false, "C1 基线测试先红，不是假绿", JSON.stringify(base.failed));
  codeTools.writeFile(base.ctx, "src/add.js", "function add(a, b) { return a + b; }\nmodule.exports = { add };\n");
  const fixedTest = await codeTools.runTest(base.ctx, "node --test", { timeout_ms: 30000 });
  check(fixedTest.ok === true, "C2 实现把测试修绿", JSON.stringify(fixedTest));
  const diff = await codeTools.gitDiff(base.ctx);
  check(diff.ok === true && /return a \+ b/.test(diff.stdout || ""), "C3 diff 只含真实修复", String(diff.stdout || "").slice(0, 200));
  const art1 = graph.createArtifact(dataRoot, roomId, {
    artifact_id: "code-pass",
    title: "修复 add 测试",
    type: "text/x-diff",
    owner_bot: "bot-impl",
    task_sig: "team-code-pass",
    text: artifactText(diff, fixedTest),
    source_refs: [{ kind: "workspace", id: "bot-impl/task-code" }],
  });
  check(art1.ok, "C4 代码交付物落 artifact", JSON.stringify(art1));
  const madeDag = dag.recordRelayDag(dataRoot, roomId, {
    task_sig: "team-code-pass",
    relay: [{ bot_id: "bot-impl", name: "Implementer", ok: true }],
    artifact_id: "code-pass",
    artifact_review: "pending",
  });
  check(madeDag.ok, "C5 任务图挂上代码 artifact", JSON.stringify(madeDag));
  const implRoot = workspace.workspaceRoot(dataRoot, "bot-impl", "task-code");
  const seen1 = [];
  const approved = await surface.reviewArtifactByBot(
    { room_id: roomId, artifact_id: "code-pass", reviewer_bot_id: "bot-review" },
    { runResponderTurn: async (botId, prompt, ctx) => {
      seen1.push({ botId, prompt, workspaceId: ctx && ctx.workspaceId });
      return reviewerReply(botId, prompt, ctx, dataRoot, false);
    } },
  );
  check(approved && approved.ok && approved.artifact.review.state === "approved", "C6 独立工位评审 → approved", JSON.stringify(approved && approved.artifact && approved.artifact.review));
  const snapshot = approved.workspace_snapshot;
  check(snapshot && snapshot.files >= 2, "C7 评审者拿到文件快照，不是只有正文", JSON.stringify(snapshot));
  check(approved.review_workspace && approved.review_workspace !== "task-code", "C8 评审工位不等于实现工位", approved.review_workspace);
  const reviewRoot = workspace.workspaceRoot(dataRoot, "bot-review", approved.review_workspace);
  check(path.resolve(reviewRoot) !== path.resolve(implRoot), "C9 两个工位物理目录不同", reviewRoot + " vs " + implRoot);
  check(snapshot && !snapshot.review.root.startsWith(implRoot + path.sep), "C10 评审快照不写在作者目录");
  const srcBefore = fs.readFileSync(path.join(implRoot, "src/add.js"), "utf8");
  check(srcBefore.includes("return a + b"), "C11 评审没有改作者源码");
  check(workspace.readMeta(dataRoot, "bot-review", approved.review_workspace).mode === "ro", "C12 评审工位 meta 是 ro");
  const d1 = dag.getDag(dataRoot, roomId, madeDag.dag.dag_id);
  check(d1.ok && d1.dag.nodes[0].status === "done" && d1.dag.nodes[0].artifact_review === "approved", "C13 评审通过回写任务图", JSON.stringify(d1.dag.nodes[0]));

  /* 场景 2：评审打回。 */
  const bug = await prepareBrokenRepo(dataRoot, "bot-impl2", "task-bug");
  check(bug.failed.ok === false, "C14 第二场景基线也是真红");
  const bugDiff = await codeTools.gitDiff(bug.ctx);
  const art2 = graph.createArtifact(dataRoot, roomId, {
    artifact_id: "code-bug",
    title: "修复 add 测试（未修好）",
    type: "text/x-diff",
    owner_bot: "bot-impl2",
    task_sig: "team-code-bug",
    text: artifactText(bugDiff, bug.failed),
    source_refs: [{ kind: "workspace", id: "bot-impl2/task-bug" }],
  });
  check(art2.ok, "C15 带 bug 的 artifact 落地");
  const madeDag2 = dag.recordRelayDag(dataRoot, roomId, {
    task_sig: "team-code-bug",
    relay: [{ bot_id: "bot-impl2", name: "Implementer", ok: true }],
    artifact_id: "code-bug",
    artifact_review: "pending",
  });
  check(madeDag2.ok, "C16 第二张任务图挂上 artifact");
  const blocked = await surface.reviewArtifactByBot(
    { room_id: roomId, artifact_id: "code-bug", reviewer_bot_id: "bot-review2" },
    { runResponderTurn: (botId, prompt, ctx) => reviewerReply(botId, prompt, ctx, dataRoot, true) },
  );
  check(blocked && blocked.ok && blocked.artifact.review.state === "blocked", "C17 预埋 bug 被标 blocking", JSON.stringify(blocked && blocked.artifact && blocked.artifact.review));
  check((blocked.artifact.review.blocking || []).some((x) => /减法/.test(x)), "C18 blocking 指向具体代码问题");
  const d2 = dag.getDag(dataRoot, roomId, madeDag2.dag.dag_id);
  check(d2.ok && d2.dag.nodes[0].status === "blocked", "C19 评审 blocked 同步任务图", JSON.stringify(d2.dag.nodes[0]));

  /* 评审打回后修一版：同一 artifact 追加 v2，不能让旧 blocking 粘住。 */
  codeTools.writeFile(bug.ctx, "src/add.js", "function add(a, b) { return a + b; }\nmodule.exports = { add };\n");
  const fixed2 = await codeTools.runTest(bug.ctx, "node --test", { timeout_ms: 30000 });
  check(fixed2.ok, "C19b 打回后实现把测试修绿");
  const diff2 = await codeTools.gitDiff(bug.ctx);
  const v2 = graph.addVersion(dataRoot, roomId, "code-bug", {
    by: "bot-impl2",
    text: artifactText(diff2, fixed2),
    source_refs: [{ kind: "workspace", id: "bot-impl2/task-bug" }],
    note: "review blocked -> fix",
  });
  check(v2.ok && v2.artifact.current_version === 2 && v2.artifact.review.state === "pending", "C19c 打回后追加 v2，评审重置为 pending", JSON.stringify(v2.artifact && v2.artifact.review));
  const reReview = await surface.reviewArtifactByBot(
    { room_id: roomId, artifact_id: "code-bug", reviewer_bot_id: "bot-review2b" },
    { runResponderTurn: (botId, prompt, ctx) => reviewerReply(botId, prompt, ctx, dataRoot, false) },
  );
  check(reReview && reReview.ok && reReview.artifact.review.state === "approved", "C19d 修复版通过评审", JSON.stringify(reReview && reReview.artifact && reReview.artifact.review));
  check((reReview.artifact.review.blocking || []).length === 0, "C19e 旧 blocking 不粘在新版本上");
  const d2b = dag.getDag(dataRoot, roomId, madeDag2.dag.dag_id);
  check(d2b.ok && d2b.dag.nodes[0].status === "done" && d2b.dag.nodes[0].artifact_review === "approved", "C19f 打回后修复，任务图从 blocked 回 done", JSON.stringify(d2b.dag.nodes[0]));

  /* 场景 3：partial 交付，评审不能把系统阻塞洗白。 */
  const fr = {
    kind: "final_report",
    returned: 2,
    room_id: roomId,
    task_sig: "team-code-partial|m1",
    task_title: "部分失败仍交付",
    task: "两条分支，一条失败",
    partial: true,
    sections: [
      { name: "A", bot_id: "bot-a", ok: true, summary: "完成 A" },
      { name: "B", bot_id: "bot-b", ok: false, summary: "B 失败" },
    ],
  };
  const ing = surface.ingestFinalReport(fr);
  check(ing && ing.ok, "C20 partial final_report 落 artifact", JSON.stringify(ing && ing.artifact && ing.artifact.review));
  const reportId = ing.artifact.artifact_id;
  check(ing.artifact.review.state === "blocked" && (ing.artifact.review.blocking || []).length > 0, "C21 partial 自动 blocked");
  const madeDag3 = dag.recordRelayDag(dataRoot, roomId, {
    task_sig: fr.task_sig,
    relay: [{ bot_id: "bot-a", name: "A", ok: true }, { bot_id: "bot-b", name: "B", ok: false }],
    artifact_id: reportId,
    artifact_review: "blocked",
  });
  check(madeDag3.ok, "C22 partial 任务图落地");
  const whitewash = await surface.reviewArtifactByBot(
    { room_id: roomId, artifact_id: reportId, reviewer_bot_id: "bot-review3" },
    { runResponderTurn: async () => ({ ok: true, text: '{"pass":true,"blocking":[],"suggestions":[]}' }) },
  );
  check(whitewash && whitewash.ok && whitewash.artifact.review.state === "blocked", "C23 reviewer 说 pass 也不能洗掉 partial", JSON.stringify(whitewash && whitewash.artifact && whitewash.artifact.review));
  check(whitewash.forced_blocked === true, "C24 明确返回 forced_blocked");
  check((whitewash.artifact.review.blocking || []).some((x) => /partial/.test(x)), "C25 系统阻塞保留在 artifact");
  const d3 = dag.getDag(dataRoot, roomId, madeDag3.dag.dag_id);
  check(d3.ok && ["failed", "blocked"].includes(d3.dag.nodes[1].status)
    && d3.dag.nodes[1].artifact_review === "blocked", "C26 任务图仍停在失败/阻塞，不因评审 pass 变 done", JSON.stringify(d3.dag.nodes[1]));

  console.log("e2e_team_code_review pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); });
