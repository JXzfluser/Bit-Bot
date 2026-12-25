"use strict";

/**
 * 内置 LOOP 模板（第 342 轮）。
 *
 * 1) platform-check —— 只有「脚本 + 人工审批」两个节点：不配任何模型也能跑完一遍
 *    「跑流程 → 停下等人 → 批准 → 继续」，做首启演示与自检。
 * 2) wechat-content —— 把仓库现有的公众号内容流水线写成一条显式 LOOP 的声明：
 *    选题(agent) → 写稿(agent) → 格式校验(script) → 审稿(agent) → 人工审批(gate) → 交付(script)。
 *    本轮只落「声明 + 可被假执行者驱动」，真实执行者在下一轮挂上现有流水线函数。
 * 3) ext-bot-handoff（第 347 轮）—— 外援 Bot 当执行器：Claude 只读（plan 档）出方案 → 人看 → Codex 动手（workspace 档）。
 *    节点声明 engine / permission / modelSource，由 loop/local_agent_executors.js 走 direct_run.executeLocalAgent。
 */

const fs = require("fs");
const path = require("path");

const PLATFORM_CHECK = {
  id: "platform-check",
  title: "平台自检 · 脚本 + 人工审批",
  version: 1,
  nodes: [
    { id: "report", type: "script", title: "写自检报告", run: "platform_report" },
    { id: "accept", type: "human_gate", title: "人看一眼自检报告", max_rounds: 2 },
    { id: "archive", type: "script", title: "归档审批结果", run: "platform_archive" },
  ],
};

const WECHAT_CONTENT = {
  id: "wechat-content",
  title: "公众号一篇稿 · 选题 → 写稿 → 校验 → 审稿 → 人审 → 交付",
  version: 1,
  nodes: [
    { id: "topic", type: "agent", title: "选题", role: "选题", prompt: "从选题池挑一条今天值得写的，说明理由" },
    { id: "draft", type: "agent", title: "写稿", role: "写稿", prompt: "按选题写一篇完整稿，带小标题与要点" },
    { id: "check", type: "script", title: "格式校验", run: "wechat_format_check", on_fail: { goto: "draft" }, max_attempts: 3 },
    { id: "review", type: "agent", title: "审稿", role: "审稿", prompt: "按审稿规则给出能否进草稿箱的结论与意见", on_fail: { goto: "draft" }, max_attempts: 2 },
    { id: "gate", type: "human_gate", title: "人决定要不要进草稿箱", send_back: "draft", max_rounds: 3 },
    { id: "deliver", type: "script", title: "交付", run: "wechat_deliver" },
  ],
};

const EXT_BOT_HANDOFF = {
  id: "ext-bot-handoff",
  title: "外援接力 · Claude 只读出方案 → 人看 → Codex 动手",
  version: 1,
  nodes: [
    {
      id: "plan",
      type: "agent",
      title: "Claude 只读出方案",
      role: "方案",
      engine: "claude",
      permission: "plan",
      modelSource: "project",
      prompt: "先读一下这个项目，给出你要改动的最小方案（改哪些文件、为什么），这一步只读，不要改任何文件。",
    },
    { id: "accept", type: "human_gate", title: "人看方案：批准还是打回", send_back: "plan", max_rounds: 2 },
    {
      id: "build",
      type: "agent",
      title: "Codex 按方案动手",
      role: "动手",
      engine: "codex",
      permission: "workspace",
      modelSource: "project",
      prompt: "按前面批准的方案动手改（小步、只改方案里列的文件），改完用三句话说明改了哪些文件、怎么验证。",
    },
  ],
};

const BUILTINS = Object.freeze({ "platform-check": PLATFORM_CHECK, "wechat-content": WECHAT_CONTENT, "ext-bot-handoff": EXT_BOT_HANDOFF });

function listTemplates() {
  return Object.keys(BUILTINS);
}

function getTemplate(id) {
  const key = String(id || "").trim();
  return BUILTINS[key] || null;
}

/**
 * platform-check 用的两个确定性脚本（真写文件，不依赖模型）。
 * @param {string} workdir 输出目录
 */
function platformScripts(workdir) {
  const dir = String(workdir || ".").trim() || ".";
  return {
    platform_report: async ({ node, input }) => {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "platform-check-report.md");
      const lines = [
        "# 平台自检报告",
        "",
        "- 时间：" + new Date().toISOString(),
        "- 节点：" + node.title,
        "- 输入：" + JSON.stringify(input || {}),
        "",
        "下一步是人工审批：批准后才会归档。",
        "",
      ];
      fs.writeFileSync(file, lines.join("\n"), "utf8");
      return { ok: true, text: "自检报告已写入 " + file, artifacts: [{ name: "自检报告", path: file, kind: "file" }] };
    },
    platform_archive: async ({ state }) => {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "platform-check-archive.txt");
      fs.writeFileSync(file, "approved at " + new Date().toISOString() + " run=" + state.id + "\n", "utf8");
      return { ok: true, text: "已归档审批结果", artifacts: [{ name: "归档记录", path: file, kind: "file" }] };
    },
  };
}

module.exports = { PLATFORM_CHECK, WECHAT_CONTENT, EXT_BOT_HANDOFF, BUILTINS, listTemplates, getTemplate, platformScripts };