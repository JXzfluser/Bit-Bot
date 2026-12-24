#!/usr/bin/env node
"use strict";

/**
 * 每日目标推进：把「目标」变成一轮真正的 Bot 回合，而不是重放一句 prompt。
 *
 * 用法：
 *   node scripts/goal_tick.js --dry-run            # 只打印今天会派什么，不发回合
 *   BITBOT_RUNTIME_TOKEN=... node scripts/goal_tick.js
 *   node scripts/goal_tick.js --local              # 直接拉起本机内核（cron/launchd 用，免 token）
 *   node scripts/goal_tick.js --goal g-xxxx        # 只推一条
 *
 * 约定：
 *   - 每条目标每天最多推一次（看 last_tick_at 的日期；派发前就落，失败也不重派）；
 *   - 预算硬闸：轮次或分钟用尽就跳过，等人加预算或让 Bot 收成 done；
 *   - 只派 open / blocked（blocked 也会派：让 Bot 检查人是否已解除卡点）；
 *   - 目标必须有 owner_bot，否则没人能领，跳过并如实说；
 *   - 回合里 Bot 自己用 goal 工具写 evidence / next_action；脚本不代写，
 *     否则「证据」就变成了调度器的自说自话。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { createGoalStore } = require("../hosts/shared/goal_store");

const REPO_ROOT = path.resolve(__dirname, "..");
const DATA_ROOT = process.env.BITBOT_DATA_ROOT
  ? path.resolve(process.env.BITBOT_DATA_ROOT)
  : path.join(REPO_ROOT, "data");
const PORT = Number(process.env.BITBOT_RUNTIME_PORT || 18768);
const HOST = String(process.env.BITBOT_RUNTIME_HOST || "127.0.0.1");
const TOKEN = String(process.env.BITBOT_RUNTIME_TOKEN || "").trim();

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

function today() {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
}

function overdue(goal) {
  return Boolean(goal.due) && String(goal.due).slice(0, 10) < today();
}

function budgetLine(goal) {
  const budget = goal.budget || {};
  const parts = [];
  if (budget.turns) parts.push("已用 " + (budget.turns_used || 0) + " / " + budget.turns + " 轮");
  if (budget.minutes) parts.push("已用 " + (budget.minutes_used || 0) + " / " + budget.minutes + " 分钟");
  return parts.length ? "预算：" + parts.join("，") : "";
}

function tickPrompt(goal) {
  return [
    "【每日目标推进】",
    "目标：" + goal.title,
    "怎么算完成：" + (goal.success || "（没写成功标准：今天只能推进，不能宣布完成）"),
    goal.due ? "截止：" + goal.due + (overdue(goal) ? "（已逾期，今天先止损或报卡点）" : "") : "",
    budgetLine(goal),
    "",
    "下一步（上轮留下）：" + (goal.next_action || "（没有，先自己判断最小的一步）"),
    goal.blocker ? "已知卡点：" + goal.blocker : "",
    "",
    "规则：",
    "1. 先调 goal action=list 核对状态，只推进一步；不要开新目标，不要一次做完整周。",
    "2. 做完必须调 goal action=step，evidence 写真实产出（稿 id、文件路径、链接、回填数字），next_action 写下一步。",
    "3. 卡住就 goal action=block，blocker 写清需要人做什么；不要用「已完成」掩盖没做成。",
    "4. 内容动作走 wechat_mp；发布只到草稿箱，群发必须等用户明确点头。",
    "5. 今天只做这一轮，做完就停；不要创建定时任务，这次就是触发本身。",
  ]
    .filter(Boolean)
    .join("\n");
}

function postRpc(body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(
      {
        host: HOST,
        port: PORT,
        path: "/rpc",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": data.length,
          authorization: "Bearer " + TOKEN,
        },
        timeout: Number(process.env.BITBOT_GOAL_TICK_TIMEOUT_MS || 900000),
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolve({ status: res.statusCode, json: JSON.parse(text) });
          } catch (_) {
            resolve({ status: res.statusCode, text });
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(data);
  });
}

async function releaseRunner(runner) {
  if (!runner || typeof runner.stopKernel !== "function") return;
  let timer = null;
  try {
    await Promise.race([
      Promise.resolve(runner.stopKernel()).catch(() => null),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 8000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function main() {
  const dry = Boolean(arg("dry-run", false));
  const local = Boolean(arg("local", false));
  const only = String(arg("goal", "") || "");
  const store = createGoalStore({ dataRoot: DATA_ROOT });
  let runner = null;
  let machineId = "";
  async function ensureRunner() {
    if (runner) return runner;
    const { createTurnRunner } = require("../hosts/shared/run_moon_turn");
    const { resolveMachineId } = require("../hosts/shared/machine_identity");
    const moonCandidate = path.join(os.homedir(), ".moon", "bin", "moon");
    const moonBin = process.env.MOON_BIN || (fs.existsSync(moonCandidate) ? moonCandidate : undefined);
    runner = createTurnRunner(REPO_ROOT, { dataRoot: DATA_ROOT, moonBin });
    machineId = resolveMachineId({ kind: "desktop" });
    return runner;
  }
  const all = store.list({ include_done: false }).goals || [];
  const rows = all.filter((g) => (only ? g.id === only : true));
  if (!rows.length) {
    console.log("今天没有要推进的目标。");
    return 0;
  }
  let fired = 0;
  let budgetSkipped = 0;
  for (const g of rows) {
    const bs = store.budgetStatus(g);
    if (bs.exhausted) {
      budgetSkipped += 1;
      console.log(
        "跳过 " + g.id + "：" + g.title + "（预算耗尽：" + (bs.reason || "budget") + "；" + budgetLine(g) + "）",
      );
      continue;
    }
    if (!g.owner_bot) {
      console.log("跳过 " + g.id + "：" + g.title + "（没有 owner_bot，没人能领）");
      continue;
    }
    const tickedToday = String(g.last_tick_at || "").slice(0, 10) === today();
    if (tickedToday) {
      console.log("跳过 " + g.id + "：今天已推过（" + g.last_tick_at + "）");
      continue;
    }
    const text = tickPrompt(g);
    if (dry) {
      console.log("\n--- DRY " + g.id + " → " + g.owner_bot + " ---\n" + text + "\n");
      continue;
    }
    if (!local && !TOKEN) {
      console.error("缺 BITBOT_RUNTIME_TOKEN：没有 token 的运行时不会接受这一轮（本地直接拉起内核用 --local）。");
      return 2;
    }
    console.log("派发 " + g.id + " → " + g.owner_bot + " …" + (local ? "（local）" : ""));
    store.markTick(g.id);
    const startedAt = Date.now();
    let out = null;
    let res = null;
    try {
      if (local) {
        const r = await ensureRunner();
        out = await r.runTurn(text, {
          sessionId: "goal-" + g.id,
          botId: g.owner_bot,
          machineId,
          machineKind: "desktop",
          // 关键：目标推进必须走 AgentLoop，否则会被意图分类当成「排日程」。
          agentLoop: true,
          approved: false,
          cliApproved: false,
          // 第 322 轮：只放行公众号内容流水线的可逆动作（不含群发 live）。
          autoApproveContent: true,
        });
      } else {
        res = await postRpc({
          method: "turn",
          args: [{ text, botId: g.owner_bot, sessionId: "goal-" + g.id, agentLoop: true }],
        });
        out = (res && res.json && res.json.result) || null;
      }
    } catch (err) {
      console.error("派发失败：" + String((err && err.message) || err));
      continue;
    } finally {
      store.recordElapsed(g.id, Date.now() - startedAt);
    }
    if (!out || out.ok === false) {
      console.error("这一轮没跑成：" + String((out && out.error) || (res && res.status) || "unknown"));
      continue;
    }
    fired += 1;
    const reply = String((out.assistant || (out.messages || []).map((m) => m.text || "").join("\n") || "")).trim();
    console.log("完成一轮：" + (reply ? reply.slice(0, 300) : "（没有文本答复，看会话）"));
  }
  if (runner) await releaseRunner(runner);
  console.log("\n本次派发 " + fired + " 条目标" + (budgetSkipped ? "；预算耗尽跳过 " + budgetSkipped + " 条" : "") + "。");
  return 0;
}

main().then((code) => {
  process.exitCode = code;
}).catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exitCode = 1;
});
