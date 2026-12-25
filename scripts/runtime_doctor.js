#!/usr/bin/env node
"use strict";

/**
 * 上线前自检（只读）。
 *
 * 部署出问题的地方翻来覆去就那几处：token 没给、data root 不在 checkout 里、
 * 内核没装、模型域名不通、端口被别的进程占着、反代把 SSE 憋住。
 * 这些都不该等用户点了发送、看到一句 "fetch failed" 才发现。
 *
 * 用法：
 *   node scripts/runtime_doctor.js                       # 只看本机
 *   node scripts/runtime_doctor.js --url http://127.0.0.1:18768 --token $TOKEN
 *   node scripts/runtime_doctor.js --probe-llm           # 额外探一次模型域名（会发一次请求）
 *
 * 退出码：0 = 没有阻塞项；1 = 有阻塞项（列在末尾）。只读，不写任何文件、不改配置。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const https = require("https");
const { execFileSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
const argOf = (name, fallback = "") => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const URL_ARG = argOf("--url", process.env.BITBOT_RUNTIME_URL || "http://127.0.0.1:18768").replace(/\/+$/, "");
const TOKEN = argOf("--token", process.env.BITBOT_RUNTIME_TOKEN || "");
const DATA_ROOT = path.resolve(argOf("--data", process.env.BITBOT_DATA_ROOT || path.join(REPO, "data")));
const PROBE_LLM = args.includes("--probe-llm");

const rows = [];
const record = (level, name, detail) => rows.push({ level, name, detail });
const ok = (name, detail) => record("ok", name, detail);
const warn = (name, detail) => record("warn", name, detail);
const bad = (name, detail) => record("bad", name, detail);

function fetchJson(url, headers = {}, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let mod = http;
    try {
      if (new URL(url).protocol === "https:") mod = https;
    } catch (_) {
      return resolve({ error: "bad_url" });
    }
    const req = mod.request(url, { method: "GET", headers }, (res) => {
      let buf = "";
      res.on("data", (c) => (buf += c));
      res.on("end", () => {
        let json = null;
        try { json = buf ? JSON.parse(buf) : null; } catch (_) { json = null; }
        resolve({ status: res.statusCode, json, headers: res.headers, text: buf });
      });
    });
    req.on("error", (e) => resolve({ error: String((e && e.message) || e) }));
    req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    req.end();
  });
}

/* SSE 不会 end：等 body 会一直等到超时。只要拿到响应头和第一段就够判断"流有没有被憋住"。 */
function probeSse(url, headers = {}, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let mod = http;
    try { if (new URL(url).protocol === "https:") mod = https; } catch (_) { return resolve({ error: "bad_url" }); }
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const req = mod.request(url, { method: "GET", headers }, (res) => {
      let buf = "";
      res.on("data", (c) => {
        buf += c;
        if (buf.length >= 16 || /\n\n/.test(buf)) {
          done({ status: res.statusCode, headers: res.headers, first: buf.slice(0, 80) });
          req.destroy();
        }
      });
      res.on("end", () => done({ status: res.statusCode, headers: res.headers, first: buf.slice(0, 80) }));
      setTimeout(() => done({ status: res.statusCode, headers: res.headers, first: buf.slice(0, 80), stalled: true }), timeoutMs);
    });
    req.on("error", (e) => done({ error: String((e && e.message) || e) }));
    req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    req.end();
  });
}

