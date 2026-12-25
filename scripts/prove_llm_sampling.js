#!/usr/bin/env node
"use strict";

/**
 * prove_llm_sampling.js — 模型中心采样参数保存（第 270 轮）。
 *
 * 268 轮把采样参数折叠卡迁到模型中心后，只做了静态结构与 CDP 复核；这道门补齐
 * “表单校验 → 前端 payload → Host 写 active.json → 回读配置” 的行为契约：
 *
 *   SS-01 持久化：saveLlmSampling 把 temperature / max_tokens 写入 active.json，
 *        resolveLlmConfig 能读到，不把 provider 既有字段覆盖成空。
 *   SS-02 归一化：温度钳到 [0,2]；最大 token 取整；非正数落 0；缺字段保留原值。
 *   SS-03 前端契约：表单拒绝越界温度与非整数最大 token；空温度不带温度字段；
 *        空最大 token 落 0；保存成功后用响应 active 回填草稿；Enter 可保存。
 *   SS-04 接线与文案：preload / IPC / runtime 通道都接上；采样文案三语齐全。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "..");
const { createHostFfi } = require(path.join(REPO, "hosts/shared/host_ffi.js"));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-llm-sampling-"));
let PASS = 0;
let FAIL = 0;
const ok = (id, msg) => { PASS += 1; console.log("  ✓ " + id + " " + msg); };
const bad = (id, msg) => { FAIL += 1; console.log("  ✗ " + id + " " + msg); };
const check = (id, cond, msg) => (cond ? ok(id, msg) : bad(id, msg));

function freshDir(name) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(path.join(dir, "llm"), { recursive: true });
  fs.writeFileSync(path.join(dir, "llm/providers.json"), JSON.stringify({
    version: 1,
    default_provider: "plug",
    providers: [{
      id: "plug",
      label: "Plug",
      base_url: "http://127.0.0.1:9/v1",
      model: "plug-1",
      env_key: "BITBOT_LLM_PLUG_KEY",
    }],
  }, null, 2));
  return dir;
}

function readActive(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "llm/active.json"), "utf8") || "{}");
}

/* 保存/解析会影响默认 provider 的环境变量先清掉，保证数据根是唯一来源。 */
const ENV_KEYS = ["BITBOT_LLM_PROVIDER", "BITBOT_LLM_MODEL", "BITBOT_LLM_API_KEY", "BITBOT_LLM_BASE_URL"];
const ENV_SAVE = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
for (const k of ENV_KEYS) delete process.env[k];

