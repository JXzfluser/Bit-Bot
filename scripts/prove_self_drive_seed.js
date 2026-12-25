#!/usr/bin/env node
"use strict";

/**
 * prove_self_drive_seed — 有待发稿时不种重复「立下一篇」
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
let pass = 0;
let fail = 0;
const ok = (m) => {
  pass++;
  console.log("  ✓ " + m);
};
const bad = (m, d) => {
  fail++;
  console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 240) : ""));
};

console.log("Self-drive seed proof");

{
  const src = fs.readFileSync(path.join(REPO, "scripts/self_drive_day.js"), "utf8");
  if (
    /waitingPublish/.test(src) &&
    /unlinkedTopics/.test(src) &&
    /wechat_readiness/.test(src) &&
    /inspectArticle/.test(src)
  ) {
    ok("S1 self_drive_day 用 readiness + 待发时不立新稿");
  } else bad("S1", "missing guards");
}

{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-selfdrive-"));
  const copyTree = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) {
      const src = path.join(from, name);
      const dst = path.join(to, name);
      const st = fs.statSync(src);
      if (st.isDirectory()) copyTree(src, dst);
      else fs.copyFileSync(src, dst);
    }
  };
  const sourceMp = path.join(REPO, "data", "wechat-mp");
  const targetMp = path.join(tmp, "wechat-mp");
  if (fs.existsSync(sourceMp)) copyTree(sourceMp, targetMp);
  else fs.mkdirSync(targetMp, { recursive: true });
  fs.mkdirSync(path.join(tmp, "goals"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "goals", "goals.json"),
    JSON.stringify({ version: 1, goals: [] }, null, 2),
  );

  const articleId = "a-ready-001";
  const articleDir = path.join(targetMp, "articles", articleId);
  fs.mkdirSync(articleDir, { recursive: true });
  const draft = "这是一篇用于门禁的待发稿，正文已经排版并通过审稿。";
  fs.writeFileSync(path.join(articleDir, "draft.md"), draft);
  fs.writeFileSync(path.join(articleDir, "article.html"), "<p>正文</p>");
  fs.writeFileSync(
    path.join(articleDir, "state.json"),
    JSON.stringify({ id: articleId, title: "门禁待发稿", stage: "publish", created_at: new Date().toISOString() }),
  );
  fs.writeFileSync(
    path.join(articleDir, "review.json"),
    JSON.stringify({ ok: true, draft_sha1: crypto.createHash("sha1").update(draft).digest("hex") }),
  );
  fs.writeFileSync(path.join(articleDir, "publish.json"), JSON.stringify({ media_id: "wx-mock-media" }));

  const r = spawnSync(process.execPath, [path.join(REPO, "scripts/self_drive_day.js"), "--seed-only"], {
    encoding: "utf8",
    cwd: REPO,
    env: Object.assign({}, process.env, { BITBOT_DATA_ROOT: tmp }),
  });
  const out = String(r.stdout || "") + String(r.stderr || "");
  const goals = JSON.parse(fs.readFileSync(path.join(tmp, "goals", "goals.json"), "utf8"));
  const nextArt = (goals.goals || []).filter((g) => /立下一篇/.test(g.title || ""));
  const publishGate = (goals.goals || []).filter((g) => /发布/.test(g.title || ""));
  if (r.status === 0 && nextArt.length === 0 && publishGate.length >= 1) {
    ok("U1 临时 data：有待发时只种人发闸，不种立稿");
  } else bad("U1", JSON.stringify({ status: r.status, nextArt: nextArt.length, publishGate: publishGate.length, out: out.slice(0, 200) }));
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
}


{
  const { createGoalStore, goalBudgetStatus } = require(path.join(REPO, "hosts/shared/goal_store"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-goal-budget-"));
  const store = createGoalStore({ dataRoot: tmp });
  const made = store.add({
    title: "预算硬闸：轮次用尽",
    success: "有证据完成",
    owner_bot: "bot-budget",
    budget: { turns: 1, minutes: 10 },
  });
  const gid = made.goal && made.goal.id;
  const s1 = store.step(gid, { evidence: "第一步留下真实产出", next_action: "第二步" });
  const b1 = s1.ok ? goalBudgetStatus(s1.goal) : { exhausted: false, reason: "" };
  if (s1.ok && s1.goal.budget.turns_used === 1 && b1.exhausted && b1.reason === "turns") {
    ok("B1 轮次达到上限后预算判耗尽");
  } else bad("B1", JSON.stringify({ s1, b1 }));
  const s2 = store.step(gid, { evidence: "第二步没有预算还想推", next_action: "继续" });
  if (s2.ok === false && s2.error === "budget_exhausted" && s2.budget && s2.budget.reason === "turns") {
    ok("B2 预算耗尽后 goal 工具拒绝继续推进");
  } else bad("B2", JSON.stringify(s2));
  const sDone = store.step(gid, { evidence: "证据齐全，收成完成", state: "done" });
  if (sDone.ok === true && sDone.goal.state === "done") {
    ok("B3 预算耗尽仍允许带证据收成 done");
  } else bad("B3", JSON.stringify(sDone));

  const made2 = store.add({
    title: "预算硬闸：分钟用尽",
    success: "有证据完成",
    owner_bot: "bot-budget",
    budget: { turns: 5, minutes: 1 },
  });
  const gid2 = made2.goal && made2.goal.id;
  const tick = store.markTick(gid2, "2026-12-24T08:00:00.000Z");
  const elapsed = store.recordElapsed(gid2, 60000);
  const b2 = store.budgetStatus(elapsed.goal || {});
  if (tick.ok && elapsed.ok && elapsed.goal.budget.minutes_used === 1 && b2.exhausted && b2.reason === "minutes") {
    ok("B4 派发前落 last_tick_at，结束后按墙钟记分钟并判耗尽");
  } else bad("B4", JSON.stringify({ tick, elapsed, b2 }));

  const tickFile = path.join(tmp, "goals", "goals.json");
  const all = JSON.parse(fs.readFileSync(tickFile, "utf8"));
  all.goals.push({
    id: "g-active", title: "还有预算的目标", state: "open", owner_bot: "bot-budget",
    budget: { turns: 3, minutes: 30, turns_used: 0, minutes_used: 0 }, evidence: [],
  });
  fs.writeFileSync(tickFile, JSON.stringify(all, null, 2));
  const dry = spawnSync(process.execPath, [path.join(REPO, "scripts/goal_tick.js"), "--dry-run"], {
    encoding: "utf8", cwd: REPO, env: Object.assign({}, process.env, { BITBOT_DATA_ROOT: tmp }),
  });
  const dryOut = String(dry.stdout || "") + String(dry.stderr || "");
  if (dry.status === 0 && /预算耗尽/.test(dryOut) && /还有预算的目标/.test(dryOut)) {
    ok("B5 goal_tick --dry-run 跳过耗尽目标，只派有预算目标");
  } else bad("B5", JSON.stringify({ status: dry.status, out: dryOut.slice(0, 600) }));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
}


{
  const schedTmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-goal-schedule-"));
  const envBase = Object.assign({}, process.env, { BITBOT_DATA_ROOT: schedTmp });
  const printed = spawnSync(process.execPath, [path.join(REPO, "scripts/goal_schedule.js"), "--print"], {
    encoding: "utf8", cwd: REPO, env: envBase,
  });
  const printedOut = String(printed.stdout || "");
  const printOk = printed.status === 0 && /goal_tick\.js/.test(printedOut) && /--local/.test(printedOut)
    && (process.platform !== "darwin" || /com\.bitbot\.goal-tick/.test(printedOut));
  if (printOk) ok("B6 goal_schedule --print 生成免 token 的每日唤醒计划");
  else bad("B6", JSON.stringify({ status: printed.status, out: printedOut.slice(0, 400) }));

  if (process.platform === "darwin") {
    const agentDir = path.join(schedTmp, "agents");
    const inst = spawnSync(process.execPath, [path.join(REPO, "scripts/goal_schedule.js"), "--install"], {
      encoding: "utf8", cwd: REPO,
      env: Object.assign({}, envBase, { BITBOT_GOAL_AGENT_DIR: agentDir }),
    });
    const plistFile = path.join(agentDir, "com.bitbot.goal-tick.plist");
    const plistOut = fs.existsSync(plistFile) ? fs.readFileSync(plistFile, "utf8") : "";
    if (inst.status === 0 && /StartCalendarInterval/.test(plistOut) && /--local/.test(plistOut) && /goal_tick\.js/.test(plistOut)) {
      ok("B7 goal_schedule --install 写出 launchd plist（不主动 load）");
    } else bad("B7", JSON.stringify({ status: inst.status, out: String(inst.stdout || "").slice(0, 300) }));
  }
  try { fs.rmSync(schedTmp, { recursive: true, force: true }); } catch (_) {}
}

{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-product-goals-"));
  const env = Object.assign({}, process.env, { BITBOT_DATA_ROOT: tmp });
  const script = path.join(REPO, "scripts/product_goal_seed.js");
  const r1 = spawnSync(process.execPath, [script], { encoding: "utf8", cwd: REPO, env });
  const r2 = spawnSync(process.execPath, [script], { encoding: "utf8", cwd: REPO, env });
  const file = path.join(tmp, "goals", "goals.json");
  const rows = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")).goals || []) : [];
  const okFields = rows.length === 3 && rows.every((g) => g.owner_bot && g.success && g.due && g.budget && g.budget.turns > 0 && g.next_action);
  if (r1.status === 0 && r2.status === 0 && okFields && /跳过| = /.test(String(r2.stdout || ""))) {
    ok("B8 product_goal_seed 种下 3 条产品迭代目标且重复执行幂等");
  } else {
    bad("B8", JSON.stringify({ s1: r1.status, s2: r2.status, rows: rows.length, okFields, out: String(r2.stdout || "").slice(0, 300) }));
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
}

{
  const src = fs.readFileSync(path.join(REPO, "scripts/goal_tick.js"), "utf8");
  const localBlock = src.slice(src.indexOf("if (local) {"), src.indexOf("} else {", src.indexOf("if (local) {")));
  if (/agentLoop:\s*true/.test(localBlock)) ok("B9 goal_tick --local 走 AgentLoop（不落意图分类的排日程）");
  else bad("B9", "goal_tick --local runTurn 缺 agentLoop: true");
}

console.log(`prove_self_drive_seed pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
