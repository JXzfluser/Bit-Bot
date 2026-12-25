#!/usr/bin/env node
"use strict";

/**
 * 公众号流水线 CLI。
 *
 *   node scripts/wx.js doctor
 *   node scripts/wx.js topic add --title "…" --kind 实测 --evidence https://…
 *   node scripts/wx.js topic list
 *   node scripts/wx.js new --title "…" --kind 实测 --topic t1
 *   node scripts/wx.js draft --id <id> --file /tmp/draft.md
 *   node scripts/wx.js review --id <id>
 *   node scripts/wx.js design --id <id>
 *   node scripts/wx.js cover --id <id> --file cover.png
 *   node scripts/wx.js publish --id <id>            # 只进草稿箱
 *   node scripts/wx.js publish --id <id> --fix-digest   # 本机摘要不成句时，先用正文那句替换再发
 *   node scripts/wx.js publish --id <id> --force-digest # 明知摘要不对也要发（会原样写回后台）
 *   node scripts/wx.js publish --id <id> --live --yes   # 真群发（不可撤回）
 *   node scripts/wx.js drafts                       # 列草稿箱（title/media_id）
 *   node scripts/wx.js dup [--drafts] [--all]       # 本机稿件里哪几篇是同一件事的两个版本
 *   node scripts/wx.js draft-delete --media <id>    # 删草稿箱一篇（不可恢复）
 *   node scripts/wx.js board                        # 人话状态板（催发表 / 无 media_id）
 *   node scripts/wx.js find --title "一篇标题"       # 按标题解析 article id
 *   node scripts/wx.js card --file <spec.json>      # 批渲贴图并写回 meta.cards
 *   node scripts/wx.js track --id <id> --read 312 --share 9 --comment 3 --followers 2
 *   node scripts/wx.js track --title "一篇标题" --read 312   # 发表后按标题回填
 *   node scripts/wx.js link --id <id> --url "<后台复制的那条链接>"  # 核实发表并记下 url
 *   node scripts/wx.js eval --id <id>
 *   node scripts/wx.js report --from 2026-12-01 --to 2026-12-07
 *
 * 凭证在 hosts/desktop/.env.local：BITBOT_WX_MP_APPID / BITBOT_WX_MP_SECRET。
 * 没凭证时一切写操作都是干跑，不会伪造 media_id。
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { parseEnvFile } = require(path.join(REPO, "hosts/shared/host_env"));
const { createWechatMp } = require(path.join(REPO, "hosts/shared/wechat_mp"));
const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline"));
const { createWechatInsight } = require(path.join(REPO, "hosts/shared/wechat_insight"));

function env() {
  /* 优先级：真实进程环境 > .env.local（与桌面主进程一致，见 main.js 的
     loadEnvLocalFiles：不覆盖 process.env）。写反会让门禁的注入失效。 */
  const merged = {};
  for (const file of [path.join(REPO, "hosts/desktop/.env.local"), path.join(REPO, ".env.local")]) {
    Object.assign(merged, parseEnvFile(file));
  }
  return Object.assign(merged, process.env);
}

function dataRoot() {
  return process.env.BITBOT_DATA_ROOT || path.join(REPO, "data");
}

/* doctor 只回答「有没有」，不解析、不回显 Secret；凭证解析仍由 wechat_mp 负责。 */
function hasStoredWechatCredentials() {
  try {
    const conn = JSON.parse(fs.readFileSync(path.join(dataRoot(), "desktop", "connections.json"), "utf8"));
    const appid = String(((((conn || {}).items || {}).wechat_mp || {}).config || {}).appid || "").trim();
    const sec = JSON.parse(fs.readFileSync(path.join(dataRoot(), "desktop", "connection-secrets.json"), "utf8"));
    const secret = String((((sec || {}).wechat_mp) || {}).secret || "").trim();
    return Boolean(appid && secret);
  } catch (_) {
    return false;
  }
}

function argMap(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out[key] = true;
      else { out[key] = next; i += 1; }
    } else out._.push(a);
  }
  return out;
}

function say(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
}

function fail(msg, extra) {
  process.stderr.write("✗ " + msg + "\n");
  if (extra) process.stderr.write(JSON.stringify(extra, null, 2) + "\n");
  process.exitCode = 1;
}

