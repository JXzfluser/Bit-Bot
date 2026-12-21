"use strict";

/**
 * feed_ingest —— 群的「信源 → 今日料」（2026-12-05）
 *
 * 为什么有它：群里每个成员各自上网找料，是最贵也最不稳的一步 ——
 * 真跑实测一棒 165~322 次抓取，登录墙、死链、30 次调用上限都从这里来。
 * 料应该由 Host 定时取好、判重、按时间排好，成员只做判断和写作。
 * 这一层照搬 AIHOT 的思路（RSS/JSON 信源、判重、事件、出刊），
 * 但**不搬它的运行时**：不引入 Postgres/pg-boss/Docker，全部落在
 * data/workspace/<群>/00-materials/feed/ 的 jsonl 里。
 *
 * 边界：
 *   - 只存标题 / 摘要 / 链接，不存全文（版权）；正文要读再按链接取。
 *   - 抓取失败**不抛**：一个源坏了不能拖垮整轮，如实记健康度。
 *   - 判重按归一化 URL 或标题的 hash；同一 item 二次抓取不重复入库。
 *   - 注入 prompt 的条数与字数有硬上限（默认 12 条 / 3000 字）。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const http = require("http");
const https = require("https");
const zlib = require("zlib");

const DEFAULT_LIMIT = { max_items: 12, max_chars: 3000 };
const FETCH_LIMITS = { timeout_ms: 8000, max_bytes: 2 * 1024 * 1024 };

function sha1(text) {
  return crypto.createHash("sha1").update(String(text || "")).digest("hex");
}

function normUrl(url) {
  let s = String(url || "").trim();
  if (!s) return "";
  s = s.replace(/[?#].*$/, "").replace(/\/+$/, "");
  return s.toLowerCase();
}

function itemId(item) {
  const u = normUrl(item && item.url);
  if (u) return sha1("u:" + u);
  return sha1("t:" + String((item && item.title) || "").trim().toLowerCase());
}

function decodeEntities(s) {
  return String(s || "")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** 先解码再剥标签，再解码再剥一次——信源常见「双重转义 + 内嵌 <a>」，一遍处理不干净。 */
function stripTags(html) {
  let s = String(html || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  s = decodeEntities(s).replace(/<[^>]+>/g, " ");
  s = decodeEntities(s).replace(/<[^>]+>/g, " ");
  return s.replace(/\s+/g, " ").trim();
}

function firstMatch(text, re) {
  const m = re.exec(text);
  return m ? m[1] : "";
}

/** 极简 RSS 2.0 / Atom 解析：只取标题、链接、摘要、时间。 */
function parseFeedItems(xml) {
  const body = String(xml || "");
  const out = [];
  const blocks = [
    ...body.matchAll(/<item\b[\s\S]*?<\/item>/gi),
    ...body.matchAll(/<entry\b[\s\S]*?<\/entry>/gi),
  ];
  for (const m of blocks) {
    const b = m[0];
    const title = stripTags(firstMatch(b, /<title[^>]*>([\s\S]*?)<\/title>/i));
    let link = stripTags(firstMatch(b, /<link[^>]*>([\s\S]*?)<\/link>/i));
    if (!link) link = firstMatch(b, /<link[^>]*href="([^"]+)"/i) || "";
    if (!link) link = stripTags(firstMatch(b, /<guid[^>]*>([\s\S]*?)<\/guid>/i));
    const summary = stripTags(
      firstMatch(b, /<description[^>]*>([\s\S]*?)<\/description>/i) ||
      firstMatch(b, /<summary[^>]*>([\s\S]*?)<\/summary>/i) ||
      firstMatch(b, /<content[^>]*>([\s\S]*?)<\/content>/i),
    );
    const published = stripTags(
      firstMatch(b, /<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) ||
      firstMatch(b, /<updated[^>]*>([\s\S]*?)<\/updated>/i) ||
      firstMatch(b, /<published[^>]*>([\s\S]*?)<\/published>/i),
    );
    if (!title && !link) continue;
    out.push({
      title,
      url: link,
      summary: summary.slice(0, 600),
      published_at: published ? new Date(published).toISOString() : "",
    });
  }
  return out;
}

function httpGetText(url, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(url);
    } catch (err) {
      return resolve({ ok: false, error: "bad_url" });
    }
    const mod = u.protocol === "http:" ? http : https;
    const req = mod.get(
      u,
      {
        headers: {
          "User-Agent": "BitBotFeed/1.0 (+local)",
          Accept: "application/rss+xml, application/atom+xml, application/json, text/xml, */*",
          /* 第 286 轮：部分源（如 AIHOT 开放接口）只发压缩内容，不声明 Accept-Encoding 会 406。 */
          "Accept-Encoding": "gzip",
        },
        timeout: Number(o.timeout_ms || FETCH_LIMITS.timeout_ms),
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(httpGetText(new URL(res.headers.location, u).toString(), o));
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return resolve({ ok: false, error: "http_" + res.statusCode, status: res.statusCode });
        }
        let size = 0;
        const chunks = [];
        res.on("data", (c) => {
          size += c.length;
          if (size > FETCH_LIMITS.max_bytes) {
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          let buf = Buffer.concat(chunks);
          const enc = String(res.headers["content-encoding"] || "").toLowerCase();
          if (enc.includes("gzip")) {
            try { buf = zlib.gunzipSync(buf); } catch (_) { return resolve({ ok: false, error: "bad_gzip", status: res.statusCode }); }
          }
          resolve({ ok: true, text: buf.toString("utf8"), status: res.statusCode });
        });
      },
    );
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, error: "timeout" }); });
    req.on("error", (err) => resolve({ ok: false, error: String((err && err.code) || (err && err.message) || err) }));
  });
}

