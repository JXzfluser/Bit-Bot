#!/usr/bin/env node
"use strict";

/**
 * 上线前的远程体检：站在「外面」看一台已经部署好的运行时。
 *
 * 和 runtime_doctor 的分工：
 *   runtime_doctor  —— 在服务器本机看文件/内核/凭证（它跑在机器上）；
 *   deploy_check    —— 从你的电脑看网络面（TLS、反代、SSE 有没有被憋住、令牌认不认）。
 * 两个都过，才算「这台机器真的能给人用」。
 *
 *   node scripts/deploy_check.js --target https://bot.example.com --token <token>
 *   BITBOT_RUNTIME_TOKEN=... node scripts/deploy_check.js --target http://127.0.0.1:18768
 *
 * 只读：只发 /healthz、/methods、一次 sessions.list、一条短 SSE 连接。
 */

const tls = require("tls");
const path = require("path");
const { URL } = require("url");

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const TARGET = arg("--target", args.find((a) => /^https?:\/\//.test(a)) || "");
const TOKEN = arg("--token", process.env.BITBOT_RUNTIME_TOKEN || "");
const EXPECT = Number(arg("--expect-methods", "0")) || 0;

let pass = 0;
let warn = 0;
let fail = 0;
const ok = (m) => { pass += 1; console.log("  ✓ " + m); };
const wr = (m) => { warn += 1; console.log("  ! " + m); };
const bad = (m) => { fail += 1; console.log("  ✗ " + m); };

function loopback(host) {
  return /^(localhost|127\.0\.0\.1|\[::1\]|::1|0\.0\.0\.0)$/.test(host);
}

async function certInfo(hostname, port) {
  return new Promise((resolve) => {
    const sock = tls.connect({ host: hostname, port, servername: hostname, timeout: 6000 }, () => {
      const c = sock.getPeerCertificate() || {};
      sock.end();
      resolve({ ok: Boolean(c && c.valid_to), valid_to: c.valid_to || "", issuer: (c.issuer && (c.issuer.O || c.issuer.CN)) || "", cn: c.subject && c.subject.CN });
    });
    sock.on("error", (e) => resolve({ ok: false, error: String(e.message || e) }));
    sock.on("timeout", () => { sock.destroy(); resolve({ ok: false, error: "timeout" }); });
  });
}

/* 一次性票：长期 token 只进请求头，URL 上只出现用过即废的票。 */
async function issueTicket(base, token) {
  try {
    const res = await fetch(base + "/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({ method: "events.ticket", args: [{}] }),
    });
    const data = await res.json().catch(() => null);
    const ticket = data && data.result && data.result.ticket;
    return typeof ticket === "string" ? ticket : "";
  } catch (_) {
    return "";
  }
}

async function firstSseFrame(base, token) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const ticket = await issueTicket(base, token);
    if (!ticket) return { ok: false, error: "events.ticket 换不到票（令牌或方法不对）" };
    const res = await fetch(base + "/events?ticket=" + encodeURIComponent(ticket), {
      headers: { accept: "text/event-stream" },
      signal: ctrl.signal,
    });
    const ctype = res.headers.get("content-type") || "";
    if (!res.ok || !res.body) return { ok: false, status: res.status, ctype };
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (buf.length < 4096) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      if (/event:\s*ready/.test(buf)) break;
    }
    reader.cancel().catch(() => {});
    /* ready 是每连接的握手帧，本身不带 id（id 只给可补发的业务帧）；这里看的是
       data 里有没有 seq —— 有 seq 就说明服务端的环形缓冲/补发机制在位。 */
    let seq = null;
    const m = buf.match(/data:\s*(\{[^\n]*\})/);
    if (m) { try { const d = JSON.parse(m[1]); seq = typeof d.seq === "number" ? d.seq : null; } catch (_) {} }
    return { ok: /event:\s*ready/.test(buf) && seq !== null, ctype, seq, sample: buf.slice(0, 120) };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  if (!TARGET) {
    console.log("用法：node scripts/deploy_check.js --target https://bot.example.com [--token <token>] [--expect-methods 101]");
    return 2;
  }
  let u;
  try {
    u = new URL(TARGET);
  } catch (_) {
    console.log("✗ --target 不是合法 URL：" + TARGET);
    return 2;
  }
  const base = u.origin;
  console.log("体检：" + base + (TOKEN ? "（带令牌）" : "（没给令牌，只能看网络面）"));
  console.log("");

  /* EC-01 到达 */
  let health = null;
  const t0 = Date.now();
  try {
    const r = await fetch(base + "/healthz", { signal: AbortSignal.timeout(8000) });
    const text = await r.text();
    health = { status: r.status, text, ms: Date.now() - t0 };
  } catch (e) {
    bad("EC-01 到达：连不上 —— " + String(e.message || e));
  }
  if (health) {
    const j = (() => { try { return JSON.parse(health.text); } catch (_) { return null; } })();
    const okBody = j && (j.ok === true || j.status === "ok");
    (okBody ? ok : bad)("EC-01 到达：" + base + " · " + health.ms + "ms · healthz " + health.status + (okBody ? " ok" : " 内容不像运行时"));
    /* EC-02 匿名 healthz 不该把内部路径/pid 说出去 */
    if (/data_root|"pid"|\/opt\//.test(health.text)) bad("EC-02 匿名 healthz 泄露了内部信息（data_root/pid）");
    else ok("EC-02 匿名 healthz 只回状态，不吐内部路径");
  }

  /* EC-03 传输安全 */
  if (u.protocol === "https:") {
    const c = await certInfo(u.hostname, Number(u.port || 443));
    if (!c.ok) bad("EC-03 TLS 握手失败：" + (c.error || "证书读不到"));
    else {
      const days = Math.round((new Date(c.valid_to).getTime() - Date.now()) / 86400000);
      if (days < 0) bad("EC-03 证书已过期（" + c.valid_to + "）");
      else if (days < 14) wr("EC-03 证书 " + days + " 天后过期（" + c.valid_to + "，签发：" + c.issuer + "）");
      else ok("EC-03 TLS 正常 · " + c.cn + " · " + days + " 天后到期");
    }
  } else if (loopback(u.hostname)) {
    ok("EC-03 走明文 HTTP，但目标是回环地址（本机/隧道里，可接受）");
  } else {
    bad("EC-03 公网目标是 http:// —— token 会明文过网，必须上 HTTPS 反代");
  }

  if (!TOKEN) {
    wr("EC-04 没给令牌：鉴权、SSE、方法数都跳过（export BITBOT_RUNTIME_TOKEN=… 再来一遍）");
    return summarize();
  }

  /* EC-04 令牌与方法面 */
  try {
    const r = await fetch(base + "/methods", { headers: { authorization: "Bearer " + TOKEN }, signal: AbortSignal.timeout(8000) });
    if (r.status === 401) bad("EC-04 令牌被拒（401）：反代没转发 Authorization，或者 token 不对");
    else if (!r.ok) bad("EC-04 /methods 回了 " + r.status);
    else {
      const j = await r.json();
      const names = (j.methods || []).map((m) => m && m.name);
      ok("EC-04 令牌有效 · " + names.length + " 个方法");
      if (EXPECT && names.length !== EXPECT) wr("EC-04 方法数 " + names.length + "，期望 " + EXPECT + "（版本对不上？）");
      const must = ["rooms.send", "artifacts.review", "artifacts.listAll"];
      const missing = must.filter((n) => !names.includes(n));
      (missing.length ? wr : ok)("EC-05 关键能力在位" + (missing.length ? "：缺 " + missing.join("、") + "（服务端是旧版本）" : "（群内发言 / 产物表态 / 产物一次拿全）"));
    }
  } catch (e) {
    bad("EC-04 /methods 失败：" + String(e.message || e));
  }

  /* EC-06 数据面（只读一条） */
  try {
    const r = await fetch(base + "/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
      body: JSON.stringify({ method: "sessions.list", args: [{ limit: 1 }] }),
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json().catch(() => null);
    const res = (j && j.result) || {};
    if (r.ok && res.ok !== false) ok("EC-06 数据面通 · sessions.total=" + (res.total === undefined ? "?" : res.total));
    else bad("EC-06 数据面失败：" + r.status + " " + ((res && res.error) || ""));
  } catch (e) {
    bad("EC-06 数据面失败：" + String(e.message || e));
  }

  /* EC-07 SSE：反代有没有把流憋住 */
  const sse = await firstSseFrame(base, TOKEN);
  if (sse.ok) ok("EC-07 事件流可用 · 首帧 ready · seq=" + sse.seq + "（" + (sse.ctype || "") + "）");
  else bad("EC-07 事件流不对：6 秒内没等到 ready 帧" + (sse.status ? " · HTTP " + sse.status : "") + (sse.ctype ? " · " + sse.ctype : "") + " —— 反代多半在缓冲，看 deploy/Caddyfile.example 的 flush_interval -1");

  return summarize();
}

function summarize() {
  console.log("");
  console.log("  " + (pass + warn + fail) + " 项：" + pass + " 通过 · " + warn + " 警告 · " + fail + " 阻塞");
  if (fail) console.log("\n  有阻塞项，先修再对外：" + "\n   - 见上面 ✗ 行");
  return fail ? 1 : 0;
}

main().then((c) => process.exit(c || 0)).catch((e) => {
  console.log("✗ 体检脚本自己出错：" + String((e && e.message) || e));
  process.exit(2);
});
