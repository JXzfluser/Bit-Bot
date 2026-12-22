"use strict";

/**
 * 会话身份门禁：证明「同一个 DM 会话不会因为 UI 的 activeBotId 漂移
 * 而被算成另一个上下文槽位」。
 *
 * 运行：node scripts/prove_session_identity.js
 * 退出码 0 = 全过；1 = 有失败。
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const { createSessionStore } = require(path.join(__dirname, "..", "hosts", "desktop", "sessions.js"));
const {
  dmTitleBotName,
  botIdForSessionTitle,
  sessionOwnerBotId,
  sessionsForBot,
  pickBotSession,
  resolveTurnBotId,
  resolveSessionTurnBotId,
  resolveAndBindSessionTurnBotId,
  nextActiveSessionId,
} = require(path.join(__dirname, "..", "hosts", "shared", "session_identity.js"));

const bots = [
  { id: "agent-bit", name: "Bit Bot" },
  { id: "bot-0e5363", name: "公众号主笔" },
  { id: "bot-27ce3c", name: "公众号数据复盘" },
];

const rows = [];
function check(name, cond, detail) {
  rows.push({ name, ok: Boolean(cond), detail: detail || "" });
}

// 1) 标题解析
check("SI1 Bit Bot · DM 解析出 Bit Bot", dmTitleBotName("Bit Bot · DM") === "Bit Bot");
check("SI2 中文 Bot 名 + 全角点解析", dmTitleBotName("公众号主笔 · DM") === "公众号主笔");
check("SI3 对话后缀也识别", dmTitleBotName("公众号主笔 · 对话") === "公众号主笔");
check("SI4 普通会话不是 DM", dmTitleBotName("帮我把这周的稿子过一遍") === "");

// 2) DM 会话以标题为准，不被渲染层过期的 activeBotId 带偏
const writeBot = botIdForSessionTitle("公众号主笔 · DM", bots);
check("SI5 标题能解析到 Bot id", writeBot === "bot-0e5363", writeBot);

const resolved = resolveTurnBotId({
  sessionTitle: "公众号主笔 · DM",
  requestedBotId: "agent-bit",
  bots,
});
check("SI6 切会话没切 Bot 时，回合仍落到会话自己的 Bot", resolved === "bot-0e5363", resolved);

const warm = resolveTurnBotId({
  sessionTitle: "公众号数据复盘 · DM",
  requestedBotId: "",
  bots,
});
check("SI7 重启后 activeBotId 为空，也能从会话标题恢复 Bot", warm === "bot-27ce3c", warm);

// 3) 非 DM 会话尊重调用方
const plain = resolveTurnBotId({
  sessionTitle: "帮我把这周的稿子过一遍",
  requestedBotId: "bot-0e5363",
  bots,
});
check("SI8 普通会话尊重 requestedBotId", plain === "bot-0e5363", plain);

const unknown = resolveTurnBotId({
  sessionTitle: "不存在的 Bot · DM",
  requestedBotId: "agent-bit",
  bots,
});
check("SI9 标题里的 Bot 找不到时退回 requestedBotId", unknown === "agent-bit", unknown);

const empty = resolveTurnBotId({
  sessionTitle: "",
  requestedBotId: "",
  bots,
});
check("SI10 都没有时留空，交给内核默认值", empty === "", empty);

// 3b) Host 入口整合版：会话存储 + Bot 视图
const fakeSessions = {
  "sess-writer": { id: "sess-writer", title: "公众号主笔 · DM" },
  "sess-plain": { id: "sess-plain", title: "帮我把这周的稿子过一遍" },
};
const hostResolved = resolveSessionTurnBotId({
  sessionId: "sess-writer",
  requestedBotId: "agent-bit", // UI 还停在上一个 Bot
  getSession: (id) => ({ ok: Boolean(fakeSessions[id]), session: fakeSessions[id] || null }),
  listBots: () => ({ ok: true, bots }),
  defaultBotId: "agent-bit",
});
check(
  "SI15 Host 回合入口按会话标题纠正过期的 botId",
  hostResolved === "bot-0e5363",
  hostResolved,
);

const hostPlain = resolveSessionTurnBotId({
  sessionId: "sess-plain",
  requestedBotId: "bot-0e5363",
  getSession: (id) => ({ ok: Boolean(fakeSessions[id]), session: fakeSessions[id] || null }),
  listBots: () => ({ ok: true, bots }),
  defaultBotId: "agent-bit",
});
check("SI16 普通会话仍按调用方 botId", hostPlain === "bot-0e5363", hostPlain);

const hostMissing = resolveSessionTurnBotId({
  sessionId: "sess-missing",
  requestedBotId: "",
  getSession: () => ({ ok: false, session: null }),
  listBots: () => ({ ok: true, bots }),
  defaultBotId: "agent-bit",
});
check("SI17 会话读不到时退回默认 Bot", hostMissing === "agent-bit", hostMissing);

// 3c) 第 271 轮：会话归属唯一口径 —— assistant.id 优先，旧 DM 标题兜底
const sceneSession = {
  id: "sess-scene",
  title: "公众号主笔 · 今晚一篇 12-20 21:16",
  updated_at: "2026-12-20T13:16:59.970Z",
  assistant: { id: "bot-0e5363", name: "公众号主笔", job: "主笔" },
};
const legacyDm = { id: "sess-dm", title: "公众号主笔 · DM", updated_at: "2026-12-20T13:27:40.515Z" };
const packSession = { id: "sess-pack", title: "每日复盘", assistant: { id: "example.daily-review", name: "复盘教练", job: "复盘教练" } };
check("SI18 assistant.id 命中的场景会话归属于该 Bot（标题不带 · DM 也算）", sessionOwnerBotId(sceneSession, bots) === "bot-0e5363", sessionOwnerBotId(sceneSession, bots));
check("SI19 没有 assistant 的旧 DM 会话按标题兜底归属", sessionOwnerBotId(legacyDm, bots) === "bot-0e5363", sessionOwnerBotId(legacyDm, bots));
check("SI20 助理包会话（assistant.id 不是 Bot）不属于任何 Bot，不回退标题", sessionOwnerBotId(packSession, bots) === "", sessionOwnerBotId(packSession, bots));
const ownedList = sessionsForBot([sceneSession, legacyDm, { id: "sess-other", title: "帮我把这周的稿子过一遍", updated_at: "2026-12-20T14:00:00Z" }], "bot-0e5363", bots);
check("SI21 Bot 名下会话 = assistant 命中的 + 旧 DM，按更新时间新→旧", ownedList.map((x) => x.id).join(",") === "sess-dm,sess-scene", ownedList.map((x) => x.id).join(","));
check("SI22 点 Bot 取它最近更新的会话（不再只认 · DM）", (pickBotSession([sceneSession], "bot-0e5363", bots, "") || {}).id === "sess-scene");
check("SI23 正在看的会话属于这个 Bot 就留在原地", (pickBotSession([sceneSession, legacyDm], "bot-0e5363", bots, "sess-scene") || {}).id === "sess-scene");
check("SI24 没有该 Bot 的会话返回 null（由调用方新建带 assistant 的会话）", pickBotSession([{ id: "sess-x", title: "别的" }], "bot-0e5363", bots, "") === null);
const hostScene = resolveSessionTurnBotId({
  sessionId: "sess-scene",
  requestedBotId: "agent-bit",
  getSession: () => ({ ok: true, session: sceneSession }),
  listBots: () => ({ ok: true, bots }),
  defaultBotId: "agent-bit",
});
check("SI25 Host 回合入口认会话 assistant.id 归属（场景会话不被当成 Bit Bot）", hostScene === "bot-0e5363", hostScene);

// 3d) 第 300 轮：普通会话 bot_id 落库后成为权威，不再随 activeBotId / 重启分槽
const boundPlain = { id: "sess-bound", title: "@Bit Bot #57需求到哪一步", bot_id: "bot-0e5363", updated_at: "2026-12-20T15:00:00Z" };
const hostBound = resolveSessionTurnBotId({
  sessionId: "sess-bound",
  requestedBotId: "agent-bit",
  getSession: () => ({ ok: true, session: boundPlain }),
  listBots: () => ({ ok: true, bots }),
  defaultBotId: "agent-bit",
});
check("SI26 落库 bot_id 压过过期的 requestedBotId", hostBound === "bot-0e5363", hostBound);
check("SI27 会话归属也认 bot_id（标题是首句也能归到 Bot）", sessionOwnerBotId(boundPlain, bots) === "bot-0e5363", sessionOwnerBotId(boundPlain, bots));
const botIdNoMatch = resolveTurnBotId({ sessionBotId: "bot-deleted", sessionTitle: "公众号主笔 · DM", requestedBotId: "agent-bit", bots });
check("SI28 bot_id 指向已删除 Bot 时回退后续判定，不吞成空", botIdNoMatch === "bot-0e5363", botIdNoMatch);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-sess-300-"));
const store = createSessionStore(path.join(__dirname, ".."), { dataRoot: tmpRoot });
const createdPlain = store.create("@Bit Bot #57需求到哪一步");
const plainId = createdPlain.session.id;
const bound1 = store.bindBot(plainId, "bot-0e5363");
check("SI29 store.bindBot 首次给普通会话落 bot_id", bound1.ok && bound1.bound && bound1.bot_id === "bot-0e5363", JSON.stringify(bound1).slice(0, 80));
const bound2 = store.bindBot(plainId, "agent-bit");
check("SI30 bindBot 只填空不覆盖：第二次换 UI Bot 不改归属", bound2.ok && bound2.bound === false && bound2.bot_id === "bot-0e5363", JSON.stringify(bound2).slice(0, 80));
const listed = store.list().sessions.find((x) => x.id === plainId);
check("SI31 list() 回传 bot_id，重启后前端/同步仍拿得到", listed && listed.bot_id === "bot-0e5363", JSON.stringify(listed));
const packCreated = store.create("每日复盘", { assistant: { id: "example.daily-review", name: "复盘教练" } });
const packBind = store.bindBot(packCreated.session.id, "agent-bit");
check("SI32 助理包会话不被打上 Bot bot_id（不抢归属）", packBind.ok && packBind.bound === false && !packBind.session.bot_id, JSON.stringify(packBind).slice(0, 80));
const createdBound = store.create("新对话", { bot_id: "bot-27ce3c" });
check("SI33 create(opts.bot_id) 直接落库（新会话开局即有身份）", createdBound.session.bot_id === "bot-27ce3c", JSON.stringify(createdBound.session).slice(0, 80));
const rejectedBind = store.bindBot(plainId, "../escape");
check("SI34 bindBot 拒绝非法 bot_id，不写危险值", rejectedBind.ok === false && rejectedBind.error === "invalid_bot_id", JSON.stringify(rejectedBind));
let bindCalls = [];
const fakeBindSessions = {
  get: (id) => ({ ok: true, session: { id, title: "帮我把这周稿子过一遍" } }),
  bindBot: (id, bot) => { bindCalls.push([id, bot]); return { ok: true, bound: true, bot_id: bot }; },
};
const andBind = resolveAndBindSessionTurnBotId({
  sessionId: "sess-first", requestedBotId: "bot-0e5363", sessions: fakeBindSessions,
  listBots: () => ({ ok: true, bots }), defaultBotId: "agent-bit",
});
check("SI35 Host 入口整合器解析后首回合绑定 bot_id", andBind === "bot-0e5363" && bindCalls.length === 1 && bindCalls[0][0] === "sess-first" && bindCalls[0][1] === "bot-0e5363", JSON.stringify(bindCalls));
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ }

// 4) 迟到的列表不能把用户正在看的会话弹走
const ids = ["sess-a", "sess-b", "sess-c"];
check(
  "SI11 当前会话仍在列表里 → 保留当前，不采用迟到的 active_id",
  nextActiveSessionId("sess-b", ids, "sess-a") === "sess-b",
);
check(
  "SI12 当前会话被删 → 接受列表的 active_id",
  nextActiveSessionId("sess-gone", ids, "sess-c") === "sess-c",
);
check(
  "SI13 还没有当前会话 → 接受列表的 active_id",
  nextActiveSessionId("", ids, "sess-a") === "sess-a",
);
check(
  "SI14 列表的 active_id 也不存在 → 保持当前，不乱跳",
  nextActiveSessionId("sess-gone", ids, "sess-nope") === "sess-gone",
);

let pass = 0;
for (const r of rows) {
  if (r.ok) {
    pass += 1;
    console.log("ok " + r.name + (r.detail ? " (" + r.detail + ")" : ""));
  } else {
    console.log("FAIL " + r.name + (r.detail ? " (" + r.detail + ")" : ""));
  }
}
const fail = rows.length - pass;
console.log(`prove_session_identity pass=${pass} fail=${fail}`);
process.exit(fail === 0 ? 0 : 1);
