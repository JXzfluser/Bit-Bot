#!/usr/bin/env node
/* prove_moon_env.js — 工具链版本闸（第 46 轮 / D-022）
 *
 * 为什么需要这道门：第 45 轮打一次包，172 个错误全是
 * `OrdinaryStoreIo does not implement trait Eq`。源码没错，是 `pack-box.sh`
 * 无条件把 `~/.moon/bin` 顶到 PATH 最前，本机那份是 0.1.20261012，编不动这棵树；
 * 而错误里一个字都没提版本。修完之后同一行还残在 21 个脚本里（`stage_kernel.sh`、
 * `start-runtime.sh`、`prove_kernel_binary.sh`…），谁在那种机器上跑谁重演一次。
 *
 * 这道门不看注释、不看意图，只看行为：
 *   S1 PATH 上已有新版、HOME 里是旧版 → 必须用 PATH 上那份（旧的绝不顶上来）
 *   S2 只有旧版 → 必须**失败**，且错误里带版本号与「trait」提示，不许 172 个假错误替它说话
 *   S3 BITBOT_MOON 指定 → 用它，并把 MOON_HOME 跟着换（否则读到半截模块缓存）
 *   S4 软版本 → 没有可用版本时**不动 PATH**、不失败
 *   S5 版本比较本身（0.1.20261012 < 0.1.20261207 < 0.1.20261301）
 *   S6 仓库现状：没有任何 *.sh 再无条件 prepend；凡是调用 moon 的脚本都 source 了它
 *   S7 所有 *.sh 过 `bash -n`
 *
 * 用法：node scripts/prove_moon_env.js [--verbose]
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const SCRIPTS = path.join(REPO, "scripts");
const HELPER = path.join(SCRIPTS, "moon_env.sh");
const VERBOSE = process.argv.includes("--verbose");

let checks = 0;
let failed = 0;
const fails = [];

function ok(name, cond, detail) {
  checks += 1;
  if (cond) {
    if (VERBOSE) console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    fails.push(`${name}${detail ? " :: " + detail : ""}`);
    console.log(`  FAIL ${name}${detail ? " :: " + detail : ""}`);
  }
}

function stub(file, version) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\necho "moon ${version} (stub 2026-01-01)"\n`, { mode: 0o755 });
}

// 在受控环境里 source 助手，回报「最后选中谁」。
function probe({ moonPath, home, fallbacks, fn = "bitbot_use_moon", bitbotMoon }) {
  const script = `
set -u
. "${HELPER}"
${fn}; rc=$?
printf 'RC=%s\\n' "$rc"
printf 'WHICH=%s\\n' "$(command -v moon 2>/dev/null || true)"
printf 'MOONHOME=%s\\n' "\${MOON_HOME:-}"
printf 'PATHV=%s\\n' "$PATH"
`;
  const env = {
    PATH: moonPath,
    HOME: home,
    BITBOT_MOON_FALLBACKS: fallbacks,
    BITBOT_MOON_MIN: "0.1.20261207",
  };
  if (bitbotMoon) env.BITBOT_MOON = bitbotMoon;
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env });
  const out = r.stdout || "";
  const grab = (k) => {
    const m = out.match(new RegExp(`^${k}=(.*)$`, "m"));
    return m ? m[1].trim() : "";
  };
  return { rc: Number(grab("RC")), which: grab("WHICH"), moonHome: grab("MOONHOME"), path: grab("PATHV"), stdout: out, stderr: r.stderr || "" };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-moonenv-"));
try {
  const OLD = "0.1.20261012";
  const NEW = BUILD_VERSION();
  const homeOld = path.join(tmp, "home-old");
  const oldBin = path.join(homeOld, ".moon", "bin", "moon");
  stub(oldBin, OLD);
  const newRoot = path.join(tmp, "moon-new");
  const newBin = path.join(newRoot, "bin", "moon");
  stub(newBin, NEW);
  const sysPath = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");

  // S1：PATH 上是新版、HOME 里是旧版 —— 这就是第 45 轮的现场
  const s1 = probe({ moonPath: `${path.dirname(newBin)}:${sysPath}`, home: homeOld, fallbacks: oldBin });
  ok("S1 PATH 上有新版时用它，HOME 里旧版不顶上来",
    s1.rc === 0 && s1.which === newBin, `rc=${s1.rc} which=${s1.which}`);
  ok("S1' 旧版目录没有混进 PATH", !s1.path.split(":").includes(path.dirname(oldBin)), s1.path);

  // S2：只有旧版 —— 必须红，并且说清是版本问题
  const s2 = probe({ moonPath: sysPath, home: homeOld, fallbacks: oldBin });
  ok("S2 只有旧版时失败（返回 2）", s2.rc === 2, `rc=${s2.rc}`);
  ok("S2' 错误里带「要求哪个版本」与「本机是哪个版本」",
    s2.stderr.includes("0.1.20261207") && s2.stderr.includes(OLD), s2.stderr.slice(0, 200));
  ok("S2'' 错误里点明 trait 假错误的来历",
    /trait/.test(s2.stderr) && /Eq/.test(s2.stderr), s2.stderr.slice(0, 160));

  // S3：BITBOT_MOON 指定新版，MOON_HOME 跟着换
  const s3 = probe({ moonPath: sysPath, home: homeOld, fallbacks: oldBin, bitbotMoon: newBin });
  ok("S3 BITBOT_MOON 指定的新版被采用", s3.rc === 0 && s3.which === newBin, `rc=${s3.rc} which=${s3.which}`);
  ok("S3' MOON_HOME 跟着二进制一起换", s3.moonHome === newRoot, s3.moonHome);

  // S4：软版本在没有可用版本时不动 PATH、不失败
  const s4 = probe({ moonPath: sysPath, home: homeOld, fallbacks: oldBin, fn: "bitbot_use_moon_soft" });
  ok("S4 软版本没有可用版本时返回非零", s4.rc !== 0, `rc=${s4.rc}`);
  ok("S4' 软版本不把旧版塞进 PATH、也不改 PATH", s4.which === "" && s4.path === sysPath, `which=${s4.which} path=${s4.path}`);
  ok("S4'' 软版本不往 stderr 吐错误", s4.stderr.trim() === "", s4.stderr.slice(0, 120));

  // S5：版本比较
  const cmp = spawnSync("bash", ["-c", `
. "${HELPER}"
r=""
_bitbot_ver_ge 0.1.20261207 0.1.20261207 && r+="eq "
_bitbot_ver_ge 0.1.20261012 0.1.20261207 || r+="old "
_bitbot_ver_ge 0.1.20261301 0.1.20261207 && r+="newer "
_bitbot_ver_ge 0.2.0 0.1.20261207 && r+="minor "
_bitbot_ver_ge 0.1.2026120 0.1.20261207 || r+="short "
printf '%s' "$r"
`], { encoding: "utf8" });
  ok("S5 版本比较（相等/更旧/更新/次版本/位数不足）",
    (cmp.stdout || "").trim() === "eq old newer minor short", (cmp.stdout || "").trim());

  // S6：仓库现状
  const shs = fs.readdirSync(SCRIPTS).filter((f) => f.endsWith(".sh")).map((f) => path.join(SCRIPTS, f));
  const offenders = [];
  const needsHelper = [];
  for (const f of shs) {
    const src = fs.readFileSync(f, "utf8");
    const code = src.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    if (/export PATH="[^"]*\.moon\/bin/.test(code)) offenders.push(path.basename(f));
    if (path.basename(f) === "moon_env.sh") continue;
    const callsMoon = /\bmoon (build|test|run|check|fmt|info)\b|\bmoon_(test|build)_locked\b|\bbitbot_use_moon\b/.test(code);
    if (callsMoon && !/moon_env\.sh/.test(code)) needsHelper.push(path.basename(f));
  }
  ok("S6 没有任何脚本再无条件把 ~/.moon/bin 顶到 PATH 最前", offenders.length === 0, offenders.join(", "));
  ok("S6' 凡是调用 moon 的脚本都经过 moon_env.sh", needsHelper.length === 0, needsHelper.join(", "));

  // S7：语法
  const syntaxBad = shs.filter((f) => spawnSync("bash", ["-n", f], { encoding: "utf8" }).status !== 0).map((f) => path.basename(f));
  ok(`S7 ${shs.length} 个 *.sh 过 bash -n`, syntaxBad.length === 0, syntaxBad.join(", "));

  // S8：门禁自己别把「调用 moon」的判定写漏 —— 至少有一个脚本真的 source 了助手
  const sourced = shs.filter((f) => /moon_env\.sh/.test(fs.readFileSync(f, "utf8"))).length;
  ok("S8 至少有 12 个脚本接入助手（存量迁移没被偷偷回退）", sourced >= 12, `实际 ${sourced}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nprove_moon_env: ${checks - failed}/${checks} 通过`);
if (failed) {
  for (const f of fails) console.log("  - " + f);
  process.exit(1);
}

function BUILD_VERSION() {
  // 「新版」用比门槛更高的一个版本，避免与 D-016 的固定版本耦合：
  // 门槛是 0.1.20261207，这里只要求「明显更新」。
  return "0.1.20261220";
}
