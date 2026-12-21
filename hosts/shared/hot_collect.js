"use strict";

/**
 * hot_collect.js — 热点采集适配（第 261 轮）：把「一个热点源」落到 events.json。
 *
 * 背景：第 260 轮 `hot_events.js` 只算热榜、`cockpit_sources.hot` 只读
 * `<dataRoot>/wechat-mp/hot/events.json`；没有任何东西产出这个文件，AI 热点卡永远空态。
 * 本轮补上「源 → 条目 → 事件」这一段，让用户配一个 RSS / Atom / JSON 源就能出热榜。
 *
 * 口径（沿用 AIHOT 的「事件 = 同一件事的多个独立来源报道」）：
 *   - 一个源 = sources.json 里的一条 {name, url, kind?, tier?}；kind 默认 editorial（编辑精选），
 *     可标 signal（一般信号）；tier 只留痕不参与计算。
 *   - 每个源抓回文本 → RSS/Atom（复用 feed_ingest.parseFeedItems）或 JSON
 *     （数组 / {items:[…]} / {events:[…]} 三种形状）。
 *   - 归并是**确定性**的：同一归一化标题，或条目自带 event 键（JSON 源已预聚簇）→ 同一事件。
 *     语义聚簇（模型判断「同一件事 / 后续 / 两件事」）不在本轮：不假装能判断，宁可少归。
 *   - 时间：用条目发布时间；没有发布时间的条目按抓取时间记（诚实：抓取时它刚出现）。
 *   - 合并：与既有 events.json 合并（同事件 id 合参与者，同 source + 同 url + 同刻去重），
 *     48 小时窗口外的参与者丢掉，窗口外的事件顺带清掉；最多保留 200 个事件。
 *   - 一个源坏了不拖垮整轮：逐源记健康度 {name, ok, count, error}；全部失败才 ok:false，
 *     且**不覆盖**既有 events.json。
 *   - 不联网除非显式调用 collectHot；不自动定时；不引入任何第三方依赖。
 *
 * 纯数据逻辑全部函数可单测（fetchText 可注入）；落盘只有 writeEvents / collectHot(dryRun:false)。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const feedIngest = require("./feed_ingest");
const hotEvents = require("./hot_events");

const SOURCES_SCHEMA = "bitbot.hot.sources/v1";
const EVENTS_SCHEMA = "bitbot.hot.events/v1";
const MAX_EVENTS = 200;
const MAX_ITEMS_PER_SOURCE = 60;
const FUTURE_SKEW_MS = 5 * 60 * 1000;

/* ---------------- 路径与基础工具 ---------------- */

function hotPaths(dataRoot) {
  const dir = path.join(String(dataRoot || ""), "wechat-mp", "hot");
  return { dir, sources: path.join(dir, "sources.json"), events: path.join(dir, "events.json") };
}