function build() {
  const e = env();
  const mp = createWechatMp({ dataRoot: dataRoot(), env: e });
  const pipe = createWechatPipeline({ dataRoot: dataRoot(), mp });
  const insight = createWechatInsight({ dataRoot: dataRoot(), mp });
  return { e, mp, pipe, insight };
}

/** 标题 → article id：先精确，再包含；多命中取创建最新。 */
function resolveArticleId(pipe, opts) {
  const o = opts || {};
  if (o.id) return { ok: true, id: String(o.id), match: "id" };
  const title = String(o.title || "").trim();
  if (!title) return { ok: false, error: "缺 --id 或 --title" };
  const arts = typeof pipe.listArticles === "function" ? pipe.listArticles() : [];
  const exact = arts.filter((a) => String((a && a.title) || "").trim() === title);
  if (exact.length === 1) return { ok: true, id: exact[0].id, match: "exact", title: exact[0].title };
  if (exact.length > 1) {
    return { ok: true, id: exact[0].id, match: "exact_newest", title: exact[0].title, candidates: exact.map((a) => a.id) };
  }
  const soft = arts.filter((a) => {
    const t = String((a && a.title) || "").trim();
    return t && (t.includes(title) || title.includes(t));
  });
  if (soft.length === 1) return { ok: true, id: soft[0].id, match: "contains", title: soft[0].title };
  if (soft.length > 1) {
    return {
      ok: false,
      error: "title_ambiguous",
      candidates: soft.map((a) => ({ id: a.id, title: a.title })),
    };
  }
  return { ok: false, error: "title_not_found", title };
}

