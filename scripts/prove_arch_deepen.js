#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const { readMainSource } = require("./lib_main_source");
const REPO = path.resolve(__dirname, "..");

let pass = 0;
let fail = 0;
const ok = (m) => {
  pass++;
  console.log("  ✓ " + m);
};
const bad = (m, d) => {
  fail++;
  console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 220) : ""));
};

console.log("Architecture deepen proof");

for (const f of [
  "hosts/shared/wechat_readiness.js",
  "hosts/shared/wechat_human_board.js",
  "hosts/shared/wechat_review.js",
]) {
  if (fs.existsSync(path.join(REPO, f))) ok("exists " + f);
  else bad("missing " + f);
}

{
  const pipeSrc = fs.readFileSync(path.join(REPO, "hosts/shared/wechat_pipeline.js"), "utf8");
  if (
    /require\("\.\/wechat_review"\)/.test(pipeSrc) &&
    /markDeletedFromDraftBox/.test(pipeSrc) &&
    /machine_ready_count/.test(pipeSrc)
  ) {
    ok("pipeline wires review+delete+lanes");
  } else bad("pipeline wiring");
}

{
  const ns = fs.readFileSync(path.join(REPO, "scripts/north_star.js"), "utf8");
  if (/wechat_readiness/.test(ns) && /wechat_human_board/.test(ns) && /feltLoopView/.test(ns)) {
    ok("north_star uses shared modules + feltLoop");
  } else bad("north_star");
}

{
  const hb = require(path.join(REPO, "hosts/shared/wechat_human_board.js"));
  if (typeof hb.feltLoopView === "function" && typeof hb.humanBoardView === "function") {
    ok("human_board exports feltLoopView");
  } else bad("human_board exports");
}

{
  const wx = fs.readFileSync(path.join(REPO, "scripts/wx.js"), "utf8");
  if (/markDeletedFromDraftBox/.test(wx) && /wechat_human_board/.test(wx)) ok("wx board+delete stamp");
  else bad("wx");
}

{
  /* 第 159 轮起 wx:list handler 在 ipc/wx.js ⇒ 读主进程合并源（main.js + ipc/*.js）。 */
  const main = readMainSource(REPO);
  if (/rendererSafeListRow/.test(main) && !/media_id: pub\.media_id/.test(main)) ok("wx:list redacted");
  else bad("main list");
}

{
  const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wx-del-"));
  const articles = path.join(tmp, "wechat-mp", "articles", "art1");
  fs.mkdirSync(articles, { recursive: true });
  fs.writeFileSync(
    path.join(articles, "state.json"),
    JSON.stringify({
      id: "art1",
      title: "T",
      stage: "publish",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }),
  );
  fs.writeFileSync(path.join(articles, "publish.json"), JSON.stringify({ media_id: "MID_X", mode: "draft" }));
  fs.writeFileSync(path.join(tmp, "wechat-mp", "topics.json"), "[]");
  const pipe = createWechatPipeline({ dataRoot: tmp });
  const r = pipe.markDeletedFromDraftBox("MID_X");
  const pub = JSON.parse(fs.readFileSync(path.join(articles, "publish.json"), "utf8"));
  const need = pipe.statusBoard().need_you.length;
  const r2 = pipe.markDeletedFromDraftBox("MID_X");
  if (r.ok && pub.deleted_from_draft_box === true && need === 0 && r2.articles[0].already) {
    ok("U1 markDeletedFromDraftBox 幂等且清 need_you");
  } else bad("U1", JSON.stringify({ r, pub, need, r2 }));
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
}

{
  if (fs.existsSync(path.join(REPO, "GLOSSARY.md"))) ok("GLOSSARY.md present");
  else bad("GLOSSARY.md");
}

console.log(`prove_arch_deepen pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