async function main() {
  /* 1. 运行时与内核 */
  const major = Number(String(process.versions.node).split(".")[0]);
  if (major >= 20) ok("Node 版本", process.versions.node);
  else bad("Node 版本", `${process.versions.node}（需要 ≥ 20）`);

  let moon = "";
  const moonCmd = process.env.MOON_BIN || "moon";
  try {
    moon = execFileSync(moonCmd, ["version"], { encoding: "utf8", timeout: 5000 }).trim().split("\n")[0];
  } catch (_) {
    moon = "";
  }
  if (moon) ok("MoonBit 内核", moon);
  else bad("MoonBit 内核", "找不到 moon（内核跑不起来，回合会失败）。export PATH=\"$HOME/.moon/bin:$PATH\"");

  for (const rel of ["moon.mod", "hosts/shared/runtime_server.js", "hosts/web/mobile.html", "hosts/web/index.html"]) {
    if (!fs.existsSync(path.join(REPO, rel))) bad("仓库完整", `缺 ${rel}`);
  }
  if (!rows.some((r) => r.name === "仓库完整")) ok("仓库完整", REPO);

  /* 2. 数据根：必须在 checkout 内，否则内核 cwd 找不到 moon.mod */
  if (!fs.existsSync(DATA_ROOT)) {
    bad("数据根存在", `${DATA_ROOT} 不存在`);
  } else {
    const inside = !path.relative(REPO, DATA_ROOT).startsWith("..");
    if (inside) ok("数据根在 checkout 内", path.relative(REPO, DATA_ROOT) || ".");
    else bad("数据根在 checkout 内", `${DATA_ROOT} 不在仓库内 → 内核会 moon exited 255`);
    /* 只查权限位，不落探针文件：自检脚本不该往用户数据目录里写任何东西。 */
    try {
      fs.accessSync(DATA_ROOT, fs.constants.W_OK);
      ok("数据根可写", "");
    } catch (e) {
      bad("数据根可写", String((e && e.message) || e));
    }
  }

  /* 3. 模型侧配置：只报事实，不评价对错 */
  const envLocal = process.env.BITBOT_ENV_LOCAL || path.join(REPO, "hosts", "desktop", ".env.local");
  let provider = process.env.BITBOT_LLM_PROVIDER || "";
  let baseUrl = process.env.BITBOT_LLM_BASE_URL || "";
  let model = process.env.BITBOT_LLM_MODEL || "";
  if (fs.existsSync(envLocal)) {
    for (const line of fs.readFileSync(envLocal, "utf8").split("\n")) {
      const m = /^\s*(BITBOT_LLM_[A-Z_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (!m) continue;
      if (m[1] === "BITBOT_LLM_PROVIDER" && !provider) provider = m[2];
      if (m[1] === "BITBOT_LLM_BASE_URL" && !baseUrl) baseUrl = m[2];
      if (m[1] === "BITBOT_LLM_MODEL" && !model) model = m[2];
    }
  }
  const activePath = path.join(DATA_ROOT, "llm", "active.json");
  let active = null;
  try { active = JSON.parse(fs.readFileSync(activePath, "utf8")); } catch (_) { active = null; }
  const activeProvider = (active && (active.provider || (active.active && active.active.provider))) || "";
  if (provider) ok("LLM provider", `${provider}${baseUrl ? " · " + baseUrl : ""}${model ? " · " + model : ""}`);
  else warn("LLM provider", "环境与 .env.local 都没配；只有 active.json 生效（" + (activeProvider || "空") + "）");
  if (provider && activeProvider && provider !== activeProvider) {
    warn("provider 两处不一致", `.env.local=${provider} / active.json=${activeProvider}（env 优先）`);
  }

  if (PROBE_LLM && baseUrl) {
    const probe = await fetchJson(baseUrl.replace(/\/+$/, "") + "/models", TOKEN ? {} : {}, 5000);
    if (probe.error) bad("模型域名可达", `${baseUrl} → ${probe.error}`);
    else if (probe.status === 401 || probe.status === 403) ok("模型域名可达", `${baseUrl} → HTTP ${probe.status}（有响应，只是没带密钥）`);
    else if (probe.status >= 200 && probe.status < 500) ok("模型域名可达", `${baseUrl} → HTTP ${probe.status}`);
    else warn("模型域名可达", `${baseUrl} → HTTP ${probe.status || "?"}`);
  }

  /* 4. 服务本体 */
  const health = await fetchJson(URL_ARG + "/healthz");
  if (health.error) {
    bad("服务可达", `${URL_ARG} → ${health.error}`);
    /* 端口被占但连不上，通常是另一个进程或没监听 */
    try {
      const out = execFileSync("lsof", ["-nP", `-i:${new URL(URL_ARG).port || 80}`], { encoding: "utf8", timeout: 4000 });
      if (out.trim()) warn("端口占用", out.trim().split("\n").slice(0, 3).join(" | "));
    } catch (_) { /* 没装 lsof 或没占 */ }
  } else if (health.status !== 200) {
    bad("服务可达", `${URL_ARG}/healthz → HTTP ${health.status}`);
  } else {
    const h = health.json || {};
    ok("服务可达", `${URL_ARG} · methods=${h.methods} · 事件序号=${h.events_seq == null ? "—（旧版本）" : h.events_seq}`);
    if (h.auth === "anon") warn("服务鉴权", "auth=anon（BITBOT_RUNTIME_ALLOW_ANON 开着，仅限本机调试）");

    if (!TOKEN) {
      warn("令牌校验", "没给 --token / BITBOT_RUNTIME_TOKEN，跳过 /methods 与设备清单");
    } else {
      const methods = await fetchJson(URL_ARG + "/methods", { authorization: `Bearer ${TOKEN}` });
      if (methods.status === 200) {
        const n = (methods.json && (methods.json.methods || []).length) || 0;
        ok("令牌有效", `/methods 回 ${n} 个方法`);
        if (h.methods && n !== h.methods) warn("方法数对不上", `healthz=${h.methods} / methods=${n}`);
      } else if (methods.status === 401) {
        bad("令牌有效", "401：这把 token 不是服务端的 BITBOT_RUNTIME_TOKEN");
      } else if (methods.status === 429) {
        warn("令牌有效", "429：之前试错太多被限速，等一会儿再跑");
      } else {
        warn("令牌有效", `HTTP ${methods.status}`);
      }
      const d = Number(h.devices);
      if (Number.isFinite(d)) {
        if (d === 0) warn("设备令牌", "0 台：手机端还没配对（runtime.devices.issue）");
        else ok("设备令牌", `${d} 台在用`);
      }
    }

    /* 反代最容易踩的坑：SSE 被缓冲。这里只检查响应头有没有叫人别缓冲。 */
    /* 事件流要一次性票：长期 token 不进 URL。 */
    let ssePath = URL_ARG + "/events";
    if (TOKEN) {
      let ticket = "";
      try {
        const r = await fetch(URL_ARG + "/rpc", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
          body: JSON.stringify({ method: "events.ticket", args: [{}] }),
        });
        const d = await r.json().catch(() => null);
        ticket = (d && d.result && d.result.ticket) || "";
      } catch (_) { ticket = ""; }
      ssePath += ticket ? "?ticket=" + encodeURIComponent(ticket) : "";
    }
    const sse = await probeSse(ssePath);
    const ctype = String((sse.headers && sse.headers["content-type"]) || "");
    if (sse.status === 401) warn("事件流", "401（换不到票，或令牌不对）");
    else if (sse.status === 503) warn("事件流", "503 too_many_streams（客户端连接泄漏了）");
    else if (/text\/event-stream/.test(ctype)) {
      const first = String(sse.first || "");
      if (/event: ready/.test(first)) ok("事件流", "SSE 可用 · 首帧 ready");
      else if (sse.stalled) warn("事件流", "头对了但 4 秒没吐任何帧（反代缓冲？心跳 15s，可能只是还没到）");
      else ok("事件流", "SSE 可用");
    }
    else if (sse.error) warn("事件流", sse.error);
    else warn("事件流", `content-type=${ctype || "?"}（反代可能把流憋住了）`);
  }

  /* 输出 */
  const mark = { ok: "✓", warn: "!", bad: "✗" };
  console.log("");
  for (const r of rows) console.log(`  ${mark[r.level]} ${r.name}${r.detail ? "  " + r.detail : ""}`);
  const blockers = rows.filter((r) => r.level === "bad");
  const warns = rows.filter((r) => r.level === "warn");
  console.log(`\n  ${rows.length} 项：${rows.length - blockers.length - warns.length} 通过 · ${warns.length} 警告 · ${blockers.length} 阻塞`);
  if (blockers.length) {
    console.log("\n  先修这些再上线：");
    for (const b of blockers) console.log(`   - ${b.name}：${b.detail}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