/* ───────────── 飞书文档：群的「活文档」也能当料源（2026-12-05）─────────────
 * 为什么不是又一个 RSS：群里真正在用的是飞书文档（选题池、素材表、排期表），
 * 每天变、但不是「新条目」。所以它的语义是「今天这一版」：
 *   · 同一份内容一天只入一次；改了内容 ⇒ 当天再入一条新版本
 *   · 没改 ⇒ 第二天照常入一次（不然第二天「今日料」就空了）
 * 凭证：BITBOT_FEISHU_TOKEN（tenant/user token），或 APP_ID + APP_SECRET 换 token。
 * 没配就直接报错，不生成假料。 */

const FEISHU_DEFAULT_BASE = "https://open.feishu.cn";
let feishuTokenCache = { token: "", exp: 0, app_id: "" };

function feishuBase() {
  return String(process.env.BITBOT_FEISHU_BASE || FEISHU_DEFAULT_BASE).replace(/\/+$/, "");
}

function parseFeishuDocToken(input) {
  const s = String(input || "").trim();
  const m = s.match(/\/docx\/([A-Za-z0-9]+)/) || s.match(/\/docs\/([A-Za-z0-9]+)/) || s.match(/^([A-Za-z0-9]{16,})$/);
  return m ? m[1] : "";
}

function httpJson(url, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch (_) { return resolve({ ok: false, error: "bad_url" }); }
    const mod = u.protocol === "http:" ? http : https;
    const body = o.body ? Buffer.from(o.body, "utf8") : null;
    const req = mod.request(
      u,
      {
        method: o.method || "GET",
        headers: Object.assign(
          { "User-Agent": "BitBotFeed/1.0 (+local)", Accept: "application/json" },
          body ? { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length } : {},
          o.headers || {},
        ),
        timeout: Number(o.timeout_ms || FETCH_LIMITS.timeout_ms),
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size <= FETCH_LIMITS.max_bytes) chunks.push(c);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = JSON.parse(text); } catch (_) { json = null; }
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, text, json });
        });
      },
    );
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, error: "timeout" }); });
    req.on("error", (err) => resolve({ ok: false, error: String((err && err.code) || (err && err.message) || err) }));
    if (body) req.write(body);
    req.end();
  });
}

async function feishuAccessToken() {
  const direct = String(process.env.BITBOT_FEISHU_TOKEN || "").trim();
  if (direct) return { ok: true, token: direct, mode: "env_token" };
  const appId = String(process.env.BITBOT_FEISHU_APP_ID || "").trim();
  const appSecret = String(process.env.BITBOT_FEISHU_APP_SECRET || "").trim();
  /* 缓存按 app_id 归属：换了应用（或测试里撤掉凭证）不能拿上一条 token 顶。 */
  if (appId && feishuTokenCache.token && feishuTokenCache.app_id === appId && feishuTokenCache.exp > Date.now() + 60000) {
    return { ok: true, token: feishuTokenCache.token, mode: "cached" };
  }
  if (!appId || !appSecret) return { ok: false, error: "feishu_no_credentials" };
  const res = await httpJson(feishuBase() + "/open-apis/auth/v3/tenant_access_token/internal", {
    method: "POST",
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  });
  const tok = res && res.json && (res.json.tenant_access_token || (res.json.data && res.json.data.tenant_access_token));
  if (!res.ok || !tok) {
    return { ok: false, error: "feishu_token_http_" + String((res && res.status) || "?") + (res && res.json && res.json.msg ? ":" + res.json.msg : "") };
  }
  const exp = Number((res.json && res.json.expire) || 7200) * 1000;
  feishuTokenCache = { token: tok, exp: Date.now() + exp, app_id: appId };
  return { ok: true, token: tok, mode: "app_credentials" };
}

