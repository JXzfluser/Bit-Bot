#!/usr/bin/env node
"use strict";

/**
 * prove_wechat_ops — 工作台「公众号运营数据」与写稿上下文同口径（第 301 轮）。
 *
 * 判据：
 *   OPS-01 空数据根：status=empty，不编数字；prompt 明确「不得编造 + 先导入导出表」
 *   OPS-02 只有发布记录没有阅读列：status=no_reads，不拿 0 冒充阅读
 *   OPS-03 真导入 CSV：published / with_read / 合计 / 中位数 / 最高最低 / 带图对比 全对
 *   OPS-04 格式对比与建议：带图/不带图均值、节奏建议只来自真样本
 *   OPS-05 promptBlock：带最高/最低/对比/节奏 + “写稿必须用上一条数据”；无数据时禁编
 *   OPS-06 studio 源带 ops 快照（工作台拿到的就是同一份）
 *   OPS-07 bot_abilities：只有 wechat_mp 工具绑定的 Bot 才注入运营数据块
 *   OPS-08 UI / IPC / preload / skill 接线静态契约；CSS 只用 token
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { snapshot, promptBlock } = require(path.join(REPO, "hosts/shared/wechat_ops.js"));
const cockpitSources = require(path.join(REPO, "hosts/shared/cockpit_sources.js"));
const botAbilities = require(path.join(REPO, "hosts/shared/bot_abilities.js"));
const { sha1Text } = require(path.join(REPO, "hosts/shared/wechat_readiness.js"));

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 260) : "")); };

function mkRoot(tag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-ops-" + tag + "-"));
  fs.mkdirSync(path.join(root, "wechat-mp", "articles"), { recursive: true });
  return root;
}

function mkArticle(root, id, props) {
  const p = props || {};
  const dir = path.join(root, "wechat-mp", "articles", id);
  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({
    id,
    title: p.title || id,
    kind: p.kind || "结果拆解",
    stage: p.stage || "publish",
    created_at: "2026-12-10T00:00:00.000Z",
    updated_at: "2026-12-11T00:00:00.000Z",
  }));
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
    title: p.title || id,
    digest: "一句话说明",
    cards: p.cards ? Array.from({ length: p.cards }, (_, i) => "cards/c" + i + ".png") : [],
  }));
  const draft = "# " + (p.title || id) + "\n\n正文段落。";
  fs.writeFileSync(path.join(dir, "draft.md"), draft);
  fs.writeFileSync(path.join(dir, "article.html"), "<p>正文</p>");
  fs.writeFileSync(path.join(dir, "review.json"), JSON.stringify({
    stats: { chars: 900, tables: 1, lists: 4 },
    humanness: { score: 86 },
    blockers: [],
    warns: [],
    ok: true,
    draft_sha1: sha1Text(draft),
  }));
}

/* ---- OPS-01 空数据根 ---- */
{
  const root = mkRoot("empty");
  const s = snapshot(root);
  if (s.ok && s.status === "empty" && s.published === 0 && s.with_read === 0 && s.reads_median == null) ok("OPS-01a 空数据根：status=empty，不编阅读数字");
  else bad("OPS-01a", JSON.stringify(s));
  const p = promptBlock(root);
  if (/不得编造/.test(p) && /导入后台导出表/.test(p)) ok("OPS-01b 空数据 prompt 明确禁编造并提示导入");
  else bad("OPS-01b", p);
}

/* ---- OPS-02 只有发布记录没有阅读列 ---- */
{
  const root = mkRoot("noreads");
  const csv = path.join(root, "export-no-reads.csv");
  fs.writeFileSync(csv, ["标题,发布时间", "只有标题的一篇,2026-12-01", "另一篇,2026-12-02"].join("\n"));
  const ins = require(path.join(REPO, "hosts/shared/wechat_insight.js")).createWechatInsight({ dataRoot: root, mp: null });
  ins.importHistory(csv);
  const s = snapshot(root);
  if (s.ok && s.status === "no_reads" && s.published === 2 && s.with_read === 0 && s.reads_median == null) ok("OPS-02a 无阅读列：status=no_reads，published=2，阅读中位数仍为 null");
  else bad("OPS-02a", JSON.stringify(s));
  const p = promptBlock(root);
  if (/没有阅读列/.test(p) && /不得编造/.test(p)) ok("OPS-02b 无阅读列 prompt 不编阅读表现");
  else bad("OPS-02b", p);
}

