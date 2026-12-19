// Resolve + call the native macOS Freefall helper (bitbot_cu_mac.swift).
//
// Resolution order:
//   1. BITBOT_CU_MAC_BIN (explicit override)
//   2. bundled prebuilt binary in packaged resources (extraResources/cu-mac)
//   3. bundled prebuilt binary next to this module (hosts/shared/cu_freefall/bin)
//   4. developer fallback: compile with swiftc into ~/Library/Caches/BitBot/cu-mac
// No Python, no PyObjC, no runtime swiftc on a normal installed app.

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawnSync } = require("node:child_process");
const { promisify } = require("node:util");

const HERE = __dirname;
const SOURCE = path.join(HERE, "bitbot_cu_mac.swift");
const BUNDLED = path.join(HERE, "bin", "bitbot_cu_mac");
const execFileAsync = promisify(execFile);

class HelperUnavailable extends Error {
  constructor(message) {
    super(message);
    this.name = "HelperUnavailable";
  }
}

function isExec(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch (_) {
    return false;
  }
}

function cacheDir() {
  const override = String(process.env.BITBOT_CU_MAC_CACHE || "").trim();
  if (override) return override;
  return path.join(os.homedir(), "Library", "Caches", "BitBot", "cu-mac");
}

function bundledCandidates() {
  const out = [];
  // The bundled helper is a universal Mach-O (arm64 + x86_64, macOS 12+).
  // Skip it on other arches instead of failing with ENOEXEC and fall through
  // to the developer swiftc fallback.
  if (!["arm64", "x64"].includes(process.arch)) return out;
  if (process.resourcesPath) out.push(path.join(process.resourcesPath, "cu-mac", "bitbot_cu_mac"));
  out.push(BUNDLED);
  return out;
}

function ensureBinary() {
  const override = String(process.env.BITBOT_CU_MAC_BIN || "").trim();
  if (override) {
    if (isExec(override)) return override;
    throw new HelperUnavailable(`BITBOT_CU_MAC_BIN 不可执行：${override}`);
  }
  for (const cand of bundledCandidates()) {
    if (isExec(cand)) return cand;
  }
  if (!fs.existsSync(SOURCE)) throw new HelperUnavailable(`helper source missing: ${SOURCE}`);
  const target = path.join(cacheDir(), "bitbot_cu_mac");
  let srcMtime = 0;
  try { srcMtime = fs.statSync(SOURCE).mtimeMs / 1000; } catch (_) { srcMtime = 0; }
  if (isExec(target)) {
    try {
      if (fs.statSync(target).mtimeMs / 1000 >= srcMtime) return target;
    } catch (_) { /* recompile */ }
  }
  const swiftc = findSwiftc();
  if (!swiftc) {
    throw new HelperUnavailable(
      `未找到 swiftc（需要 Xcode Command Line Tools：xcode-select --install），且没有适配 ${process.arch} 的预编译辅助程序（随包二进制支持 arm64 与 x86_64）`,
    );
  }
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
  const lockPath = `${target}.lock`;
  let lockFd = null;
  try {
    lockFd = fs.openSync(lockPath, "wx");
  } catch (_) { /* another process compiling */ }
  try {
    if (isExec(target) && fs.statSync(target).mtimeMs / 1000 >= srcMtime) return target;
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    const proc = spawnSync(swiftc, ["-O", "-swift-version", "5", SOURCE, "-o", tmp], {
      encoding: "utf8", timeout: 180000,
    });
    if (proc.status !== 0 || !isExec(tmp)) {
      try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
      throw new HelperUnavailable("swiftc 编译失败：" + String(proc.stderr || proc.stdout || "").trim().slice(0, 600));
    }
    fs.renameSync(tmp, target);
    return target;
  } finally {
    if (lockFd !== null) {
      try { fs.closeSync(lockFd); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(lockPath); } catch (_) { /* ignore */ }
    }
  }
}

function findSwiftc() {
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const d of ["/usr/bin", "/usr/local/bin", ...dirs]) {
    const p = path.join(d, "swiftc");
    if (isExec(p)) return p;
  }
  return null;
}

async function run(cmd, args = [], timeout = 20.0) {
  const binary = ensureBinary();
  let stdout = "";
  let stderr = "";
  let exitCode = 0;
  try {
    const res = await execFileAsync(binary, [cmd, ...args.map(String)], {
      encoding: "utf8",
      timeout: Math.max(1, timeout * 1000),
      maxBuffer: 16 * 1024 * 1024,
    });
    stdout = res.stdout || "";
    stderr = res.stderr || "";
  } catch (err) {
    if (err && (err.killed || err.signal === "SIGTERM" || err.code === "ETIMEDOUT")) {
      return { ok: false, error: "helper_timeout", command: cmd };
    }
    if (err && typeof err.code === "string" && !err.stdout && !err.stderr) {
      throw new HelperUnavailable(err.message || String(err));
    }
    stdout = (err && err.stdout) || "";
    stderr = (err && err.stderr) || "";
    exitCode = typeof (err && err.code) === "number" ? err.code : 1;
  }
  let data = null;
  const lines = String(stdout || "").trim().split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) { data = parsed; break; }
    } catch (_) { /* next line */ }
  }
  if (!data) {
    data = { ok: false, error: String(stderr || stdout || "helper_no_json").trim().slice(0, 400) };
  }
  if (data._exit_code === undefined) data._exit_code = exitCode;
  return data;
}

function helperVersion() {
  try {
    const st = fs.statSync(SOURCE);
    return `${Math.floor(st.mtimeMs / 1000)}:${st.size}`;
  } catch (_) {
    return "missing";
  }
}

function compileWarmup() {
  const t0 = Date.now();
  try {
    const binary = ensureBinary();
    return { ok: true, binary, ms: Math.round(Date.now() - t0) };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

module.exports = {
  HERE, SOURCE, BUNDLED, HelperUnavailable, cacheDir, ensureBinary, run,
  helperVersion, compileWarmup, isExec,
};