async function fetchFeishuDoc(feed) {
  const raw = String((feed && (feed.url || feed.token || feed.doc)) || "").trim();
  const docToken = String((feed && feed.doc_token) || parseFeishuDocToken(raw));
  if (!docToken) return { ok: false, error: "feishu_doc_token_unparsed" };
  const auth = await feishuAccessToken();
  if (!auth.ok) return { ok: false, error: auth.error };
  const headers = { Authorization: "Bearer " + auth.token };
  const meta = await httpJson(feishuBase() + "/open-apis/docx/v1/documents/" + encodeURIComponent(docToken), { headers });
  const title = String(
    (meta.json && meta.json.data && meta.json.data.document && meta.json.data.document.title) ||
    (meta.json && meta.json.data && meta.json.data.title) ||
    "",
  ).trim();
  const body = await httpJson(
    feishuBase() + "/open-apis/docx/v1/documents/" + encodeURIComponent(docToken) + "/raw_content",
    { headers },
  );
  const content = String((body.json && body.json.data && body.json.data.content) || "").trim();
  if (!body.ok || !content) {
    return { ok: false, error: "feishu_doc_empty_" + String((body && body.status) || "?") };
  }
  return {
    ok: true,
    doc_token: docToken,
    title: title || ("飞书文档 " + docToken.slice(0, 6)),
    url: raw || ("https://feishu.cn/docx/" + docToken),
    content,
    content_hash: sha1(content),
  };
}

/* 飞书表格 / 多维表格（2026-12-05）：选题池更常见的形态是「一行一条」。
 * 语义与文档不同：文档是「今天这一版」，表格是「新行才算新料」——
 * 同一行改过内容 ⇒ 新料；没改 ⇒ 不重复。 */
function parseFeishuSheetToken(input) {
  const s = String(input || "").trim();
  const m = s.match(/\/sheets\/([A-Za-z0-9]+)/) || s.match(/^([A-Za-z0-9]{16,})$/);
  return m ? m[1] : "";
}

function parseFeishuBitable(input) {
  const s = String(input || "").trim();
  const app = (s.match(/\/base\/([A-Za-z0-9]+)/) || [])[1] || "";
  const table = (s.match(/[?&]table=(tbl[A-Za-z0-9]+)/) || [])[1] || "";
  return { app_token: app, table_id: table };
}

/* 只取某些行：`状态=待写`、`状态=待写|进行中`、{column:"状态",values:["待写"]}。
 * 找不到这一列 ⇒ 不筛（宁可多给料，也不要静默把整张表吃掉）。 */
function parseRowFilter(spec) {
  if (!spec) return null;
  if (typeof spec === "object") {
    const column = String(spec.column || spec.field || "").trim();
    const values = (Array.isArray(spec.values) ? spec.values : [spec.value])
      .map((v) => String(v == null ? "" : v).trim())
      .filter(Boolean);
    return column && values.length ? { column, values } : null;
  }
  const s = String(spec).trim();
  const m = s.match(/^([^=:：]+)[=:：](.+)$/);
  if (!m) return null;
  const values = m[2].split(/[|,，、]/).map((v) => v.trim()).filter(Boolean);
  return values.length ? { column: m[1].trim(), values } : null;
}

function rowsToItems(rows, opts) {
  const o = opts || {};
  const list = Array.isArray(rows) ? rows.filter((r) => Array.isArray(r)) : [];
  if (!list.length) return [];
  const first = list[0].map((c) => String(c == null ? "" : c).trim());
  /* 首行像表头（有字、且至少两个不同列名）就拿来当列名；否则用「列 1/2/3」。 */
  const headerish = first.filter(Boolean).length >= 2 && first.every((c) => !/^\d+(\.\d+)?$/.test(c));
  const headers = headerish ? first : first.map((_, i) => "列 " + (i + 1));
  const bodyRows = headerish ? list.slice(1) : list;
  const filter = parseRowFilter(o.filter);
  const filterIdx = filter ? headers.findIndex((h) => h === filter.column) : -1;
  const out = [];
  for (const row of bodyRows) {
    const cells = row.map((c) => String(c == null ? "" : c).trim());
    if (!cells.some(Boolean)) continue;
    if (filterIdx >= 0 && !filter.values.includes(cells[filterIdx] || "")) continue;
    const parts = [];
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i]) continue;
      parts.push((headers[i] || "列 " + (i + 1)) + "：" + cells[i]);
    }
    const title = cells.find(Boolean) || "";
    out.push({
      title: title.slice(0, 120),
      summary: parts.join(" · ").slice(0, 600),
      row_hash: sha1(cells.join("\u0001")),
    });
  }
  return out;
}

