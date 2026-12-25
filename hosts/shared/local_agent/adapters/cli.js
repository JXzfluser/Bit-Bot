"use strict";

/**
 * cli.js — 本地 Agent adapter 的进程/JSONL 公共层（Phase 1 切片 B2）。
 *
 * 只做三件事：解析可执行文件、按 argv 数组 spawn（不经过 shell）、把 stdout 的
 * JSONL 逐行交给各引擎 parser。超时会终止子进程（SIGTERM → 2s 后 SIGKILL），
 * 不把孤儿进程留在后台；输出有总量上限，避免外部 Agent 把整段日志灌进群转录。
 */

const { spawn } = require("child_process");
const probe = require("../../local_agents_probe");

const MAX_LINE_BYTES = 1024 * 1024;
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;

function resolveBin(engine, opts) {
  const o = opts || {};
  const envKey = "BITBOT_LOCAL_AGENT_" + String(engine || "").toUpperCase() + "_BIN";
  const fromEnv = String((o.env && o.env[envKey]) || process.env[envKey] || "").trim();
  if (fromEnv) return fromEnv;
  if (o.bin) return String(o.bin);
  const e = probe.engineById(engine);
  if (!e || !e.bin) return "";
  return probe.resolveBin(e.bin, { home: o.home, env: o.env || process.env, systemDirs: o.systemDirs });
}

function clip(s, max) {
  const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const limit = Number(max) > 0 ? Number(max) : 240;
  return t.length > limit ? t.slice(0, limit - 1) + "…" : t;
}

function summarize(v) {
  if (v == null) return "";
  if (typeof v === "string") return clip(v, 240);
  try {
    const s = JSON.stringify(v);
    return clip(s, 240);
  } catch (_) {
    return clip(String(v), 240);
  }
}

/**
 * 运行一个输出 JSONL 的 CLI。
 * @returns {Promise<{exitCode:number|null, signal:string, stderr:string, timedOut:boolean, spawnError?:string, lines:number}>}
 */
function runJsonLines({ bin, args, cwd, env, input, timeoutMs, onLine, cancelPromise, holdStdin, onStdin }) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let lineBuf = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let spawnError = "";
    let lines = 0;
    let timer = null;
    let killTimer = null;

    const finish = (exitCode, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (lineBuf.trim()) {
        try { onLine && onLine(lineBuf); } catch (_) {}
        lineBuf = "";
      }
      resolve({ exitCode, signal: String(signal || ""), stderr: clip(stderr, 2000), timedOut, cancelled, spawnError, lines });
    };

    let child;
    try {
      child = spawn(String(bin), Array.isArray(args) ? args : [], {
        cwd: cwd || process.cwd(),
        env: env || process.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      resolve({ exitCode: null, signal: "", stderr: "", timedOut: false, cancelled: false, spawnError: clip((err && err.message) || err, 300), lines: 0 });
      return;
    }

    const stop = () => {
      try { child.kill("SIGTERM"); } catch (_) {}
      if (!killTimer) killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch (_) {} }, 2000);
    };
    if (cancelPromise && typeof cancelPromise.then === "function") {
      cancelPromise.then(() => {
        if (settled) return;
        cancelled = true;
        stop();
      }, () => {});
    }
    const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 0;
    if (limit) {
      timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, limit);
      if (timer.unref) timer.unref();
    }

    child.on("error", (err) => {
      spawnError = clip((err && err.message) || err, 300);
      finish(null, "");
    });
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      if (stdout.length + text.length > MAX_STDOUT_BYTES) return;
      stdout += text;
      lineBuf += text;
      let idx;
      while ((idx = lineBuf.indexOf("\n")) >= 0) {
        const line = lineBuf.slice(0, idx).replace(/\r$/, "");
        lineBuf = lineBuf.slice(idx + 1);
        if (!line.trim()) continue;
        if (line.length > MAX_LINE_BYTES) continue;
        lines++;
        try { onLine && onLine(line); } catch (_) {}
      }
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 4000) stderr += chunk.toString("utf8");
    });
    child.on("close", (code, signal) => {
      if (lineBuf.trim()) {
        lines++;
        try { onLine && onLine(lineBuf); } catch (_) {}
        lineBuf = "";
      }
      finish(Number.isInteger(code) ? code : null, signal);
    });

    try {
      /* 第 341 轮：holdStdin —— 双向控制通道（Claude 的 control_request/response）。
         默认行为不变：写完提示词就关 stdin；只有需要边跑边回话的调用方才保持打开。 */
      if (typeof onStdin === "function") {
        onStdin({
          write: (line) => { try { if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.write(String(line)); } catch (_) {} },
          end: () => { try { if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end(); } catch (_) {} },
        });
      }
      if (input != null && String(input).length) child.stdin.write(String(input));
      if (!holdStdin) child.stdin.end();
    } catch (_) { /* stdin 关闭后写失败不影响进程结果 */ }
  });
}

module.exports = { resolveBin, clip, summarize, runJsonLines, MAX_LINE_BYTES, MAX_STDOUT_BYTES };
