"use strict";

/**
 * Gate: 模型选择器（G-30）。
 *
 * 为什么要有这条门禁：以前每家 provider 只声明一个 model 字段，界面上就永远
 * 只有那一个名字 —— 用户以为「这个平台只有一个模型」。现在改成实时读
 * GET <base>/models，问题是**来源必须如实**：实时 / 缓存 / 内置兜底三态不能混。
 *
 * 证明：
 *   1. 实时清单里只留能聊天的模型（图片 / 视频 / 向量端点不能拿来对话）；
 *   2. 第二次读走缓存，不再打网络；force=true 才重新拉；
 *   3. 平台 5xx 时退回内置清单，并如实给 residual（不冒充实时）；
 *   4. 没配 key 也能列（有的平台 /models 不校验），且不伪造 Authorization；
 *   5. 缓存落在 <dataRoot>/llm/models-cache/，不是内存里的一次性结果。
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

/** /models 桩：记录每次请求带的 Authorization，方便钉「没 key 不伪造头」。 */
function modelsStub(status, payload) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ path: req.url, auth: req.headers.authorization || "" });
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, seen: () => seen.slice(), port: server.address().port }),
    ),
  );
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-models-"));
  const mixed = await modelsStub(200, {
    object: "list",
    data: [
      { id: "agnes-3.0-flash" },
      { id: "agnes-3.0-pro" },
      { id: "agnes-image-2.1-flash" },
      { id: "agnes-video-2.5" },
      { id: "text-embedding-3-large" },
      { id: "whisper-1" },
    ],
  });

  process.env.BITBOT_LLM_PROVIDER = "deepseek";
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + mixed.port + "/v1";
  process.env.BITBOT_LLM_API_KEY = "picker-key";
  delete process.env.BITBOT_LLM_STREAM;

  const ffi = createHostFfi(process.cwd(), { dataRoot: root });

  // 1. 实时清单 + 过滤
  const l1 = await ffi.llmProviderModels("deepseek", {});
  const ids1 = (l1.models || []).map((m) => m.id);
  check(l1.ok === true && l1.source === "live", "P-01 首次读是实时清单（source=live）", JSON.stringify(l1).slice(0, 200));
  check(
    ids1.join(",") === "agnes-3.0-flash,agnes-3.0-pro",
    "P-02 只留能聊天的模型（图片/视频/向量/语音都滤掉）",
    ids1.join(","),
  );
  check(
    mixed.seen()[0] && mixed.seen()[0].auth === "Bearer picker-key",
    "P-03 有 key 时按 Bearer 带上（列清单也要鉴权）",
    JSON.stringify(mixed.seen()),
  );

  // 2. 缓存命中不再打网络；force 才重新拉
  const before = mixed.seen().length;
  const l2 = await ffi.llmProviderModels("deepseek", {});
  check(l2.source === "cache" && mixed.seen().length === before, "P-04 第二次读走缓存、不再打网络", l2.source);
  const l3 = await ffi.llmProviderModels("deepseek", { force: true });
  check(l3.source === "live" && mixed.seen().length === before + 1, "P-05 force=true 才重新拉", l3.source + "/" + (mixed.seen().length - before));

  // 3. 缓存落盘（reload 之后也能用）
  const cachePath = path.join(root, "llm", "models-cache", "deepseek.json");
  check(fs.existsSync(cachePath), "P-06 清单缓存落在 dataRoot/llm/models-cache/", cachePath);

  // 4. 平台 5xx → 内置清单 + 如实 residual
  const down = await modelsStub(500, { error: { message: "down" } });
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + down.port + "/v1";
  fs.rmSync(cachePath, { force: true });
  const l4 = await ffi.llmProviderModels("deepseek", { force: true });
  const ids4 = (l4.models || []).map((m) => m.id);
  check(l4.source === "catalog" && ids4.includes("deepseek-chat"), "P-07 平台 5xx 时退回内置清单", JSON.stringify(l4).slice(0, 200));
  check(String(l4.residual || "").includes("500"), "P-08 退回时如实说 residual（不冒充实时）", String(l4.residual));

  // 5. 没 key 也能列，且不伪造 Authorization
  const open = await modelsStub(200, { data: [{ id: "only-chat" }] });
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + open.port + "/v1";
  delete process.env.BITBOT_LLM_API_KEY;
  fs.rmSync(cachePath, { force: true });
  const l5 = await ffi.llmProviderModels("deepseek", { force: true });
  check(
    (l5.models || []).map((m) => m.id).join(",") === "only-chat",
    "P-09 没 key 也能列（平台不校验时）",
    JSON.stringify(l5.models),
  );
  check(
    open.seen()[0] && !open.seen()[0].auth,
    "P-10 没 key 时不伪造 Authorization 头",
    JSON.stringify(open.seen()),
  );

  mixed.server.close();
  down.server.close();
  open.server.close();
  console.log("prove_llm_model_picker pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("FAIL", err && err.stack ? err.stack : err);
  process.exit(1);
});
