"use strict";

/**
 * llm_local_sources.js — 第 220 轮：本机账号 / 本机模型「授权接入」（Magpie 式）。
 *
 * 为什么有它（用户原话）：
 *   「Magpie 是可以把本地有的、通过授权的方式接入过来当当前项目用，比如 workbuddy、豆包
 *     有一些积分，就可以用这个账号下的模型。」
 *
 * Magpie 的做法是从本机已登录的应用/CLI 里**借登录态**，把别处已有的额度接进自己的池子。
 * 这里把「本机来源」做成一等公民，但守住诚实边界：
 *   - 只读本机明文、用户显式点「授权接入」的凭据/服务地址；不破解加密信封、不读应用沙箱 Cookie；
 *   - 读不到的来源如实标 encrypted / sandboxed / not_found，不假装接通；
 *   - 接入后写成一条普通 OpenAI 兼容 provider（providers.json）+ 密钥写 .env.local，
 *     模型池 / 优先规则 / 回退链自动可用，不新增第二套路由。
 *
 * 纯数据 + 纯函数；落盘由 hosts/desktop/ipc/llm.js 负责。状态机：
 *   available     本机发现可用授权，可一键接入
 *   linked        已接入（链接记录在 data/llm/local_links.json）
 *   encrypted     本机已登录，但凭据是加密信封（WorkBuddy）→ 不破解，给替代路径
 *   sandboxed     登录态锁在应用沙箱（豆包桌面端）→ 不读 Cookie，给替代路径
 *   not_logged_in 装了但没登录
 *   not_found     本机没装 / 没有登录文件
 *   down          本机服务没在跑（Ollama / Magpie 网关）
 */

const fs = require("fs");
const path = require("path");

const LINKS_FILE = "local_links.json";

/** 每个来源：id 同时是 UI 的 i18n 后缀（mcLocalName<Id> / mcLocalIcon 由 UI 定）。 */
const SOURCES = Object.freeze([
  {
    id: "workbuddy",
    kind: "credential",
    provider_id: "workbuddy-local",
    env_key: "BITBOT_LLM_WORKBUDDY_LOCAL_API_KEY",
  },
  {
    id: "doubao",
    kind: "credential",
    provider_id: "doubao-local",
    env_key: "BITBOT_LLM_DOUBAO_LOCAL_API_KEY",
  },
  {
    id: "qwen",
    kind: "credential",
    provider_id: "qwen-local",
    env_key: "BITBOT_LLM_QWEN_LOCAL_API_KEY",
  },
  {
    id: "iflow",
    kind: "credential",
    provider_id: "iflow-local",
    env_key: "BITBOT_LLM_IFLOW_LOCAL_API_KEY",
  },
  {
    id: "ollama",
    kind: "service",
    provider_id: "ollama-local",
    env_key: "BITBOT_LLM_OLLAMA_LOCAL_API_KEY",
  },
  {
    id: "magpie",
    kind: "service",
    provider_id: "magpie-local",
    env_key: "BITBOT_LLM_MAGPIE_LOCAL_API_KEY",
  },
]);

function sourceById(id) {
  const k = String(id || "").trim().toLowerCase();
  return SOURCES.find((s) => s.id === k) || null;
}

function expandHome(p, ctx) {
  const home = (ctx && ctx.home) || "";
  return String(p || "").replace(/^~(?=\/|$)/, home);
}

