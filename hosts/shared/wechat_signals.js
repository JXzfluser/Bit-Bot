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

/* 标题里**可观察**的结构特征。只写看得见的（数字、人称、问句…），
   不猜内容好不好——仓库没有正文，猜了就是编。 */
const TITLE_FEATURES = [
  { id: "number", test: (t) => /[0-9０-９]/.test(t), phrase: "带具体数字" },
  { id: "first_person", test: (t) => /我|咱/.test(t), phrase: "第一人称" },
  { id: "question", test: (t) => /[？?]|为什么|怎么|如何|吗$/.test(t), phrase: "问句/求解" },
  { id: "contrast", test: (t) => /却|但|反而|不是|而是|vs|VS/.test(t), phrase: "有反差/对立" },
  { id: "specific", test: (t) => /[0-9]+\s*(元|块|万|天|年|个月|岁|分钟|小时)/.test(t), phrase: "具体金额或时长" },
  { id: "identity", test: (t) => /县城|小城|农村|宝妈|打工人|程序员|教师|医生|保安|骑手|司机/.test(t), phrase: "身份/地点标签" },
];

function titleFeatures(title) {
  const t = String(title || "");
  return TITLE_FEATURES.filter((f) => f.test(t)).map((f) => f.phrase);
}

function fmtNum(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return (v / 10000).toFixed(v >= 100000 ? 0 : 1) + "万";
  return String(v);
}

/* 一份可直接粘进选题对话的参考。固定包含：倍率、样本量、标题、可拆点、
   不可学项。语气上把「结构」和「题材」分开，避免变成洗稿指令。 */
function briefMarkdown(items) {
  if (!items.length) {
    return "# 对标选题参考\n\n还没有对标信号。先记 1–3 条「粉丝少、阅读高」的样本（倍率 = 阅读 ÷ 粉丝）。\n";
  }
  const lines = [];
  lines.push("# 对标选题参考（只借结构）");
  lines.push("");
  lines.push("> 样本来自手工录入的低粉爆款；倍率 = 阅读 ÷ 粉丝。以下只拆标题与结构，");
  lines.push("> **不复用题材、人设、结论与原文表达**。");
  lines.push("");
  items.forEach((s, i) => {
    const features = titleFeatures(s.title);
    const likeRate = s.read > 0 ? Math.round((Number(s.likes) || 0) / s.read * 1000) / 10 : 0;
    lines.push("## " + (i + 1) + ". ×" + s.ratio + " · " + s.account);
    lines.push("");
    lines.push("- 样本：粉丝 " + fmtNum(s.followers) + " · 阅读 " + fmtNum(s.read) + " · 点赞率 " + likeRate + "%"
      + (s.published_at ? " · " + s.published_at : ""));
    lines.push("- 标题：" + (s.title || "（未记标题）"));
    lines.push("- 可拆：" + (features.length ? features.join("、") : "标题没有明显结构特征，看正文开头怎么起"));
    lines.push("- 不可学：它的题材、当事人身份、具体结论。要换自己的素材重写。");
    lines.push("");
  });
  lines.push("用法：下一批选题时，先回答「这条的钩子是哪一句、为什么让人点」，再写自己的题。");
  lines.push("");
  return lines.join("\n");
}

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


  function brief(opts3 = {}) {
    const limit = Math.min(Math.max(Number(opts3.limit) || 3, 1), 10);
    const all = read().slice().sort((a, b) => (b.ratio - a.ratio) || (b.read - a.read));
    return { total: all.length, markdown: briefMarkdown(all.slice(0, limit)) };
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

  return { file, add, list, brief, remove };
}

module.exports = { createSignalStore, titleFeatures, briefMarkdown };