/** 标题归一化键：全角转半角、小写、去掉空白与标点符号。 */
function normKey(text) {
  let s = String(text == null ? "" : text);
  s = s.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, " ");
  try {
    s = s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
  } catch (_) {
    s = s.toLowerCase().replace(/[\s\-_.,，。！？、：；"'“”‘’（）()【】\[\]《》<>!?]+/g, "");
  }
  return s;
}

function normUrl(url) {
  let s = String(url || "").trim();
  if (!s) return "";
  s = s.replace(/[?#].*$/, "").replace(/\/+$/, "");
  return s.toLowerCase();
}

function shortId(key) {
  return "ev-" + crypto.createHash("sha1").update(String(key)).digest("hex").slice(0, 10);
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

/* ---------------- 源配置 ---------------- */

function normalizeSourcesDetail(raw) {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.sources) ? raw.sources : []);
  const sources = [];
  const dropped = [];
  const seen = new Set();
  for (const s of list) {
    if (!s || typeof s !== "object") { dropped.push("不是对象的一条"); continue; }
    const name = String(s.name != null ? s.name : s.source != null ? s.source : "").trim();
    const url = String(s.url || "").trim();
    if (!name) { dropped.push("缺名称"); continue; }
    if (!/^https?:\/\//i.test(url)) { dropped.push(name + "：地址不是 http(s)"); continue; }
    if (seen.has(url)) { dropped.push(name + "：地址重复"); continue; }
    seen.add(url);
    sources.push({ name, url, kind: s.kind === "signal" ? "signal" : "editorial", tier: String(s.tier || "").trim() });
  }
  return { sources, dropped };
}

/** 读 sources.json：缺文件 → no_sources；坏 JSON / 没有可用源 → bad_config。 */
function readSources(dataRoot) {
  const p = hotPaths(dataRoot).sources;
  if (!fs.existsSync(p)) {
    return {
      ok: false,
      code: "no_sources",
      sources: [],
      dropped: [],
      error: "还没有配置热点源：加一个 RSS 或 JSON 源（名称 + 地址）后再抓取",
    };
  }
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) {
    return { ok: false, code: "bad_config", sources: [], dropped: [], error: "热点源配置不是合法 JSON，改好后再试" };
  }
  const { sources, dropped } = normalizeSourcesDetail(raw);
  if (!sources.length) {
    return {
      ok: false,
      code: "bad_config",
      sources: [],
      dropped,
      error: "热点源配置里没有可用的源：每条要有名称和 http(s) 地址",
    };
  }
  return { ok: true, code: "ok", sources, dropped, error: null };
}

/** 追加一个源并落盘 sources.json；同地址已存在返回 added:false（幂等）。 */
function addSource(dataRoot, input) {
  const name = String((input && input.name) || "").trim();
  const url = String((input && input.url) || "").trim();
  if (!name) return { ok: false, error: "缺 --name（源名称）" };
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: "--url 要以 http:// 或 https:// 开头" };
  const p = hotPaths(dataRoot).sources;
  let raw = null;
  if (fs.existsSync(p)) {
    try { raw = JSON.parse(fs.readFileSync(p, "utf8")); } catch (_) { return { ok: false, error: "现有的源配置文件不是合法 JSON，先修好再加" }; }
  }
  const cur = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.sources) ? raw.sources : []);
  const { sources } = normalizeSourcesDetail(cur);
  if (sources.some((s) => s.url === url)) return { ok: true, added: false, sources, error: null };
  const next = sources.concat([{ name, url, kind: input && input.kind === "signal" ? "signal" : "editorial", tier: String((input && input.tier) || "").trim() }]);
  writeJsonAtomic(p, { schema: SOURCES_SCHEMA, sources: next });
  return { ok: true, added: true, sources: next, error: null };
}

/** 按名称或地址删一个源；找不到返回 removed:false。 */
function removeSource(dataRoot, key) {
  const k = String(key || "").trim();
  if (!k) return { ok: false, removed: false, error: "缺 --name 或 --url" };
  const p = hotPaths(dataRoot).sources;
  if (!fs.existsSync(p)) return { ok: true, removed: false, sources: [], error: null };
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(p, "utf8")); } catch (_) { return { ok: false, removed: false, error: "现有的源配置文件不是合法 JSON" }; }
  const cur = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.sources) ? raw.sources : []);
  const { sources } = normalizeSourcesDetail(cur);
  const next = sources.filter((s) => s.name !== k && s.url !== k);
  if (next.length === sources.length) return { ok: true, removed: false, sources, error: null };
  writeJsonAtomic(p, { schema: SOURCES_SCHEMA, sources: next });
  return { ok: true, removed: true, sources: next, error: null };
}

/* ---------------- 抓回文本 → 条目 ---------------- */

function cleanItem(raw, base) {
  if (!raw || typeof raw !== "object") return null;
  const title = String(raw.title || raw.name || "").trim();
  if (!title) return null;
  const atRaw = raw.at != null ? raw.at : raw.publishedAt != null ? raw.publishedAt : raw.published_at != null ? raw.published_at : "";
  const atMs = hotEvents.toMs(atRaw);
  return {
    title,
    url: String(raw.url || raw.link || "").trim(),
    at: Number.isFinite(atMs) ? new Date(atMs).toISOString() : "",
    event: raw.event != null ? String(raw.event).trim() : "",
    source: String(raw.source || base.source).trim(),
    kind: raw.kind === "signal" ? "signal" : raw.kind === "editorial" ? "editorial" : base.kind,
    tier: String(raw.tier || base.tier || "").trim(),
  };
}

