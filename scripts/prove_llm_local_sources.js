#!/usr/bin/env node
"use strict";

/**
 * prove_llm_local_sources.js — 第 220 轮：本机账号 / 本机模型「授权接入」（Magpie 式）。
 *
 * 契约：
 *   L-01 来源目录：workbuddy / doubao / qwen / iflow / ollama / magpie 六个，provider_id / env_key 齐。
 *   L-02 WorkBuddy 加密信封（$wbEncrypted）→ encrypted，不泄原 uin（只留掩码）。
 *   L-03 iFlow 明文 apiKey + baseUrl → available，base_url 归一 /v1，带默认模型。
 *   L-04 千问：无 ~/.qwen → not_found；有明文 apiKey+baseUrl → available。
 *   L-05 豆包：应用沙箱有 Cookies → sandboxed；没有 → not_found。
 *   L-06 buildProvider：凭证型出 provider 行（env_key/model）；服务型要模型清单，缺模型 ok:false；未知来源 ok:false。
 *   L-07 local_links.json：原子写可往返、坏 JSON 回空、未知来源被丢弃；接入后 state=linked，凭据消失 → not_logged_in。
 *   L-08 本机服务：Ollama /api/tags 与 OpenAI /v1/models 归一；垃圾回包 → []；地址默认值。
 *   L-09 接线：ipc handler（link/unlink/probe）、preload 通道与方法、runtime_server 在册、parity 账本、UI 段与三语键、CSS token-only。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const mod = require("../hosts/shared/llm_local_sources");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "llm-local-"));
const mkHome = (name) => { const h = path.join(tmp, name); fs.mkdirSync(h, { recursive: true }); return h; };
const writeJson = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj)); };

/* L-01 来源目录 */
const ids = mod.SOURCES.map((s) => s.id);
["workbuddy", "doubao", "qwen", "iflow", "ollama", "magpie"].forEach((id) => {
  const s = mod.sourceById(id);
  check(Boolean(s && s.provider_id && s.env_key), "L-01 来源 " + id + " 有 provider_id / env_key");
});
check(mod.sourceById("nope") === null, "L-01 未知来源 → null");

/* L-02 WorkBuddy 加密信封 */
const h2 = mkHome("h2");
writeJson(path.join(h2, ".workbuddy/auth/workbuddy-desktop.info"), {
  account: { uin: "330106080774", lastLogin: true },
  auth: { accessToken: { $wbEncrypted: 1, envelope: "abc" }, domain: "www.codebuddy.cn" },
});
let p = mod.probeCredential("workbuddy", { home: h2 });
check(p.state === "encrypted", "L-02 WorkBuddy 加密信封 → encrypted", p.state);
check(p.account === "****0774" && !String(p.account).includes("330106080774"), "L-02 账号只回掩码，不泄原 uin", p.account);
const h2b = mkHome("h2b");
writeJson(path.join(h2b, ".workbuddy/auth/workbuddy-desktop.info"), {
  account: { uin: "12345678" },
  auth: { accessToken: "tok-plain" },
});
p = mod.probeCredential("workbuddy", { home: h2b });
check(p.state === "encrypted", "L-02 明文但无公开兼容端点也不冒充 available", p.state);

/* L-03 iFlow */
const h3 = mkHome("h3");
writeJson(path.join(h3, ".iflow/settings.json"), {
  selectedAuthType: "oauth-iflow", apiKey: "sk-iflow-demo", baseUrl: "https://apis.iflow.cn/v1/", modelName: "glm-4.7",
});
p = mod.probeCredential("iflow", { home: h3 });
check(p.state === "available", "L-03 iFlow 明文 key → available", p.state);
check(p.base_url === "https://apis.iflow.cn/v1", "L-03 base_url 归一为 /v1（去尾斜杠）", p.base_url);
check(p.model === "glm-4.7" && p.api_key === "sk-iflow-demo", "L-03 带默认模型与 key（只在内存里）");
const h3b = mkHome("h3b");
writeJson(path.join(h3b, ".iflow/settings.json"), { selectedAuthType: "oauth-iflow" });
check(mod.probeCredential("iflow", { home: h3b }).state === "not_logged_in", "L-03 iFlow 无 key → not_logged_in");
check(mod.probeCredential("iflow", { home: mkHome("h3c") }).state === "not_found", "L-03 没有 ~/.iflow → not_found");

