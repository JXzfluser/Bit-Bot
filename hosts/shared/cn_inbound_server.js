"use strict";

/**
 * Domestic CN channel inbound HTTP server (钉钉 / 飞书 / 企微).
 * Product path — not a stub: parses real callback shapes, enqueues Host turns,
 * optionally runs BITBOT_INBOUND_TURN=1. Live cloud proof still needs public
 * URL + channel app credentials (honest residual until then).
 */

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto"); // A2-1：算设备公钥指纹（device id 由它派生）
const { URL } = require("url");
const p0 = require("./p0_security");
const deviceKeys = require("./device_keys");
const { createProductSurfaceRef } = require("./product_surface_ref");
const { createPairingCodeManager } = require("./desktop_pairing");
/* P1 批 3：任务视图的**唯一一份**聚合（方案 §3.2.2「聚合逻辑只留一份」）。
 * 桌面指挥台的渲染层也委派同一个模块（hosts/desktop/index.html 加载
 * ../shared/task_view.js）⇒ 桌面看到的清单与这里返回的清单**必然一致**。
 * 这个模块不读盘：读盘是 surface 的事（rooms.json / tasks.json，各一份）。 */
const taskView = require("./task_view");
const { renderMobileConsole } = require("./mobile_console");

/**
 * A2-4：把设备鉴权的失败码翻成一句给用户看的话。
 * 只**加**字段，不改 `error` 本身 —— 既有门禁与客户端都按 `error` 分支。
 */
function describeDeviceAuthFailure(code, req) {
  const hasBearer = Boolean(req && req.headers && /^Bearer /i.test(String(req.headers.authorization || "")));
  const base = {
    no_devices_registered: "这台机器还没有登记任何设备",
    missing_device_credential: hasBearer
      ? "这台机器现在只认设备签名，Bearer 令牌不再够（配对成功的手机需要重新配对以登记公钥）"
      : "请求缺少设备凭证头（x-bitbot-device / timestamp / nonce / signature）",
    unknown_device: "登记表里没有这台设备（可能已吊销，或配到了另一台机器）",
    stale_timestamp: "设备时间戳与本机相差太大",
    nonce_reused: "这个 nonce 被用过（重放保护）",
    bad_signature: "设备签名验不过",
  }[String(code || "")];
  return base || "设备凭证校验未通过：" + String(code || "unauthorized");
}

/**
 * A2-4（同一口径延伸到 redeem）：公钥被拒时，只给机器码的话手机只能贴「请求格式不对，请重试」，
 * 而这几种情况用户必须分得清：手机钥匙文件坏了 / 桌面版本不认这种钥匙 / 桌面登记表根本写不进去。
 * 仍然只**加**字段：`error` 的取值一字不动（WD-05 与手机都在按它分支）。
 */
function describeRedeemDeviceKeyFailure(code) {
  const m = {
    bad_device_public_key: [
      "手机交来的公钥读不成（PEM 或格式不对）",
      "在手机「凭证」里清掉本机设备身份后重新配对一次；若仍失败，请把手机与桌面两侧的版本一起报出来",
    ],
    device_key_not_ed25519: [
      "手机交来的公钥不是 ed25519 密钥",
      "这台桌面只接受 ed25519 设备钥匙：请更新手机端配对实现，或先在桌面「设备」里吊销这台设备再重新配对",
    ],
    device_store_unreadable: [
      "桌面的设备登记表读不出来",
      "这是桌面侧的问题：请检查 data/desktop/devices.json 是否被改坏或权限不可读",
    ],
    device_store_unwritable: [
      "桌面的设备登记表写不进去",
      "这是桌面侧的问题：设备登记不上，配对不会成；请检查桌面数据目录的写权限后重试",
    ],
  }[String(code || "")];
  if (!m) return {};
  return { error_description: m[0], next_step: m[1] };
}

/** A2-2：登记表文件的 mtime（毫秒）。文件不存在/读不到 → -1，与「有文件」天然区分。 */
function statMtime(file) {
  try {
    return Math.floor(fs.statSync(file).mtimeMs);
  } catch (_) {
    return -1;
  }
}
const { rankLanIPv4, classifyScope } = require("./lan_candidates");

function defaultRepoRoot() {
  return path.resolve(__dirname, "../..");
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
  return p;
}

function appendJsonl(file, row) {
  ensureDir(path.dirname(file));
  // ADR 0008: logs must not persist BITBOT_LLM_API_KEY and other secrets.
  const safe = p0.scrubDeep(row, process.env);
  fs.appendFileSync(file, JSON.stringify(safe) + "\n");
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * 请求是经公网域名进来的（Cloudflare 隧道 / 反向代理）时，配对回执里的
 * base_url 必须给这个公网地址，而不是桌面自己的局域网 IP。
 *
 * 不这么做的后果很具体：手机在蜂窝下扫码配对成功，拿到的 base_url 是
 * `http://192.168.1.9:18765`，下一步 /v1/turn 一定连不上；用户看到的是
 * 「配对成功但什么都干不了」。Host 头是客户端实际敲的门，比猜网卡可靠。
 */
function requestBaseUrl(req) {
  const rawHost = String((req && req.headers && req.headers.host) || "").trim();
  if (!rawHost) return "";
  const hostOnly = rawHost.replace(/:\d+$/, "").toLowerCase();
  if (!hostOnly || hostOnly === "localhost" || hostOnly === "127.0.0.1") return "";
  // IPv4 / IPv6 字面量是局域网或本机，交给 lan_candidates 排序，不用 Host 头。
  if (/^[0-9.]+$/.test(hostOnly) || hostOnly.includes(":")) return "";
  // 只有域名才当公网入口；裸主机名（没有点）多半是内网 mDNS，也不采用。
  if (!hostOnly.includes(".")) return "";
  const protoHeader = String(
    (req.headers && (req.headers["x-forwarded-proto"] || req.headers["X-Forwarded-Proto"])) || "",
  )
    .split(",")[0]
    .trim()
    .toLowerCase();
  const proto = protoHeader === "http" ? "http" : "https";
  return `${proto}://${rawHost}`;
}

/* 手机端「指挥」四条路由的错误码 → HTTP 状态（方案 §3.2.1 写死的那句：
 *   「参数缺失 400、业务失败 409、找不到任务 404」）。
 * 码一律来自产品自己（product_surface.js 的四个函数），**不自造**：
 *   · *_required            ⇒ 400（参数缺失）
 *   · room_not_found        ⇒ 404（找不到那间群）
 *   · bot_not_found         ⇒ 404（找不到那个人）
 *   · same_bot / bot_not_in_room / no_running_task ⇒ 409（业务失败）
 */
function taskCommandStatus(code) {
  const c = String(code || "");
  if (/_required$/.test(c)) return 400;
  if (c === "room_not_found" || c === "bot_not_found") return 404;
  return 409;
}

/* 第 351 轮（345b 手机点批准）：LOOP 收件箱 → 手机 /m 页的读模型 / 状态码（与桌面 IPC 同一份 inbox_service）。 */
function loopGateRow(x) {
  const it = x || {};
  return {
    id: String(it.id || ""),
    runId: String(it.runId || ""),
    loopId: String(it.loopId || ""),
    title: String(it.title || ""),
    detail: String(it.detail || "").slice(0, 240),
    node: String(it.node || ""),
    nodeTitle: String(it.nodeTitle || ""),
    /* 非空 = 这是上层流程的一步子流程（批完会自动接着往上跑） */
    parentRunId: String(it.parentRunId || ""),
    since: String(it.since || ""),
    actions: Array.isArray(it.actions) ? it.actions.slice() : [],
    steps: Array.isArray(it.steps)
      ? it.steps.map((s) => ({ id: String((s && s.id) || ""), title: String((s && s.title) || ""), status: String((s && s.status) || "pending") }))
      : [],
  };
}

function loopAnswerStatus(code) {
  const c = String(code || "");
  if (/_required$/.test(c) || c === "bad_action" || c === "bad_node" || c === "bad_goto") return 400;
  if (c === "run_not_found" || c === "loop_not_found") return 404;
  return 409;
}

/* ---------- 配对落地页（只读）----------
 * 桌面弹窗里那颗按钮叫「复制配对链接」。既然叫链接，点开就必须是一页纸 ——
 * 以前它回的是 unknown_cn_inbound_route 的 JSON 404，用户粘到微信里就是一条
 * 打不开的死链接（半真）。这一页只讲三件事：这是哪台桌面、手机下一步该干什么、
 * 现在到底能不能连。
 *
 * 三条不许越过的线：
 *   1. 不含任何凭证：64 位令牌、配对码原文都不在这里（页面未鉴权，局域网里谁都敲得开）。
 *   2. 不是第二个 redeem 面：没有表单、不 fetch /v1/pair/redeem —— 谁在浏览器里
 *      输 6 位码，bearer 就落到那个浏览器里，那不是配对的客户端，是白送一个令牌。
 *   3. 不引外部资源：主机名和内网地址不许顺带发给第三方；走 cloudflared 公网隧道时
 *      也不被索引、不被缓存（noindex / no-store）。
 */
function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

/* 网卡范围 → 人话。口径与桌面弹窗同一份真源（hosts/shared/lan_candidates.js），
   两处不许各说各话。 */
const PAIR_SCOPE_NOTE = {
  private: "同一 Wi-Fi / 局域网里的地址，手机能走到。",
  cgnat: "覆盖网地址（Tailscale 一类），不是同一个 Wi-Fi 的局域网地址 —— 手机没加入同一个覆盖网走不到。",
  public: "公网地址（云主机常见）—— 手机在 Wi-Fi 里通常走不到，需要同一局域网里的地址或内网穿透。",
  link_local: "169.254 地址 = 这块网卡没配上 DHCP，手机敲它一定失败 —— 先让桌面真正连上 Wi-Fi。",
  loopback: "只有桌面自己这台机器能连。",
};

function pairPageHtml(info) {
  const name = escHtml(info.name || "Desktop");
  const port = escHtml(info.port || "");
  const rows = info.lanOpen
    ? (info.lan || []).map((it) => {
        const ip = escHtml(it.ip || "");
        const note = PAIR_SCOPE_NOTE[it.scope] || PAIR_SCOPE_NOTE.loopback;
        return (
          '<li><span class="ip">' + ip + "</span><span class=\"scope\">" +
          escHtml(it.name || it.scope || "") + "</span><p>" + escHtml(note) + "</p></li>"
        );
      }).join("")
    : "";
  const stateLine = info.lanOpen
    ? rows
      ? "局域网已放开。手机要能连上，得和这台机器在同一个 Wi-Fi / 局域网里："
      : "局域网已放开，但没读到本机 IPv4 —— 手机上要手填桌面的局域网地址。"
    : "局域网没放开：只在桌面自己这台机器上开着（127.0.0.1:" +
      info.port +
      "）。要手机连，在桌面点「账户 → 移动端远程控制 → 允许手机连接」。";
  const codeLine = info.codeActive
    ? "配对码：现在有一个有效的 6 位码（不在这一页显示，只在桌面上显示，5 分钟内有效、用过一次即作废）。"
    : "配对码：桌面上还没生成。生成后再回来看这一页不会有变化 —— 码只显示在桌面上。";
  return (
    "<!doctype html>\n" +
    '<html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>Bit Bot Desktop · " + name + "</title>" +
    "<style>" +
    ":root{color-scheme:light dark}" +
    "body{margin:0;padding:32px 20px;background:#f6f6f4;color:#1c1c1a;" +
    "font:15px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif}" +
    "main{max-width:620px;margin:0 auto}" +
    "h1{font-size:20px;margin:0 0 4px}" +
    ".sub{margin:0 0 24px;color:#6b6b66}" +
    "section{background:#fff;border:1px solid #e2e2dd;border-radius:12px;padding:16px 18px;margin-bottom:14px}" +
    "h2{font-size:15px;margin:0 0 10px}" +
    "ol{margin:0;padding-left:20px}li{margin:4px 0}" +
    "ul{list-style:none;margin:0;padding:0}" +
    "ul li{padding:10px 0;border-top:1px solid #eeece8}" +
    "ul li:first-child{border-top:0}" +
    ".ip{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;margin-right:8px}" +
    ".scope{color:#6b6b66;font-size:13px}" +
    "ul p{margin:2px 0 0;font-size:13px;color:#6b6b66}" +
    ".note{margin:12px 0 0;font-size:13px;color:#6b6b66}" +
    ".en{color:#6b6b66;font-size:13px;margin:18px 0 0}" +
    "@media (prefers-color-scheme:dark){body{background:#141412;color:#eceae6}" +
    "section{background:#1d1d1b;border-color:#2c2c29}.sub,.scope,ul p,.note,.en{color:#9a978f}}" +
    "</style></head><body><main>" +
    "<h1>Bit Bot Desktop</h1>" +
    '<p class="sub">这台是 <strong>' + name + "</strong> · 端口 " + port + "</p>" +
    "<section><h2>手机下一步做什么</h2><ol>" +
    "<li>在手机上打开 Bit Bot App</li>" +
    "<li>点「连接 Desktop」</li>" +
    "<li>输入桌面上「移动端远程控制」里那 6 位配对码</li>" +
    "</ol>" +
    '<p class="note">这一页不需要你填任何东西：配对码只在 App 里输，' +
    "令牌由手机端自己换到，不经过浏览器。</p></section>" +
    "<section><h2>现在能不能连</h2>" +
    "<p>" + escHtml(stateLine) + "</p>" +
    (info.lanOpen && rows ? "<ul>" + rows + "</ul>" : "") +
    "<p>" + escHtml(codeLine) + "</p></section>" +
    '<p class="en">Read-only landing page. Nothing here is a credential, and this page ' +
    "never asks you for one. / 只读说明页，不含凭证。</p>" +
    "</main></body></html>"
  );
}

/* ── 手机端「关联机器人」页（扫码打开的就是这一页）─────────────────────
 * 为什么是普通 <form> 而不是 fetch：这一页的 CSP 是 default-src 'none'，
 * 没有脚本可跑；而且手机浏览器/内置 WebView 关掉 JS 的情况下也该能用。
 * 表单 POST 是唯一在「无 JS + 无第三方脚本」下还能工作的提交通道。
 * 页面里没有任何厂商 SDK，也不放二维码 —— 它是被扫的那一头。 */
function bindFormFieldsHtml(fields, values) {
  const v = values || {};
  return (fields || [])
    .map((f) => {
      const name = escHtml(f.env);
      const label = escHtml(f.label);
      const type = f.type === "password" ? "password" : "text";
      const hint = f.hint ? '<p class="hint">' + escHtml(f.hint) + "</p>" : "";
      const req = f.required ? ' required' : "";
      const cur = v[f.env] != null ? escHtml(String(v[f.env])) : "";
      /* 密码类不回填：提交失败重渲染时把用户刚粘的凭据再吐回 DOM 没必要。 */
      const val = type === "password" || !cur ? "" : ' value="' + cur + '"';
      return (
        "<label><span>" + label + (f.required ? ' <em>必填</em>' : " <i>可选</i>") + "</span>" +
        '<input type="' + type + '" name="' + name + '"' + val + req +
        ' autocomplete="off" autocapitalize="off" spellcheck="false">' +
        hint +
        "</label>"
      );
    })
    .join("");
}

function bindPageHtml(info) {
  const host = escHtml(info.host || "Desktop");
  const chName = escHtml(info.channel_name || "");
  const token = escHtml(info.token || "");
  const channel = escHtml(info.channel || "");
  const ttlMin = Math.max(1, Math.round((Number(info.ttl_left_ms) || 0) / 60000));
  const problems = Array.isArray(info.problems) ? info.problems : [];
  const problemHtml = problems.length
    ? '<section class="bad"><h2>这几栏还要改</h2><ul class="plain">' +
      problems
        .map((p) => "<li><b>" + escHtml(p.field) + "</b>：" + escHtml(p.message) + "</li>")
        .join("") +
      "</ul></section>"
    : "";
  return (
    "<!doctype html>\n" +
    '<html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
    "<title>关联 " + chName + " · " + host + "</title>" +
    "<style>" +
    ":root{color-scheme:light dark}" +
    "body{margin:0;padding:24px 18px 40px;background:#f6f6f4;color:#1c1c1a;" +
    "font:15px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif}" +
    "main{max-width:520px;margin:0 auto}" +
    "h1{font-size:19px;margin:0 0 4px}" +
    ".sub{margin:0 0 18px;color:#6b6b66;font-size:14px}" +
    "section{background:#fff;border:1px solid #e2e2dd;border-radius:12px;padding:16px;margin-bottom:12px}" +
    "section.bad{background:#fdf1f0;border-color:#e8bdb8}" +
    "h2{font-size:14px;margin:0 0 8px}" +
    "label{display:block;margin:0 0 14px}" +
    "label>span{display:block;font-size:13px;color:#3c3c38;margin-bottom:5px}" +
    "label em{font-style:normal;color:#b3261e;font-size:11px;margin-left:4px}" +
    "label i{font-style:normal;color:#8a8a84;font-size:11px;margin-left:4px}" +
    "input{width:100%;box-sizing:border-box;padding:11px 12px;font-size:16px;" +
    "border:1px solid #d8d8d2;border-radius:9px;background:#fff;color:#1c1c1a}" +
    "input:focus{outline:2px solid #1c1c1a;outline-offset:1px}" +
    ".hint{margin:5px 0 0;font-size:12px;color:#7a7a74;line-height:1.45}" +
    "button{width:100%;padding:13px;font-size:16px;font-weight:600;border:0;border-radius:10px;" +
    "background:#1c1c1a;color:#fff}" +
    ".plain{list-style:none;margin:0;padding:0;font-size:13px}" +
    ".plain li{margin:4px 0}" +
    ".note{margin:14px 0 0;font-size:12px;color:#7a7a74;line-height:1.5}" +
    "@media (prefers-color-scheme:dark){body{background:#141412;color:#eceae6}" +
    "section{background:#1d1d1b;border-color:#2c2c29}section.bad{background:#2a1b19;border-color:#5a2f2a}" +
    "label>span{color:#c9c5be}input{background:#141412;border-color:#3a3a35;color:#eceae6}" +
    "button{background:#eceae6;color:#141412}.sub,.hint,.note{color:#9a978f}}" +
    "</style></head><body><main>" +
    "<h1>关联 " + chName + "</h1>" +
    '<p class="sub">这台桌面是 <strong>' + host + "</strong> · 这一页 " + ttlMin + " 分钟内有效</p>" +
    problemHtml +
    "<section><h2>把凭据填在这里</h2>" +
    '<form method="post" action="/v1/bind/claim">' +
    '<input type="hidden" name="t" value="' + token + '">' +
    '<input type="hidden" name="ch" value="' + channel + '">' +
    bindFormFieldsHtml(info.fields, info.values) +
    "<button type=\"submit\">保存并关联</button></form>" +
    '<p class="note">提交后桌面那边会自动变成「已关联」，不用回去再点一次。' +
    "凭据只写进这台桌面的本地配置，不经过任何第三方；提交一次这条链接就失效。</p>" +
    "</section></main></body></html>"
  );
}

function bindResultHtml(info) {
  const ok = info.ok === true;
  const host = escHtml(info.host || "Desktop");
  const chName = escHtml(info.channel_name || "");
  const msg = escHtml(info.message || "");
  return (
    "<!doctype html>\n" +
    '<html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>" + (ok ? "已关联" : "没有保存") + " · " + host + "</title>" +
    "<style>" +
    ":root{color-scheme:light dark}" +
    "body{margin:0;padding:40px 20px;background:#f6f6f4;color:#1c1c1a;" +
    "font:15px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif}" +
    "main{max-width:480px;margin:0 auto;background:#fff;border:1px solid #e2e2dd;" +
    "border-radius:12px;padding:22px}" +
    "h1{font-size:18px;margin:0 0 8px}" +
    "p{margin:0 0 8px;color:#4a4a45;font-size:14px}" +
    ".k{display:inline-block;font-size:12px;padding:2px 8px;border-radius:999px;" +
    "border:1px solid #d8d8d2;color:#6b6b66;margin-bottom:12px}" +
    "@media (prefers-color-scheme:dark){body{background:#141412;color:#eceae6}" +
    "main{background:#1d1d1b;border-color:#2c2c29}p{color:#bdb9b2}.k{border-color:#3a3a35;color:#9a978f}}" +
    "</style></head><body><main>" +
    '<div class="k">' + (ok ? "已关联" : "未保存") + "</div>" +
    "<h1>" + (ok ? chName + " 已关联到这台桌面" : "这次没有保存成功") + "</h1>" +
    "<p>" + msg + "</p>" +
    "<p>" + (ok ? "可以回到桌面了：那一栏会自己变成「已关联」。" : "回桌面重新生成二维码再扫一次。") + "</p>" +
    "</main></body></html>"
  );
}

/* 失败原因说人话，且不泄漏「哪个 token 存在过」——未知 / 过期 / 用过
 * 对使用者是同一件事：回桌面重新生成。 */
function bindErrorCopy(error) {
  switch (String(error || "")) {
    case "bind_token_unknown":
    case "bind_token_expired":
    case "bind_token_used":
      return "这条关联链接已经失效（过期或已用过一次）。回桌面重新生成二维码再扫。";
    case "bind_channel_mismatch":
      return "这条链接不是给这个渠道的。回桌面重新生成二维码。";
    case "bind_channel_not_bindable":
      return "这个渠道不支持扫码关联。";
    case "bind_field_invalid":
      return "有几栏还要改，改完再提交一次。";
    default:
      return "没有保存成功（" + String(error || "unknown") + "）。回桌面重新生成二维码再试。";
  }
}

function html(res, code, body) {
  const buf = Buffer.from(body, "utf8");
  res.writeHead(code, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": buf.length,
    /* 走 cloudflared 公网隧道时这一页是全网可见的：不缓存、不嗅探、不被索引。 */
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
  });
  res.end(buf);
}