function readJson(file) {
  try {
    if (!fs.existsSync(file)) return { ok: false, reason: "missing" };
    return { ok: true, data: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (_) {
    return { ok: false, reason: "unreadable" };
  }
}

function maskTail(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  return s.length <= 4 ? "****" : "****" + s.slice(-4);
}

/* ── 各来源的纯探测 ─────────────────────────────────────────────────── */

function probeWorkbuddy(ctx) {
  const file = expandHome("~/.workbuddy/auth/workbuddy-desktop.info", ctx);
  const r = readJson(file);
  if (!r.ok) return { state: r.reason === "missing" ? "not_found" : "not_logged_in" };
  const d = r.data || {};
  const acct = d.account || {};
  const auth = d.auth || {};
  const token = auth.accessToken;
  const account = acct.uin ? maskTail(acct.uin) : "";
  if (token && typeof token === "object") {
    /* 加密信封（$wbEncrypted）：不破解。 */
    return { state: "encrypted", account, model: "" };
  }
  if (typeof token === "string" && token.trim()) {
    const base = String(auth.base_url || d.base_url || "").trim();
    if (!base) return { state: "encrypted", account, model: "" }; // 无公开兼容端点，等同不可直连
    return { state: "available", account, base_url: base, api_key: token.trim(), model: String(d.model || "") };
  }
  return { state: "not_logged_in", account };
}

function probeDoubao(ctx) {
  const cookies = expandHome("~/Library/Application Support/Doubao/Default/Cookies", ctx);
  if (fs.existsSync(cookies)) return { state: "sandboxed", account: "" };
  return { state: "not_found" };
}

function probeQwen(ctx) {
  const dir = expandHome("~/.qwen", ctx);
  if (!fs.existsSync(dir)) return { state: "not_found" };
  for (const name of ["settings.json", "oauth_creds.json"]) {
    const r = readJson(path.join(dir, name));
    if (!r.ok || !r.data) continue;
    const d = r.data;
    const key = String(d.apiKey || d.api_key || d.access_token || "").trim();
    const base = String(d.baseUrl || d.base_url || "").trim().replace(/\/$/, "");
    if (key && base) return { state: "available", base_url: base, api_key: key, model: String(d.modelName || d.model || "") };
  }
  return { state: "not_logged_in" };
}

function probeIflow(ctx) {
  const file = expandHome("~/.iflow/settings.json", ctx);
  const r = readJson(file);
  if (!r.ok) return { state: r.reason === "missing" ? "not_found" : "not_logged_in" };
  const d = r.data || {};
  const key = String(d.apiKey || "").trim();
  const base = String(d.baseUrl || "https://apis.iflow.cn/v1").trim().replace(/\/$/, "");
  if (!key) return { state: "not_logged_in" };
  return {
    state: "available",
    base_url: base.replace(/\/v1$/, "") + "/v1",
    api_key: key,
    model: String(d.modelName || "").trim(),
    auth_type: String(d.selectedAuthType || ""),
  };
}

function probeCredential(id, ctx) {
  switch (id) {
    case "workbuddy": return probeWorkbuddy(ctx);
    case "doubao": return probeDoubao(ctx);
    case "qwen": return probeQwen(ctx);
    case "iflow": return probeIflow(ctx);
    default: return { state: "not_found" };
  }
}

/* ── 本机服务型来源（Ollama / Magpie 网关）的探测地址 ───────────────── */

function serviceProbeUrl(id, env) {
  const e = env || {};
  if (id === "ollama") {
    const base = String(e.BITBOT_OLLAMA_BASE_URL || "http://127.0.0.1:11434/v1").trim().replace(/\/$/, "");
    return { base_url: base, url: base.replace(/\/v1$/, "") + "/api/tags", kind: "ollama" };
  }
  if (id === "magpie") {
    const base = String(e.BITBOT_MAGPIE_BASE_URL || "http://127.0.0.1:3425/v1").trim().replace(/\/$/, "");
    return { base_url: base, url: base + "/models", kind: "openai" };
  }
  return null;
}

/** 把本机服务 /api/tags 或 /v1/models 的回包归一成模型名数组（不认识 → []，不编）。 */
function parseServiceModels(id, json) {
  try {
    if (id === "ollama") {
      const list = (json && Array.isArray(json.models) && json.models) || [];
      return list.map((m) => String((m && (m.name || m.model)) || "").trim()).filter(Boolean);
    }
    const list = (json && Array.isArray(json.data) && json.data) || [];
    return list.map((m) => String((m && (m.id || m.name)) || "").trim()).filter(Boolean);
  } catch (_) {
    return [];
  }
}

/**
 * Ollama /api/show 回包 → 这个模型支持工具调用吗？
 *   capabilities 含 "tools" → true；明确列了 capabilities 但不含 → false；认不出 → null（不猜）。
 * 第 264 轮：gemma2:2b 的 capabilities 只有 ["completion"] ⇒ false，模型中心据此提示
 * 「不支持工具调用」，wire 侧据此降级为纯对话。
 */
function showSupportsTools(json) {
  const raw = json && Array.isArray(json.capabilities) ? json.capabilities : null;
  if (!raw) return null;
  const caps = raw.map((x) => String(x || "").trim().toLowerCase()).filter(Boolean);
  if (!caps.length) return null;
  return caps.includes("tools");
}

/**
 * 对比「接入时记下的模型清单」与「本机服务当前清单」，出差异（纯函数、去重、顺序无关）。
 * added = 当前有、旧清单没有；removed = 旧清单有、当前没有；stale = 任一非空。
 * 第 265 轮：Ollama 新拉模型 / 旧模型被删后，linked provider 的 models 不会自动变，
 * 这里只出差异，不写盘；同步动作由 IPC `op:"sync"` 落盘。
 */
function diffModels(linked, live) {
  const l = (Array.isArray(linked) ? linked : []).map((m) => String(m || "").trim()).filter(Boolean);
  const v = (Array.isArray(live) ? live : []).map((m) => String(m || "").trim()).filter(Boolean);
  const lSet = new Set(l);
  const vSet = new Set(v);
  const added = v.filter((m) => !lSet.has(m));
  const removed = l.filter((m) => !vSet.has(m));
  return { added, removed, stale: added.length > 0 || removed.length > 0 };
}

/* ── 链接记录（data/llm/local_links.json） ──────────────────────────── */

function linksPath(dataRoot) {
  return path.join(String(dataRoot || ""), "llm", LINKS_FILE);
}

function emptyLinks() {
  return { version: 1, links: {} };
}

function normalizeLinks(raw) {
  const out = emptyLinks();
  const src = raw && typeof raw === "object" && raw.links && typeof raw.links === "object" ? raw.links : {};
  for (const s of SOURCES) {
    const hit = src[s.id];
    if (!hit || typeof hit !== "object") continue;
    out.links[s.id] = {
      source: s.id,
      provider_id: String(hit.provider_id || s.provider_id),
      linked_at: Number(hit.linked_at) || 0,
      account: String(hit.account || ""),
      base_url: String(hit.base_url || ""),
      model: String(hit.model || ""),
      models: Array.isArray(hit.models) ? hit.models.map(String).filter(Boolean) : [],
    };
  }
  return out;
}

function loadLinks(dataRoot) {
  const p = linksPath(dataRoot);
  if (!fs.existsSync(p)) return emptyLinks();
  try {
    return normalizeLinks(JSON.parse(fs.readFileSync(p, "utf8")));
  } catch (_) {
    return emptyLinks();
  }
}

function saveLinks(dataRoot, links) {
  const p = linksPath(dataRoot);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const body = JSON.stringify(normalizeLinks(links), null, 2);
  const tmp = p + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, body);
  fs.renameSync(tmp, p);
  return p;
}

/* ── 对外：探测全部来源（同步部分 + 服务探测地址） ─────────────────── */

function probeAll(ctx) {
  const c = ctx || {};
  const links = loadLinks(c.dataRoot);
  const out = [];
  for (const s of SOURCES) {
    const link = links.links[s.id];
    if (s.kind === "service") {
      const svc = serviceProbeUrl(s.id, c.env);
      out.push({
        id: s.id, kind: "service", state: "checking", account: "",
        base_url: svc ? svc.base_url : "", models: [],
        link: link || null,
        service: svc,
      });
      continue;
    }
    const p = probeCredential(s.id, c);
    const base = {
      id: s.id, kind: "credential",
      state: link ? (p.state === "available" || p.state === "linked" ? "linked" : "not_logged_in") : p.state,
      account: link ? (link.account || "") : (p.account || ""),
      base_url: p.base_url || "",
      model: p.model || "",
      models: p.model ? [p.model] : [],
      link: link || null,
    };
    out.push(base);
  }
  return out;
}

/** 组装要写入 providers.json 的 provider 行（只读模型清单，不改别的 provider）。 */
function buildProvider(sourceId, probeInfo, opts) {
  const s = sourceById(sourceId);
  if (!s) return { ok: false, error_code: "unknown_source", error: "unknown local source" };
  const info = probeInfo || {};
  const o = opts || {};
  if (s.kind === "service") {
    const models = (Array.isArray(o.models) && o.models.length ? o.models : info.models || []).map(String).filter(Boolean);
    if (!models.length) return { ok: false, error_code: "no_models", error: "no models available" };
    return {
      ok: true,
      source: s.id,
      provider: {
        id: s.provider_id, label: o.label || info.label || s.id, base_url: info.base_url || "",
        model: models[0], models, env_key: s.env_key, api_key: s.id === "ollama" ? "ollama-local" : "local",
      },
    };
  }
  if (!info.api_key || !info.base_url) {
    return { ok: false, error_code: "no_credential", error: "no readable local credential" };
  }
  const model = String(o.model || info.model || "").trim();
  const models = model ? [model] : [];
  return {
    ok: true,
    source: s.id,
    provider: {
      id: s.provider_id, label: o.label || info.label || s.id, base_url: info.base_url,
      model, models, env_key: s.env_key, api_key: info.api_key,
    },
  };
}

module.exports = {
  SOURCES,
  sourceById,
  probeAll,
  probeCredential,
  serviceProbeUrl,
  parseServiceModels,
  showSupportsTools,
  diffModels,
  buildProvider,
  linksPath,
  emptyLinks,
  normalizeLinks,
  loadLinks,
  saveLinks,
  maskTail,
};