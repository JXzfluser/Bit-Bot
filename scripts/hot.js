#!/usr/bin/env node
"use strict";

/**
 * 热点采集 CLI（第 261 轮）——把「一个热点源」落到 data/wechat-mp/hot/events.json，
 * 工作台 · 内容视图的「AI 热点」卡（第 260 轮）就能按热度列出。
 *
 *   node scripts/hot.js sources  [--root <dir>] [--json]      # 看已配的源
 *   node scripts/hot.js add --name 量子位 --url <RSS/JSON 地址> [--kind signal] [--tier T1] [--root <dir>]
 *   node scripts/hot.js remove --name 量子位              [--root <dir>]
 *   node scripts/hot.js collect  [--root <dir>] [--dry-run] [--json]   # 抓一轮并写 events.json
 *   node scripts/hot.js top      [--root <dir>] [--limit 10] [--json]  # 看热榜（读 events.json）
 *
 * 默认数据根：BITBOT_DATA_ROOT 或仓库下 data/；--root 只给测试 / 临时目录用。
 * 抓取只在你显式运行 collect 时发生；不自动联网、不落定时任务。
 */

const path = require("path");

const REPO = path.resolve(__dirname, "..");
const hotCollect = require(path.join(REPO, "hosts/shared/hot_collect"));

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

function resolveRoot(a) {
  return String((a && a.root) || process.env.BITBOT_DATA_ROOT || path.join(REPO, "data"));
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || "sources";
  const a = argMap(argv.slice(1));
  const root = resolveRoot(a);

  if (cmd === "sources") {
    const rs = hotCollect.readSources(root);
    if (a.json) return say(rs);
    if (!rs.ok) {
      process.stdout.write("· " + rs.error + "\n");
      if (rs.sources.length) say(rs.sources);
      return;
    }
    process.stdout.write("已配置 " + rs.sources.length + " 个热点源：\n");
    for (const s of rs.sources) {
      process.stdout.write("  - " + s.name + "  [" + s.kind + (s.tier ? " / " + s.tier : "") + "]  " + s.url + "\n");
    }
    for (const d of rs.dropped || []) process.stdout.write("  · 忽略：" + d + "\n");
    return;
  }

  if (cmd === "add") {
    const r = hotCollect.addSource(root, { name: a.name, url: a.url, kind: a.kind, tier: a.tier });
    if (!r.ok) { process.stderr.write("✗ " + r.error + "\n"); process.exitCode = 1; return; }
    say({ ok: true, added: r.added, count: r.sources.length });
    return;
  }

  if (cmd === "remove") {
    const r = hotCollect.removeSource(root, a.name || a.url);
    if (!r.ok) { process.stderr.write("✗ " + r.error + "\n"); process.exitCode = 1; return; }
    say({ ok: true, removed: r.removed, count: (r.sources || []).length });
    return;
  }

  if (cmd === "collect") {
    const r = await hotCollect.collectHot({ dataRoot: root, dryRun: Boolean(a["dry-run"]), timeoutMs: Number(a.timeout) > 0 ? Number(a.timeout) : 8000 });
    if (a.json) return say(r);
    const lines = [];
    lines.push((r.ok ? "✓ " : "✗ ") + "热点采集：" + (r.error || "完成"));
    if (r.sources && r.sources.length) {
      for (const s of r.sources) {
        lines.push("  - " + s.name + "：" + (s.ok ? "抓到 " + s.count + " 条" : "失败（" + s.error + "）"));
      }
    }
    if (r.ok) {
      lines.push("  事件 " + r.events + " 个（本次新增 " + r.incoming + " 个），成形进榜 " + r.qualified + " 个；" + (r.written ? "已写入 events.json" : "干跑，未写盘"));
    }
    process.stdout.write(lines.join("\n") + "\n");
    if (!r.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "top") {
    const r = hotCollect.rankFromDisk(root, { limit: Number(a.limit) > 0 ? Number(a.limit) : 10 });
    if (a.json) return say(r);
    if (!r.entries.length) {
      process.stdout.write("· 热榜还是空的（同一件事至少 2 个独立来源报道才入榜）。\n");
      return;
    }
    process.stdout.write("热点热榜（" + r.rule + "）：\n");
    for (const e of r.entries) {
      process.stdout.write("  " + e.rank + ". " + e.title + "  · 热度 " + e.heat + " · " + e.participants + " 源 · " + e.trend + "\n");
    }
    return;
  }

  process.stderr.write("用法：node scripts/hot.js <sources|add|remove|collect|top> [--root <dir>] [--json]\n");
  process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write("✗ " + String((err && err.message) || err) + "\n");
  process.exitCode = 1;
});