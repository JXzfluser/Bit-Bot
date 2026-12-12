"use strict";

const DEFAULT_MAX_FIELD = 80;
const DEFAULT_MAX_TOTAL = 4000;
/* 上一棒成果正文的**独立**预算（批次 11 续）。
 *
 * 为什么不给它吃 maxTotal(4000)：4000 是给「可选上下文」的预算
 * （岗位 prompt 一个人就占 2400、材料占 4000）⇒ 上一棒成果挤不进去。
 * 而上一棒成果是这一棒**必须**看到的输入 —— 流水线里第二棒就是靠它开工的。
 * 砍掉它 = 整棒白跑（真 provider 实测：第一棒交 5505 字，第二棒只拿到 2500）。
 *
 * 为什么独立而不是共用：共用的话它会和材料/岗位 prompt 抢同一个池子，
 * 谁先谁后一改就又出现「某一棒没拿到上游」。
 *
 * 独立 ⇒ 但**有界**（12K 字封顶），且不参与 maxTotal 的记账。 */
const DEFAULT_MAX_PREV_DELIVERABLE = 12000;
const DEFAULT_MAX_RECENT = 6;
const DEFAULT_MAX_LINE = 320;

function clipField(value, max) {
  return String(value == null ? "" : value)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[ \u0000-\u001f]+/g, " ")
    .trim()
    .slice(0, max);
}

function entryText(entry) {
  if (!entry || typeof entry !== "object") return "";
  if (entry.kind === "final_report") {
    const title = entry.task_title || entry.task || "";
    const sections = Array.isArray(entry.sections) ? entry.sections : [];
    const body = sections
      .slice(0, 4)
      .map((section) => {
        const name = section.name || section.bot_id || "?";
        return name + ": " + (section.ok ? String(section.summary || "") : "(failed)");
      })
      .join("; ");
    return body ? String(title) + " — " + body : String(title);
  }
  if (entry.kind === "bot_reply_error") return "（本轮未成功）";
  /* 产物随话走（2026-12-05）：成员写出来的文件已经搬进群目录，下一棒/汇总
     要能**看见**它存在，否则又回到「他说写了，我这边看不到」。 */
  const files = Array.isArray(entry.files) ? entry.files.filter((f) => f && f.path) : [];
  /* 代码交付随话走（2026-12-05）：群里看得见的是「提交 + 补丁」，不是模型的自述。
     汇总那一棒要能**据事实**确认「这单真改了」，否则它只能说「我无法确认」。 */
  const git = entry.git && entry.git.commit
    ? "（提交 " + String(entry.git.commit).slice(0, 8) + " · 改动 " + String(Number(entry.git.changed) || 0) + " 个文件）"
    : "";
  const tail = (files.length ? "（产物：" + files.slice(0, 4).map((f) => String(f.path)).join("、") + "）" : "") + git;
  return String(entry.text || "") + tail;
}

function recentFromTranscript(transcript, opts) {
  opts = opts || {};
  const entries = Array.isArray(transcript) ? transcript : [];
  const maxRecent = Number.isFinite(Number(opts.maxRecent))
    ? Math.max(0, Math.min(12, Number(opts.maxRecent)))
    : DEFAULT_MAX_RECENT;
  const maxLine = Math.max(40, Number(opts.maxLine) || DEFAULT_MAX_LINE);
  const sanitize = typeof opts.sanitize === "function" ? opts.sanitize : (v) => v;
  const currentTask = String(opts.currentTask || "").trim();
  const out = [];
  for (let i = entries.length - 1; i >= 0 && out.length < maxRecent; i--) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object") continue;
    if (entry.kind === "system") continue;
    if (
      entry.kind !== "user" &&
      entry.kind !== "bot_reply" &&
      entry.kind !== "bot_reply_error" &&
      entry.kind !== "final_report"
    ) {
      continue;
    }
    if (entry.kind === "user" && currentTask && String(entry.text || "").trim() === currentTask) {
      continue;
    }
    const raw = entryText(entry);
    if (!raw) continue;
    const text = clipField(sanitize(raw), maxLine);
    if (!text) continue;
    const speaker = entry.kind === "user"
      ? "user"
      : entry.kind === "final_report"
        ? "汇总"
        : String(entry.name || entry.speaker || entry.bot_id || "bot");
    out.push({
      kind: entry.kind,
      speaker: clipField(speaker, DEFAULT_MAX_FIELD),
      text,
    });
  }
  return out.reverse();
}