/* ---- OPS-03/04 真导入：数值、最高最低、带图对比、建议 ---- */
{
  const root = mkRoot("ready");
  mkArticle(root, "a-cards", { title: "带图的那篇", cards: 3 });
  mkArticle(root, "a-plain", { title: "没配图的那篇", cards: 0 });
  mkArticle(root, "a-other", { title: "一篇旧稿", cards: 1 });
  const csv = path.join(root, "export.csv");
  fs.writeFileSync(csv, [
    "标题,发布时间,阅读量,分享",
    "带图的那篇,2026-12-01,320,12",
    "没配图的那篇,2026-12-05,120,3",
    "一篇旧稿,2026-12-20,80,1",
  ].join("\n"));
  const ins = require(path.join(REPO, "hosts/shared/wechat_insight.js")).createWechatInsight({ dataRoot: root, mp: null });
  const imp = ins.importHistory(csv);
  const s = snapshot(root);
  if (imp.ok && s.ok && s.status === "ready" && s.published === 3 && s.with_read === 3) ok("OPS-03a 真导入后 status=ready，published/with_read=3");
  else bad("OPS-03a", JSON.stringify({ imp, s }));
  if (s.reads_sum === 520 && s.reads_median === 120) ok("OPS-03b 阅读合计 520 / 中位数 120 与样本一致");
  else bad("OPS-03b", JSON.stringify({ sum: s.reads_sum, median: s.reads_median }));
  if (s.best && s.best.title === "带图的那篇" && s.best.read === 320 && s.worst && s.worst.title === "一篇旧稿" && s.worst.read === 80) ok("OPS-03c 最高/最低文章与阅读数正确");
  else bad("OPS-03c", JSON.stringify({ best: s.best, worst: s.worst }));
  if (s.formats.with_cards.n === 2 && s.formats.with_cards.avg_read === 200 && s.formats.no_cards.n === 1 && s.formats.no_cards.avg_read === 120) ok("OPS-04a 带图 2 篇均值 200 / 不带图 1 篇均值 120");
  else bad("OPS-04a", JSON.stringify(s.formats));
  const advice = (s.advice || []).join(" | ");
  if (/带图 2 篇均值 200/.test(advice)) ok("OPS-04b 建议来自真样本（带图对比）");
  else bad("OPS-04b", advice);
  const p = promptBlock(root);
  if (/最高：320 阅读《带图的那篇》/.test(p) && /最低：80 阅读《一篇旧稿》/.test(p) && /必须明确用上这份数据/.test(p) && /样本小/.test(p)) ok("OPS-05 promptBlock 带最高/最低/对比/边界与写稿要求");
  else bad("OPS-05", p);
}

/* ---- OPS-06 studio 源带 ops 快照 ---- */
{
  const root = mkRoot("pipeline");
  const src = cockpitSources.collectAll(root, ["studio"]).studio || {};
  if (src.ok && src.data && src.data.ops && src.data.ops.ok && src.data.ops.status === "empty") ok("OPS-06 studio 快照带 ops（工作台与写稿同口径）");
  else bad("OPS-06", JSON.stringify(src).slice(0, 300));
  const badRoot = cockpitSources.collectAll(null, ["studio"]).studio || {};
  if (badRoot.ok === false && badRoot.state === "fail") ok("OPS-06b 空根不抛异常，studio 诚实 fail（外层已有失败原因）");
  else bad("OPS-06b", JSON.stringify(badRoot).slice(0, 300));
}

