"use strict";

/**
 * llm_quota.js — 模型中心「账号与额度」的真相层（第 211 轮）。
 *
 * 为什么需要这一层：上一轮把网关收编进核心服务后，模型页只剩「路由 + 模型」，
 * 没有回答用户最关心的两件事 —— **这是谁家的账号**、**现在还能用多少额度**。
 *
 * 这里把「账号」定义清楚，不发明概念：
 *   - 一家供应商 + 一份凭据 = 一个模型账号。绑定了该家的密钥就是「已登录」，
 *     没绑定就是「未登录」（不拿本地档案冒充模型账号的登录态）。
 *   - 账号登录型（adapter 声明 requiresPublicConfig，例如 WorkBuddy 账号模型）
 *     没有账号授权就只能是 requires_login，绝不假装已登录。
 *
 * 额度只有供应商自己能回答，所以逐家写「查哪儿 + 怎么解析」，查不到就如实说：
 *   - ok          : 供应商余额接口返回了数字；
 *   - signed_out  : 没登录（没密钥），根本没得查；
 *   - requires_login : 账号登录型供应商，还没完成账号授权；
 *   - unsupported : 该供应商没有公开余额接口（只给了控制台，不编数字）；
 *   - error       : 查了但失败（401/超时/形状不认识），带 http 状态或原因。
 *
 * 规格表只写相对路径与解析；绝对地址来自 provider 自己的 base_url（尊重用户改过的
 * 自建端点），不在这里另存一套密钥或端点。
 */

const llmAdapters = require("./llm_adapters");

/** 余额/额度能查的供应商：只写相对路径 + 解析，绝对地址由 base_url 推。 */
const QUOTA_SPECS = Object.freeze({
  deepseek: {
    target: "origin",
    path: "/user/balance",
    console_url: "https://platform.deepseek.com/usage",
    parse(json) {
      const infos = json && Array.isArray(json.balance_infos) ? json.balance_infos : null;
      if (!infos || !infos.length) return null;
      const b = infos[0] || {};
      const total = num(b.total_balance);
      if (total == null) return null;
      return {
        currency: String(b.currency || "CNY"),
        total,
        granted: num(b.granted_balance),
        topped_up: num(b.topped_up_balance),
        available: json.is_available !== false && total > 0,
      };
    },
  },
  moonshot: {
    target: "base",
    path: "/users/me/balance",
    console_url: "https://platform.moonshot.cn/console/account",
    parse(json) {
      const d = json && json.data;
      if (!d) return null;
      const total = num(d.available_balance);
      if (total == null) return null;
      return {
        currency: "CNY",
        total,
        voucher: num(d.voucher_balance),
        cash: num(d.cash_balance),
        available: total > 0,
      };
    },
  },
  openrouter: {
    target: "origin",
    path: "/api/v1/credits",
    console_url: "https://openrouter.ai/settings/credits",
    parse(json) {
      const d = json && json.data;
      if (!d) return null;
      const credits = num(d.total_credits);
      const used = num(d.total_usage);
      if (credits == null && used == null) return null;
      const left = credits == null ? null : round2(credits - (used || 0));
      return {
        currency: "USD",
        total: left,
        credits,
        used,
        available: left == null ? null : left > 0,
      };
    },
  },
});

/** 没有余额接口的供应商：只给「去哪儿看」，不编数字。 */
const CONSOLE_URLS = Object.freeze({
  qwen: "https://bailian.console.aliyun.com/",
  doubao: "https://console.volcengine.com/ark",
  minimax: "https://platform.minimaxi.com/user-center/basic-information/interface-billing",
});

function num(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function originOf(base) {
  try {
    return new URL(String(base || "").trim()).origin;
  } catch (_) {
    return "";
  }
}

/** 只留尾 4 位做「账号标识」；完整密钥不进日志、不进返回值。 */
function maskKey(key) {
  const s = String(key || "").trim();
  if (s.length < 8) return s ? "…" + s.slice(-2) : "";
  return "…" + s.slice(-4);
}

function specFor(providerId) {
  return QUOTA_SPECS[String(providerId || "").toLowerCase()] || null;
}

/** 账号登录型（需要 publicConfig 的适配器）没有授权就是未登录，不查额度。 */
function requiresAccountLogin(provider) {
  const kind = llmAdapters.normalizeAdapterKind(provider && provider.adapter_kind);
  return Boolean(llmAdapters.resolveAdapter(kind).requiresPublicConfig);
}

function quotaUrl(provider, spec) {
  const base = String((provider && provider.base_url) || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  if (spec.target === "base") return base + spec.path;
  const origin = originOf(base);
  return origin ? origin + spec.path : "";
}

function defaultHttpGet(url, headers, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    try {
      const u = new URL(url);
      const lib = u.protocol === "https:" ? require("https") : require("http");
      const req = lib.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port || (u.protocol === "https:" ? 443 : 80),
          path: u.pathname + u.search,
          method: "GET",
          headers: headers || {},
          timeout: Math.max(1000, Number(timeoutMs) || 6000),
        },
        (res) => {
          let data = "";
          res.on("data", (c) => {
            data += c;
            if (data.length > 256 * 1024) data = data.slice(0, 256 * 1024);
          });
          res.on("end", () => {
            let json = null;
            try {
              json = JSON.parse(data);
            } catch (_) {
              json = null;
            }
            done({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json });
          });
        },
      );
      req.on("error", (err) => done({ ok: false, status: 0, error: err.message }));
      req.on("timeout", () => {
        req.destroy();
        done({ ok: false, status: 0, error: "timeout" });
      });
      req.end();
    } catch (err) {
      done({ ok: false, status: 0, error: String((err && err.message) || err) });
    }
  });
}

