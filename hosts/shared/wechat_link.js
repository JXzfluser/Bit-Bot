"use strict";

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.__bitbotWechatLink = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
/**
 * 文章链接：把「我已在后台发表」从一句话变成一份可核的凭证。
 *
 * 为什么要这条（第 91 轮）：
 *   发表这一步一直靠人点一下「我已在后台发表」——账本记的是人说的话，不是证据。
 *   而人发完最后真的会做的一个动作是「复制链接」（分享给谁、发朋友圈、贴群里）。
 *   那就把这一步换掉：把链接粘进来，Bot 打开看一眼——
 *     · 标题对得上我们那篇吗？
 *     · 正文首句（或任取一段 24 字）在页面里吗？
 *   两条都对，才记成已发，同时把 url 落进 publish.json。
 *   这样北极星分子背后有 URL 可查，而不是只有一行 attested.by = "human"。
 *
 * 阅读数抓不到（本轮实测，见 harness/reports/2026-12-15-link-evidence.md）：
 *   公开文章页 3–4MB，正文在，`og:title` 在，但 `read_num` 不在——阅读数由
 *   `getappmsgext` 带签名 + cookie 现取。所以阅读数仍由人看一眼后台填，
 *   链接只负责核实「发出去了、是哪一篇」。别承诺抓不到的。
 *
 * 边界：
 *   · 只认 mp.weixin.qq.com 的文章地址（/s/<sid> 或老式 ?__biz=&mid=&idx=&sn=）。
 *     别的域名一律 not_article —— 别把任意 URL 当凭证。
 *   · 核实要联网。抓不到（超时/被拦）时返回 ok:false，让调用方如实说「没验成」，
 *     不许在没验成的时候记成已发。
 *   · 匹配用归一化后的「连续 24 字」窗口：微信正文会把段落拆开、插图隔断，
 *     拿一整段去匹配必然失败；24 字足够唯一，又不至于跨插图。
 */

const ARTICLE_HOST = "mp.weixin.qq.com";
const SAMPLE_LEN = 24;

