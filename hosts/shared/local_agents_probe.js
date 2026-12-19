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

/** 引擎目录；id 同时是 UI 的 i18n 后缀（laName<Id> / laHint<Id>）。 */
const ENGINES = Object.freeze([
  { id: "claude", bin: "claude", pkg: "@anthropic-ai/claude-code", versionArgs: ["--version"] },
  { id: "pi", bin: "pi", pkg: "@earendil-works/pi-coding-agent", versionArgs: ["--version"] },
  { id: "codex", bin: "codex", pkg: "@openai/codex", versionArgs: ["--version"] },
  { id: "opencode", bin: "opencode", pkg: "opencode-ai", versionArgs: ["--version"] },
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
  probeOne,
  probeAll,
};
