"use strict";

/**
 * cockpit_sources.js — 驾驶舱数据源注册表（第 218 轮 / Phase 1 第一步）。
 *
 * 为什么单独一个模块：驾驶舱的卡片只声明「我从哪类源拿数」（widget.source = { kind }），
 * 拉数逻辑按 kind 注册在 SourceRegistry 里 —— 加新数据源不改壳、不改卡片；
 * 主进程 IPC（hosts/desktop/ipc/cockpit.js）与运行时方法（hosts/shared/cockpit_methods.js）
 * 都只调这里，读数只有一份口径。
 *
 * 扩展点：registerSource(kind, { collect(dataRoot) })；collect 返回
 *   { ok, state: "ok"|"warn"|"fail", updatedAt, error, data }
 * collectAll 会把每个源统一包成 { kind, ok, state, updatedAt, error, data }：
 * 失败不抛异常（ok:false + error 文本），界面诚实显示，不伪造数字。
 *
 * 内置：
 *   studio   公众号内容流水线只读快照（草稿箱待发 / 本周已发 / 阅读样本 / 近 7 天漏斗 / 等你拍板）
 *   hot      热点事件热榜只读快照（第 260 轮：读 <dataRoot>/wechat-mp/hot/events.json，
 *            热度口径对齐 AIHOT：48h 窗口 / 24h 半衰期 / 独立来源各算一次，见 hot_events.js）
 *   manual   手动记录：不采集（客户端自己读 widget.items / tiles）
 *   registry 不是采集源：数据源健康卡按 collectAll 的读数自己渲染
 */

const fs = require("fs");
const path = require("path");

const SOURCE_KINDS = ["manual", "studio", "hot"];
const STATES = ["ok", "warn", "fail"];

const registry = new Map();

function registerSource(kind, adapter) {
  const k = String(kind || "").trim();
  if (!k || !adapter || typeof adapter.collect !== "function") return false;
  registry.set(k, { kind: k, collect: adapter.collect });
  return true;
}

function getSource(kind) {
  return registry.get(String(kind || "")) || null;
}

