"use strict";

/**
 * 上下文连续性门禁：证明「同一个会话换了 botId，模型就失忆」这条真实断点，
 * 以及「会话标题能把它纠回来」。
 *
 * 场景（和桌面 UI 的故障一致）：
 *   1. 在「公众号主笔 · DM」里说“我叫小林” —— 上下文落在
 *      `<writer-bot>__sess-writer.ctx`；
 *   2. 用户从侧栏点回这条会话，但 activeBotId 还停在 agent-bit，于是下一回合
 *      用 `agent-bit__sess-writer` 去读 —— 文件不存在，模型答 FORGOT；
 *   3. 回合入口按会话标题把 botId 纠回 writer-bot 后，同一句话答 REMEMBERED。
 *
 * 依赖编译好的 native 内核：
 *   PATH="$HOME/.moon/bin:$PATH" moon build --target native --release
 *   BITBOT_KERNEL_BIN=... node scripts/prove_session_context_continuity.js
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const { createTurnRunner } = require(path.join(ROOT, "hosts", "shared", "run_moon_turn"));
const { resolveSessionTurnBotId } = require(path.join(ROOT, "hosts", "shared", "session_identity"));

const BOTS = [
  { id: "agent-bit", name: "Bit Bot" },
  { id: "bot-writer", name: "公众号主笔" },
];
const SESSION = { id: "sess-writer", title: "公众号主笔 · DM" };

function sse(text) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
}

const rows = [];
function check(name, cond, detail) {
  rows.push({ name, ok: Boolean(cond), detail: detail || "" });
}

(async () => {
  const posts = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let j = {};
      try { j = JSON.parse(body); } catch (_) {}
      posts.push(j);
      const msgs = Array.isArray(j.messages) ? j.messages : [];
      const all = JSON.stringify(msgs);
      const last = [...msgs].reverse().find((m) => m && m.role === "user");
      const t = String((last && last.content) || "");
      let out = "OK";
      if (t.includes("我叫什么")) out = all.includes("小林") ? "REMEMBERED" : "FORGOT";
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(sse(out));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-ctx-continuity-"));
  const dataRoot = path.join(tmp, "data");
  fs.mkdirSync(dataRoot, { recursive: true });
  process.env.BITBOT_LLM_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.BITBOT_LLM_API_KEY = "stub";
  process.env.BITBOT_LLM_MODEL = "stub";
  process.env.BITBOT_LLM_STREAM = "1";
  delete process.env.BITBOT_LEGACY_CHAT_EFFECT;

  const runner = createTurnRunner(ROOT, { dataRoot });
  let lastLine = "";
  runner.ffi.setLlmStreamHandler(() => {});

  const run = async (text, botId, turnId, sessionId) => {
    const r = await runner.runTurn(text, {
      turnId,
      botId,
      sessionId: sessionId || SESSION.id,
      machineId: "desk-1",
      timeoutMs: 120000,
      onLoop: (line) => { lastLine = String(line || ""); },
    });
    return { ok: Boolean(r && r.ok), reply: String((r && r.messages && r.messages[1] && r.messages[1].text) || "") };
  };

  const t1 = await run("你好，我叫小林", "bot-writer", "sc1");
  check("SC1 第一轮在 writer bot 下跑通", t1.ok && t1.reply === "OK", t1.reply);

  const ctxFile = path.join(dataRoot, "agent-context", "desk-1", "bot-writer__sess-writer.ctx");
  check("SC2 上下文落在 writer bot 自己的槽位", fs.existsSync(ctxFile), path.relative(dataRoot, ctxFile));

  const t2 = await run("我叫什么", "agent-bit", "sc2");
  check("SC3 换成错的 bot 就读不到历史（复现失忆）", t2.reply === "FORGOT", t2.reply);

  const resolved = resolveSessionTurnBotId({
    sessionId: SESSION.id,
    requestedBotId: "agent-bit",
    getSession: () => ({ ok: true, session: SESSION }),
    listBots: () => ({ ok: true, bots: BOTS }),
    defaultBotId: "agent-bit",
  });
  check("SC4 回合入口从会话标题纠回 writer bot", resolved === "bot-writer", resolved);

  const t3 = await run("我叫什么", resolved, "sc3");
  check("SC5 纠回后同一句话读到历史", t3.reply === "REMEMBERED", t3.reply);

  /* 第 300 轮：非 DM 普通会话（标题是首句）第一回合绑定 bot_id 后，
     即使 UI activeBotId 回到默认 agent-bit，下一回合仍读自己原来的槽位。 */
  const PLAIN = { id: "sess-plain", title: "帮我把这周稿子过一遍", bot_id: "bot-writer" };
  const resolvedPlain = resolveSessionTurnBotId({
    sessionId: PLAIN.id,
    requestedBotId: "agent-bit",
    getSession: () => ({ ok: true, session: PLAIN }),
    listBots: () => ({ ok: true, bots: BOTS }),
    defaultBotId: "agent-bit",
  });
  check("SC6 普通会话按落库 bot_id 纠回 writer bot（不被默认 agent-bit 带偏）", resolvedPlain === "bot-writer", resolvedPlain);
  const p1 = await run("你好，我叫小林", resolvedPlain, "sc6", PLAIN.id);
  check("SC7 普通会话第一轮在 writer bot 下跑通", p1.ok && p1.reply === "OK", p1.reply);
  const plainCtx = path.join(dataRoot, "agent-context", "desk-1", "bot-writer__sess-plain.ctx");
  check("SC8 普通会话上下文落在 bot-writer 自己的槽位", fs.existsSync(plainCtx), path.relative(dataRoot, plainCtx));
  const p2 = await run("我叫什么", resolvedPlain, "sc7", PLAIN.id);
  check("SC9 下一轮 UI 仍给错 bot 但会话 bot_id 纠回后记得历史", p2.reply === "REMEMBERED", p2.reply);

  let pass = 0;
  for (const r of rows) {
    if (r.ok) {
      pass += 1;
      console.log("ok " + r.name + (r.detail ? " (" + r.detail + ")" : ""));
    } else {
      console.log("FAIL " + r.name + (r.detail ? " (" + r.detail + ")" : ""));
    }
  }
  console.log("last_loop_line=" + JSON.stringify(lastLine));
  const fail = rows.length - pass;
  console.log(`prove_session_context_continuity pass=${pass} fail=${fail}`);
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error("prove_session_context_continuity ERROR " + ((e && e.stack) || e));
  process.exit(1);
});