/* 手机远程指挥页是有脚本的（它要发 /v1/turn）。CSP 仍然只开自己：
 *   script-src 'unsafe-inline'（页面没有外链脚本，也不允许 eval）
 *   connect-src 'self'（只能回这台桌面，不往第三方发）
 *   img-src 'none' / frame-src 'none' / base-uri 'none'
 * 这比把整页塞进 index.html 更安全：唯一多开的是「本页内联脚本 + 回自己」。 */
function htmlApp(res, code, body) {
  const buf = Buffer.from(body, "utf8");
  res.writeHead(code, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy":
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
      "connect-src 'self'; img-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
  });
  res.end(buf);
}

/**
 * 安装包解析：先找 release 变体，再退回 debug。
 * 为什么不在路由里写死一条路径：只有 debug 时会**假装**是正式包，
 * 而「装上去要卸掉才能换 release」这件事用户是最后才知道的。
 * 这里把变体、版本、字节数都算出来，页面和清单说同一份事实。
 */
function resolveApk(repoRoot) {
  const base = path.join(repoRoot, "hosts", "android", "BitBotHost", "app", "build", "outputs", "apk");
  const candidates = [
    { rel: path.join("universal", "release"), file: "app-universal-release.apk", channel: "release" },
    { rel: "release", file: "app-release.apk", channel: "release" },
    { rel: path.join("universal", "debug"), file: "app-universal-debug.apk", channel: "debug" },
    { rel: "debug", file: "app-debug.apk", channel: "debug" },
  ];
  for (const c of candidates) {
    const dir = path.join(base, c.rel);
    const apkPath = path.join(dir, c.file);
    if (!fs.existsSync(apkPath)) continue;
    let version = "";
    let versionCode = 0;
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, "output-metadata.json"), "utf8"));
      const el = (meta.elements || [])[0] || {};
      version = String(el.versionName || "");
      versionCode = Number(el.versionCode || 0);
    } catch (_) {
      /* 没 metadata 就用 gradle 里的版本，别让页面因此 500 */
    }
    if (!version) {
      try {
        const gradle = fs.readFileSync(path.join(repoRoot, "hosts", "android", "BitBotHost", "app", "build.gradle.kts"), "utf8");
        version = (gradle.match(/versionName\s*=\s*"([^"]+)"/) || [])[1] || "";
        versionCode = Number((gradle.match(/versionCode\s*=\s*(\d+)/) || [])[1] || 0);
      } catch (_) {}
    }
    const st = fs.statSync(apkPath);
    return { path: apkPath, channel: c.channel, version, version_code: versionCode, size: st.size, built_at: st.mtime.toISOString() };
  }
  return null;
}

/**
 * 这个包到底是谁签的。
 * 为什么必须查：Gradle 里 release 没配 keystore 时会**静默退回 debug 签名**，
 * 于是产物叫 app-universal-release.apk、却带着 Android Debug 证书 —— 页面若照
 * 目录名叫「release 签名包」，用户换正式包时才发现要卸载。这里用 apksigner
 * 读真证书；本机没有 apksigner 就如实说「没核对」，不猜。
 */
const apkSignCache = new Map();
function apksignerPath() {
  if (process.env.BITBOT_APKSIGNER && fs.existsSync(process.env.BITBOT_APKSIGNER)) {
    return process.env.BITBOT_APKSIGNER;
  }
  const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(os.homedir(), "Library", "Android", "sdk")].filter(Boolean);
  for (const root of roots) {
    const bt = path.join(root, "build-tools");
    try {
      const versions = fs.readdirSync(bt).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const v of versions) {
        const p = path.join(bt, v, "apksigner");
        if (fs.existsSync(p)) return p;
      }
    } catch (_) {}
  }
  return "";
}
function apkSigning(apk) {
  const key = apk.path + ":" + apk.size + ":" + apk.built_at;
  if (apkSignCache.has(key)) return apkSignCache.get(key);
  const bin = apksignerPath();
  let out = { signed: "unknown", signer_dn: "" };
  if (bin) {
    try {
      const r = require("child_process").spawnSync(bin, ["verify", "--print-certs", apk.path], {
        encoding: "utf8",
        timeout: 15000,
      });
      const text = String((r.stdout || "") + (r.stderr || ""));
      const dn = (text.match(/Signer #1 certificate DN:\s*(.+)/) || [])[1] || "";
      if (dn) out = { signed: /Android Debug/i.test(dn) ? "debug" : "release", signer_dn: dn.trim() };
    } catch (_) {
      out = { signed: "unknown", signer_dn: "" };
    }
  }
  apkSignCache.set(key, out);
  if (apkSignCache.size > 8) apkSignCache.delete(apkSignCache.keys().next().value);
  return out;
}

/** sha256 只在 mtime/size 变了才重算：安装页会被手机反复打开，别每次读完 11 MB。 */
const apkHashCache = new Map();
function apkSha256(apk) {
  const key = apk.path + ":" + apk.size + ":" + apk.built_at;
  if (apkHashCache.has(key)) return apkHashCache.get(key);
  const hash = crypto.createHash("sha256");
  const buf = fs.readFileSync(apk.path);
  hash.update(buf);
  const hex = hash.digest("hex");
  apkHashCache.set(key, hex);
  if (apkHashCache.size > 8) apkHashCache.delete(apkHashCache.keys().next().value);
  return hex;
}

/**
 * 手机安装页：只做三件事 —— 下载 APK、告诉用户下一步、给网页版兜底。
 * 不放二维码：App 码必须带一次性配对码，码只应出现在桌面那一侧。
 * 这一页不含任何凭证，公网可打开。
 */
function appPageHtml(apk) {
  const ver = apk && apk.version ? apk.version : "";
  const mb = apk ? (apk.size / 1048576).toFixed(1) + " MB" : "";
  const signing = apk ? apkSigning(apk) : { signed: "unknown", signer_dn: "" };
  const signedKind = signing.signed;
  const btnLabel = apk ? "下载 APK · " + ver + "（" + mb + "）" : "下载 APK（这台桌面还没构建）";
  const channelNote =
    signedKind === "release"
      ? "release 密钥签名，可覆盖安装后续同签名版本。"
      : signedKind === "debug"
        ? "这个包的签名是 Android Debug 密钥（构建时没配正式 keystore）：能装，但要允许未知来源；以后换正式签名包得先卸载这一个。"
        : "本机没有 apksigner，未能核对这个包的签名。把它当 debug 包对待：换正式签名包前先卸载。";
  const hostingNote = "安装包由这台桌面托管：桌面关掉、或公网隧道断开，这个链接就下载不了。要长期分发，请把 APK 放到静态托管（见 docs/design/desktop-target/desktop-release.md）。";
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<title>Bit Bot · 手机 App</title><style>" +
    ":root{color-scheme:light}body{margin:0;background:#fcfcfc;color:#1c1c1c;" +
    "font:15px/1.65 -apple-system,'PingFang SC',sans-serif;padding:32px 20px}" +
    "main{max-width:520px;margin:0 auto}h1{font-size:24px;margin:0 0 6px;letter-spacing:-.2px}" +
    ".brand{display:inline-block;width:10px;height:10px;border-radius:3px;background:#2f7dff;margin-left:7px;vertical-align:middle}" +
    ".sub{color:#6b6b6b;margin:0 0 26px}.card{background:#fff;border:1px solid #e5e5e5;" +
    "border-radius:18px;padding:20px;margin-bottom:14px}" +
    "a.btn{display:block;text-align:center;background:#1c1c1c;color:#fff;text-decoration:none;" +
    "font-weight:700;border-radius:999px;padding:13px;margin:14px 0 6px}" +
    "a.ghost{display:block;text-align:center;color:#1c1c1c;border:1px solid #dcdcdc;background:#fff;" +
    "text-decoration:none;border-radius:999px;padding:11px;margin-top:10px}" +
    "ol{margin:0;padding-left:20px}li{margin:8px 0}.note{color:#6b6b6b;font-size:13px}" +
    "</style></head><body><main><h1>Bit Bot 手机 App<span class=\"brand\"></span></h1>" +
    '<p class="sub">装一次，扫码连上这台桌面；手机不在同一个 Wi-Fi 也能指挥。</p>' +
    '<section class="card"><h2>下载安卓版</h2>' +
    '<a class="btn" href="/app.apk">' + btnLabel + '</a>' +
    '<p class="note">' + channelNote + '</p>' +
    '<p class="note">Android 8.0 以上。装不上先删掉浏览器里旧的安装包重新下载。</p>' +
    "</section><section class=\"card\"><h2>装好后怎么连</h2><ol>" +
    "<li>桌面打开「设置 → 电脑与权限 → 打开配对面板」。</li>" +
    "<li>点「生成配对码」，二维码会变成 App 码（带一次性配对码）。</li>" +
    "<li>手机 App 点「连接 Desktop → 扫桌面二维码连接」，扫那张码。</li>" +
    "<li>成功后桌面「已登记的设备」会出现这台手机，手机不在同一 Wi-Fi 也能发消息。</li>" +
    "</ol></section><section class=\"card\"><h2>不装 App 也能用</h2>" +
    '<p class="note">网页版只做对话指挥，不需要安装。</p>' +
    '<a class="ghost" href="/m">打开网页版指挥页</a></section>' +
    '<p class="note">这一页只提供安装包和步骤，不含配对码或访问令牌。</p>' +
    '<p class="note">' + hostingNote + '</p>' +
    "</main></body></html>"
  );
}


/**
 * 桌面工作区的只读快照：手机连上以后，第一屏要能看见这台桌面上真实存在的
 * Bot、群组和任务，而不是只给一个默认聊天框。
 *
 * 数据源只有 data/desktop/*.json —— 与桌面侧栏读的是同一批文件；这里不复制
 * 业务逻辑，只做「按 "<Bot 名> · DM" 找到它的 DM 会话并摘一句摘要」这一层投影。
 * 读坏了就诚实报 workspace_unreadable，不拿空数组假装「桌面上一片空白」。
 */
function readDesktopWorkspace(repoRoot) {
  const dir = path.join(repoRoot, "data", "desktop");
  const readJson = (name) => {
    const file = path.join(dir, name);
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      throw Object.assign(new Error(`desktop_${name}_unreadable`), { cause: err });
    }
  };
  const botsDoc = readJson("bots.json");
  const sessionsDoc = readJson("sessions.json");
  const roomsDoc = readJson("rooms.json");
  const tasksDoc = readJson("tasks.json");

  const bots = Array.isArray(botsDoc.bots) ? botsDoc.bots : [];
  const sessions = Array.isArray(sessionsDoc.sessions) ? sessionsDoc.sessions : [];
  const rooms = Array.isArray(roomsDoc.rooms) ? roomsDoc.rooms : [];
  const tasks = Array.isArray(tasksDoc.tasks) ? tasksDoc.tasks : [];
  const botNameById = new Map(bots.map((b) => [String(b.id || ""), String(b.name || b.id || "")]));

  const latestSessionByTitle = new Map();
  for (const row of sessions) {
    const title = String((row && row.title) || "");
    if (!title) continue;
    const prev = latestSessionByTitle.get(title);
    if (!prev || String(row.updated_at || "") > String(prev.updated_at || "")) {
      latestSessionByTitle.set(title, row);
    }
  }

  const lastText = (messages) => {
    const list = Array.isArray(messages) ? messages : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const m = list[i] || {};
      const text = String(m.text || m.content || "").trim();
      if (text) {
        return {
          text: text.slice(0, 240),
          role: String(m.role || m.kind || ""),
          at: String(m.at || ""),
          count: list.length,
        };
      }
    }
    return { text: "", role: "", at: "", count: list.length };
  };

  const botRows = bots
    .filter((b) => b && b.id && !b.hidden)
    .map((b) => {
      const names = [String(b.name || b.id), String(b.id)];
      const dm = names
        .map((n) => latestSessionByTitle.get(`${n} · DM`))
        .filter(Boolean)
        .sort((a, z) => String(z.updated_at || "").localeCompare(String(a.updated_at || "")))[0];
      const last = lastText(dm && dm.messages);
      return {
        id: String(b.id),
        name: String(b.name || b.id),
        job: String(b.job || "").slice(0, 90),
        description: String(b.description || "").slice(0, 280),
        pinned: Boolean(b.pinned),
        session_id: dm && dm.id ? String(dm.id) : "",
        session_title: dm && dm.title ? String(dm.title) : "",
        last_text: last.text,
        last_role: last.role,
        last_at: last.at,
        message_count: last.count,
      };
    })
    .sort((a, z) => Number(z.pinned) - Number(a.pinned) || a.name.localeCompare(z.name, "zh"));

  const roomRows = rooms
    .filter((r) => r && r.id)
    .map((r) => {
      const transcript = Array.isArray(r.transcript) ? r.transcript : [];
      const last = lastText(transcript);
      const members = Array.isArray(r.members) ? r.members : [];
      return {
        id: String(r.id),
        title: String(r.title || "未命名群组"),
        member_count: members.length,
        member_names: members.map((id) => botNameById.get(String(id)) || String(id)).slice(0, 12),
        /* 手机「换人」需要**指认到人**：`from_bot` 在 reassignRoomTask 里按 id 认。
           只给显示名，同名两个人就换错人 —— 所以 id 也一并给出（与桌面同一份名单）。 */
        member_ids: members.map((id) => String(id)).slice(0, 12),
        last_text: last.text,
        last_at: last.at,
        updated_at: String(r.updated_at || last.at || ""),
      };
    })
    .sort((a, z) => String(z.updated_at || "").localeCompare(String(a.updated_at || "")));

  const taskRows = tasks
    .filter((t) => t && t.id)
    .map((t) => ({
      id: String(t.id),
      room_id: String(t.room_id || ""),
      state: String(t.state || ""),
      task: String(t.task || ""),
      question: String(t.question || ""),
      updated_at: String(t.updated_at || t.created_at || ""),
    }))
    .sort((a, z) => String(z.updated_at || "").localeCompare(String(a.updated_at || "")));

  return {
    ok: true,
    generated_at: new Date().toISOString(),
    active_session_id: String(sessionsDoc.active_id || ""),
    counts: { bots: botRows.length, rooms: roomRows.length, tasks: taskRows.length, sessions: sessions.length },
    bots: botRows.slice(0, 200),
    rooms: roomRows.slice(0, 100),
    tasks: taskRows.slice(0, 100),
  };
}

