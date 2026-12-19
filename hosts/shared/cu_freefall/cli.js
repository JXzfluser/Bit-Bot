#!/usr/bin/env node
// CLI for BitBot's Freefall macOS computer_use backend (JS port, no Python).
// Adapted from Freefall (MIT, https://github.com/walidboulanouar/freefall).

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const swiftHelper = require("./swift_helper.js");
const { normalizeMode, runCommandLines } = require("./driver.js");
const { buildHostSummary } = require("./host_adapter.js");

const USAGE = `Usage: node scripts/host_freefall_cu.js --command '...' --artifact-dir DIR [options]

Options:
  --url URL             page URL for evidence metadata
  --command TEXT        Freefall command lines
  --artifact-dir DIR    evidence directory (required for --command runs)
  --mode MODE           dry-run|guide|background|drive (default: env BITBOT_CU_MODE or dry-run)
  --target-app NAME     require this app for background mode (fails if not running)
  --allow-risky         allow confirm-level actions
  --probe               print permissions/frontmost probe and exit
  --warmup              resolve/compile the native helper and exit
  -h, --help            show this help
`;

function parseArgv(argv) {
  const args = { allowRisky: false, probe: false, warmup: false, help: false };
  const takesValue = {
    "--url": "url", "--command": "command", "--artifact-dir": "artifactDir",
    "--gui-mode": "guiMode", "--mode": "mode", "--target-app": "targetApp",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--allow-risky") args.allowRisky = true;
    else if (a === "--probe") args.probe = true;
    else if (a === "--warmup") args.warmup = true;
    else if (a === "-h" || a === "--help") args.help = true;
    else if (Object.prototype.hasOwnProperty.call(takesValue, a)) {
      const key = takesValue[a];
      if (i + 1 >= argv.length) throw new Error(`missing value for ${a}`);
      args[key] = argv[++i];
    } else if (a.startsWith("--") && a.includes("=")) {
      const idx = a.indexOf("=");
      const flag = a.slice(0, idx);
      const val = a.slice(idx + 1);
      if (Object.prototype.hasOwnProperty.call(takesValue, flag)) args[takesValue[flag]] = val;
      else throw new Error(`unknown option ${flag}`);
    } else {
      throw new Error(`unknown argument ${a}`);
    }
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseArgv(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`error: ${e.message}\n\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (args.warmup) {
    const r = swiftHelper.compileWarmup();
    process.stdout.write(JSON.stringify(r) + "\n");
    return r.ok ? 0 : 1;
  }
  if (args.probe) {
    let r;
    try {
      r = await swiftHelper.run("probe");
    } catch (e) {
      r = { ok: false, error: e.message || String(e) };
    }
    process.stdout.write(JSON.stringify(r) + "\n");
    return r && r.ok ? 0 : 1;
  }
  if (!args.artifactDir) {
    process.stderr.write("error: --artifact-dir is required for --command runs\n\n" + USAGE);
    return 2;
  }
  if (!String(args.command || "").trim()) {
    process.stderr.write("error: --command is required\n\n" + USAGE);
    return 2;
  }
  const artifactDir = path.resolve(args.artifactDir);
  fs.mkdirSync(artifactDir, { recursive: true });
  const defaultMode = args.mode || "dry-run";
  const t0 = Date.now();
  let res;
  try {
    const mode = normalizeMode(args.mode || null, defaultMode);
    res = await runCommandLines(args.command || "", {
      mode,
      defaultMode,
      artifactDir,
      targetApp: args.targetApp || "",
      allowRisky: args.allowRisky ? true : undefined,
    });
  } catch (e) {
    res = {
      ok: false, mode: args.mode || "dry-run", fatal: "exception",
      error: String(e && e.message ? e.message : e).slice(0, 400),
      results: [], permissions: {}, screenshot: { ok: false },
    };
  }
  const { summary } = buildHostSummary(res, {
    command: args.command || "", artifactDir, url: args.url || "",
  });
  summary.elapsed_ms_host = Date.now() - t0;
  try {
    fs.writeFileSync(path.join(artifactDir, "cu_run.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  } catch (_) { /* ignore */ }
  process.stdout.write(JSON.stringify(summary) + "\n");
  return summary && summary.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }).catch((e) => {
    process.stderr.write(`fatal: ${e && e.stack ? e.stack : e}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgv };