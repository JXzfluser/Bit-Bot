"use strict";

/**
 * 会话身份门禁：证明「同一个 DM 会话不会因为 UI 的 activeBotId 漂移
 * 而被算成另一个上下文槽位」。
 *
 * 运行：node scripts/prove_session_identity.js
 * 退出码 0 = 全过；1 = 有失败。
 */

const path = require("path");
const {
  dmTitleBotName,
  botIdForSessionTitle,
  resolveTurnBotId,
  resolveSessionTurnBotId,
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
