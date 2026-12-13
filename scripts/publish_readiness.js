#!/usr/bin/env node
"use strict";

/**
 * 账号侧「能不能发」的真账本。
 *
 * 为什么要有它：`wx.js drafts --check` 判「有图」用的是本机 `meta.cards` 的条数，
 * 而读者看的是公众号后台那篇正文。第 49 轮拿后台真字段一核：9 篇草稿里正文 `<img>`
 * 全是 0——图只存进了 `meta.cards`，从来没被写进 `draft.md` → `article.html` → 后台。
 * 于是「8 篇可发」在后台是假的：人点进去看到的还是纯文字长文。
 *
 * 第 50 轮又往下挖了一层：读者在草稿箱列表里看到的第一行不是正文，是**摘要**。
 * 后台 10 篇里有 3 篇摘要是 `数据来源：docs/…（方。` 这种机器垃圾，还有 1 篇摘要是
 * 标题重一遍——而这里全判 ready。判据只看了「正文有没有图」，没看「门面那一行是不是人话」。
 *
 * 所以判 ready 的条件全部来自后台字段，且都是读者真能看见的东西：
 *   正文至少 1 张图、封面在、摘要成句且不是在念文件名、标题没被砍断、正文字数够，
 *   以及——本机能对上源（对不上就是改不了的幽灵稿，不算 Bot 推出来的待发）。
 *
 *   node scripts/publish_readiness.js            # 人话报告
 *   node scripts/publish_readiness.js --json     # 给脚本用
 *   node scripts/publish_readiness.js --fix      # 只提议怎么修（不动账号）
 *   node scripts/publish_readiness.js --fix --apply   # 真改摘要，并回写本机 media_id
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
/* 正文字数下限：这个号的样子是「一张图 + 极短引导」，wechat-writer 的 card 体
   本来就是 80–420 字。设 200 会把合规的短稿判成「先修」，那是假警报——所以取 120。 */
const MIN_CHARS = 120;
/* 摘要上限：超过这个长度还没收句号，读者在列表页看到的就是半句话。 */
const DIGEST_MAX = 40;
/* 标题末字落在这些虚词上，几乎只能是被截到上限砍断的（真标题不会以「一」结尾）。 */
const CUT_TAIL = "的了和与或而被把给向对在是就都也个一";

function dataRoot() {
  return process.env.BITBOT_DATA_ROOT || path.join(REPO, "data");
}

/* 只用来做「这行字是不是把标题又念了一遍」的比较：空格、标点不参与。 */
function normText(s) {
  return String(s || "").replace(/[\s\u3000]+/g, "").replace(/[。！？；，、：…—「」『』（）()【】]/g, "");
}

/**
 * 摘要毛病：后台的摘要才是读者在列表页真正看到的那一行。
 * 先 trim 再判，所以「前后带空格」单独算一条——列表页上它会顶格/缩进，很扎眼。
 */
function digestIssue(digest, opts) {
  const o = opts || {};
  const raw = String(digest == null ? "" : digest);
  const t = raw.trim();
  if (!t) return "没有摘要";
  if (/^数据来源\s*[：:]/.test(t)) return "摘要在念文件名（「数据来源：…」），读者只会看到一个路径";
  const open = (t.match(/（/g) || []).length;
  const close = (t.match(/）/g) || []).length;
  if (open !== close) return "摘要括号没闭合（被截断在半句）";
  if (/[，、：；]$/.test(t) || /（$/.test(t)) return "摘要在半句上断了";
  if (o.title && normText(t) === normText(o.title)) return "摘要只是把标题重了一遍，读者看两遍同一句话";
  if (t.length < 12) return "摘要太短（不到 12 字）";
  if (t.length >= DIGEST_MAX && !/[。！？；…]$/.test(t)) return "摘要被截断在半句";
  if (raw !== t) return "摘要前后有多余空白（列表页会顶格或缩进）";
  return "";
}

