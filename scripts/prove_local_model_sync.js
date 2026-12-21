#!/usr/bin/env node
"use strict";

/**
 * prove_local_model_sync.js — 第 265 轮：本地模型清单同步（stale 检测 + 一键同步）。
 *
 * 背景：第 264 轮接通了本地模型对话链路，但接入时记下的 models 清单是静态的——
 * Ollama 新拉一个模型 / 旧模型被删掉后，已接入的 provider 不会自动变，模型池里
 * 看不到新模型，旧模型还在池里（点进去 model not found）。
 *
 * 契约：
 *   MS-01 diffModels：added / removed / stale，去重、顺序无关、空清单不抛。
 *   MS-02 probeLocal：linked 服务对比接入清单与当前清单出 stale；
 *         a) 当前多一个 → stale，stale_added 有新模型；
 *         b) 一致 → stale false，added/removed 空；
 *         c) 当前少一个 → stale，stale_removed 有旧模型；
 *         d) 服务 down（清单为空）→ 状态 down，不挂 stale。
 *   MS-03 sync 动作：
 *         a) 一键同步：刷新 provider 的 model/models（保留 label / env_key），
 *            写回 local_links.json；再探一次 stale 消失；
 *         b) 服务无模型 → ok:false error_code no_models，不写 provider。
 *   MS-04 静态契约：ipc 接 diffModels/sync；模型中心渲染同步按钮与差异计数；
 *         三语 4 键齐、en 无中文；index.html 已 bump。
 *   MS-05 接线：gate.js 已登记本门禁。
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const localSources = require(path.join(ROOT, "hosts/shared/llm_local_sources"));

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d !== undefined && d !== "" ? " — " + String(d).slice(0, 300) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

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
  console.log("prove_local_model_sync（第 265 轮：本地模型清单同步）");

  /* MS-01 diffModels 纯函数 */
  const d1 = localSources.diffModels(["gemma2:2b"], ["gemma2:2b", "qwen2.5:3b"]);
  check(d1.stale === true && d1.added.join(",") === "qwen2.5:3b" && d1.removed.length === 0, "MS-01 当前多一个 → added/removed/stale", JSON.stringify(d1));
  const d2 = localSources.diffModels(["gemma2:2b", "llama3.2"], ["qwen2.5:3b"]);
  check(d2.stale === true && d2.added.join(",") === "qwen2.5:3b" && d2.removed.join(",") === "gemma2:2b,llama3.2", "MS-01 当前少一个 → removed 有旧模型", JSON.stringify(d2));
  const d3 = localSources.diffModels(["a", "a", "b"], ["b", "a"]);
  check(d3.stale === false && d3.added.length === 0 && d3.removed.length === 0, "MS-01 去重 + 顺序无关 → 一致", JSON.stringify(d3));
  const d4 = localSources.diffModels([], []);
  check(d4.stale === false && d4.added.length === 0 && d4.removed.length === 0, "MS-01 空清单不抛、stale false");
  const d5 = localSources.diffModels(null, undefined);
  check(d5.stale === false && Array.isArray(d5.added) && Array.isArray(d5.removed), "MS-01 非数组入参不抛");
  const d6 = localSources.diffModels(["  gemma2:2b  "], ["gemma2:2b"]);
  check(d6.stale === false, "MS-01 模型名 trim 后比较", JSON.stringify(d6));

  /* MS-02 / MS-03 真实 IPC 链路（本地 Ollama 桩 + 临时 dataRoot） */
  let liveModels = ["gemma2:2b", "qwen2.5:3b"];
  const api = await startServer((req, res, body) => {
    if (req.url === "/api/tags") {
      sendJson(res, 200, { models: liveModels.map((m) => ({ name: m })) });
      return;
    }
    if (req.url === "/api/show") {
      sendJson(res, 200, { capabilities: ["completion", "tools"] });
      return;
    }
    sendJson(res, 404, { error: "not found" });
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ms-sync-"));
  const dataRoot = path.join(tmp, "data");
  fs.mkdirSync(path.join(dataRoot, "llm"), { recursive: true });
  const base = "http://127.0.0.1:" + api.port + "/v1";
  fs.writeFileSync(path.join(dataRoot, "llm", "providers.json"), JSON.stringify({
    version: 1,
    default_provider: "deepseek",
    providers: [{
      id: "ollama-local", label: "本机 Ollama", base_url: base,
      model: "gemma2:2b", models: ["gemma2:2b"],
      env_key: "BITBOT_LLM_OLLAMA_LOCAL_API_KEY",
    }],
  }));
  fs.writeFileSync(path.join(dataRoot, "llm", "local_links.json"), JSON.stringify({
    version: 1,
    links: {
      ollama: {
        source: "ollama", provider_id: "ollama-local", linked_at: 1,
        account: "", base_url: base, model: "gemma2:2b", models: ["gemma2:2b"],
      },
    },
  }));

  const prevOllamaEnv = process.env.BITBOT_OLLAMA_BASE_URL;
  process.env.BITBOT_OLLAMA_BASE_URL = base;

  const handlers = {};
  const upsertCalls = [];
  const ipcMod = require(path.join(ROOT, "hosts/desktop/ipc/llm"));
  ipcMod.register({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    ffi: { upsertLlmProvider: (o) => { upsertCalls.push(o); return { ok: true }; } },
    app: { isPackaged: false },
    dataRoot,
    repoRoot: ROOT,
    upsertEnvLocal: () => {},
  });
  check(typeof handlers["bitbot:llm:localSources"] === "function", "MS-02 localSources IPC handler 在册");

  const ollamaItem = async () => {
    const probed = await handlers["bitbot:llm:localSources"](null, null);
    return ((probed && probed.sources) || []).find((x) => x && x.id === "ollama");
  };

  /* MS-02a 当前多一个 → stale */
  liveModels = ["gemma2:2b", "qwen2.5:3b"];
  let item = await ollamaItem();
  check(Boolean(item), "MS-02a 探到 ollama 来源", JSON.stringify(item));
  check(item.state === "linked" && item.stale === true, "MS-02a linked 且 stale", JSON.stringify({ state: item.state, stale: item.stale }));
  check(Array.isArray(item.stale_added) && item.stale_added.join(",") === "qwen2.5:3b", "MS-02a stale_added 有新模型", JSON.stringify(item.stale_added));
  check(Array.isArray(item.stale_removed) && item.stale_removed.length === 0, "MS-02a stale_removed 空", JSON.stringify(item.stale_removed));

  /* MS-02b 一致 → stale false */
  liveModels = ["gemma2:2b"];
  item = await ollamaItem();
  check(item.stale === false && item.stale_added.length === 0 && item.stale_removed.length === 0, "MS-02b 清单一致 → 不 stale", JSON.stringify(item));

  /* MS-02c 当前少一个 → stale_removed */
  liveModels = ["qwen2.5:3b"];
  item = await ollamaItem();
  check(item.stale === true && item.stale_added.join(",") === "qwen2.5:3b" && item.stale_removed.join(",") === "gemma2:2b", "MS-02c 旧模型下线 → stale_removed", JSON.stringify(item));

  /* MS-02d 服务 down → 不挂 stale */
  liveModels = [];
  item = await ollamaItem();
  check(item.state === "down" && item.stale === undefined, "MS-02d 服务 down 不报 stale", JSON.stringify({ state: item.state, stale: item.stale }));

  /* MS-03a 一键同步 */
  liveModels = ["gemma2:2b", "qwen2.5:3b"];
  const syncRes = await handlers["bitbot:llm:localSources"](null, { action: { op: "sync", source: "ollama" } });
  check(syncRes && syncRes.ok === true, "MS-03a sync 返回 ok", JSON.stringify(syncRes && syncRes.error_code));
  check(upsertCalls.length === 1, "MS-03a 只 upsert 一次", String(upsertCalls.length));
  const up = upsertCalls[0] || {};
  check(up.id === "ollama-local", "MS-03a provider id 不变", up.id);
  check(up.label === "本机 Ollama", "MS-03a 保留既有 label", up.label);
  check(up.models.join(",") === "gemma2:2b,qwen2.5:3b", "MS-03a 刷新 models 为当前清单", JSON.stringify(up.models));
  check(up.model === "gemma2:2b", "MS-03a model 取清单首项", up.model);
  const linksAfter = JSON.parse(fs.readFileSync(path.join(dataRoot, "llm", "local_links.json"), "utf8"));
  check((linksAfter.links.ollama.models || []).join(",") === "gemma2:2b,qwen2.5:3b", "MS-03a 链接记录 models 写回", JSON.stringify(linksAfter.links.ollama));
  const after = await ollamaItem();
  check(after.stale === false, "MS-03a 同步后再探 stale 消失", JSON.stringify(after));

  /* MS-03b 无模型 → 失败且不写 provider */
  liveModels = [];
  const syncFail = await handlers["bitbot:llm:localSources"](null, { action: { op: "sync", source: "ollama" } });
  check(syncFail && syncFail.ok === false && syncFail.error_code === "no_models", "MS-03b 无模型 → no_models", JSON.stringify(syncFail && syncFail.error_code));
  check(upsertCalls.length === 1, "MS-03b 失败路径不再 upsert", String(upsertCalls.length));

  api.server.close();
  if (prevOllamaEnv === undefined) delete process.env.BITBOT_OLLAMA_BASE_URL;
  else process.env.BITBOT_OLLAMA_BASE_URL = prevOllamaEnv;

  /* MS-04 静态契约 */
  const ipcSrc = read("hosts/desktop/ipc/llm.js");
  check(ipcSrc.includes("llmLocalSources.diffModels") && ipcSrc.includes('op === "sync"'), "MS-04 ipc 接上 diffModels 与 sync 动作");
  const mcSrc = read("hosts/desktop/features/model_center.js");
  ["mcLocalSync", "mcLocalSyncAdded", "mcLocalSyncRemoved", "mcLocalSyncOk", "s.stale"].forEach((k) =>
    check(mcSrc.includes(k), "MS-04 模型中心渲染同步入口与差异计数：" + k));
  const dict = read("hosts/desktop/i18n_dict.js");
  ["mcLocalSync", "mcLocalSyncAdded", "mcLocalSyncRemoved", "mcLocalSyncOk"].forEach((k) => {
    const lines = dict.split("\n").filter((ln) => new RegExp("\\b" + k + "\\s*:").test(ln));
    check(lines.length === 3, "MS-04 " + k + " 三语键齐（3 处）", String(lines.length));
    check(lines.length === 3 && !/[\u4e00-\u9fff]/.test(lines[2]), "MS-04 " + k + " en 译文无中文", lines[2]);
  });
  check(/features\/index\.js\?v=20261221h/.test(read("hosts/desktop/index.html")), "MS-04 index.html 已 bump features/index.js 版本");

  /* MS-05 接线：门禁登记 */
  check(/prove_local_model_sync\s*:/.test(read("scripts/gate.js")), "MS-05 gate.js 已登记本门禁");

  console.log("prove_local_model_sync pass=" + pass + " fail=" + fail);
  if (fail) process.exit(1);
}

main().catch((err) => {
  console.error("FAIL", err && err.stack ? err.stack : err);
  process.exit(1);
});
