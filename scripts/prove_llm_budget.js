"use strict";

/**
 * Gate: R4 预算硬停。
 *
 * 两层：
 *   A. 账本/价格/阈值计算正确，未知价格不编 USD；
 *   B. 真内核 + 本地 provider：预算已超时请求根本不出网（stub 0 次），
 *      调高预算后同一回合才真的发请求。
 */

const fs = require("fs");
const { readUiSource } = require("./lib_ui_source");
const { readMainSource } = require("./lib_main_source"); /* 第 155 轮：IPC 域拆到 ipc/*.js 后合并读 */ /* 第 151 轮：主脚本外移到 app_main.js 后，按界面源文本断言统一读合并源 */
const http = require("http");
const os = require("os");
const path = require("path");
const budget = require(path.resolve(__dirname, "../hosts/shared/llm_budget"));
const { createTurnRunner } = require(path.resolve(__dirname, "../hosts/shared/run_moon_turn"));

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (c, name, d) => (c ? ok(name) : bad(name, d));

function todayRow(turnId, prompt, completion, provider, model) {
  return {
    kind: "llm_chat",
    ok: true,
    provider_id: provider || "stub",
    model: model || "stub-model",
    usage: { reported: true, prompt_tokens: prompt, completion_tokens: completion },
    turn_id: turnId,
    at: new Date().toISOString(),
  };
}
function writeChats(root, rows) {
  fs.mkdirSync(path.join(root, "llm"), { recursive: true });
  fs.writeFileSync(path.join(root, "llm", "chats.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

function findKernelBinary() {
  const env = String(process.env.BITBOT_KERNEL_BIN || "").trim();
  if (env && fs.existsSync(env)) return env;
  for (const profile of ["debug", "release"]) {
    for (const name of ["desktop_turn", "desktop_turn.exe"]) {
      const p = path.join(ROOT, "_build", "native", profile, "build", "cmd", "desktop_turn", name);
      if (fs.existsSync(p)) return p;
    }
  }
  return "";
}
const ROOT = path.resolve(__dirname, "..");

function stubServer() {
  let posts = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      posts += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "预算放行后的回答" } }], usage: { prompt_tokens: 12, completion_tokens: 4 } })}\n\ndata: [DONE]\n\n`);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, count: () => posts })));
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-budget-"));

  // A1: snapshot day/turn, unknown price.
  writeChats(root, [todayRow("t1", 10, 5, "unknown", "m")]);
  const s1 = budget.snapshot(root, { turnId: "t1" });
  check(s1.day.tokens === 15 && s1.turn.tokens === 15, "T1 tokens summed", JSON.stringify(s1));
  check(s1.day.priced_calls === 0 && s1.day.unpriced_calls === 1, "T2 unknown price not invented", JSON.stringify(s1.day));
  check(s1.day.usd === 0, "T3 unpriced usd stays 0");

  // A2: price table makes cost real.
  fs.writeFileSync(path.join(root, "llm", "prices.json"), JSON.stringify({
    "stub:stub-model": { input_per_1m: 1000000, output_per_1m: 2000000 },
  }));
  writeChats(root, [todayRow("t2", 2, 3, "stub", "stub-model")]);
  const s2 = budget.snapshot(root, { turnId: "t2" });
  check(Math.abs(s2.turn.usd - 8) < 1e-9, "T4 usd = 2*1 + 3*2", String(s2.turn.usd));

  // A3: hard stop at turn token limit.
  fs.writeFileSync(path.join(root, "llm", "budget.json"), JSON.stringify({ turn_tokens: 4, day_tokens: 999 }));
  const b1 = budget.checkBudget(root, { turnId: "t2" });
  check(!b1.ok && b1.error === "llm_budget_exceeded" && b1.scope === "turn" && b1.kind === "tokens", "T5 turn token limit stops", JSON.stringify(b1));
  check(String(b1.message).includes("已停下"), "T6 stop message is human");

  // A4: day USD limit.
  fs.writeFileSync(path.join(root, "llm", "budget.json"), JSON.stringify({ day_usd: 7 }));
  const b2 = budget.checkBudget(root, { turnId: "t2" });
  check(!b2.ok && b2.scope === "day" && b2.kind === "usd", "T7 day usd limit stops", JSON.stringify(b2));

  // B: real kernel never calls provider when over budget.
  const kernel = findKernelBinary();
  if (!kernel) { bad("T8 kernel missing", "run moon build --target native"); }
  const stub = await stubServer();
  process.env.BITBOT_KERNEL_BIN = kernel;
  process.env.BITBOT_LLM_BASE_URL = `http://127.0.0.1:${stub.port}/v1`;
  process.env.BITBOT_LLM_API_KEY = "stub-key";
  process.env.BITBOT_LLM_MODEL = "stub-model";
  process.env.BITBOT_LLM_STREAM = "1";
  delete process.env.BITBOT_LEGACY_CHAT_EFFECT;

  const dataRoot = path.join(root, "data");
  fs.mkdirSync(path.join(dataRoot, "llm"), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, "llm", "chats.jsonl"), JSON.stringify(todayRow("budget-turn", 50, 50, "stub", "stub-model")) + "\n");
  fs.writeFileSync(path.join(dataRoot, "llm", "budget.json"), JSON.stringify({ turn_tokens: 10, day_tokens: 10 }));
  const runner = createTurnRunner(ROOT, { dataRoot });
  runner.ffi.setLlmStreamHandler(() => {});
  const before = stub.count();
  const blocked = await runner.runTurn("BUDGET 先别调模型", { turnId: "budget-turn", botId: "bot-budget", sessionId: "bs1", timeoutMs: 120000 });
  check(stub.count() === before, "T8 over-budget turn made zero HTTP calls", "posts=" + stub.count());
  check(blocked && blocked.ok === false, "T9 over-budget turn fails honestly", JSON.stringify(blocked).slice(0, 500));
  check(JSON.stringify(blocked).includes("llm_budget_exceeded"), "T10 error code visible", JSON.stringify(blocked).slice(0, 500));

  fs.writeFileSync(path.join(dataRoot, "llm", "budget.json"), JSON.stringify({ turn_tokens: 99999, day_tokens: 99999 }));
  const allowed = await runner.runTurn("BUDGET 现在可以", { turnId: "budget-turn-2", botId: "bot-budget", sessionId: "bs2", timeoutMs: 120000 });
  check(stub.count() === before + 1, "T11 under-budget turn calls provider once", "posts=" + stub.count());
  check(allowed && allowed.ok === true, "T12 under-budget turn succeeds", JSON.stringify(allowed).slice(0, 300));

  // T13-T15: the user must be able to see today's budget, not only hit the wall.
  const PROJECT_ROOT = path.resolve(__dirname, "..");
  const mainSrc = readMainSource(PROJECT_ROOT);
  const preloadSrc = fs.readFileSync(path.join(PROJECT_ROOT, "hosts/desktop/preload.js"), "utf8");
  const htmlSrc = readUiSource(PROJECT_ROOT);
  check(mainSrc.includes('ipcMain.handle("bitbot:llm:budget"'), "T13 budget IPC exists");
  check(preloadSrc.includes("budget: () => ipcRenderer.invoke(\"bitbot:llm:budget\")"), "T14 preload exposes usage.budget");
  check(htmlSrc.includes('id="st-budget"') && htmlSrc.includes("refreshBudget") && htmlSrc.includes("budgetNoPrice"), "T15 usage tab renders budget without inventing USD");

  stub.server.close();
  console.log("prove_llm_budget pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); });