async function fetchFeishuSheet(feed) {
  const raw = String((feed && (feed.url || feed.token)) || "").trim();
  const sheetToken = String((feed && feed.sheet_token) || parseFeishuSheetToken(raw));
  if (!sheetToken) return { ok: false, error: "feishu_sheet_token_unparsed" };
  const auth = await feishuAccessToken();
  if (!auth.ok) return { ok: false, error: auth.error };
  const headers = { Authorization: "Bearer " + auth.token };
  let title = "";
  try {
    const meta = await httpJson(feishuBase() + "/open-apis/sheets/v3/spreadsheets/" + encodeURIComponent(sheetToken), { headers });
    title = String(
      (meta.json && meta.json.data && meta.json.data.spreadsheet && meta.json.data.spreadsheet.title) || "",
    ).trim();
  } catch (_) { /* 标题拿不到不影响取数 */ }
  const range = String((feed && feed.range) || "A1:F100").trim();
  const vals = await httpJson(
    feishuBase() + "/open-apis/sheets/v2/spreadsheets/" + encodeURIComponent(sheetToken) + "/values/" + range,
    { headers },
  );
  const rows = vals.json && vals.json.data && vals.json.data.valueRange && vals.json.data.valueRange.values;
  const items = rowsToItems(rows, { filter: (feed && feed.filter) || null });
  if (!vals.ok || !items.length) {
    return { ok: false, error: "feishu_sheet_empty_" + String((vals && vals.status) || "?") };
  }
  return {
    ok: true,
    kind: "feishu_sheet",
    sheet_token: sheetToken,
    title: title || ("飞书表格 " + sheetToken.slice(0, 6)),
    url: raw || ("https://feishu.cn/sheets/" + sheetToken),
    items,
  };
}

async function fetchFeishuBitable(feed) {
  const raw = String((feed && (feed.url || feed.token)) || "").trim();
  const parsed = parseFeishuBitable(raw);
  const appToken = String((feed && feed.app_token) || parsed.app_token);
  const tableId = String((feed && feed.table_id) || parsed.table_id);
  if (!appToken || !tableId) return { ok: false, error: "feishu_bitable_token_unparsed" };
  const auth = await feishuAccessToken();
  if (!auth.ok) return { ok: false, error: auth.error };
  const headers = { Authorization: "Bearer " + auth.token };
  const res = await httpJson(
    feishuBase() + "/open-apis/bitable/v1/apps/" + encodeURIComponent(appToken) +
      "/tables/" + encodeURIComponent(tableId) + "/records/search",
    { method: "POST", headers, body: JSON.stringify({ page_size: 100 }) },
  );
  const records = (res.json && res.json.data && res.json.data.items) || [];
  const filter = parseRowFilter(feed && feed.filter);
  const items = [];
  for (const rec of records) {
    const fields = (rec && rec.fields) || {};
    const parts = [];
    let title = "";
    for (const k of Object.keys(fields)) {
      const v = fields[k];
      const text = Array.isArray(v)
        ? v.map((x) => (x && (x.text || x.name || x.link || "")) || "").join(" / ")
        : (v && typeof v === "object" ? (v.text || v.name || JSON.stringify(v)) : String(v == null ? "" : v));
      const clean = String(text || "").trim();
      if (!clean) continue;
      if (!title) title = clean;
      parts.push(k + "：" + clean);
    }
    if (!parts.length) continue;
    if (filter) {
      const fv = fields[filter.column];
      const ftext = Array.isArray(fv)
        ? fv.map((x) => (x && (x.text || x.name || "")) || "").join(" / ")
        : (fv && typeof fv === "object" ? (fv.text || fv.name || "") : String(fv == null ? "" : fv));
      const hasCol = Object.prototype.hasOwnProperty.call(fields, filter.column);
      if (hasCol && !filter.values.includes(String(ftext).trim())) continue;
    }
    items.push({
      title: title.slice(0, 120),
      summary: parts.join(" · ").slice(0, 600),
      row_hash: sha1(String((rec && rec.record_id) || parts.join("|"))),
    });
  }
  if (!res.ok || !items.length) {
    return { ok: false, error: "feishu_bitable_empty_" + String((res && res.status) || "?") };
  }
  return {
    ok: true,
    kind: "feishu_bitable",
    app_token: appToken,
    table_id: tableId,
    title: String((feed && feed.name) || "飞书多维表格"),
    url: raw || ("https://feishu.cn/base/" + appToken + "?table=" + tableId),
    items,
  };
}

/* 公众号：已发布文章（历史内容）+ 图文数据（阅读/分享/收藏）。
 * 没有 AppID/Secret 就明确报错，不拿本地 0 阅读冒充「访问情况」。
 * 有本地手动记录（wx.js track）时补在缺数据的文章上，来源标「本机记录」。 */
function localWechatMetrics(dataRoot) {
  const dir = path.join(String(dataRoot || "data"), "wechat-mp", "articles");
  const map = new Map();
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return map; }
  for (const name of names) {
    try {
      const met = JSON.parse(fs.readFileSync(path.join(dir, name, "meta.json"), "utf8"));
      const title = String(met.title || "").trim();
      if (!title) continue;
      let last = null;
      try {
        const m = JSON.parse(fs.readFileSync(path.join(dir, name, "metrics.json"), "utf8"));
        const arr = Array.isArray(m.samples) ? m.samples : [];
        last = arr[arr.length - 1] || null;
      } catch (_) { /* 没有 metrics 就是没记过数 */ }
      if (last && Number(last.read || 0) > 0) {
        map.set(title, { read: Number(last.read || 0), share: Number(last.share || 0), fav: Number(last.add_to_fav || 0), from: "本机记录" });
      }
    } catch (_) { /* 单条坏档跳过 */ }
  }
  return map;
}

