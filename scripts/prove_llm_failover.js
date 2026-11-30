"use strict";

/**
 * Gate: provider 429/500 failover。
 *
 * 证明：
 *   1. 主 provider 5xx 时真的换到**自己配了 key** 的下一个 provider；
 *   2. 成功响应不触发 fallback；
 *   3. 401（key 错）不乱换，避免把坏 key 当网络故障；
 *   4. 没配 fallback key 时如实失败，不假装成功。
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
  check(primary.count() === 1 && backup.count() === 1, "F3 each provider called once", primary.count() + "/" + backup.count());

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

  delete process.env.BITBOT_LLM_QWEN_API_KEY;
  const down2 = await stub(503, { error: { message: "down" } });
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + down2.port + "/v1";
  const f4 = await ffi.executeLlmChat("hello", { botId: "bot-f", turnId: "t4" });
  check(f4.ok === false && f4.error_hint && f4.error_hint.code === "provider_unavailable", "F8 no fallback key fails honestly", JSON.stringify(f4).slice(0, 200));

  primary.server.close(); backup.server.close(); good.server.close(); auth.server.close(); down2.server.close();
  console.log("prove_llm_failover pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); });
