"use strict";

/**
 * wechat_remote_sync.js — 第 296 轮：把公众号后台真实可达的数据同步成工作台快照。
 *
 * 为什么单独一层：
 *   - 未认证订阅号的 freepublish / datacube 接口恒 48001，但 draft/batchget 是通的；
 *     过去 capabilities() 只看 token 就报「三项都能用」，工作台又只读本地 articles（被重置后为空），
 *     于是用户看到「数据拿不过来」。这里按接口如实探测、把草稿箱真数据落一份只读快照。
 *   - 只写 <dataRoot>/wechat-mp/remote-sync.json；不改本地 articles，不碰密钥。
 *   - UI 只认 ok / totals / flags 与人话 hint，不把微信 errcode 甩给用户。
 */

const fs = require("fs");
const path = require("path");

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function localDay(d) {
  const x = d instanceof Date ? d : new Date(d);
  const p = (n) => (n < 10 ? "0" + n : String(n));
  return x.getFullYear() + "-" + p(x.getMonth() + 1) + "-" + p(x.getDate());
}

function kindOf(r) {
  if (r && r.ok) return "ok";
  const code = Number(r && r.errcode);
  if (code === 48001) return "not_authorized";
  if (code === 40164) return "ip_whitelist";
  if (code === 40013 || code === 40125) return "bad_credentials";
  if (!r) return "no_response";
  return "api_error";
}

const KIND_HINT = {
  not_authorized: "这个公众号没有开放该接口（未认证订阅号只支持草稿箱）",
  ip_whitelist: "当前出口 IP 不在公众号后台白名单里",
  bad_credentials: "公众号 AppID/AppSecret 校验没通过",
  no_response: "公众号接口没有返回内容",
  api_error: "公众号接口暂时没返回数据",
};

function remoteSyncFile(dataRoot) {
  return path.join(String(dataRoot || ""), "wechat-mp", "remote-sync.json");
}

function readRemoteSync(dataRoot) {
  if (!dataRoot) return null;
  try {
    const file = remoteSyncFile(dataRoot);
    if (!fs.existsSync(file)) return null;
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    return j && typeof j === "object" ? j : null;
  } catch (_) {
    return null;
  }
}

function writeRemoteSync(dataRoot, snapshot) {
  const file = remoteSyncFile(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2));
  fs.renameSync(tmp, file);
  return file;
}

function draftRow(it) {
  const o = it && typeof it === "object" ? it : {};
  const content = o.content && typeof o.content === "object" ? o.content : {};
  const news = Array.isArray(content.news_item) ? content.news_item : [];
  const first = news[0] && typeof news[0] === "object" ? news[0] : {};
  const ts = num(o.update_time) || num(content.update_time) || num(o.create_time) || num(content.create_time);
  return {
    media_id: String(o.media_id || ""),
    title: String(first.title || "").trim(),
    digest: String(first.digest || "").trim(),
    updated_at: ts > 0 ? new Date(ts * 1000).toISOString() : "",
  };
}

/**
 * 拉一次公众号远程数据：
 *   - 草稿箱分页拉全（上限 100 篇，只留标题/摘要/更新时间）；
 *   - 发布历史与阅读数据各探一次，失败如实记 kind（48001 = 未授权）；
 *   - 落 remote-sync.json，返回值与快照同形。
 */
