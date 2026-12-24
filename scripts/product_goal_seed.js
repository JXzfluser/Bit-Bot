#!/usr/bin/env node
"use strict";

/**
 * 产品迭代目标种子：把 docs/ITERATION_DIRECTION.md 的主线变成 Goal v1 可推进的目标。
 *
 * 用法：
 *   node scripts/product_goal_seed.js            # 写到 data/goals/goals.json（按标题去重）
 *   node scripts/product_goal_seed.js --dry-run  # 只看会种哪些目标
 *   node scripts/product_goal_seed.js --json
 *
 * 约定：
 *   - 只种产品/工程目标；内容漏斗目标仍由 self_drive_day.js 负责，避免重复。
 *   - 幂等：同名目标已存在（含 done）就跳过。
 *   - 目标有 owner_bot / success / metric / target / due / budget / next_action，
 *     每日 goal_tick --local 会自动领取推进。
 */

const path = require("path");
const { createGoalStore } = require("../hosts/shared/goal_store");

const ROOT = path.resolve(__dirname, "..");
const DATA = process.env.BITBOT_DATA_ROOT
  ? path.resolve(process.env.BITBOT_DATA_ROOT)
  : path.join(ROOT, "data");

const DRY = process.argv.includes("--dry-run");
const JSON_OUT = process.argv.includes("--json");

function isoDay(daysFromNow) {
  return new Date(Date.now() + daysFromNow * 864e5).toISOString().slice(0, 10);
}

function goalSeeds() {
  return [
    {
      title: "P0.1：插件 tools 接入 Agent 回合并跑通一次真实调用",
      success: "一个带 DeepSeek/OpenAI tools[] 的本地示例插件，安装授权启用后模型在对话里调用成功并把结果写回；未授权或禁用时调用被拒绝且有门禁证明。",
      metric: "示例插件端到端调用次数",
      target: "1 次真实调用 + 门禁通过",
      due: isoDay(7),
      budget: { turns: 12, minutes: 240 },
      owner_bot: "agent-bit",
      next_action: "在 hosts/shared/plugin_tools.js 的声明校验之上，实现插件工具执行适配器（先映射 MCP server 或显式启用的 HTTP handler），把已启用插件的工具注入 Agent tool catalog，并补 prove 覆盖授权/拒绝路径。",
    },
    {
      title: "I5：用真实数据跑通一周端到端并到待发",
      success: "同一个 Bot 连续 7 天只靠 wechat_mp 与 Goal 状态推进：选题 → 稿 → 自审 → 送审 → 排版/封面 → 草稿箱 → 回填 → 周报；产出 ≥1 篇待发稿，人只做发布审批。",
      metric: "北极星本周待发篇数",
      target: "≥1 篇/周",
      current: "0",
      due: isoDay(14),
      budget: { turns: 20, minutes: 300 },
      owner_bot: "agent-bit",
      next_action: "先用 north_star.js 看选题池与待发；没有真实选题就先补 1 条，然后让 goal_tick --local 每天推进一步，失败/阻塞要留下人能看懂的卡点。",
    },
    {
      title: "I6：建立 4 周价值基线（待发/已发/人工分钟/返工）",
      success: "north_star 连续 4 周有记录，至少 5 条真任务评测场景；若连续两周达不到 ≥1 篇/周且人工 <30 分钟/篇，就缩减这个垂直方向。",
      metric: "4 周周账本完整率",
      target: "4/4 周",
      current: "0/4",
      due: isoDay(28),
      budget: { turns: 8, minutes: 120 },
      owner_bot: "agent-bit",
      next_action: "每周执行一次 north_star.js --write；同时列出 5 条真任务场景（每条含输入、期望产物、人工耗时），作为后续评测固定集合。",
    },
  ];
}

function main() {
  const store = createGoalStore({ dataRoot: DATA });
  const existing = new Map((store.list({}).goals || []).map((g) => [g.title, g]));
  const created = [];
  const skipped = [];
  for (const seed of goalSeeds()) {
    const hit = existing.get(seed.title);
    if (hit) {
      skipped.push({ id: hit.id, title: hit.title, state: hit.state });
      continue;
    }
    if (DRY) {
      created.push({ dry: true, title: seed.title, due: seed.due });
      continue;
    }
    const r = store.add(seed);
    if (r.ok && r.goal) created.push({ id: r.goal.id, title: r.goal.title, due: r.goal.due });
  }
  const payload = { ok: true, data: DATA, dry: DRY, created, skipped };
  if (JSON_OUT) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log("== product_goal_seed ==");
    console.log("data:", DATA, DRY ? "(dry-run)" : "");
    for (const c of created) console.log(" +", c.dry ? "(dry)" : c.id, c.title, "due=" + c.due);
    for (const s of skipped) console.log(" =", s.id, s.state, s.title);
    if (!created.length && !skipped.length) console.log("(no goals)");
  }
  return 0;
}

if (require.main === module) process.exit(main());
module.exports = { goalSeeds };
