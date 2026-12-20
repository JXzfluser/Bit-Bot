#!/usr/bin/env node
"use strict";

/**
 * prove_architecture_health — 启动性能与架构债棘轮（ARCH / ADR 0016）
 *
 * 目的：把「启动路径不编译、巨型文件不再长、同步 IPC 不扩散」钉成可执行门禁。
 * 基线是 2026-12-18 的实测高水位，只许下降；任何上涨直接 FAIL。
 * 这是源码级 lint（与 prove_ui_tokens.js 同性质），不替代真 e2e。
 *
 * 检查：
 *   AH-01 bootBanner 零 spawn（不调 runMoon/spawn/execFile，不提 cmd/main），保留 try/catch + ok:false
 *   AH-02 warmKernel 必须在 createWindow() 之后调用
 *   AH-03 index.html 内联 script 总量 ≤ 基线
 *   AH-04 index.html 单个最大内联 script ≤ 基线
 *   AH-05 main.js / host_ffi.js / product_surface.js / runtime_server.js 行数 ≤ 基线
 *   AH-06 preload.js sendSync 计数 = 0，并在 vm 沙箱里真跑 preload：
 *         未配 runtime 走 IPC、配了走 HTTP、配置口是异步 invoke、全程不碰 sendSync
 *   AH-07 main.js 日志 tee 块只保留一份
 *   AH-08 start-desktop.sh 选较新内核二进制 + stale 警告，且 bash -n 通过
 *   AH-09 负向对照：注入旧启动/预热写法必须被判红
 *   AH-10 首屏机器列表缓存优先：boot() 开头先画缓存、ListMachines 仍 await 覆盖，实现外移
 *   AH-11 三语词典 WAVEG_I18N 外移到 i18n_dict.js：index.html 只留同名 const 别名，
 *        外置脚本先加载；vm 里真跑外置词典校验三语键集与样例键
 *
 * 用法：node scripts/prove_architecture_health.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { spawnSync } = require("child_process");
const { readUiSource } = require("./lib_ui_source");
const { readMainSource } = require("./lib_main_source");

const REPO = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

/* ---- 高水位基线（只许下调；上调须在 PR 说明拆分计划）---- */
const BASELINE = {
  mainJsLines: 4928,
  hostFfiLines: 29498,
  productSurfaceLines: 7401,
  runtimeServerLines: 4437,
  appMainLines: 25699,
  indexInlineScriptCount: 4,
  indexInlineScriptBytes: 1336,
  indexMaxInlineScriptBytes: 780,
  preloadSendSync: 0,
  mainLogTeeBlocks: 1,
};

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 240) : "")); };
const lines = (s) => s.split("\n").length;

function extractFunction(src, signature) {
  const i = src.indexOf(signature);
  if (i < 0) return "";
  const open = src.indexOf("{", i + signature.length - 1);
  if (open < 0) return "";
  let depth = 0;
  for (let k = open; k < src.length; k++) {
    const ch = src[k];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(i, k + 1);
    }
  }
  return "";
}

function stripJsComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function judgeBootBanner(block) {
  const problems = [];
  if (!block) return ["找不到 bootBanner"];
  if (!/try\s*\{/.test(block)) problems.push("缺少 try");
  if (!/catch\s*\(/.test(block)) problems.push("缺少 catch");
  if (!/ok:\s*false/.test(block)) problems.push("失败态缺少 ok:false");
  const code = stripJsComments(block);
  if (/runMoon\s*\(/.test(code)) problems.push("bootBanner 调用了 runMoon（启动期会 spawn/编译）");
  if (/\bspawn\s*\(/.test(code)) problems.push("bootBanner 直接 spawn 子进程");
  if (/\bexecFile\s*\(/.test(code)) problems.push("bootBanner 调用了 execFile");
  if (/"cmd\/main"/.test(code) || /'cmd\/main'/.test(code)) problems.push("bootBanner 仍在启动期执行 cmd/main");
  return problems;
}

function judgeWarmOrder(src) {
  const createAt = src.indexOf("\n  createWindow();");
  const warmAt = src.indexOf("runner.warmKernel()");
  if (createAt < 0) return ["找不到启动期 createWindow() 调用"];
  if (warmAt < 0) return ["找不到 warmKernel() 调用"];
  if (warmAt < createAt) return ["warmKernel() 仍在 createWindow() 之前"];
  const before = src.slice(0, createAt);
  if (/runner\.warmKernel\s*\(/.test(before)) return ["createWindow() 之前仍存在 warmKernel()"];
  return [];
}

function inlineScripts(html) {
  const sizes = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    if (/\bsrc\s*=/.test(m[1])) continue;
    sizes.push(Buffer.byteLength(m[2], "utf8"));
  }
  return sizes;
}

/* 在 vm 沙箱里真跑 preload.js：electron 只给 mock，记录每条通道怎么走。 */
function runPreloadInSandbox(preloadSrc, configReply) {
  const seen = { invokes: [], fetches: [], sendSync: 0 };
  let exposed = null;
  const ipcRenderer = {
    invoke: (channel, ...args) => {
      seen.invokes.push(channel);
      if (channel === "bitbot:runtime:config") {
        return typeof configReply === "function" ? configReply() : Promise.resolve(configReply);
      }
      return Promise.resolve({ via: "ipc", channel, args });
    },
    on: () => {},
    send: () => {},
    removeListener: () => {},
    sendSync: () => { seen.sendSync++; throw new Error("sendSync is frozen by ARCH-04"); },
  };
  const sandbox = {
    require: (name) => {
      if (name !== "electron") throw new Error("unexpected require: " + name);
      return {
        contextBridge: { exposeInMainWorld: (key, value) => { if (key === "bitbot") exposed = value; } },
        ipcRenderer,
        webUtils: {},
      };
    },
    fetch: (url, opts) => {
      let method = "";
      try { method = JSON.parse(opts.body).method; } catch (_) {}
      seen.fetches.push({ url, opts, method });
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ result: { via: "http", url, method } }) });
    },
    console,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(preloadSrc, sandbox, { filename: "preload.js" });
  return { exposed, seen };
}

async function main() {
  console.log("prove_architecture_health — 启动性能 / 架构棘轮 (ARCH / ADR 0016)");

  const runMoonTurn = read("hosts/shared/run_moon_turn.js");
  const mainJs = read("hosts/desktop/main.js");
  const preload = read("hosts/desktop/preload.js");
  const html = read("hosts/desktop/index.html");
  /* 第 151 轮起主脚本在 app_main.js：量结构用 raw html，按文本断言用 uiSrc。 */
  const uiSrc = readUiSource(REPO);
  const startSh = read("scripts/start-desktop.sh");

  /* ---- AH-01 bootBanner 零 spawn ---- */
  {
    const block = extractFunction(runMoonTurn, "async function bootBanner()");
    const problems = judgeBootBanner(block);
    if (problems.length) bad("AH-01 bootBanner 启动路径不干净", problems.join(" | "));
    else ok("AH-01 bootBanner 零 spawn：无 runMoon/spawn/execFile/cmd/main，且 try/catch + ok:false 在位");

    const oldStyle = 'async function bootBanner() {\n' +
      '  try {\n' +
      '    const { stdout } = await runMoon(["run", "cmd/main", "--target", MOON_TARGET]);\n' +
      '    return { ok: true, banner: stdout };\n' +
      '  } catch (err) {\n' +
      '    return { ok: false, banner: "内核未就绪", error: String(err) };\n' +
      '  }\n}';
    if (judgeBootBanner(oldStyle).length) ok("AH-09a 负向对照：旧 bootBanner（runMoon + cmd/main）被判红");
    else bad("AH-09a 负向对照失效", "旧 bootBanner 仍判绿");
  }

  /* ---- AH-02 warmKernel 顺序 ---- */
  {
    const problems = judgeWarmOrder(mainJs);
    if (problems.length) bad("AH-02 预热仍挡首屏", problems.join(" | "));
    else ok("AH-02 warmKernel() 在 createWindow() 之后异步调度，不再挡首屏");

    const badWarm = "  const warmPid = runner.warmKernel();\n  createWindow();\n";
    if (judgeWarmOrder(badWarm).length) ok("AH-09b 负向对照：warmKernel 在 createWindow 之前被判红");
    else bad("AH-09b 负向对照失效", "前置预热仍判绿");
  }

  /* ---- AH-03 / AH-04 渲染层内联 script 棘轮 ---- */
  {
    const sizes = inlineScripts(html);
    const total = sizes.reduce((a, b) => a + b, 0);
    const max = sizes.length ? Math.max(...sizes) : 0;
    if (sizes.length <= BASELINE.indexInlineScriptCount && total <= BASELINE.indexInlineScriptBytes) {
      ok(`AH-03 index.html 内联 script ${sizes.length} 块 / ${total} bytes ≤ 基线 ${BASELINE.indexInlineScriptCount} 块 / ${BASELINE.indexInlineScriptBytes}`);
    } else {
      bad("AH-03 index.html 内联 script 超基线", `${sizes.length} 块 / ${total} bytes > ${BASELINE.indexInlineScriptCount} 块 / ${BASELINE.indexInlineScriptBytes}；新逻辑请外移到独立 JS`);
    }
    if (max <= BASELINE.indexMaxInlineScriptBytes) {
      ok(`AH-04 单个最大内联 script ${max} bytes ≤ 基线 ${BASELINE.indexMaxInlineScriptBytes}`);
    } else {
      bad("AH-04 单个内联 script 超基线", `${max} > ${BASELINE.indexMaxInlineScriptBytes}；先拆分最大块再调整基线`);
    }
  }

  /* ---- AH-05 巨型文件行数棘轮 ---- */
  {
    const metrics = [
      ["main.js", "hosts/desktop/main.js", BASELINE.mainJsLines],
      ["host_ffi.js", "hosts/shared/host_ffi.js", BASELINE.hostFfiLines],
      ["product_surface.js", "hosts/desktop/product_surface.js", BASELINE.productSurfaceLines],
      ["runtime_server.js", "hosts/shared/runtime_server.js", BASELINE.runtimeServerLines],
      ["app_main.js", "hosts/desktop/app_main.js", BASELINE.appMainLines],
    ];
    const over = [];
    const summary = [];
    for (const [name, rel, limit] of metrics) {
      const n = lines(read(rel));
      summary.push(`${name}=${n}/${limit}`);
      if (n > limit) over.push(`${name} ${n} > ${limit}`);
    }
    if (over.length) bad("AH-05 巨型文件行数超基线", over.join("；") + "；请拆模块而非上调基线");
    else ok("AH-05 巨型文件行数 ≤ 基线（" + summary.join("，") + "）");
  }

  /* ---- AH-06 同步 IPC 冻结 + 运行时配置异步行为 ---- */
  {
    const n = (preload.match(/sendSync\(/g) || []).length;
    if (n <= BASELINE.preloadSendSync) {
      ok(`AH-06 preload.js sendSync=${n} ≤ 基线 ${BASELINE.preloadSendSync}（已清零）`);
    } else {
      bad("AH-06 preload.js 新增了 sendSync", `${n} > ${BASELINE.preloadSendSync}；配置获取请走异步/懒加载`);
    }
    const oldPre = 'const c = ipcRenderer.sendSync("bitbot:runtime:config");';
    if ((oldPre.match(/sendSync\(/g) || []).length > BASELINE.preloadSendSync) {
      ok("AH-09c 负向对照：旧的 sendSync 配置读取会被 0 基线判红");
    } else {
      bad("AH-09c 负向对照失效", "旧 sendSync 写法仍判绿");
    }

    /* 行为 1：没配 runtime → 首个调用照旧走 IPC，不触网、不碰 sendSync。 */
    const local = runPreloadInSandbox(preload, { url: "", token: "" });
    let localRes = null;
    try { localRes = await local.exposed.sessions.list(); } catch (e) { localRes = { error: String(e && e.message) }; }
    const localOk = local.seen.sendSync === 0 &&
      local.seen.invokes.includes("bitbot:runtime:config") &&
      local.seen.invokes.includes("bitbot:sessions:list") &&
      local.seen.fetches.length === 0 &&
      localRes && localRes.via === "ipc" && localRes.channel === "bitbot:sessions:list";
    if (localOk) ok("AH-06a 未配置 runtime：首个调用走 IPC（配置口是异步 invoke，没有 sendSync）");
    else bad("AH-06a 未配置 runtime 走了错路", JSON.stringify({ seen: local.seen, localRes }));

    /* 行为 2：配了 URL+TOKEN → 走 HTTP /rpc，带 Bearer；runtime.info/ready 给出真相。 */
    const remote = runPreloadInSandbox(preload, { url: "http://127.0.0.1:9123/", token: "tk-arch04" });
    let remoteRes = null;
    let remoteInfo = null;
    let remoteInfoAfter = null;
    try {
      remoteInfo = remote.exposed.runtime.info();
      await remote.exposed.runtime.ready();
      remoteInfoAfter = remote.exposed.runtime.info();
      remoteRes = await remote.exposed.sessions.list();
    } catch (e) { remoteRes = { error: String(e && e.message) }; }
    const remoteFetch = remote.seen.fetches[0] || null;
    const remoteOk = remote.seen.sendSync === 0 &&
      remoteFetch && remoteFetch.url === "http://127.0.0.1:9123/rpc" &&
      remoteFetch.opts && remoteFetch.opts.method === "POST" &&
      /^Bearer tk-arch04$/.test(String((remoteFetch.opts.headers || {}).authorization || "")) &&
      remoteFetch.method === "sessions.list" &&
      remoteRes && remoteRes.via === "http" &&
      remoteInfoAfter && remoteInfoAfter.enabled === true && remoteInfoAfter.ready === true;
    if (remoteOk) ok("AH-06b 已配置 runtime：首个调用走 HTTP /rpc（Bearer + method），info() 就绪后报 enabled=true");
    else bad("AH-06b 已配置 runtime 没有走 HTTP", JSON.stringify({ seen: remote.seen, remoteRes, remoteInfo, remoteInfoAfter }));

    /* 行为 3：配置口失败 → 退回 IPC，不抛错、不卡住调用。 */
    const fallen = runPreloadInSandbox(preload, () => Promise.reject(new Error("ipc down")));
    let fallRes = null;
    try { fallRes = await fallen.exposed.runtime.health(); } catch (e) { fallRes = { error: String(e && e.message) }; }
    let fallCall = null;
    try { fallCall = await fallen.exposed.sessions.list(); } catch (e) { fallCall = { error: String(e && e.message) }; }
    const fallOk = fallen.seen.sendSync === 0 &&
      fallCall && fallCall.via === "ipc" &&
      fallRes && fallRes.ok === false && fallRes.error === "runtime_not_configured";
    if (fallOk) ok("AH-06c 配置口失败：退回 IPC，health() 如实报 runtime_not_configured");
    else bad("AH-06c 配置口失败没有安全退回", JSON.stringify({ seen: fallen.seen, fallRes, fallCall }));

    /* 行为 4：runtime.call 在未配置时绝不静默回落 IPC 冒充成功。 */
    let directCall = null;
    try { directCall = await local.exposed.runtime.call("sessions.list"); } catch (e) { directCall = { error: String(e && e.message) }; }
    if (directCall && directCall.ok === false && directCall.error === "runtime_not_configured") {
      ok("AH-06d runtime.call 未配置时如实报 runtime_not_configured，不冒充 IPC 成功");
    } else {
      bad("AH-06d runtime.call 未配置时行为不对", JSON.stringify(directCall));
    }

    const mainSrc = readMainSource(REPO);
    const mainHandlerOk = /ipcMain\.handle\("bitbot:runtime:config"/.test(mainSrc) &&
      !/ipcMain\.on\("bitbot:runtime:config"/.test(mainSrc);
    if (mainHandlerOk) ok("AH-06e 主进程配置口是异步 ipcMain.handle（不再有同步 ipcMain.on）");
    else bad("AH-06e main.js 配置口仍是同步监听", "需要 ipcMain.handle(\"bitbot:runtime:config\")");
  }

  /* ---- AH-07 重复日志 tee ---- */
  {
    const n = (mainJs.match(/if \(process\.env\.BITBOT_APP_LOG_FILE\)/g) || []).length;
    if (n === BASELINE.mainLogTeeBlocks) ok(`AH-07 main.js 日志 tee 块 = ${n}（唯一）`);
    else bad("AH-07 main.js 日志 tee 块数量异常", `实测 ${n}，基线 ${BASELINE.mainLogTeeBlocks}`);
  }

  /* ---- AH-08 start-desktop.sh 选新二进制 + stale 警告 ---- */
  {
    const problems = [];
    if (!/"\$cand" -nt "\$best"/.test(startSh)) problems.push("未按 mtime 选较新的 desktop_turn.exe");
    if (!/find "\$ROOT".*-newer "\$best"/.test(startSh)) problems.push("缺少源码新于二进制的 stale 检查");
    if (!/内核源码比 desktop_turn\.exe 新/.test(startSh)) problems.push("缺少 stale 中文警告");
    if (/exec npm start/.test(startSh)) problems.push("还留着旧 exec npm start");
    const syntax = spawnSync("bash", ["-n", path.join(REPO, "scripts/start-desktop.sh")], { encoding: "utf8" });
    if (syntax.status !== 0) problems.push("bash -n 失败：" + String(syntax.stderr || "").trim());
    if (problems.length) bad("AH-08 start-desktop.sh 启动契约不完整", problems.join(" | "));
    else ok("AH-08 start-desktop.sh 选较新内核二进制 + stale 警告，bash -n 通过");
  }

  /* ---- AH-10 首屏机器列表：缓存先渲染，再等 ListMachines 覆盖（P0-3）---- */
  {
    const machineListJs = read("hosts/desktop/machine_list.js");
    const problems = [];
    const tagAt = html.indexOf('<script src="./machine_list.js"></script>');
    const bootAt = uiSrc.indexOf("async function boot() {");
    if (tagAt < 0) problems.push("index.html 没引 ./machine_list.js");
    if (!/window\.bitbotMachineList\s*=\s*\{\s*render,\s*load,\s*save\s*\}/.test(machineListJs)) problems.push("machine_list.js 没暴露 render/load/save");
    if (!/localStorage\.setItem\(CACHE_KEY/.test(machineListJs) || !/localStorage\.getItem\(CACHE_KEY/.test(machineListJs)) problems.push("machine_list.js 没有 localStorage 缓存读写");
    if (!/window\.bitbotMachineList\.render\(machines, t\)/.test(uiSrc)) problems.push("界面脚本里的 renderMachines 没有委派给 bitbotMachineList");
    const bootBody = uiSrc.slice(bootAt);
    const cacheAt = bootBody.indexOf("bitbotMachineList.load()");
    const turnAt = bootBody.indexOf('turn("ListMachines"');
    if (cacheAt < 0) problems.push("boot() 没有先用缓存画机器列表");
    if (cacheAt >= 0 && turnAt >= 0 && cacheAt > turnAt) problems.push("缓存渲染排在 ListMachines 回合之后（等于没有提前）");
    if (turnAt < 0 || !/await window\.bitbot\.turn\("ListMachines"/.test(bootBody)) problems.push("ListMachines 回合不再被 await（e2e 首条消息顺序会变）");
    if (problems.length) bad("AH-10 首屏机器列表缓存优先不完整", problems.join(" | "));
    else ok("AH-10 机器列表缓存先渲染（boot 开头），ListMachines 回合仍 await 覆盖；实现已外移到 machine_list.js");

    /* 行为：缓存读写往返（fake localStorage）。 */
    const store = new Map();
    const fakeWin = {};
    vm.runInNewContext(machineListJs, {
      window: fakeWin,
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
      },
      document: { getElementById: () => null },
      console,
    });
    let roundtrip = null;
    try {
      fakeWin.bitbotMachineList.save([{ id: "m-1", label: "本机", kind: "desktop", status: "connected" }]);
      roundtrip = fakeWin.bitbotMachineList.load();
    } catch (e) { roundtrip = { error: String(e && e.message) }; }
    if (roundtrip && Array.isArray(roundtrip) && roundtrip[0] && roundtrip[0].id === "m-1") {
      ok("AH-10a 缓存往返：save → load 还原同样列表");
    } else {
      bad("AH-10a 缓存往返失败", JSON.stringify(roundtrip));
    }
    let broken = null;
    try {
      store.set("bitbot:machines:v1", "{not json");
      broken = fakeWin.bitbotMachineList.load();
    } catch (e) { broken = "THREW:" + String(e && e.message); }
    if (broken === null) ok("AH-10b 缓存损坏时 load() 返回 null（不抛错挡启动）");
    else bad("AH-10b 缓存损坏时 load() 行为不对", JSON.stringify(broken));
  }

  /* ---- AH-11 三语词典外移（P1 拆 index.html 第一步，第 149 轮）---- */
  {
    const dictPath = path.join(REPO, "hosts/desktop/i18n_dict.js");
    const problems = [];
    if (!fs.existsSync(dictPath)) {
      bad("AH-11 三语词典外移到 i18n_dict.js 不完整", "缺 hosts/desktop/i18n_dict.js");
    } else {
      const dictJs = read("hosts/desktop/i18n_dict.js");
      const tagAt = html.indexOf('<script src="./i18n_dict.js"></script>');
      const mainAt = uiSrc.indexOf("const WAVEG_I18N = window.__bitbotI18nDict || {};");
      if (tagAt < 0) problems.push("index.html 没引 ./i18n_dict.js");
      if (mainAt < 0) problems.push("界面脚本里没有 const WAVEG_I18N 别名");
      if (!/window\.__bitbotI18nDict\s*=\s*\{/.test(dictJs)) problems.push("i18n_dict.js 没有挂 window.__bitbotI18nDict");
      /* 磁盘上 index.html 本体不再留大字典字面量（只能剩别名那 1 处）。 */
      if (/^\s*"zh-CN"\s*:\s*\{/m.test(html)) problems.push("index.html 里仍留着内联词典字面量");
      if (problems.length) bad("AH-11 三语词典外移不完整", problems.join(" | "));
      else ok("AH-11 三语词典已外移到 i18n_dict.js（index.html 只留 const WAVEG_I18N 别名，脚本先加载）");

      /* 行为：vm 里真跑外置词典，三语键集一致且样例词条可读。 */
      const fakeWin = {};
      try {
        vm.runInNewContext(dictJs, { window: fakeWin }, { timeout: 2000 });
      } catch (e) { problems.push("i18n_dict.js 求值抛错：" + String(e && e.message)); }
      const dict = fakeWin.__bitbotI18nDict;
      const langs = ["zh-CN", "zh-TW", "en"];
      if (!dict || !langs.every((l) => dict[l] && typeof dict[l] === "object")) {
        bad("AH-11a 外置词典缺少三语块", JSON.stringify(dict ? Object.keys(dict) : null));
      } else {
        const sets = langs.map((l) => Object.keys(dict[l]).sort());
        const same = sets[0].length === sets[1].length && sets[0].length === sets[2].length &&
          sets[0].every((k, i) => sets[1][i] === k && sets[2][i] === k);
        const sample = dict["zh-CN"].appTitle && dict["zh-TW"].appTitle && dict["en"].appTitle;
        if (same && sample) ok(`AH-11a 外置词典三语键集一致（各 ${sets[0].length} 键，appTitle 三语齐全）`);
        else bad("AH-11a 外置词典三语键集/样例不对", JSON.stringify({ same, sample, counts: sets.map((x) => x.length) }));
      }
    }
  }

  /* ---- AH-12 主进程 IPC 域热插拔（第 154/155 轮）：ipc/<domain>.js 导出 register(ctx)，
        通道名跨 main.js + ipc/*.js 不重复（重复注册在真机上会报 second handler）。 ---- */
  {
    const ipcDir = path.join(REPO, "hosts/desktop/ipc");
    if (!fs.existsSync(ipcDir)) {
      bad("AH-12 缺 hosts/desktop/ipc/ 装配目录", ipcDir);
    } else {
      const domainFiles = fs.readdirSync(ipcDir).filter((f) => f.endsWith(".js") && f !== "index.js").sort();
      const files = ["hosts/desktop/main.js"].concat(domainFiles.map((f) => "hosts/desktop/ipc/" + f));
      const badDomains = [];
      for (const rel of files.slice(1)) {
        try {
          delete require.cache[require.resolve(path.join(REPO, rel))];
          const mod = require(path.join(REPO, rel));
          if (!mod || typeof mod.register !== "function") badDomains.push(rel);
        } catch (e) {
          badDomains.push(rel + ":" + String((e && e.message) || e).slice(0, 60));
        }
      }
      if (badDomains.length) bad("AH-12 每个 ipc 域都要导出 register(ctx)", badDomains.join(" | "));
      else ok(`AH-12 ipc/ 下 ${files.length - 1} 个域文件都可被装配（export register(ctx)）`);

      const seen = new Map();
      for (const rel of files) {
        const src = rel === "hosts/desktop/main.js" ? read(rel) : fs.readFileSync(path.join(REPO, rel), "utf8");
        for (const m of src.matchAll(/ipcMain\.handle\(\s*"(bitbot:[^"]+)"/g)) {
          if (!seen.has(m[1])) seen.set(m[1], []);
          seen.get(m[1]).push(rel);
        }
      }
      const dups = [...seen].filter(([, where]) => where.length > 1);
      if (seen.size < 100) bad("AH-12 通道扫描数骤降（扫描坏了？）", String(seen.size));
      else if (dups.length) bad("AH-12 通道重复注册", JSON.stringify(dups.slice(0, 4)));
      else ok(`AH-12 主进程通道 ${seen.size} 个跨 main.js + ipc/*.js 无重复`);
    }
  }

  console.log("prove_architecture_health: PASS=" + pass + " FAIL=" + fail);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error("prove_architecture_health 异常：" + String(e && e.stack ? e.stack : e));
  process.exit(1);
});