function itemsFromJson(j, base) {
  /* {events:[…]}：源侧已聚簇（参与者带各自来源）；其余形状当「文章条目」看。 */
  if (j && typeof j === "object" && !Array.isArray(j) && Array.isArray(j.events)) {
    const out = [];
    for (const ev of j.events) {
      if (!ev || typeof ev !== "object") continue;
      const evKey = String(ev.id || ev.event || ev.title || "").trim();
      const parts = Array.isArray(ev.participants) ? ev.participants : [];
      if (parts.length) {
        for (const p of parts) {
          if (!p || typeof p !== "object") continue;
          const it = cleanItem({
            title: ev.title,
            url: p.url || ev.url || "",
            at: p.at != null ? p.at : (p.publishedAt != null ? p.publishedAt : (p.published_at != null ? p.published_at : "")),
            event: evKey,
            source: p.source || p.name || base.source,
            kind: p.kind,
            tier: p.tier,
          }, base);
          if (it) out.push(it);
        }
      } else {
        const it = cleanItem({
          title: ev.title,
          url: ev.url || "",
          at: ev.at != null ? ev.at : (ev.publishedAt != null ? ev.publishedAt : (ev.published_at != null ? ev.published_at : "")),
          event: evKey,
        }, base);
        if (it) out.push(it);
      }
    }
    return out.slice(0, MAX_ITEMS_PER_SOURCE);
  }
  /* 第 286 轮：预聚簇「热点条目」JSON —— {items:[{title, sourceNames:[…], latestAt, links:{original}}]}
     （如 AIHOT /api/v1/hot-topics 形状）。每条 item 已是「一个事件 + 多来源」，展开成参与者；
     事件键优先 storyPublicId → id → title；来源名取 sourceNames（去重），kind/tier 沿用源配置。 */
  const preClustered = (it) => it && typeof it === "object" && Array.isArray(it.sourceNames) && it.sourceNames.length > 0 && String(it.title || "").trim();
  if (j && typeof j === "object" && !Array.isArray(j) && Array.isArray(j.items) && j.items.some(preClustered)) {
    const out = [];
    for (const it of j.items) {
      if (!preClustered(it)) continue;
      const names = [...new Set(it.sourceNames.map((x) => String(x || "").trim()).filter(Boolean))];
      if (!names.length) continue;
      const evKey = String(it.storyPublicId || it.id || it.title || "").trim();
      const link = it.links && typeof it.links === "object" ? it.links : {};
      const url = String(link.original || link.story || link.aihot || it.url || "").trim();
      const at = it.latestAt != null ? it.latestAt : (it.at != null ? it.at : (it.publishedAt != null ? it.publishedAt : ""));
      for (const nm of names) {
        const c = cleanItem({ title: it.title, url, at, event: evKey, source: nm }, base);
        if (c) out.push(c);
      }
    }
    return out.slice(0, MAX_ITEMS_PER_SOURCE);
  }
  const list = Array.isArray(j) ? j : (j && Array.isArray(j.items) ? j.items : []);
  const out = [];
  for (const it of list) {
    const c = cleanItem(it, base);
    if (c) out.push(c);
  }
  return out.slice(0, MAX_ITEMS_PER_SOURCE);
}

/**
 * 把一段源文本解析成条目：JSON 三种形状 / RSS 2.0 / Atom。
 * 解析不出东西回 []（由调用方记该源健康度失败，不抛）。
 */
function parseHotPayload(text, cfg) {
  const src = String(text == null ? "" : text).trim();
  if (!src) return [];
  const base = {
    source: String((cfg && cfg.name) || "").trim(),
    kind: cfg && cfg.kind === "signal" ? "signal" : "editorial",
    tier: String((cfg && cfg.tier) || "").trim(),
  };
  const head = src[0];
  if (head === "{" || head === "[") {
    let j = null;
    try { j = JSON.parse(src); } catch (_) { j = null; }
    if (j) return itemsFromJson(j, base);
  }
  let raw = [];
  try { raw = feedIngest.parseFeedItems(src) || []; } catch (_) { raw = []; }
  const out = [];
  for (const it of raw) {
    const c = cleanItem({ title: it.title, url: it.url, at: it.published_at || "" }, base);
    if (c) out.push(c);
    if (out.length >= MAX_ITEMS_PER_SOURCE) break;
  }
  return out;
}

/* ---------------- 条目 → 事件（确定性归并） ---------------- */

/**
 * 归并键：条目自带 event 键 → `event:<归一化键>`；否则 `title:<归一化标题>`。
 * 同一个键下的条目进同一个事件，参与者去重键 = source + 归一化 URL + 时间戳。
 */
function clusterItems(items, opts) {
  const nowMs = opts && Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  const groups = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== "object") continue;
    const title = String(it.title || "").trim();
    if (!title) continue;
    const evKey = it.event ? "event:" + normKey(it.event) : "";
    const key = evKey || "title:" + normKey(title);
    if (!key || key === "title:") continue;
    let g = groups.get(key);
    if (!g) {
      g = { key, title, url: "", parts: new Map() };
      groups.set(key, g);
    }
    if (!g.url && it.url) g.url = String(it.url).trim();
    const source = String(it.source || "").trim();
    if (!source) continue;
    let atMs = hotEvents.toMs(it.at);
    if (!Number.isFinite(atMs)) atMs = nowMs;
    if (atMs > nowMs + FUTURE_SKEW_MS) atMs = nowMs;
    const kind = it.kind === "signal" ? "signal" : "editorial";
    const tier = String(it.tier || "");
    const pk = source + "|" + normUrl(it.url) + "|" + atMs;
    const cur = g.parts.get(pk);
    if (!cur || (cur.kind === "signal" && kind === "editorial")) {
      g.parts.set(pk, { source, at: new Date(atMs).toISOString(), kind, tier });
    }
  }
  const out = [];
  for (const g of groups.values()) {
    if (!g.parts.size) continue;
    out.push({ id: shortId(g.key), title: g.title, url: g.url, participants: Array.from(g.parts.values()) });
  }
  return out;
}