/** 从一段分享文案里抠出文章地址。人复制过来的往往是一整段：「标题 + 链接 + 来源」。 */
function pickUrl(text) {
  const s = String(text == null ? "" : text);
  const m = s.match(/https?:\/\/mp\.weixin\.qq\.com\/[^\s"'<>，。、；）)】]+/i);
  if (m) return cleanUrl(m[0]);
  // 有人只粘了 /s/xxxx 这一截
  const half = s.match(/(?:^|\s)(\/s\/[A-Za-z0-9_\-]{6,})(?:\s|$)/);
  if (half) return cleanUrl("https://" + ARTICLE_HOST + half[1]);
  return "";
}

/** 去掉跟踪参数尾巴：`#rd`、`?scene=…`、末尾标点。老式链接的 __biz/mid/idx/sn 要留着。 */
function cleanUrl(u) {
  let out = String(u || "").trim();
  out = out.replace(/[）)\]】>，。、；"'`]+$/g, "");
  out = out.replace(/#.*$/, "");
  const q = out.indexOf("?");
  if (q >= 0) {
    const path = out.slice(0, q);
    const keep = out
      .slice(q + 1)
      .split("&")
      .filter((kv) => /^(__biz|mid|idx|sn)=/.test(kv));
    out = keep.length ? path + "?" + keep.join("&") : path;
  }
  return out;
}

function isArticleUrl(u) {
  const s = String(u || "");
  if (!/^https?:\/\//i.test(s)) return false;
  let host = "";
  try {
    host = new URL(s).hostname.toLowerCase();
  } catch (_) {
    return false;
  }
  if (host !== ARTICLE_HOST) return false;
  return /^\/s(\/|\?|$)/.test(new URL(s).pathname + (new URL(s).search ? "?" : ""));
}

/** 归一化：全角转半角、只留中日韩与字母数字，用来比标题和正文。 */
function squash(s) {
  let t = String(s == null ? "" : s);
  try {
    t = t.normalize("NFKC");
  } catch (_) {}
  return t.replace(/[\s\u00a0\u3000]+/g, "").replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "").toLowerCase();
}

function decodeEntities(s) {
  return String(s == null ? "" : s)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d) => {
      const n = Number(d);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    })
    .replace(/&amp;/g, "&");
}

/** 极简 html → 文本：去掉 script/style，标签换成空格，解实体。 */
function htmlToText(html) {
  let h = String(html == null ? "" : html);
  h = h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  h = h.replace(/<[^>]+>/g, " ");
  return decodeEntities(h);
}

/** 标题是否同一条：归一化后相等，或一方包含另一方（我们本地标题常被截断）。 */
function sameTitle(a, b) {
  const x = squash(a);
  const y = squash(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const min = Math.min(x.length, y.length);
  if (min < 6) return false;
  return x.indexOf(y) >= 0 || y.indexOf(x) >= 0;
}

/**
 * 从一篇正文里取一段「够唯一、又不跨插图」的样本：取归一化正文的中段 24 字。
 * @param {string} text 纯文本（draft/article 都行）
 */
function sampleOf(text, len) {
  const n = Math.max(12, Number(len) || SAMPLE_LEN);
  const t = squash(text);
  if (t.length <= n) return t;
  const start = Math.max(0, Math.floor(t.length / 2) - Math.floor(n / 2));
  return t.slice(start, start + n);
}

function metaOf(html) {
  const h = String(html == null ? "" : html);
  const pick = (re) => {
    const m = h.match(re);
    return m ? decodeEntities(String(m[1] || "")).trim() : "";
  };
  const title =
    pick(/property=["']og:title["']\s+content=["']([^"']*)["']/i) ||
    pick(/var\s+msg_title\s*=\s*["']([^"']*)["']/i) ||
    pick(/<span[^>]*class=["'][^"']*js_title_inner[^"']*["'][^>]*>([\s\S]{0,200}?)<\/span>/i) ||
    pick(/<title[^>]*>([\s\S]{0,200}?)<\/title>/i);
  return {
    title,
    biz: pick(/var\s+biz\s*=\s*["']([^"']*)["']/i),
    mid: pick(/var\s+mid\s*=\s*["']?(\d+)/i),
    idx: pick(/var\s+idx\s*=\s*["']?(\d+)/i),
    msg_link: pick(/var\s+msg_link\s*=\s*["']([^"']*)["']/i),
    publish_time: pick(/var\s+publish_time\s*=\s*["']([^"']*)["']/i),
    deleted: /该内容已被发布者删除|此内容因违规无法查看|该公众号已迁移|内容已被删除/.test(h),
  };
}

/**
 * 打开链接看一眼。返回结构化证据，不在这里下「发没发」的结论（那是调用方和人的事）。
 * @param {string} url
 * @param {{fetchImpl?:Function, timeoutMs?:number, expectSample?:string}} [opt]
 * @returns {Promise<{ok:boolean, code:string, url:string, title?:string, biz?:string,
 *                    mid?:string, idx?:string, at?:string, http?:number,
 *                    sample_found?:boolean, bytes?:number, hint?:string}>}
 */
async function verify(url, opt) {
  const o = opt && typeof opt === "object" ? opt : {};
  const target = cleanUrl(url);
  const at = new Date().toISOString();
  if (!isArticleUrl(target)) {
    return { ok: false, code: "not_article", url: target, at, hint: "这不是公众号文章地址（只认 mp.weixin.qq.com/s/…）" };
  }
  const f = typeof o.fetchImpl === "function" ? o.fetchImpl : typeof fetch === "function" ? fetch : null;
  if (!f) return { ok: false, code: "no_fetch", url: target, at, hint: "当前环境没有 fetch" };
  const timeoutMs = Math.max(3000, Number(o.timeoutMs) || 12000);
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  let res = null;
  let html = "";
  try {
    res = await f(target, {
      signal: ctl ? ctl.signal : undefined,
      redirect: "follow",
      headers: {
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        "accept-language": "zh-CN,zh;q=0.9",
      },
    });
    html = await res.text();
  } catch (err) {
    if (timer) clearTimeout(timer);
    const msg = String((err && err.message) || err);
    const aborted = /abort/i.test(msg);
    return { ok: false, code: aborted ? "timeout" : "net_error", url: target, at, hint: aborted ? "打开超时（" + timeoutMs + "ms）" : msg };
  }
  if (timer) clearTimeout(timer);
  const http = Number(res && res.status) || 0;
  const meta = metaOf(html);
  if (meta.deleted) return { ok: false, code: "deleted", url: target, at, http, bytes: html.length, hint: "这个链接打不开内容（已删除或被拦）" };
  if (!meta.title) return { ok: false, code: "no_title", url: target, at, http, bytes: html.length, hint: "页面里没读到标题 —— 可能不是文章页" };
  const out = {
    ok: true,
    code: "ok",
    url: target,
    at,
    http,
    bytes: html.length,
    title: meta.title,
    biz: meta.biz,
    mid: meta.mid,
    idx: meta.idx,
    publish_time: meta.publish_time,
  };
  const expect = String(o.expectSample || "").trim();
  if (expect) {
    const hay = squash(htmlToText(html));
    out.sample_found = hay.indexOf(squash(expect)) >= 0;
  }
  return out;
}

return {
  ARTICLE_HOST,
  SAMPLE_LEN,
  pickUrl,
  cleanUrl,
  isArticleUrl,
  squash,
  htmlToText,
  sameTitle,
  sampleOf,
  metaOf,
  verify,
};
});