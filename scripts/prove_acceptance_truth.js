#!/usr/bin/env node
"use strict";

/**
 * prove_acceptance_truth —— 验收要判「对不对」，不只看「有没有」（2026-12-05）
 *
 * 事故：成员回「work/post-6.md，262 字节，读回一致」；另一轮回「共 3 条」而
 * 正文只有 1 条。旧验收只看文件在不在、字够不够、有没有链接 ⇒ 全过。
 *
 * 判据：
 *   A1 字节数与交付文件一致 ⇒ 过
 *   A2 字节数对不上 ⇒ 驳回 claimed_size_mismatch
 *   A3 汇报里出现两个不同字节数（多版本）⇒ 不硬判（宁放不误杀）
 *   A4 声明 3 条、正文 1 条 ⇒ 驳回 claimed_items_mismatch
 *   A5 声明 3 条、正文 3 条 ⇒ 过
 *   A6 散文里提到「3 条」但正文没有条目结构 ⇒ 不杀（数不出就不判）
 *   A7 judgeStage 文件通道真的接上了这条判据
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const orch = require(path.join(__dirname, "..", "hosts/desktop/room_orchestrator"));

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log("ok", name); }
  else { fail += 1; console.error("FAIL", name, detail || ""); }
};

const body3 = [
  "## 情报卡 1",
  "- 事实：A",
  "## 情报卡 2",
  "- 事实：B",
  "## 情报卡 3",
  "- 事实：C",
].join("\n");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-accept-"));
const file = path.join(root, "out.md");
fs.writeFileSync(file, body3, "utf8");
const bytes = Buffer.byteLength(body3, "utf8");

const v1 = orch.verifyClaims({ text: "已落盘，" + bytes + " 字节，读回一致", content: body3, artifact: { path: file, bytes } });
check("A1 字节对得上 ⇒ 过", v1.pass === true, v1.reason);

const v2 = orch.verifyClaims({ text: "已落盘，" + (bytes + 30) + " 字节", content: body3, artifact: { path: file, bytes } });
check("A2 字节对不上 ⇒ 驳回", v2.pass === false && v2.code === "claimed_size_mismatch", JSON.stringify(v2));

const v3 = orch.verifyClaims({ text: "版本 A 371 字节，版本 B 405 字节", content: body3, artifact: { path: file, bytes } });
check("A3 多版本数字 ⇒ 不硬判", v3.pass === true, JSON.stringify(v3));

const oneItem = "## 情报卡 1\n- 事实：A";
const v4 = orch.verifyClaims({ text: "共 3 条情报卡", content: oneItem, artifact: null });
check("A4 声明 3 条、正文 1 条 ⇒ 驳回", v4.pass === false && v4.code === "claimed_items_mismatch", JSON.stringify(v4));

const v5 = orch.verifyClaims({ text: "共 3 条情报卡", content: body3, artifact: null });
check("A5 声明 3 条、正文 3 条 ⇒ 过", v5.pass === true, JSON.stringify(v5));

const v6 = orch.verifyClaims({ text: "今天有 3 条新闻值得写，我写了一篇短文", content: "一段正常的短文，没有条目结构。", artifact: null });
check("A6 数不出条目 ⇒ 不杀", v6.pass === true, JSON.stringify(v6));

const verdict = orch.judgeStage({
  text: "已落盘 work/out.md，" + (bytes + 12) + " 字节",
  contract: { expect_file: true, path: file, rules: { min_chars: 10 } },
  dataRoot: root,
  roomTitle: "验收群",
  date: "2026-12-05",
});
check("A7 judgeStage 文件通道接上字节核对", verdict.pass === false && verdict.code === "claimed_size_mismatch", JSON.stringify(verdict).slice(0, 200));

/* A8/A9 声称的落盘路径必须真的存在（2026-12-05 真跑：成员说写了
 * work/sheet-filtered.md，实际交付落在 post-*.md，用户点过去是空的）。 */
const v8 = orch.verifyClaims({ text: "已落盘 work/nope-xyz.md", content: body3, artifact: null, targetPath: file });
check("A8 说落盘到不存在的文件 ⇒ 驳回", v8.pass === false && v8.code === "claimed_path_missing", JSON.stringify(v8));
const v9 = orch.verifyClaims({ text: "已落盘 " + file, content: body3, artifact: null, targetPath: file });
check("A9 说的路径真存在 ⇒ 过", v9.pass === true, JSON.stringify(v9));
const v10 = orch.verifyClaims({ text: "正文里提到 config/foo.md 的写法", content: body3, artifact: null, targetPath: file });
check("A10 只提到路径、没说落盘 ⇒ 不判", v10.pass === true, JSON.stringify(v10));

console.log("prove_acceptance_truth: PASS=" + pass + " FAIL=" + fail);
try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
process.exit(fail ? 1 : 0);