function wxDate(ts) {
  const n = Number(ts || 0);
  if (!n) return "";
  const ms = n > 1e12 ? n : n * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

async function fetchWechatMp(feed, ctx) {
  let mod = null;
  try { mod = require("./wechat_mp"); } catch (_) { return { ok: false, error: "wechat_mp_missing" }; }
  const dataRoot = String((ctx && ctx.dataRoot) || "data");
  const env = Object.assign({}, process.env);
  if (feed && feed.appid) env.BITBOT_WX_MP_APPID = String(feed.appid);
  if (feed && feed.secret) env.BITBOT_WX_MP_SECRET = String(feed.secret);
  const mp = mod.createWechatMp({ dataRoot, env });
  if (!mp.hasCredentials()) {
    return {
      ok: false,
      error: "wechat_no_credentials",
      hint: "公众号 AppID/AppSecret 没配：设置 → 连接应用 → 微信公众号，或写进 hosts/desktop/.env.local 的 BITBOT_WX_MP_APPID / BITBOT_WX_MP_SECRET",
    };
  }
  const days = Math.max(1, Math.min(30, Number(feed && feed.days) || 7));
  const end = String((ctx && ctx.day) || new Date().toISOString().slice(0, 10));
  const start = new Date(new Date(end + "T00:00:00Z").getTime() - (days - 1) * 86400000).toISOString().slice(0, 10);
  const pub = await mp.freepublishList(0, 20, 1);
  if (!pub.ok) {
    return { ok: false, error: "wechat_publish_" + String(pub.code || pub.errcode || "failed"), hint: pub.hint || pub.errmsg || "" };
  }
  const statMap = new Map();
  let statsErr = "";
  const stats = await mp.articleTotal(start, end);
  if (stats.ok) {
    for (const it of stats.list || []) {
      const news = Array.isArray(it.news_item) ? it.news_item : [it];
      for (const n of news) {
        const t = String((n && n.title) || "").trim();
        if (!t) continue;
        const cur = statMap.get(t) || { read: 0, share: 0, fav: 0, from: "图文数据" };
        cur.read += Number(n.int_page_read_count || n.ori_page_read_count || 0);
        cur.share += Number(n.share_count || n.total_share_count || 0);
        cur.fav += Number(n.add_to_fav_count || 0);
        statMap.set(t, cur);
      }
    }
  } else {
    statsErr = String(stats.hint || stats.errmsg || stats.code || "stats_failed");
  }
  const local = localWechatMetrics(dataRoot);
  const items = [];
  const titles = new Set();
  for (const rec of pub.items || []) {
    const news = (rec && rec.content && rec.content.news_item) || [];
    for (const n of news) {
      const title = String((n && n.title) || "").trim();
      if (!title || titles.has(title)) continue;
      titles.add(title);
      const st = statMap.get(title) || local.get(title) || null;
      const bits = [];
      if (st) bits.push("阅读 " + st.read, "分享 " + st.share, "收藏 " + st.fav, "来源 " + (st.from || "图文数据"));
      bits.push("发布 " + (wxDate(n.update_time || rec.update_time) || "未知"));
      items.push({
        title,
        url: String((n && n.url) || ""),
        summary: bits.join(" · ").slice(0, 600),
        published_at: (wxDate(n.update_time || rec.update_time) || end) + "T00:00:00.000Z",
        article_id: String(rec.article_id || ""),
        stat: st,
      });
    }
  }
  if (items.length) {
    const withStat = items.filter((x) => x.stat);
    const totalRead = withStat.reduce((a, b) => a + Number(b.stat.read || 0), 0);
    const top = withStat.slice().sort((a, b) => Number(b.stat.read || 0) - Number(a.stat.read || 0))[0];
    items.unshift({
      title: "公众号近 " + days + " 天经营概览",
      url: "",
      digest: true,
      summary: "发文 " + items.length + " 篇 · 总阅读 " + totalRead +
        " · 篇均 " + (withStat.length ? Math.round(totalRead / withStat.length) : 0) +
        (top ? " · 最高《" + top.title + "》" + Number(top.stat.read || 0) : "") +
        (statsErr ? " · 图文数据没取到：" + statsErr : ""),
      published_at: end + "T00:00:00.000Z",
    });
  }
  if (!items.length) return { ok: false, error: "wechat_no_articles" };
  return {
    ok: true,
    kind: "wechat_mp",
    title: String((feed && feed.name) || "公众号"),
    url: String((feed && (feed.url || feed.name)) || "wechat_mp"),
    items,
  };
}

/* 本机存档：公众号还没接官方接口时，「历史内容」至少来自这台机器上真实的稿件。
 * 只读 data/wechat-mp/articles/*：标题/摘要/阶段/（有就）本机记的阅读数。
 * 没有阅读数据就写「无」，不补 0 —— 0 阅读和没数据是两件事。 */
function fetchWechatLocal(feed, ctx) {
  const dataRoot = String((ctx && ctx.dataRoot) || "data");
  const base = path.join(dataRoot, "wechat-mp", "articles");
  let names = [];
  try { names = fs.readdirSync(base); } catch (_) { return { ok: false, error: "wechat_archive_missing" }; }
  const items = [];
  for (const name of names) {
    const dir = path.join(base, name);
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8")); } catch (_) { continue; }
    const title = String((meta && meta.title) || "").trim() || name;
    let stage = "";
    try { stage = String((JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")) || {}).stage || ""); } catch (_) {}
    let metrics = null;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, "metrics.json"), "utf8"));
      const arr = Array.isArray(m.samples) ? m.samples : [];
      metrics = arr[arr.length - 1] || null;
    } catch (_) {}
    const bits = [];
    if (stage) bits.push("阶段 " + stage);
    if (metrics) bits.push("阅读 " + Number(metrics.read || 0), "分享 " + Number(metrics.share || 0), "来源 本机记录");
    else bits.push("阅读 无数据");
    const digest = String((meta && meta.digest) || "").replace(/\s+/g, " ").slice(0, 120);
    if (digest) bits.push(digest);
    items.push({
      title,
      url: "",
      summary: bits.join(" · ").slice(0, 600),
      published_at: String((meta && meta.updated_at) || "").slice(0, 19) + "Z",
      article_id: name,
    });
  }
  if (!items.length) return { ok: false, error: "wechat_archive_empty" };
  items.sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
  return {
    ok: true,
    kind: "wechat_local",
    title: String((feed && feed.name) || "公众号本机存档"),
    url: String((feed && (feed.url || feed.name)) || "wechat_local"),
    items,
  };
}