function buildRoomContext(input) {
  const opts = input || {};
  const room = opts.room;
  if (!room || !room.id) return null;
  const maxField = Math.max(20, Number(opts.maxField) || DEFAULT_MAX_FIELD);
  const maxTotal = Math.max(200, Number(opts.maxTotal) || DEFAULT_MAX_TOTAL);
  const maxRecent = Number.isFinite(Number(opts.maxRecent))
    ? Math.max(0, Math.min(12, Number(opts.maxRecent)))
    : DEFAULT_MAX_RECENT;
  const maxLine = Math.max(40, Number(opts.maxLine) || DEFAULT_MAX_LINE);
  const bots = Array.isArray(opts.bots) ? opts.bots : [];
  const clip = (value) => clipField(value, maxField);
  const botId = String(opts.botId || "").trim();
  const members = (room.members || []).map((id) => {
    const bot = bots.find((candidate) => candidate && candidate.id === id) || {};
    return {
      name: clip(bot.name || id),
      job: clip(bot.job || ""),
      description: clip(bot.description || ""),
    };
  });
  const mentioned = (Array.isArray(opts.mentionedNames) ? opts.mentionedNames : [])
    .map(clip)
    .filter(Boolean);
  const selfBot = bots.find((candidate) => candidate && candidate.id === botId) || {};
  const self = clip(selfBot.name || opts.selfName || "");
  const out = {
    room_id: String(room.id),
    title: clip(room.title || ""),
    members: [],
    mentioned: [],
    self,
    /* 岗位 prompt（批次 5）：**这一位成员自己的**完整职责。
     * 为什么走 roomContext 而不是编排 prompt：编排 prompt 会**整段**进内核，
     * 而内核用它做意图识别（中文建房句式是全文子串匹配）⇒ 岗位 prompt 里
     * 「不得扩展选题**或加入**新观点」这种句子会被判成「把 X 拉进 Y 群」⇒
     * 这一棒直接去建房了（实测：事实编辑那一棒 names_not_found）。
     * roomContext 只进**模型请求**、不参与内核意图解析 ⇒ 正好是它该去的地方。 */
    self_prompt: "",
    /* Host 取回的材料（批次 10 续）。
     *
     * 为什么也走 roomContext 而不是编排 prompt：
     *   编排 prompt 会**整段**进内核，而内核用它做意图识别
     *   （中文建房句式是**全文子串匹配**）⇒ 材料是 RSS 标题/正文这种
     *   **外部中文文本**，里面随便哪句都可能被误判成「把 X 拉进 Y 群」
     *   ⇒ 实测：材料里一句「跟 Googler 与零售、制造、游戏…同台」就把这一棒
     *   带去建房了（names_not_found），第一棒交上来的竟是内核调试串。
     *   ⇒ 与岗位 prompt（批次 5）同一个道理：走 system 通道，
     *   只进**模型请求**、不参与内核意图解析。 */
    materials: "",
    /* 上一棒交下来的**成果正文**（批次 11 续）。
     *
     * 它原来只能走编排 prompt 的「【上一棒】」那一行 ⇒ 被砍到 2500 字
     * （真模型第一棒交 5505 字 ⇒ 第二棒只拿到不到一半）。
     * ⇒ 现在它有自己的通道与独立预算 ⇒ 这一棒能拿到**完整**上游成果。
     *
     * 同时它**不参与内核意图解析**（只进模型请求）——
     * 上一棒成果里也可能出现「把 X 拉进 Y 群」这类句式，
     * 整段进编排 prompt 有被误判成建房的风险。 */
    prev_deliverable: "",
    recent: [],
    chars: 0,
  };
  let used = out.title.length + out.self.length;
  /* 岗位 prompt 先占额度：它是「这一棒要交什么、哪些事不能做」的硬要求，
     比成员列表和最近转录更该保住。 */
  const selfPromptRaw = String(selfBot.prompt || "").trim();
  if (selfPromptRaw) {
    const left = maxTotal - used;
    if (left >= 120) {
      const text = clipField(selfPromptRaw, Math.min(2400, left));
      if (text) {
        out.self_prompt = text;
        used += text.length + 16;
      }
    }
  }
  /* 材料（批次 10 续）：紧跟岗位 prompt —— 它也是「这一棒要交什么」的硬材料，
     比成员列表和最近转录更该保住。 */
  const materialsRaw = String(opts.materials || "").trim();
  if (materialsRaw) {
    const left = maxTotal - used;
    if (left >= 200) {
      const text = clipField(materialsRaw, Math.min(4000, left));
      if (text) {
        out.materials = text;
        used += text.length + 16;
      }
    }
  }
  /* 上一棒成果（批次 11 续）：**独立预算**，不吃 maxTotal。
     ⇒ 放在 mentioned/members 之前填 —— 它是这一棒开工的必需品，
     优先级高于成员列表与最近转录。 */
  const maxPrev = Math.max(200, Number(opts.maxPrevDeliverable) || DEFAULT_MAX_PREV_DELIVERABLE);
  const prevRaw = String(opts.prevDeliverable || "").trim();
  if (prevRaw) {
    const text = clipField(prevRaw, maxPrev);
    if (text) out.prev_deliverable = text;
  }
  for (const name of mentioned) {
    const cost = name.length + 2;
    if (used + cost > maxTotal) break;
    out.mentioned.push(name);
    used += cost;
  }
  for (const member of members) {
    const cost = member.name.length + member.job.length + member.description.length + 4;
    if (used + cost > maxTotal) break;
    out.members.push(member);
    used += cost;
  }
  // 共享任务板（群编排的共享工作区）：可选注入一条有界的上下文行 ——
  // 这是「板子写完能读回 prompt」的第二条路径（第一条是成员 prompt 里的板子块）。
  const boardRaw = String(opts.sharedBoard || "").trim();
  if (boardRaw) {
    const boardText = clipField(boardRaw, maxLine);
    if (boardText) {
      out.recent.push({ kind: "board", speaker: "共享任务板", text: boardText });
      used += boardText.length + 12;
    }
  }
  const recent = recentFromTranscript(room.transcript, {
    maxRecent,
    maxLine,
    sanitize: opts.sanitize,
    currentTask: opts.currentTask,
  });
  for (const entry of recent) {
    const fixed = entry.kind.length + entry.speaker.length + 8;
    const left = maxTotal - used - fixed;
    if (left < 40) break;
    const text = clipField(entry.text, Math.min(maxLine, left));
    if (!text) continue;
    out.recent.push({ kind: entry.kind, speaker: entry.speaker, text });
    used += fixed + text.length;
  }
  out.chars = used;
  return out;
}

