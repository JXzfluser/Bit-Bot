#!/usr/bin/env node
"use strict";

/**
 * prove_wx_fixed_egress.js — 公众号 API 走阿里云固定出口（第 271 轮）。
 *
 * 用户真机反馈：公众号后台要 IP 白名单，可桌面端本机出口 IP 一直在变
 * （12-11 113.80.15.229 → 12-14 112.97.84.95 → 12-15 112.97.80.78），每次都得重加。
 * 架构修法：已有的阿里云主机（控制面 api.ai-bot.cc，固定出口 120.79.221.113）加一条
 * 受保护中转路由 POST /v1/wx/proxy；桌面端有控制面设备令牌时自动走中转，白名单一次配好长期有效。
 *
 *   WE-01 鉴权：未登录 401；成员/无 write 的凭证拿不到中转；admin 与 owner 设备可用。
 *   WE-02 白名单：只放行 /cgi-bin/* 路径、GET/POST；别的一律 400，不做开放代理。
 *   WE-03 转发：JSON body / query / multipart(raw_base64+content_type) 原样交给上游，
 *         微信原始 JSON 回给调用方；上游非 JSON → 502 wx_bad_response；网络失败 → 502 wx_unreachable；
 *         响应不带微信错误码串改；body 上限对普通路由仍是 64KB。
 *   WR-01 客户端：有设备令牌 → 自动 relay；token / call / 图片上传都走 /v1/wx/proxy；
 *         显式 BITBOT_WX_MP_API_BASE 或直连模式保持本机直连；中转 401 → 提示重新登录空间同步。
 *   WC-01 文案：固定出口模式下 40164 说「加一次就长期有效」，直连模式文案保持不变。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { createControlServer, WX_API_BASE_DEFAULT, WX_PROXY_MAX_BYTES } = require(path.join(REPO, "hosts/shared/cloud_control_server.js"));
const { createWechatMp, resolveControlToken } = require(path.join(REPO, "hosts/shared/wechat_mp.js"));
const acc = require(path.join(REPO, "hosts/shared/wechat_account.js"));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-wx-egress-"));
let PASS = 0;
let FAIL = 0;
const ok = (id, msg) => { PASS += 1; console.log("  ✓ " + id + " " + msg); };
const bad = (id, msg) => { FAIL += 1; console.log("  ✗ " + id + " " + msg); };
const check = (id, cond, msg) => (cond ? ok(id, msg) : bad(id, msg));

const ADMIN = "admin-token-271-0123456789";
const OWNER = "owner271";
const PW = "correct-horse-battery-271";

function req(port, method, p, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    const http = require("http");
    const data = o.raw !== undefined ? o.raw : (o.body !== undefined ? Buffer.from(JSON.stringify(o.body), "utf8") : null);
    const headers = Object.assign({}, o.headers || {});
    if (o.token) headers.authorization = "Bearer " + o.token;
    if (data && !headers["content-type"]) headers["content-type"] = "application/json";
    if (data) headers["content-length"] = Buffer.byteLength(data);
    const r = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ status: res.statusCode, text, json });
      });
    });
    r.on("error", (e) => resolve({ status: 0, text: String(e && e.message), json: null }));
    if (data) r.write(data);
    r.end();
  });
}

async function main() {
  /* ---------- 控制面：/v1/wx/proxy + /v1/wx/egress --------------------- */
  const dataDir = path.join(TMP, "control");
  fs.mkdirSync(dataDir, { recursive: true });
  const seen = [];
  let nextOutcome = null;
  const wxFetchImpl = async (url, init) => {
    seen.push({ url, method: (init && init.method) || "GET", headers: (init && init.headers) || {}, body: init && init.body ? Buffer.from(init.body) : null });
    if (nextOutcome && nextOutcome.throw) throw new Error(nextOutcome.throw);
    if (nextOutcome && nextOutcome.raw !== undefined) {
      return new Response(String(nextOutcome.raw), { status: nextOutcome.status || 200 });
    }
    return new Response(JSON.stringify({ errcode: 0, errmsg: "ok", echo: url }), { status: 200 });
  };
  const app = createControlServer({
    dataDir,
    controlToken: ADMIN,
    port: 0,
    host: "127.0.0.1",
    spaceName: "WX 测试空间",
    repo: "JXzfluser/bitbot-space",
    wxApiBase: "https://wx.upstream.test",
    wxEgressIp: "120.79.221.113",
    wxFetchImpl,
  });
  const code = app.ensureBootstrap();
  const { port: P } = await app.listen();
  try {
    const r = await req(P, "POST", "/v1/space/bootstrap", { body: { code, name: OWNER, password: PW, device_name: "桌面" } });
    const devToken = r.json && r.json.token;
    check("WE-01", r.status === 200 && !!devToken, "空间主人设备令牌签发（bootstrap）");

    /* 鉴权 */
    let u = await req(P, "POST", "/v1/wx/proxy", { body: { path: "/cgi-bin/stable_token", method: "POST", body: {} } });
    check("WE-01", u.status === 401, "未登录调 /v1/wx/proxy → 401", u.status);
    u = await req(P, "GET", "/v1/wx/egress");
    check("WE-01", u.status === 401, "未登录调 /v1/wx/egress → 401", u.status);
    const eg = await req(P, "GET", "/v1/wx/egress", { token: devToken });
    check("WE-01", eg.status === 200 && eg.json.ok === true && eg.json.egress_ip === "120.79.221.113", "owner 设备可读固定出口 IP", eg.text);

    /* 白名单校验 —— 不做开放代理 */
    const badPaths = [
      { path: "/cgi-bin/../../etc/passwd" },
      { path: "/cgi-bin//stable_token" },
      { path: "/sns/oauth2/access_token" },
      { path: "https://evil.example/cgi-bin/x" },
      { path: "/cgi-bin/x?foo=1" },
      { path: "" },
    ];
    let allRejected = true;
    for (const b of badPaths) {
      const rr = await req(P, "POST", "/v1/wx/proxy", { token: devToken, body: Object.assign({ method: "GET" }, b) });
      if (rr.status !== 400) allRejected = false;
    }
    check("WE-02", allRejected, "只放行 /cgi-bin/* 路径（.. // 外域 query 注入全部 400）");
    let m = await req(P, "POST", "/v1/wx/proxy", { token: devToken, body: { path: "/cgi-bin/stable_token", method: "DELETE" } });
    check("WE-02", m.status === 400, "非 GET/POST 方法拒绝", m.text);
    m = await req(P, "POST", "/v1/wx/proxy", { token: devToken, body: { path: "/cgi-bin/stable_token", method: "GET", query: { "access_token;drop": "1" } } });
    check("WE-02", m.status === 400, "query 键名非字母数字下划线 → 400", m.text);

    /* JSON 转发 */
    seen.length = 0;
    let r1 = await req(P, "POST", "/v1/wx/proxy", {
      token: devToken,
      body: { path: "/cgi-bin/draft/add", method: "POST", query: { access_token: "AT1" }, body: { articles: [{ title: "你好" }] } },
    });
    const f1 = seen[0] || {};
    check("WE-03", r1.status === 200 && r1.json.ok === true && r1.json.data && r1.json.data.errcode === 0, "中转返回微信原始 JSON（包在 data 里）", r1.text);
    check("WE-03", f1.url === "https://wx.upstream.test/cgi-bin/draft/add?access_token=AT1" && f1.method === "POST"
      && f1.headers["content-type"] === "application/json"
      && JSON.parse(f1.body.toString("utf8")).articles[0].title === "你好",
      "JSON body / query 原样转发到上游 " + f1.url);

    /* GET 转发 */
    seen.length = 0;
    r1 = await req(P, "POST", "/v1/wx/proxy", { token: devToken, body: { path: "/cgi-bin/freepublish/batchget", query: { access_token: "AT2" } } });
    check("WE-03", r1.status === 200 && seen[0] && seen[0].method === "GET" && !seen[0].body && seen[0].url === "https://wx.upstream.test/cgi-bin/freepublish/batchget?access_token=AT2",
      "GET 不带 body，query 编码正确");

    /* multipart 原样转发 */
    seen.length = 0;
    const raw = Buffer.from([0x2d, 0x2d, 0x62, 0x6f, 0x75, 0x6e, 0x64, 0x0d, 0x0a, 0x00, 0xff, 0x01]);
    r1 = await req(P, "POST", "/v1/wx/proxy", {
      token: devToken,
      body: {
        path: "/cgi-bin/material/add_material",
        method: "POST",
        query: { type: "image", access_token: "AT3" },
        raw_base64: raw.toString("base64"),
        content_type: "multipart/form-data; boundary=bound",
      },
    });
    const f2 = seen[0] || {};
    check("WE-03", r1.status === 200 && f2.headers["content-type"] === "multipart/form-data; boundary=bound"
      && f2.body && Buffer.compare(f2.body, raw) === 0 && f2.url === "https://wx.upstream.test/cgi-bin/material/add_material?type=image&access_token=AT3",
      "multipart 字节与 content-type（含 boundary）原样转发");
    m = await req(P, "POST", "/v1/wx/proxy", { token: devToken, body: { path: "/cgi-bin/media/uploadimg", method: "POST", raw_base64: raw.toString("base64") } });
    check("WE-03", m.status === 400, "raw_base64 缺 content_type → 400", m.text);

    /* 上游失败 */
    nextOutcome = { raw: "<html>bad gateway</html>", status: 502 };
    r1 = await req(P, "POST", "/v1/wx/proxy", { token: devToken, body: { path: "/cgi-bin/stable_token", method: "POST", body: {} } });
    check("WE-03", r1.status === 502 && r1.json.error === "wx_bad_response", "上游回非 JSON → 502 wx_bad_response", r1.text);
    nextOutcome = { throw: "getaddrinfo ENOTFOUND" };
    r1 = await req(P, "POST", "/v1/wx/proxy", { token: devToken, body: { path: "/cgi-bin/stable_token", method: "POST", body: {} } });
    check("WE-03", r1.status === 502 && r1.json.error === "wx_unreachable", "上游连不上 → 502 wx_unreachable", r1.text);
    nextOutcome = null;

    /* 路由修饰：普通路由仍守 64KB 上限；路径不会被当成未知路由 404 */
    const big = JSON.stringify({ patch: { x: "a".repeat(70 * 1024) } });
    const tooBig = await req(P, "POST", "/v1/config", { token: ADMIN, raw: big });
    check("WE-03", tooBig.status === 413, "原有 /v1/config 的 64KB 上限不变（readBody 参数化未放宽别的路由）", tooBig.status);
    check("WE-03", WX_API_BASE_DEFAULT === "https://api.weixin.qq.com" && WX_PROXY_MAX_BYTES >= 10 * 1024 * 1024, "默认上游 api.weixin.qq.com，中转上限足够传图");
  } finally {
    await app.close();
  }

  /* ---------- 桌面端客户端：wechat_mp 走中转 ----------------------------- */
  const mkRoot = (name) => {
    const r = path.join(TMP, name, "data");
    fs.mkdirSync(path.join(r, "desktop"), { recursive: true });
    fs.writeFileSync(path.join(r, "desktop", "connections.json"), JSON.stringify({ items: { wechat_mp: { config: { appid: "wxAPPID" } } } }));
    fs.writeFileSync(path.join(r, "desktop", "connection-secrets.json"), JSON.stringify({ wechat_mp: { secret: "wxSECRET" } }));
    return r;
  };
  const dataRoot = mkRoot("u-direct");
  const dataRootRelay = mkRoot("u-relay");
  const dataRootDirect2 = mkRoot("u-direct2");
  const imgPath = path.join(TMP, "cover.png");
  fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));

  /* 没令牌 → 直连 */
  {
    const calls = [];
    const stubFetch = async (url, init) => {
      calls.push({ url: String(url), init });
      const u = new URL(String(url));
      if (u.pathname === "/cgi-bin/stable_token") return new Response(JSON.stringify({ access_token: "DIRECT_AT", expires_in: 7200 }), { status: 200 });
      return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
    };
    const mp = createWechatMp({ dataRoot, env: { BITBOT_WX_MP_API_BASE: "https://wx.stub.test" }, fetchImpl: stubFetch });
    const t = await mp.token({});
    check("WR-01", t.ok && calls[0].url === "https://wx.stub.test/cgi-bin/stable_token" && mp.egress().mode === "direct",
      "没有控制面令牌 / 显式 API_BASE → 保持本机直连");
  }

  /* 有明文令牌文件 → 自动 relay */
  {
    const controlDir = path.join(TMP, "u-relay", "space-sync");
    fs.mkdirSync(controlDir, { recursive: true });
    fs.writeFileSync(path.join(controlDir, "control-token.plain"), "bbd_owner_device_token_271", { mode: 0o600 });
    check("WR-01", resolveControlToken({}, dataRootRelay) === "bbd_owner_device_token_271", "从 <userData>/space-sync/control-token.plain 读到设备令牌");

    const relayCalls = [];
    let relayFail = false;
    const stubFetch = async (url, init) => {
      const body = JSON.parse(String(init && init.body || "{}"));
      relayCalls.push({ url: String(url), auth: (init.headers || {}).Authorization || (init.headers || {}).authorization, body });
      if (relayFail) return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401 });
      if (body.path === "/cgi-bin/stable_token") {
        return new Response(JSON.stringify({ ok: true, data: { access_token: "RELAY_AT", expires_in: 7200 } }), { status: 200 });
      }
      if (body.path === "/cgi-bin/draft/add") {
        return new Response(JSON.stringify({ ok: true, data: { media_id: "MEDIA_1" } }), { status: 200 });
      }
      if (body.path === "/cgi-bin/media/uploadimg") {
        return new Response(JSON.stringify({ ok: true, data: { url: "https://mmbiz.qpic.cn/x.png" } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, data: { errcode: 40164, errmsg: "invalid ip" } }), { status: 200 });
    };
    const mp = createWechatMp({ dataRoot: dataRootRelay, env: {}, fetchImpl: stubFetch });
    check("WR-01", mp.egress().mode === "relay" && mp.egress().control_url === "https://api.ai-bot.cc", "有设备令牌 → 自动走阿里云固定出口中转");
    const t = await mp.token({});
    check("WR-01", t.ok && t.access_token === "RELAY_AT" && relayCalls[0].url === "https://api.ai-bot.cc/v1/wx/proxy"
      && relayCalls[0].auth === "Bearer bbd_owner_device_token_271" && relayCalls[0].body.path === "/cgi-bin/stable_token"
      && relayCalls[0].body.body && relayCalls[0].body.body.grant_type === "client_credential",
      "token 请求经 /v1/wx/proxy 带 Bearer 设备令牌发出");

    const d = await mp.draftAdd({ title: "T", content: "<p>x</p>" });
    const callBody = relayCalls[relayCalls.length - 1].body;
    check("WR-01", d.ok && d.media_id === "MEDIA_1" && callBody.path === "/cgi-bin/draft/add" && callBody.query.access_token === "RELAY_AT"
      && callBody.body && Array.isArray(callBody.body.articles),
      "写接口经中转发出，access_token 放 query、文章体放 body");

    const up = await mp.uploadContentImage(imgPath);
    const upBody = relayCalls[relayCalls.length - 1].body;
    const upBytes = Buffer.from(String(upBody.raw_base64 || ""), "base64");
    check("WR-01", up.ok && up.url === "https://mmbiz.qpic.cn/x.png" && upBody.path === "/cgi-bin/media/uploadimg"
      && /^multipart\/form-data; boundary=/.test(String(upBody.content_type || ""))
      && upBytes.includes(Buffer.from("name=\"media\"")) && upBytes.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
      "图片上传：multipart 由客户端编码成 raw_base64 + content_type 交中转");

    relayFail = true;
    const f = await mp.draftAdd({ title: "T", content: "<p>x</p>" });
    check("WR-01", f.ok === false && /设备令牌|空间同步/.test(String(f.hint || "")) && String(f.errmsg || "").includes("设备令牌"),
      "中转 401（令牌失效）→ 提示到设置 → 空间同步重新登录", JSON.stringify({ errcode: f.errcode, errmsg: f.errmsg, hint: f.hint }));
    relayFail = false;

    /* 中转返回的 40164 原样透传（说人话的 hint 交给上层） */
    const r = await mp.call("/cgi-bin/draft/batchget", { method: "POST", body: { offset: 0 } });
    check("WR-01", r.ok === false && r.errcode === 40164 && /白名单/.test(r.hint || ""), "微信 40164 经中转原样带回 errcode/hint");
  }

  /* 直连模式优先于令牌文件（BITBOT_WX_MP_EGRESS=direct） */
  {
    const calls = [];
    const stubFetch = async (url) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ access_token: "DIRECT2", expires_in: 7200 }), { status: 200 });
    };
    const mp = createWechatMp({ dataRoot: dataRootDirect2, env: { BITBOT_WX_MP_EGRESS: "direct" }, fetchImpl: stubFetch });
    await mp.token({});
    check("WR-01", mp.egress().mode === "direct" && calls[0] === "https://api.weixin.qq.com/cgi-bin/stable_token",
      "BITBOT_WX_MP_EGRESS=direct 显式回退本机直连");
  }

  /* ---------- 文案 ------------------------------------------------------ */
  {
    const relayLine = acc.doctorLine({ errcode: 40164, ip: "120.79.221.113", egress: "relay" });
    const directLine = acc.doctorLine({ errcode: 40164, ip: "112.97.84.95" });
    check("WC-01", relayLine.includes("120.79.221.113") && relayLine.includes("长期") && !/变了要重加/.test(relayLine),
      "固定出口模式 40164：给固定 IP + 「加一次长期有效」");
    check("WC-01", directLine.includes("出口 IP 会变"), "直连模式旧文案不变");
    const relayCaps = acc.capsLine({ can_draft: false, errcode: 40164, egress: "relay" });
    check("WC-01", /凭据是通的/.test(relayCaps) && /固定出口/.test(relayCaps) && /长期有效/.test(relayCaps), "固定出口模式 capsLine 说清楚长期有效");
    const wxJs = fs.readFileSync(path.join(REPO, "scripts/wx.js"), "utf8");
    check("WC-01", wxJs.includes("egress_mode: egressMode") && wxJs.includes("relayEgressIp") && wxJs.includes("egress: egressMode"),
      "wx.js doctor 输出出口模式并按模式查出口 IP / 选文案");
  }
}

main().catch((e) => {
  console.error("prove_wx_fixed_egress crashed:", e && e.stack ? e.stack : e);
  FAIL += 1;
}).finally(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log(`prove_wx_fixed_egress: PASS=${PASS} FAIL=${FAIL}`);
  process.exit(FAIL === 0 ? 0 : 1);
});