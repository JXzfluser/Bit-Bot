"use strict";

/**
 * ipc/issue_desk.js — 需求台（issue.*）本地兜底：spawn scripts/issue_loop.js，口径与 runtime_server 一致。
 *
 * 第 156 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const REPO_ROOT = ctx.repoRoot;

/* 第 120 轮（走查 W-01）：本地桌面不连 runtime 时，需求台原来必然是死路——
   issue.* 只在 hosts/shared/runtime_server.js 里实现，而 standalone 桌面没有
   runtime，preload 的 runtime.call 直接回 runtime_not_configured。这里在同进程
   给渲染层一个本地兜底：spawn scripts/issue_loop.js，口径与 runtime_server 一致
   （不自己拼 GitHub 调用、不在这里重写「怎么判证据」）。 */
function issueDeskRunCli(argv, ms) {
  const script = path.join(
    REPO_ROOT && fs.existsSync(path.join(REPO_ROOT, "scripts", "issue_loop.js"))
      ? REPO_ROOT
      : path.resolve(__dirname, "..", "..", ".."),
    "scripts",
    "issue_loop.js",
  );
  const repoCwd = path.dirname(path.dirname(script));
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^BITBOT_/.test(k)) env[k] = v;
  }
  /* Electron 主进程里 process.execPath 是 Electron 本体：不设这个开关，
     spawn 出去会当桌面 App 再起一遍（日志冲进 stdout，JSON 解析失败）。 */
  env.ELECTRON_RUN_AS_NODE = "1";
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      resolve({ code, out: out.trim(), err: err.trim() });
    };
    let child;
    try {
      child = spawn(process.execPath, [script].concat(argv), {
        cwd: repoCwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      err = String((e && e.message) || e);
      finish(1);
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch (e) { /* 已经退了 */ }
      err = err || ("timeout after " + (ms || 120000) + "ms");
      finish(1);
    }, ms || 120000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(timer); err = String((e && e.message) || e); finish(1); });
    child.on("close", (code) => { clearTimeout(timer); finish(code === null ? 1 : code); });
  });
}
ipcMain.handle("bitbot:issueDesk:call", async (_e, req) => {
  const method = String((req && req.method) || "");
  const args = Array.isArray(req && req.args) ? req.args : [];
  try {
    if (method === "issue.list") {
      const r = await issueDeskRunCli(["list", "--json"]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_list_failed", issues: [] };
      try {
        const data = JSON.parse(r.out || "{}");
        return { ok: true, issues: Array.isArray(data.issues) ? data.issues : [] };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), issues: [] };
      }
    }
    if (method === "issue.get") {
      const num = Number(args[0]);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await issueDeskRunCli(["view", String(num), "--json"]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_view_failed", issue: null };
      try {
        return { ok: true, issue: JSON.parse(r.out || "{}") };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err), issue: null };
      }
    }
    if (method === "issue.open") {
      const t = String(args[0] || "").trim().slice(0, 120);
      const b = String(args[1] || "").trim().slice(0, 8000);
      if (!t) return { ok: false, error: "title_required" };
      if (b.length < 12) return { ok: false, error: "body_too_thin" };
      const r = await issueDeskRunCli(["open", "--title", t, "--body", b]);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_open_failed" };
      const m = /\/issues\/(\d+)\s*$/.exec(r.out) || /\/issues\/(\d+)/.exec(r.out);
      const url = (r.out.split("\n").filter((x) => x.indexOf("/issues/") !== -1).pop() || "").trim();
      return { ok: true, number: m ? Number(m[1]) : 0, url };
    }
    if (method === "issue.claim") {
      const num = Number(args[0]);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await issueDeskRunCli(["drain", "--apply", "--issue", String(num), "--round", String(args[1] || "ui")], 180000);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_claim_failed" };
      return { ok: true, out: r.out };
    }
    if (method === "issue.close") {
      const num = Number(args[0]);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await issueDeskRunCli(["close", String(num), "--auto-evidence"], 900000);
      if (r.code === 2) {
        const line = (/(?:拒绝关单|证据没过)：([^\n]+)/.exec(r.out) || [])[1] || "";
        const codes = line.split(",").map((x) => x.trim()).filter(Boolean);
        return { ok: false, error: "evidence_rejected", codes, out: r.out };
      }
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_close_failed", out: r.out };
      return { ok: true, out: r.out };
    }
    if (method === "issue.patrol") {
      const r = await issueDeskRunCli(["drain", "--apply", "--round", String(args[0] || "ui")], 300000);
      if (r.code !== 0) return { ok: false, error: r.err || r.out || "issue_patrol_failed" };
      return { ok: true, out: r.out };
    }
    if (method === "issue.nudge") {
      const num = Number(args[0]);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await issueDeskRunCli(["nudge", String(num), "--json"]);
      return r.code === 0 ? { ok: true, number: num } : { ok: false, error: r.err || r.out || "issue_nudge_failed" };
    }
    if (method === "issue.cancel") {
      const num = Number(args[0]);
      if (!num) return { ok: false, error: "issue_number_required" };
      const r = await issueDeskRunCli(["cancel", String(num), "--json"]);
      return r.code === 0 ? { ok: true, number: num } : { ok: false, error: r.err || r.out || "issue_cancel_failed" };
    }
    return { ok: false, error: "unknown_method:" + method };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});
}

module.exports = { register };