/**
 * 标题毛病：公众号列表和转发卡片上只有标题。砍到上限却停在虚词上，
 * 读者看到的是「…给做 Agent 的人一」——这是自动化留下的伤口，不是作者写的标题。
 */
function titleIssue(title) {
  const t = String(title == null ? "" : title).trim();
  if (!t) return "没有标题";
  if (/[，、：；]$/.test(t)) return "标题在逗号上断了";
  const last = t.slice(-1);
  if (t.length >= 18 && CUT_TAIL.indexOf(last) >= 0) {
    return "标题像被砍断（末字是「" + last + "」，多半是长标题截到上限）";
  }
  return "";
}

function plainText(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, "");
}

/**
 * 判一篇后台草稿。纯函数，方便门禁用 fixture 打。
 * @param {{title?:string, content?:string, digest?:string, thumb_media_id?:string}} ni
 */
function judgeNewsItem(ni, opts) {
  const o = opts || {};
  const n = ni || {};
  const content = String(n.content || "");
  const bodyImgs = (content.match(/<img\b/gi) || []).length;
  const chars = plainText(content).length;
  const hasThumb = Boolean(String(n.thumb_media_id || "").trim());
  const digest = String(n.digest || "");
  const title = String(n.title || "");
  const issues = [];
  const ti = titleIssue(title);
  if (ti) issues.push(ti);
  if (!bodyImgs) issues.push("正文一张图都没有（人点开是纯文字）");
  if (!hasThumb) issues.push("没有封面（点发表会报 no_thumb）");
  const di = digestIssue(digest, { title });
  if (di) issues.push(di);
  if (chars < (o.minChars || MIN_CHARS)) issues.push("正文太短（" + chars + " 字）");
  return {
    title,
    verdict: issues.length ? "needs_fix" : "ready",
    issues,
    body_imgs: bodyImgs,
    has_thumb: hasThumb,
    digest_len: digest.trim().length,
    digest,
    chars,
  };
}

/**
 * 本机源索引：后台 media_id → 本地文章 id。
 * 对不上的后台稿是「幽灵稿」：本机没有 draft.md，Bot 既改不了也重生成不了，
 * 它不该被算成「Bot 推到待发」的闭环——那会让北极星的数看着漂亮，实际没人能动。
 */
function localIndex(root) {
  const dir = path.join(root || dataRoot(), "wechat-mp", "articles");
  const map = {};
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (_) { return map; }
  for (const id of entries) {
    const pj = path.join(dir, id, "publish.json");
    if (!fs.existsSync(pj)) continue;
    let p = null;
    try { p = JSON.parse(fs.readFileSync(pj, "utf8")); } catch (_) { continue; }
    const mid = typeof p.media_id === "string" ? p.media_id : "";
    if (mid) map[mid] = id;
  }
  return map;
}

/**
 * 逐篇拉后台真字段。没有凭证时如实报 no_credentials，不伪造 ready。
 */