function participantKey(p) {
  return String(p.source) + "|" + String(p.at);
}

/**
 * 合并既有事件与本次事件：按事件 id 合参与者（同 source + 同刻去重，editorial 优先），
 * 窗口内（atMs - windowHours…now + 5 分钟）以外的参与者丢掉；没参与者的事件丢掉；
 * 最多保留 MAX_EVENTS 个事件（按最近报道时间倒序）。
 */
function mergeEvents(existing, incoming, opts) {
  const nowMs = opts && Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  const windowHours = opts && Number(opts.windowHours) > 0 ? Number(opts.windowHours) : hotEvents.HEAT_WINDOW_HOURS;
  const since = nowMs - windowHours * 3600 * 1000;
  const byId = new Map();
  function addOne(ev) {
    if (!ev || typeof ev !== "object") return;
    const title = String(ev.title || "").trim();
    if (!title) return;
    const id = String(ev.id || "").trim() || shortId("title:" + normKey(title));
    let g = byId.get(id);
    if (!g) {
      g = { id, title, url: String(ev.url || "").trim(), parts: new Map() };
      byId.set(id, g);
    }
    if (!g.url && ev.url) g.url = String(ev.url).trim();
    for (const p of Array.isArray(ev.participants) ? ev.participants : []) {
      if (!p || typeof p !== "object") continue;
      const source = String(p.source || p.name || "").trim();
      const atMs = hotEvents.toMs(p.at != null ? p.at : p.publishedAt);
      if (!source || !Number.isFinite(atMs)) continue;
      if (atMs < since || atMs > nowMs + FUTURE_SKEW_MS) continue;
      const kind = p.kind === "signal" ? "signal" : "editorial";
      const pk = source + "|" + atMs;
      const cur = g.parts.get(pk);
      if (!cur || (cur.kind === "signal" && kind === "editorial")) {
        g.parts.set(pk, { source, at: new Date(atMs).toISOString(), kind, tier: String(p.tier || "") });
      }
    }
  }
  for (const ev of Array.isArray(existing) ? existing : []) addOne(ev);
  for (const ev of Array.isArray(incoming) ? incoming : []) addOne(ev);
  const out = [];
  for (const g of byId.values()) {
    if (!g.parts.size) continue;
    const parts = Array.from(g.parts.values()).sort((a, b) => String(a.at).localeCompare(String(b.at)));
    out.push({ id: g.id, title: g.title, url: g.url, participants: parts });
  }
  out.sort((a, b) => latestOf(b) - latestOf(a) || a.id.localeCompare(b.id));
  return out.slice(0, MAX_EVENTS);
}

function latestOf(ev) {
  let m = 0;
  for (const p of Array.isArray(ev && ev.participants) ? ev.participants : []) {
    const t = hotEvents.toMs(p.at);
    if (Number.isFinite(t) && t > m) m = t;
  }
  return m;
}

/* ---------------- 读既有 events.json ---------------- */

function readEventsFile(dataRoot) {
  const p = hotPaths(dataRoot).events;
  if (!dataRoot || !fs.existsSync(p)) return { ok: true, events: [], list: [], error: null };
  let parsed = null;
  try { parsed = JSON.parse(fs.readFileSync(p, "utf8")); } catch (_) { return { ok: false, events: [], list: [], error: "现有的热点数据文件不是合法 JSON（抓取会重建它）" }; }
  const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.events) ? parsed.events : []);
  const events = [];
  for (const raw of list) {
    const ev = hotEvents.normalizeEvent(raw);
    if (!ev) continue;
    events.push({ id: ev.id, title: ev.title, url: ev.url, participants: ev.participants.map((p) => ({ source: p.source, at: new Date(p.at).toISOString(), kind: p.kind, tier: p.tier })) });
  }
  return { ok: true, events, list, error: null };
}

/* ---------------- 抓取错误人话化 ---------------- */