async function syncRemote({ mp, dataRoot, now } = {}) {
  const at = now == null ? Date.now() : now;
  const syncedAt = new Date(at).toISOString();
  if (!mp) {
    return { ok: false, code: "no_client", hint: "没有公众号客户端，先检查公众号连接", synced_at: syncedAt };
  }
  if (typeof mp.hasCredentials === "function" && !mp.hasCredentials()) {
    return { ok: false, code: "no_credentials", hint: "公众号 AppID / AppSecret 还没配好", synced_at: syncedAt };
  }
  /* 先取一次 token，后面的并发探测共享内存缓存，避免同时打三次 stable_token。 */
  const tok = await mp.token({});
  if (!tok || !tok.ok) {
    const kind = kindOf(tok);
    return {
      ok: false,
      code: kind,
      errcode: num(tok && tok.errcode),
      hint: tok && tok.hint ? tok.hint : KIND_HINT[kind] || KIND_HINT.api_error,
      synced_at: syncedAt,
    };
  }

  const collected = [];
  let total = 0;
  let draftsOk = false;
  let draftsKind = "ok";
  let draftsCode = 0;
  for (let offset = 0; offset < 100; offset += 20) {
    let r = null;
    try {
      r = await mp.draftList(offset, 20, 1);
    } catch (err) {
      r = { ok: false, errcode: 0, errmsg: String((err && err.message) || err) };
    }
    if (!r || !r.ok) {
      draftsKind = kindOf(r);
      draftsCode = num(r && r.errcode);
      break;
    }
    draftsOk = true;
    total = num(r.total) || collected.length + (Array.isArray(r.items) ? r.items.length : 0);
    for (const it of r.items || []) {
      const row = draftRow(it);
      if (row.media_id && row.title) collected.push(row);
    }
    const count = Array.isArray(r.items) ? r.items.length : 0;
    if (count === 0 || collected.length >= total || count < 20) break;
  }

  const day = localDay(at);
  const safe = (fn) => Promise.resolve()
    .then(fn)
    .catch((err) => ({ ok: false, errcode: 0, errmsg: String((err && err.message) || err) }));
  const [pub, stats] = await Promise.all([
    safe(() => mp.freepublishList(0, 1, 1)),
    safe(() => mp.articleTotal(day, day)),
  ]);
  const pubKind = kindOf(pub);
  const statsKind = kindOf(stats);

  const drafts = {
    ok: draftsOk,
    total: draftsOk ? (total || collected.length) : 0,
    items: draftsOk ? collected : [],
    kind: draftsKind,
    errcode: draftsCode,
    hint: draftsOk ? "" : (KIND_HINT[draftsKind] || KIND_HINT.api_error),
  };
  const published = {
    ok: Boolean(pub && pub.ok),
    total: pub && pub.ok ? num(pub.total) : 0,
    kind: pubKind,
    errcode: num(pub && pub.errcode),
    hint: pub && pub.ok ? "" : (KIND_HINT[pubKind] || KIND_HINT.api_error),
  };
  const readStats = {
    ok: Boolean(stats && stats.ok),
    kind: statsKind,
    errcode: num(stats && stats.errcode),
    hint: stats && stats.ok ? "" : (KIND_HINT[statsKind] || KIND_HINT.api_error),
  };

  let hint = "";
  if (draftsOk) {
    hint = "已同步公众号草稿箱 " + drafts.total + " 篇";
    if (!published.ok && !readStats.ok) {
      hint += "；发布历史与阅读数据接口未开放，可在公众号后台导出 Excel 后导入";
    } else if (!readStats.ok) {
      hint += "；阅读数据接口未开放，可在公众号后台导出 Excel 后导入";
    } else if (!published.ok) {
      hint += "；发布历史接口未开放";
    }
  } else {
    hint = drafts.hint || KIND_HINT.api_error;
  }

  const snapshot = {
    version: 1,
    ok: Boolean(draftsOk || published.ok || readStats.ok),
    partial: Boolean(draftsOk && !(published.ok && readStats.ok)),
    synced_at: syncedAt,
    egress: mp && typeof mp.egress === "function" ? (mp.egress().mode || "direct") : "direct",
    drafts,
    published_list: published,
    stats: readStats,
    capabilities: {
      can_draft: Boolean(draftsOk),
      can_publish: Boolean(published.ok),
      can_read_history: Boolean(published.ok),
      can_read_stats: Boolean(readStats.ok),
    },
    hint,
  };
  if (dataRoot) {
    try {
      writeRemoteSync(dataRoot, snapshot);
    } catch (_) {
      /* 落盘失败不吞掉本次结果；界面下一次刷新会继续用旧快照 */
    }
  }
  return snapshot;
}

module.exports = { syncRemote, readRemoteSync, remoteSyncFile, draftRow, localDay };
