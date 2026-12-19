// BitBot Host computer_use adapter for the Freefall control core (macOS).
//
// Used directly by hosts/shared/host_ffi.js on macOS when the command uses
// Freefall line grammar (`click 10 20`, `type "hi"`, ...), and by the CLI:
//   node scripts/host_freefall_cu.js --command 'click 120 240' \
//     --artifact-dir data/journal/computer-use/cu-1 --mode dry-run
//
// Outputs cu_run.json compatible with executeComputerUse() in host_ffi.js.
// Attribution: control grammar, AX/Quartz execution plans, safety gate and
// modes are adapted from Freefall (MIT, github.com/walidboulanouar/freefall).

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isFreefallCommand, normalizeMode, runCommandLines } = require("./driver.js");

function shortErrors(res) {
  const parts = [];
  if (res.error) parts.push(String(res.error));
  for (const row of res.results || []) {
    if (row.ok) continue;
    const err = row.error || row.approval_reason || "";
    if (err) parts.push(String(err));
  }
  return [...new Set(parts)].join("; ").slice(0, 1000);
}

function summaryText(res, command) {
  const mode = res.mode || "dry-run";
  const rows = res.results || [];
  if (res.fatal) return `freefall ${mode}: blocked — ${res.fatal}`;
  if (res.denied) return `freefall ${mode}: denied — 高风险动作被安全闸拒绝`;
  if (res.stopped) return `freefall ${mode}: stopped — 已急停，剩余命令未执行`;
  if (res.needs_approval) return `freefall ${mode}: needs approval — ${res.approval_reason || ""}`.trim();
  if (mode === "dry-run") {
    const planned = rows.reduce((n, r) => n + (r.planned || []).length, 0);
    return `freefall dry-run: ${rows.length} 条命令，计划 ${planned} 个输入事件（未注入）`;
  }
  if (mode === "guide") {
    const ann = (res.annotations || []).length;
    return `freefall guide: ${rows.length} 条只读步骤，${ann} 个标注（未注入输入）`;
  }
  const injected = rows.filter((r) => r.injected).length;
  const posted = rows.reduce((n, r) => n + Number(r.posted || 0), 0);
  const vias = [...new Set(rows.map((r) => r.via).filter(Boolean))].sort();
  if (injected) {
    return `freefall ${mode}: ${rows.length} 条命令，${injected} 条已执行（via ${vias.join(", ")}），共 ${posted} 个输入事件`;
  }
  if (rows.length) return `freefall ${mode}: ${rows.length} 条命令，未注入输入`;
  return `freefall ${mode}: 没有可执行命令（${String(command).slice(0, 80)}）`;
}

