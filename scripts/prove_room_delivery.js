#!/usr/bin/env node
"use strict";

/**
 * prove_room_delivery —— 成员的产出必须落到群目录（2026-12-05 真跑暴露的缝）。
 *
 * 现场：写作答「已写入 04-review/check-2026-12-05.md（33 行）」，组长回
 * 「文件在我这边看不到，但写作说已经写入」。文件真写了，只是落在成员私有工位
 * `data/workspaces/<bot>/task-<sig>/` ⇒ 群里、页面上、下一棒都看不见。
 *
 * 这里断四件事：
 *   RD-1 成员工位里的文件被搬进 `data/workspace/<群名>/`，目录层级不变
 *   RD-2 幂等：同一批文件搬两遍，结果一致、不产生重复
 *   RD-3 不是交付的东西不搬：meta.json、隐藏目录、.tmp-* 临时件
 *   RD-4 自述 vs 事实：说写了但没产出 ⇒ claimed_missing 点名；真产出了 ⇒ 空
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const delivery = require("../hosts/shared/room_delivery");

let pass = 0;
let fail = 0;
function check(id, ok, detail) {
  if (ok) {
    pass += 1;
    console.log("  ✓ " + id + (detail ? " — " + detail : ""));
  } else {
    fail += 1;
    console.log("  ✗ " + id + (detail ? " — " + detail : ""));
  }
}

function mkRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-delivery-"));
}

function seedWorkspace(dataRoot, botId, taskSig, files) {
  const root = path.join(dataRoot, "workspaces", botId, delivery.botWorkspaceId(taskSig));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, "utf8");
  }
  return root;
}

const SIG = "room-x|room-msg-1";
const BOT = "asst-1";

/* RD-1 */
{
  const dataRoot = mkRoot();
  seedWorkspace(dataRoot, BOT, SIG, {
    "04-review/check.md": "# 清单\n三行\n",
    "03-drafts/note.md": "草稿\n",
  });
  const r = delivery.mirrorProduced({ dataRoot, roomTitle: "内容组", botId: BOT, taskSig: SIG });
  const dest = path.join(dataRoot, "workspace", "内容组", "04-review", "check.md");
  const ok = r.ok && r.files.length === 2 && fs.existsSync(dest) && fs.readFileSync(dest, "utf8") === "# 清单\n三行\n";
  check("RD-1 产出搬进群目录，层级不变", ok, "files=" + r.files.map((f) => f.path).join(","));
  /* 原工位仍留档（可复查） */
  const keep = fs.existsSync(path.join(dataRoot, "workspaces", BOT, delivery.botWorkspaceId(SIG), "04-review/check.md"));
  check("RD-1b 原工位留档不删", keep);
}

/* RD-2 幂等 */
{
  const dataRoot = mkRoot();
  seedWorkspace(dataRoot, BOT, SIG, { "04-review/check.md": "v1\n" });
  const a = delivery.mirrorProduced({ dataRoot, roomTitle: "内容组", botId: BOT, taskSig: SIG });
  const b = delivery.mirrorProduced({ dataRoot, roomTitle: "内容组", botId: BOT, taskSig: SIG });
  const destDir = path.join(dataRoot, "workspace", "内容组", "04-review");
  const names = fs.readdirSync(destDir);
  check("RD-2 搬两遍不产生重复", a.files.length === 1 && b.files.length === 1 && names.length === 1, "entries=" + names.join(","));
}

/* RD-3 噪声不搬 */
{
  const dataRoot = mkRoot();
  seedWorkspace(dataRoot, BOT, SIG, {
    "meta.json": "{}",
    "04-review/ok.md": "ok\n",
    ".cache/blob.md": "no\n",
    "04-review/ok.md.tmp-123-abc": "half\n",
  });
  const r = delivery.mirrorProduced({ dataRoot, roomTitle: "内容组", botId: BOT, taskSig: SIG });
  const paths = r.files.map((f) => f.path);
  const ok = paths.length === 1 && paths[0] === "04-review/ok.md";
  check("RD-3 meta.json / 隐藏目录 / 临时件不搬", ok, "files=" + paths.join(","));
}

/* RD-4 自述 vs 事实 */
{
  const said = "清单已写入 `04-review/check.md`（共 33 行）";
  check("RD-4a 说了却没产出 ⇒ 点名", JSON.stringify(delivery.missingClaims(said, [])) === JSON.stringify(["04-review/check.md"]));
  check("RD-4b 真产出了 ⇒ 不点名", delivery.missingClaims(said, [{ path: "04-review/check.md" }]).length === 0);
  const bare = "已经落到 03-drafts/2026-12-05.md，另外还有 05-publish/plan.md";
  check("RD-4c 裸写路径也能认出来（两条）", delivery.claimedFiles(bare).length === 2, JSON.stringify(delivery.claimedFiles(bare)));
  check("RD-4d 不是文件的说法不当成文件", delivery.claimedFiles("我这边看不 04-review/ 这个目录").length === 0);
}

/* 没有工位 ⇒ 不抛、如实返回空 */
{
  const dataRoot = mkRoot();
  const r = delivery.mirrorProduced({ dataRoot, roomTitle: "空群", botId: "asst-none", taskSig: SIG });
  check("RD-5 没有工位时不抛（返回空）", r.ok === true && r.files.length === 0 && r.empty === "no_workspace");
}

console.log("prove_room_delivery: PASS=" + pass + " FAIL=" + fail);
process.exit(fail ? 1 : 0);
