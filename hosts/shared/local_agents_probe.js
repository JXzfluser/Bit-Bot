"use strict";

/**
 * local_agents_probe.js — 第 224 轮：本地 Coding Agent 只读探测（Phase 0）。
 *
 * 为什么有它（用户原话）：
 *   「新建 Bot 按正常就是一个 agent，应该可以让和选择本地有的一些 agent 去用，
 *    比如 opencode、pi、codex、claude code 等主流 agent……需要适配当前项目的模型，
 *    方便用户后续迭代需求用 bot 去进行开发。」
 *
 * Phase 0 边界（设计文档 2026-12-19-local-agent-bots-design.md §10）：
 *   - 只找可执行文件、跑一次 `--version` 拿版本号；
 *   - 不读取登录态 / 凭据 / 配置目录里的密钥；
 *   - 不发网络请求、不执行任何任务；
 *   - 未安装 / 超时 / 版本解析不出 → 如实标状态，不假装接通。
 *
 * 纯数据 + 纯函数；不依赖 Electron，方便在 prove 门禁里直接 require。
 * 后续 Phase 1 的 runner / adapter / model_bridge 再从本模块的探测结果出发。
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");

/**
 * 引擎目录；id 同时是 UI 的 i18n 后缀（laName<Id> / laHint<Id>）。
 * kind: "cli"（默认，找可执行文件跑 --version）/ "app"（桌面应用包，读 Info.plist 版本）。
 * 第 267 轮：补 WorkBuddy（腾讯 CodeBuddy 桌面应用，Magpie 同款接入：写 ~/.workbuddy/models.json）。
 */
const ENGINES = Object.freeze([
  { id: "claude", bin: "claude", pkg: "@anthropic-ai/claude-code", versionArgs: ["--version"] },
  { id: "pi", bin: "pi", pkg: "@earendil-works/pi-coding-agent", versionArgs: ["--version"] },
  { id: "codex", bin: "codex", pkg: "@openai/codex", versionArgs: ["--version"] },
  { id: "opencode", bin: "opencode", pkg: "opencode-ai", versionArgs: ["--version"] },
  { id: "workbuddy", kind: "app", bin: "", pkg: "", app: "WorkBuddy.app", configDir: ".workbuddy", versionArgs: [] },
]);

/** 候选可执行目录（按顺序）；PATH 条目由 resolveBin 追加在后面。 */
function candidateDirs(home, systemDirs) {
  const h = String(home || "");
  const sys = Array.isArray(systemDirs) ? systemDirs : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
  return [path.join(h, ".local", "bin"), path.join(h, ".opencode", "bin"), ...sys];
}

function engineById(id) {
  const k = String(id || "").trim().toLowerCase();
  return ENGINES.find((e) => e.id === k) || null;
}

/** 解析 bin 绝对路径：候选目录优先，再扫 PATH；找不到返回 ""。 */
function resolveBin(bin, ctx) {
  const home = (ctx && ctx.home) || os.homedir();
  const dirs = candidateDirs(home, ctx && ctx.systemDirs);
  const envPath = ctx && ctx.env && typeof ctx.env.PATH === "string" ? ctx.env.PATH : (process.env.PATH || "");
  for (const entry of String(envPath).split(path.delimiter)) {
    const d = entry.trim();
    if (d && !dirs.includes(d)) dirs.push(d);
  }
  const name = String(bin || "");
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (_) {
      /* 目录不可读 → 跳过下一个候选 */
    }
  }
  return "";
}

/** 从 `--version` 原始输出里抠第一个语义化版本号；抠不出返回 ""。 */
function parseVersion(raw) {
  const m = String(raw || "").match(/\b(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]*)?)\b/);
  return m ? m[1] : "";
}

