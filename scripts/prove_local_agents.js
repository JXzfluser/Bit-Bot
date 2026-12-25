#!/usr/bin/env node
"use strict";

/**
 * prove_local_agents.js — 第 224 轮：本地 Coding Agent Phase 0 只读探测契约。
 *
 * LA-01 引擎目录：claude / pi / codex / opencode 四个 CLI + workbuddy（桌面应用包）；未知 id → null。
 * LA-02 版本解析：`cli 2.1.251` / `cli 0.162.1` 抠出版本；空 / 乱码 → ""。
 * LA-03 空 PATH + 空 home：五引擎一律 not_found，path 为空。
 * LA-04 假 bin / 假 app bundle fixture：`~/.local/bin/<bin>` 打印版本、`~/Applications/WorkBuddy.app` 读 Info.plist → ready。
 * LA-05 接线：IPC 域注册只读通道、preload 桥、模型中心段、三语键就位。
 * LA-06 边界：共享模块不写盘、不联网、不读凭据目录（只做存在性判断）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const mod = require("../hosts/shared/local_agents_probe");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

/* LA-01 目录 */
const ids = mod.ENGINES.map((e) => e.id);
check(JSON.stringify(ids) === JSON.stringify(["claude", "pi", "codex", "opencode", "workbuddy"]), "LA-01 五引擎顺序 claude/pi/codex/opencode/workbuddy", ids);
for (const e of mod.ENGINES) {
  if (e.kind === "app") {
    check(Boolean(e.app && !e.bin), `LA-01 ${e.id} 桌面应用引擎有 app 包名且不找 bin`);
  } else {
    check(Boolean(e.bin && e.pkg && Array.isArray(e.versionArgs) && e.versionArgs.length), `LA-01 ${e.id} 有 bin / pkg / versionArgs`);
  }
}
check(mod.engineById("pi") && mod.engineById("pi").bin === "pi", "LA-01 engineById 命中 pi");
check(mod.engineById("nope") === null, "LA-01 未知引擎 → null");

/* LA-02 版本解析 */
check(mod.parseVersion("claude-cli 2.1.251") === "2.1.251", "LA-02 claude 版本解析", mod.parseVersion("claude-cli 2.1.251"));
check(mod.parseVersion("codex-cli 0.162.1") === "0.162.1", "LA-02 codex 版本解析", mod.parseVersion("codex-cli 0.162.1"));
check(mod.parseVersion("opencode 1.19.3") === "1.19.3", "LA-02 opencode 版本解析", mod.parseVersion("opencode 1.19.3"));
check(mod.parseVersion("") === "" && mod.parseVersion("no version here") === "", "LA-02 空 / 乱码 → 空版本");

/* LA-03 空 PATH + 空 home → not_found */
const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), "la-empty-"));
const none = mod.probeAll({ home: emptyHome, env: { PATH: "" }, systemDirs: [], platform: process.platform });
check(none.length === 5, "LA-03 探测返回五条", none.length);
for (const a of none) {
  check(a.status === "not_found" && a.path === "" && a.version === "", `LA-03 ${a.id} 未安装 → not_found`, JSON.stringify(a));
}

/* LA-04 假 bin fixture：在 ~/.local/bin 放可执行脚本，打印版本号 */
const fxHome = fs.mkdtempSync(path.join(os.tmpdir(), "la-fx-"));
const binDir = path.join(fxHome, ".local", "bin");
fs.mkdirSync(binDir, { recursive: true });
for (const e of mod.ENGINES) {
  if (e.kind === "app") continue;
  const script = path.join(binDir, e.bin);
  fs.writeFileSync(script, "#!/bin/sh\necho \"fake-cli 1.2.3\"\n");
  fs.chmodSync(script, 0o755);
}
const fakeApp = path.join(fxHome, "Applications", "WorkBuddy.app");
fs.mkdirSync(path.join(fakeApp, "Contents"), { recursive: true });
fs.writeFileSync(path.join(fakeApp, "Contents", "Info.plist"),
  '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>1.2.3</string></dict></plist>\n');
const fx = mod.probeAll({ home: fxHome, env: { PATH: binDir }, platform: process.platform });
check(fx.length === 5, "LA-04 fixture 返回五条", fx.length);
for (const a of fx) {
  if (a.id === "workbuddy") {
    check(a.status === "ready" && a.version === "1.2.3" && a.path === fakeApp, `LA-04 ${a.id} 假 app bundle → ready 1.2.3`, JSON.stringify(a));
  } else {
    check(a.status === "ready" && a.version === "1.2.3" && a.path === path.join(binDir, a.bin), `LA-04 ${a.id} 假 bin → ready 1.2.3`, JSON.stringify(a));
  }
}

/* LA-05 接线 */
const ipcSrc = read("hosts/desktop/ipc/local_agents.js");
check(ipcSrc.includes('bitbot:localAgents:probe'), "LA-05 IPC 注册 bitbot:localAgents:probe");
check(ipcSrc.includes('require("../../shared/local_agents_probe")'), "LA-05 IPC require 共享探测模块");
check(!/ipcMain\.handle\(["']bitbot:localAgents:(run|exec|task|spawn)/.test(ipcSrc), "LA-05 Phase 0 没有执行 / 审批类通道");

const preloadSrc = read("hosts/desktop/preload.js");
check(preloadSrc.includes("localAgentsProbe: () => invoke(\"bitbot:localAgents:probe\")"), "LA-05 preload 桥暴露 localAgentsProbe");

const mcSrc = read("hosts/desktop/features/model_center.js");
check(mcSrc.includes("localAgentsProbe"), "LA-05 模型中心调用 localAgentsProbe");
check(mcSrc.includes("buildLocalAgents") && mcSrc.includes("mc-agents-body"), "LA-05 模型中心渲染本地 Agent 段");
check(!/localAgents(Run|Exec|Task|Spawn)/.test(mcSrc), "LA-05 模型中心没有执行动作入口（Phase 0 只读）");

const dictSrc = read("hosts/desktop/i18n_dict.js");
const LA_KEYS = [
  "laTitle", "laSub", "laScanning", "laError", "laRefresh", "laNote", "laVersion",
  "laReady", "laNotFound", "laUnavailable",
  "laNameClaude", "laNamePi", "laNameCodex", "laNameOpencode", "laNameWorkbuddy",
  "laHintClaude", "laHintPi", "laHintCodex", "laHintOpencode",
];
for (const k of LA_KEYS) {
  check(dictSrc.includes(k + ":"), `LA-05 三语词典键 ${k} 就位`);
}

/* LA-06 边界：共享模块只做存在性探测，不写盘 / 不联网 / 不读凭据 */
const sharedSrc = read("hosts/shared/local_agents_probe.js");
/* 唯一允许的读取：readPlistVersion 读 app 的 Info.plist 拿版本号（非凭据）。 */
const sharedNoPlist = sharedSrc.replace('const text = fs.readFileSync(plistPath, "utf8");', "");
check(!/writeFile|read_file|readdirSync|fetch\(|https?\.request|readConfig|auth\.json|settings\.json/.test(sharedNoPlist) && !/readFileSync/.test(sharedNoPlist),
  "LA-06 共享模块不写盘、不联网、不读凭据目录（仅读 Info.plist）", sharedSrc.slice(0, 200));

console.log(`\nprove_local_agents: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
