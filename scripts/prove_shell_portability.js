#!/usr/bin/env node
"use strict";

/**
 * shell 脚本的可移植性门禁（macOS bash 3.2 优先）。
 *
 * 事故：`scripts/smoke_grok_desktop_parity.sh` 在 macOS 上跑到 G-41 直接
 * `g41_id�: unbound variable` 整段退出 —— 那行写的是
 *
 *     ok "G-41 GP-M41 $g41_id：$g41_lab"
 *
 * bash 3.2（macOS 自带）在非 ASCII locale 下把变量名后面的多字节字符当成了
 * **名字的一部分**，于是去查一个叫 `g41_id�` 的变量，`set -u` 当场中止。
 * Linux 的 bash 4/5 不会有这个问题 —— 也就是说 CI 全绿、用户机器上一跑就死，
 * 典型的「只有开发者本人不会踩到」的坑。修法只有一个：变量后面紧跟非 ASCII
 * 字符（中文、全角标点、以及 `·` 这类符号）时，一律写 `${var}`。
 *
 * 这道门只做两件事：
 *   SP-01 scripts/ 下每个 .sh 都能 `bash -n` 通过（语法层）；
 *   SP-02 命令位置没有 `$var` 紧跟非 ASCII 字符（注释里不展开，不算）。
 *
 * 它不断言脚本跑出来是对的业务结果 —— 那是各条矩阵的事。
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SCRIPTS = path.join(ROOT, "scripts");

let pass = 0;
let fail = 0;
const ok = (m) => {
  pass += 1;
  console.log("  ✓ " + m);
};
const bad = (m, why) => {
  fail += 1;
  console.log("  ✗ " + m + (why ? " — " + why : ""));
};

function shellFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      out.push(...shellFiles(p));
    } else if (e.name.endsWith(".sh")) {
      out.push(p);
    }
  }
  return out.sort();
}

const BASH = fs.existsSync("/bin/bash") ? "/bin/bash" : "bash";

/* ---- SP-01 语法 ---- */
const files = shellFiles(SCRIPTS);
const broken = [];
for (const f of files) {
  const r = spawnSync(BASH, ["-n", f], { encoding: "utf8" });
  if (r.status !== 0) broken.push(path.relative(ROOT, f) + ": " + String(r.stderr || "").trim().split("\n")[0]);
}
broken.length === 0
  ? ok("SP-01 " + files.length + " 个 .sh 全过 `bash -n`")
  : bad("SP-01 语法不通的脚本", broken.slice(0, 3).join(" | "));

/* ---- SP-02 变量后面紧跟多字节字符 ---- */
/* 逆向断言：把每条命中都列出来，命中数必须是 0。注释行不展开变量，跳过。 */
const TRAP = /\$[A-Za-z_][A-Za-z0-9_]*(?=[^\x00-\x7f])/;
const hits = [];
for (const f of files) {
  const lines = fs.readFileSync(f, "utf8").split("\n");
  lines.forEach((line, i) => {
    const code = line.split(/\s#\s/)[0];
    if (/^\s*#/.test(line)) return;
    if (TRAP.test(code)) hits.push(path.relative(ROOT, f) + ":" + (i + 1) + "  " + line.trim().slice(0, 80));
  });
}
hits.length === 0
  ? ok("SP-02 没有 `$var` 紧跟中文/全角字符（bash 3.2 会把它并进变量名）")
  : bad("SP-02 需要写 ${var} 的位置", hits.slice(0, 5).join(" | "));

/* 负向对照：把这条规则本身喂一遍，必须命中。否则正则是恒真的废断言。 */
const probe = '$g：$x';
TRAP.test(probe) ? ok("SP-02 负向对照：样例 `$g：` 会被判红（断言不是恒真）") : bad("SP-02 负向对照失效");

console.log("\nprove_shell_portability: PASS=" + pass + " FAIL=" + fail);
process.exit(fail === 0 ? 0 : 1);
