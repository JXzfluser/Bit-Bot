#!/usr/bin/env node
"use strict";

/**
 * prove_llm_thinking.js — 思考 / 推理热插拔（第 160 轮）。
 *
 * 目标：provider 行上的可选 `thinking` 字段能从声明 → active.json → env 三层
 * 热插拔，最终按声明的 wire 形状并入 chat completions 请求体；默认 off 时
 * 老用户请求体一个字段都不多。
 *
 * 覆盖：
 *   TT-01 内置目录 6 家 provider 都带 thinking 声明，默认 enabled:false，payload 无思考字段
 *   TT-02 五种 wire 形状（enable_thinking / reasoning_effort / reasoning / thinking / payload）
 *   TT-03 自定义 provider 行 + 自定义字段名（不改代码即热插拔）
 *   TT-04 always:true 时关闭态显式发送 off 值
 *   TT-05 upsertLlmProvider 持久化 thinking 到 providers.json；null 清除；目录回显无 key
 *   TT-06 saveLlmSampling 写 active.json：局部覆盖、显式关闭、清除覆盖回落到 provider 声明
 *   TT-07 env BITBOT_LLM_THINKING 最高优先级（0/1/effort）
 *   TT-08 不改入参、不把 api_key 带进目录；host_ffi 经独立模块接入（行数不顶基线）
 *
 * 跑法：node scripts/prove_llm_thinking.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { createHostFfi } = require(path.join(REPO, "hosts/shared/host_ffi.js"));
const thinkingMod = require(path.join(REPO, "hosts/shared/llm_thinking.js"));
const { DEFAULT_LLM_PROVIDERS } = require(path.join(REPO, "hosts/shared/llm_providers.js"));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-llm-thinking-"));
let PASS = 0;
let FAIL = 0;
const ok = (id, msg) => { PASS++; console.log("  ✓ " + id + " " + msg); };
const bad = (id, msg) => { FAIL++; console.log("  ✗ " + id + " " + msg); };
const check = (id, cond, msg) => (cond ? ok(id, msg) : bad(id, msg));
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);

function jwrite(rel, obj) {
  const p = path.isAbsolute(rel) ? rel : path.join(TMP, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}
function writeProviders(dir, providers, defaultProvider) {
  jwrite(path.join(dir, "llm/providers.json"), { version: 1, default_provider: defaultProvider || "deepseek", providers });
}
function writeActive(dir, obj) {
  jwrite(path.join(dir, "llm/active.json"), obj);
}
function freshDir(name, providers, defaultProvider) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(path.join(dir, "llm"), { recursive: true });
  if (providers) writeProviders(dir, providers, defaultProvider);
  return dir;
}
const THINK_KEYS = ["enable_thinking", "reasoning_effort", "reasoning", "thinking"];

/* 保存/恢复会影响解析的环境变量 */
const ENV_KEYS = ["BITBOT_LLM_PROVIDER", "BITBOT_LLM_THINKING", "BITBOT_LLM_API_KEY", "BITBOT_LLM_BASE_URL", "BITBOT_LLM_MODEL", "BITBOT_LLM_QWEN_API_KEY", "BITBOT_LLM_MINIMAX_API_KEY", "BITBOT_MOBILE_HOST"];
const ENV_SAVE = {};
for (const k of ENV_KEYS) ENV_SAVE[k] = process.env[k];
function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}
clearEnv();