function extractDingTalkText(payload) {
  if (!payload || typeof payload !== "object") return "";
  if (payload.text && payload.text.content != null) {
    return String(payload.text.content).trim();
  }
  if (payload.msgtype === "richText" && payload.content && payload.content.richText) {
    return payload.content.richText
      .map((x) => (x && x.text ? String(x.text) : ""))
      .filter(Boolean)
      .join(" ")
      .trim();
  }
  return "";
}

function extractFeishuText(payload) {
  if (!payload || typeof payload !== "object") return "";
  // Event v2: event.message.message_type + content JSON string
  const msg = payload.event && payload.event.message ? payload.event.message : null;
  if (msg) {
    if (msg.message_type === "text" && msg.content) {
      try {
        const c = typeof msg.content === "string" ? JSON.parse(msg.content) : msg.content;
        return String((c && c.text) || "").trim();
      } catch (_) {
        return String(msg.content).trim();
      }
    }
  }
  // Older challenge / flat
  if (payload.text && payload.text.content) return String(payload.text.content).trim();
  return "";
}

function extractWecomText(payload) {
  if (!payload || typeof payload !== "object") return "";
  // JSON mode (modern)
  if (payload.MsgType === "text" && payload.Content != null) {
    return String(payload.Content).trim();
  }
  if (payload.msgtype === "text" && payload.text && payload.text.content != null) {
    return String(payload.text.content).trim();
  }
  // XML already parsed externally — Content field
  if (payload.Content != null && (payload.MsgType === "text" || !payload.MsgType)) {
    return String(payload.Content).trim();
  }
  return "";
}

function postJson(urlStr, bodyObj, extraHeaders) {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      const body = JSON.stringify(bodyObj);
      const lib = u.protocol === "https:" ? https : http;
      const headers = Object.assign(
        {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
        extraHeaders && typeof extraHeaders === "object" ? extraHeaders : {},
      );
      const req = lib.request(
        {
          hostname: u.hostname,
          port: u.port || (u.protocol === "https:" ? 443 : 80),
          path: u.pathname + u.search,
          method: "POST",
          headers,
          timeout: 15000,
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => {
            resolve({
              ok: res.statusCode >= 200 && res.statusCode < 300,
              status: res.statusCode,
              body: data.slice(0, 1000),
            });
          });
        },
      );
      req.on("error", (err) => {
        resolve({ ok: false, error: String(err && err.message ? err.message : err) });
      });
      req.write(body);
      req.end();
    } catch (err) {
      resolve({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });
}

/** Prefer last assistant message from Host turn (never invent content). */
function assistantTextFromTurn(turnResult) {
  if (!turnResult || typeof turnResult !== "object") return "";
  if (Array.isArray(turnResult.messages)) {
    for (let i = turnResult.messages.length - 1; i >= 0; i--) {
      const m = turnResult.messages[i];
      if (m && m.role === "assistant" && m.text) {
        return String(m.text).slice(0, 1500);
      }
    }
  }
  if (turnResult.stdout) return String(turnResult.stdout).slice(0, 1500);
  return "";
}

async function maybeReplyCnChannel(channel, turnResult, meta) {
  if (!turnResult || !turnResult.ok) {
    return { attempted: false, ok: false, residual: "turn_not_ok" };
  }
  const text = assistantTextFromTurn(turnResult) || "Bit Bot 已收到";
  if (channel === "dingtalk") {
    const webhook =
      (meta && meta.sessionWebhook) ||
      String(process.env.BITBOT_DINGTALK_WEBHOOK || "").trim();
    if (process.env.BITBOT_DINGTALK_POST !== "1" || !webhook) {
      return {
        attempted: false,
        ok: false,
        residual: "dingtalk_draft — POST!=1 or missing webhook",
      };
    }
    const reply = await postJson(webhook, {
      msgtype: "text",
      text: { content: text },
    });
    return { attempted: true, ok: Boolean(reply && reply.ok), reply, pretend_live: false };
  }
  if (channel === "feishu") {
    const token = String(process.env.BITBOT_FEISHU_TOKEN || "").trim();
    const chatId =
      (meta && meta.chat_id) ||
      String(process.env.BITBOT_FEISHU_CHAT_ID || "").trim();
    if (process.env.BITBOT_FEISHU_POST !== "1" || !token || !chatId) {
      return {
        attempted: false,
        ok: false,
        residual: "feishu_draft — POST!=1 or missing token/chat_id",
      };
    }
    const base = (
      process.env.BITBOT_FEISHU_API_BASE ||
      "https://open.feishu.cn/open-apis"
    ).replace(/\/$/, "");
    const reply = await postJson(
      `${base}/im/v1/messages?receive_id_type=chat_id`,
      {
        receive_id: chatId,
        msg_type: "text",
        content: JSON.stringify({ text }),
      },
      { Authorization: `Bearer ${token}` },
    );
    return { attempted: true, ok: Boolean(reply && reply.ok), reply, pretend_live: false };
  }
  if (channel === "wecom") {
    const token = String(process.env.BITBOT_WECOM_TOKEN || "").trim();
    const to =
      (meta && (meta.from || meta.touser)) ||
      String(process.env.BITBOT_WECOM_TOUSER || "").trim();
    const agentId = String(process.env.BITBOT_WECOM_AGENT_ID || "").trim();
    if (process.env.BITBOT_WECOM_POST !== "1" || !token || !to) {
      return {
        attempted: false,
        ok: false,
        residual: "wecom_draft — POST!=1 or missing token/touser",
      };
    }
    const base = (
      process.env.BITBOT_WECOM_API_BASE ||
      "https://qyapi.weixin.qq.com/cgi-bin"
    ).replace(/\/$/, "");
    const payload = {
      msgtype: "text",
      agentid: agentId ? Number(agentId) || agentId : undefined,
      text: { content: text },
      touser: to,
    };
    const reply = await postJson(
      `${base}/message/send?access_token=${encodeURIComponent(token)}`,
      payload,
    );
    return { attempted: true, ok: Boolean(reply && reply.ok), reply, pretend_live: false };
  }
  return { attempted: false, ok: false, residual: "unknown_channel" };
}

/**
 * @param {{
 *   repoRoot?: string,
 *   port?: number,
 *   host?: string,
 *   onTurn?: (prompt: string, meta: object) => Promise<object>,
 * }} opts
 */
