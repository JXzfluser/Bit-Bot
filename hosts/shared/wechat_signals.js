"use strict";

/**
 * 对标信号库：只记「低粉出了高阅读」这件事，不做爆款复刻。
 *
 * 一条信号 = 账号粉丝数 + 这篇的阅读/点赞 + 发布时间 + 链接。
 * 核心指标是 **倍率 = 阅读 / 粉丝**：粉丝少、阅读高，说明是内容本身被推了，
 * 不是账号体量带的。复刻题材是抄，拆它的钩子和结构才是学。
 *
 * 数据落 <dataRoot>/wechat-mp/signals.json，人读、可 diff、可手改。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function createSignalStore(opts = {}) {
  const dataRoot = opts.dataRoot;
  if (!dataRoot) throw new Error("wechat_signals: dataRoot 必填");
  const now = opts.now || (() => Date.now());
  const file = path.join(dataRoot, "wechat-mp", "signals.json");

  const read = () => {
    try {
      const d = JSON.parse(fs.readFileSync(file, "utf8"));
      return Array.isArray(d && d.signals) ? d.signals : [];
    } catch (_) {
      return [];
    }
  };
  const write = (signals) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, signals }, null, 2));
    return signals;
  };

  const ratioOf = (readN, fansN) => (fansN > 0 ? Math.round((readN / fansN) * 100) / 100 : 0);

  function add(input) {
    const p = input && typeof input === "object" ? input : {};
    const account = String(p.account || "").trim().slice(0, 60);
    const followers = Math.round(Number(p.followers));
    const readN = Math.round(Number(p.read));
    const likes = Math.round(Number(p.likes) || 0);
    if (!account) return { ok: false, error: "account_required" };
    if (!Number.isFinite(followers) || followers <= 0) return { ok: false, error: "followers_invalid", hint: "粉丝数要大于 0，倍率才有意义" };
    if (!Number.isFinite(readN) || readN < 0) return { ok: false, error: "read_invalid" };
    if (readN < followers) return { ok: false, error: "not_a_hit", hint: "阅读低于粉丝数，不算低粉爆款；宁缺毋滥" };

    const url = String(p.url || "").trim().slice(0, 500);
    const all = read();
    if (url && all.some((s) => s.url === url)) return { ok: false, error: "duplicate_signal", hint: "这条链接已经记过了" };

    const item = {
      id: "sig-" + now().toString(36) + "-" + crypto.randomBytes(3).toString("hex"),
      account,
      title: String(p.title || "").trim().slice(0, 120),
      url,
      followers,
      read: readN,
      likes,
      published_at: String(p.published_at || "").trim().slice(0, 40),
      note: String(p.note || "").trim().slice(0, 300),
      ratio: ratioOf(readN, followers),
      created_at: new Date(now()).toISOString(),
    };
    all.push(item);
    write(all);
    return { ok: true, signal: item, total: all.length };
  }

  function list(opts2 = {}) {
    const limit = Math.min(Math.max(Number(opts2.limit) || 20, 1), 200);
    const all = read()
      .slice()
      .sort((a, b) => (b.ratio - a.ratio) || (b.read - a.read));
    const ratios = all.map((s) => Number(s.ratio) || 0).sort((a, b) => a - b);
    const n = ratios.length;
    const mid = !n ? 0 : (n % 2 ? ratios[(n - 1) / 2] : Math.round(((ratios[n / 2 - 1] + ratios[n / 2]) / 2) * 100) / 100);
    return {
      total: all.length,
      summary: {
        accounts: new Set(all.map((s) => s.account)).size,
        median_ratio: mid,
        max_ratio: ratios.length ? ratios[ratios.length - 1] : 0,
      },
      signals: all.slice(0, limit),
    };
  }

  function remove(id) {
    const key = String(id || "").trim();
    if (!key) return { ok: false, error: "id_required" };
    const all = read();
    const left = all.filter((s) => s.id !== key);
    if (left.length === all.length) return { ok: false, error: "signal_not_found" };
    write(left);
    return { ok: true, removed: key, total: left.length };
  }

  return { file, add, list, remove };
}

module.exports = { createSignalStore };
