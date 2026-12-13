/* box_relink_shared.js — 把包根那几个文件的 `../shared/X` 改指到包内 `./shared/X`。
 *
 * 为什么需要这一步（第 45 轮）
 * ---------------------------
 * 仓库里 `hosts/desktop/X.js` 与 `hosts/shared/Y.js` 是兄弟目录，所以源文件写
 * `require("../shared/Y")` 是对的。Box 是**平铺**的：
 *
 *   <box>/room_orchestrator.js     ← hosts/desktop/room_orchestrator.js
 *   <box>/shared/room_context.js   ← hosts/shared/room_context.js
 *
 * 于是 `../shared/Y` 从包根出发指向**包外**（`<box>/../shared/Y`），而 host_ffi 那类
 * 「往上一层找 <名字>.js」的查找又必须让根文件留在包根 —— 两个方向不可能同时靠布局
 * 满足。`room_orchestrator` 里那处 `require("../shared/room_context")` 写在 try/catch
 * 里，被咽成「没写交接」，症状是交接四行写全了 Box 上仍判 `missing_handoff`。
 *
 * 所以这一层差异在**打包时**一次改好：只改「包内确实有这份副本」的那些 require，
 * 源文件继续写仓库里正确的相对路径（开发态不受影响）。指不到的**不改**——留给
 * `check_box_requires.js` 当场报红，绝不用改写把「漏拷文件」伪装成「路径问题」。
 *
 * 不去每个源文件里写 try-chain 的原因：那种写法已经有 3 处（event_mirror_ref、
 * team_paths、wx_card），每加一个共享模块就要人记得写一遍；而漏写的那次不会红，
 * 只会在用户那台机器上变成一个安静的错误结论。打包层改一次，这一类就断了。
 *
 * 用法：
 *   node scripts/box_relink_shared.js <包目录>            # 就地改
 *   node scripts/box_relink_shared.js <包目录> --check    # 只报「还能改但没改」的条数
 */
"use strict";

const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
const CHECK = args.includes("--check");
const out = path.resolve(args.find((a) => !a.startsWith("--")) || "");
if (!out || !fs.existsSync(out)) {
  console.error(`box_relink_shared: 目录不存在：${out || "（没传参数）"}`);
  process.exit(2);
}

const SPEC = /require\(\s*(['"])\.\.\/shared\/([^'"]+)\1\s*\)/g;

/** 包内有没有这份副本：`X`、`X.js`、`X/index.js` 任一存在才算。 */
function packedInShared(rest) {
  const base = path.join(out, "shared", rest);
  return [base, `${base}.js`, path.join(base, "index.js")].some(
    (p) => fs.existsSync(p) && fs.statSync(p).isFile(),
  );
}

/** 只处理包根一层的 .js：`shared/` 里的文件本来就用 `./X`，`data/`、`bin/` 没有 js。 */
const rootFiles = fs.readdirSync(out, { withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith(".js"))
  .map((e) => path.join(out, e.name));

let relinked = 0;
let filesTouched = 0;
const stuck = [];

for (const file of rootFiles) {
  const src = fs.readFileSync(file, "utf8");
  let hit = 0;
  const next = src.replace(SPEC, (whole, q, rest) => {
    if (!packedInShared(rest)) {
      stuck.push(`${path.basename(file)} → ../shared/${rest}（包里没有这份副本）`);
      return whole;
    }
    hit += 1;
    return `require(${q}./shared/${rest}${q})`;
  });
  if (!hit) continue;
  relinked += hit;
  filesTouched += 1;
  if (!CHECK) fs.writeFileSync(file, next);
}

const verb = CHECK ? "还能改但没改" : "改指到包内副本";
console.log(`[box-relink] ${relinked} 处 ../shared/… ${verb}，涉及 ${filesTouched} 个包根文件`);
if (stuck.length) {
  for (const s of stuck) console.error(`  · ${s}（不改写，交给 check_box_requires 报红）`);
}

if (CHECK) {
  /* --check：打包后还有「可改没改」的就红，防止有人跳过改写步骤。 */
  if (relinked) {
    console.error(`[box-relink] --check：${relinked} 处仍指向包外，先跑一次不带 --check 的改写`);
    process.exit(1);
  }
  process.exit(0);
}
/* 指不到的不算本脚本的失败：那是「漏拷」，由 check_box_requires 判，各自报各自的账。 */
process.exit(0);