/**
 * 带 surface 的包装：群名、成员、最近转录都从真数据里取。
 *
 * 桌面与运行时服务都调这一份 —— 之前它内联在 main.js 里，服务端要用就得抄，
 * 抄完两边提示词里的群上下文会慢慢不一样。
 */
function buildRoomContextForSurface(surface, roomId, botId, ctx, task, opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const rid = String(roomId || "").trim();
  if (!rid) return null;
  let room = null;
  try {
    const st = surface.roomsStoreStatus();
    if (!st || !st.ok) return null;
    room = ((st.rooms && st.rooms.rooms) || []).find((r) => r && r.id === rid) || null;
  } catch (_) {
    return null;
  }
  if (!room) return null;
  const bots = (surface.loadBots().bots) || [];
  return buildRoomContext({
    room,
    bots,
    botId,
    mentionedNames: (ctx && ctx.mentioned_names) || [],
    selfName: (ctx && ctx.name) || "",
    currentTask: task,
    sanitize: typeof o.sanitize === "function" ? o.sanitize : (x) => x,
    maxField: 80,
    maxTotal: Number(env.BITBOT_ROOM_CONTEXT_MAX || 4000),
    maxRecent: Number(env.BITBOT_ROOM_RECENT_MAX || 6),
    maxLine: Number(env.BITBOT_ROOM_RECENT_LINE_MAX || 320),
  });
}

module.exports = {
  buildRoomContext,
  buildRoomContextForSurface,
  recentFromTranscript,
  clipField,
  DEFAULT_MAX_FIELD,
  DEFAULT_MAX_TOTAL,
  DEFAULT_MAX_RECENT,
  DEFAULT_MAX_LINE,
};
