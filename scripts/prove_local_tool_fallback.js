#!/usr/bin/env node
"use strict";

/**
 * prove_local_tool_fallback.js — 第 264 轮：本地模型「不支持工具调用」时的降级链。
 *
 * 一手问题（2026-12-20 本机实测）：Ollama 0.20.6 上的 gemma2:2b 只声明 completion 能力，
 * 带 tools 的 /v1/chat/completions 回 400「registry.ollama.ai/library/gemma2:2b does not
 * support tools」；不带 tools 正常回话。内核 AgentLoop 每一跳都带工具清单 ⇒ 这类本地
 * 模型在对话里根本用不了（且 400 不在 failover 名单里）。
 *
 * 契约：
 *   LT-01 isToolUnsupportedError：认得出 Ollama 原文与兼容网关的几种说法；不误判别的错。
 *   LT-02 model_caps.json：原子写往返 / 坏 JSON 回空 / 只按 provider::model 命中 /
 *         空 dataRoot 与缺参数不抛、不误伤（默认仍带工具）。
 *   LT-03 wire 真链路（真实 host_ffi + 本地 HTTP 桩，非流式）：
 *         a) 首跳带 tools → 桩回 400「does not support tools」→ 同跳去掉 tools 重试 → 拿到正文；
 *         b) 缓存落盘后第二跳直接不带 tools（只打一次）；state.toolDegraded 如实记录；
 *         c) 支持工具的模型不被降级：只打一次、带 tools、tool_calls 原样回给内核；
 *         d) 500 不重试、不吞错：一次请求、ok:false 带原因。
 *   LT-04 能力可见：llm_local_sources.showSupportsTools 解析 capabilities；ipc probeLocal
 *         给 Ollama 挂 no_tools（/api/show + 缓存），tools 模型不误报；model_center 本地源
 *         行渲染 mcLocalNoTools；三语键齐、en 无中文；index.html 已 bump。
 *   LT-05 接线：pack-box.sh 清单含 llm_local_tools.js；gate.js 已登记本门禁。
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const tools = require(path.join(ROOT, "hosts/shared/llm_local_tools"));
const localSources = require(path.join(ROOT, "hosts/shared/llm_local_sources"));
const { createHostFfi } = require(path.join(ROOT, "hosts/shared/host_ffi"));
const { createProductSession } = require(path.join(ROOT, "hosts/shared/agent_loop_product_wire"));

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d !== undefined && d !== "" ? " — " + String(d).slice(0, 300) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const TOOL_SCHEMA = [
  {
    type: "function",
    function: {
      name: "Read",
      description: "read a file",
      parameters: { type: "object", properties: { path: { type: "string" } } },
    },
  },
];

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        let body = null;
        try { body = raw ? JSON.parse(raw) : null; } catch (_) { body = null; }
        handler(req, res, body);
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function sendJson(res, status, obj) {
  const text = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

async function main() {
  console.log("prove_local_tool_fallback（第 264 轮：本地模型无工具降级）");

  /* LT-01 识别「不支持工具调用」原文 */
  const realErr = '{"error":{"message":"registry.ollama.ai/library/gemma2:2b does not support tools","type":"invalid_request_error"}}';
  check(tools.isToolUnsupportedError(realErr) === true, "LT-01 认出 Ollama 实测 400 原文");
  check(tools.isToolUnsupportedError("Model does not support tools") === true, "LT-01 认出 model does not support tools");
  check(tools.isToolUnsupportedError("tools are not supported by this model") === true, "LT-01 认出 tools are not supported");
  check(tools.isToolUnsupportedError("this model does not support function calling") === true, "LT-01 认出 function calling 不支持");
  check(tools.isToolUnsupportedError("该模型不支持工具调用") === true, "LT-01 认出中文原文");
  ["", null, undefined, "rate limit exceeded", "invalid api key", "llm_http_500", "internal server error", "timeout"]
    .forEach((t, i) => check(tools.isToolUnsupportedError(t) === false, "LT-01 不误判（" + (i + 1) + "）", t));

  /* LT-02 能力缓存 model_caps.json */
  const tmpCaps = fs.mkdtempSync(path.join(os.tmpdir(), "lt-caps-"));
  check(tools.toolsAllowedFor(tmpCaps, "ollama-local", "gemma2:2b") === true, "LT-02 没记录时默认允许带工具（不误伤）");
  check(tools.toolsAllowedFor("", "ollama-local", "gemma2:2b") === true, "LT-02 空 dataRoot 不抛、默认允许");
  check(tools.rememberNoTools("", "ollama-local", "gemma2:2b", "x") === null, "LT-02 空 dataRoot 不写");
  check(tools.rememberNoTools(tmpCaps, "", "gemma2:2b", "x") === null, "LT-02 缺 provider 不写");
  const entry = tools.rememberNoTools(tmpCaps, "Ollama-Local", "gemma2:2b", "registry... does not support tools");
  check(Boolean(entry) && entry.key === "ollama-local::gemma2:2b" && entry.tools === false, "LT-02 写入条目（键归一小写）", JSON.stringify(entry));
  check(fs.existsSync(tools.capsPath(tmpCaps)), "LT-02 缓存落在 <dataRoot>/llm/model_caps.json");
  check(tools.toolsAllowedFor(tmpCaps, "ollama-local", "gemma2:2b") === false, "LT-02 命中：已知不支持工具");
  check(tools.toolsAllowedFor(tmpCaps, "ollama-local", "qwen2.5:3b") === true, "LT-02 同家别的模型不受影响");
  check(tools.toolsAllowedFor(tmpCaps, "deepseek", "gemma2:2b") === true, "LT-02 别家同名模型不受影响");
  const roundtrip = tools.loadCaps(tmpCaps);
  check(roundtrip.models["ollama-local::gemma2:2b"].tools === false && roundtrip.models["ollama-local::gemma2:2b"].note.length > 0, "LT-02 往返可读（含 note）");
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), "lt-bad-"));
  fs.mkdirSync(path.join(badDir, "llm"), { recursive: true });
  fs.writeFileSync(path.join(badDir, "llm", "model_caps.json"), "{not json");
  check(Object.keys(tools.loadCaps(badDir).models).length === 0 && tools.toolsAllowedFor(badDir, "ollama-local", "gemma2:2b") === true, "LT-02 坏 JSON → 空表（不抛、不误伤）");

  /* LT-03 wire 真链路（真实 host_ffi + 本地桩） */
  const stubPosts = [];
  const ollamaStub = await startServer((req, res, body) => {
    if (req.url === "/v1/chat/completions") {
      stubPosts.push(body || {});
      if (body && Array.isArray(body.tools) && body.tools.length) {
        sendJson(res, 400, { error: { message: "registry.ollama.ai/library/gemma2:2b does not support tools", type: "invalid_request_error" } });
        return;
      }
      sendJson(res, 200, {
        choices: [{ message: { role: "assistant", content: "本地模型纯聊天回复" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 5 },
      });
      return;
    }
    sendJson(res, 404, { error: "not found" });
  });

  const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), "lt-wire-a-"));
  const dataA = path.join(tmpA, "data");
  fs.mkdirSync(path.join(dataA, "llm"), { recursive: true });
  const baseA = "http://127.0.0.1:" + ollamaStub.port + "/v1";
  fs.writeFileSync(path.join(dataA, "llm", "providers.json"), JSON.stringify({
    version: 1,
    default_provider: "deepseek",
    providers: [
      { id: "ollama-local", label: "本机 Ollama", base_url: baseA, model: "gemma2:2b", models: ["gemma2:2b"], env_key: "BITBOT_LLM_OLLAMA_LOCAL_API_KEY" },
    ],
  }));
  fs.writeFileSync(path.join(dataA, "llm", "active.json"), JSON.stringify({ provider_id: "ollama-local", model: "gemma2:2b", base_url: baseA }));

  delete process.env.BITBOT_LLM_PROVIDER;
  delete process.env.BITBOT_LLM_BASE_URL;
  delete process.env.BITBOT_LLM_API_KEY;
  delete process.env.BITBOT_LLM_MODEL;
  delete process.env.BITBOT_CONTENT_MODERATION;
  process.env.BITBOT_LLM_STREAM = "0";
  process.env.BITBOT_LLM_FALLBACK = "0";
  process.env.BITBOT_LLM_OLLAMA_LOCAL_API_KEY = "ollama-local";

  const ffiA = createHostFfi(tmpA, { dataRoot: dataA });
  const sessionA = createProductSession(ffiA, {});
  const cfgA = ffiA.resolveLlmConfig();
  check(cfgA.provider_id === "ollama-local" && cfgA.model === "gemma2:2b" && cfgA.base_url === baseA, "LT-03 夹具：当前配置指向桩上的本机 Ollama", JSON.stringify({ p: cfgA.provider_id, m: cfgA.model, b: cfgA.base_url }));

  const r1 = await sessionA.dispatch({ op: "llm_chat", messages: [{ role: "user", content: "你好" }], tools: TOOL_SCHEMA });
  check(r1 && r1.content === "本地模型纯聊天回复" && !r1.error, "LT-03a 首跳被 400 拒后同跳降级重试，拿到本地模型正文", JSON.stringify(r1));
  check(stubPosts.length === 2, "LT-03a 一共打了两次：带 tools 一次 + 不带 tools 重试一次", String(stubPosts.length));
  check(Array.isArray(stubPosts[0] && stubPosts[0].tools) && stubPosts[0].tools.length === 1, "LT-03a 第一次请求确实带了 tools（复现原故障）");
  check(stubPosts[1] && stubPosts[1].tools === undefined, "LT-03a 重试请求不带 tools");
  check((stubPosts[1].messages || []).some((m) => m.role === "user" && String(m.content || "").includes("你好")), "LT-03a 重试保留原始用户消息");
  const capsA = tools.loadCaps(dataA);
  check(capsA.models["ollama-local::gemma2:2b"] && capsA.models["ollama-local::gemma2:2b"].tools === false, "LT-03a 缓存记下 ollama-local::gemma2:2b 不支持工具");
  check(sessionA.state.toolDegraded && sessionA.state.toolDegraded.model === "gemma2:2b", "LT-03a state.toolDegraded 如实记录", JSON.stringify(sessionA.state.toolDegraded));

  const r2 = await sessionA.dispatch({ op: "llm_chat", messages: [{ role: "user", content: "第二句" }], tools: TOOL_SCHEMA });
  check(r2 && r2.content === "本地模型纯聊天回复" && !r2.error, "LT-03b 第二跳正常拿到正文", JSON.stringify(r2));
  check(stubPosts.length === 3, "LT-03b 第二跳只打一次（不再先撞 400）", String(stubPosts.length));
  check(stubPosts[2] && stubPosts[2].tools === undefined, "LT-03b 第二跳直接不带 tools");

  /* LT-03c 支持工具的模型不被降级（带 tools → 回 tool_calls） */
  const toolPosts = [];
  const toolsStub = await startServer((req, res, body) => {
    if (req.url === "/v1/chat/completions") {
      toolPosts.push(body || {});
      if (body && Array.isArray(body.tools) && body.tools.length) {
        sendJson(res, 200, {
          choices: [{
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "call_1", type: "function", function: { name: "Read", arguments: "{\"path\":\"a.txt\"}" } }],
            },
            finish_reason: "tool_calls",
          }],
        });
        return;
      }
      sendJson(res, 200, { choices: [{ message: { role: "assistant", content: "no tools answer" }, finish_reason: "stop" }] });
      return;
    }
    sendJson(res, 404, { error: "not found" });
  });
  const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), "lt-wire-b-"));
  const dataB = path.join(tmpB, "data");
  fs.mkdirSync(path.join(dataB, "llm"), { recursive: true });
  const baseB = "http://127.0.0.1:" + toolsStub.port + "/v1";
  fs.writeFileSync(path.join(dataB, "llm", "providers.json"), JSON.stringify({
    version: 1,
    default_provider: "deepseek",
    providers: [
      { id: "stub-tools", label: "支持工具的桩", base_url: baseB, model: "tools-model", models: ["tools-model"], env_key: "BITBOT_LLM_STUB_TOOLS_API_KEY" },
    ],
  }));
  fs.writeFileSync(path.join(dataB, "llm", "active.json"), JSON.stringify({ provider_id: "stub-tools", model: "tools-model", base_url: baseB }));
  process.env.BITBOT_LLM_STUB_TOOLS_API_KEY = "stub-tools";
  const ffiB = createHostFfi(tmpB, { dataRoot: dataB });
  const sessionB = createProductSession(ffiB, {});
  const r3 = await sessionB.dispatch({ op: "llm_chat", messages: [{ role: "user", content: "读一下 a.txt" }], tools: TOOL_SCHEMA });
  check(r3 && Array.isArray(r3.calls) && r3.calls.length === 1 && r3.calls[0].name === "Read", "LT-03c 支持工具的模型：tool_calls 原样回给内核", JSON.stringify(r3));
  check(r3 && r3.calls && r3.calls[0].arguments === "{\"path\":\"a.txt\"}", "LT-03c tool_calls 参数完整", JSON.stringify(r3 && r3.calls));
  check(toolPosts.length === 1 && Array.isArray(toolPosts[0].tools) && toolPosts[0].tools.length === 1, "LT-03c 只打一次、保留 tools（没有误降级）", String(toolPosts.length));
  check(Object.keys(tools.loadCaps(dataB).models).length === 0, "LT-03c 没写任何降级缓存");

  /* LT-03d 其它失败不重试、不吞错 */
  const boomPosts = [];
  const boomStub = await startServer((req, res, body) => {
    if (req.url === "/v1/chat/completions") {
      boomPosts.push(body || {});
      sendJson(res, 500, { error: { message: "upstream boom" } });
      return;
    }
    sendJson(res, 404, { error: "not found" });
  });
  const tmpC = fs.mkdtempSync(path.join(os.tmpdir(), "lt-wire-c-"));
  const dataC = path.join(tmpC, "data");
  fs.mkdirSync(path.join(dataC, "llm"), { recursive: true });
  const baseC = "http://127.0.0.1:" + boomStub.port + "/v1";
  fs.writeFileSync(path.join(dataC, "llm", "providers.json"), JSON.stringify({
    version: 1,
    default_provider: "deepseek",
    providers: [
      { id: "stub-boom", label: "500 桩", base_url: baseC, model: "boom-model", models: ["boom-model"], env_key: "BITBOT_LLM_STUB_BOOM_API_KEY" },
    ],
  }));
  fs.writeFileSync(path.join(dataC, "llm", "active.json"), JSON.stringify({ provider_id: "stub-boom", model: "boom-model", base_url: baseC }));
  process.env.BITBOT_LLM_STUB_BOOM_API_KEY = "stub-boom";
  const ffiC = createHostFfi(tmpC, { dataRoot: dataC });
  const sessionC = createProductSession(ffiC, {});
  const r4 = await sessionC.dispatch({ op: "llm_chat", messages: [{ role: "user", content: "hi" }], tools: TOOL_SCHEMA });
  check(r4 && r4.content === "" && Boolean(r4.error), "LT-03d 500 仍按失败上报（不吞错）", JSON.stringify(r4));
  check(boomPosts.length === 1, "LT-03d 500 不触发无工具重试（只打一次）", String(boomPosts.length));
  check(Object.keys(tools.loadCaps(dataC).models).length === 0, "LT-03d 500 不写降级缓存");

  ollamaStub.server.close();
  toolsStub.server.close();
  boomStub.server.close();

  /* LT-04 能力可见：showSupportsTools + ipc probeLocal 的 no_tools + UI 静态 */
  check(localSources.showSupportsTools({ capabilities: ["completion"] }) === false, "LT-04 capabilities 只有 completion → 不支持工具");
  check(localSources.showSupportsTools({ capabilities: ["completion", "tools"] }) === true, "LT-04 capabilities 含 tools → 支持");
  check(localSources.showSupportsTools({ capabilities: ["completion"], model_info: {} }) === false, "LT-04 带其它字段仍如实判");
  check(localSources.showSupportsTools({ capabilities: [] }) === null, "LT-04 空 capabilities → null（不猜）");
  check(localSources.showSupportsTools({}) === null && localSources.showSupportsTools(null) === null, "LT-04 认不出 → null（不猜）");

  const shownModels = [];
  const ollamaApi = await startServer((req, res, body) => {
    if (req.url === "/api/tags") {
      sendJson(res, 200, { models: [{ name: "gemma2:2b" }, { name: "qwen2.5:3b" }] });
      return;
    }
    if (req.url === "/api/show") {
      const nm = String((body && body.name) || "");
      shownModels.push(nm);
      if (nm === "gemma2:2b") { sendJson(res, 200, { capabilities: ["completion"] }); return; }
      if (nm === "qwen2.5:3b") { sendJson(res, 200, { capabilities: ["completion", "tools"] }); return; }
      sendJson(res, 404, { error: "model not found" });
      return;
    }
    sendJson(res, 404, { error: "not found" });
  });
  const prevOllamaEnv = process.env.BITBOT_OLLAMA_BASE_URL;
  process.env.BITBOT_OLLAMA_BASE_URL = "http://127.0.0.1:" + ollamaApi.port + "/v1";
  const handlers = {};
  const ipcMod = require(path.join(ROOT, "hosts/desktop/ipc/llm"));
  ipcMod.register({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    ffi: {},
    app: { isPackaged: false },
    dataRoot: dataA,
    repoRoot: ROOT,
    upsertEnvLocal: () => {},
  });
  check(typeof handlers["bitbot:llm:localSources"] === "function", "LT-04 localSources IPC handler 在册");
  const probed = await handlers["bitbot:llm:localSources"](null, null);
  const ollamaItem = ((probed && probed.sources) || []).find((x) => x && x.id === "ollama");
  check(Boolean(ollamaItem), "LT-04 探到了 ollama 来源", JSON.stringify((probed && probed.sources || []).map((x) => x.id)));
  check(Array.isArray(ollamaItem && ollamaItem.no_tools) && ollamaItem.no_tools.includes("gemma2:2b"), "LT-04 gemma2:2b 被标成不支持工具（/api/show capabilities）", JSON.stringify(ollamaItem && ollamaItem.no_tools));
  check(Array.isArray(ollamaItem && ollamaItem.no_tools) && !ollamaItem.no_tools.includes("qwen2.5:3b"), "LT-04 支持工具的 qwen2.5:3b 不被误报", JSON.stringify(ollamaItem && ollamaItem.no_tools));
  check(shownModels.includes("qwen2.5:3b"), "LT-04 对缓存未覆盖的模型真的问了 /api/show（qwen2.5:3b）", JSON.stringify(shownModels));
  check(!shownModels.includes("gemma2:2b"), "LT-04 缓存已记的 gemma2:2b 不再重复问（省一次往返）", JSON.stringify(shownModels));
  const dataANoCache = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lt-cache-free-")), "data");
  fs.mkdirSync(path.join(dataANoCache, "llm"), { recursive: true });
  const prevOllamaEnv2 = process.env.BITBOT_OLLAMA_BASE_URL;
  process.env.BITBOT_OLLAMA_BASE_URL = "http://127.0.0.1:" + ollamaApi.port + "/v1";
  const handlers2 = {};
  ipcMod.register({
    ipcMain: { handle: (ch, fn) => { handlers2[ch] = fn; } },
    ffi: {},
    app: { isPackaged: false },
    dataRoot: dataANoCache,
    repoRoot: ROOT,
    upsertEnvLocal: () => {},
  });
  shownModels.length = 0;
  const probed2 = await handlers2["bitbot:llm:localSources"](null, null);
  const ollamaItem2 = ((probed2 && probed2.sources) || []).find((x) => x && x.id === "ollama");
  check(Array.isArray(ollamaItem2 && ollamaItem2.no_tools) && ollamaItem2.no_tools.includes("gemma2:2b") && !ollamaItem2.no_tools.includes("qwen2.5:3b"), "LT-04 无缓存时也靠 /api/show 当场标出 gemma2:2b", JSON.stringify(ollamaItem2 && ollamaItem2.no_tools));
  check(shownModels.includes("gemma2:2b") && shownModels.includes("qwen2.5:3b"), "LT-04 无缓存时逐个问了 /api/show", JSON.stringify(shownModels));
  if (prevOllamaEnv2 === undefined) delete process.env.BITBOT_OLLAMA_BASE_URL;
  else process.env.BITBOT_OLLAMA_BASE_URL = prevOllamaEnv2;
  if (prevOllamaEnv === undefined) delete process.env.BITBOT_OLLAMA_BASE_URL;
  else process.env.BITBOT_OLLAMA_BASE_URL = prevOllamaEnv;
  ollamaApi.server.close();

  const ipcSrc = read("hosts/desktop/ipc/llm.js");
  check(ipcSrc.includes("llmLocalTools.loadCaps") && ipcSrc.includes("llmLocalTools.isToolsDisabled") && ipcSrc.includes("llmLocalSources.showSupportsTools") && ipcSrc.includes("item.no_tools = noTools"), "LT-04 ipc probeLocal 接上 caps + /api/show");
  const mcSrc = read("hosts/desktop/features/model_center.js");
  check(mcSrc.includes("s.no_tools") && mcSrc.includes("mcLocalNoTools") && mcSrc.includes("mc-local-caps"), "LT-04 模型中心本地源行渲染「不支持工具调用」提示");
  const dict = read("hosts/desktop/i18n_dict.js");
  const keyLines = dict.split("\n").filter((ln) => /\bmcLocalNoTools\s*:/.test(ln));
  check(keyLines.length === 3, "LT-04 mcLocalNoTools 三语键齐（3 处）", String(keyLines.length));
  check(keyLines.length === 3 && !/[\u4e00-\u9fff]/.test(keyLines[2]), "LT-04 en 译文无中文", keyLines[2]);
  check(/features\/index\.js\?v=20261221c/.test(read("hosts/desktop/index.html")), "LT-04 index.html 已 bump features/index.js 版本");

  /* LT-05 接线：打包清单 + 门禁登记 */
  check(/llm_local_tools\.js/.test(read("scripts/pack-box.sh")), "LT-05 pack-box.sh 共享清单含 llm_local_tools.js");
  check(/prove_local_tool_fallback\s*:/.test(read("scripts/gate.js")), "LT-05 gate.js 已登记本门禁");

  console.log("prove_local_tool_fallback pass=" + pass + " fail=" + fail);
  if (fail) process.exit(1);
}

main().catch((err) => {
  console.error("FAIL", err && err.stack ? err.stack : err);
  process.exit(1);
});