function envFlag(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

function buildHostSummary(res, opts = {}) {
  const command = String(opts.command || "");
  const artifactDir = String(opts.artifactDir || "");
  const url = String(opts.url || "");
  const rows = res.results || [];
  const mode = res.mode || "dry-run";
  const actionsOk = Boolean(res.ok) && rows.every((r) => Boolean(r.ok));
  const injected = rows.some((r) => Boolean(r.injected));
  const posted = rows.reduce((n, r) => n + Number(r.posted || 0), 0);
  const plannedCount = rows.reduce((n, r) => n + (r.planned || []).length, 0);
  const screenshot = res.screenshot || {};
  const screenshotOk = Boolean(screenshot.ok);
  const annotations = res.annotations || [];
  const residual = !injected;
  const evidence = path.join(artifactDir, "freefall_run.json");
  const outcome = {
    agent_id: `cu-freefall-${path.basename(artifactDir)}`,
    summary: summaryText(res, command),
    final_url: url || null,
    blocked_on_signin: false,
    checkout_stage: "n/a",
    pretend_purchased: false,
    pretend_booked: false,
    pretend_ordered: false,
    os_window: true,
    os_window_automation_residual: residual,
    actions_ok: actionsOk,
    screenshot_ok: screenshotOk,
    vision_ok: annotations.length > 0,
    ocr: false,
    ocr_residual: true,
    paid_checkout_attempted: false,
    mode,
    backend: res.backend || "freefall-macos",
    needs_approval: Boolean(res.needs_approval),
    approval_reason: res.approval_reason || null,
    denied: Boolean(res.denied),
    stopped: Boolean(res.stopped),
    fatal: res.fatal || null,
    error: res.error || null,
    helper_ok: Boolean(res.helper_ok),
    target_app: res.target_app || null,
    target_pid: res.target_pid != null ? res.target_pid : null,
    done: res.done || null,
  };
  const gui = {
    box_chrome_process: false,
    gui_mode: `macos-freefall-${mode}`,
    os_window: true,
    os_window_automation_residual: residual,
    native_os_input: {
      platform: "darwin",
      permissions: res.permissions || {},
      frontmost: res.frontmost || {},
      helper_ok: res.helper_ok,
      helper_error: res.helper_error,
    },
    native_os_act: {
      enabled: ["background", "drive"].includes(mode),
      ok: Boolean(injected && actionsOk),
      via: [...new Set(rows.map((r) => r.via).filter(Boolean))].sort(),
      injected,
      posted,
      planned: plannedCount,
      results: rows.map((r) => ({
        index: r.index,
        verb: r.verb,
        ok: Boolean(r.ok),
        via: r.via,
        posted: r.posted,
        error: r.error,
        verdict: r.verdict,
        code: r.code,
      })),
      freefall_mode: mode,
    },
    actions: {
      ok: actionsOk && !res.needs_approval,
      actions: rows.map((r) => r.via),
      results_count: rows.length,
    },
    screenshot: screenshotOk ? screenshot : { ok: false },
    vision_plan: {
      ok: annotations.length > 0 || Boolean((res.permissions || {}).accessibility_trusted),
      steps: annotations,
      blocked_on_signin: false,
    },
    freefall: {
      mode,
      helper_ok: res.helper_ok,
      permissions: res.permissions || {},
      mapping: res.mapping || {},
      elapsed_ms: res.elapsed_ms,
      needs_approval: Boolean(res.needs_approval),
      approval_reason: res.approval_reason || null,
      denied: Boolean(res.denied),
      stopped: Boolean(res.stopped),
      annotations,
      notes: res.notes || [],
      says: res.says || [],
      done: res.done || null,
    },
  };
  const navigate = {
    url: url || null,
    navigate_reachable: false,
    public_page: Boolean(url),
    blocked: false,
    http_status: 0,
    evidence: "freefall mac backend — local AX/Quartz control (no URL fetch)",
  };
  const agentLoop = {
    observe: {
      frontmost: res.frontmost || {},
      permissions: res.permissions || {},
    },
    act: {
      gui_mode: gui.gui_mode,
      actions: rows.map((r) => r.via),
    },
    vision: {
      ok: annotations.length > 0,
      steps: annotations,
      annotations,
    },
    outcome,
  };
  const summary = {
    ok: Boolean(res.ok),
    mode: "host_freefall_cu",
    command,
    evidence,
    artifact_dir: artifactDir,
    navigate,
    gui,
    outcome,
    agent_loop: agentLoop,
    freefall: gui.freefall,
    results: rows,
  };
  const ref = {
    evidence,
    mode: "host_freefall_cu",
    summary: outcome.summary,
    freefall_mode: mode,
    injected,
    posted,
    planned: plannedCount,
  };
  return { summary, ref };
}

function exceptionResult(mode, exc) {
  return {
    ok: false,
    mode: mode || "dry-run",
    fatal: "exception",
    error: String(exc && exc.message ? exc.message : exc).slice(0, 400),
    results: [],
    permissions: {},
    screenshot: { ok: false },
  };
}

async function runHostCommand(command, artifactDir, opts = {}) {
  const url = opts.url || "";
  const targetApp = opts.targetApp !== undefined
    ? String(opts.targetApp || "").trim()
    : String(process.env.BITBOT_CU_TARGET_APP || "").trim();
  const defaultMode = opts.defaultMode === undefined ? "background" : opts.defaultMode;
  const allowRisky = opts.allowRisky !== undefined ? Boolean(opts.allowRisky) : envFlag(process.env.BITBOT_CU_RISKY_OK);
  fs.mkdirSync(artifactDir, { recursive: true });
  let res;
  try {
    const mode = normalizeMode(opts.mode || null, defaultMode);
    res = await runCommandLines(command, {
      mode,
      defaultMode,
      artifactDir,
      targetApp,
      allowRisky,
      stopFile: opts.stopFile || null,
      lockPath: opts.lockPath || null,
      helperRun: opts.helperRun || null,
    });
  } catch (e) {
    res = exceptionResult(opts.mode || defaultMode, e);
  }
  const built = buildHostSummary(res, { command, artifactDir, url });
  try {
    fs.writeFileSync(path.join(artifactDir, "cu_run.json"), JSON.stringify(built.summary, null, 2) + "\n", "utf8");
  } catch (_) { /* ignore */ }
  return { summary: built.summary, res, ref: built.ref };
}

// Called from runBoxChromeCuOnce in hosts/shared/host_ffi.js on macOS.
// Reads per-call env without mutating process.env, so concurrent Host calls
// (e.g. a dry-run preview beside a live run) cannot leak risky/mode flags.
async function runBoxChromeCuOnce({ command, artifactDir, url = "", env = null, helperRun = null }) {
  const hasEnv = Boolean(env && typeof env === "object");
  const envObj = hasEnv ? env : process.env;
  const mode = envObj.BITBOT_CU_MODE || (hasEnv ? "background" : null);
  const targetApp = envObj.BITBOT_CU_TARGET_APP || "";
  const allowRisky = hasEnv ? envFlag(env.BITBOT_CU_RISKY_OK) : undefined;
  const cuHome = path.join(os.homedir(), ".bitbot", "computer_use");
  const stopFile = hasEnv ? (envObj.BITBOT_CU_STOP_FILE || path.join(cuHome, "stop")) : null;
  const lockPath = hasEnv ? (envObj.BITBOT_CU_LOCK_FILE || path.join(cuHome, "acting.lock")) : null;
  const { summary } = await runHostCommand(command, artifactDir, {
    url, mode, targetApp, defaultMode: "background", allowRisky,
    stopFile, lockPath, helperRun,
  });
  return { summary, evidencePath: path.join(artifactDir, "cu_run.json"), stderr: "" };
}

module.exports = {
  shortErrors, summaryText, buildHostSummary, runHostCommand, runBoxChromeCuOnce, isFreefallCommand,
};