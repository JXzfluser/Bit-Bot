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

console.log(`prove_self_drive_seed pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