async function auditAccount(opts) {
  const o = opts || {};
  const mp = o.mp;
  const limit = Number(o.limit || 20);
  if (!mp) return { ok: false, code: "no_client", hint: "没挂公众号客户端" };
  const list = await mp.draftList(0, limit, 1);
  if (!list || !list.ok) {
    if (list && list.dry_run) {
      return { ok: false, code: "no_credentials", hint: "没配 AppID/Secret，读不到后台真字段" };
    }
    return { ok: false, code: (list && list.code) || "draft_list_failed", hint: (list && list.hint) || "" };
  }
  const idx = o.localIndex || localIndex(o.dataRoot);
  const rows = [];
  for (const it of list.items || []) {
    const g = await mp.draftGet(it.media_id);
    const ni = (g && g.ok && g.item && g.item[0]) || null;
    if (!ni) {
      rows.push({
        media_id: it.media_id || "",
        title: "(后台读不到这篇)",
        verdict: "unknown",
        issues: ["draft/get 失败：" + ((g && (g.hint || g.errmsg)) || "未知")],
        body_imgs: null,
        has_thumb: null,
        digest_len: 0,
        chars: 0,
        local_id: idx[it.media_id] || "",
      });
      continue;
    }
    const row = Object.assign({ media_id: it.media_id || "" }, judgeNewsItem(ni, o));
    row.local_id = idx[it.media_id] || "";
    if (!row.local_id) {
      row.issues = row.issues.concat(["本机没有这篇的源（后台幽灵稿，Bot 改不了，不算待发）"]);
      row.verdict = "needs_fix";
    }
    rows.push(row);
  }
  const count = (v) => rows.filter((r) => r.verdict === v).length;
  const n = rows.length;
  const withImg = rows.filter((r) => Number(r.body_imgs) > 0).length;
  const withThumb = rows.filter((r) => r.has_thumb).length;
  const ready = count("ready");
  return {
    ok: true,
    total: n,
    ready,
    needs_fix: count("needs_fix"),
    unknown: count("unknown"),
    with_image: withImg,
    with_thumb: withThumb,
    orphans: rows.filter((r) => !r.local_id).length,
    rows,
  };
}

/* ---- 摘要提议：只从正文里挑一句，不编 ---- */

function paragraphs(md) {
  return String(md || "")
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => !/^!\[/.test(s) && !/^#{1,6}\s/.test(s) && !/^\|/.test(s)
      && !/^数据来源/.test(s) && !/^>/.test(s));
}

