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

/* 第 348 轮（条件路由 / 子流程）两条新模板 + 一条给它们当子流程用的静默自检：
   1) draft-route —— 篇幅体检(script) 把 verdict 放进 output；够长(ok) 直接跳人工审批，偏短就先出补稿清单，
      这就是「一个节点跑完按结果分岔」，不用把判断塞进代码。
   2) quiet-check —— 纯脚本、没有人审的短流程，专门当 sub_loop 的子流程。
   3) stacked-check —— sub_loop(quiet-check) → 人看 → 归档，验证「流程套流程」。 */
const DRAFT_ROUTE = {
  id: "draft-route",
  title: "按篇幅分流 · 够发直接给人看 / 偏短先去补稿清单",
  version: 1,
  nodes: [
    {
      id: "measure",
      type: "script",
      title: "篇幅体检",
      run: "route_measure",
      next: [{ when: { node: "$self", field: "output.verdict", op: "eq", value: "ok" }, goto: "accept" }],
    },
    { id: "fix", type: "script", title: "出补稿清单", run: "route_fix_checklist" },
    { id: "accept", type: "human_gate", title: "人看稿：批准进归档 / 打回重测", send_back: "measure", max_rounds: 2 },
    { id: "archive", type: "script", title: "归档", run: "route_archive" },
  ],
};

const QUIET_CHECK = {
  id: "quiet-check",
  title: "静默自检（纯脚本，不需要人审）",
  version: 1,
  nodes: [
    { id: "report", type: "script", title: "写静默自检报告", run: "quiet_report" },
    { id: "archive", type: "script", title: "归档", run: "quiet_archive" },
  ],
};

const STACKED_CHECK = {
  id: "stacked-check",
  title: "套一条子流程 · 静默自检 → 人看 → 归档",
  version: 1,
  nodes: [
    { id: "inner", type: "sub_loop", title: "跑子流程 quiet-check", loop: "quiet-check", input: {} },
    { id: "accept", type: "human_gate", title: "人看子流程结果", send_back: "inner", max_rounds: 2 },
    { id: "archive", type: "script", title: "归档", run: "quiet_archive" },
  ],
};

/* 第 350 轮（嵌套审批）：子流程 platform-check 自己带一道人工审批。它停在门口时，
   上层不失败也不假装跑完，而是停在 sub_loop 那一步、把「子流程那张审批卡」冒泡到收件箱；
   批完子 run 跑完，上层自动从这一步接回来，再到自己的人工审批停下。 */
const STACKED_GATE = {
  id: "stacked-gate",
  title: "子流程要人批 · 批完自动回上层",
  version: 1,
  base: "quiet-check",
  nodes: [
    { id: "inner", type: "sub_loop", title: "跑子流程 platform-check", loop: "platform-check", input: {} },
    { id: "accept", type: "human_gate", title: "人看子流程结果", send_back: "inner", max_rounds: 2 },
    { id: "archive", type: "script", title: "归档", run: "quiet_archive" },
  ],
};

const ALL_BUILTINS = Object.freeze(Object.assign({}, BUILTINS, {
  "draft-route": DRAFT_ROUTE,
  "quiet-check": QUIET_CHECK,
  "stacked-check": STACKED_CHECK,
  "stacked-gate": STACKED_GATE,
}));

function listTemplates() {
  return Object.keys(ALL_BUILTINS);
}

