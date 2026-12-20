"use strict";

/* 公众号运营回路：历史数据 → 诊断 → 下一篇计划。
 *
 * 为什么单独一层：微信后台能给的只有「发过哪些、30 天读了多少」；本机能给的
 * 是「每篇的审稿结果、结构、图数、人味分」。只看后台，只能看到「哪篇读得多」，
 * 说不出下一篇该怎么写；只看本机，等于闭门造车。两层拼起来，才能回答一个问题：
 * **下一篇写什么形态，依据是什么。**
 *
 * 三条硬规矩：
 * 1) 不编数据。后台没给的阅读数就是没有，不拿 0 冒充，不拿别的号的数据补。
 * 2) 30 天窗口是微信的硬限制（datacube），超出窗口的只记「已发布、无数据」。
 * 3) 计划必须带证据：每条建议后面跟「依据哪几个数」，否则就是感觉。
 */

const fs = require("fs");
const path = require("path");
const { inspectArticle } = require("./wechat_readiness");
const hotEventsMod = require("./hot_events");

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function dayStr(d) {
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

function median(xs) {
  const a = (xs || []).filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
}

/* 后台给的字段名各版本不完全一致，这里只认「有就是有」，没有就是 null。 */
function pickNum(obj, names) {
  for (const n of names) {
    const v = obj && obj[n];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}

function insightApiCode(hist) {
  return hist && hist.api_diagnosis ? hist.api_diagnosis.code : null;
}

function normalizeTitle(t) {
  return String(t || "").replace(/\s+/g, "").replace(/[「」“”"'’]/g, "");
}

function createWechatInsight(opts) {
  const o = opts || {};
  const DATA_ROOT = o.dataRoot || path.join(__dirname, "..", "..", "data");
  const ROOT = path.join(DATA_ROOT, "wechat-mp");
  const ARTICLES = path.join(ROOT, "articles");
  const HISTORY = path.join(ROOT, "history.json");
  const TOPICS = path.join(ROOT, "topics.json");
  /* 热点事件文件（第 260 轮 hot 源读的同一份；第 261 轮 hot_collect 写） */
  const HOT_EVENTS = path.join(ROOT, "hot", "events.json");
  const mp = o.mp || null;

  /* ---------- 1. 历史：后台发布列表 + 30 天阅读 ---------- */

  async function syncHistory(args) {
    const a = args || {};
    const days = Math.max(1, Math.min(30, Number(a.days) || 30));
    const pages = Math.max(1, Math.min(10, Number(a.pages) || 3));
    if (!mp) return { ok: false, code: "no_mp_client", hint: "没有公众号客户端，先配凭证" };

    const list = [];
    let total = null;
    for (let p = 0; p < pages; p++) {
      const r = await mp.freepublishList(p * 20, 20, 1);
      if (!r || !r.ok) {
        const diagnosis = {
          at: new Date().toISOString(),
          code: (r && r.code) || "freepublish_failed",
          hint: (r && r.hint) || "读不到已发布列表（多半是权限或 IP 白名单）",
        };
        /* 已经导过历史就别冲掉：只补一条接口诊断。 */
        const prev = readJson(HISTORY, null);
        const base = prev && Array.isArray(prev.published) && String(prev.source || "").indexOf("import:") === 0
          ? prev
          : { synced_at: diagnosis.at, source: "api", total: 0, published: [], stats: { ok: false, reason: diagnosis.code } };
        base.api_diagnosis = diagnosis;
        try {
          fs.mkdirSync(ROOT, { recursive: true });
          fs.writeFileSync(HISTORY, JSON.stringify(base, null, 2) + "\n");
        } catch (_) { /* 落盘失败不影响回执 */ }
        return {
          ok: false,
          code: diagnosis.code,
          hint: diagnosis.hint,
          fallback: "后台接口不可用时：后台 → 数据 → 内容分析 → 图文分析 → 导出 Excel，然后 wx.js history --import <导出表>（.xlsx / .csv 都行）",
          raw: r && r.raw,
        };
      }
      total = Number(r.total) || total || 0;
      for (const it of r.items || []) {
        const news = (it && it.content && it.content.news_item) || [];
        const first = news[0] || {};
        list.push({
          media_id: it.media_id || "",
          article_id: it.article_id || "",
          title: String(first.title || "").trim(),
          digest: first.digest || "",
          url: first.url || "",
          at: it.update_time ? new Date(Number(it.update_time) * 1000).toISOString() : "",
          read: null,
          share: null,
          like: null,
          fav: null,
        });
      }
      if (list.length >= (total || 0)) break;
    }

    /* 阅读数据：只覆盖最近 30 天，超窗口的如实留空。 */
    const end = new Date();
    const begin = new Date(end.getTime() - (days - 1) * 86400000);
    let stats = { ok: false, reason: "not_requested" };
    try {
      const st = await mp.articleTotal(dayStr(begin), dayStr(end));
      if (st && st.ok) {
        stats = { ok: true, window: [dayStr(begin), dayStr(end)], rows: (st.list || []).length };
        const byTitle = new Map();
        for (const row of st.list || []) {
          const detail = Array.isArray(row.detail) ? row.detail[0] || {} : row;
          const t = normalizeTitle(detail.title || row.title);
          if (!t) continue;
          const read = pickNum(detail, [
            "int_page_read_count", "page_read_count", "read_num", "read_count",
          ]);
          const share = pickNum(detail, ["share_count", "share_num"]);
          const like = pickNum(detail, ["like_num", "like_count"]);
          const fav = pickNum(detail, ["add_to_fav_count", "fav_count"]);
          const prev = byTitle.get(t);
          const merge = (x, y) => (x == null ? (y == null ? null : y) : y == null ? x : Math.max(x, y));
          byTitle.set(t, {
            read: merge(prev ? prev.read : null, read),
            share: merge(prev ? prev.share : null, share),
            like: merge(prev ? prev.like : null, like),
            fav: merge(prev ? prev.fav : null, fav),
          });
        }
        for (const row of list) {
          const hit = byTitle.get(normalizeTitle(row.title));
          if (hit) Object.assign(row, hit);
        }
      } else {
        stats = {
          ok: false,
          reason: (st && (st.code || st.hint)) || "datacube_unavailable",
          window: [dayStr(begin), dayStr(end)],
        };
      }
    } catch (err) {
      stats = { ok: false, reason: String((err && err.message) || err), window: [dayStr(begin), dayStr(end)] };
    }

    const out = {
      synced_at: new Date().toISOString(),
      source: "freepublish/batchget + datacube/getarticletotal",
      total,
      published: list,
      stats,
      note: stats.ok
        ? ""
        : "阅读数据没拿到，只记了发布列表。常见原因：公众号未认证 / 数据分析权限未开 / 出口 IP 不在白名单。",
    };
    try {
      fs.mkdirSync(ROOT, { recursive: true });
      fs.writeFileSync(HISTORY, JSON.stringify(out, null, 2) + "\n");
    } catch (err) {
      return { ok: false, code: "history_write_failed", hint: String((err && err.message) || err) };
    }
    return {
      ok: true,
      total: list.length,
      with_read: list.filter((x) => x.read != null).length,
      stats,
      path: HISTORY,
      hint: stats.ok ? "" : out.note,
    };
  }

  /* 后台接口不可用时，不能就此没有历史：未认证订阅号拿不到发布/数据接口，
     但人可以从后台「内容分析」导出一张表。这条路必须留，否则产品在真账号上直接死。 */
  /* 「同步历史」的真实入口：先看人有没有把导出表丢进 imports/，有就用表，
     没有才去问后台接口（未认证账号必然 48001）。
     为什么要有这一步：后台接口对未认证订阅号是死的，人手上却有一张真表。
     产品不该在这里停下来说「没权限」，而应该「你丢进来，我就读」。 */
  const IMPORTS = path.join(ROOT, "imports");

  function latestImportFile() {
    let names = [];
    try {
      names = fs.readdirSync(IMPORTS);
    } catch (_) {
      return "";
    }
    const cands = names
      .filter((n) => /\.(xlsx|csv|tsv|txt|json)$/i.test(n) && !n.startsWith("."))
      .map((n) => {
        const full = path.join(IMPORTS, n);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch (_) {
          mtime = 0;
        }
        return { full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
    return cands.length ? cands[0].full : "";
  }

  async function syncOrImport(args) {
    const file = latestImportFile();
    if (file) {
      const r = importHistory(file);
      return Object.assign({}, r, {
        from: "imports",
        file,
        note: r.ok
          ? "读的是你丢进 data/wechat-mp/imports/ 的「" + path.basename(file) + "」，没走后台接口（未认证账号读不到）。"
          : "imports/ 里的「" + path.basename(file) + "」没读成，看 hint。",
      });
    }
    const r = await syncHistory(args || {});
    if (r && r.ok === false) {
      return Object.assign({}, r, {
        hint:
          (r.hint ? r.hint + "；" : "") +
          "另一条路：后台导出 Excel（内容分析 → 图文分析），把文件放进 data/wechat-mp/imports/，再说一次「同步历史」即可。",
      });
    }
    return r;
  }

  /* 后台导出的那张表 → history.json。
   *
   * 真实世界的样子：公众号后台「内容分析」导出来是 **.xlsx**（有时是 GBK 的 CSV），
   * 表头上写「标题 / 发表时间 / 阅读次数 / 分享次数」，末尾常带一行「全部」汇总。
   * 老实现只认「UTF-8 文本 + 逗号 + 固定列序」，所以真文件进来一行都读不出来，
   * 分析链路在入口就断了。现在把「读表」交给 hosts/shared/table_import.js，
   * 这里只做一件事：把表头认成人话字段，并把「读到了什么」如实回报。 */
  const HEADER_RULES = [
    { key: "title", re: /标题|内容标题|文章标题/i },
    { key: "at", re: /发表时间|发布时间|时间|日期/i },
    { key: "read", re: /阅读次数|阅读量|阅读人数|阅读/i },
    { key: "share", re: /分享次数|分享|转发/i },
    { key: "like", re: /点赞|赞/i },
    { key: "fav", re: /收藏|再看|在看|推荐/i },
    { key: "digest", re: /摘要/i },
    { key: "url", re: /链接|地址|url/i },
  ];

  function stripNum(v) {
    if (v == null) return null;
    const s = String(v).replace(/[,，\s%]/g, "").replace(/次|人$/, "");
    if (s === "") return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function isSummaryRow(title) {
    return /^(全部|合计|总计|汇总|总数|总计人数|全部数据)$/.test(String(title || "").replace(/\s+/g, ""));
  }

  function mapHeader(cells) {
    const map = {};
    const used = {};
    const list = (cells || []).map((c) => String(c == null ? "" : c).trim());
    for (const rule of HEADER_RULES) {
      if (map[rule.key] != null) continue;
      for (let i = 0; i < list.length; i += 1) {
        if (used[i]) continue;
        if (rule.re.test(list[i])) {
          map[rule.key] = i;
          used[i] = true;
          break;
        }
      }
    }
    return map;
  }

  function importHistory(file) {
    let table = null;
    try {
      table = require("./table_import.js").readTable(file);
    } catch (err) {
      return { ok: false, code: "reader_missing", hint: String((err && err.message) || err) };
    }
    if (!table || !table.ok) {
      return {
        ok: false,
        code: (table && table.code) || "unreadable",
        hint: (table && table.hint) || "这张表读不出来",
      };
    }

    let rows = [];
    let columns = null;
    if (table.jsonRows) {
      /* JSON 直入：字段名已经是机器名，按原口径取。 */
      rows = (table.rows || []).filter((r) => r && typeof r === "object");
      columns = { by: "json" };
    } else {
      const grid = (table.rows || []).filter((r) => Array.isArray(r) && r.some((c) => String(c || "").trim() !== ""));
      if (!grid.length) return { ok: false, code: "empty", hint: "表里一行数据都没有" };
      /* 有没有表头：第一行能认出「标题」就算有。认不出就按「标题/时间/阅读」的老列序读，并在报告里说清。 */
      const head = mapHeader(grid[0]);
      const hasHeader = head.title != null && grid[0].some((c) => /标题/i.test(String(c || "")));
      const idx = hasHeader ? head : { title: 0, at: 1, read: 2 };
      columns = { by: hasHeader ? "header" : "position", index: idx, header: hasHeader ? grid[0] : null };
      for (const line of (hasHeader ? grid.slice(1) : grid)) {
        const title = String(line[idx.title] == null ? "" : line[idx.title]).trim();
        if (!title) continue;
        if (isSummaryRow(title)) continue;
        let at = idx.at != null ? String(line[idx.at] == null ? "" : line[idx.at]).trim() : "";
        /* 时间列可能是 Excel 日期序列号（45292 这种），转成 YYYY-MM-DD。 */
        if (/^\d{5}(\.\d+)?$/.test(at)) at = excelSerialToDay(at);
        rows.push({
          title,
          at,
          read: idx.read != null ? stripNum(line[idx.read]) : null,
          share: idx.share != null ? stripNum(line[idx.share]) : null,
          like: idx.like != null ? stripNum(line[idx.like]) : null,
          fav: idx.fav != null ? stripNum(line[idx.fav]) : null,
          digest: idx.digest != null ? String(line[idx.digest] || "") : "",
          url: idx.url != null ? String(line[idx.url] || "") : "",
        });
      }
    }

    const published = [];
    const seen = new Set();
    for (const r of rows) {
      const title = String(r.title || "").trim();
      if (!title || isSummaryRow(title)) continue;
      const key = normalizeTitle(title) + "|" + String(r.at || "");
      if (seen.has(key)) continue;
      seen.add(key);
      const atRaw = r.at;
      const at =
        atRaw == null || atRaw === ""
          ? ""
          : Number.isFinite(Number(atRaw)) && String(atRaw).length >= 10
            ? new Date(Number(atRaw) * 1000).toISOString()
            : String(atRaw);
      published.push({
        media_id: r.media_id || "",
        article_id: r.article_id || "",
        title,
        digest: r.digest || "",
        url: r.url || "",
        at,
        read: pickNum(r, ["read", "read_num", "阅读量"]),
        share: pickNum(r, ["share", "share_count"]),
        like: pickNum(r, ["like", "like_num"]),
        fav: pickNum(r, ["fav", "add_to_fav_count"]),
      });
    }
    if (!published.length) {
      return {
        ok: false,
        code: "no_rows",
        hint:
          "表里没读到任何标题行（读到 " + (table.rows || []).length + " 行、格式 " + table.format + "）。" +
          "确认导出的是「内容分析 → 图文分析」的明细表，且第一行表头含「标题」。",
        format: table.format,
        encoding: table.encoding || "",
        columns,
      };
    }
    published.sort((x, y) => String(y.at).localeCompare(String(x.at)));
    const withRead = published.filter((p) => p.read != null);
    const prev = readJson(HISTORY, {});
    const out = {
      synced_at: new Date().toISOString(),
      source: "import:" + path.basename(file),
      total: published.length,
      published,
      stats: {
        ok: withRead.length > 0,
        reason: withRead.length ? "" : "表里没有阅读量列（表头需含「阅读」）",
      },
      api_diagnosis: prev.api_diagnosis || null,
      note: "",
      import_report: {
        format: table.format,
        encoding: table.encoding || "",
        delimiter: table.delimiter || "",
        rows_read: (table.rows || []).length,
        rows_kept: published.length,
        rows_skipped: Math.max(0, (table.rows || []).length - published.length),
        columns,
      },
    };
    fs.mkdirSync(ROOT, { recursive: true });
    fs.writeFileSync(HISTORY, JSON.stringify(out, null, 2) + "\n");
    return {
      ok: true,
      total: published.length,
      with_read: withRead.length,
      stats: out.stats,
      path: HISTORY,
      import_report: out.import_report,
      hint: out.stats.ok
        ? "已入库：" + published.length + " 篇（其中 " + withRead.length + " 篇带阅读数）。接着跑 wx.js insight 看诊断。"
        : "已入库 " + published.length + " 篇，但没读到阅读数：导出时把「阅读次数」那一列勾上。",
    };
  }

  /* history.json 的唯一读法：缺字段就当没有，别让上层每处都判空。 */
  function readHistory() {
    const h = readJson(HISTORY, {});
    if (!h || typeof h !== "object") {
      return { published: [], stats: {}, synced_at: "", source: "", api_diagnosis: null };
    }
    if (!Array.isArray(h.published)) h.published = [];
    if (!h.stats || typeof h.stats !== "object") h.stats = {};
    return h;
  }

  function excelSerialToDay(serial) {
    const n = Number(serial);
    if (!Number.isFinite(n) || n < 20000 || n > 80000) return String(serial);
    return new Date(Math.round((n - 25569) * 86400000)).toISOString().slice(0, 10);
  }

  /* ---------- 2. 本机每篇的结构证据 ---------- */

  function articleDirs() {
    let dirs = [];
    try {
      dirs = fs.readdirSync(ARTICLES, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(ARTICLES, d.name));
    } catch (_) {
      return [];
    }
    return dirs;
  }

  function scanArticles() {
    let dirs = [];
    try {
      dirs = fs.readdirSync(ARTICLES, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(ARTICLES, d.name));
    } catch (_) {
      return [];
    }
    const out = [];
    for (const dir of dirs) {
      const state = readJson(path.join(dir, "state.json"), null);
      if (!state) continue;
      const meta = readJson(path.join(dir, "meta.json"), {});
      const review = readJson(path.join(dir, "review.json"), null);
      const metrics = readJson(path.join(dir, "metrics.json"), { samples: [] });
      let cards = Array.isArray(meta.cards) ? meta.cards.length : 0;
      if (!cards) {
        try {
          cards = fs.readdirSync(path.join(dir, "cards")).filter((f) => /\.png$/i.test(f)).length;
        } catch (_) { cards = 0; }
      }
      const stats = (review && review.stats) || {};
      const warns = (review && Array.isArray(review.warns) ? review.warns : []).map((w) => w && w.code).filter(Boolean);
      const samples = Array.isArray(metrics && metrics.samples) ? metrics.samples : [];
      const last = samples[samples.length - 1] || {};
      /* 就绪判定复用 wechat_readiness 的同一谓词（machine_ready），
         不在 insight 里另写一套 —— 否则 plan 与北极星会再次各数各的。 */
      const shim = {
        readFileOr: (_id, file, dflt) => {
          try { return fs.readFileSync(path.join(dir, file), "utf8"); } catch (_) { return dflt; }
        },
      };
      const ready = inspectArticle(shim, { id: state.id, stage: state.stage });
      out.push({
        id: state.id,
        title: state.title || (meta && meta.title) || state.id,
        kind: state.kind || "",
        stage: state.stage || "",
        created_at: state.created_at || "",
        cards,
        chars: Number(stats.chars) || 0,
        tables: Number(stats.tables) || 0,
        lists: Number(stats.lists) || 0,
        humanness: review && review.humanness ? Number(review.humanness.score) : null,
        blockers: review && Array.isArray(review.blockers) ? review.blockers.length : null,
        warns,
        digest: Boolean(meta && meta.digest),
        ready: ready.ready,
        readiness_issue: ready.issue || "",
        read: pickNum(last, ["read"]),
        share: pickNum(last, ["share"]),
      });
    }
    return out;
  }

  /* ---------- 3. 诊断：把两层的数拼成人话 ---------- */

  function computeInsight() {
    const hist = readHistory();
    const published = Array.isArray(hist.published) ? hist.published : [];
    const arts = scanArticles();
    const withRead = published.filter((x) => x.read != null);
    const reads = withRead.map((x) => Number(x.read)).filter(Number.isFinite);
    const byTitle = new Map();
    for (const a of arts) byTitle.set(normalizeTitle(a.title), a);
    const joined = published.map((p) => {
      const a = byTitle.get(normalizeTitle(p.title)) || null;
      return {
        title: p.title,
        at: p.at,
        read: p.read,
        share: p.share,
        kind: a ? a.kind : "",
        cards: a ? a.cards : null,
        humanness: a ? a.humanness : null,
        local_id: a ? a.id : "",
      };
    });
    const sorted = joined.filter((x) => x.read != null).sort((x, y) => y.read - x.read);

    /* 形态对比：只比「带图」和「不带图」，因为这是本机真正能控制、后台能观测的一维。 */
    const withCards = joined.filter((x) => x.read != null && (x.cards || 0) > 0);
    const noCards = joined.filter((x) => x.read != null && (x.cards || 0) === 0);
    const avg = (rows) => (rows.length ? Math.round(rows.reduce((s, r) => s + Number(r.read || 0), 0) / rows.length) : null);

    const waiting = arts.filter((a) => a.stage === "publish" || a.stage === "design");
    const readyNow = waiting.filter((a) => a.ready === true);
    const noCardDrafts = waiting.filter((a) => a.cards === 0);
    const noDigest = arts.filter((a) => !a.digest).length;
    const titleWarn = arts.filter((a) => (a.warns || []).indexOf("title_not_result") >= 0).length;

    const ats = published.map((p) => Date.parse(p.at)).filter(Number.isFinite).sort((x, y) => x - y);
    let medianGap = null;
    if (ats.length >= 2) {
      const gaps = [];
      for (let i = 1; i < ats.length; i++) gaps.push(Math.round((ats[i] - ats[i - 1]) / 86400000));
      medianGap = median(gaps);
    }
    const span = ats.length >= 2 ? Math.max(1, Math.round((ats[ats.length - 1] - ats[0]) / 86400000) + 1) : null;

    const notes = [];
    if (!published.length) {
      if (insightApiCode(hist) === 48001) {
        notes.push("后台接口没给权限（48001：未认证订阅号不支持发布/数据接口）：读不到历史是账号资质问题，不是代码问题。补数据只要一步——公众号后台 → 数据 → 内容分析 → 图文分析 → 右上角「导出 Excel」（选近 30 天），然后 `node scripts/wx.js history --import <那个文件>`。.xlsx / GBK 的 .csv 都直接吃。");
      } else {
        notes.push("后台一篇已发布都没有：现在没有「历史数据」可分析，先发 3 篇再谈优化，否则任何结论都是猜的。");
      }
    } else if (!withRead.length) {
      notes.push("有 " + published.length + " 篇已发布，但阅读数据没拿到（" + (hist.stats && hist.stats.reason ? hist.stats.reason : "未同步") + "）：先去开通数据分析权限，否则只能看结构、看不了效果。");
    }
    if (withCards.length && noCards.length) {
      notes.push("带图 " + withCards.length + " 篇均值 " + avg(withCards) + " 阅读，不带图 " + noCards.length + " 篇均值 " + avg(noCards) + "：样本还小，别据此下结论，但方向可先按住「每篇至少一张结构图」。");
    }
    if (noCardDrafts.length) {
      notes.push("有 " + noCardDrafts.length + " 篇稿在等发表，但一张图都没有：草稿箱里这些是「裸稿」，发出去就不是一个号的样子。");
    }
    if (titleWarn) notes.push("有 " + titleWarn + " 篇审稿提示「标题看不出结果」，发之前值得改一版标题。");
    if (medianGap != null && medianGap > 7) {
      notes.push("发布间隔中位数 " + medianGap + " 天：节奏比内容质量更先拖后腿，先把间隔压到 7 天内。");
    }

    return {
      ok: true,
      history: {
        synced_at: hist.synced_at || "",
        source: hist.source || "",
        published: published.length,
        with_read: withRead.length,
        stats_ok: Boolean(hist.stats && hist.stats.ok),
        stats_reason: (hist.stats && hist.stats.reason) || "",
        api_code: hist.api_diagnosis ? hist.api_diagnosis.code : null,
        api_hint: hist.api_diagnosis ? hist.api_diagnosis.hint : "",
      },
      reads: {
        sum: reads.length ? reads.reduce((s, x) => s + x, 0) : null,
        median: median(reads),
        best: sorted.slice(0, 3).map((x) => ({ title: x.title, read: x.read, cards: x.cards })),
        worst: sorted.slice(-3).reverse().map((x) => ({ title: x.title, read: x.read, cards: x.cards })),
      },
      formats: {
        with_cards: { n: withCards.length, avg_read: avg(withCards) },
        no_cards: { n: noCards.length, avg_read: avg(noCards) },
      },
      cadence: { first: published.length ? published[published.length - 1].at : "", last: published.length ? published[0].at : "", span_days: span, median_gap_days: medianGap },
      local: {
        articles: arts.length,
        waiting: waiting.length,
        ready: readyNow.length,
        not_ready: waiting.length - readyNow.length,
        waiting_without_cards: noCardDrafts.length,
        missing_digest: noDigest,
        title_warn: titleWarn,
      },
      notes,
    };
  }

  /* ---------- 3b. 热点候选（第 262 轮）：热榜条目 → 选题候选 / 进池 ---------- */

  const HOT_TREND_ZH = { new: "新进榜", up: "上升", down: "回落", flat: "平稳" };

  /**
   * 读 events.json（与 hot 源同一份），按给定时刻出热榜前 limit 条。
   * 缺文件 / 坏文件 → 空榜（不编数据）；只认 48h 窗口内成形的事件（≥2 独立来源且 ≥1 编辑来源）。
   */
  function hotRanked(nowMs, limit) {
    let parsed = null;
    try {
      if (fs.existsSync(HOT_EVENTS)) parsed = JSON.parse(fs.readFileSync(HOT_EVENTS, "utf8"));
    } catch (_) { parsed = null; }
    const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.events) ? parsed.events : []);
    const at = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const r = hotEventsMod.rankHot(list, at, { limit: limit == null ? 5 : Number(limit) || 5 });
    return { entries: r.entries, at: new Date(at).toISOString(), total: list.length };
  }

  /**
   * 热点条目 → 选题候选：题面 = 事件标题；kind 留空（类型由人拍板，不替人归类）；
   * evidence 指回来源链接（没有链接时指回 events.json#事件 id）；heat 记热榜展示热度；
   * hot 字段留一份快照（来源名 / 来源数 / 趋势 / 徽章 / 最近报道时间），下游可回查。
   */
  function hotToCandidate(e) {
    const names = Array.isArray(e.source_names) ? e.source_names.slice(0, 4) : [];
    const trendZh = HOT_TREND_ZH[e.trend] || String(e.trend || "");
    const badges = Array.isArray(e.badges) && e.badges.length ? " · 徽章 " + e.badges.join("/") : "";
    const latest = String(e.latest_at || "").replace("T", " ").slice(0, 16);
    return {
      source: "hot",
      hot_id: e.id,
      title: String(e.title || "").trim(),
      kind: "",
      form: "arch",
      heat: Number(e.heat) || 0,
      hot: {
        id: e.id,
        heat: e.heat,
        heat_raw: e.heat_raw,
        participants: e.participants,
        editorial: e.editorial,
        trend: e.trend,
        badges: Array.isArray(e.badges) ? e.badges : [],
        latest_at: e.latest_at,
        sources: names,
        url: e.url || "",
      },
      why: [
        "热点：热度 " + e.heat + "，" + e.participants + " 个独立来源报道" + (names.length ? "（" + names.join("、") + "）" : ""),
        "趋势 " + trendZh + "（对比 6 小时前）" + badges + (latest ? "；最近报道 " + latest + " UTC" : ""),
        "这是热点信号不是结论：动笔前先点开来源核对原文",
      ],
      evidence: [e.url ? String(e.url) : "data/wechat-mp/hot/events.json#" + e.id],
    };
  }

  /** 当前热榜前 5 条 → 候选列表（planNext 用）。 */
  function hotCandidates() {
    return hotRanked(Date.now(), 5).entries.map(hotToCandidate);
  }

  /**
   * 热榜里的一条热点 → 选题池（单条动作，第 262 轮）。
   * 幂等：池里（或已立稿）已有同归一化标题 → {ok:true, added:false, reason:"dup"}；
   * 热榜里找不到 → {ok:false, code:"not_found"}；只加进选题池，不立稿、不改状态。
   */
  function addHotTopic(args) {
    const a = args || {};
    const key = String(a.id || a.hot_id || a.title || "").trim();
    if (!key) return { ok: false, code: "missing", error: "缺热点 id 或标题" };
    const ranked = hotRanked(Date.now(), 20);
    let hit = ranked.entries.find((e) => e.id === key);
    if (!hit) hit = ranked.entries.find((e) => normalizeTitle(e.title) === normalizeTitle(key));
    if (!hit) return { ok: false, code: "not_found", error: "热榜里没有这条热点（可能已滑出 48 小时窗口或还没成形）" };
    const cand = hotToCandidate(hit);
    if (!cand.title) return { ok: false, code: "not_found", error: "这条热点没有标题，没法入池" };
    const listNow = readJson(TOPICS, []);
    const poolNow = Array.isArray(listNow) ? listNow : listNow.topics || [];
    const existingTitles = new Set();
    for (const t of poolNow) if (t && t.title) existingTitles.add(normalizeTitle(t.title));
    for (const ar of scanArticles()) existingTitles.add(normalizeTitle(ar.title));
    if (existingTitles.has(normalizeTitle(cand.title))) {
      return { ok: true, added: false, reason: "dup", title: cand.title };
    }
    const nowIso = new Date().toISOString();
    const topic = {
      id: "t" + Date.now().toString(36) + "h",
      at: nowIso,
      title: cand.title,
      kind: cand.kind,
      form: cand.form,
      source: "hot",
      evidence: cand.evidence,
      why: cand.why,
      heat: cand.heat,
      hot: cand.hot,
      plan_at: nowIso,
    };
    poolNow.push(topic);
    writeJson(TOPICS, poolNow);
    return { ok: true, added: true, topic };
  }

  /* ---------- 4. 计划：下一篇做什么、什么形态、依据 ---------- */

  function planNext(args) {
    const a = args || {};
    const n = Math.max(1, Math.min(5, Number(a.n) || 3));
    const hist = readHistory();
    const insight = computeInsight();
    const topics = readJson(TOPICS, []);
    const list = Array.isArray(topics) ? topics : topics.topics || [];
    const pool = list.filter((t) => t && t.title);
    const orphan = pool.filter((t) => !t.article_id).sort((x, y) => (Number(y.score) || 0) - (Number(x.score) || 0));

    /* 复盘回流（第 259 轮）：已发稿的 retro.json 结论里「下一篇要改的项」进候选。
       没有 retro 结论的稿不编题；标题按归一化去重，避免和池内题、已立稿撞车。 */
    const existingTitles = new Set();
    for (const t of pool) if (t.title) existingTitles.add(normalizeTitle(t.title));
    for (const a of scanArticles()) existingTitles.add(normalizeTitle(a.title));

    const retroCandidates = [];
    for (const dir of articleDirs()) {
      const retro = readJson(path.join(dir, "retro.json"), null);
      if (!retro || !retro.conclusion || !["pass", "partial", "fail"].includes(retro.verdict)) continue;
      const angle = Array.isArray(retro.change) && retro.change[0] ? String(retro.change[0]) : "";
      if (!angle) continue;
      const state = readJson(path.join(dir, "state.json"), null) || {};
      const title = "复盘《" + (state.title || (retro.meta && retro.meta.title) || "") + "》：" + angle;
      retroCandidates.push({
        source: "retro",
        title,
        kind: (retro.meta && retro.meta.kind) || state.kind || "判断复盘",
        form: "arch",
        why: [retro.conclusion, "依据：上一篇阅读/分享/留言样本（见 retro.json）"],
        evidence: ["data/wechat-mp/articles/" + (state.id || path.basename(dir)) + "/retro.json"],
      });
    }

    const plan = [];
    const used = new Set();
    const push = (item) => {
      if (plan.length >= n) return;
      const key = normalizeTitle(item.title);
      if (used.has(key)) return;
      used.add(key);
      plan.push(item);
    };

    /* 有历史阅读的：按「带图 / 不带图」的实际差距给形态建议；没有的：不装懂。 */
    const fmt = insight.formats;
    const cardsHelp = fmt.with_cards.n && fmt.no_cards.n && fmt.with_cards.avg_read != null && fmt.no_cards.avg_read != null
      ? fmt.with_cards.avg_read >= fmt.no_cards.avg_read
      : null;

    for (const t of orphan) {
      push({
        source: "topic_pool",
        topic_id: t.id || "",
        title: t.title,
        kind: t.kind || "结果拆解",
        form: "arch",
        why: [
          "选题池里 score=" + (t.score == null ? "?" : t.score) + "，还没挂稿",
          t.evidence ? "已有证据：" + String(t.evidence).slice(0, 120) : "证据待补：没有证据就不该开写",
        ],
        evidence: t.evidence ? [String(t.evidence)] : [],
        card: {
          kind: "arch",
          todo: "7 步主流程 + 一条打回循环 + 左右支撑；图上的字只能来自正文",
        },
      });
    }

    /* 复盘回流候选排在池内题之后、热点候选之前；热点候选（第 262 轮）再由缺口题兜底。 */
    for (const r of retroCandidates) push(r);

    /* 热点候选（第 262 轮）：热榜里的成形事件；标题归一化去重，已存在的不重复入池。 */
    for (const h of hotCandidates()) push(h);

    /* 池子空了也不能编题：给出「缺口题」——每一类都指回一个真实缺口。 */
    const gaps = [];
    if (insight.local.waiting_without_cards > 0) {
      gaps.push({
        title: "为什么我的稿子进了草稿箱，却一张图都没有",
        kind: "判断复盘",
        why: ["本机有 " + insight.local.waiting_without_cards + " 篇待发稿 cards=0", "这是产品承诺与现场的偏差，本身就是一个可写的真事"],
        evidence: ["data/wechat-mp/articles/*/meta.json"],
      });
    }
    if (!insight.history.published) {
      gaps.push({
        title: "第一篇文章发出去之前，我先把发布回路跑通了",
        kind: "实测",
        why: ["后台已发布 0 篇：先有一篇，才有数据"],
        evidence: ["wechat_mp history"],
      });
    }
    if (insight.history.published && !insight.history.with_read) {
      gaps.push({
        title: "公众号数据权限没开，我拿不到自己文章的阅读数",
        kind: "实测",
        why: ["已发布 " + insight.history.published + " 篇，能读到阅读的 0 篇", "原因：" + (insight.history.stats_reason || "未同步")],
        evidence: ["wechat_mp history 回执"],
      });
    }
    if (gaps.length) {
      for (const g of gaps) {
        push({
          source: "gap",
          title: g.title,
          kind: g.kind,
          form: "arch",
          why: g.why,
          evidence: g.evidence,
          card: { kind: "arch", todo: "把缺口画成一条流程，标出卡在哪一步" },
        });
      }
    }

    const waiting = insight.local.waiting || 0;
    const ready = insight.local.ready || 0;
    const notReady = insight.local.not_ready || 0;
    /* 「等发表」拆成两个口径：可推箱（machine_ready，过审+有排版+在箱）与在稿未就绪。
       旧文案把两类都叫「等发表」，plan 说 13、北极星说 7，两个数打架。 */
    let queueRule;
    if (ready > 0) {
      queueRule = "本机可推箱 " + ready + " 篇：先把最靠前那篇发掉，再开新题；不然只是把草稿箱越堆越高。"
        + (notReady > 0 ? " 另有 " + notReady + " 篇在稿未就绪（缺图/排版/审稿或已撤箱），不算待发。" : "");
    } else if (waiting > 0) {
      queueRule = "本机有 " + waiting + " 篇在稿，但都还不就绪（缺图/排版/审稿或已撤箱），先把最靠前那篇补齐再发。";
    } else {
      queueRule = "本机没有待发稿：这一篇写完整条链路再停。";
    }

    /* 写回选题池（第 259 轮）：persist 时把候选落 topics.json，标题归一化去重、幂等；
       只写候选，不自动立稿。 */
    let persisted = [];
    let skippedDup = 0;
    if (a.persist === true) {
      const listNow = readJson(TOPICS, []);
      const poolNow = Array.isArray(listNow) ? listNow : listNow.topics || [];
      for (const item of plan) {
        const key = normalizeTitle(item.title);
        if (!key || existingTitles.has(key)) { skippedDup += 1; continue; }
        existingTitles.add(key);
        const topic = {
          id: "t" + Date.now().toString(36) + (persisted.length + 1),
          at: new Date().toISOString(),
          title: item.title,
          kind: item.kind || "",
          form: item.form || "",
          source: item.source,
          evidence: Array.isArray(item.evidence) ? item.evidence : [],
          why: Array.isArray(item.why) ? item.why : [],
          plan_at: new Date().toISOString(),
        };
        /* 热点候选多带两份可回查字段（第 262 轮）：热榜展示热度（选题分 +1 的依据）与事件快照。 */
        if (Number(item.heat) > 0) topic.heat = Number(item.heat);
        if (item.hot && typeof item.hot === "object") topic.hot = item.hot;
        poolNow.push(topic);
        persisted.push({ id: topic.id, title: topic.title, source: topic.source });
      }
      writeJson(TOPICS, poolNow);
    }

    /* 还不够就如实说：不给凑数的题。 */
    return {
      ok: true,
      at: new Date().toISOString(),
      history_ready: Boolean(insight.history.published),
      rules: [
        queueRule,
        cardsHelp === null
          ? "带图与不带图还没有可比样本：先按每篇至少一张结构图执行，等 3 篇有阅读数再回来比。"
          : cardsHelp
            ? "带图均值更高（" + fmt.with_cards.avg_read + " vs " + fmt.no_cards.avg_read + "）：每篇都要有一张结构图。"
            : "不带图均值更高（" + fmt.no_cards.avg_read + " vs " + fmt.with_cards.avg_read + "）：先别硬塞图，图和题要对得上。",
        "一篇一个主张：正文只回答一个问题，图上只画这一条链路。",
        "发出去 48 小时内回填阅读/分享，否则这篇等于没做过。",
      ],
      plan,
      persisted,
      skipped_dup: skippedDup,
      shortfall: Math.max(0, n - plan.length),
      hint: plan.length < n
        ? "选题池只剩 " + plan.length + " 条能开工的：要么补证据，要么先发已排队的稿。"
        : "",
    };
  }

  /* 人话版：给 CLI 和对话用，不甩 JSON。 */
  function formatInsight(ins) {
    const L = [];
    L.push("已发布 " + ins.history.published + " 篇；能读到阅读的 " + ins.history.with_read + " 篇。");
    if (ins.reads.median != null) L.push("阅读中位数 " + ins.reads.median + "，样本 " + ins.history.with_read + " 条。");
    if (ins.best && ins.best.length) L.push("最好的一篇：" + ins.best[0].title + "（" + ins.best[0].read + " 阅读）。");
    if (ins.cadence.median_gap_days != null) L.push("发布间隔中位数 " + ins.cadence.median_gap_days + " 天。");
    L.push("本机：稿 " + ins.local.articles + " 篇，可推箱 " + (ins.local.ready || 0) + " 篇（在稿 " + ins.local.waiting + " 篇，其中没配图 " + ins.local.waiting_without_cards + " 篇）。");
    for (const n of ins.notes) L.push("· " + n);
    return L.join("\n");
  }

  return { syncHistory, syncOrImport, importHistory, readHistory, scanArticles, computeInsight, planNext, hotRanked, addHotTopic, formatInsight, paths: { HISTORY, TOPICS, ARTICLES, HOT_EVENTS } };
}

module.exports = { createWechatInsight };