function sentences(text) {
  return String(text)
    .replace(/[*`]/g, "")
    .split(/(?<=[。！？])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 从正文里挑一句当摘要：跳过「数据来源」行、图、标题、表格、引语，
 * 去掉「先说结论：」这类口头开场，超过上限就在逗号处收句。
 * 挑不出来就返回空串——宁可报「要人写」，不拼一句假话。
 */
function proposeDigest(body, opts) {
  const o = opts || {};
  const max = o.max || 44;
  for (const p of paragraphs(body).slice(0, 4)) {
    for (const s of sentences(p)) {
      const t = s.replace(/^(先说结论|结论先说|先说答案|结论)[：:]\s*/, "").trim();
      if (t.length < 12) continue;
      if (/^数据来源/.test(t)) continue;
      if (o.title && normText(t) === normText(o.title)) continue;
      if (t.length <= max) return { digest: t, source: "body" };
      const cut = t.slice(0, max);
      const i = Math.max(cut.lastIndexOf("，"), cut.lastIndexOf("；"), cut.lastIndexOf("："));
      if (i >= 12) return { digest: cut.slice(0, i) + "。", source: "body_cut" };
      return { digest: cut.slice(0, max - 1) + "…", source: "body_cut" };
    }
  }
  return { digest: "", source: "none" };
}

/**
 * 给「门面有问题」的稿子出修法：默认只读。
 * 摘要优先用 `<文章>/digest.txt`（人/ Bot 从正文里挑的那一句，留在稿子边上可复核），
 * 没有才用 proposeDigest 从 draft.md 里挑。
 */
function planFixes(acc, opts) {
  const o = opts || {};
  const root = o.dataRoot || dataRoot();
  const out = [];
  for (const row of acc.rows || []) {
    const face = (row.issues || []).filter((s) => /摘要|标题/.test(s));
    const base = { title: row.title, media_id: row.media_id, local_id: row.local_id || "", issues: row.issues || [], from: row.digest || "" };
    /* 幽灵稿先报：它连正文都不在本机，「摘要」都无从谈起，必须进人那一栏，不能被过滤掉。 */
    if (!row.local_id) {
      out.push(Object.assign(base, { action: "manual", why: "本机没有源，改不了；要删除或补源得人拍板" }));
      continue;
    }
    if (!face.length) continue;
    const dir = path.join(root, "wechat-mp", "articles", row.local_id);
    let body = "";
    try { body = fs.readFileSync(path.join(dir, "draft.md"), "utf8"); } catch (_) { /* 没正文就按空 */ }
    let curated = "";
    try { curated = fs.readFileSync(path.join(dir, "digest.txt"), "utf8").trim(); } catch (_) { /* 没有就用正文挑 */ }
    /* 只认「标题…」开头的毛病：摘要那条里也有「标题」二字（「只是把标题重了一遍」），
       拿 /标题/ 一测就把摘要问题当标题问题，工具立刻退化成「要人看」。 */
    const titleBroken = face.some((s) => /^标题/.test(s));
    const prop = curated ? { digest: curated, source: "digest.txt" } : proposeDigest(body, { title: row.title });
    const why = [];
    if (titleBroken) why.push("标题像被砍断，工具不替人编标题");
    if (prop.digest) {
      const bad = digestIssue(prop.digest, { title: row.title });
      if (bad) why.push("提议的摘要自己也过不了闸：" + bad);
      else why.push("摘要换成正文里的一句（" + prop.source + "）");
    } else why.push("正文里挑不出成句的一句话，要人写");
    out.push(Object.assign(base, {
      action: prop.digest && !titleBroken ? "digest" : "manual",
      to: prop.digest || "",
      source: prop.source,
      why: why.join("；"),
    }));
  }
  return {
    ok: true,
    plans: out,
    fixable: out.filter((p) => p.action === "digest").length,
    manual: out.filter((p) => p.action === "manual").length,
  };
}

function syncLocalMediaId(root, localId, oldId, newId) {
  if (!localId || !newId || newId === oldId) return false;
  const pj = path.join(root || dataRoot(), "wechat-mp", "articles", localId, "publish.json");
  if (!fs.existsSync(pj)) return false;
  let p = {};
  try { p = JSON.parse(fs.readFileSync(pj, "utf8")); } catch (_) { return false; }
  p.media_id = newId;
  p.prev_media_id = oldId;
  p.at = new Date().toISOString();
  fs.writeFileSync(pj, JSON.stringify(p, null, 1) + "\n", "utf8");
  return true;
}

function syncLocalDigest(root, localId, digest) {
  if (!localId || !digest) return false;
  const mj = path.join(root || dataRoot(), "wechat-mp", "articles", localId, "meta.json");
  if (!fs.existsSync(mj)) return false;
  let m = {};
  try { m = JSON.parse(fs.readFileSync(mj, "utf8")); } catch (_) { return false; }
  m.digest = digest;
  fs.writeFileSync(mj, JSON.stringify(m, null, 1) + "\n", "utf8");
  return true;
}

/**
 * 发布前最后一道：`publish` 会把本机 `meta.digest` 原样写回后台
 * （`wechat_pipeline.draftPayload` 是 `meta.digest || autoDigest(body)`）。
 *
 * 第 51 轮真踩了一次：给《2 次回滚后》补首图 → review → design → publish，
 * 后台摘要从「上周，我把同一版 Skill 又跑了一遍…」退回成本机那行机器垃圾
 * 「 2 次回滚后…每条 3」。发布成功了、草稿还在、图也在，只有门面被悄悄换掉，
 * 没有任何一步报错——正是第 50 轮那道闸要防的东西，走了另一扇门进来。
 *
 * 所以判据不能只在「核账号」时用一次，写账号之前必须再看一眼本机那一行。
 * 只读；要不要改由调用方决定（`syncLocalDigest` 负责写）。
 */
function precheckLocalDigest(articleId, opts) {
  const o = opts || {};
  const root = o.dataRoot || dataRoot();
  const dir = path.join(root, "wechat-mp", "articles", String(articleId || ""));
  const mj = path.join(dir, "meta.json");
  if (!fs.existsSync(mj)) return { ok: false, code: "no_meta", hint: "本机没有这篇的 meta.json，publish 无从取值" };
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(mj, "utf8")); } catch (err) {
    return { ok: false, code: "meta_unreadable", hint: "读不懂 meta.json：" + String((err && err.message) || err) };
  }
  const digest = String(meta.digest || "");
  const issue = digestIssue(digest, { title: meta.title || "" });
  if (!issue) return { ok: true, digest };
  let body = "";
  try { body = fs.readFileSync(path.join(dir, "draft.md"), "utf8"); } catch (_) { body = ""; }
  const prop = body ? proposeDigest(body, { title: meta.title || "", max: DIGEST_MAX }) : null;
  /* proposeDigest 返回 { digest, source }，这里只要那一行字——直接透传会把
     `[object Object]` 拼进给人看的提示里（P20b 抓到的）。 */
  const proposal = prop && prop.digest ? String(prop.digest) : "";
  return {
    ok: false,
    code: "digest_not_speakable",
    title: String(meta.title || ""),
    digest,
    issue,
    proposal,
    hint: "这一行发出去就是读者在列表页看到的摘要。" + (proposal
      ? "正文里有一句能用：「" + proposal + "」——加 --fix-digest 就写本机再发。"
      : "正文里挑不出一句能当摘要的，先改稿；确实要发加 --force-digest。"),
  };
}

async function applyFixes(acc, opts) {
  const o = opts || {};
  const root = o.dataRoot || dataRoot();
  const plan = planFixes(acc, { dataRoot: root });
  const done = [];
  for (const p of plan.plans) {
    if (p.action !== "digest") { done.push(Object.assign({}, p, { applied: false })); continue; }
    const g = await o.mp.draftGet(p.media_id);
    const item = g && g.ok && Array.isArray(g.item) ? g.item[0] : null;
    if (!item) { done.push(Object.assign({}, p, { applied: false, error: "读不到草稿原文，没改" })); continue; }
    const up = await o.mp.draftUpdate(p.media_id, Object.assign({}, item, { digest: p.to }));
    if (!up || !up.ok) {
      done.push(Object.assign({}, p, { applied: false, error: (up && up.error) || "draft/update 失败" }));
      continue;
    }
    syncLocalDigest(root, p.local_id, p.to);
    const moved = syncLocalMediaId(root, p.local_id, p.media_id, up.media_id);
    done.push(Object.assign({}, p, { applied: true, media_id_changed: moved }));
  }
  return { ok: true, done, applied: done.filter((d) => d.applied).length };
}

function formatReport(r) {
  if (!r || !r.ok) return "账号侧账本读不到：" + ((r && (r.hint || r.code)) || "未知");
  const L = [];
  L.push("# 账号侧能不能发：" + r.total + " 篇");
  L.push("");
  L.push("> 只读后台真字段（draft/get）；不改稿、不改账号。判 ready 只看读者真能看到的东西——"
    + "正文的图、封面、列表页那一行摘要、标题、字数，以及本机能不能对上源。");
  L.push("");
  L.push("| 项 | 数 |");
  L.push("|---|---|");
  L.push("| 草稿箱篇数 | " + r.total + " |");
  L.push("| 正文有图 | " + r.with_image + " |");
  L.push("| 有封面 | " + r.with_thumb + " |");
  L.push("| 本机有源 | " + (r.total - (r.orphans || 0)) + " |");
  L.push("| **现在能发** | **" + r.ready + "** |");
  L.push("| 先修 | " + r.needs_fix + " |");
  if (r.orphans) L.push("| 本机无源（幽灵稿） | " + r.orphans + " |");
  if (r.unknown) L.push("| 读不到 | " + r.unknown + " |");
  L.push("");
  for (const row of r.rows) {
    const mark = row.verdict === "ready" ? "✓" : row.verdict === "needs_fix" ? "!" : "?";
    L.push("- " + mark + " 《" + row.title + "》");
    if (row.issues.length) L.push("      · " + row.issues.join(" · "));
    if (!row.local_id) L.push("      · 本机源：没有");
  }
  L.push("");
  if (!r.with_image) {
    L.push("**一句话**：后台" + r.total + " 篇的正文一张图都没有。本地 `drafts --check` 说的「有图」数的是");
    L.push("`meta.cards` 的记录条数——图存进了 meta，没进 `draft.md`，也就没进 `article.html`，所以后台看不到。");
  }
  return L.join("\n") + "\n";
}

function formatFixes(plan) {
  const L = [];
  for (const p of plan.plans) {
    L.push("[" + p.action + "] " + p.title);
    if (p.from || p.to) L.push("        摘要：" + JSON.stringify(p.from).slice(0, 46) + " → " + JSON.stringify(p.to).slice(0, 60));
    L.push("        · " + p.why);
  }
  L.push("");
  L.push("能自动改摘要 " + plan.fixable + " 篇；要人看 " + plan.manual + " 篇。");
  return L.join("\n") + "\n";
}

async function main() {
  const a = { _: [] };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const s = argv[i];
    if (s === "--json") a.json = true;
    else if (s === "--fix") a.fix = true;
    else if (s === "--apply") a.apply = true;
    else if (s === "--write") { a.write = argv[i + 1]; i += 1; }
    else a._.push(s);
  }
  const { parseEnvFile } = require(path.join(REPO, "hosts/shared/host_env"));
  const { createWechatMp } = require(path.join(REPO, "hosts/shared/wechat_mp"));
  const merged = {};
  for (const f of [path.join(REPO, "hosts/desktop/.env.local"), path.join(REPO, ".env.local")]) {
    Object.assign(merged, parseEnvFile(f));
  }
  const env = Object.assign(merged, process.env);
  const root = dataRoot();
  const mp = createWechatMp({ dataRoot: root, env });
  const r = await auditAccount({ mp, dataRoot: root });
  if (a.fix) {
    if (!r.ok) {
      process.stdout.write("账号侧账本读不到：" + (r.hint || r.code) + "\n");
      process.exitCode = 1;
      return;
    }
    const plan = planFixes(r, { dataRoot: root });
    let text = a.json ? JSON.stringify(plan, null, 2) + "\n" : formatFixes(plan);
    if (a.apply) {
      const res = await applyFixes(r, { mp, dataRoot: root });
      const L = [text.trimEnd(), ""];
      L.push("已写回账号：" + res.applied + " 篇。");
      for (const d of res.done) {
        if (d.applied) {
          L.push("  ✓ 《" + d.title + "》· 摘要=" + JSON.stringify(d.to)
            + (d.media_id_changed ? "（media_id 变了，已回写本机）" : ""));
        } else if (d.action === "digest") {
          L.push("  ✗ 《" + d.title + "》· " + (d.error || "unknown"));
        }
      }
      text = L.join("\n") + "\n";
    } else if (!a.json) {
      text = text + "\n（默认只算不写；确认后加 --apply 才改账号摘要）\n";
    }
    if (a.write) {
      fs.mkdirSync(path.dirname(path.resolve(a.write)), { recursive: true });
      fs.writeFileSync(path.resolve(a.write), text, "utf8");
    }
    process.stdout.write(text);
    return;
  }
  const text = a.json ? JSON.stringify(r, null, 2) + "\n" : formatReport(r);
  if (a.write) {
    fs.mkdirSync(path.dirname(path.resolve(a.write)), { recursive: true });
    fs.writeFileSync(path.resolve(a.write), text, "utf8");
  }
  process.stdout.write(text);
  if (!r.ok || r.needs_fix || r.unknown) process.exitCode = 1;
}

if (require.main === module) main().catch((e) => {
  process.stderr.write("✗ " + (e && e.message ? e.message : e) + "\n");
  process.exitCode = 1;
});

module.exports = {
  judgeNewsItem, auditAccount, formatReport, digestIssue, titleIssue,
  proposeDigest, planFixes, formatFixes, applyFixes, localIndex,
  syncLocalMediaId, syncLocalDigest, precheckLocalDigest, normText, MIN_CHARS, DIGEST_MAX,
};