function getTemplate(id) {
  const key = String(id || "").trim();
  return ALL_BUILTINS[key] || null;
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

/**
 * 第 348 轮：draft-route / quiet-check / stacked-check 用的确定性脚本（真写文件，不依赖模型）。
 * route_measure 会把判定放进 output.verdict —— 条件路由就是靠这个分岔的（不把判断写进代码）。
 */
function branchScripts(workdir) {
  const dir = String(workdir || ".").trim() || ".";
  const charsOf = (input) => {
    const raw = String((input && (input.text || input.draft)) || "");
    return { raw, chars: raw.replace(/\s+/g, "").length };
  };
  return {
    route_measure: async ({ node, input }) => {
      fs.mkdirSync(dir, { recursive: true });
      const { raw, chars } = charsOf(input);
      const verdict = chars >= 300 ? "ok" : "short";
      const file = path.join(dir, "measure-report.md");
      fs.writeFileSync(
        file,
        [
          "# 篇幅体检",
          "",
          "- 时间：" + new Date().toISOString(),
          "- 节点：" + (node.title || node.id),
          "- 字数（去空白）：" + chars,
          "- 判定：" + (verdict === "ok" ? "够发（≥300）" : "偏短（<300）"),
          "",
          verdict === "ok" ? "下一步直接给人看。" : "下一步先去出补稿清单，再给人看。",
          "",
        ].join("\n"),
        "utf8",
      );
      return { ok: true, text: "字数 " + chars + "，判定 " + verdict, output: { chars, verdict }, artifacts: [{ name: "篇幅体检", path: file, kind: "file" }] };
    },
    route_fix_checklist: async ({ input }) => {
      fs.mkdirSync(dir, { recursive: true });
      const { chars } = charsOf(input);
      const need = Math.max(0, 300 - chars);
      const file = path.join(dir, "short-draft-checklist.md");
      fs.writeFileSync(
        file,
        [
          "# 补稿清单（稿子偏短）",
          "",
          "- 当前字数（去空白）：" + chars,
          "- 还差：约 " + need + " 字",
          "",
          "## 要补什么",
          "",
          "1. 补一个具体场景（谁、在什么时候、遇到什么），不要只写结论。",
          "2. 补一条可核对的证据（数据 / 原文 / 出处），没有就先删掉对应论断。",
          "3. 补一句读者能照着做的动作。",
          "",
        ].join("\n"),
        "utf8",
      );
      return { ok: true, text: "偏短，还差约 " + need + " 字，已出补稿清单", output: { chars, need }, artifacts: [{ name: "补稿清单", path: file, kind: "file" }] };
    },
    route_archive: async ({ state }) => {
      fs.mkdirSync(dir, { recursive: true });
      const m = (state.nodes && state.nodes.measure && state.nodes.measure.output) || {};
      const fixed = Boolean(state.nodes && state.nodes.fix && state.nodes.fix.status === "done");
      const file = path.join(dir, "draft-route-archive.txt");
      fs.writeFileSync(
        file,
        "run=" + state.id + "\nchars=" + (m.chars === undefined ? "" : m.chars) + "\nverdict=" + (m.verdict || "") + "\n走的分支=" + (fixed ? "偏短→补稿清单→人看" : "够发→直接人看") + "\nat=" + new Date().toISOString() + "\n",
        "utf8",
      );
      return { ok: true, text: "已归档（走的是" + (fixed ? "偏短" : "够发") + "那条）", artifacts: [{ name: "归档记录", path: file, kind: "file" }] };
    },
    quiet_report: async ({ state, input }) => {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "quiet-check-report.md");
      fs.writeFileSync(
        file,
        "# 静默自检报告\n\n- 时间：" + new Date().toISOString() + "\n- run：" + state.id + "\n- 上级 run：" + String((input && input.parentRunId) || "（没有，独立跑的）") + "\n\n这条子流程不需要人审，跑完直接归档。\n",
        "utf8",
      );
      return { ok: true, text: "静默自检报告已写入 " + file, output: { quiet: true }, artifacts: [{ name: "静默自检报告", path: file, kind: "file" }] };
    },
    quiet_archive: async ({ state, input }) => {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "quiet-check-archive.txt");
      fs.writeFileSync(file, "archived at " + new Date().toISOString() + " run=" + state.id + " parent=" + String((input && input.parentRunId) || "") + "\n", "utf8");
      return { ok: true, text: "已归档", artifacts: [{ name: "归档记录", path: file, kind: "file" }] };
    },
  };
}

module.exports = {
  PLATFORM_CHECK,
  WECHAT_CONTENT,
  EXT_BOT_HANDOFF,
  DRAFT_ROUTE,
  QUIET_CHECK,
  STACKED_CHECK,
  STACKED_GATE,
  BUILTINS: ALL_BUILTINS,
  listTemplates,
  getTemplate,
  platformScripts,
  branchScripts,
};