function humanFetchError(code) {
  const s = String(code || "").trim();
  if (!s) return "抓取失败";
  if (s === "timeout") return "抓取超时";
  if (s === "bad_url") return "源地址格式不对";
  const m = /^http_(\d+)$/.exec(s);
  if (m) return "源地址返回 " + m[1];
  return "抓取失败（网络不通或地址不可达）";
}

/* ---------------- 主流程 ---------------- */

async function defaultFetch(url, opts) {
  return feedIngest.httpGetText(url, opts);
}

/**
 * 抓取全部已配置的热点源 → 归并 → 与既有事件合并 → 原子写 events.json。
 * 返回统一形状（永不抛）：
 *   { ok, state: "ok"|"warn"|"fail", code, error, sources:[{name, ok, count, error}],
 *     events, incoming, qualified, written, persisted_sources }
 */
async function collectHot(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const dataRoot = String(o.dataRoot || "");
  const nowMs = Number.isFinite(Number(o.nowMs)) ? Number(o.nowMs) : Date.now();
  const base = { sources: [], events: 0, incoming: 0, qualified: 0, written: false };
  if (!dataRoot) return Object.assign({ ok: false, state: "fail", code: "bad_root", error: "缺少数据目录" }, base);
  const rs = readSources(dataRoot);
  if (!rs.ok) {
    return Object.assign({ ok: false, state: rs.code === "no_sources" ? "warn" : "fail", code: rs.code, error: rs.error }, base);
  }
  const fetchText = typeof o.fetchText === "function" ? o.fetchText : defaultFetch;
  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : 8000;
  const fetched = [];
  const health = [];
  for (const cfg of rs.sources) {
    let r = null;
    try {
      r = await fetchText(cfg.url, { timeout_ms: timeoutMs });
    } catch (err) {
      r = { ok: false, error: String((err && err.code) || (err && err.message) || err) };
    }
    if (!r || !r.ok) {
      health.push({ name: cfg.name, ok: false, count: 0, error: humanFetchError(r && r.error) });
      continue;
    }
    const items = parseHotPayload(r.text, cfg);
    if (!items.length) {
      health.push({ name: cfg.name, ok: false, count: 0, error: "源里没有解析到条目" });
      continue;
    }
    health.push({ name: cfg.name, ok: true, count: items.length, error: null });
    for (const it of items) fetched.push(it);
  }
  const okSources = health.filter((h) => h.ok);
  if (!okSources.length) {
    return Object.assign({ ok: false, state: "fail", code: "all_failed", error: "热点源都没抓到内容，稍后再试或检查源地址" }, base, { sources: health });
  }
  const incoming = clusterItems(fetched, { nowMs });
  const prev = readEventsFile(dataRoot);
  /* 既有文件坏了不阻止重建：本次直接覆盖为合法文件；prev_ok:false 由返回值带出。 */
  const merged = mergeEvents(prev.events, incoming, { nowMs });
  const ranked = hotEvents.rankHot(merged, nowMs, { limit: MAX_EVENTS });
  const qualified = ranked.entries.length;
  const payload = {
    schema: EVENTS_SCHEMA,
    updated_at: new Date(nowMs).toISOString(),
    sources: health,
    events: merged,
  };
  let written = false;
  if (!o.dryRun) {
    writeJsonAtomic(hotPaths(dataRoot).events, payload);
    written = true;
  }
  return {
    ok: true,
    state: qualified > 0 ? "ok" : "warn",
    code: "ok",
    error: qualified > 0
      ? null
      : "抓到了内容，但还没有同一件事被 2 个独立来源报道（热榜先空着）",
    sources: health,
    events: merged.length,
    incoming: incoming.length,
    qualified,
    written,
    prev_ok: prev.ok,
  };
}

/** 读 events.json 并出热榜（CLI top 用）；不写盘。 */
function rankFromDisk(dataRoot, opts) {
  const o = opts || {};
  const nowMs = Number.isFinite(Number(o.nowMs)) ? Number(o.nowMs) : Date.now();
  const limit = Number(o.limit) > 0 ? Math.floor(Number(o.limit)) : 10;
  const prev = readEventsFile(dataRoot);
  return hotEvents.rankHot(prev.events, nowMs, { limit });
}

module.exports = {
  SOURCES_SCHEMA,
  EVENTS_SCHEMA,
  MAX_EVENTS,
  MAX_ITEMS_PER_SOURCE,
  hotPaths,
  normKey,
  normUrl,
  normalizeSourcesDetail,
  readSources,
  addSource,
  removeSource,
  parseHotPayload,
  clusterItems,
  mergeEvents,
  readEventsFile,
  collectHot,
  rankFromDisk,
};