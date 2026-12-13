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
 * 这里只读后台，不改稿、不改账号。判 ready 的条件全部来自后台字段：
 *   正文至少 1 张图、封面在、摘要是成句的、正文字数够。
 *
 *   node scripts/publish_readiness.js            # 人话报告
 *   node scripts/publish_readiness.js --json     # 给脚本用
 *   node scripts/publish_readiness.js --write harness/reports/x.md
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
/* 正文字数下限：这个号的样子是「一张图 + 极短引导」，wechat-writer 的 card 体
   本来就是 80–420 字。设 200 会把合规的短稿判成「先修」，那是假警报——所以取 120。 */
const MIN_CHARS = 120;

/* 摘要毛病：后台的摘要才是读者在列表页真正看到的那一行。 */
function digestIssue(digest) {
  const s = String(digest || "");
  const t = s.trim();
  if (!t) return "没有摘要";
  if (t.length < 12) return "摘要太短（不到 12 字）";
  if (t.length >= 40 && !/[。！？；…]$/.test(t)) return "摘要被截断在半句";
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
  const issues = [];
  if (!bodyImgs) issues.push("正文一张图都没有（人点开是纯文字）");
  if (!hasThumb) issues.push("没有封面（点发表会报 no_thumb）");
  const di = digestIssue(digest);
  if (di) issues.push(di);
  if (chars < (o.minChars || MIN_CHARS)) issues.push("正文太短（" + chars + " 字）");
  return {
    title: String(n.title || ""),
    verdict: issues.length ? "needs_fix" : "ready",
    issues,
    body_imgs: bodyImgs,
    has_thumb: hasThumb,
    digest_len: digest.trim().length,
    chars,
  };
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
      });
      continue;
    }
    rows.push(Object.assign({ media_id: it.media_id || "" }, judgeNewsItem(ni, o)));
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
    rows,
  };
}

function formatReport(r) {
  if (!r || !r.ok) return "账号侧账本读不到：" + ((r && (r.hint || r.code)) || "未知");
  const L = [];
  L.push("# 账号侧能不能发：" + r.total + " 篇");
  L.push("");
  L.push("> 只读后台真字段（draft/get）；不改稿、不改账号。判 ready 只看读者真能看到的东西。");
  L.push("");
  L.push("| 项 | 数 |");
  L.push("|---|---|");
  L.push("| 草稿箱篇数 | " + r.total + " |");
  L.push("| 正文有图 | " + r.with_image + " |");
  L.push("| 有封面 | " + r.with_thumb + " |");
  L.push("| **现在能发** | **" + r.ready + "** |");
  L.push("| 先修 | " + r.needs_fix + " |");
  if (r.unknown) L.push("| 读不到 | " + r.unknown + " |");
  L.push("");
  for (const row of r.rows) {
    const mark = row.verdict === "ready" ? "✓" : row.verdict === "needs_fix" ? "!" : "?";
    L.push("- " + mark + " 《" + row.title + "》");
    if (row.issues.length) L.push("      · " + row.issues.join(" · "));
  }
  L.push("");
  if (!r.with_image) {
    L.push("**一句话**：后台" + r.total + " 篇的正文一张图都没有。本地 `drafts --check` 说的「有图」数的是");
    L.push("`meta.cards` 的记录条数——图存进了 meta，没进 `draft.md`，也就没进 `article.html`，所以后台看不到。");
  }
  return L.join("\n") + "\n";
}

async function main() {
  const a = { _: [] };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const s = argv[i];
    if (s === "--json") a.json = true;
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
  const dataRoot = process.env.BITBOT_DATA_ROOT || path.join(REPO, "data");
  const mp = createWechatMp({ dataRoot, env });
  const r = await auditAccount({ mp });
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

module.exports = { judgeNewsItem, auditAccount, formatReport, digestIssue, MIN_CHARS };