/**
 * 查一家供应商账号的当前额度。
 * opts.http 可注入（门禁拿它钉住请求头/解析/错误分流，不碰外网）。
 */
async function queryQuota(provider, key, opts) {
  const id = String((provider && provider.id) || "").toLowerCase();
  const label = String((provider && provider.label) || id);
  const hasKey = Boolean(String(key || "").trim());
  const base = {
    provider_id: id,
    label,
    signed_in: hasKey,
    account_hint: hasKey ? maskKey(key) : "",
  };
  const consoleUrl = (specFor(id) && specFor(id).console_url) || CONSOLE_URLS[id] || "";

  if (requiresAccountLogin(provider)) {
    return Object.assign(base, {
      signed_in: false,
      account_hint: "",
      console_url: "",
      quota: { status: "requires_login" },
    });
  }
  if (!hasKey) {
    return Object.assign(base, { console_url: consoleUrl, quota: { status: "signed_out" } });
  }
  const spec = specFor(id);
  if (!spec) {
    return Object.assign(base, { console_url: consoleUrl, quota: { status: "unsupported" } });
  }
  const url = quotaUrl(provider, spec);
  if (!url) return Object.assign(base, { console_url: consoleUrl, quota: { status: "error", error: "no_base_url" } });

  const http = (opts && typeof opts.http === "function" ? opts.http : defaultHttpGet);
  let res;
  try {
    res = await http(
      url,
      { Authorization: "Bearer " + String(key).trim(), Accept: "application/json" },
      (opts && opts.timeoutMs) || 6000,
    );
  } catch (err) {
    res = { ok: false, status: 0, error: String((err && err.message) || err) };
  }
  if (!res || !res.ok) {
    const status = res && res.status ? res.status : 0;
    return Object.assign(base, {
      console_url: consoleUrl,
      quota: { status: "error", error: status ? "http_" + status : String((res && res.error) || "unreachable") },
    });
  }
  const parsed = spec.parse(res.json);
  if (!parsed) {
    return Object.assign(base, { console_url: consoleUrl, quota: { status: "error", error: "unexpected_payload" } });
  }
  return Object.assign(base, {
    console_url: consoleUrl,
    quota: Object.assign({ status: "ok", fetched_at: Date.now() }, parsed),
  });
}

/** 供应商的密钥：与 resolveLlmConfig / llmProviderModels 同一套来源（env 优先，当前 provider 允许用 active 里的）。 */
function keyForProvider(provider, activeCfg) {
  const id = String((provider && provider.id) || "").toLowerCase();
  /* 目录里列表接口回显的是 key_env（catalog 字段名），原始 provider 用 env_key；
     两个都认，否则每家的都退化到全局 BITBOT_LLM_API_KEY ⇒ 一把 key 假装登录了所有家。 */
  const envName = String((provider && (provider.env_key || provider.key_env)) || "BITBOT_LLM_API_KEY");
  const fromEnv = String(process.env[envName] || "").trim();
  if (fromEnv) return fromEnv;
  const activeId = String((activeCfg && activeCfg.provider_id) || "").toLowerCase();
  if (activeId && activeId === id) return String((activeCfg && activeCfg.api_key) || "").trim();
  return "";
}

/**
 * 模型中心「账号与额度」一拍：每家供应商一条，含登录态与额度。
 * 本机网关（gateway）不是供应商账号，不在这里出现。
 */
async function listQuota(providers, activeCfg, opts) {
  const list = (Array.isArray(providers) ? providers : []).filter((p) => p && p.id && !p.gateway);
  const items = await Promise.all(
    list.map((p) => queryQuota(p, keyForProvider(p, activeCfg), opts)),
  );
  return { ok: true, queried_at: Date.now(), items };
}

module.exports = {
  QUOTA_SPECS,
  CONSOLE_URLS,
  specFor,
  maskKey,
  quotaUrl,
  queryQuota,
  listQuota,
  keyForProvider,
};