function listSources() {
  return [...registry.keys()];
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function failResult(kind, updatedAt, err) {
  return {
    kind,
    ok: false,
    state: "fail",
    updatedAt,
    error: String((err && err.message) || err || "unknown_error"),
    data: null,
  };
}

function slimRow(r) {
  const o = r && typeof r === "object" ? r : {};
  return {
    id: String(o.id || ""),
    title: String(o.title || ""),
    status: String(o.status || ""),
    detail: String(o.detail || ""),
    brief: String(o.brief || ""),
  };
}

function normTitle(t) {
  return String(t || "").replace(/\s+/g, "").toLowerCase();
}
function draftKey(id) {
  const s = String(id || "");
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return "wx-draft-" + Math.abs(h).toString(36);
}

/** studio 源：公众号内容流水线只读快照（只读 listArticles / statusBoard / funnel / remote-sync.json，不写盘）。 */
function collectStudio(dataRoot) {
  const updatedAt = new Date().toISOString();
  try {
    const { createWechatPipeline } = require("./wechat_pipeline");
    const { readRemoteSync } = require("./wechat_remote_sync");
    const p = createWechatPipeline({ dataRoot });
    const board = p.statusBoard();
    const north = board.north || {};
    const fn = typeof p.funnel === "function" ? p.funnel({ days: 7 }) : { steps: [] };
    const needYouLocal = (board.need_you || []).map((r) => Object.assign(slimRow(r), { you_do: String(r.you_do || "") }));
    /* 第 296 轮：未认证订阅号的发布/阅读接口 48001，但草稿箱接口通。把 remote-sync.json 里的
       草稿箱真数据补进「等你发表」，本地流水线仍保留为 need_you_local / funnel；同标题不重复计数。 */
    const remote = readRemoteSync(dataRoot);
    const remoteDrafts = remote && remote.drafts && remote.drafts.ok && Array.isArray(remote.drafts.items)
      ? remote.drafts.items
      : [];
    const needYou = needYouLocal.slice();
    if (remoteDrafts.length) {
      const seen = new Set(needYou.map((r) => normTitle(r.title)));
      for (const d of remoteDrafts) {
        const title = String(d && d.title || "").trim();
        if (!title || seen.has(normTitle(title))) continue;
        seen.add(normTitle(title));
        needYou.push({
          id: draftKey(d.media_id),
          title,
          status: "等你发表",
          detail: "微信草稿箱里，等你在公众号后台点发表",
          brief: String(d.digest || "").trim(),
          you_do: "open_wechat",
          source: "wechat_remote",
        });
      }
    }
    const botDoing = (board.bot_doing || []).map(slimRow);
    const done = (board.done || []).map(slimRow);
    const steps = (fn.steps || []).map((s) => ({
      key: String(s.key || ""),
      label: String(s.label || ""),
      n: num(s.n),
      rate: s.rate == null ? null : num(s.rate),
    }));
    const reads = fn.reads || {};
    const latest = north.latest_published || null;
    const newReady = north.new_ready_this_week || null;
    /* 第 301 轮：工作台「运营数据」快照（阅读合计/中位数/最高最低/带图对比/建议），
       与 Bot 写稿上下文同一口径（wechat_ops.snapshot）；失败不拖垮 studio 源。 */
    let ops = { ok: false, status: "error", error: "ops_unavailable" };
    try { ops = require("./wechat_ops").snapshot(dataRoot); } catch (err) { ops = { ok: false, status: "error", error: String((err && err.message) || err) }; }
    return {
      kind: "studio",
      ok: true,
      state: "ok",
      updatedAt,
      error: null,
      data: {
        need_you: needYou,
        bot_doing: botDoing,
        done,
        counts: {
          need_you: remoteDrafts.length ? needYou.length : num(board.human_draft_box_count != null ? board.human_draft_box_count : needYou.length),
          need_you_local: needYouLocal.length,
          drafts_remote: remoteDrafts.length,
          drafts_synced_at: remote && remote.synced_at ? String(remote.synced_at) : "",
          machine_ready: num(board.machine_ready_count),
          published_week: num(north.published_this_week),
          reads_n: num(north.reads_n),
          reads_value: north.reads_value == null ? null : num(north.reads_value),
          topics_pool: num(fn.topics_pool),
          stale_reviews: num(fn.stale_reviews),
          window_days: fn.window && fn.window.days ? num(fn.window.days) : 7,
        },
        funnel: {
          steps,
          reads: {
            n: num(reads.n),
            median: reads.median == null ? null : num(reads.median),
            max: reads.max == null ? null : num(reads.max),
          },
          summary: String(fn.summary || ""),
        },
        latest_published: latest ? { id: String(latest.id || ""), title: String(latest.title || "") } : null,
        new_ready_this_week: newReady ? { id: String(newReady.id || ""), title: String(newReady.title || "") } : null,
        headline: String(board.headline || ""),
        ops,
        remote: remote ? {
          synced_at: String(remote.synced_at || ""),
          drafts_ok: Boolean(remote.drafts && remote.drafts.ok),
          drafts_total: num(remote.drafts && remote.drafts.ok ? remote.drafts.total : 0),
          published_ok: Boolean(remote.published_list && remote.published_list.ok),
          stats_ok: Boolean(remote.stats && remote.stats.ok),
          stats_kind: String((remote.stats && remote.stats.kind) || ""),
          published_kind: String((remote.published_list && remote.published_list.kind) || ""),
        } : null,
      },
    };
  } catch (err) {
    return failResult("studio", updatedAt, err);
  }
}

registerSource("studio", { collect: collectStudio });

/** 热点源文件：<dataRoot>/wechat-mp/hot/events.json（数组，或 { events: [] }）。 */
function hotFilePath(dataRoot) {
  return path.join(String(dataRoot), "wechat-mp", "hot", "events.json");
}

/**
 * hot 源（第 260 轮）：热点事件热榜只读快照。
 * 读 <dataRoot>/wechat-mp/hot/events.json → hot_events.rankHot（48h 窗口 / 24h 半衰期 / 独立来源各算一次）。
 * 第 263 轮：data.digest = hot_events.digestHot(entries)，给内容视图「今日 AI 热点摘要」用（确定性，不调模型）。
 * 没有文件或窗口内没有成形事件 → ok:true + state:"warn" + 一句人话（界面诚实空态，不拿失败冒充）；
 * 文件读坏 / 解析失败 → ok:false + state:"fail"。
 */
function collectHot(dataRoot) {
  const updatedAt = new Date().toISOString();
  if (!dataRoot) return failResult("hot", updatedAt, "dataRoot 缺失");
  const { rankHot, digestHot } = require("./hot_events");
  let parsed = null;
  try {
    const file = hotFilePath(dataRoot);
    if (fs.existsSync(file)) parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return failResult("hot", updatedAt, err);
  }
  const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.events) ? parsed.events : []);
  const ranked = rankHot(list, Date.now(), { limit: 20 });
  if (!ranked.entries.length) {
    return {
      kind: "hot",
      ok: true,
      state: "warn",
      updatedAt,
      error: list.length
        ? "热点窗口里还没有成形的事件（同一件事至少 2 个独立来源报道）"
        : "还没有热点数据；接入一个热点源后，这里会按热度列出",
      data: { rule: ranked.rule, at: ranked.at, window_hours: ranked.window_hours, entries: [], counts: { events: list.length, qualified: 0 }, digest: digestHot([]) },
    };
  }
  return {
    kind: "hot",
    ok: true,
    state: "ok",
    updatedAt,
    error: null,
    data: {
      rule: ranked.rule,
      at: ranked.at,
      window_hours: ranked.window_hours,
      entries: ranked.entries,
      counts: { events: list.length, qualified: ranked.entries.length },
      digest: digestHot(ranked.entries),
    },
  };
}

registerSource("hot", { collect: collectHot });

/**
 * 采集全部（或指定）数据源：永不抛异常；每个源都返回统一形状。
 * kinds 省略 = 已注册的全部采集源（manual / registry 不在采集表里）。
 */
function collectAll(dataRoot, kinds) {
  const out = {};
  const list = Array.isArray(kinds) && kinds.length ? kinds.map(String) : listSources();
  for (const kind of list) {
    const src = registry.get(kind);
    if (!src) continue;
    let r = null;
    try {
      r = src.collect(dataRoot);
    } catch (err) {
      r = failResult(kind, new Date().toISOString(), err);
    }
    if (!r || typeof r !== "object") r = failResult(kind, new Date().toISOString(), "bad_source_result");
    const state = STATES.includes(r.state) ? r.state : r.ok ? "ok" : "fail";
    out[kind] = {
      kind,
      ok: Boolean(r.ok),
      state,
      updatedAt: String(r.updatedAt || new Date().toISOString()),
      error: r.error ? String(r.error) : null,
      data: r.data && typeof r.data === "object" ? r.data : null,
    };
  }
  return out;
}

module.exports = {
  SOURCE_KINDS,
  STATES,
  registerSource,
  getSource,
  listSources,
  collectStudio,
  collectHot,
  hotFilePath,
  collectAll,
};