/** 第 271 轮：问控制面「阿里云主机的固定出口 IP 是多少」（GET /v1/wx/egress；失败返回空串，不编）。 */
async function relayEgressIp(e) {
  const { resolveControlToken, DEFAULT_CONTROL_URL } = require(path.join(REPO, "hosts/shared/wechat_mp.js"));
  const token = resolveControlToken(e || {}, dataRoot());
  if (!token) return "";
  const base = String((e && e.BITBOT_CONTROL_URL) || DEFAULT_CONTROL_URL).replace(/\/+$/, "");
  try {
    const res = await fetch(base + "/v1/wx/egress", {
      headers: { Authorization: "Bearer " + token },
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined,
    });
    const j = await res.json();
    return String((j && j.ok && j.egress_ip) || "");
  } catch (_) { return ""; }
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || "status";
  const a = argMap(argv.slice(1));
  const { e, mp, pipe, insight } = build();

  if (cmd === "doctor") {
    const caps = await mp.capabilities({ probe: true });
    const account = require(path.join(REPO, "hosts/shared/wechat_account.js"));
    /* 40164 时把当前出口 IP 现查出来：白名单是唯一还得人动手的格子，
       别让人先自己去查 IP 才敢动手。查不到就空着，doctorLine 会说人话。
       第 271 轮：走阿里云固定出口（relay）时，出口 IP 是主机的固定 IP（由控制面回传），不是本机 IP。 */
    const egressMode = typeof mp.egress === "function" ? mp.egress().mode : "direct";
    const egress = Number(caps && caps.errcode) === 40164
      ? (egressMode === "relay" ? await relayEgressIp(e) : await account.egressIp())
      : "";
    const hasEnv = Boolean(e.BITBOT_WX_MP_APPID && e.BITBOT_WX_MP_SECRET);
    const label = hasEnv
      ? "环境变量已配置"
      : hasStoredWechatCredentials()
        ? "连接表已配置"
        : caps.level !== "none"
          ? "已配置（来源未识别）"
          : "未配置";
    say({
      dry_run: Boolean(caps.dry_run),
      appid: label,
      secret: label,
      capabilities: caps,
      data: pipe.paths.root,
      egress_mode: egressMode,
      ...(Number(caps && caps.errcode) === 40164
        ? { egress_ip: egress || "（没查到）", do_now: account.doctorLine({ errcode: 40164, ip: egress, egress: egressMode }) }
        : {}),
      hint: account.capsLine({ can_draft: caps.can_draft, errcode: caps.errcode, egress: egressMode }),
    });
    return;
  }

  if (cmd === "status") {
    const list = pipe.listArticles();
    say(list.map((x) => ({ id: x.id, stage: x.stage, kind: x.kind, title: x.title })));
    return;
  }

  /* dup：本机稿件（以及 --drafts 时的账号草稿箱）里，哪些篇是同一件事的两个版本。
     不写不改地只看；判断口径在 hosts/shared/topic_dedup.js。 */
  if (cmd === "dup") {
    const dedup = require(path.join(REPO, "hosts/shared/topic_dedup.js"));
    const items = insight.scanArticles().map((x) => ({ id: x.id, title: x.title, stage: x.stage }));
    if (a.drafts && mp && mp.configured) {
      const r = await mp.draftList(0, 20, 1).catch(() => null);
      for (const it of (r && r.items) || []) {
        const c = (it && it.content && it.content.news_item && it.content.news_item[0]) || {};
        items.push({ id: it.media_id || c.title, title: c.title || "", stage: "in_draft_box" });
      }
    }
    const pairs = dedup.findPairs(items, { minLevel: a.all ? "suspect" : "dup" });
    if (a.json) { say({ ok: true, scanned: items.length, pairs }); return; }
    const stageOf = new Map(items.map((x) => [x.id, x.stage || "-"]));
    const L = [];
    for (const p of pairs) {
      L.push("[" + p.level + " " + p.score + "] 《" + p.a.title + "》(" + (stageOf.get(p.a.id) || "-") + ")");
      L.push("            《" + p.b.title + "》(" + (stageOf.get(p.b.id) || "-") + ")");
      L.push("            " + p.why);
    }
    L.push("");
    L.push("扫了 " + items.length + " 篇，判为同题 " + pairs.filter((p) => p.level === "dup").length + " 对"
      + (a.all ? "，疑似 " + pairs.filter((p) => p.level === "suspect").length + " 对" : "（加 --all 连疑似一起看）") + "；"
      + "这里只报事实，不删不改。");
    process.stdout.write(L.join("\n") + "\n");
    return;
  }

  if (cmd === "drafts") {
    const r = await mp.draftList(0, 20, 1);
    if (!r.ok) return fail("drafts 失败", r);
    const items = (r.items || []).map((it) => {
      const content = (it && it.content && it.content.news_item && it.content.news_item[0]) || {};
      return {
        media_id: it.media_id || "",
        title: content.title || "",
        digest: content.digest || "",
        update_time: it.update_time || 0,
      };
    });
    /* --check：把这 9 篇过一遍「能不能发」，只读、不改账号。
       人打开后台只能一篇篇点进去看，这一步把「先修哪几篇、修什么」一次说清。 */
    if (a.check || a.audit) {
      const { auditDrafts } = require(path.join(REPO, "hosts/shared/wechat_draft_audit.js"));
      const view = auditDrafts(items, insight.scanArticles());
      if (a.json) {
        say(view);
        return;
      }
      const L = [];
      for (const row of view.rows) {
        const mark = row.verdict === "ready" ? "✓ 可发" : row.verdict === "needs_fix" ? "! 先修" : "? 无对照";
        L.push(mark + "  " + row.title);
        if (row.issues.length) L.push("        · " + row.issues.join(" · "));
      }
      if (view.duplicates && view.duplicates.length) {
        L.push("");
        L.push("同题两版（字面不像，说的是同一件事）：");
        for (const p of view.duplicates) {
          L.push("  · 《" + p.a.title + "》");
          L.push("    《" + p.b.title + "》");
          L.push("      " + p.why + "（相似度 " + p.score + "）");
        }
      }
      /* 图账本补一句：产品里「有图」一直只数 meta 记录条数，那不等于图还在、
         更不等于图能复核。箱子里 22 条记录里 2 条是悬挂、20 张没有 spec（第 48 轮实测）。 */
      const { auditBox } = require(path.join(REPO, "scripts/card_audit.js"));
      const led = auditBox({ dataRoot: dataRoot() });
      L.push("");
      L.push("图账本：记录 " + led.totals.records + " 条 / 文件 " + led.totals.files + " 个 / 有 spec "
        + led.totals.spec_ok + " 张（图字相符 " + led.totals.auditable + "） / 遗留 " + led.totals.legacy + " 张"
        + (led.totals.dangling ? " / 悬挂 " + led.totals.dangling + " 条" : "")
        + (led.totals.words_not_in_draft ? " / 图字不符 " + led.totals.words_not_in_draft + " 张" : ""));
      if (led.totals.dangling) L.push("        · 悬挂记录指向的文件已被删；「有图」不该靠它撑数（清不清是你的决定）");
      if (led.totals.words_not_in_draft) L.push("        · 图字不符：图上出现了正文没有的词，按稿子的规矩该改正文（`node scripts/wx.js cards` 看细节）");
      /* 上面这些全是本机口径：本地有图 ≠ 后台有图。第 49 轮核后台真字段发现
         9 篇草稿正文一张图都没有——图只进了 meta.cards，没进 draft.md。 */
      const { auditAccount } = require(path.join(REPO, "scripts/publish_readiness.js"));
      const acc = await auditAccount({ mp, dataRoot: dataRoot() });
      L.push("");
      if (acc.ok) {
        L.push("账号侧（后台真字段）：" + acc.total + " 篇里正文有图 " + acc.with_image + " 篇 / 有封面 "
          + acc.with_thumb + " 篇 / 现在能发 " + acc.ready + " 篇");
        if (acc.ready !== view.ready) {
          /* 两个口径并列摆着比藏起来好：本地看 meta.cards 和本地摘要，看不到正文里到底有没有图。 */
          L.push("        · 本地判 " + view.ready + " 篇、后台判 " + acc.ready + " 篇，以后台为准"
            + "（本地「有图」数的是 meta.cards 记录；`fit_first_card.js --all` 看该给哪几篇插首图）");
        }
      } else {
        L.push("账号侧（后台真字段）：读不到（" + (acc.hint || acc.code) + "）");
      }
      L.push("");
      for (const line of view.summary) L.push(line);
      process.stdout.write(L.join("\n") + "\n");
      return;
    }
    /* --fix：给「先修」的稿子出具体改法；默认只算不写，--apply 才动账号。
       写账号只改摘要（正文、图、封面一律照服务器原样回写），且只动机器产出的稿子。 */
    if (a.fix) {
      const { auditDrafts, proposeFixes } = require(path.join(REPO, "hosts/shared/wechat_draft_audit.js"));
      const { autoDigest } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
      const arts = insight.scanArticles().map((x) => {
        let body = "";
        try { body = fs.readFileSync(path.join(pipe.paths.articlesDir, x.id, "draft.md"), "utf8"); } catch (_) { /* 没正文就按空 */ }
        return Object.assign({}, x, { body });
      });
      const plan = proposeFixes(auditDrafts(items, arts).rows, arts, { autoDigest });
      if (a.json) { say(plan); return; }
      const L = [];
      for (const p of plan.proposals) {
        if (p.action === "none") continue;
        L.push("[" + p.action + "] " + p.title);
        if (p.action === "skip") L.push("        · " + p.why);
        else {
          if (p.from || p.to) L.push("        摘要：" + JSON.stringify(p.from).slice(0, 46) + " → " + JSON.stringify(p.to).slice(0, 46));
          L.push("        · " + p.why);
        }
      }
      L.push("");
      L.push("能自动改摘要 " + plan.fixable_digest + " 篇；缺图要出图 " + plan.need_card + " 篇；要人看 " + plan.manual + " 篇；不动 " + plan.skipped + " 篇。");
      if (a.apply) {
        const done = [];
        for (const p of plan.proposals) {
          if (!(p.action.indexOf("digest") >= 0) || !p.to || !p.media_id) continue;
          const g = await mp.draftGet(p.media_id);
          const item = g && g.ok && Array.isArray(g.item) ? g.item[0] : null;
          if (!item) { done.push({ title: p.title, ok: false, error: "读不到草稿原文，没改" }); continue; }
          const up = await mp.draftUpdate(p.media_id, Object.assign({}, item, { digest: p.to }));
          done.push({ title: p.title, ok: !!(up && up.ok), digest: p.to, error: up && up.error });
        }
        L.push("已写回账号：" + done.filter((d) => d.ok).length + " 篇；失败 " + done.filter((d) => !d.ok).length + " 篇。");
        for (const d of done) if (!d.ok) L.push("  ✗ " + d.title + " · " + (d.error || "unknown"));
      } else {
        L.push("（默认只算不写；确认后加 --apply 才改账号摘要）");
      }
      process.stdout.write(L.join("\n") + "\n");
      return;
    }
    say({ ok: true, total: r.total, items });
    return;
  }

  if (cmd === "board") {
    const { humanBoardView } = require(path.join(REPO, "hosts/shared/wechat_human_board.js"));
    const raw = pipe.statusBoard();
    const view = humanBoardView(raw);
    if (a.json || a.raw) {
      say(view);
      return;
    }
    if (view.text) {
      process.stdout.write(String(view.text).trim() + "\n");
      return;
    }
    process.stdout.write((view.headline || "暂时读不到稿件进度") + "\n");
    return;
  }

  if (cmd === "history") {
    const file = a.import || a.file || "";
    const r = file ? insight.importHistory(String(file)) : await insight.syncOrImport({ days: a.days, pages: a.pages });
    say(r);
    if (!r.ok) process.exitCode = 2;
    return;
  }

  if (cmd === "insight") {
    const r = insight.computeInsight();
    if (a.json) {
      say(r);
      return;
    }
    process.stdout.write(insight.formatInsight(r) + "\n");
    return;
  }

  if (cmd === "plan") {
    const r = insight.planNext({ n: a.n, persist: a.persist === true });
    /* --spec：每条计划自带一张图的骨架（结构齐全、内容留洞）。
     * 这样 Bot 不用现编 6 行 JSON 才能出图——照着正文把洞填掉就行。
     * 骨架带 `holes` 与 `（待补）` 标记，所以它天然过不了 `card --check`，不会误发。 */
    if (a.spec) {
      const { skeleton } = require(path.join(REPO, "scripts/wx_card_spec.js"));
      r.plan = (r.plan || []).map((p) => Object.assign({}, p, { card_spec: skeleton(p) }));
    }
    if (a.json) {
      say(r);
      return;
    }
    const L = [];
    for (let i = 0; i < r.plan.length; i++) {
      const p = r.plan[i];
      L.push((i + 1) + ". " + p.title + "（" + p.kind + " · " + p.form + "）");
      for (const w of p.why || []) L.push("   - " + w);
      if (p.card_spec) {
        L.push("   图：标题「" + p.card_spec.title + "」· 强调「" + (p.card_spec.accent || "—") + "」· 还要填 " + (p.card_spec.holes || []).join("/"));
      }
    }
    if (!r.plan.length) L.push("没有可开工的题：先补证据或先发表排队的稿。");
    L.push("");
    for (const rule of r.rules || []) L.push("· " + rule);
    if (r.hint) L.push("\n" + r.hint);
    process.stdout.write(L.join("\n") + "\n");
    return;
  }

  if (cmd === "hotadd") {
    /* 第 262 轮：把热榜一条热点加进选题池；--id 优先，其次 --title 按标题在热榜里匹配。 */
    const r = insight.addHotTopic({ id: a.id || a.hot || a.title || "" });
    if (a.json) { say(r); return; }
    if (!r.ok) return fail(r.error || "热点没入池", r.code);
    if (!r.added) { process.stdout.write("选题池里已有这一条：" + (r.title || "") + "\n"); return; }
    process.stdout.write("已加入选题池：" + r.topic.title + "（" + r.topic.id + "）\n");
    return;
  }

  if (cmd === "draft-delete") {
    const mid = a.media || a["media-id"] || a.media_id || "";
    if (!mid) return fail("缺 --media <media_id>");
    if (!a.yes) return fail("草稿箱删除不可恢复：请加 --yes");
    const r = await mp.draftDelete(mid);
    let local = null;
    if (r && r.ok && typeof pipe.markDeletedFromDraftBox === "function") {
      local = pipe.markDeletedFromDraftBox(mid);
    }
    say(Object.assign({}, r, { local }));
    if (!r.ok) process.exitCode = 2;
    return;
  }

  if (cmd === "cards") {
    /* 图账本：meta 里写了几条、文件在不在、有没有 spec、字对不对正文。只读。 */
    const { auditBox, formatReport } = require(path.join(REPO, "scripts/card_audit.js"));
    const r = auditBox({ dataRoot: dataRoot() });
    if (a.json) {
      say(r);
      return;
    }
    process.stdout.write(formatReport(r) + "\n");
    return;
  }

  if (cmd === "card") {
    const file = a.file || a._[0] || "";
    if (!file) return fail("缺 --file <spec.json>（加 --check 只校验、不出图）");
    let spec;
    try {
      spec = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      return fail("读 spec 失败：" + String((err && err.message) || err));
    }
    const { validateSpec, coverage } = require(path.join(REPO, "scripts/wx_card_spec.js"));
    const v = validateSpec(spec);
    /* 图上的字要在正文里找得到：稿子自己写的规矩，机器能核的部分先核掉。
     * 只报 warn：正文与图的取舍还是人的判断，但「正文没有这个词」必须被看见。 */
    if (a.draft) {
      let draft = "";
      try {
        draft = fs.readFileSync(a.draft, "utf8");
      } catch (err) {
        v.warnings.push({ field: "draft", code: "draft_unreadable", message: "读不到正文：" + String((err && err.message) || err) });
      }
      if (draft) v.coverage = (spec.cards || []).map((c, i) => Object.assign({ card: i }, coverage(c, draft)));
    }
    if (a.check) {
      say(v);
      if (!v.ok) process.exitCode = 2;
      return;
    }
    if (!v.ok) {
      say({ ok: false, code: "spec_invalid", errors: v.errors, warnings: v.warnings, hint: "先把缺的位填掉；确实要强渲加 --force" });
      process.exitCode = 2;
      return;
    }
    const { renderCardsFromSpec } = require(path.join(REPO, "scripts/wx_cards.js"));
    const r = renderCardsFromSpec(spec, { dataRoot: dataRoot(), force: Boolean(a.force) });
    say(Object.assign({}, r, { coverage: v.coverage }));
    if (!r.ok) process.exitCode = 2;
    return;
  }

  if (cmd === "topic") {
    const sub = a._[0] || "list";
    if (sub === "add") {
      if (!a.title) return fail("缺 --title");
      say(pipe.addTopic({ title: a.title, kind: a.kind || "", evidence: a.evidence || "", heat: Number(a.heat) || 0, note: a.note || "" }));
      return;
    }
    if (sub === "list") {
      say(pipe.rankTopics().map((t) => ({
        id: t.id, title: t.title, kind: t.kind, score: t.ranked.score,
        ready: t.ranked.ready, why: t.ranked.why,
        article_id: t.article_id || null,
      })));
      return;
    }
    return fail("未知 topic 子命令：" + sub);
  }

  if (cmd === "find") {
    const r = resolveArticleId(pipe, { id: a.id, title: a.title || a._[0] });
    say(r);
    if (!r.ok) process.exitCode = 2;
    return;
  }

  if (cmd === "new") {
    if (!a.title) return fail("缺 --title");
    /* 产线闸（第 87 轮）：箱里积压到上限、本周一篇没发时，不建新稿。
       继续产新稿会把「要挑的名单」变长，那一下点击只会更远。
       人明确要写就 --force；改存量（落稿/审稿/排版/出包/重推）不走这道闸。
       点名哪一篇必须走板的同一份口径：`need_you[0]` 是未排序的原始第一条
       （182 字那篇），板上主推却是排序后的另一篇 —— 两处各点一次就是两篇。 */
    const wip = require(path.join(REPO, "hosts/shared/wechat_wip.js"));
    const gate = pipe.wipGate();
    if (gate.frozen && a.force !== true) {
      const { feltLoopView } = require(path.join(REPO, "hosts/shared/wechat_human_board.js"));
      const felt = feltLoopView(pipe.statusBoard());
      say({
        ok: false,
        code: "wip_frozen",
        gate,
        do_now: felt.wip_line || wip.lineOf(gate, {}),
        exits: gate.exits,
      });
      process.exitCode = 2;
      return;
    }
    const s = pipe.newArticle({ title: a.title, kind: a.kind || "", topicId: a.topic || "", hook: a.hook || "", form: a.form || "" });
    say({ ok: true, id: s.id, stage: s.stage, form: s.form, wip_frozen: gate.frozen === true });
    return;
  }

  const resolved = resolveArticleId(pipe, { id: a.id, title: a.title });
  if (!resolved.ok) return fail(resolved.error || "缺 --id 或 --title", resolved);
  const id = resolved.id;

  if (cmd === "draft") {
    const text = a.file ? fs.readFileSync(a.file, "utf8") : fs.readFileSync(0, "utf8");
    const r = pipe.saveDraft(id, text);
    pipe.advance(id, "draft", "落稿");
    say({ ok: true, id, sha1: r.sha1, chars: text.length });
    return;
  }

  if (cmd === "review") {
    const r = pipe.reviewArticle(id);
    say(r);
    if (!r.ok) process.exitCode = 2;
    return;
  }

  if (cmd === "design") {
    /* 没有图就自己出一张首图：`publish_readiness` 第一条是「正文一张图都没有」，
       靠人临时做图等于 Bot 推不到「可发」。已有图则一张不动。 */
    const r = pipe.ensureLeadImage(id);
    pipe.advance(id, "design", r.cover_generated ? "排版完成 + 自动首图" : "排版完成");
    say({
      ok: true,
      id,
      bytes: r.bytes,
      cover_generated: r.cover_generated === true,
      cover: r.cover_path || "",
      cover_size: r.cover_size || "",
      cover_error: r.cover_error || "",
      html: path.join(pipe.paths.articlesDir, id, "article.html"),
    });
    return;
  }

  /* handoff：本机待发但进不了草稿箱时，出一条人能自己走完的路。
     账号白名单（40164）是人的活儿，不该让稿子跟着一起卡死。 */
  if (cmd === "handoff") {
    const hit = resolveArticleId(pipe, a);
    if (!hit.ok) return fail(hit.error, hit);
    const handoff = require(path.join(REPO, "hosts/shared/wechat_handoff.js"));
    const r = handoff.buildPackage({ dir: path.join(pipe.paths.articlesDir, hit.id), id: hit.id });
    if (!r.ok) return fail(r.code, r);
    say({
      ok: true,
      id: r.id,
      dir: r.dir,
      files: r.files,
      checks: r.checks,
      hint: "双击 paste.html 全选复制 → 后台新建图文粘贴 → 传封面 → 发表",
    });
    return;
  }

  if (cmd === "cover") {
    /* --auto：本机离线出首图（1200×511 @2x），不联网、不调模型。
       它是 publish_readiness 的前置（正文要有图、封面要有），靠人临时做图就等于
       Bot 没法独立把稿推到「可发」。出完要重排一次，article.html 才会带上首图。 */
    if (a.auto) {
      const cover = require(path.join(REPO, "hosts/shared/wechat_cover.js"));
      const r = cover.renderCover({ dir: path.join(pipe.paths.articlesDir, id), force: a.force === true });
      if (!r.ok) return fail(r.code, r);
      /* 已进箱的稿：后台那版正文是推箱那一刻冻住的。这里再排一次会把
         article.html 写晚（mtime > publish.json.at），门面闸随即判
         「箱里那版缺件」—— 为了补一张首图，反而把最好发的那篇从「等你发」
         名单里踢出去（第 88 轮现场踩到：一张图看懂… 8 → 7，主推换成 1507 字那篇）。
         所以已在箱的稿只出图、不动正文；要改正文得等它有重推的路。 */
      let pushed = false;
      try {
        const pub = JSON.parse(fs.readFileSync(path.join(pipe.paths.articlesDir, id, "publish.json"), "utf8"));
        pushed = Boolean(pub && pub.media_id);
      } catch (_) { /* 没推过 */ }
      if (pushed) {
        say({
          ok: true,
          id,
          path: r.path,
          size: r.w + "×" + r.h,
          bytes: r.bytes,
          font_size: r.font_size,
          lines: r.lines,
          html_bytes: 0,
          cover_in_body: false,
          warn: "这篇已在草稿箱：只出图、不改本机正文（改正文会让它在板上变成「箱里那版缺件」）。要把它重推一版，等出口 IP 白名单通了再来。",
          hint: "首图已就绪：cards/cover-01.png。条子上会显示它；后台那版封面要重推才换。",
        });
        return;
      }
      const re = pipe.renderHtml(id);
      say({
        ok: true,
        id,
        path: r.path,
        size: r.w + "×" + r.h,
        bytes: r.bytes,
        font_size: r.font_size,
        lines: r.lines,
        html_bytes: re.bytes,
        cover_in_body: re.cover_added,
        hint: "首图已进 article.html；要上传封面等白名单通了再 wx.js cover --file " + r.path,
      });
      return;
    }
    if (!a.file) return fail("缺 --file 或 --auto");
    const r = await mp.addMaterialImage(a.file);
    if (r.ok && !r.dry_run) {
      const metaFile = path.join(pipe.paths.articlesDir, id, "meta.json");
      let meta = {};
      try { meta = JSON.parse(fs.readFileSync(metaFile, "utf8")); } catch (_) { /* 没有就新建 */ }
      meta.thumb_media_id = r.media_id;
      fs.mkdirSync(path.dirname(metaFile), { recursive: true });
      fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
    }
    say(r);
    return;
  }

  if (cmd === "publish") {
    if (a.live) {
      const r = await pipe.goLive(id, { confirm: a.yes === true });
      say(r);
      if (!r.ok) process.exitCode = 2;
      return;
    }
    /* publish 会把本机 meta.digest 写回后台。本机那行还是机器垃圾时，这一次
       会静默覆盖掉后台已经修好的摘要（第 51 轮真踩过），所以先核再发。 */
    const { precheckLocalDigest, syncLocalDigest } = require(path.join(REPO, "scripts/publish_readiness.js"));
    const gate = precheckLocalDigest(id, { dataRoot: dataRoot() });
    if (!gate.ok && a["force-digest"] !== true) {
      if (a["fix-digest"] === true && gate.proposal) {
        syncLocalDigest(dataRoot(), id, gate.proposal);
        process.stderr.write("摘要先写本机：「" + gate.proposal + "」\n");
      } else {
        say(gate);
        process.exitCode = 2;
        return;
      }
    }
    const r = await pipe.publishDraft(id);
    say(r);
    if (!r.ok) process.exitCode = 2;
    return;
  }

  if (cmd === "link") {
    /* 人把后台「复制链接」的那一条粘进来：打开看一眼、标题与正文都对上才记成已发。 */
    const wechatLink = require(path.join(REPO, "hosts/shared/wechat_link.js"));
    const expect = pipe.linkExpect(id);
    if (!expect.title) return fail("没有这篇：" + (id || "（缺 --id）"));
    const url = wechatLink.pickUrl(String(a.url || ""));
    if (!url) return fail("没从这段话里看出文章链接（只认 mp.weixin.qq.com/s/…）");
    const v = await wechatLink.verify(url, { expectSample: expect.sample });
    if (!v.ok) {
      say(Object.assign({ id, local_title: expect.title, sample: expect.sample }, v));
      process.exitCode = 2;
      return;
    }
    const r = pipe.recordLink(id, {
      url: v.url,
      url_title: v.title,
      url_biz: v.biz,
      url_mid: v.mid,
      url_idx: v.idx,
      sample_found: v.sample_found,
      title_same: wechatLink.sameTitle(expect.title, v.title),
      at: v.at,
    });
    say(Object.assign({ local_title: expect.title, url_title: v.title, bytes: v.bytes }, r));
    if (!r.ok) process.exitCode = 2;
    return;
  }

  if (cmd === "track") {
    /* 只把命令行真给了的项写进账本：没给的不补 0（第 92 轮，D-067）。 */
    const metrics = a.file ? JSON.parse(fs.readFileSync(a.file, "utf8")) : { source: a.source || "manual" };
    if (!a.file) {
      for (const [key, raw] of [["read", a.read], ["share", a.share], ["comment", a.comment], ["new_followers", a.followers]]) {
        const n = Number(raw);
        if (raw !== undefined && raw !== null && raw !== "" && Number.isFinite(n) && n >= 0) metrics[key] = Math.round(n);
      }
    }
    say(pipe.recordMetrics(id, metrics));
    return;
  }

  if (cmd === "eval") {
    say(pipe.evaluate(id, a.read48 || a.share_rate ? { read48: Number(a.read48), share_rate: Number(a.share_rate) } : null));
    return;
  }

  if (cmd === "retro") {
    say(pipe.retroArticle(id));
    return;
  }

  if (cmd === "report") {
    const r = pipe.weeklyReport({ from: a.from, to: a.to });
    const outDir = path.join(REPO, "docs/wechat-content/06-analysis");
    fs.mkdirSync(outDir, { recursive: true });
    const name = `week-${(a.from || "latest").replace(/-/g, "")}-${(a.to || "").replace(/-/g, "")}.md`;
    fs.writeFileSync(path.join(outDir, name), r.markdown);
    process.stdout.write(r.markdown);
    say({ saved: path.join(outDir, name), constraints: r.constraints.length });
    return;
  }

  fail("未知命令：" + cmd);
}

main().catch((err) => fail(err && err.stack ? err.stack : String(err)));