function feedPaths(dataRoot, roomId, roomTitle) {
  const safe = String(roomTitle || roomId || "room").replace(/[\\/:*?"<>|]/g, "_").slice(0, 60) || "room";
  const dir = path.join(String(dataRoot || "data"), "workspace", safe, "00-materials", "feed");
  return {
    dir,
    seen: path.join(dir, "seen.json"),
    dayFile: (day) => path.join(dir, String(day || new Date().toISOString().slice(0, 10)) + ".jsonl"),
  };
}

function readSeen(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return new Set(Array.isArray(raw) ? raw : []);
  } catch (_) {
    return new Set();
  }
}

function writeSeen(file, set) {
  const arr = [...set].slice(-5000);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(arr), "utf8");
}

/**
 * 拉一遍某个群的信源。
 * @returns {{ok:boolean, room_id:string, fetched:number, added:number, duplicates:number,
 *            sources:Array<{url,name,ok,error?,items,added}>, day:string, file:string}}
 */
async function ingestRoomFeeds(input) {
  const o = input || {};
  const dataRoot = String(o.dataRoot || "data");
  const room = o.room || {};
  const feeds = Array.isArray(o.feeds) ? o.feeds : [];
  const day = String(o.day || new Date().toISOString().slice(0, 10));
  const paths = feedPaths(dataRoot, room.id, room.title);
  const seen = readSeen(paths.seen);
  const sources = [];
  let added = 0;
  let duplicates = 0;
  let fetched = 0;

  if (!feeds.length) {
    return { ok: false, error: "no_feeds", room_id: String(room.id || ""), sources, added: 0, duplicates: 0, fetched: 0 };
  }

  const rows = [];
  /* 今天已经入过的 id：文档类靠它做「当天同版本只入一次」。 */
  const todayIds = new Set(
    readDayItems({ dataRoot, roomId: room.id, roomTitle: room.title, day }).map((x) => x.id),
  );
  for (const feed of feeds) {
    const url = String((feed && feed.url) || "");
    const name = String((feed && (feed.name || feed.url)) || "");
    const tier = String((feed && feed.tier) || "media");
    const kind = String((feed && feed.kind) || "");
    if (kind === "feishu_sheet" || kind === "feishu_bitable") {
      const res2 = kind === "feishu_sheet" ? await fetchFeishuSheet(feed) : await fetchFeishuBitable(feed);
      if (!res2.ok) {
        sources.push({ url, name, ok: false, error: res2.error || "feishu_fetch_failed", items: 0, added: 0 });
        continue;
      }
      let srcAdded = 0;
      for (const it of res2.items) {
        fetched += 1;
        const id = sha1(kind + ":" + (res2.sheet_token || res2.app_token) + ":" + it.row_hash);
        if (seen.has(id)) { duplicates += 1; continue; }
        seen.add(id);
        rows.push({
          id, source: name, tier, kind, feed_url: url,
          title: it.title,
          url: res2.url,
          summary: it.summary,
          published_at: new Date().toISOString(),
          fetched_at: new Date().toISOString(),
          day, room_id: String(room.id || ""),
        });
        srcAdded += 1;
        added += 1;
      }
      sources.push({ url, name, ok: true, items: res2.items.length, added: srcAdded, kind });
      continue;
    }
    if (kind === "wechat_local") {
      const res2 = fetchWechatLocal(feed, { dataRoot, day });
      if (!res2.ok) {
        sources.push({ url, name, ok: false, error: res2.error, items: 0, added: 0 });
        continue;
      }
      let srcAdded = 0;
      for (const it of res2.items) {
        fetched += 1;
        const id = sha1("wxlocal:" + day + ":" + (it.article_id || it.title));
        if (seen.has(id)) { duplicates += 1; continue; }
        seen.add(id);
        rows.push({
          id, source: name, tier, kind: "wechat_local", feed_url: url,
          title: String(it.title || "").slice(0, 200),
          url: String(it.url || ""),
          summary: String(it.summary || "").slice(0, 600),
          published_at: it.published_at || "",
          fetched_at: new Date().toISOString(),
          day, room_id: String(room.id || ""),
        });
        srcAdded += 1;
        added += 1;
      }
      sources.push({ url, name, ok: true, items: res2.items.length, added: srcAdded, kind: "wechat_local" });
      continue;
    }
    if (kind === "wechat_mp") {
      const res2 = await fetchWechatMp(feed, { dataRoot, day });
      if (!res2.ok) {
        sources.push({ url, name, ok: false, error: res2.error || "wechat_fetch_failed", hint: res2.hint || "", items: 0, added: 0 });
        continue;
      }
      let srcAdded = 0;
      for (const it of res2.items) {
        fetched += 1;
        /* 每天一份快照：同一天重复拉不重复，第二天重新入一份带最新阅读数。 */
        const id = sha1("wxmp:" + day + ":" + (it.article_id || it.title));
        if (seen.has(id)) { duplicates += 1; continue; }
        seen.add(id);
        rows.push({
          id, source: name, tier, kind: "wechat_mp", feed_url: url,
          title: String(it.title || "").slice(0, 200),
          url: String(it.url || ""),
          summary: String(it.summary || "").slice(0, 600),
          published_at: it.published_at || "",
          fetched_at: new Date().toISOString(),
          day, room_id: String(room.id || ""),
        });
        srcAdded += 1;
        added += 1;
      }
      sources.push({ url, name, ok: true, items: res2.items.length, added: srcAdded, kind: "wechat_mp" });
      continue;
    }
    if (kind === "feishu_doc") {
      const doc = await fetchFeishuDoc(feed);
      if (!doc.ok) {
        sources.push({ url, name, ok: false, error: doc.error || "feishu_fetch_failed", items: 0, added: 0 });
        continue;
      }
      fetched += 1;
      const id = sha1("feishu:" + doc.doc_token + ":" + doc.content_hash);
      if (todayIds.has(id) || seen.has(id)) {
        duplicates += 1;
        sources.push({ url, name, ok: true, items: 1, added: 0 });
        continue;
      }
      todayIds.add(id);
      seen.add(id);
      rows.push({
        id,
        source: name,
        tier,
        kind: "feishu_doc",
        feed_url: url,
        title: doc.title.slice(0, 200),
        url: doc.url,
        /* 文档要**保留换行**：压成一行后「1. 2. 3.」的条目边界没了，成员会
           说「没有编号、看不出第几条」（2026-12-05 真跑原话）。 */
        summary: doc.content
          .replace(/\r\n/g, "\n")
          .replace(/[ \t]+/g, " ")
          .replace(/\n{3,}/g, "\n\n")
          .slice(0, 900),
        content_hash: doc.content_hash,
        published_at: new Date().toISOString(),
        fetched_at: new Date().toISOString(),
        day,
        room_id: String(room.id || ""),
      });
      added += 1;
      sources.push({ url, name, ok: true, items: 1, added: 1, kind: "feishu_doc" });
      continue;
    }
    const res = await httpGetText(url);
    if (!res.ok) {
      sources.push({ url, name, ok: false, error: res.error || "fetch_failed", items: 0, added: 0 });
      continue;
    }
    let items = [];
    const text = String(res.text || "").trim();
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        const j = JSON.parse(text);
        const arr = Array.isArray(j) ? j : Array.isArray(j.items) ? j.items : [];
        items = arr.map((x) => ({
          title: stripTags(x && (x.title || x.name)),
          url: String((x && (x.url || x.link)) || ""),
          summary: stripTags(x && (x.summary || x.description || "")).slice(0, 600),
          published_at: x && (x.published_at || x.pubDate) ? new Date(x.published_at || x.pubDate).toISOString() : "",
        }));
      } catch (_) {
        sources.push({ url, name, ok: false, error: "bad_json_feed", items: 0, added: 0 });
        continue;
      }
    } else {
      items = parseFeedItems(text);
    }
    let srcAdded = 0;
    for (const it of items) {
      fetched += 1;
      const id = itemId(it);
      if (!id || seen.has(id)) {
        duplicates += 1;
        continue;
      }
      seen.add(id);
      rows.push({
        id,
        source: name,
        tier,
        title: String(it.title || "").slice(0, 200),
        url: String(it.url || ""),
        summary: String(it.summary || "").slice(0, 600),
        published_at: it.published_at || "",
        fetched_at: new Date().toISOString(),
        day,
        room_id: String(room.id || ""),
      });
      srcAdded += 1;
      added += 1;
    }
    sources.push({ url, name, ok: true, items: items.length, added: srcAdded });
  }

  if (rows.length) {
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.appendFileSync(paths.dayFile(day), rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    writeSeen(paths.seen, seen);
  }
  return {
    ok: true,
    room_id: String(room.id || ""),
    day,
    file: paths.dayFile(day),
    fetched,
    added,
    duplicates,
    sources,
  };
}