/* L-04 千问 */
check(mod.probeCredential("qwen", { home: mkHome("h4") }).state === "not_found", "L-04 无 ~/.qwen → not_found");
const h4b = mkHome("h4b");
writeJson(path.join(h4b, ".qwen/settings.json"), { apiKey: "sk-q", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", modelName: "qwen3-max" });
p = mod.probeCredential("qwen", { home: h4b });
check(p.state === "available" && p.model === "qwen3-max", "L-04 ~/.qwen 明文 key → available", JSON.stringify(p));

/* L-05 豆包 */
const h5 = mkHome("h5");
check(mod.probeCredential("doubao", { home: h5 }).state === "not_found", "L-05 无豆包沙箱 → not_found");
const cookiePath = path.join(h5, "Library/Application Support/Doubao/Default/Cookies");
fs.mkdirSync(path.dirname(cookiePath), { recursive: true });
fs.writeFileSync(cookiePath, "sqlite");
check(mod.probeCredential("doubao", { home: h5 }).state === "sandboxed", "L-05 豆包沙箱有 Cookies → sandboxed（不读内容）");

/* L-06 buildProvider */
const bp = mod.buildProvider("iflow", { base_url: "https://apis.iflow.cn/v1", api_key: "sk", model: "glm-4.7" }, { label: "iFlow 心流" });
check(bp.ok && bp.provider.id === "iflow-local" && bp.provider.label === "iFlow 心流" && bp.provider.env_key === "BITBOT_LLM_IFLOW_LOCAL_API_KEY", "L-06 iflow → provider 行（id/label/env_key）", JSON.stringify(bp));
check(bp.ok && bp.provider.models[0] === "glm-4.7" && bp.provider.api_key === "sk", "L-06 provider 行带默认模型与 key");
const bpNo = mod.buildProvider("iflow", { state: "not_logged_in" }, {});
check(!bpNo.ok && bpNo.error_code === "no_credential", "L-06 无凭据 → ok:false no_credential", JSON.stringify(bpNo));
const bo = mod.buildProvider("ollama", { base_url: "http://127.0.0.1:11434/v1" }, { models: ["gemma2:2b"], label: "Ollama" });
check(bo.ok && bo.provider.id === "ollama-local" && bo.provider.models[0] === "gemma2:2b" && bo.provider.api_key, "L-06 ollama → provider 行（带模型清单）", JSON.stringify(bo));
const bo2 = mod.buildProvider("ollama", { base_url: "http://127.0.0.1:11434/v1" }, { models: [] });
check(!bo2.ok && bo2.error_code === "no_models", "L-06 服务型无模型 → ok:false no_models");
check(!mod.buildProvider("nope", {}, {}).ok, "L-06 未知来源 → ok:false");

/* L-07 链接记录 */
const dataRoot = path.join(tmp, "data");
const links = mod.emptyLinks();
links.links.iflow = { source: "iflow", provider_id: "iflow-local", linked_at: 1, account: "", base_url: "https://apis.iflow.cn/v1", model: "glm-4.7", models: ["glm-4.7"] };
links.links.bogus = { source: "bogus", provider_id: "x" };
mod.saveLinks(dataRoot, links);
const back = mod.loadLinks(dataRoot);
check(back.links.iflow && back.links.iflow.provider_id === "iflow-local", "L-07 链接记录落盘往返");
check(!back.links.bogus, "L-07 未知来源被丢弃");
check(fs.readdirSync(path.join(dataRoot, "llm")).every((f) => !/\.tmp-/.test(f)), "L-07 原子写不残留 .tmp 文件");
fs.writeFileSync(mod.linksPath(dataRoot), "{not json");
check(Object.keys(mod.loadLinks(dataRoot).links).length === 0, "L-07 坏 JSON → 空记录");
mod.saveLinks(dataRoot, links);
const all = mod.probeAll({ home: h3, env: {}, dataRoot: dataRoot });
const iflowItem = all.find((x) => x.id === "iflow");
check(iflowItem.state === "linked", "L-07 有链接记录且凭据在 → state=linked", iflowItem.state);
const allGone = mod.probeAll({ home: mkHome("h7"), env: {}, dataRoot: dataRoot });
check(allGone.find((x) => x.id === "iflow").state === "not_logged_in", "L-07 链接在但本机凭据没了 → not_logged_in（不冒充已接入）");
check(all.find((x) => x.id === "ollama").kind === "service" && all.find((x) => x.id === "ollama").state === "checking", "L-07 服务型来源留给 IPC 异步探活");

/* L-08 本机服务归一 */
const u1 = mod.serviceProbeUrl("ollama", {});
check(u1.url === "http://127.0.0.1:11434/api/tags" && u1.base_url === "http://127.0.0.1:11434/v1", "L-08 Ollama 默认探活地址", JSON.stringify(u1));
const u2 = mod.serviceProbeUrl("magpie", {});
check(u2.url === "http://127.0.0.1:3425/v1/models", "L-08 Magpie 默认探活地址", u2.url);
check(mod.serviceProbeUrl("iflow", {}) === null, "L-08 非服务型 → null");
check(JSON.stringify(mod.parseServiceModels("ollama", { models: [{ name: "gemma2:2b" }, { model: "qwen3:8b" }] })) === JSON.stringify(["gemma2:2b", "qwen3:8b"]), "L-08 Ollama /api/tags 归一");
check(JSON.stringify(mod.parseServiceModels("magpie", { data: [{ id: "a/b" }] })) === JSON.stringify(["a/b"]), "L-08 OpenAI /v1/models 归一");
check(mod.parseServiceModels("ollama", null).length === 0 && mod.parseServiceModels("magpie", {}).length === 0, "L-08 坏回包 → [] 不编");

/* L-09 接线（静态契约） */
const ipc = read("hosts/desktop/ipc/llm.js");
check(ipc.includes('ipcMain.handle("bitbot:llm:localSources"'), "L-09 IPC 通道在册");
check(/op === "link"/.test(ipc) && /op === "unlink"/.test(ipc), "L-09 link / unlink 两个动作");
check(ipc.includes("llmLocalSources.probeAll") && ipc.includes("upsertLlmProvider") && ipc.includes("upsertEnvLocal"), "L-09 接入走 provider + .env.local，不另起路由");
check(ipc.includes("llmLocalSources.probeCredential(id, localCtx())"), "L-09 接入时在主进程现读明文 key（探测列表不回传 key）");
const preload = read("hosts/desktop/preload.js");
check(preload.includes('"bitbot:llm:localSources": "llm.localSources"') && preload.includes("llmLocalSources:"), "L-09 preload 通道与方法在册");
check(read("hosts/shared/runtime_server.js").includes('methods.set("llm.localSources"'), "L-09 runtime_server 占位在册（如实回 desktop_local_sources_only）");
check(read("scripts/prove_runtime_parity.js").includes("llmLocalSources:"), "L-09 parity 账本归壳说明在册");
const mc = read("hosts/desktop/features/model_center.js");
["buildLocalSources", "loadLocalSources", "mutateLocal", "localRow", "mcLocalTitle", "llmLocalSources", "mc-btn-primary mc-local-act", "mc-btn-quiet mc-local-act"].forEach((n) => {
  check(mc.includes(n), "L-09 模型中心包含 " + n);
});
const mcCss = read("hosts/desktop/features/model_center.css");
check(mcCss.includes(".mc-local-row") && mcCss.includes(".mc-local-ic") && mcCss.includes(".mc-local-act"), "L-09 模型中心 CSS 有本机接入段");
const cssNoC = mcCss.replace(/\/\*[\s\S]*?\*\//g, "");
check((cssNoC.match(/#[0-9a-fA-F]{3,8}\b/g) || []).length === 0, "L-09 model_center.css 无裸 hex");
check(!/transition\s*:\s*all/.test(cssNoC), "L-09 model_center.css 无 transition: all");
const dict = read("hosts/desktop/i18n_dict.js");
["mcLocalTitle", "mcLocalLink", "mcLocalUnlink", "mcLocalNameWorkbuddy", "mcLocalNameDoubao", "mcLocalNameQwen", "mcLocalNameIflow", "mcLocalNameOllama", "mcLocalNameMagpie", "mcLocalHintWorkbuddy", "mcLocalStateAvailable", "mcLocalStateLinked", "mcLocalStateEncrypted", "mcLocalStateSandboxed", "mcLocalLinkedOk"].forEach((k) => {
  const n = (dict.match(new RegExp("\\b" + k + ":", "g")) || []).length;
  check(n >= 3, "L-09 三语键 " + k + "（3 处）", n);
});
check(/model_center\.css\?v=20261220[b-z]/.test(read("hosts/desktop/index.html")), "L-09 index.html 已 bump model_center.css 版本");

/* L-10 动态 provider 环境键放行（.env.local 白名单按命名空间，无关键仍拒） */
const envLocal = require("../hosts/shared/env_local");
check(envLocal.isAllowedSecretKey("BITBOT_LLM_IFLOW_LOCAL_API_KEY") && envLocal.isAllowedSecretKey("BITBOT_LLM_OLLAMA_LOCAL_API_KEY"), "L-10 自定义/本机 provider 的 env_key 放行");
check(!envLocal.isAllowedSecretKey("BITBOT_NOT_A_KEY") && !envLocal.isAllowedSecretKey("BITBOT_EVIL"), "L-10 白名单外的键仍拒");
const envFile = path.join(tmp, "env.local");
const store = envLocal.createEnvLocalStore({ file: envFile, allowedKeys: envLocal.ALLOWED_SECRET_KEYS, parse: (f) => {
  const o = {}; if (!fs.existsSync(f)) return o;
  for (const l of fs.readFileSync(f, "utf8").split(/\r?\n/)) { const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(l); if (m) o[m[1]] = m[2]; }
  return o;
} });
const w1 = store.upsert({ BITBOT_LLM_IFLOW_LOCAL_API_KEY: "sk-local-demo" });
check(w1.ok && fs.readFileSync(envFile, "utf8").includes("BITBOT_LLM_IFLOW_LOCAL_API_KEY=sk-local-demo"), "L-10 本机接入的 key 能落 .env.local", JSON.stringify(w1));
const w2 = store.upsert({ BITBOT_NOT_A_KEY: "1" });
check(!w2.ok && /key not allowed/.test(w2.error || ""), "L-10 无关键仍被拒");
const w3 = store.upsert({ BITBOT_LLM_IFLOW_LOCAL_API_KEY: "" });
check(w3.ok && !fs.readFileSync(envFile, "utf8").includes("IFLOW_LOCAL"), "L-10 断开时清掉本机接入 key");
delete process.env.BITBOT_LLM_IFLOW_LOCAL_API_KEY;

console.log(`\nprove_llm_local_sources: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);