"use strict";

/**
 * Gate: provider 429/500 failover。
 *
 * 证明：
 *   1. 主 provider 5xx 时真的换到**自己配了 key** 的下一个 provider；
 *   2. 成功响应不触发 fallback；
 *   3. 401（key 错）不乱换，避免把坏 key 当网络故障；
 *   4. 没配 fallback key 时如实失败，不假装成功；
 *   5. 同一家 provider 有多个模型时，先换**这一家的下一个模型**（同 key），
 *      再考虑别家 —— 「自动切换模型」的最小可验收形态。
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { createHostFfi } = require(path.resolve(__dirname, "../hosts/shared/host_ffi"));

let pass = 0;
let fail = 0;
const ok = (n) => { pass += 1; console.log("ok", n); };
const bad = (n, d) => { fail += 1; console.error("FAIL", n, d || ""); };
const check = (c, n, d) => (c ? ok(n) : bad(n, d));

function stub(status, payload) {
  let count = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      count += 1;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    server, count: () => count, port: server.address().port,
  })));
}

/** 同一个端点里按 model 名分流：用来证明「换模型」而不是「换厂商」。 */
function stubByModel(behaviour) {
  let seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let model = "";
      try { model = String(JSON.parse(body || "{}").model || ""); } catch (_) { model = ""; }
      seen.push(model);
      const spec = behaviour(model, seen.length) || {};
      res.writeHead(spec.status || 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(spec.body || {}));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    server, seen: () => seen.slice(), port: server.address().port,
  })));
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-failover-"));
  const primary = await stub(500, { error: { message: "primary down" } });
  const backup = await stub(200, {
    choices: [{ message: { content: "fallback ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 2, completion_tokens: 3 },
  });

  process.env.BITBOT_LLM_PROVIDER = "deepseek";
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + primary.port + "/v1";
  process.env.BITBOT_LLM_API_KEY = "primary-key";
  process.env.BITBOT_LLM_STREAM = "0";
  process.env.BITBOT_LLM_TIMEOUT_MS = "5000";
  process.env.BITBOT_LLM_QWEN_API_KEY = "qwen-key";
  process.env.BITBOT_LLM_QWEN_BASE_URL = "http://127.0.0.1:" + backup.port + "/v1";
  process.env.BITBOT_LLM_QWEN_MODEL = "qwen-test";

  const ffi = createHostFfi(process.cwd(), { dataRoot: root });

  const f1 = await ffi.executeLlmChat("hello", { botId: "bot-f", turnId: "t1" });
  check(f1.ok === true && f1.stdout === "fallback ok", "F1 primary 500 falls back", JSON.stringify(f1).slice(0, 300));
  check(f1.provider_id === "qwen" && f1.model === "qwen-test", "F2 artifact reports the provider that actually answered", JSON.stringify({ p: f1.provider_id, m: f1.model }));
  /* 注意：G-30 之后主 provider 内部也有「同家下一个模型」这一层，所以 500 时
     主端点会被调 2 次（deepseek-chat 失败 → deepseek-reasoner 再试一次），
     然后才跨厂商。这里钉的就是这个新的调用形状。 */
  check(primary.count() === 2 && backup.count() === 1, "F3 主家先换模型再换厂商（主 2 次 / 备 1 次）", primary.count() + "/" + backup.count());

  // Reset counters by starting a fresh primary/backup pair would be cleaner,
  // but counts are cumulative; compare deltas instead.
  const p0 = primary.count();
  const b0 = backup.count();
  const good = await stub(200, { choices: [{ message: { content: "primary ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + good.port + "/v1";
  const f2 = await ffi.executeLlmChat("hello", { botId: "bot-f", turnId: "t2" });
  check(f2.ok === true && f2.stdout === "primary ok" && f2.provider_id === "deepseek", "F4 healthy primary is not bypassed", JSON.stringify(f2).slice(0, 200));
  check(primary.count() === p0 && backup.count() === b0, "F5 no fallback on 200", primary.count() + "/" + backup.count());

  const auth = await stub(401, { error: { message: "bad key" } });
  const q0 = backup.count();
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + auth.port + "/v1";
  const f3 = await ffi.executeLlmChat("hello", { botId: "bot-f", turnId: "t3" });
  check(f3.ok === false && f3.error_hint && f3.error_hint.code === "provider_key_rejected", "F6 401 fails without failover", JSON.stringify(f3).slice(0, 200));
  check(backup.count() === q0, "F7 401 does not spend a fallback call", String(backup.count() - q0));

  /* F11/F12：403（这个模型没权限）**要**换 —— 与 F6/F7 是同一天补的两半边界。
     没有这两条，「401 不换」很容易被人顺手扩成「403 也不换」，于是那个真故障
     （同一把 key：agnes-2.5-pro-alpha 403 / agnes-3.0-flash 正常）又会变成一句
     「密钥被拒」，把人指去换 key（换了也没用）。 */
  const perm = await stub(403, { error: { message: "model not allowed" } });
  const r0 = backup.count();
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + perm.port + "/v1";
  const f11 = await ffi.executeLlmChat("hello", { botId: "bot-f", turnId: "t11" });
  check(f11.ok === true && f11.provider_id === "qwen",
    "F11 403（模型没权限）换一次后答上来，并如实报出是谁答的",
    JSON.stringify({ ok: f11.ok, p: f11.provider_id, m: f11.model }).slice(0, 200));
  check(backup.count() === r0 + 1,
    "F12 403 确实花了一次备家调用（不当成密钥错误处理）", String(backup.count() - r0));

  delete process.env.BITBOT_LLM_QWEN_API_KEY;
  const down2 = await stub(503, { error: { message: "down" } });
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + down2.port + "/v1";
  const f4 = await ffi.executeLlmChat("hello", { botId: "bot-f", turnId: "t4" });
  check(f4.ok === false && f4.error_hint && f4.error_hint.code === "provider_unavailable", "F8 no fallback key fails honestly", JSON.stringify(f4).slice(0, 200));

  /* F9/F10：同一家的模型级自动切换。
     429 只针对 deepseek-chat，deepseek-reasoner 立刻成功 —— 期望：两次调用、
     都打到同一台、第二个模型名答上来。没有别家 key（前面已删 qwen），
     所以这必须是「同一家的下一个模型」而不是跨厂商兜底。 */
  const byModel = await stubByModel((model) =>
    model === "deepseek-reasoner"
      ? { status: 200, body: { choices: [{ message: { content: "model switched ok" } }], usage: { prompt_tokens: 1, completion_tokens: 2 } } }
      : { status: 429, body: { error: { message: "rate limited" } } },
  );
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + byModel.port + "/v1";
  process.env.BITBOT_LLM_MODEL = "deepseek-chat";
  const f5 = await ffi.executeLlmChat("hello", { botId: "bot-f", turnId: "t5" });
  check(
    f5.ok === true && f5.stdout === "model switched ok" && f5.model === "deepseek-reasoner",
    "F9 429 时自动换成同一家的下一个模型",
    JSON.stringify(f5).slice(0, 240),
  );
  check(
    byModel.seen().join(",") === "deepseek-chat,deepseek-reasoner" && f5.provider_id === "deepseek",
    "F10 换的是模型名，厂商没变（" + byModel.seen().join(" → ") + "）",
    JSON.stringify({ seen: byModel.seen(), provider: f5.provider_id }),
  );

  primary.server.close(); backup.server.close(); good.server.close(); auth.server.close(); down2.server.close();
  console.log("prove_llm_failover pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); });