/** 读某天的料，按时间倒序。 */
function readDayItems(input) {
  const o = input || {};
  const paths = feedPaths(o.dataRoot, o.roomId, o.roomTitle);
  const day = String(o.day || new Date().toISOString().slice(0, 10));
  const out = [];
  try {
    const text = fs.readFileSync(paths.dayFile(day), "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch (_) { /* 坏行跳过，不让一行拖垮一天 */ }
    }
  } catch (_) {
    return out;
  }
  out.sort((a, b) => String(b.published_at || "").localeCompare(String(a.published_at || "")));
  return out;
}

/**
 * 把今日料压成给模型的一段话（条数与字数硬上限）。
 * 只给「标题 + 来源 + 时间 + 一句摘要 + 链接」，不给全文。
 */
function materialsText(items, opts) {
  const o = opts || {};
  const maxItems = Math.max(1, Math.min(40, Number(o.max_items || DEFAULT_LIMIT.max_items)));
  const maxChars = Math.max(200, Math.min(8000, Number(o.max_chars || DEFAULT_LIMIT.max_chars)));
  const list = (Array.isArray(items) ? items : []).slice(0, maxItems);
  const lines = [];
  let used = 0;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    const summary = String(it.summary || "").replace(/\s+/g, " ").slice(0, 120);
    const line =
      "- [" + String(it.source || "信源") + "] " + String(it.title || "(无标题)") +
      (it.published_at ? " · " + String(it.published_at).slice(0, 10) : "") +
      (summary ? " — " + summary : "") +
      (it.url ? " " + String(it.url) : "");
    if (used + line.length > maxChars) break;
    used += line.length;
    lines.push(line);
  }
  if (!lines.length) return "";
  return [
    "【Host 取回的今日料（" + list.length + " 条，按时间倒序）】",
    "这些是群的信源今天的新条目，链接由 Host 实际抓取时拿到的；直接用它们判断和写作，" +
      "**不要再自己上网抓同一批页面**。",
    ...lines,
    "（只给标题/摘要/链接；要正文再按链接取，或标『待核查』。）",
  ].join("\n");
}