function createCnInboundServer(opts = {}) {
  const repoRoot = opts.repoRoot || defaultRepoRoot();
  // `port: 0` is a real request (ephemeral). `||` would collapse it to 18765.
  const port =
    opts.port != null && opts.port !== ""
      ? Number(opts.port)
      : Number(process.env.BITBOT_CN_INBOUND_PORT || 18765);
  const bind = p0.resolveInboundBind(opts, process.env);
  const host = bind.host;
  const turnAuth = p0.resolveTurnToken(repoRoot, process.env, opts);
  const turnToken = turnAuth.token;
  const maxBody = Number(
    opts.maxBodyBytes || process.env.BITBOT_INBOUND_MAX_BODY || p0.DEFAULT_MAX_BODY_BYTES,
  );

  /* A3-6：配对成功时把这台桌面的**中转四栏**交给手机 —— 这就是「跨网参数从哪来」的答案。
   *
   * 为什么由桌面下发、而不是让用户手填：中转地址/boxId/客户端凭证三样都不该由用户记；
   * 桌面本来就知道自己接在哪个中转上。手机在局域网里配一次对，之后离开这个 Wi-Fi 也能找回桌面。
   *
   * 三条约束（都对着门禁 PH-01..PH-05）：
   *  1. **没配就不出现** —— `relay` 是可选新增字段，老客户端与老门禁读到的回执一字不变；
   *  2. **四栏缺一整体不下发** —— 给一半比不给更坏：手机拿半套去连，报一个查不出来的错；
   *  3. **只放四栏** —— 不夹带 turn_token / relay-secret，跨网不复用配对令牌。
   *
   * `opts.relayHandoff` 一旦给出就以它为准（函数返回 null 或对象本身就是 null ⇒ 不下发），
   * 只有调用方根本没提这件事时才读环境变量。这样门禁能确定地扮演「没配 / 配齐 / 配半套」，
   * 不会被开发机上恰好存在的环境变量污染。 */
  function normalizeRelayHandoff(raw) {
    if (!raw || typeof raw !== "object") return null;
    const host = String(raw.host || "").trim();
    const port = Number(raw.port);
    const boxId = String(raw.boxId || raw.box_id || "").trim();
    const clientToken = String(raw.clientToken || raw.client_token || "").trim();
    if (!host) return null;
    // port 必须是真的端口：`Number("abc")` 是 NaN，`18766.5` 也不是端口。
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    if (!boxId || !clientToken) return null;
    return { host, port, box_id: boxId, client_token: clientToken };
  }

  function relayHandoffFromEnv() {
    return normalizeRelayHandoff({
      host: process.env.BITBOT_RELAY_HOST,
      port: process.env.BITBOT_RELAY_PORT,
      boxId: process.env.BITBOT_RELAY_BOX_ID,
      clientToken: process.env.BITBOT_RELAY_CLIENT_TOKEN,
    });
  }

  function currentRelayHandoff() {
    try {
      if (opts.relayHandoff !== undefined) {
        const raw =
          typeof opts.relayHandoff === "function" ? opts.relayHandoff() : opts.relayHandoff;
        return normalizeRelayHandoff(raw);
      }
      return relayHandoffFromEnv();
    } catch (_e) {
      // 下发失败不能拖垮配对：宁可这次不给中转参数，也要让局域网配对上。
      return null;
    }
  }

  /* 第 351 轮（手机点批准）：LOOP run 存在桌面数据根下（主进程传 DATA_ROOT；Box 是 boxRoot/data）。
     入站服务与桌面共用这一个数据根 —— 手机 /m 页看到的、决定的就是桌面上那几条 run。 */
  const loopDataRoot =
    String(opts.loopDataRoot || process.env.BITBOT_LOOP_DATA_ROOT || "") ||
    path.join(repoRoot, "data");

  const nonceStore = p0.createNonceStore();
  // B-4a:设备登记表。**只有公钥**。登记了设备 ⇒ 入站回合必须出示设备凭证
  // (ADR 0008 的共享 turn token 不再授予设备身份);没登记 ⇒ 沿用既有
  // turn token 合同,现有部署不受影响。
  const devicesPath =
    String(opts.devicesPath || process.env.BITBOT_DEVICES_PATH || "") ||
    path.join(repoRoot, "data", "host", "devices.json");
  // A2-2（W3）：登记表必须**热生效**。上一版这里只在启动时 loadDevices() 一次，
  // 于是「配对即登记」「桌面点吊销」都要重启桌面才成立 —— 而用户看到的是
  // 「手机上明明配对了，机器却说没这台设备」。
  //
  // 做法是**按请求惰性重载**，而不是 setInterval 轮询：
  //   · 门禁脚本里那些「起服务、跑断言、退出」的 Node 测试不会被一个活定时器拖住
  //     （要定时器也得 unref()，那是给门禁加不必要的寿命）；
  //   · 真正的代价只有一个 TTL 窗口：默认 2s，最大 30s 的验收线（WD-03/04）远远够；
  //   · 到期就重读整份表（登记表只有几行 JSON），**不**拿 mtime 当「没变就不用读」的依据 ——
  //     那版优化被实测否掉了，原因写在 deviceStoreNow 里。
  // 自己写盘的那条路（redeem 登记）必须**立刻**让缓存失效，否则刚登记完就发回合会 401。
  let deviceStore = deviceKeys.loadDevices(devicesPath);
  let deviceStoreMtime = statMtime(devicesPath);
  let deviceStoreCheckedAt = Date.now();
  const DEVICE_RELOAD_TTL_MS = Math.max(
    0,
    Number(process.env.BITBOT_DEVICES_RELOAD_TTL_MS || 2000),
  );
  /** 本轮登记/吊销之后强制重读（不等 TTL）。 */
  function invalidateDeviceStore() {
    deviceStoreCheckedAt = 0;
  }
  function deviceStoreNow() {
    const now = Date.now();
    if (now - deviceStoreCheckedAt < DEVICE_RELOAD_TTL_MS) return deviceStore;
    deviceStoreCheckedAt = now;
    // 「先比 mtime、变了才重读」是这一刀的第一版，它被实测否掉了：
    // 这块盘上两次写入落在同一个毫秒里（statSync 的 mtimeMs 一模一样，而文件大小从 26 变 124），
    // 于是 mtime 永远「没变」，WD-03 那条「加设备后 ≤30s 热生效」一直红。
    // 登记表就几行 JSON，稳态每 TTL 读一次不是负担；而漏掉一次吊销是安全问题。
    // 结论：**到期就重读**，不做「看起来没变」的优化 —— 优化不能把正确性押在时钟精度上。
    deviceStoreMtime = statMtime(devicesPath);
    deviceStore = deviceKeys.loadDevices(devicesPath);
    return deviceStore;
  }

  /**
   * 只认设备签名的只读门（/v1/workspace、/v1/session 用）。
   * 和 /v1/tasks 同口径：登记表非空时不回落共享 bearer —— 手机能看见的是
   * 这台桌面上的 Bot/群/任务，不是一条不需要配对就能读的公开接口。
   */
  function requireDeviceRead(req, res, rawBody) {
    const auth = deviceKeys.verifyDeviceTurn(deviceStoreNow(), req, rawBody, { nonceStore });
    if (auth.ok && auth.device_id) deviceKeys.touchDevice(devicesPath, auth.device_id);
    if (auth.ok) return auth;
    json(res, 401, {
      ok: false,
      error: auth.error || "unauthorized",
      ...(auth.error !== "unauthorized" ? { device_error: auth.error } : {}),
      error_description: describeDeviceAuthFailure(auth.error, req),
      next_step:
        auth.error === "missing_device_credential"
          ? "重新配对一次，让这台设备把公钥登记到机器上（之后请求要带设备签名）"
          : auth.error === "unknown_device"
            ? "这台设备不在这台机器的登记表里（可能被吊销或配到了另一台机器），请重新配对"
            : auth.error === "stale_timestamp"
              ? "设备与这台机器的时间差太大，请校准系统时间后重试"
              : auth.error === "nonce_reused"
                ? "这个请求号已经被用过，请重试一次（每次请求要换新 nonce）"
                : auth.error === "bad_signature"
                  ? "签名验不过：私钥与登记的公钥不是同一对，请重新配对"
                  : "请重新配对这台设备",
    });
    return null;
  }

  /**
   * A2-1：把 redeem 收到的公钥登进设备表。
   * 只存公钥；id 由公钥指纹派生（同 key 重复配对 → 同一个 id，幂等，不产生第二行）。
   * 写盘走既有的 deviceKeys.saveDevices —— 登记表 JSON 的形状一字不改。
   */
  function registerDeviceFromRedeem(input) {
    const pem = String((input && input.publicKeyPem) || "").trim();
    const kind = String((input && input.kind) || "mobile");
    if (!pem) return { ok: false, error: "no_device_public_key" };
    let der = null;
    try {
      const key = crypto.createPublicKey(pem);
      if (key.asymmetricKeyType !== "ed25519") {
        return { ok: false, error: "device_key_not_ed25519" };
      }
      der = key.export({ type: "spki", format: "der" });
    } catch (_) {
      return { ok: false, error: "bad_device_public_key" };
    }
    const fingerprint = crypto.createHash("sha256").update(der).digest("hex").slice(0, 12);
    const id = "dev-" + kind + "-" + fingerprint;
    let store;
    try {
      store = deviceKeys.loadDevices(devicesPath);
    } catch (_) {
      return { ok: false, error: "device_store_unreadable" };
    }
    const list = Array.isArray(store.devices) ? store.devices : [];
    const existing = list.find((d) => d && d.id === id);
    const record = {
      id,
      name: String((input && input.name) || id),
      kind,
      public_key_pem: pem,
      created_at: (existing && existing.created_at) || new Date().toISOString(),
      revoked_at: null,
    };
    if (existing) list[list.indexOf(existing)] = record;
    else list.push(record);
    try {
      deviceKeys.saveDevices(devicesPath, { version: store.version, devices: list });
    } catch (_) {
      return { ok: false, error: "device_store_unwritable" };
    }
    // 自己刚写的盘必须立刻可见：否则「配对成功 → 马上发回合」这条最短的路会 401。
    invalidateDeviceStore();
    return { ok: true, device: record };
  }

  // 跨端审批的队列住在 surface 里(pending-approvals.jsonl)。
  /* 【P1 批 4 · §3.2.3】surface **优先用调用方注入的那一份**。
     为什么要注入:desktop 的 surface 是 createProductSurface() 工厂造出来的,
     它的「在跑的任务表」(_taskScopes / _activeRoomScopes)是**工厂内的内存状态**
     —— 另建一个实例(旧写法)⇒ HTTP 侧刹停永远命中不到桌面那批在跑的任务
     (cancelRoomTask 只会回 no_running_task)。
     注入同一份实例 ⇒ HTTP 与 IPC 共用一张表 ⇒ 刹停真能停掉桌面在跑的那批。
     没注入时(例如 box_main.js 那条没有 Electron surface 的路径)仍回落
     createProductSurfaceRef —— 读面照旧可用,只是刹停不到内存里的那批。 */
  const surface = opts.surface || createProductSurfaceRef(repoRoot, path.join(repoRoot, "data"));
  const logDir = ensureDir(path.join(repoRoot, "data", "routines", "webhooks", "cn-inbound"));
  const pendingPath = path.join(
    repoRoot,
    "data",
    "routines",
    "webhooks",
    "pending-turns.jsonl",
  );

  // Pairing code manager (pairing-v1 spec). If caller provides one, use it;
  // otherwise create a default one. The desktop main.js creates a shared
  // instance so IPC and HTTP routes see the same codes.
  const pairingManager = opts.pairingManager || createPairingCodeManager();

  /* 渠道「扫码关联」：由桌面注入（同一实例要能被 IPC 签发、被这里的 HTTP 消费）。
   * 没注入时相关路由如实 404，不假装有这能力。 */
  const channelBind = opts.channelBind || null;

  // W2/A1-1: 跨端事件流（SSE）的可读句柄。优先用调用方注入的（活路径——
  // 桌面把双写库句柄传进来）；没注入时，仅当默认事件库文件已存在才懒加载它。
  // §5.4 规则4：开关没开时绝不在「加载期」require event_log（旧 Electron 运行时
  // 加载即抛）；这里延到命中路由、且文件确实存在那一刻才 require，并全程 try/catch，
  // 因此非 Node≥22.5 的运行时只会落到 503，不会拖垮整个模块链。
  const eventLog = opts.eventLog || null;
  /* 桌面会话库（可选）：给了就把远端回合**真正写进那条会话**。以前 /v1/turn
     只回执、不落库，于是手机发完、桌面侧栏里一个字都没有 —— 「同一场对话」
     只是口号。没有这个 store 的部署（门禁/纯网关）行为逐字节不变。 */
  const desktopSessions = opts.sessions || null;
  const onSessionAppended = typeof opts.onSessionAppended === "function" ? opts.onSessionAppended : null;
  /* 只认**已经存在**的桌面会话：手机本地 ad-hoc 的 `remote-web-*` 不是桌面上的
     那条对话，不该凭空在侧栏里造一条。 */
  function appendTurnToDesktopSession(sessionId, userText, turn) {
    if (!desktopSessions || !sessionId) return false;
    try {
      const list = desktopSessions.list() || {};
      const rows = Array.isArray(list.sessions) ? list.sessions : [];
      if (!rows.some((s) => s && String(s.id) === String(sessionId))) return false;
      const toStore = [{ role: "user", text: String(userText || "") }];
      for (const m of (turn && turn.messages) || []) {
        if (!m || m.role === "user") continue;
        const text = String(m.text || "").trim();
        if (!text) continue;
        toStore.push({ role: "assistant", text });
      }
      const res = desktopSessions.appendMessages(String(sessionId), toStore);
      if (!(res && res.ok)) return false;
      if (onSessionAppended) { try { onSessionAppended(String(sessionId)); } catch (_) {} }
      return true;
    } catch (_) {
      return false; // 落库失败不改这轮的结果：回执已经发了
    }
  }
  const eventsDbPath = opts.eventsDbPath
    ? path.resolve(opts.eventsDbPath)
    : path.join(repoRoot, "data", "events", "desktop-events.sqlite");
  let eventLogResolved = false;
  function resolveEventLog() {
    if (eventLog) return eventLog;
    if (eventLogResolved) return null;
    eventLogResolved = true;
    try {
      if (!fs.existsSync(eventsDbPath)) return null; // 没库 = 没事件，诚实 503
      const { openEventLog } = require("./event_log");
      return openEventLog({ file: eventsDbPath, actor: "cn-inbound-sse", busyTimeoutMs: 5000 });
    } catch (_) {
      return null; // node:sqlite 不可用或库打不开 → 路由层转 503，不崩进程
    }
  }

  const state = {
    listening: false,
    port,
    host,
    started_at: null,
    last_event: null,
    counts: { dingtalk: 0, feishu: 0, wecom: 0, other: 0 },
    pretend_cloud: false,
  };

  async function enqueueTurn(channel, text, meta) {
    const at = new Date().toISOString();
    const prompt = String(text || "").trim().slice(0, 2000);
    const row = {
      channel,
      turn_prompt: prompt,
      status: "pending",
      pretend_turn: false,
      meta: meta || {},
      at,
    };
    appendJsonl(pendingPath, row);
    const hookPath = path.join(
      logDir,
      `hook-${channel}-${Date.now().toString(36)}.json`,
    );
    fs.writeFileSync(hookPath, JSON.stringify(row, null, 2));

    let turnResult = null;
    if (typeof opts.onTurn === "function" && prompt) {
      try {
        turnResult = await opts.onTurn(prompt, { channel, ...meta });
      } catch (err) {
        turnResult = {
          ok: false,
          error: String(err && err.message ? err.message : err),
        };
      }
    } else if (prompt && process.env.BITBOT_INBOUND_ECHO !== "1") {
      // Product default: MoonBit + Host FFI (never tunnel-echo).
      try {
        if (!state._productOnTurn) {
          const { createProductOnTurn } = require("./cn_inbound_product_on_turn");
          state._productOnTurn = createProductOnTurn(repoRoot);
        }
        turnResult = await state._productOnTurn(prompt, { channel, ...meta });
      } catch (err) {
        turnResult = {
          ok: false,
          error: String(err && err.message ? err.message : err),
        };
      }
    }

    state.last_event = {
      channel,
      prompt_prefix: prompt.slice(0, 80),
      at,
      turn_ok: Boolean(turnResult && turnResult.ok),
    };
    return { row, hookPath, turnResult };
  }

  async function handleDingTalk(req, res, raw, payload) {
    // ADR 0008: signature is mandatory. Missing secret or a bad sign does not wake.
    const secret = String(
      (opts.dingtalkSecret != null ? opts.dingtalkSecret : process.env.BITBOT_DINGTALK_APP_SECRET) || "",
    ).trim();
    const verdict = p0.verifyDingTalkSignature(req, secret);
    if (!verdict.ok) {
      json(res, 401, {
        ok: false,
        error: verdict.error,
        errcode: 401,
        errmsg: verdict.error,
      });
      return;
    }
    state.counts.dingtalk += 1;
    const text = extractDingTalkText(payload);
    const enq = await enqueueTurn("dingtalk", text, {
      msgId: payload.msgId,
      senderNick: payload.senderNick,
      conversationId: payload.conversationId,
      sessionWebhook: payload.sessionWebhook,
    });
    // Live outbound reply when POST armed (sessionWebhook or BITBOT_DINGTALK_WEBHOOK).
    const reply = await maybeReplyCnChannel("dingtalk", enq.turnResult, {
      sessionWebhook: payload.sessionWebhook,
    });
    appendJsonl(path.join(logDir, "events.jsonl"), {
      channel: "dingtalk",
      text_prefix: text.slice(0, 120),
      enqueue: true,
      reply,
      pretend_live: false,
      at: new Date().toISOString(),
      raw_bytes: raw.length,
    });
    json(res, 200, { errcode: 0, errmsg: "ok" });
  }

  async function handleFeishu(req, res, raw, payload) {
    const secret = String(
      (opts.feishuSecret != null
        ? opts.feishuSecret
        : process.env.BITBOT_FEISHU_ENCRYPT_KEY || process.env.BITBOT_FEISHU_VERIFICATION_TOKEN) || "",
    ).trim();
    const verdict = p0.verifyFeishuSignature(req, raw, secret);
    if (!verdict.ok) {
      json(res, 401, { ok: false, error: verdict.error });
      return;
    }
    state.counts.feishu += 1;
    // URL verification challenge
    if (payload && payload.type === "url_verification" && payload.challenge) {
      json(res, 200, { challenge: payload.challenge });
      return;
    }
    if (payload && payload.challenge && !payload.event) {
      json(res, 200, { challenge: payload.challenge });
      return;
    }
    const text = extractFeishuText(payload);
    const chatId =
      (payload &&
        payload.event &&
        payload.event.message &&
        (payload.event.message.chat_id || payload.event.message.chatId)) ||
      null;
    const enq = await enqueueTurn("feishu", text, {
      event_type: payload && payload.header ? payload.header.event_type : null,
      message_id:
        payload && payload.event && payload.event.message
          ? payload.event.message.message_id
          : null,
      chat_id: chatId,
    });
    const reply = await maybeReplyCnChannel("feishu", enq.turnResult, {
      chat_id: chatId,
    });
    appendJsonl(path.join(logDir, "events.jsonl"), {
      channel: "feishu",
      text_prefix: text.slice(0, 120),
      reply,
      pretend_live: false,
      at: new Date().toISOString(),
      raw_bytes: raw.length,
    });
    json(res, 200, { code: 0, msg: "ok" });
  }

  async function handleWecom(req, res, raw, payload, urlObj) {
    const secret = String(
      (opts.wecomSecret != null
        ? opts.wecomSecret
        : process.env.BITBOT_WECOM_CALLBACK_TOKEN || process.env.BITBOT_WECOM_TOKEN) || "",
    ).trim();
    const verdict = p0.verifyWecomSignature(req, urlObj, secret, raw);
    if (!verdict.ok) {
      json(res, 401, { ok: false, error: verdict.error, errcode: 401 });
      return;
    }
    state.counts.wecom += 1;
    // GET verify: echostr only after the signature matches.
    if (req.method === "GET") {
      const echo = urlObj.searchParams.get("echostr") || "";
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(echo);
      return;
    }
    const text = extractWecomText(payload || {});
    const from = payload && (payload.FromUserName || payload.touser);
    const enq = await enqueueTurn("wecom", text, {
      msgId: payload && (payload.MsgId || payload.msgid),
      from,
    });
    const reply = await maybeReplyCnChannel("wecom", enq.turnResult, {
      from,
      touser: from,
    });
    appendJsonl(path.join(logDir, "events.jsonl"), {
      channel: "wecom",
      text_prefix: text.slice(0, 120),
      reply,
      pretend_live: false,
      at: new Date().toISOString(),
      raw_bytes: raw.length,
    });
    // WeCom expects empty success or XML; JSON ok for modern apps
    json(res, 200, { errcode: 0, errmsg: "ok" });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const p = urlObj.pathname.replace(/\/+$/, "") || "/";
      let raw;
      try {
        raw = await p0.readBodyLimited(req, maxBody);
      } catch (err) {
        if (err && (err.status === 413 || err.error === "payload_too_large")) {
          json(res, 413, { ok: false, error: "payload_too_large" });
          return;
        }
        throw err;
      }
      let payload = null;
      /* 手机端「关联机器人」页是一个无脚本 <form>，提交上来是 urlencoded。
         这里必须单开一支：走下面的 JSON 分支会 parse 失败，页面就永远报错。
         formPost 只是用来决定回执形态（HTML 页 vs JSON），不影响鉴权。 */
      let formPost = false;
      const ct = String(req.headers["content-type"] || "");
      if (raw.length && ct.includes("application/x-www-form-urlencoded")) {
        formPost = true;
        try {
          const sp = new URLSearchParams(raw.toString("utf8"));
          payload = {};
          for (const [k, v] of sp) payload[k] = v;
        } catch (_) {
          payload = null;
        }
      } else if (raw.length && ct.includes("json")) {
        try {
          payload = JSON.parse(raw.toString("utf8"));
        } catch (_) {
          payload = null;
        }
      } else if (raw.length) {
        try {
          payload = JSON.parse(raw.toString("utf8"));
        } catch (_) {
          // Minimal XML Content extract for WeCom plaintext
          const s = raw.toString("utf8");
          const m = s.match(/<Content><!\[CDATA\[([\s\S]*?)\]\]><\/Content>/) ||
            s.match(/<Content>([\s\S]*?)<\/Content>/);
          const t = s.match(/<MsgType><!\[CDATA\[([\s\S]*?)\]\]><\/MsgType>/) ||
            s.match(/<MsgType>([\s\S]*?)<\/MsgType>/);
          if (m) {
            payload = {
              Content: m[1],
              MsgType: t ? t[1] : "text",
            };
          }
        }
      }

      if (p === "/health" || p === "/cn/health" || p === "/v1/status") {
        // 登记表非空 ⇒ /v1/turn 只认设备签名（ADR 0008 + B-4a）。浏览器控制台手里只有口令，
        // 这时它会「健康检查通过、一发言就 401」。把这件事放进 /health，
        // 让页面能如实显示，而不是顶着「已连桌面」然后每次都失败。
        let deviceCount = 0;
        try {
          deviceCount = (deviceStoreNow().devices || []).filter((d) => d && !d.revoked_at).length;
        } catch (_) { deviceCount = 0; }
        json(res, 200, {
          ok: true,
          service: "bitbot-cn-inbound",
          listening: state.listening,
          counts: state.counts,
          turn_api: true,
          pretend_cloud: false,
          device_count: deviceCount,
          requires_device_credential: deviceCount > 0,
        });
        return;
      }

      // ===== 跨端审批(B-6)================================================
      // 这台机器(常开的 Box)上待批准的请求,让**另一台已登记设备**来看和决定。
      // 鉴权与 /v1/turn 同一套设备密钥(B-4a)—— 账号 = 设备密钥,没有别的身份。
      //
      // 语义要点:决定写进的是**这台机器**的队列和规则,所以在手机上点「总是允许」
      // 等于授权这台机器以后做这类事。这是重决策,回执要说清楚。
      if (p === "/v1/approvals" || p.startsWith("/v1/approvals/")) {
        const auth = deviceKeys.verifyDeviceTurn(deviceStoreNow(), req, raw, { nonceStore });
        // A2-5：设备密钥鉴权成功 → 落「最近活跃」。失败/legacy token 路径不碰。
        if (auth.ok && auth.device_id) deviceKeys.touchDevice(devicesPath, auth.device_id);
        if (!auth.ok) {
          json(res, 401, {
            ok: false,
            error: auth.error || "unauthorized",
            ...(auth.error_description ? { error_description: auth.error_description } : {}),
            ...(auth.next_step ? { next_step: auth.next_step } : {}),
            ...(auth.device_error ? { device_error: auth.device_error } : {}),
          });
          return;
        }
        if (!surface) {
          json(res, 503, { ok: false, error: "approval_queue_unavailable" });
          return;
        }
        // GET /v1/approvals → 待批准的清单
        if (p === "/v1/approvals" && req.method === "GET") {
          let pending = [];
          try {
            pending = surface.pendingApprovals() || [];
          } catch (e) {
            json(res, 500, { ok: false, error: "approval_queue_unreadable" });
            return;
          }
          const rows = pending.map((e) => ({
            id: String(e.id || ""),
            kind: String(e.kind || ""),
            // 命令里可能带收件人/正文 —— 只给前 240 字,够人判断是什么。
            command: String(e.command || "").slice(0, 240),
            source: String(e.source || ""),
            requested_at: String(e.requested_at || ""),
            expires_at: String(e.expires_at || ""),
            status: String(e.status || "pending"),
          }));
          json(res, 200, {
            ok: true,
            device_id: auth.device_id,
            count: rows.length,
            pending: rows,
            note: "这些是这台机器上等着人批的操作。批准写进的是这台机器。",
          });
          return;
        }
        // POST /v1/approvals/<id>/decide → 决定
        const decideMatch = p.match(/^\/v1\/approvals\/([^/]+)\/decide$/);
        if (decideMatch && req.method === "POST") {
          const id = decodeURIComponent(decideMatch[1] || "");
          const decision = String(
            (payload && (payload.decision || payload.decision_kind)) || "",
          ).trim();
          // 注意别把局部变量叫 res —— 那会盖掉 HTTP 响应对象。
          let decisionResult = null;
          // scope:"wide" ⇒ 「总是允许」按**类**放行(kind:*)。
          // 不带 scope ⇒ 走**作用域**规则(kind:<作用域>),窄得多。
          const wantScope =
            payload && payload.scope ? String(payload.scope).trim().toLowerCase() : "";
          try {
            decisionResult = surface.approvalDecide(
              id,
              decision,
              undefined,
              wantScope === "wide" ? { scope: "wide" } : undefined,
            );
          } catch (e) {
            json(res, 500, { ok: false, error: "approval_decide_failed" });
            return;
          }
          if (!decisionResult || decisionResult.ok !== true) {
            json(res, 409, {
              ok: false,
              error: (decisionResult && decisionResult.error) || "approval_decide_failed",
              id,
              decision,
            });
            return;
          }
          appendJsonl(path.join(logDir, "events.jsonl"), {
            channel: "v1_approvals",
            device_id: auth.device_id,
            approval_id: id,
            decision,
            kind: decisionResult.kind,
            at: new Date().toISOString(),
          });
          json(res, 200, {
            ok: true,
            id,
            decision,
            kind: decisionResult.kind || "",
            // "always" 会写一条 allow 规则 —— 这是**授权这台机器**以后做这类事。
            persisted_pattern: decisionResult.persisted_pattern || "",
            // scoped = 窄规则(kind:<作用域>) / kind = 一类放行(kind:*) / 空 = 没写规则
            persisted_scope: decisionResult.persisted_scope || "",
            device_id: auth.device_id,
            note:
              decision === "always"
                ? decisionResult.persisted_pattern
                  ? "已记下规则:" +
                    decisionResult.persisted_pattern +
                    " —— 这台机器以后做**这一件**事不再逐次问你。" +
                    (decisionResult.persisted_scope === "kind"
                      ? "(按类放行:这一类以后都不问)"
                      : "")
                  : "这次批了,但没写长期规则(算不出安全的作用域)——下次照常再问。"
                : decision === "deny"
                  ? "已拒绝。什么也没执行。"
                  : "已批准这一次。",
          });
          return;
        }
        json(res, 404, { ok: false, error: "approval_route_not_found" });
      }

      // ===== LOOP 流程审批（第 351 轮 · 345b 手机点批准）===================
      // 桌面上有 LOOP 停在 human gate 时，手机上也能看、也能批（批准 / 打回 / 从某步重跑）。
      // 三条口径与 /v1/approvals 一致：
      //   ① 鉴权**只认设备签名**（不回落共享 bearer）—— 决定写进的是这台机器上真跑的流程；
      //   ② 业务只有一份：hosts/shared/loop/inbox_service.js（桌面 IPC / 运行时方法 / 手机走同一个函数）；
      //   ③ 不编：没有要决定的就是 count:0 / gates:[]；子流程停门口时出的**是子流程那张卡**
      //      （上层等子流程的 run 不算审批卡），批完自动把上层接回来（resumed 里如实回）。
      if (p === "/v1/loop/inbox" || p === "/v1/loop/inbox/answer") {
        const auth = deviceKeys.verifyDeviceTurn(deviceStoreNow(), req, raw, { nonceStore });
        if (auth.ok && auth.device_id) deviceKeys.touchDevice(devicesPath, auth.device_id);
        if (!auth.ok) {
          json(res, 401, {
            ok: false,
            error: auth.error || "unauthorized",
            ...(auth.error_description ? { error_description: auth.error_description } : {}),
            ...(auth.next_step ? { next_step: auth.next_step } : {}),
            ...(auth.device_error ? { device_error: auth.device_error } : {}),
          });
          return;
        }
        const inbox = require("./loop/inbox_service");
        if (p === "/v1/loop/inbox") {
          if (req.method !== "GET") {
            json(res, 405, { ok: false, error: "method_not_allowed", allow: "GET" });
            return;
          }
          let rep;
          try {
            rep = inbox.listInbox({ dataRoot: loopDataRoot, limit: 20 });
          } catch (_e) {
            json(res, 500, { ok: false, error: "loop_inbox_unreadable" });
            return;
          }
          const all = Array.isArray(rep && rep.items) ? rep.items : [];
          const gates = all.filter((x) => x && x.kind === "gate").map(loopGateRow);
          json(res, 200, {
            ok: true,
            device_id: auth.device_id,
            count: gates.length,
            gates,
            counts: (rep && rep.counts) || { gate: gates.length, run_failed: 0, goal_blocked: 0, total: gates.length },
            at: String((rep && rep.at) || ""),
            note: "这些是这台机器上停着等你决定的流程。批了就在这台机器上接着跑。",
          });
          return;
        }
        if (req.method !== "POST") {
          json(res, 405, { ok: false, error: "method_not_allowed", allow: "POST" });
          return;
        }
        const b = payload && typeof payload === "object" ? payload : {};
        const runId = String(b.runId || "").trim();
        const action = String(b.action || "").trim();
        if (!runId) {
          json(res, 400, { ok: false, error: "runId_required" });
          return;
        }
        if (action !== "approve" && action !== "send_back" && action !== "rerun_from") {
          json(res, 400, { ok: false, error: "bad_action", hint: "只支持 approve / send_back / rerun_from" });
          return;
        }
        let r;
        try {
          r = await inbox.answerGate({
            dataRoot: loopDataRoot,
            runId,
            action,
            goto: b.goto ? String(b.goto) : undefined,
            node: b.node ? String(b.node) : undefined,
            note: b.note ? String(b.note).slice(0, 120) : undefined,
          });
        } catch (_e) {
          json(res, 500, { ok: false, error: "loop_answer_failed" });
          return;
        }
        if (!r || r.ok !== true) {
          const code = String((r && r.error) || "loop_answer_failed");
          json(res, loopAnswerStatus(code), {
            ok: false,
            error: code,
            ...(r && r.hint ? { hint: String(r.hint) } : {}),
            ...(r && r.childRunId ? { childRunId: String(r.childRunId) } : {}),
            ...(r && r.status ? { status: String(r.status) } : {}),
          });
          return;
        }
        const nextGates = ((r.decisions && r.decisions.items) || []).filter((x) => x && x.kind === "gate").map(loopGateRow);
        appendJsonl(path.join(logDir, "events.jsonl"), {
          channel: "v1_loop_inbox",
          device_id: auth.device_id,
          run_id: runId,
          action,
          status: String(r.status || ""),
          at: new Date().toISOString(),
        });
        json(res, 200, {
          ok: true,
          runId,
          action,
          device_id: auth.device_id,
          status: String(r.status || ""),
          /* 子流程批完把上层接回来时：一层层续跑的结果（runId / loopId / status）。空数组 = 没有上层 */
          resumed: Array.isArray(r.resumed) ? r.resumed.map((x) => ({ runId: String((x && x.runId) || ""), loopId: String((x && x.loopId) || ""), status: String((x && x.status) || "") })) : [],
          count: nextGates.length,
          gates: nextGates,
          counts: (r.decisions && r.decisions.counts) || {},
        });
        return;
      }

      // ===== 跨端「看任务」（P1 批 3）=====================================
      // 手机上第一次能看见「这台机器上正在跑哪些任务、哪件要我拍板」。
      //
      // 三条不许越过的线：
      //   ① 鉴权**只认设备签名**（与 /v1/approvals 同构），不回落共享 bearer ——
      //      指挥那台机器上的团队，权限比发一轮对话重（方案 §3.2.1 / §3.3）。
      //   ② **不是新数据源**：Task 实体只有 data/desktop/tasks.json 一份，
      //      转录只有 data/desktop/rooms.json 一份，聚合只有 hosts/shared/task_view.js 一份。
      //      这里读的是 surface（跟桌面 IPC 读的是同一批文件），算的是同一个函数。
      //   ③ **不编**：没有任务就是 count:0 / tasks:[]，不塞一条占位的。
      if (p === "/v1/tasks") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: "method_not_allowed", allow: "GET" });
          return;
        }
        const auth = deviceKeys.verifyDeviceTurn(deviceStoreNow(), req, raw, { nonceStore });
        if (auth.ok && auth.device_id) deviceKeys.touchDevice(devicesPath, auth.device_id);
        if (!auth.ok) {
          // A2-4 同一口径：error 一字不改（既有合同），真原因与下一步放新增字段。
          json(res, 401, {
            ok: false,
            error: auth.error || "unauthorized",
            ...(auth.error !== "unauthorized"
              ? { device_error: auth.error }
              : {}),
            error_description: describeDeviceAuthFailure(auth.error, req),
            next_step:
              auth.error === "missing_device_credential"
                ? "重新配对一次，让这台设备把公钥登记到机器上（之后请求要带设备签名）"
                : auth.error === "unknown_device"
                  ? "这台设备不在这台机器的登记表里（可能被吊销或配到了另一台机器），请重新配对"
                  : auth.error === "stale_timestamp"
                    ? "设备与这台机器的时间差太大，请校准系统时间后重试"
                    : auth.error === "nonce_reused"
                      ? "这个请求号已经被用过，请重试一次（每次请求要换新 nonce）"
                      : auth.error === "bad_signature"
                        ? "签名验不过：私钥与登记的公钥不是同一对，请重新配对"
                        : "请重新配对这台设备",
          });
          return;
        }
        if (!surface) {
          json(res, 503, { ok: false, error: "task_view_unavailable" });
          return;
        }
        // 群面：与桌面 IPC 的 bitbot:rooms:list 走**同一条**读法
        // （surface.roomsStoreStatus）⇒ 两边看到的是同一批房、同样的转录。
        let rooms = [];
        try {
          const st = surface.roomsStoreStatus();
          if (!st || st.ok !== true) {
            json(res, 500, { ok: false, error: (st && st.error) || "rooms_store_unreadable" });
            return;
          }
          const doc = st.rooms || {};
          rooms = Array.isArray(doc.rooms) ? doc.rooms : [];
        } catch (e) {
          json(res, 500, { ok: false, error: "rooms_store_unreadable" });
          return;
        }
        // Task 实体：与桌面 IPC 的 bitbot:tasks:list 走**同一条**读法
        // （surface.listTasks）⇒ 两边看到的是同一批 Task 记录。
        let records = [];
        try {
          records = surface.listTasks() || [];
        } catch (_) {
          records = [];
        }
        const updatedById = {};
        for (const rec of records) {
          if (rec && rec.id) updatedById[String(rec.id)] = String(rec.updated_at || "");
        }
        // 聚合：**唯一一份**（task_view.aggregate）—— 与桌面渲染层同一个函数。
        const tasks = taskView.aggregate(rooms, records);
        const items = tasks.map((t) =>
          taskView.toTaskListItem(t, { updated_at: updatedById[String(t.task_sig || "")] || "" }),
        );
        json(res, 200, {
          ok: true,
          device_id: auth.device_id,
          count: items.length,
          tasks: items,
        });
        return;
      }

      // ===== 手机端「工作区」=========================================
      // 手机连上之后不是只能对默认 Bot 说话。这里把桌面上真实存在的
      // Bot / 群组 / 任务一次性交给 App，点哪个 Bot 就用哪个会话发回合。
      if (p === "/v1/workspace") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: "method_not_allowed", allow: "GET" });
          return;
        }
        const auth = requireDeviceRead(req, res, raw);
        if (!auth) return;
        try {
          const snapshot = readDesktopWorkspace(repoRoot);
          json(res, 200, { ...snapshot, device_id: auth.device_id });
        } catch (e) {
          json(res, 503, {
            ok: false,
            error: "workspace_unreadable",
            message: String((e && e.message) || e),
          });
        }
        return;
      }

      // 给「桌面上还没有 DM 的 Bot」建一条同名会话。手机点它时不伪造一个
      // mobile- 会话，而是让桌面侧栏真的多出一条「<Bot 名> · DM」。
      if (p === "/v1/session/create" && req.method === "POST") {
        const auth = requireDeviceRead(req, res, raw);
        if (!auth) return;
        const botId = String((payload && (payload.bot_id || payload.botId)) || "").trim();
        if (!botId) {
          json(res, 400, { ok: false, error: "missing bot_id" });
          return;
        }
        if (!surface || typeof surface.sessionCreate !== "function") {
          json(res, 503, { ok: false, error: "session_create_unavailable" });
          return;
        }
        try {
          const botsDoc = JSON.parse(
            fs.readFileSync(path.join(repoRoot, "data", "desktop", "bots.json"), "utf8"),
          );
          const bot = (Array.isArray(botsDoc.bots) ? botsDoc.bots : []).find(
            (b) => b && String(b.id) === botId,
          );
          if (!bot) {
            json(res, 404, { ok: false, error: "bot_not_found" });
            return;
          }
          const title = `${String(bot.name || bot.id)} · DM`;
          const got = surface.sessionCreate(title);
          if (!got || got.ok !== true || !got.session) {
            json(res, 500, {
              ok: false,
              error: (got && got.error) || "session_create_failed",
            });
            return;
          }
          json(res, 200, {
            ok: true,
            id: String(got.session.id),
            title: String(got.session.title || title),
            device_id: auth.device_id,
          });
        } catch (e) {
          json(res, 500, {
            ok: false,
            error: "session_create_failed",
            message: String((e && e.message) || e),
          });
        }
        return;
      }

      // 读某个桌面会话的正文（只读）。手机点一个 Bot 后先看它最近说过什么，
      // 再决定要不要在这条会话里继续 —— 不再只显示手机本地那份聊天记录。
      if (p === "/v1/session") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: "method_not_allowed", allow: "GET" });
          return;
        }
        const auth = requireDeviceRead(req, res, raw);
        if (!auth) return;
        const id = String(urlObj.searchParams.get("id") || "").trim();
        if (!id) {
          json(res, 400, { ok: false, error: "missing id" });
          return;
        }
        try {
          /* 会话面只有一个持有者（hosts/desktop/sessions.js）。这里以前直接
             readFileSync(data/desktop/sessions.json) —— 在 EVENT_ONLY 下那张文件
             是**永不更新的陈旧副本**，手机看到的是几分钟前、甚至几小时前的对话。
             ⇒ 走 surface.sessionGet（与桌面侧栏同一份 store、同一套折叠）。 */
          const got = surface && typeof surface.sessionGet === "function" ? surface.sessionGet(id) : null;
          const row = got && got.ok ? got.session : null;
          if (!row || String(row.id) !== id) {
            json(res, 404, { ok: false, error: "session_not_found" });
            return;
          }
          const messages = (Array.isArray(row.messages) ? row.messages : [])
            .filter((m) => m && String(m.text || m.content || "").trim())
            .slice(-200)
            .map((m) => ({
              id: String(m.id || ""),
              role: String(m.role || m.kind || ""),
              text: String(m.text || m.content || ""),
              at: String(m.at || ""),
            }));
          json(res, 200, {
            ok: true,
            id: String(row.id),
            title: String(row.title || ""),
            updated_at: String(row.updated_at || ""),
            messages,
          });
        } catch (e) {
          json(res, 500, { ok: false, error: "session_read_failed", message: String(e && e.message || e) });
        }
        return;
      }

      /* ── 产物：手机看得见成稿（只读） ─────────────────────────────────
       * Bot 在桌面说「已写到 …」，手机上此前是死句。这里给两条只读路：
       *   GET /v1/artifacts          → 最近 40 份（id/标题/类型/时间/字数）
       *   GET /v1/artifact?id=…      → 正文（上限 120k 字符）
       * 安全口径：**不接受任意路径**。列表给的是数据面里的 artifact_id，
       * 详情只按 id 在索引里找 —— 外面拿不到 「../」这种口子，
       * 也读不到 data/artifacts 之外的东西。 */
      if (p === "/v1/artifacts" || p === "/v1/artifact") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: "method_not_allowed", allow: "GET" });
          return;
        }
        const auth = requireDeviceRead(req, res, raw);
        if (!auth) return;
        const artRoot = path.join(repoRoot, "data", "artifacts");
        const readIndex = () => {
          const out = [];
          let dirs = [];
          try {
            dirs = fs.readdirSync(artRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
          } catch (_) {
            return out;
          }
          for (const dir of dirs) {
            let files = [];
            try {
              files = fs.readdirSync(path.join(artRoot, dir.name)).filter((f) => f.endsWith(".json"));
            } catch (_) {
              continue;
            }
            for (const f of files) {
              if (!/^[A-Za-z0-9._-]+\.json$/.test(f)) continue;
              try {
                const doc = JSON.parse(fs.readFileSync(path.join(artRoot, dir.name, f), "utf8"));
                const versions = Array.isArray(doc.versions) ? doc.versions : [];
                const cur = versions[Number(doc.current_version || versions.length) - 1] || versions[versions.length - 1] || {};
                const text = typeof cur.text === "string"
                  ? cur.text
                  : typeof cur.content === "string" ? cur.content : "";
                out.push({
                  id: String(doc.artifact_id || f.replace(/\.json$/, "")),
                  title: String(doc.title || f.replace(/\.json$/, "")),
                  type: String(doc.type || "text/markdown"),
                  at: String(doc.updated_at || cur.at || doc.created_at || ""),
                  owner: String(doc.owner_bot || ""),
                  room_id: String(doc.room_id || ""),
                  chars: text.length,
                  text,
                });
              } catch (_) {
                /* 单份坏文件不该让整页空掉 */
              }
            }
          }
          out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
          return out;
        };
        if (p === "/v1/artifacts") {
          /* 群名：手机上「群 id」对人没用，能翻成名字就翻 */
          /* 群面同样只有一个持有者：直接读 rooms.json 在 EVENT_ONLY 下拿到的是
             陈旧副本（新建的群根本不在里面 ⇒ 手机产物列表全是空群名）。 */
          let roomName = {};
          try {
            const roomsDoc = surface && typeof surface.loadRooms === "function" ? surface.loadRooms() : null;
            const list = roomsDoc && Array.isArray(roomsDoc.rooms) ? roomsDoc.rooms : [];
            roomName = Object.fromEntries(list.map((r) => [String(r.id || ""), String(r.title || "")]));
          } catch (_) {
            roomName = {};
          }
          const rows = readIndex().slice(0, 40).map((a) => ({
            id: a.id, title: a.title, type: a.type, at: a.at, owner: a.owner, room_id: a.room_id, chars: a.chars,
            room_title: roomName[a.room_id] || "",
          }));
          json(res, 200, { ok: true, count: rows.length, artifacts: rows });
          return;
        }
        const wantId = String(urlObj.searchParams.get("id") || "").trim();
        if (!wantId || !/^[A-Za-z0-9._-]{1,160}$/.test(wantId)) {
          json(res, 400, { ok: false, error: "bad_artifact_id" });
          return;
        }
        const row = readIndex().find((a) => a.id === wantId);
        if (!row) {
          json(res, 404, { ok: false, error: "artifact_not_found" });
          return;
        }
        /* 产物正文前面那段 `--- artifact: report … ---` 是给机器看的头，
           手机上读起来像一堆键值垃圾；展示前剥掉，原文不动。 */
        let body = row.text;
        if (body.startsWith("---")) {
          const end = body.indexOf("\n---", 3);
          if (end > 0) body = body.slice(end + 4).replace(/^\s*\n/, "");
        }
        const CAP = 120000;
        const clipped = body.length > CAP;
        json(res, 200, {
          ok: true,
          id: row.id,
          title: row.title,
          type: row.type,
          at: row.at,
          owner: row.owner,
          chars: row.chars,
          clipped,
          text: clipped ? body.slice(0, CAP) + "\n\n…（正文过长，手机上只展开前 12 万字符）" : body,
        });
        return;
      }

      // 读某个桌面群组的正文（只读）。手机工作区里能看见 5 个群，但此前
      // 点不动任何一条 —— 这里给群资料 + 转录，至少让「群」不是一排死行。
      // 群发言仍走桌面那套 orchestrate（要团队预算/扇出），手机这版不伪造发送。
      if (p === "/v1/room") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: "method_not_allowed", allow: "GET" });
          return;
        }
        const auth = requireDeviceRead(req, res, raw);
        if (!auth) return;
        const id = String(urlObj.searchParams.get("id") || "").trim();
        if (!id) {
          json(res, 400, { ok: false, error: "missing id" });
          return;
        }
        try {
          const roomsDoc = surface && typeof surface.loadRooms === "function" ? surface.loadRooms() : null;
          const botsDoc = JSON.parse(
            fs.readFileSync(path.join(repoRoot, "data", "desktop", "bots.json"), "utf8"),
          );
          const rooms = roomsDoc && Array.isArray(roomsDoc.rooms) ? roomsDoc.rooms : [];
          const row = rooms.find((r) => r && String(r.id) === id);
          if (!row) {
            json(res, 404, { ok: false, error: "room_not_found" });
            return;
          }
          const bots = Array.isArray(botsDoc.bots) ? botsDoc.bots : [];
          const nameById = new Map(bots.map((b) => [String(b.id || ""), String(b.name || b.id || "")]));
          const members = (Array.isArray(row.members) ? row.members : []).slice(0, 12).map((mid) => ({
            id: String(mid),
            name: String(nameById.get(String(mid)) || mid),
          }));
          const messages = (Array.isArray(row.transcript) ? row.transcript : [])
            .filter((m) => m && String(m.text || m.question || m.error || "").trim())
            .slice(-200)
            .map((m) => {
              const kind = String(m.kind || m.role || "");
              const role = kind === "user" ? "user" : kind === "bot_reply" ? "assistant" : "system";
              const author =
                String(m.name || "").trim() ||
                (role === "user" ? "你" : role === "system" ? "系统" : nameById.get(String(m.speaker || "")) || String(m.speaker || ""));
              return {
                id: String(m.message_id || ""),
                kind,
                role,
                author,
                text: String(m.text || m.question || m.error || ""),
                at: String(m.at || ""),
              };
            });
          json(res, 200, {
            ok: true,
            id: String(row.id),
            title: String(row.title || "未命名群组"),
            members,
            messages,
          });
        } catch (e) {
          json(res, 500, { ok: false, error: "room_read_failed", message: String(e && e.message || e) });
        }
        return;
      }

      // 手机往群里交一句话：走桌面同一个 orchestrate 入口（不在这里另写扇出），
      // 立刻 202 返回，正文由群转录异步长出来。手机端轮询 /v1/room 看结果。
      if (p === "/v1/room/send") {
        if (req.method !== "POST") {
          json(res, 405, { ok: false, error: "method_not_allowed", allow: "POST" });
          return;
        }
        const auth = deviceKeys.verifyDeviceTurn(deviceStoreNow(), req, raw, { nonceStore });
        if (auth.ok && auth.device_id) deviceKeys.touchDevice(devicesPath, auth.device_id);
        if (!auth.ok) {
          json(res, 401, {
            ok: false,
            error: auth.error || "unauthorized",
            ...(auth.error !== "unauthorized" ? { device_error: auth.error } : {}),
            error_description: describeDeviceAuthFailure(auth.error, req),
            next_step:
              auth.error === "missing_device_credential"
                ? "重新配对一次，让这台设备把公钥登记到机器上"
                : auth.error === "stale_timestamp"
                  ? "设备与这台机器的时间差太大，请校准系统时间后重试"
                  : "请重新配对这台设备",
          });
          return;
        }
        if (!surface || typeof surface.orchestrateRoom !== "function") {
          json(res, 503, { ok: false, error: "room_send_unavailable" });
          return;
        }
        const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
        const roomId = String(body.room_id || "").trim();
        const text = String(body.text || "").trim();
        if (!roomId) {
          json(res, 400, { ok: false, error: "room_id_required" });
          return;
        }
        if (!text) {
          json(res, 400, { ok: false, error: "text_required" });
          return;
        }
        try {
          const roomsDoc = surface && typeof surface.loadRooms === "function" ? surface.loadRooms() : null;
          const room = ((roomsDoc && Array.isArray(roomsDoc.rooms) ? roomsDoc.rooms : []) || []).find(
            (r) => r && String(r.id) === roomId,
          );
          if (!room) {
            json(res, 404, { ok: false, error: "room_not_found" });
            return;
          }
          const messageId = "mobile-" + Date.now().toString(36) + "-" + crypto.randomBytes(4).toString("hex");
          const running = surface.orchestrateRoom({
            room: roomId,
            task: text,
            message_id: messageId,
          });
          // 群编排可能跑几分钟；HTTP 只负责「已接下」，正文靠群转录回读。
          if (running && typeof running.catch === "function") {
            running.catch((e) => {
              console.warn("[cn-inbound] room orchestrate failed:", e && e.message ? e.message : e);
            });
          }
          json(res, 202, {
            ok: true,
            accepted: true,
            room_id: roomId,
            message_id: messageId,
            device_id: auth.device_id,
          });
        } catch (e) {
          json(res, 500, {
            ok: false,
            error: "room_send_failed",
            message: String((e && e.message) || e),
          });
        }
        return;
      }

      // ===== 手机端「指挥」（P1 批 4）=====================================
      // 插话 / 改向 / 刹停 / 换人 —— 走**桌面那同一个 surface 实例**（§3.2.3 (a)），
      // 调**桌面那四个函数**（§1.3）：语义一个字不改，只是把 IPC 换成 HTTP。
      //
      // 五条不许越过的线（方案 §3.2.1 / §3.3）：
      //   ① 鉴权**只认设备签名**（与 /v1/approvals、/v1/tasks 同构），**不回落共享 bearer**
      //      —— 指挥那台机器上的团队，权限比发一轮对话重；
      //   ② `task_sig` 形状是 `<room_id>|<message_id>`（带 `|`）⇒ 路径段必须
      //      encodeURIComponent（寻址契约在 hosts/shared/task_view.js，**不许另抄一份正则**）；
      //   ③ 错误码**一律如实回**产品已有的码，**不编**；
      //   ④ 写操作全部落**可审计**的转录行（task_state/steered|replanned|cancelled|reassigned），
      //      不静默；
      //   ⑤ **不是新数据源**：Task 实体只有数据根里那**一份**，转录也只有那**一份**
      //      （各自一个文件，桌面主进程与入站服务读的是同一批）。
      {
        const cmdRoute = taskView.matchTaskSigRoute(p);
        if (cmdRoute) {
          if (req.method !== "POST") {
            json(res, 405, { ok: false, error: "method_not_allowed", allow: "POST" });
            return;
          }
          const auth = deviceKeys.verifyDeviceTurn(deviceStoreNow(), req, raw, { nonceStore });
          if (auth.ok && auth.device_id) deviceKeys.touchDevice(devicesPath, auth.device_id);
          if (!auth.ok) {
            // A2-4 同一口径：错误码一字不改，真原因与下一步放新增字段（不裸返回 code）。
            json(res, 401, {
              ok: false,
              error: auth.error || "unauthorized",
              ...(auth.error !== "unauthorized" ? { device_error: auth.error } : {}),
              error_description: describeDeviceAuthFailure(auth.error, req),
              next_step:
                auth.error === "missing_device_credential"
                  ? "重新配对一次，让这台设备把公钥登记到机器上（之后请求要带设备签名）"
                  : auth.error === "unknown_device"
                    ? "这台设备不在这台机器的登记表里（可能被吊销或配到了另一台机器），请重新配对"
                    : auth.error === "stale_timestamp"
                      ? "设备与这台机器的时间差太大，请校准系统时间后重试"
                      : auth.error === "nonce_reused"
                        ? "这个请求号已经被用过，请重试一次（每次请求要换新 nonce）"
                        : auth.error === "bad_signature"
                          ? "签名验不过：私钥与登记的公钥不是同一对，请重新配对"
                          : "请重新配对这台设备",
            });
            return;
          }
          if (!surface) {
            json(res, 503, { ok: false, error: "task_command_unavailable" });
            return;
          }
          const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
          const sig = String(cmdRoute.sig || "").trim();
          const action = String(cmdRoute.action || "");
          const roomId = String(body.room_id || "").trim();

          /* 参数校验：错误码与**桌面那四个函数自己的校验顺序一致**
             (product_surface.js 的 steerRoomTask / replanRoomTask /
              reassignRoomTask / cancelRoomTask)—— 同一份输入，两边同一个码。 */
          if (!sig) {
            json(res, 400, { ok: false, error: "task_sig_required", action });
            return;
          }
          if (!roomId) {
            // 四个动作都要落可审计的转录行（§3.3）⇒ 没有群号就写不了 ⇒ 如实说缺。
            json(res, 400, { ok: false, error: "room_id_required", action });
            return;
          }

          let out = null;
          try {
            if (action === "steer") {
              const text = String(body.text || "").trim();
              if (!text) {
                json(res, 400, { ok: false, error: "text_required", action });
                return;
              }
              // 桌面 IPC:bitbot:rooms:task:steer → surface.steerRoomTask(...)
              out = surface.steerRoomTask(sig, roomId, text);
            } else if (action === "replan") {
              const task = String(body.task || "").trim();
              if (!task) {
                json(res, 400, { ok: false, error: "task_required", action });
                return;
              }
              // 桌面 IPC:bitbot:rooms:task:replan → surface.replanRoomTask(...)
              out = surface.replanRoomTask(sig, roomId, task);
            } else if (action === "cancel") {
              const reason = String(body.reason || "user_stop").trim() || "user_stop";
              // 桌面 IPC:bitbot:rooms:task:cancel → surface.cancelRoomTask(...)
              out = surface.cancelRoomTask(sig, reason);
            } else if (action === "swap") {
              const fromBot = String(body.from_bot || "").trim();
              const toBot = String(body.to_bot || "").trim();
              if (!fromBot) {
                json(res, 400, { ok: false, error: "from_bot_required", action });
                return;
              }
              if (!toBot) {
                json(res, 400, { ok: false, error: "to_bot_required", action });
                return;
              }
              // 桌面 IPC:bitbot:rooms:task:reassign → surface.reassignRoomTask(...)
              out = surface.reassignRoomTask(sig, roomId, fromBot, toBot);
            } else {
              json(res, 404, { ok: false, error: "task_command_not_found" });
              return;
            }
          } catch (e) {
            json(res, 500, { ok: false, error: "task_command_failed", action });
            return;
          }

          if (!out || out.ok !== true) {
            // 业务失败：如实回产品自己的码 + 对应的 HTTP 状态（参数缺失 400 /
            // 找不到 404 / 业务失败 409），**不假装**。
            const code = (out && out.error) || "task_command_failed";
            json(res, taskCommandStatus(code), {
              ok: false,
              error: code,
              action,
              task_sig: sig,
              room_id: roomId,
            });
            return;
          }

          /* 成功：回执按 §3.2.1 的形状（ok / device_id / …），并把产品自己的
             诚实边界原样带出去（插话是「下一棒看得见」、换人是「下一棒生效」）。 */
          const reply = {
            ok: true,
            device_id: auth.device_id,
            action,
            task_sig: sig,
            room_id: roomId,
          };
          if (action === "steer") {
            reply.scope = out.scope || "";
            reply.current_turn_sees = out.current_turn_sees === true;
          } else if (action === "replan") {
            reply.task = String(out.task || "");
            reply.message_id = String(out.message_id || "");
            /* 【§3.2.4】改向的「立刻重跑」—— 桌面侧是 IPC handler 里
               fire-and-forget 调 surface.orchestrateRoom({force:true})
               (hosts/desktop/main.js 的 bitbot:rooms:task:replan)。
               HTTP 侧**必须复刻这一步**，而且必须走**同一个 surface 实例**：
               否则手机点了「改向」，转录里多了一条 replanned，但**没有人重跑**
               —— 界面会说谎。 */
            try {
              Promise.resolve(
                surface.orchestrateRoom({
                  room: roomId,
                  task: out.task,
                  message_id: out.message_id,
                  force: true,
                }),
              ).catch(() => { /* 重跑失败会自己落转录，这里不重复报 */ });
            } catch (_) { /* 同上 */ }
            reply.restarted = true;
          } else if (action === "cancel") {
            reply.cancelled = Number(out.cancelled || 0);
            /* 桌面 IPC 在停掉之后会补一条 task_state/cancelled 转录行
               (main.js 的 bitbot:rooms:task:cancel)—— HTTP 侧同样补：
               没有这一行，Task 实体的状态不会变，指挥台上的这张卡**还停在「在跑」**。 */
            try {
              surface.appendRoomTranscript(roomId, {
                kind: "task_state", room_id: roomId, task_sig: sig,
                state: "cancelled", reason: String(body.reason || "user_stop").trim() || "user_stop",
                at: new Date().toISOString(),
              });
            } catch (_) { /* 落盘失败不该让「已经停了」变成「没停」 */ }
          } else if (action === "swap") {
            reply.from_bot = String(out.from_bot || "");
            reply.to_bot = String(out.to_bot || "");
            reply.to_bot_name = String(out.to_bot_name || "");
            reply.scope = out.scope || "";
          }
          json(res, 200, reply);
          return;
        }
      }
      // 手机安装页 + APK：公网可打开，不含凭证；APK 只从本仓的构建产物读，
      // 没构建过就诚实 404，不拿一个旧包糊弄。
      if (p === "/app" || p === "/app/") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: "method_not_allowed" });
          return;
        }
        htmlApp(res, 200, appPageHtml(resolveApk(repoRoot)));
        return;
      }
      /* 安装包清单：给「这台桌面现在挂出来的是哪个包」一个可核对的事实。
         不含凭证，和 /app 一样公开；sha256 用来核对下载有没有被中间层换包。 */
      if (p === "/app/update.json") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: "method_not_allowed", allow: "GET" });
          return;
        }
        const apk = resolveApk(repoRoot);
        if (!apk) {
          json(res, 404, { ok: false, error: "android_apk_not_built" });
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(
          JSON.stringify({
            ok: true,
            platform: "android",
            channel: apk.channel,
            signed: apkSigning(apk).signed,
            signer_dn: apkSigning(apk).signer_dn,
            version: apk.version,
            version_code: apk.version_code,
            size: apk.size,
            sha256: apkSha256(apk),
            built_at: apk.built_at,
            url: "/app.apk",
            hosted_by: "desktop",
            note:
              apkSigning(apk).signed === "release"
                ? "release 密钥签名，可覆盖安装同签名的新版本。"
                : apkSigning(apk).signed === "debug"
                  ? "签名是 Android Debug 密钥；换正式签名包前必须先卸载。"
                  : "本机没有 apksigner，签名未核对；换正式签名包前先卸载。",
          }),
        );
        return;
      }
      if (p === "/app.apk") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: "method_not_allowed" });
          return;
        }
        const apk = resolveApk(repoRoot);
        if (!apk) {
          json(res, 404, { ok: false, error: "android_apk_not_built" });
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/vnd.android.package-archive",
          "Content-Length": apk.size,
          "Content-Disposition":
            'attachment; filename="BitBot-' + (apk.version || "apk") + '-' + apk.channel + '.apk"',
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        fs.createReadStream(apk.path).pipe(res);
        return;
      }
      // 手机浏览器远程指挥页。页面本身不含凭证；token 从 URL fragment 读一次，
      // 真正的鉴权仍由下面的 /v1/turn 做（这一页不新增任何执行入口）。
      if ((p === "/m" || p === "/m/" || p === "/remote") && (req.method === "GET" || req.method === "HEAD")) {
        htmlApp(res, 200, renderMobileConsole({ hostName: os.hostname() }));
        return;
      }
      // 配对落地页（只读）：桌面「复制配对链接」复制出去的就是这一页。
      // GET / 与 GET /pair 同页 —— 用户常常只粘得到裸地址，别让他撞 404。
      if (
        (p === "/pair" || p === "/pair/" || p === "/") &&
        (req.method === "GET" || req.method === "HEAD")
      ) {
        const ps = pairingManager.status();
        const isLanOpen = bind.lan === true || host === "0.0.0.0";
        const actualPort = state.port || port;
        let lanRows = [];
        if (isLanOpen) {
          try {
            const ifacesFn =
              typeof opts.networkInterfaces === "function" ? opts.networkInterfaces : () => os.networkInterfaces() || {};
            lanRows = rankLanIPv4(ifacesFn());
          } catch (_) {
            /* 读不到网卡 ≠ 没有网卡：页面照出，列表留空，由 stateLine 说「没读到本机 IPv4」。 */
            lanRows = [];
          }
        }
        html(
          res,
          200,
          pairPageHtml({
            name: os.hostname(),
            port: actualPort,
            lanOpen: isLanOpen,
            lan: lanRows,
            codeActive: Boolean(ps.code_active),
          }),
        );
        return;
      }

      /* ── 扫码关联机器人：手机扫码打开的那一页 + 表单提交 ──────────────
       * 「扫码」在这里的真实含义是**把填凭据这件事搬到手机上**，不是
       * 去厂商那边换授权（钉钉/飞书/企微 没有这种公开能力）。
       * 安全口径：token 一次性 + 5 分钟 + 单渠道；页面无脚本、无第三方资源；
       * 密码类输入不回填；日志不记 token 也不记提交值。 */
      if (p === "/bind" && (req.method === "GET" || req.method === "HEAD")) {
        if (!channelBind) {
          html(res, 404, bindResultHtml({ ok: false, host: os.hostname(), message: "这台桌面没开渠道关联。" }));
          return;
        }
        const tok = String(urlObj.searchParams.get("t") || "");
        const chId = String(urlObj.searchParams.get("ch") || "");
        const pk = channelBind.peek(tok, chId);
        if (!pk.ok) {
          html(res, 410, bindResultHtml({ ok: false, host: os.hostname(), message: bindErrorCopy(pk.error) }));
          return;
        }
        html(
          res,
          200,
          bindPageHtml({
            host: os.hostname(),
            token: tok,
            channel: pk.channel,
            channel_name: pk.name,
            fields: pk.fields,
            ttl_left_ms: pk.ttl_left_ms,
          }),
        );
        return;
      }

      if (p === "/v1/bind/claim" && req.method === "POST") {
        if (!channelBind) {
          json(res, 404, { ok: false, error: "bind_unavailable" });
          return;
        }
        const body = payload && typeof payload === "object" ? payload : {};
        const tok = String(body.t || "");
        const chId = String(body.ch || "");
        const values = {};
        for (const k of Object.keys(body)) {
          if (k !== "t" && k !== "ch") values[k] = body[k];
        }
        const r = await channelBind.claim(tok, { channel: chId, values });
        if (formPost) {
          const hostname = os.hostname();
          if (r.ok) {
            html(
              res,
              200,
              bindResultHtml({
                ok: true,
                host: hostname,
                channel_name: r.name,
                message: "凭据已存进这台桌面的本地配置（" + (r.saved_keys || []).length + " 项）。",
              }),
            );
            return;
          }
          if (r.error === "bind_field_invalid") {
            /* 校验失败不消费 token：改一栏再提交，不该被判过期。 */
            const pk = channelBind.peek(tok, chId);
            if (pk.ok) {
              html(
                res,
                400,
                bindPageHtml({
                  host: hostname,
                  token: tok,
                  channel: pk.channel,
                  channel_name: pk.name,
                  fields: pk.fields,
                  ttl_left_ms: pk.ttl_left_ms,
                  problems: r.problems,
                  values,
                }),
              );
              return;
            }
          }
          html(
            res,
            400,
            bindResultHtml({ ok: false, host: hostname, message: bindErrorCopy(r.error) }),
          );
          return;
        }
        json(res, r.ok ? 200 : 400, r);
        return;
      }

      // Pairing-v1: discover (no auth, no token leakage).
      if (p === "/v1/pair/discover" && req.method === "GET") {
        const ps = pairingManager.status();
        json(res, 200, {
          ok: true,
          service: "bitbot-desktop",
          name: os.hostname(),
          version: 1,
          port: state.port || port,
          pairing: {
            code_active: Boolean(ps.code_active),
            expires_in_ms: ps.code_active ? Number(ps.expires_in_ms) || 0 : 0,
          },
        });
        return;
      }

      // Pairing-v1: redeem (no bearer, but requires valid 6-digit code).
      if (p === "/v1/pair/redeem" && req.method === "POST") {
        // LAN must be open for redeem to succeed (409 if not).
        const isLanOpen = bind.lan === true || host === "0.0.0.0";
        if (!isLanOpen) {
          json(res, 409, { ok: false, error: "pairing_not_open" });
          return;
        }
        // Parse body.
        if (!payload || typeof payload !== "object") {
          json(res, 400, { ok: false, error: "bad_request" });
          return;
        }
        const code = String(payload.code || "").trim();
        const deviceName = String(payload.device_name || "").trim();
        const machineKind = String(payload.machine_kind || "").trim();
        if (!code) {
          json(res, 400, { ok: false, error: "bad_request" });
          return;
        }
        // "mobile" = 浏览器控制台（/m）按设备身份配对：它同样只交公钥、私钥留浏览器，
        // 之后每发一个回合都带 x-bitbot-* 签名。和 android/ios 走同一张登记表、
        // 同一套验签，不为浏览器单开口令后门。
        // （kind 用 mobile 而不是 web：机器身份/花名册按 kind 归一，web 会掉进 desktop。）
        if (machineKind !== "android" && machineKind !== "ios" && machineKind !== "mobile") {
          json(res, 400, { ok: false, error: "bad_request" });
          return;
        }
        const redeemResult = pairingManager.redeem(code);
        if (!redeemResult.ok) {
          json(res, 400, { ok: false, error: redeemResult.error });
          return;
        }
        // A2-1（W3 / 账号=设备）：配对码换来的不只是「一把共享令牌」，还应把**这台设备**登记上。
        // 只收公钥（私钥永远不出设备），id 由公钥指纹派生 —— 不是客户端自己填的，
        // 否则任何一台 LAN 设备都能声称自己是 phone-desktop-x（身份来自凭证这件事就白做了）。
        // 可选字段：不带 device_public_key 的老客户端行为一字不变（继续只发 turn_token）。
        const devicePublicKey = String(payload.device_public_key || "").trim();
        let deviceReg = null;
        if (devicePublicKey) {
          const reg = registerDeviceFromRedeem({
            publicKeyPem: devicePublicKey,
            kind: machineKind,
            name: deviceName || machineKind + " 设备",
          });
          if (!reg.ok) {
            // 坏公钥 = 配对这件事**没做成**，整体拒（400），不发 bearer。
            // 第一版这里是 200 + device.registered:false + 一个 reason 字段，看着更「兼容」，
            // 实际是把失败推后：设备以为自己配对成功了，拿着 bearer 走进
            // 「登记表非空 ⇒ 只认设备签名」那颗地雷，用户看到的是配好了却什么都干不了。
            // 既然设备明确表达了要当一台设备（带了公钥），失败就必须当场说清楚。
            json(res, 400, {
              ok: false,
              error: reg.error || "bad_device_public_key",
              ...describeRedeemDeviceKeyFailure(reg.error),
            });
            return;
          }
          deviceReg = reg.device;
        }
        // Success: return the existing 64-char turn token + base_url.
        // Use lan_candidates ranking (192.168 > 10/8 > 172.16/12, docker0/virtual last,
        // 169.254 bottom) instead of raw os.networkInterfaces() enumeration order.
        const actualPort = state.port || port;
        const localHost = host === "0.0.0.0" ? "127.0.0.1" : host;
        // 公网域名优先：手机扫码/在蜂窝下配对时，回执必须给它能走到的地址。
        const publicBase = requestBaseUrl(req);
        let baseUrl = publicBase || `http://${localHost}:${actualPort}`;
        let baseScope = publicBase ? "public" : "loopback";
        if (!publicBase) {
          try {
            const ifacesFn = typeof opts.networkInterfaces === "function" ? opts.networkInterfaces : () => os.networkInterfaces() || {};
            const ranked = rankLanIPv4(ifacesFn());
            if (ranked.length) {
              baseUrl = `http://${ranked[0].ip}:${actualPort}`;
              baseScope = ranked[0].scope || classifyScope(ranked[0].ip);
            }
          } catch (_) { /* fallback to loopback */ }
        }
        // 地雷（A2-4）：登记表一旦非空，入站就**只认设备凭证**（:854 那条口径）。
        // 这时候还发一把 bearer 给没登记成功的设备，等于让用户走进一个
        // 「配对了但下不了单、连自己下的单也看不见」的洞 —— 回执必须把这件事说在前面。
        const registryNonEmpty = (deviceStoreNow().devices || []).length > 0;
        const requiresDevice = registryNonEmpty && !deviceReg;
        const redeemBody = {
          ok: true,
          turn_token: turnToken,
          base_url: baseUrl,
          base_url_scope: baseScope,
          expires_in_ms: 0,
          // 以下全是**可选新增字段**，既有形状一字未动（ADR 0008 的 bearer 合同照旧）。
          device: deviceReg
            ? { registered: true, id: deviceReg.id, kind: deviceReg.kind, name: deviceReg.name }
            : { registered: false, reason: "no_device_public_key" },
          requires_device_credential: requiresDevice,
        };
        // A3-6：中转四栏只在**配齐**时出现（PH-01/PH-02/PH-04），且只在成功回执里（PH-05）。
        const handoff = currentRelayHandoff();
        if (handoff) redeemBody.relay = handoff;
        // 浏览器控制台（/m）用 omit_turn_token 换登记：它只做设备签名，不该让
        // 共享 bearer 落进网页里 —— /pair 页那句「别让令牌落到浏览器」在这里同样成立。
        // 手机 App 不带这个字段，回执形状一字不变。
        if (payload.omit_turn_token === true) redeemBody.turn_token = "";
        json(res, 200, redeemBody);
        return;
      }

      // Shared-brain turn API for iOS/Android product shells (LAN pair to Desktop).
      // POST /v1/turn { "text": "...", "machine_kind": "android"|"ios", "session_id": "..." }
      if (p === "/v1/turn" || p === "/turn") {
        if (req.method !== "POST") {
          json(res, 405, { ok: false, error: "POST required" });
          return;
        }
        // ADR 0008: no Authorization and no valid signature → 401, no wake.
        // B-4a:登记了设备就走设备凭证(带机器身份);没登记才回落共享 turn token。
        const store = deviceStoreNow();
        const hasDevices = (store.devices || []).length > 0;
        const auth = hasDevices
          ? deviceKeys.verifyDeviceTurn(store, req, raw, { nonceStore })
          : p0.verifyTurnAuth(req, raw, turnToken, nonceStore);
        // A2-5：设备密钥鉴权成功 → 落「最近活跃」（legacy token 路径无 device_id，跳过）。
        if (auth.ok && auth.via === "device_key" && auth.device_id) deviceKeys.touchDevice(devicesPath, auth.device_id);
        // A2-4：把这颗地雷说人话。
        // 登记表一非空，这台机器就**只认设备凭证**（B-4a 的口径，代码本身是对的）；
        // 坏的是回执：老客户端手里只有 bearer，它收到的是一串它读不懂的码，
        // 于是用户看到「配对成功了但什么都做不了」。error 字段一字不改（既有合同），
        // 只加 error_description / next_step —— 让手机与桌面能直接把它显示给用户。
        // 注意：既有 `error` 的映射（下面那段三元）一字不改 —— 那是别的门与客户端在分支的字段。
        // 真原因放在**新增字段**里：device_error / error_description / next_step。
        if (!auth.ok && hasDevices) {
          auth.device_error = auth.error || "unauthorized";
          auth.error_description = describeDeviceAuthFailure(auth.error, req);
          auth.next_step =
            auth.error === "missing_device_credential"
              ? "重新配对一次，让这台设备把公钥登记到机器上（之后请求要带设备签名）"
              : auth.error === "unknown_device"
                ? "这台设备不在这台机器的登记表里（可能被吊销或配到了另一台机器），请重新配对"
                : auth.error === "stale_timestamp"
                  ? "设备与这台机器的时间差太大，请校准系统时间后重试"
                  : auth.error === "nonce_reused"
                    ? "这个请求号已经被用过，请重试一次（每次请求要换新 nonce）"
                    : auth.error === "bad_signature"
                      ? "签名验不过：私钥与登记的公钥不是同一对，请重新配对"
                      : "请重新配对这台设备";
        }
        if (!auth.ok) {
          const error =
            auth.error === "invalid_token" ||
            auth.error === "bad_signature" ||
            auth.error === "missing_signature" ||
            auth.error === "stale_timestamp" ||
            auth.error === "nonce_reused" ||
            auth.error === "turn_token_unconfigured"
              ? auth.error
              : "unauthorized";
          json(res, 401, {
            ok: false,
            error,
            // A2-4：既有 error 的映射一字不改，真原因与下一步放新增字段里。
            ...(auth.device_error && auth.device_error !== error
              ? { device_error: auth.device_error }
              : {}),
            ...(auth.error_description ? { error_description: auth.error_description } : {}),
            ...(auth.next_step ? { next_step: auth.next_step } : {}),
          });
          return;
        }
        const text =
          (payload && (payload.text || payload.message || payload.prompt)) ||
          raw.toString("utf8").trim();
        // 机器身份来自**凭证**,不是 payload —— payload 说自己是桌面也没用。
        const machineKind =
          (auth && auth.kind) ||
          (payload && (payload.machine_kind || payload.machineKind)) ||
          "mobile";
        const sessionId =
          (payload && (payload.session_id || payload.sessionId)) ||
          `mobile-${machineKind}`;
        if (!String(text || "").trim()) {
          json(res, 400, { ok: false, error: "empty text" });
          return;
        }
        state.counts.other += 1;
        // 过了鉴权的回合 = 这台设备真实存在的证据（内核的 seed 花名册不知道这事）。
        // 401 走不到这里，所以扫端口的人点不亮花名册。
        try {
          const { seedMachineId } = require("./cn_inbound_product_on_turn");
          require("./machine_presence").recordMachinePresence(repoRoot, {
            machineId: seedMachineId(machineKind),
            machineKind,
            source: "v1_turn",
          });
        } catch {
          /* 记账失败不改变这次回合的结果 */
        }
        const enq = await enqueueTurn(machineKind, String(text), {
          session_id: sessionId,
          // 手机选的是桌面上的哪个 Bot：身份仍由设备凭证决定，bot_id 只是
          // 「这一轮用谁的会话/人格」，不是可自报的机器身份。
          bot_id: String((payload && (payload.bot_id || payload.botId)) || "").trim(),
          source: "v1_turn",
          machine_kind: machineKind,
          // B-2 + B-4a: 机器身份来自凭证(设备 id),不是 payload。
          device_id: (auth && auth.device_id) || "",
        });
        const turn = enq.turnResult || { ok: false, error: "no onTurn handler" };
        /* 回合成功才落库：失败那一轮在桌面上也只是错误卡，不该静默写进历史。 */
        if (turn && turn.ok) appendTurnToDesktopSession(sessionId, String(text), turn);
        appendJsonl(path.join(logDir, "events.jsonl"), {
          channel: "v1_turn",
          machine_kind: machineKind,
          text_prefix: String(text).slice(0, 120),
          turn_ok: Boolean(turn && turn.ok),
          at: new Date().toISOString(),
        });
        json(res, 200, {
          ok: Boolean(turn && turn.ok),
          machine_kind: machineKind,
          // B-4a:回执带上设备身份(来自凭证)。
          device_id: (auth && auth.device_id) || "",
          session_id: sessionId,
          messages: (turn && turn.messages) || [],
          host_results: (turn && turn.host_results) || [],
          stdout: (turn && turn.stdout) || "",
          error: (turn && turn.error) || null,
          pretend_turn: false,
          brain: "shared_desktop_host",
        });
        return;
      }
      if (p.startsWith("/dingtalk") || p === "/robot/callback") {
        await handleDingTalk(req, res, raw, payload || {});
        return;
      }
      if (p.startsWith("/feishu") || p.startsWith("/lark")) {
        await handleFeishu(req, res, raw, payload || {});
        return;
      }
      if (p.startsWith("/wecom") || p.startsWith("/wework")) {
        await handleWecom(req, res, raw, payload || {}, urlObj);
        return;
      }
      // ===== W2 / A1-1: 跨端事件流（SSE，只读）================================
      // 手机/网页订阅这台机器的事件（本地事件库），看得见「现在在干什么」。
      // 鉴权**与 /v1/turn 完全同构**（同一段 hasDevices ? 设备签名 : 共享 bearer）：
      //   配对回给手机的是共享 bearer turn_token（/v1/pair/redeem），手机手里没有
      //   设备私钥；这里只认设备签名的话，真机一连就 401，而两条 Node 门全绿也看不见
      //   （report.md §8.62 的 RP-02 红原文）。同构意味着**不弱于 /v1/turn**：
      //   /v1/turn 拒绝的凭证，这里一样拒绝；登记表非空时 bearer 在两边一起失效（W3/A2-4）。
      // 内容不落云：这里只把本机已落库的事件往外推（后续经 W4 中转也只转发密文）。
      // 没有可读事件库 ⇒ 诚实 503 event_log_unavailable，绝不假装空流通过。
      if (p === "/v1/events") {
        if (req.method !== "GET") {
          json(res, 405, { ok: false, error: "method_not_allowed", allow: "GET" });
          return;
        }
        const store = deviceStoreNow();
        const hasDevices = (store.devices || []).length > 0;
        const auth = hasDevices
          ? deviceKeys.verifyDeviceTurn(store, req, raw, { nonceStore })
          : p0.verifyTurnAuth(req, raw, turnToken, nonceStore);
        // A2-5：设备密钥鉴权成功 → 落「最近活跃」（legacy token 路径无 device_id，跳过）。
        if (auth.ok && auth.via === "device_key" && auth.device_id) deviceKeys.touchDevice(devicesPath, auth.device_id);
        // A2-4：把这颗地雷说人话。
        // 登记表一非空，这台机器就**只认设备凭证**（B-4a 的口径，代码本身是对的）；
        // 坏的是回执：老客户端手里只有 bearer，它收到的是一串它读不懂的码，
        // 于是用户看到「配对成功了但什么都做不了」。error 字段一字不改（既有合同），
        // 只加 error_description / next_step —— 让手机与桌面能直接把它显示给用户。
        // 注意：既有 `error` 的映射（下面那段三元）一字不改 —— 那是别的门与客户端在分支的字段。
        // 真原因放在**新增字段**里：device_error / error_description / next_step。
        if (!auth.ok && hasDevices) {
          auth.device_error = auth.error || "unauthorized";
          auth.error_description = describeDeviceAuthFailure(auth.error, req);
          auth.next_step =
            auth.error === "missing_device_credential"
              ? "重新配对一次，让这台设备把公钥登记到机器上（之后请求要带设备签名）"
              : auth.error === "unknown_device"
                ? "这台设备不在这台机器的登记表里（可能被吊销或配到了另一台机器），请重新配对"
                : auth.error === "stale_timestamp"
                  ? "设备与这台机器的时间差太大，请校准系统时间后重试"
                  : auth.error === "nonce_reused"
                    ? "这个请求号已经被用过，请重试一次（每次请求要换新 nonce）"
                    : auth.error === "bad_signature"
                      ? "签名验不过：私钥与登记的公钥不是同一对，请重新配对"
                      : "请重新配对这台设备";
        }
        if (!auth.ok) {
          const error =
            auth.error === "invalid_token" ||
            auth.error === "bad_signature" ||
            auth.error === "missing_signature" ||
            auth.error === "stale_timestamp" ||
            auth.error === "nonce_reused" ||
            auth.error === "turn_token_unconfigured"
              ? auth.error
              : "unauthorized";
          json(res, 401, {
            ok: false,
            error,
            // A2-4：既有 error 的映射一字不改，真原因与下一步放新增字段里。
            ...(auth.device_error && auth.device_error !== error
              ? { device_error: auth.device_error }
              : {}),
            ...(auth.error_description ? { error_description: auth.error_description } : {}),
            ...(auth.next_step ? { next_step: auth.next_step } : {}),
          });
          return;
        }
        const log = resolveEventLog();
        if (!log || typeof log.readAfter !== "function") {
          json(res, 503, {
            ok: false,
            error: "event_log_unavailable",
            note: "这台机器没有可读的事件库（双写没开或库还没建）。开了之后这里才有流。",
          });
          return;
        }
        // 游标三档，缺一档就有人在手机上连上一轮都看不见：
        //   1) Last-Event-ID —— 断线重连，从那条之后接着推；
        //   2) ?since= / ?from_seq= —— 显式要历史（门禁、回放、对账用的就是这一档）；
        //   3) 两个都不带 —— **从当前队尾开始，只推订阅之后的新事件**。
        // 第 3 档以前是 from_seq=0（全量重放），那是个真 bug：手机每个回合都是
        // 「先订阅、再发回合」，重放会先把**上一回合**的 turn_started/progress/
        // turn_ended 倒灌进来 —— 客户端按契约在 turn_ended 时关流，于是第二轮起
        // 用户看到的是上一轮的进度，而这一轮的帧一条都收不到。
        // 这也是 SSE 的常规语义：不带游标 = 订阅实况，要历史请显式带游标。
        // KP-06 / T1-09：`since` 是这条游标 API 对外的名字（docs/events.md §5.7），
        // `from_seq` 是它定名前就在用的旧名（Android `EventStreamClient`、既有门）。
        // 两个都认、语义完全相同（严格 `> 游标`，不含游标本身）；同时给出时以 `since`
        // 为准 —— 新名赢，旧名继续伺候老客户端，不搞「二选一直接 400」。
        // 非法游标不再静默当成 0：那等于把「续订」变成「全量重放」，手机会收到上一轮
        // 的所有帧并按 turn_ended 关流 —— 正是 RP-09 那条红描述过的病，只是换了入口。
        const lastEventId = String(req.headers["last-event-id"] || "").trim();
        const sinceParam = urlObj.searchParams.get("since");
        const fromSeqParam = urlObj.searchParams.get("from_seq");
        const cursorParam =
          sinceParam !== null && sinceParam !== "" ? sinceParam : fromSeqParam;
        let fromSeq = 0;
        let cursorGiven = false;
        if (cursorParam !== null && cursorParam !== "") {
          if (!/^\d+$/.test(String(cursorParam).trim())) {
            json(res, 400, {
              ok: false,
              error: "cursor_invalid",
              note: "游标要写非负整数（?since=<seq> 或旧名 ?from_seq=<seq>），要实况就别带游标。",
              got: String(cursorParam).slice(0, 40),
            });
            return;
          }
          fromSeq = Number(String(cursorParam).trim());
          cursorGiven = true;
        }
        if (/^[0-9]+$/.test(lastEventId)) {
          fromSeq = Number(lastEventId);
          cursorGiven = true;
        }
        if (!Number.isFinite(fromSeq) || fromSeq < 0) fromSeq = 0;
        // 「没给游标」在两个面上意思不同：实况流从队尾起推（第 3 档），
        // 一次性读没有「实况」可跟，只能从头读 —— 记下来让 JSON 面区分。
        let tailDefaulted = false;
        if (!cursorGiven) {
          // 队尾：log.lastSeq() 是 MAX(seq)，没有事件时是 0（首次使用不受影响）。
          fromSeq = typeof log.lastSeq === "function" ? Number(log.lastSeq()) : 0;
          if (!Number.isFinite(fromSeq) || fromSeq < 0) fromSeq = 0;
          tailDefaulted = true;
        }
        // A1-3 附带：可选 session 过滤。库里 readAfter 早就支持 sessionId，这里只是把
        // 它接出来 —— 不传时**行为与之前一字不变**（全量），传了才只推这一个 session。
        // 为什么必须有：同一台大脑上多个 session 是常态（桌面本地 + 手机 + 网页），
        // 手机订自己的回合却看到别人的对话行，那是跨会话泄漏，不是「便利」。
        // 注意这只解决「看得见谁」，没解决「谁有权订」—— 后者是账号=设备（W3/A2-3）的活。
        const onlySession = String(urlObj.searchParams.get("session_id") || "").trim();

        /* 一帧对外长什么样，只在这里定一次：SSE 的 data 和一次性 JSON 的 events[]
           必须是同一份形状，否则「手机与桌面共用一条流」只是一句口号。 */
        const toPublicEvent = (ev) => {
          const seq = Number(ev.seq);
          let payload = ev.payload;
          if (typeof payload === "string") {
            try { payload = JSON.parse(payload); } catch (_) { /* 保留原串 */ }
          }
          return {
            seq,
            sessionId: ev.sessionId,
            turnId: ev.turnId,
            kind: ev.kind,
            payload,
            actor: ev.actor,
            ts: ev.ts,
          };
        };

        // ===== KP-06 可感面：读一次就关的 JSON 面 ==============================
        // 对标需求（kernel-mechanism-parity.md §4 KP-06）写的是
        //   curl -H "Authorization: Bearer $TOKEN" "…/v1/events?since=0" | jq '.events[].seq'
        // 而 SSE 是长连接，curl 拿到的一串 `data:` 行 jq 根本读不出对象 —— 那条命令
        // 要能跑，就得给同一套游标语义加一个**一次性格子**。它和流共用 readAfter、
        // 同一个游标口径（严格 `> 游标`）、同一个 session 过滤，所以「任意 seq 续订
        // 完整、有序」这件事在两个面里是同一件事，不是两份实现。
        // 打开方式三种，SSE 的老客户端一条都不受影响：
        //   ?format=json —— 显式，脚本与门禁用它，写起来不必懂 HTTP；
        //   Accept: application/json —— 显式，给标准 HTTP 客户端；
        //   Accept: */* —— curl 的默认值。这条专门为了让对标需求 §4 KP-06 那条终端命令
        //     原样跑通（`curl -H "Authorization: Bearer $TOKEN" "…/v1/events?since=0" | jq '.events[].seq'`）。
        //   要实况的客户端必须自己说清楚：Android 两条路径（直连 :220 / 中转 :297）都显式带
        //   `Accept: text/event-stream`，所以它永远拿不到 JSON 面；浏览器 EventSource 同理。
        const acceptHdr = String(req.headers.accept || "");
        const formatParam = String(urlObj.searchParams.get("format") || "").trim().toLowerCase();
        const wantsStream = acceptHdr.includes("text/event-stream");
        const wantsJson =
          !wantsStream &&
          (formatParam === "json" ||
            acceptHdr.includes("application/json") ||
            acceptHdr.trim() === "*/*");
        if (wantsJson) {
          const rawLimit = Number(urlObj.searchParams.get("limit") || 5000);
          const limit = Math.max(1, Math.min(Number.isFinite(rawLimit) ? rawLimit : 5000, 20000));
          const from = tailDefaulted ? 0 : fromSeq;
          let page;
          try {
            // 多取一条只为判断 has_more，不把它发给调用方
            page = log.readAfter({
              fromSeq: from,
              limit: limit + 1,
              ...(onlySession ? { sessionId: onlySession } : {}),
            });
          } catch (e) {
            json(res, 503, {
              ok: false,
              error: "event_log_unavailable",
              note: "事件库读不动：" + String((e && e.message) || e),
            });
            return;
          }
          const hasMore = page.length > limit;
          const events = (hasMore ? page.slice(0, limit) : page).map(toPublicEvent);
          json(res, 200, {
            ok: true,
            cursor: from,
            // 下一次把 next_seq 原样填进 ?since= 就能接着读，不重不丢
            next_seq: events.length ? events[events.length - 1].seq : from,
            has_more: hasMore,
            count: events.length,
            last_seq: typeof log.lastSeq === "function" ? Number(log.lastSeq()) : null,
            ...(onlySession ? { session_id: onlySession } : {}),
            events,
          });
          return;
        }

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.write("retry: 3000\n\n");
        let closed = false;
        let lastSent = fromSeq;
        const sendEv = (ev) => {
          if (closed) return;
          const pub = toPublicEvent(ev);
          res.write("id: " + pub.seq + "\n");
          if (ev.kind) res.write("event: " + ev.kind + "\n");
          res.write("data: " + JSON.stringify(pub) + "\n\n");
          if (pub.seq > lastSent) lastSent = pub.seq;
        };
        const snapshot = () => {
          try {
            const batch = log.readAfter({
              fromSeq: lastSent,
              limit: 5000,
              ...(onlySession ? { sessionId: onlySession } : {}),
            });
            for (const ev of batch) sendEv(ev);
          } catch (e) {
            if (!closed) res.write(": read error: " + String((e && e.message) || e) + "\n\n");
          }
        };
        snapshot();
        const heartbeat = setInterval(() => {
          if (closed) return;
          try { res.write(": ping " + Date.now() + "\n\n"); } catch (_) {}
        }, 15000);
        const tail = setInterval(() => {
          if (closed) return;
          snapshot();
        }, 1500);
        const cleanup = () => {
          if (closed) return;
          closed = true;
          try { clearInterval(heartbeat); } catch (_) {}
          try { clearInterval(tail); } catch (_) {}
          try { res.end(); } catch (_) {}
        };
        req.on("close", cleanup);
        return;
      }

      state.counts.other += 1;
      json(res, 404, {
        ok: false,
        error: "unknown_cn_inbound_route",
        routes: [
          "GET /pair（配对说明页）",
          "POST /dingtalk/callback",
          "POST /feishu/event",
          "GET|POST /wecom/callback",
          "POST /v1/turn",
          "GET /v1/events（事件流：SSE，或 ?format=json 读一次；游标 ?since=<seq>，旧名 ?from_seq=<seq>，需设备凭证）",
          "GET /v1/tasks（任务清单：这台机器上正在跑/要你拍板的任务，需设备凭证）",
          "GET /v1/loop/inbox（流程审批清单：停在人工审批的 LOOP，需设备凭证）",
          "POST /v1/loop/inbox/answer（流程决定：approve / send_back / rerun_from，需设备凭证）",
          "GET /v1/pair/discover",
          "POST /v1/pair/redeem",
          "GET /health",
        ],
      });
    } catch (err) {
      json(res, 500, {
        ok: false,
        error: p0.scrubSecrets(String(err && err.message ? err.message : err), process.env),
      });
    }
  });

  function start() {
    return new Promise((resolve, reject) => {
      if (state.listening) {
        resolve(status());
        return;
      }
      server.once("error", reject);
      server.listen(port, host, () => {
        const addr = server.address();
        if (addr && typeof addr === "object" && addr.port) state.port = addr.port;
        state.listening = true;
        state.started_at = new Date().toISOString();
        process.stdout.write(
          `[cn-inbound] http://${host}:${state.port} /dingtalk|/feishu|/wecom (product; cloud residual until public URL)\n`,
        );
        if (bind.warn) {
          process.stderr.write(
            `[cn-inbound] WARNING: bind ${host} is not loopback. /v1/turn requires a bearer token. ` +
              "Set BITBOT_BIND_LAN=1 only when LAN pairing is intentional.\n",
          );
        }
        resolve(status());
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      if (!state.listening) {
        resolve({ ok: true, stopped: false });
        return;
      }
      server.close(() => {
        state.listening = false;
        resolve({ ok: true, stopped: true });
      });
    });
  }

  function status() {
    let publicUrl = null;
    try {
      const urlFile = path.join(
        repoRoot,
        "data",
        "routines",
        "webhooks",
        "cn-inbound",
        "public-url.txt",
      );
      if (fs.existsSync(urlFile)) {
        const line = fs.readFileSync(urlFile, "utf8").split(/\r?\n/)[0].trim();
        if (/^https:\/\//i.test(line)) publicUrl = line;
      }
    } catch (_) {
      /* ignore */
    }
    const localHost = host === "0.0.0.0" ? "127.0.0.1" : host;
    const shownPort = state.port || port;
    return {
      ok: true,
      listening: state.listening,
      port: state.port,
      host: state.host,
      started_at: state.started_at,
      last_event: state.last_event,
      counts: { ...state.counts },
      public_url: publicUrl,
      routes: {
        dingtalk: `${publicUrl || `http://${localHost}:${shownPort}`}/dingtalk/callback`,
        feishu: `${publicUrl || `http://${localHost}:${shownPort}`}/feishu/event`,
        wecom: `${publicUrl || `http://${localHost}:${shownPort}`}/wecom/callback`,
        turn: `${publicUrl || `http://${localHost}:${shownPort}`}/v1/turn`,
      },
      pretend_cloud: false,
      bind_source: bind.source,
      lan: bind.lan,
      turn_auth: "bearer",
      turn_token_source: turnAuth.source,
      max_body_bytes: maxBody,
      residual: publicUrl
        ? "public tunnel up — still need BITBOT_*_POST=1 + channel console config"
        : "needs public HTTPS URL (scripts/cn_inbound_tunnel.sh) + channel app credentials",
    };
  }

  /**
   * 强制下次读设备表时重盘（A2-5 吊销一台设备后让入口立即热生效，不等 TTL）。
   * deviceStoreNow 内部有 TTL 兜底，这里只是把倒计时清零，不是另起一条加载路径。
   */
  function refreshDeviceStore() {
    deviceStoreCheckedAt = 0;
  }

  return { start, stop, status, server, pairingManager, refreshDeviceStore };
}

module.exports = { createCnInboundServer, readDesktopWorkspace };