try {
  /* SS-01 持久化与回读 */
  {
    const dir = freshDir("ss01");
    const ffi = createHostFfi(REPO, { dataRoot: dir });
    const saved = ffi.saveLlmSampling({ temperature: 0.7, max_tokens: 2048 });
    check("SS-01", saved.ok === true && saved.active && saved.active.temperature === 0.7, "保存返回 ok 且 active 带温度 0.7");
    const active = readActive(dir);
    check("SS-01", active.temperature === 0.7 && active.max_tokens === 2048, "active.json 落盘温度 0.7 / 2048");
    const cfg = ffi.resolveLlmConfig();
    check("SS-01", cfg.temperature === 0.7 && cfg.max_tokens === 2048, "resolveLlmConfig 回读 active 采样参数");
  }

  /* SS-02 归一化与保留 */
  {
    const dir = freshDir("ss02");
    const ffi = createHostFfi(REPO, { dataRoot: dir });
    ffi.saveLlmSampling({ temperature: 3.7, max_tokens: 2048.9 });
    let cfg = ffi.resolveLlmConfig();
    check("SS-02", cfg.temperature === 2 && cfg.max_tokens === 2048, "温度钳到 2，最大 token 向下取整");

    ffi.saveLlmSampling({ temperature: -1.2, max_tokens: -5 });
    cfg = ffi.resolveLlmConfig();
    check("SS-02", cfg.temperature === 0 && cfg.max_tokens === 0, "负温度落 0，非正数最大 token 落 0");

    ffi.saveLlmSampling({ max_tokens: 4096 });
    cfg = ffi.resolveLlmConfig();
    check("SS-02", cfg.temperature === 0 && cfg.max_tokens === 4096, "只传最大 token 时保留既有温度");

    ffi.saveLlmSampling({ temperature: 0.45 });
    cfg = ffi.resolveLlmConfig();
    check("SS-02", cfg.temperature === 0.45 && cfg.max_tokens === 4096, "只传温度时保留既有最大 token");
  }

  /* SS-03 前端表单与 payload 契约（静态读取 feature 模块） */
  const MC = fs.readFileSync(path.join(REPO, "hosts/desktop/features/model_center.js"), "utf8");
  check("SS-03", /t < 0 \|\| t > 2/.test(MC), "温度校验边界 0..2");
  check("SS-03", /Number\.isInteger\(m\)/.test(MC), "最大 token 校验必须是整数");
  check("SS-03", /max_tokens: mRaw === "" \? 0 : Math\.floor\(Number\(mRaw\)\)/.test(MC), "空最大 token 落 0，否则取整");
  check("SS-03", /if \(tRaw !== ""\) payload\.temperature = Number\(tRaw\)/.test(MC), "空温度不带 temperature 字段");
  check("SS-03", /if \(a\.temperature != null\) SM\.temperature = String\(a\.temperature\)/.test(MC), "保存成功后用响应 active 回填温度");
  check("SS-03", /if \(a\.max_tokens != null\) SM\.max_tokens = Number\(a\.max_tokens\)/.test(MC), "保存成功后用响应 active 回填最大 token");
  check("SS-03", /ev\.key === "Enter"\) saveSampling\(\)/.test(MC), "采样输入框 Enter 可保存");
  check("SS-03", /SM\.temperature \|\| "0\.3"/.test(MC), "摘要温度默认 0.3");
  check("SS-03", /SM\.max_tokens > 0 \? String\(SM\.max_tokens\) : T\("mcSamplingDefault"\)/.test(MC), "摘要最大 token 空态显示默认");

  /* SS-04 接线与三语文案 */
  const PRELOAD = fs.readFileSync(path.join(REPO, "hosts/desktop/preload.js"), "utf8");
  const IPC = fs.readFileSync(path.join(REPO, "hosts/desktop/ipc/llm.js"), "utf8");
  const RUNTIME = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");
  check("SS-04", PRELOAD.includes("llmSaveSampling: (payload) => invoke(\"bitbot:llm:saveSampling\"") ||
    PRELOAD.includes("llmSaveSampling:"), "preload 暴露 llmSaveSampling");
  check("SS-04", IPC.includes("bitbot:llm:saveSampling") && IPC.includes("ffi.saveLlmSampling"), "IPC 把保存请求接到 ffi.saveLlmSampling");
  check("SS-04", RUNTIME.includes("llm.saveSampling"), "runtime_server 注册 llm.saveSampling 方法");

  const i18n = fs.readFileSync(path.join(REPO, "hosts/desktop/i18n_dict.js"), "utf8");
  const sandbox = { window: {} };
  new vm.Script(i18n).runInContext(vm.createContext(sandbox));
  const dict = sandbox.window.__bitbotI18nDict || {};
  const KEYS = [
    "mcSamplingTitle", "mcSamplingSummary", "mcSamplingDefault", "mcSamplingTemp", "mcSamplingMax",
    "mcSamplingTempHint", "mcSamplingMaxHint", "mcSamplingSave", "mcSamplingSaved",
    "mcSamplingSaveFail", "mcSamplingBadTemp", "mcSamplingBadMax",
  ];
  const missing = [];
  for (const loc of ["zh-CN", "zh-TW", "en"]) {
    for (const k of KEYS) if (!dict[loc] || !(k in dict[loc])) missing.push(`${loc}:${k}`);
  }
  check("SS-04", missing.length === 0, "采样文案三语齐全" + (missing.length ? `（${missing.join(",")}）` : ""));
  const enCjk = KEYS.filter((k) => /[一-鿿]/.test(String(dict.en && dict.en[k] || "")));
  check("SS-04", enCjk.length === 0, "英文采样文案无中文" + (enCjk.length ? `（${enCjk.join(",")}）` : ""));
} finally {
  for (const k of ENV_KEYS) { if (ENV_SAVE[k] != null) process.env[k] = ENV_SAVE[k]; else delete process.env[k]; }
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`prove_llm_sampling: PASS=${PASS} FAIL=${FAIL}`);
process.exit(FAIL === 0 ? 0 : 1);