/**
 * 群的信源 → 今日材料。没有绑定或今天没料就返回 null（老行为不变）。
 */
/* 条目能不能喂：信源已撤 ⇒ 不喂；信源有 filter ⇒ 摘要里得真的带那个列值。
 * 只对能认出来源的条目生效；早期没记 feed_url 的老料按 source 名匹配，再不行就放行。 */
function itemPassesFeed(item, feeds) {
  const list = Array.isArray(feeds) ? feeds : [];
  const byUrl = item && item.feed_url ? list.find((f) => f.url === item.feed_url) : null;
  const feed = byUrl || list.find((f) => f.name && f.name === item.source) || null;
  if (!feed) {
    /* 认不出来源：飞书类（文档/表格）说明绑定已撤，不再喂；RSS 老料可能只是改了名，放行。 */
    return !/^feishu_/.test(String((item && item.kind) || ""));
  }
  const filter = parseRowFilter(feed.filter);
  if (!filter) return true;
  const summary = String(item.summary || "");
  return filter.values.some((v) => new RegExp("(?:^| · )" + escapeRe(filter.column) + "：" + escapeRe(v) + "(?: · |$)").test(summary));
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function todayMaterialsFor(input) {
  const o = input || {};
  const room = o.room || {};
  const feeds = (room && Array.isArray(room.feeds)) ? room.feeds : [];
  if (!feeds.length) return null;
  const raw = readDayItems({
    dataRoot: o.dataRoot,
    roomId: room.id,
    roomTitle: room.title,
    day: o.day,
  });
  const items = raw.filter((it) => itemPassesFeed(it, feeds));
  if (!items.length) return null;
  const text = materialsText(items, o);
  if (!text) return null;
  return { text, count: items.length, shown: text.split("\n").filter((l) => l.startsWith("- [")).length };
}

module.exports = {
  itemId,
  parseFeedItems,
  httpGetText,
  ingestRoomFeeds,
  fetchFeishuDoc,
  fetchFeishuSheet,
  fetchFeishuBitable,
  fetchWechatMp,
  fetchWechatLocal,
  localWechatMetrics,
  parseFeishuSheetToken,
  parseRowFilter,
  rowsToItems,
  itemPassesFeed,
  parseFeishuBitable,
  parseFeishuDocToken,
  readDayItems,
  materialsText,
  todayMaterialsFor,
  feedPaths,
};
