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
 *   node scripts/wx.js publish --id <id> --live --yes   # 真群发（不可撤回）
 *   node scripts/wx.js track --id <id> --read 312 --share 9 --comment 3 --followers 2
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
  return { e, mp, pipe };
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || "status";
  const a = argMap(argv.slice(1));
  const { e, mp, pipe } = build();

  if (cmd === "doctor") {
    const caps = await mp.capabilities();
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
      hint: caps.can_draft
        ? "凭据已通：先 publish 到草稿箱，人看过再 --live"
        : "没有可用凭据：全链路可以干跑（选题/写稿/审稿/排版/复盘都不受影响）",
    });
    return;
  }

  if (cmd === "status") {
    const list = pipe.listArticles();
    say(list.map((x) => ({ id: x.id, stage: x.stage, kind: x.kind, title: x.title })));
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
      })));
      return;
    }
    return fail("未知 topic 子命令：" + sub);
  }

  if (cmd === "new") {
    if (!a.title) return fail("缺 --title");
    const s = pipe.newArticle({ title: a.title, kind: a.kind || "", topicId: a.topic || "", hook: a.hook || "" });
    say({ ok: true, id: s.id, stage: s.stage });
    return;
  }

  const id = a.id;
  if (!id) return fail("缺 --id");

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
    const r = pipe.renderHtml(id);
    pipe.advance(id, "design", "排版完成");
    say({ ok: true, id, bytes: r.bytes, html: path.join(pipe.paths.articlesDir, id, "article.html") });
    return;
  }

  if (cmd === "cover") {
    if (!a.file) return fail("缺 --file");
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
    const r = await pipe.publishDraft(id);
    say(r);
    if (!r.ok) process.exitCode = 2;
    return;
  }

  if (cmd === "track") {
    const metrics = a.file
      ? JSON.parse(fs.readFileSync(a.file, "utf8"))
      : {
          read: Number(a.read) || 0,
          share: Number(a.share) || 0,
          comment: Number(a.comment) || 0,
          new_followers: Number(a.followers) || 0,
          source: a.source || "manual",
        };
    say(pipe.recordMetrics(id, metrics));
    return;
  }

  if (cmd === "eval") {
    say(pipe.evaluate(id, a.read48 || a.share_rate ? { read48: Number(a.read48), share_rate: Number(a.share_rate) } : null));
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
