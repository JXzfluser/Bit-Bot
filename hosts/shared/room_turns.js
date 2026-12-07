"use strict";

/**
 * 群回合里「综合」与「拆解建议」两份逻辑 —— 桌面宿主与运行时服务共用。
 *
 * 为什么抽出来：`rooms.orchestrate` 的 deps 需要 synthesize / proposeDecomposition
 * 两个函数。桌面把它们内联在 main.js 里，服务端要用就得再抄一遍；抄完之后
 * 「桌面的综合」和「手机触发的综合」会慢慢变成两个产品（提示词一处改了另一处没改）。
 *
 * 这里只放纯依赖注入的工厂：runTurn / surface / 上下文构造 / 脱敏都由调用方给，
 * 本模块不 require Electron、不读盘、不广播。
 */

function createRoomTurns(deps) {
  const d = deps || {};
  const runTurn = d.runTurn;
  const surface = d.surface;
  const machineKind = String(d.machineKind || "desktop");
  const machineId = d.machineId;
  const buildRoomContext = typeof d.buildRoomContext === "function" ? d.buildRoomContext : () => null;
  const safe = typeof d.safeText === "function" ? d.safeText : (raw) => String(raw == null ? "" : raw);
  const env = d.env || process.env;

  /**
   * Lead synthesis turn (L4/L5). Deliberately NOT a responder turn:
   * 它读的是成员结果，产出是给用户的一段话，不能触发任何效果。
   */
  async function runSynthesisTurn(botId, prompt, ctx) {
    const id = String(botId || "").trim();
    if (!id) return { ok: false, error: "synthesis_lead_missing", text: "" };
    const bots = (surface.loadBots().bots) || [];
    const bot = bots.find((b) => b && b.id === id);
    if (!bot) return { ok: false, error: "synthesis_lead_not_found", text: "" };
    const roomId = String((ctx && ctx.room) || "room");
    try {
      const result = await runTurn(String(prompt || ""), {
        sessionId: "room-" + roomId + "-" + id + "-synthesis",
        machineId,
        machineKind,
        channel: "",
        // A summary is a read-only act; it must not be able to trigger effects.
        approved: false,
        botId: id,
        roomId,
        // 排程落盘要用用户原话，不是这段综合 prompt（它会带着【成员结果】整块）。
        userText: String((ctx && ctx.userText) || ""),
        roomContext: buildRoomContext(roomId, id, ctx, String(prompt || "")),
        cancelPromise: (ctx && ctx.cancelPromise) || undefined,
      });
      if (!result || result.ok === false) {
        return { ok: false, error: safe((result && result.error) || "synthesis_turn_failed"), text: "" };
      }
      const text = ((result.messages || [])
        .filter((m) => m && m.role === "assistant" && m.text)
        .map((m) => String(m.text))
        .join("\n"));
      if (!text.trim()) return { ok: false, error: "synthesis_no_reply", text: "" };
      return { ok: true, text, artifacts: [] };
    } catch (err) {
      return { ok: false, error: safe((err && err.message) || String(err)), text: "" };
    }
  }

  /**
   * Model-proposed task decomposition (L4).
   *
   * 默认开：并行分支一直有「模型提议分工」，但曾经默认关 ⇒ 实际跑的是宿主启发式
   * （只在任务里明写「谁做什么」时才拆）⇒ 用户说「一起把稿子写了」拆不出来 ⇒
   * 几个成员各写一遍 ⇒ 那是并行广播，不是团队。代价是多一次模型调用。
   * 想退回老行为：BITBOT_ROOM_DECOMPOSE=0。
   */
  async function runDecompositionProposal(input) {
    const opts = input || {};
    if (env.BITBOT_ROOM_DECOMPOSE === "0") {
      return { subtasks: [] };
    }
    const candidates = Array.isArray(opts.candidates) ? opts.candidates : [];
    const roster = candidates
      .map((c) => "- " + String(c.name || c.id || "") + "：" + String(c.job || c.description || ""))
      .join("\n");
    const prompt = [
      "把下面的任务拆成 2 到 " + Math.min(candidates.length || 2, 4) + " 个互不重叠的子任务。",
      '只输出 JSON，形如 {"subtasks":["子任务1","子任务2"]}。不要输出其它文字。',
      "任务：" + String(opts.task || ""),
      "可用成员：\n" + roster,
    ].join("\n");
    const roomId = String(opts.room || "room");
    try {
      const result = await runTurn(prompt, {
        sessionId: "room-" + roomId + "-decompose",
        machineId,
        machineKind,
        channel: "",
        approved: false,
        botId: String((candidates[0] && candidates[0].id) || ""),
        roomId,
      });
      const text = ((result && result.messages) || [])
        .filter((m) => m && m.role === "assistant" && m.text)
        .map((m) => String(m.text))
        .join("\n");
      const match = String(text || "").match(/\{[\s\S]*\}/);
      if (!match) return { subtasks: [] };
      const parsed = JSON.parse(match[0]);
      const list = Array.isArray(parsed) ? parsed : (parsed && parsed.subtasks);
      if (!Array.isArray(list)) return { subtasks: [] };
      return { subtasks: list.map((t) => String(t && t.title ? t.title : t)).filter(Boolean) };
    } catch (_) {
      // 拆解建议失败不是错误：编排层会退回宿主启发式。
      return { subtasks: [] };
    }
  }

  return { runSynthesisTurn, runDecompositionProposal };
}

module.exports = { createRoomTurns };