/** 从 Info.plist（XML 文本或 plutil 回退）读 CFBundleShortVersionString；读不出返回 ""。 */
function readPlistVersion(plistPath, ctx) {
  try {
    const text = fs.readFileSync(plistPath, "utf8");
    const m = text.match(/<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>([^<]+)<\/string>/);
    if (m && m[1]) return parseVersion(m[1]);
  } catch (_) { /* 二进制 plist → 试 plutil */ }
  if (process.platform === "darwin") {
    try {
      const r = spawnSync("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", plistPath], {
        timeout: 2000, encoding: "utf8", env: (ctx && ctx.env) || process.env, windowsHide: true,
      });
      return parseVersion(String((r && r.stdout) || ""));
    } catch (_) { /* ignore */ }
  }
  return "";
}

/**
 * 桌面应用型引擎（WorkBuddy）：找 .app 包读版本；包找不到但配置目录在 → 也认「已安装」
 * （版本留空，UI 显示「就绪」）。只做存在性判断，不读应用里的登录凭据。
 * 门禁可传 ctx.appDirs / ctx.systemDirs（空数组表示不扫 /Applications）。
 */
function probeApp(e, ctx) {
  const c = ctx || {};
  const home = c.home || os.homedir();
  const dirs = [];
  if (Array.isArray(c.appDirs)) dirs.push(...c.appDirs);
  else {
    dirs.push(path.join(home, "Applications"));
    if (Array.isArray(c.systemDirs)) dirs.push(...c.systemDirs);
    else dirs.push("/Applications");
  }
  for (const dir of dirs) {
    if (!dir) continue;
    const bundle = path.join(dir, e.app);
    try {
      if (fs.existsSync(bundle) && fs.statSync(bundle).isDirectory()) {
        const version = readPlistVersion(path.join(bundle, "Contents", "Info.plist"), c);
        return { id: e.id, bin: "", path: bundle, pkg: e.pkg || "", version, status: "ready" };
      }
    } catch (_) { /* 下一个候选 */ }
  }
  if (e.configDir) {
    const cfg = path.join(home, e.configDir);
    try {
      if (fs.existsSync(cfg) && fs.statSync(cfg).isDirectory()) {
        return { id: e.id, bin: "", path: cfg, pkg: e.pkg || "", version: "", status: "ready" };
      }
    } catch (_) { /* ignore */ }
  }
  return { id: e.id, bin: "", path: "", pkg: e.pkg || "", version: "", status: "not_found" };
}

/**
 * 探测单个引擎。
 * 返回 `{ id, bin, path, pkg, version, status }`：
 *   ready        找到可执行文件且版本号可解析
 *   not_found    候选目录与 PATH 都找不到
 *   unavailable  找到了但 `--version` 超时 / 失败 / 版本解析不出
 */
function probeOne(engine, ctx) {
  const e = engineById((engine && engine.id) || engine);
  if (!e) return { id: String(engine && engine.id || ""), bin: "", path: "", pkg: "", version: "", status: "not_found" };
  const ctx2 = ctx || {};
  if (e.kind === "app") return probeApp(e, ctx2);
  const binPath = resolveBin(e.bin, ctx2);
  if (!binPath) {
    return { id: e.id, bin: e.bin, path: "", pkg: e.pkg, version: "", status: "not_found" };
  }
  let raw = "";
  try {
    const res = spawnSync(binPath, e.versionArgs, {
      timeout: 3000,
      encoding: "utf8",
      env: ctx2.env || process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    raw = String((res && res.stdout) || "") + String((res && res.stderr) || "");
  } catch (_) {
    raw = "";
  }
  const version = parseVersion(raw);
  return {
    id: e.id,
    bin: e.bin,
    path: binPath,
    pkg: e.pkg,
    version: version,
    status: version ? "ready" : "unavailable",
  };
}

/** 探测全部引擎；ctx = { home, env, platform }。任何单条异常不拖垮整批。 */
function probeAll(ctx) {
  const ctx2 = ctx || {};
  return ENGINES.map((e) => {
    try {
      return probeOne(e, ctx2);
    } catch (err) {
      return { id: e.id, bin: e.bin, path: "", pkg: e.pkg, version: "", status: "unavailable", error: String(err && err.message ? err.message : err) };
    }
  });
}

module.exports = {
  ENGINES,
  engineById,
  resolveBin,
  parseVersion,
  readPlistVersion,
  probeApp,
  probeOne,
  probeAll,
};
