#!/usr/bin/env node
"use strict";

/**
 * prove_llm_agent_routes.js — 第 258 轮：Magpie 式「每个本机 Agent 各自选模型」契约门。
 *
 * AR-01 纯数据模块 hosts/shared/llm_agent_routes.js：
 *   - 四个 Agent 固定顺序；合法模型只有三档别名或池 key（provider::model）；
 *   - 没选过 / 坏值 / 未知 Agent → 回落 default，不继承别家选择；
 *   - saveRoutes 原子落盘（tmp 不残留）+ 读回一致；损坏文件不抛错；
 *   - setRoute / resetRoute 不改入参。
 * AR-02 buildPresets 支持每引擎各自模型：没给 models 时全回落 model（兼容旧调用），
 *   给了就各引擎片段里出现各自的模型，且密钥明文不回显（除非调用方传 key）。
 * AR-03 IPC 域：bitbot:llm:agentRoutes get/set/reset/坏参数；bitbot:llm:gateway 的
 *   agentPresets 按 routes 输出每 Agent 自己的模型，action.model 仍可整体覆盖，
 *   action.agent 只回该 Agent 的 preset；网关没起时回 gateway_not_running。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const routesMod = require("../hosts/shared/llm_agent_routes");
const presetsMod = require("../hosts/shared/llm_agent_presets");
const ipcMod = require("../hosts/desktop/ipc/llm_gateway");

let pass = 0;
let fail = 0;
const ok = (m) => { pass += 1; console.log("  ✓ " + m); };
const bad = (m, d) => { fail += 1; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-agent-routes-"));
function root(name) {
  const dir = path.join(tmpBase, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

(async () => {
  /* ================= AR-01 纯数据模块 ================= */
  {
    check(JSON.stringify(routesMod.AGENT_IDS) === JSON.stringify(["claude", "codex", "pi", "opencode"]), "AR-01 四个 Agent 固定顺序 claude/codex/pi/opencode", routesMod.AGENT_IDS);
    check(JSON.stringify(routesMod.ALIASES) === JSON.stringify(["default", "cheap", "quality"]) && routesMod.DEFAULT_MODEL === "default", "AR-01 三档别名与默认值");
    check(routesMod.normalizeAgentId("Claude") === "claude" && routesMod.normalizeAgentId(" nope ") === "", "AR-01 Agent id 归一化与未知回空");
    check(routesMod.isValidModel("default") && routesMod.isValidModel("cheap") && routesMod.isValidModel("quality"), "AR-01 三档别名合法");
    check(routesMod.isValidModel("agnes::agnes-1") && routesMod.isValidModel("qwen.qwen3::qwen-max") && routesMod.isValidModel("deepseek::deepseek-chat"), "AR-01 池 key provider::model 合法");
    check(!routesMod.isValidModel("") && !routesMod.isValidModel("cheap ") === false || routesMod.isValidModel("cheap "), "AR-01 前后空白 trim 后合法");
    check(!routesMod.isValidModel("auto") && !routesMod.isValidModel("gpt-4o") && !routesMod.isValidModel("::m1") && !routesMod.isValidModel("ag nes::m1") && !routesMod.isValidModel("agnes::m 1"), "AR-01 裸模型名 / 非池 key / 带空白一律拒绝");
    check(!routesMod.isValidModel("agnes::" + "x".repeat(140)) && !routesMod.isValidModel("a".repeat(49) + "::m1") && !routesMod.isValidModel("agnes::" + "m".repeat(122)) && !routesMod.isValidModel("a".repeat(48) + "::" + "m".repeat(130)), "AR-01 provider≤48、model≤121、总长≤160");
    check(routesMod.isValidModel("agnes::" + "m".repeat(121)) && routesMod.isValidModel("a".repeat(48) + "::m1"), "AR-01 上限内边界仍合法");

    const dr = root("module");
    const empty = routesMod.loadRoutes(dr);
    check(empty.version === routesMod.AGENT_ROUTES_VERSION && Object.keys(empty.agents).length === 0, "AR-01 没文件 → 空文档");
    const emptyModels = routesMod.modelsFor(empty);
    check(JSON.stringify(emptyModels) === JSON.stringify({ claude: "default", codex: "default", pi: "default", opencode: "default" }), "AR-01 modelsFor 永远四 key 齐全，缺省 default", JSON.stringify(emptyModels));
    check(routesMod.modelFor(empty, "nope") === "default", "AR-01 未知 Agent 的 modelFor → default");

    const s1 = routesMod.setRoute(empty, "claude", "cheap");
    check(s1.ok && s1.doc.agents.claude.model === "cheap" && Object.keys(empty.agents).length === 0, "AR-01 setRoute 返回新文档且不改入参", JSON.stringify(empty));
    const s2 = routesMod.setRoute(s1.doc, "codex", "agnes::agnes-1");
    check(s2.ok && s2.doc.agents.claude.model === "cheap" && s2.doc.agents.codex.model === "agnes::agnes-1", "AR-01 连续 set 互不覆盖");
    check(!routesMod.setRoute(s1.doc, "nope", "cheap").ok && routesMod.setRoute(s1.doc, "nope", "cheap").error_code === "unknown_agent", "AR-01 未知 Agent 设定被拒（unknown_agent）");
    check(!routesMod.setRoute(s1.doc, "claude", "gpt-4o").ok && routesMod.setRoute(s1.doc, "claude", "gpt-4o").error_code === "invalid_model", "AR-01 非法模型被拒（invalid_model）");

    const saved = routesMod.saveRoutes(dr, s2.doc);
    check(saved.updated_at > 0, "AR-01 saveRoutes 写入 updated_at");
    const file = routesMod.routesPath(dr);
    check(fs.existsSync(file) && file === path.join(dr, "llm", "agent_routes.json"), "AR-01 落盘路径 <dataRoot>/llm/agent_routes.json", file);
    const leftovers = fs.readdirSync(path.join(dr, "llm")).filter((n) => n.includes(".tmp-"));
    check(leftovers.length === 0, "AR-01 原子写后没有 tmp 残留", leftovers.join(","));
    const reloaded = routesMod.loadRoutes(dr);
    check(routesMod.modelFor(reloaded, "claude") === "cheap" && routesMod.modelFor(reloaded, "codex") === "agnes::agnes-1" && routesMod.modelFor(reloaded, "pi") === "default", "AR-01 落盘读回一致", JSON.stringify(reloaded));

    const rr = routesMod.resetRoute(reloaded, "claude");
    check(rr.ok && routesMod.modelFor(rr.doc, "claude") === "default" && routesMod.modelFor(rr.doc, "codex") === "agnes::agnes-1" && Object.keys(reloaded.agents).includes("claude"), "AR-01 resetRoute 只清该 Agent，不改入参");
    check(!routesMod.resetRoute(reloaded, "nope").ok, "AR-01 resetRoute 未知 Agent 被拒");

    fs.writeFileSync(file, "{not json");
    check(routesMod.loadRoutes(dr).agents && Object.keys(routesMod.loadRoutes(dr).agents).length === 0, "AR-01 损坏 JSON → 回落空文档不抛错");
    fs.writeFileSync(file, JSON.stringify({ agents: { claude: { model: "garbage value" }, codex: { model: "cheap" }, evil: { model: "default" } } }));
    const dirty = routesMod.loadRoutes(dr);
    check(routesMod.modelFor(dirty, "claude") === "default" && routesMod.modelFor(dirty, "codex") === "cheap" && !Object.keys(dirty.agents).includes("evil"), "AR-01 坏值回落 default、未知 Agent 被丢弃", JSON.stringify(dirty));

    const src = read("hosts/shared/llm_agent_routes.js");
    check(!/require\(["'](?:node:)?(?:http|https|net|child_process)["']\)/.test(src), "AR-01 纯数据模块不联网不起子进程");
  }

  /* ================= AR-02 buildPresets 每引擎模型 ================= */
  {
    const base = presetsMod.buildPresets({ baseUrl: "http://127.0.0.1:18789/v1", model: "default" });
    check(base.ok && base.presets.length === 4, "AR-02 兼容旧调用：只传 model 仍出 4 个 preset");
    check(base.presets.every((p) => p.snippet.includes("default")) && !base.presets.some((p) => p.snippet.includes("cheap")), "AR-02 旧调用所有引擎统一用 default");
    check(JSON.stringify(base.models) === JSON.stringify({ claude: "default", codex: "default", pi: "default", opencode: "default" }), "AR-02 返回值带 models 表");

    const per = presetsMod.buildPresets({
      baseUrl: "http://127.0.0.1:18789/v1",
      model: "default",
      models: { claude: "cheap", codex: "agnes::agnes-1", pi: "quality" },
    });
    const byId = Object.fromEntries(per.presets.map((p) => [p.id, p]));
    check(per.ok && byId.claude.snippet.includes("ANTHROPIC_MODEL=\"cheap\"") && byId.claude.snippet.includes("ANTHROPIC_SMALL_FAST_MODEL=\"cheap\""), "AR-02 claude 片段用 claude 自己选的 cheap（主模型与小快模型一致）", byId.claude && byId.claude.snippet);
    check(String(byId.codex.command).includes("agnes::agnes-1") && byId.codex.snippet.includes("agnes::agnes-1"), "AR-02 codex 片段用 codex 自己选的池 key", byId.codex && byId.codex.snippet);
    check(byId.pi.snippet.includes("quality") && byId.opencode.snippet.includes("default"), "AR-02 pi 用 quality、没给模型的 opencode 回落 default", byId.opencode && byId.opencode.snippet);
    check(JSON.stringify(per.models) === JSON.stringify({ claude: "cheap", codex: "agnes::agnes-1", pi: "quality", opencode: "default" }), "AR-02 models 回表四 key 齐", JSON.stringify(per.models));
    check(!per.presets.some((p) => p.snippet.includes("sk-") && p.snippet.includes("sk-live-secret")), "AR-02 不传 key 时不回显任何密钥");

    const withKey = presetsMod.buildPresets({ baseUrl: "http://127.0.0.1:18789/v1", models: { claude: "cheap" }, key: "sk-live-secret-123" });
    check(withKey.presets[0].snippet.includes("sk-live-secret-123") && withKey.key_included !== false, "AR-02 显式传 key 时只进片段文本（由调用方决定）");
    check(!presetsMod.buildPresets({ baseUrl: "ftp://x/y", models: { claude: "cheap" } }).ok, "AR-02 非 http(s) baseUrl 仍被拒");
  }

  /* ================= AR-03 IPC 域 ================= */
  {
    const handlers = {};
    const ipcMain = { handle(name, fn) { handlers[name] = fn; } };
    const dr = root("ipc");
    const catalog = { ok: true, active: { provider_id: "agnes", model: "agnes-1" }, providers: [
      { id: "agnes", label: "Agnes", model: "agnes-1", models: ["agnes-1"], base_url: "http://127.0.0.1:9/v1", key_env: "BITBOT_PROVE_AR_KEY" },
    ] };
    const ctx = { ipcMain, dataRoot: dr, ffi: { listLlmCatalog: () => catalog }, keys: {}, secrets: {} };
    ipcMod.register(ctx);
    check(typeof handlers["bitbot:llm:agentRoutes"] === "function" && typeof handlers["bitbot:llm:gateway"] === "function", "AR-03 IPC 域注册 bitbot:llm:agentRoutes 与 bitbot:llm:gateway");

    const get0 = await handlers["bitbot:llm:agentRoutes"](null, {});
    check(get0.ok && get0.routes.claude === "default" && get0.routes.codex === "default" && get0.routes.pi === "default" && get0.routes.opencode === "default" && !("key" in get0), "AR-03 无 action → 返回四 Agent 当前模型（全 default）", JSON.stringify(get0));

    const set1 = await handlers["bitbot:llm:agentRoutes"](null, { action: { op: "set", agent: "claude", model: "cheap" } });
    check(set1.ok && set1.routes.claude === "cheap" && routesMod.modelFor(routesMod.loadRoutes(dr), "claude") === "cheap", "AR-03 set claude=cheap 成功并落盘", JSON.stringify(set1));
    const set2 = await handlers["bitbot:llm:agentRoutes"](null, { action: { op: "set", agent: "codex", model: "agnes::agnes-1" } });
    check(set2.ok && set2.routes.codex === "agnes::agnes-1" && set2.agents && set2.agents.codex && set2.agents.codex.model === "agnes::agnes-1", "AR-03 set codex=池 key 成功", JSON.stringify(set2));
    const badAgent = await handlers["bitbot:llm:agentRoutes"](null, { action: { op: "set", agent: "vim", model: "cheap" } });
    check(!badAgent.ok && badAgent.error_code === "unknown_agent" && badAgent.routes.claude === "cheap", "AR-03 未知 Agent 被拒且现状不变", JSON.stringify(badAgent));
    const badModel = await handlers["bitbot:llm:agentRoutes"](null, { action: { op: "set", agent: "claude", model: "rm -rf /" } });
    check(!badModel.ok && badModel.error_code === "invalid_model" && badModel.routes.claude === "cheap", "AR-03 非法模型被拒且现状不变", JSON.stringify(badModel));
    const unknownOp = await handlers["bitbot:llm:agentRoutes"](null, { action: { op: "nuke" } });
    check(!unknownOp.ok && unknownOp.error_code === "unknown_action", "AR-03 未知 op 被拒");
    const reset = await handlers["bitbot:llm:agentRoutes"](null, { action: { op: "reset", agent: "claude" } });
    check(reset.ok && reset.routes.claude === "default" && reset.routes.codex === "agnes::agnes-1", "AR-03 reset claude 回 default，别家不动", JSON.stringify(reset));

    const notRunning = await handlers["bitbot:llm:gateway"](null, { action: { op: "agentPresets" } });
    check(!notRunning.ok && notRunning.error_code === "gateway_not_running", "AR-03 网关没起时 agentPresets 回 gateway_not_running", JSON.stringify(notRunning));

    const started = await handlers["bitbot:llm:gateway"](null, { action: { op: "start" } });
    check(started && started.running === true && /^http:\/\/127\.0\.0\.1:/.test(started.url || ""), "AR-03 网关能在回环临时端口起来", JSON.stringify({ running: started && started.running, url: started && started.url }));

    const presets = await handlers["bitbot:llm:gateway"](null, { action: { op: "agentPresets" } });
    const byId = Object.fromEntries(((presets && presets.presets) || []).map((p) => [p.id, p]));
    check(presets.ok && presets.presets.length === 4, "AR-03 agentPresets 回四个引擎片段", JSON.stringify(presets && presets.error));
    check(presets.routes && presets.routes.claude === "default" && presets.routes.codex === "agnes::agnes-1" && presets.routes.pi === "default", "AR-03 agentPresets 附 routes 与落盘一致", JSON.stringify(presets.routes));
    check(byId.claude && byId.claude.snippet.includes("ANTHROPIC_MODEL=\"default\"") && byId.codex && byId.codex.snippet.includes("agnes::agnes-1"), "AR-03 各引擎片段模型来自各自 routes（claude default / codex 池 key）", JSON.stringify({ c: byId.claude && byId.claude.snippet.slice(0, 140), x: byId.codex && byId.codex.snippet.slice(0, 160) }));
    check(!JSON.stringify(presets).includes("sk-"), "AR-03 agentPresets 回包不带任何明文密钥");

    const onlyO = await handlers["bitbot:llm:gateway"](null, { action: { op: "agentPresets", agent: "opencode" } });
    check(onlyO.ok && onlyO.presets.length === 1 && onlyO.presets[0].id === "opencode", "AR-03 action.agent 只回该 Agent 的片段", JSON.stringify((onlyO.presets || []).map((p) => p.id)));

    const override = await handlers["bitbot:llm:gateway"](null, { action: { op: "agentPresets", model: "quality" } });
    check(override.ok && override.presets.every((p) => p.snippet.includes("quality")) && !override.presets.some((p) => p.snippet.includes("agnes::agnes-1")), "AR-03 action.model 仍能整体覆盖所有 Agent（兼容老调用方）");

    // 再 set 一次，确认 agentPresets 实时跟着 routes.json 走
    await handlers["bitbot:llm:agentRoutes"](null, { action: { op: "set", agent: "pi", model: "cheap" } });
    const presets2 = await handlers["bitbot:llm:gateway"](null, { action: { op: "agentPresets" } });
    const pi2 = presets2.presets.find((p) => p.id === "pi");
    check(pi2 && pi2.snippet.includes("cheap"), "AR-03 改完 pi=cheap 后再取 agentPresets，pi 片段立即跟着变", pi2 && pi2.snippet);

    await handlers["bitbot:llm:gateway"](null, { action: { op: "stop" } });
  }

  /* 接线静态检查 */
  {
    const preload = read("hosts/desktop/preload.js");
    check(/llmAgentRoutes\s*:\s*\(/.test(preload) && preload.includes("bitbot:llm:agentRoutes"), "AR-03 preload 暴露 llmAgentRoutes 桥到 bitbot:llm:agentRoutes");
    const mc = read("hosts/desktop/features/model_center.js");
    check(mc.includes("llmAgentRoutes") && mc.includes("agentPresets") && /mc-agent-model/.test(mc), "AR-03 模型中心接入 Agent 模型下拉与 agentRoutes 通道");
    const dict = read("hosts/desktop/i18n_dict.js");
    for (const k of ["mcTabModels", "mcTabProviders", "mcTabRouting", "mcTabGateway", "mcTabUsage", "mcChangeModel", "mcPickerTitle", "mcAgentModelDefault", "mcAgentModelCheap", "mcAgentModelQuality", "mcAgentModelPoolGroup", "mcAgentModelAria", "mcAgentRouteLine", "mcAgentNotInstalled", "mcAgentModelSaved", "mcAgentModelFail", "mcAgentSnippetShow", "mcAgentSnippetHide", "mcGwCount"]) {
      const n = dict.split(k + ":").length - 1;
      check(n >= 3, "AR-03 三语键 " + k + " 三处就位", n);
    }
    check(!dict.includes("mcTabShare"), "AR-03 旧 mcTabShare 键已清掉");
  }

  fs.rmSync(tmpBase, { recursive: true, force: true });
  console.log("prove_llm_agent_routes: " + pass + " pass, " + fail + " fail");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("prove_llm_agent_routes crashed:", e && e.stack || e); process.exit(1); });