try {
  /* TT-01 默认目录 + 默认 payload 不变 */
  {
    const ids = DEFAULT_LLM_PROVIDERS.map((p) => p.id);
    const missing = DEFAULT_LLM_PROVIDERS.filter((p) => !p.thinking || typeof p.thinking !== "object");
    check("TT-01", ids.length === 6 && missing.length === 0, `内置目录 ${ids.length} 家都带 thinking 字段（${ids.join(",")}）`);
    check("TT-01", DEFAULT_LLM_PROVIDERS.every((p) => p.thinking.enabled === false), "内置 thinking 默认 enabled:false（未打开不改请求体）");
    const dir = freshDir("tt01");
    const ffi = createHostFfi(REPO, { dataRoot: dir });
    const cfg = ffi.resolveLlmConfig();
    const payload = ffi.llmSamplingPayload(cfg);
    const leaked = THINK_KEYS.filter((k) => has(payload, k));
    check("TT-01", cfg.thinking && cfg.thinking.enabled === false && leaked.length === 0, "默认 resolveLlmConfig thinking 关闭，sampling payload 不含思考字段（" + JSON.stringify(payload) + "）");
    const cat = ffi.listLlmCatalog();
    check("TT-01", cat.providers.every((p) => p.thinking && p.thinking.enabled === false) && cat.active.thinking && cat.active.thinking.enabled === false, "listLlmCatalog 各行与 active 都回显 thinking 状态");
  }

  /* TT-02 五种 wire 形状 */
  {
    const cases = [
      ["enable_thinking", { enabled: true, mode: "enable_thinking" }, { enable_thinking: true }],
      ["reasoning_effort", { enabled: true, mode: "reasoning_effort", effort: "high" }, { reasoning_effort: "high" }],
      ["reasoning", { enabled: true, mode: "reasoning", effort: "low" }, { reasoning: { effort: "low" } }],
      ["thinking", { enabled: true, mode: "thinking", budget_tokens: 2048 }, { thinking: { type: "enabled", budget_tokens: 2048 } }],
      ["payload", { enabled: true, mode: "payload", payload: { reasoning: { max_tokens: 4096 } } }, { reasoning: { max_tokens: 4096 } }],
    ];
    for (const [name, input, want] of cases) {
      const got = thinkingMod.llmThinkingPayload(input);
      check("TT-02", JSON.stringify(got) === JSON.stringify(want), `${name} 输出 ${JSON.stringify(got)}`);
    }
    const snap = JSON.stringify({ enabled: true, mode: "thinking", budget_tokens: 100, payload: { a: 1 } });
    const inp = JSON.parse(snap);
    thinkingMod.llmThinkingPayload(inp);
    thinkingMod.normalizeLlmThinking(inp);
    check("TT-02", JSON.stringify(inp) === snap, "归一/payload 构造不修改入参对象");

    const boolCases = [
      [true, { enable_thinking: true }],
      [false, {}],
      ["off", {}],
      ["on", { enable_thinking: true }],
      [512, { enable_thinking: true }],
    ];
    let boolOk = true;
    for (const [inp, want] of boolCases) {
      if (JSON.stringify(thinkingMod.llmThinkingPayload(inp)) !== JSON.stringify(want)) boolOk = false;
    }
    check("TT-02", boolOk, "布尔/字符串/数字简写都归一（true/on→开，false/off→空，数字→budget）");
  }

  /* TT-03 自定义 provider 行热插拔（不改代码） */
  {
    const mk = (name, thinking) => {
      const dir = freshDir(name, [{
        id: "plug", label: "Plug", base_url: "http://127.0.0.1:9/v1", model: "plug-1",
        env_key: "BITBOT_LLM_PLUG_KEY", thinking,
      }], "plug");
      const ffi = createHostFfi(REPO, { dataRoot: dir });
      const cfg = ffi.resolveLlmConfig();
      return { cfg, payload: ffi.llmSamplingPayload(cfg) };
    };
    const a = mk("tt03-a", { enabled: true, mode: "enable_thinking" });
    check("TT-03", a.payload.enable_thinking === true && a.cfg.thinking.enabled === true, "providers.json 里 plug 行声明 enable_thinking 即生效");
    const b = mk("tt03-b", { enabled: true, mode: "reasoning_effort", effort: "medium" });
    check("TT-03", b.payload.reasoning_effort === "medium" && !has(b.payload, "enable_thinking"), "同一份代码换 mode 即换 wire 字段（reasoning_effort）");
    const c = mk("tt03-c", { enabled: true, mode: "enable_thinking", param: "x_thinking", always: true });
    const offC = mk("tt03-d", { enabled: false, mode: "enable_thinking", param: "x_thinking", always: true });
    check("TT-03", c.payload.x_thinking === true && offC.payload.x_thinking === false, "param 可自定义字段名（x_thinking），always:true 时关闭态显式发 false");
    const d = mk("tt03-e", { enabled: true, mode: "payload", payload: { custom_flag: 1, extra: { a: true } } });
    check("TT-03", d.payload.custom_flag === 1 && d.payload.extra && d.payload.extra.a === true, "payload 模式可塞任意 OpenAI 兼容字段（零代码适配新厂商）");
  }

  /* TT-04 always:true 的 off 语义 */
  {
    const off = (mode) => thinkingMod.llmThinkingPayload({ enabled: false, mode, always: true });
    check("TT-04", off("enable_thinking").enable_thinking === false, "always + enable_thinking 关闭发 false");
    check("TT-04", off("thinking").thinking && off("thinking").thinking.type === "disabled", "always + thinking 关闭发 {type:disabled}");
    check("TT-04", off("reasoning_effort").reasoning_effort === "none", "always + reasoning_effort 关闭发 none");
    check("TT-04", off("reasoning").reasoning && off("reasoning").reasoning.enabled === false, "always + reasoning 关闭发 {enabled:false}");
    check("TT-04", Object.keys(thinkingMod.llmThinkingPayload({ enabled: false, mode: "enable_thinking" })).length === 0, "没 always 时关闭态不加任何字段");
  }

  /* TT-05 upsertLlmProvider 持久化 */
  {
    const dir = freshDir("tt05", DEFAULT_LLM_PROVIDERS, "deepseek");
    const ffi = createHostFfi(REPO, { dataRoot: dir });
    const r = ffi.upsertLlmProvider({
      id: "plug", label: "Plug", base_url: "http://127.0.0.1:9/v1", model: "plug-1",
      thinking: { enabled: true, mode: "thinking", budget_tokens: 1024 }, activate: true,
    });
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "llm/providers.json"), "utf8"));
    const row = (onDisk.providers || []).find((p) => p.id === "plug");
    check("TT-05", r.ok && row && row.thinking && row.thinking.enabled === true && row.thinking.mode === "thinking" && row.thinking.budget_tokens === 1024, "upsertProvider 把 thinking 归一后落 providers.json");
    const activeDisk = JSON.parse(fs.readFileSync(path.join(dir, "llm/active.json"), "utf8"));
    check("TT-05", activeDisk.provider_id === "plug" && activeDisk.thinking && activeDisk.thinking.mode === "thinking", "activate 时 active.json 同步记录 thinking");
    const cfg = ffi.resolveLlmConfig();
    check("TT-05", ffi.llmSamplingPayload(cfg).thinking && ffi.llmSamplingPayload(cfg).thinking.type === "enabled", "激活后 chat sampling payload 走 thinking 模式");
    const catalog = ffi.listLlmCatalog();
    const catRow = (catalog.providers || []).find((p) => p.id === "plug");
    check("TT-05", catRow && catRow.thinking.mode === "thinking" && !has(catRow, "api_key"), "catalog 回显 thinking 且不落密钥字段");
    const raw = fs.readFileSync(path.join(dir, "llm/providers.json"), "utf8");
    check("TT-05", !/"api_key"/.test(raw), "providers.json 文本不含 api_key");

    const cleared = ffi.upsertLlmProvider({ id: "plug", label: "Plug", base_url: "http://127.0.0.1:9/v1", model: "plug-1", thinking: null });
    const row2 = ((JSON.parse(fs.readFileSync(path.join(dir, "llm/providers.json"), "utf8")).providers) || []).find((p) => p.id === "plug");
    check("TT-05", cleared.ok && row2 && !has(row2, "thinking"), "upsertProvider thinking:null 清除字段");
  }

  /* TT-06 saveLlmSampling 叠加/关闭/清除 */
  {
    const providers = [{ id: "plug", label: "Plug", base_url: "http://127.0.0.1:9/v1", model: "plug-1", env_key: "BITBOT_LLM_PLUG_KEY", thinking: { enabled: true, mode: "reasoning_effort", effort: "medium" } }];
    const dir = freshDir("tt06", providers, "plug");
    const ffi = createHostFfi(REPO, { dataRoot: dir });
    let cfg = ffi.resolveLlmConfig();
    check("TT-06", ffi.llmSamplingPayload(cfg).reasoning_effort === "medium", "基线：provider 声明 reasoning_effort=medium");
    ffi.saveLlmSampling({ thinking: { enabled: true, effort: "high" } });
    cfg = ffi.resolveLlmConfig();
    check("TT-06", ffi.llmSamplingPayload(cfg).reasoning_effort === "high" && cfg.thinking.mode === "reasoning_effort", "saveSampling 只传 effort 不丢 mode（仍 reasoning_effort=high）");
    ffi.saveLlmSampling({ thinking: false });
    cfg = ffi.resolveLlmConfig();
    check("TT-06", cfg.thinking.enabled === false && Object.keys(ffi.llmSamplingPayload(cfg)).filter((k) => k !== "temperature").length === 0, "saveSampling thinking:false 覆盖 provider 声明并关闭请求字段");
    ffi.saveLlmSampling({ thinking: null });
    cfg = ffi.resolveLlmConfig();
    check("TT-06", cfg.thinking.enabled === true && ffi.llmSamplingPayload(cfg).reasoning_effort === "medium", "saveSampling thinking:null 清除覆盖，回落 provider 声明");
    const saved = ffi.saveLlmSampling({ temperature: 0.5 });
    check("TT-06", saved.ok && ffi.resolveLlmConfig().temperature === 0.5, "既有 saveSampling temperature 行为不变");
  }

  /* TT-07 env 最高优先级 */
  {
    const providers = [{ id: "plug", label: "Plug", base_url: "http://127.0.0.1:9/v1", model: "plug-1", env_key: "BITBOT_LLM_PLUG_KEY", thinking: { enabled: true, mode: "reasoning_effort", effort: "medium" } }];
    const dir = freshDir("tt07", providers, "plug");
    const ffi = createHostFfi(REPO, { dataRoot: dir });
    process.env.BITBOT_LLM_THINKING = "0";
    let cfg = ffi.resolveLlmConfig();
    check("TT-07", cfg.thinking.enabled === false && !has(ffi.llmSamplingPayload(cfg), "reasoning_effort"), "env=0 关闭 provider 声明的思考字段");
    process.env.BITBOT_LLM_THINKING = "1";
    cfg = ffi.resolveLlmConfig();
    check("TT-07", cfg.thinking.enabled === true && ffi.llmSamplingPayload(cfg).reasoning_effort === "medium", "env=1 打开且保留 provider 声明 mode");
    process.env.BITBOT_LLM_THINKING = "low";
    cfg = ffi.resolveLlmConfig();
    check("TT-07", ffi.llmSamplingPayload(cfg).reasoning_effort === "low", "env=effort 覆盖 effort（low）");
    delete process.env.BITBOT_LLM_THINKING;
    cfg = ffi.resolveLlmConfig();
    check("TT-07", ffi.llmSamplingPayload(cfg).reasoning_effort === "medium", "删掉 env 后回落 active/provider 声明");
  }

  /* TT-08 架构接线：独立模块 + host_ffi 不顶行数 + IPC status 暴露 */
  {
    const hostSrc = fs.readFileSync(path.join(REPO, "hosts/shared/host_ffi.js"), "utf8");
    check("TT-08", /require\("\.\/llm_thinking"\)/.test(hostSrc) && /require\("\.\/llm_providers"\)/.test(hostSrc), "host_ffi 经独立 llm_thinking / llm_providers 模块接入（不在巨型文件里堆规则）");
    const archSrc = fs.readFileSync(path.join(REPO, "scripts/prove_architecture_health.js"), "utf8");
    const limitM = archSrc.match(/hostFfiLines:\s*(\d+)/);
    const ffiLimit = limitM ? Number(limitM[1]) : 29515;
    check("TT-08", hostSrc.split("\n").length <= ffiLimit, "host_ffi.js 行数仍 ≤ 架构门禁基线（" + hostSrc.split("\n").length + "/" + ffiLimit + "）");
    const ipcSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/ipc/llm.js"), "utf8");
    check("TT-08", /thinking: cfg\.thinking \|\| null/.test(ipcSrc), "ipc/llm.js status 暴露 thinking 字段");
    const calls = (hostSrc.match(/llmSamplingPayload\(cfg\)/g) || []).length;
    check("TT-08", calls >= 2, "流式/非流式两处 chat payload 都经 llmSamplingPayload 合并 thinking（" + calls + " 处）");
  }
} finally {
  for (const k of ENV_KEYS) {
    if (ENV_SAVE[k] === undefined) delete process.env[k];
    else process.env[k] = ENV_SAVE[k];
  }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}

console.log("\nprove_llm_thinking PASS=" + PASS + " FAIL=" + FAIL);
process.exit(FAIL ? 1 : 0);