/* ---- OPS-07 bot_abilities：只给 wechat_mp Bot 注入 ---- */
{
  const root = mkRoot("abilities");
  fs.mkdirSync(path.join(root, "desktop"), { recursive: true });
  fs.writeFileSync(path.join(root, "desktop", "bot-abilities.json"), JSON.stringify({
    version: 1,
    bots: {
      wxbot: { tools: ["wechat_mp"], config: {}, schema: [] },
      other: { tools: ["search"], config: {}, schema: [] },
    },
  }));
  const wx = botAbilities.promptBlock(root, "wxbot");
  const other = botAbilities.promptBlock(root, "other");
  if (/【公众号运营数据/.test(wx) && /不得编造/.test(wx)) ok("OPS-07a wechat_mp Bot 回合上下文注入运营数据块");
  else bad("OPS-07a", wx);
  if (!/【公众号运营数据/.test(other)) ok("OPS-07b 非公众号 Bot 不注入，避免污染其他角色");
  else bad("OPS-07b", other);
}

/* ---- OPS-08 UI / IPC / preload / skill 静态契约 ---- */
{
  const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
  const cockpit = read("hosts/desktop/features/cockpit.js");
  const css = read("hosts/desktop/features/cockpit.css");
  const ipc = read("hosts/desktop/ipc/wx.js");
  const preload = read("hosts/desktop/preload.js");
  const i18n = read("hosts/desktop/i18n_dict.js");
  const skill = read("harness/skills/wechat-writer/SKILL.md");
  const promptTpl = read("hosts/shared/host_ffi.js");

  if (/function renderOpsData\(body\)/.test(cockpit) && /function importWechatOps\(\)/.test(cockpit) && /renderOpsData\(body\); renderStudioSync\(body\)/.test(cockpit)) ok("OPS-08a 工作台 ops-funnel 卡渲染运营数据并接导入动作");
  else bad("OPS-08a", "cockpit.js 缺 renderOpsData / importWechatOps 接线");
  if (/cp-ops-data/.test(css) && /\.cp-ops-import\.is-primary/.test(css)) ok("OPS-08b 运营数据区样式已落 cockpit.css");
  else bad("OPS-08b", "css 缺 cp-ops 样式");
  const bare = css.split(/\n/).filter((ln) => /cp-ops/.test(ln) && /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(ln));
  if (!bare.length) ok("OPS-08c 新样式无裸色值（只用 token）");
  else bad("OPS-08c", bare.join(" | "));
  if (/bitbot:wx:import-history/.test(ipc) && /showOpenDialog/.test(ipc) && /importHistory\(file\)/.test(ipc)) ok("OPS-08d 主进程导入 IPC：文件选择 + importHistory");
  else bad("OPS-08d", "ipc 缺导入入口");
  if (/importHistory:\s*\(\)\s*=>\s*invoke\("bitbot:wx:import-history"\)/.test(preload)) ok("OPS-08e preload 暴露 wx.importHistory");
  else bad("OPS-08e", "preload 缺 importHistory");
  const need = ["wbOpsTitle", "wbOpsEmpty", "wbOpsNoReads", "wbOpsImport", "wbOpsImportDone", "wbOpsAdvice"];
  const missing = need.filter((k) => (i18n.match(new RegExp("\\b" + k + ":", "g")) || []).length !== 3);
  if (!missing.length) ok("OPS-08f 运营数据三语文案齐全（每个键 3 个语言各 1 条）");
  else bad("OPS-08f", "缺/不全：" + missing.join(","));
  if (/运营数据迭代/.test(skill) && /导入后台导出表/.test(skill) && /不得编造/.test(skill)) ok("OPS-08g wechat-writer skill 增加运营数据迭代规范");
  else bad("OPS-08g", "skill 缺运营数据迭代段");
  if (/先看【公众号运营数据】快照/.test(promptTpl)) ok("OPS-08h 新 Bot 默认手册的选题步骤要求先看运营数据");
  else bad("OPS-08h", "默认手册未更新");
  const packBox = read("scripts/pack-box.sh");
  if (/wechat_ops\.js/.test(packBox)) ok("OPS-08i 打包清单含 wechat_ops.js（Box 内 Bot 也能拿到运营数据块）");
  else bad("OPS-08i", "pack-box.sh 缺 wechat_ops.js");
}

console.log("prove_wechat_ops: PASS=" + pass + " FAIL=" + fail);
process.exit(fail ? 1 : 0);