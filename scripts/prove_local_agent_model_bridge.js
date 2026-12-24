#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_model_bridge.js — 外援 Bot「跟随项目模型」桥门禁（Phase 1 切片 D）。
 *
 * MB-01 模型名归一：池 key `provider::model` → 网关别名 `provider/model`。
 * MB-02 纯配置：Claude（Anthropic env + --settings）与 Codex（Responses provider -c）各自正确。
 * MB-03 follow 模式不碰网关、不注入环境。
 * MB-04 真回环：临时网关启动 → 临时 key 可用于 /v1/models → cleanup 后 key 吊销、临时目录清理。
 * MB-05 路由读取：agent_routes.json 里给 claude 选的模型被带入 ANTHROPIC_MODEL。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const llmGateway = require("../hosts/shared/llm_gateway");
const llmAgentRoutes = require("../hosts/shared/llm_agent_routes");
const bridge = require("../hosts/shared/local_agent/model_bridge");
const claudeAdapter = require("../hosts/shared/local_agent/adapters/claude");
const codexAdapter = require("../hosts/shared/local_agent/adapters/codex");
const piAdapter = require("../hosts/shared/local_agent/adapters/pi");
const opencodeAdapter = require("../hosts/shared/local_agent/adapters/opencode");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function httpGetJson(url, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: headers || {} }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(body); } catch (_) {}
        resolve({ status: res.statusCode, json, body });
      });
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("timeout")));
  });
}

(async () => {
  /* MB-01 */
  check(bridge.gatewayModelSpec("deepseek::deepseek-chat") === "deepseek/deepseek-chat", "MB-01 池 key 归一成网关别名", bridge.gatewayModelSpec("deepseek::deepseek-chat"));
  check(bridge.gatewayModelSpec("") === "default", "MB-01 空模型回落 default");

  /* MB-02 */
  {
    const c = bridge.buildEnvConfig({ engine: "claude", origin: "http://127.0.0.1:9", baseUrl: "http://127.0.0.1:9/v1", key: "k", model: "default", settingsFile: "/tmp/s.json", configDir: "/tmp/d" });
    check(c.ok && c.env.ANTHROPIC_BASE_URL === "http://127.0.0.1:9" && c.env.ANTHROPIC_AUTH_TOKEN === "k", "MB-02 Claude env", JSON.stringify(c));
    check(c.extraArgs.includes("--settings") && c.env.CLAUDE_CONFIG_DIR === "/tmp/d", "MB-02 Claude settings + 隔离配置目录", JSON.stringify(c.extraArgs));
    const x = bridge.buildEnvConfig({ engine: "codex", origin: "http://127.0.0.1:9", baseUrl: "http://127.0.0.1:9/v1", key: "k2", model: "cheap" });
    check(x.ok && x.env.BITBOT_GATEWAY_KEY === "k2", "MB-02 Codex env", JSON.stringify(x));
    check(x.extraArgs.includes("model_provider=bitbot") && x.extraArgs.some((a) => a.includes("http://127.0.0.1:9/v1")) && x.extraArgs.includes("-m"), "MB-02 Codex provider -c 参数", JSON.stringify(x.extraArgs));
    const u = bridge.buildEnvConfig({ engine: "workbuddy", origin: "", baseUrl: "", key: "", model: "" });
    check(u.ok === false && u.error === "engine_unsupported", "MB-02 未支持引擎明确报错", JSON.stringify(u));
    const p = bridge.buildEnvConfig({ engine: "pi", origin: "http://127.0.0.1:9", baseUrl: "http://127.0.0.1:9/v1", key: "kp", model: "cheap", configDir: "/tmp/pi-dir" });
    check(p.ok && p.env.BITBOT_GATEWAY_KEY === "kp" && p.env.PI_CODING_AGENT_DIR === "/tmp/pi-dir" && p.env.PI_OFFLINE === "1", "MB-02 Pi 隔离配置 env", JSON.stringify(p));
    check(p.extraArgs.join(" ") === "--provider bitbot --model cheap", "MB-02 Pi provider/model 参数", JSON.stringify(p.extraArgs));
    const pArgs = piAdapter.buildArgs({ permission: "workspace", modelSource: "model", model: "m1" }, p.extraArgs);
    check(pArgs.filter((a) => a === "--model").length === 1 && pArgs.includes("bitbot"), "MB-02 Pi 桥接时不重复传模型", pArgs.join(" "));
    const oc = bridge.buildEnvConfig({ engine: "opencode", origin: "http://127.0.0.1:9", baseUrl: "http://127.0.0.1:9/v1", key: "ko", model: "deepseek/deepseek-chat", configDir: "/tmp/oc-dir" });
    check(oc.ok && oc.env.BITBOT_GATEWAY_KEY === "ko" && oc.env.OPENCODE_CONFIG === "/tmp/oc-dir/opencode.json" && oc.env.XDG_CONFIG_HOME === "/tmp/oc-dir/config", "MB-02 OpenCode 隔离配置 env", JSON.stringify(oc));
    check(oc.extraArgs.join(" ") === "-m bitbot/deepseek/deepseek-chat", "MB-02 OpenCode provider/model 参数", JSON.stringify(oc.extraArgs));
    const ocArgs = opencodeAdapter.buildArgs({ permission: "workspace", modelSource: "model", model: "m1" }, "hi", oc.extraArgs);
    check(ocArgs.filter((a) => a === "-m").length === 1 && ocArgs.includes("bitbot/deepseek/deepseek-chat"), "MB-02 OpenCode 桥接时不重复传模型", ocArgs.join(" "));
    const cArgs = claudeAdapter.buildArgs({ permission: "workspace", modelSource: "model", model: "m1" }, ["--settings", "/tmp/s.json"]);
    check(cArgs.includes("--settings") && !cArgs.includes("--model"), "MB-02 Claude 桥接时不重复传 --model", cArgs.join(" "));
    const xArgs = codexAdapter.buildArgs({ permission: "workspace", modelSource: "model", model: "m1" }, "/tmp", ["-m", "m1"]);
    check(xArgs.filter((a) => a === "-m").length === 1 && !xArgs.includes("--model"), "MB-02 Codex 桥接时不重复传模型", xArgs.join(" "));
  }

  /* MB-03 */
  {
    const r = await bridge.prepare({ spec: { engine: "claude", modelSource: "follow" } });
    check(r.ok && r.active === false && r.extraArgs.length === 0, "MB-03 follow 模式不注入", JSON.stringify(r));
  }

  /* MB-04 / MB-05 */
  {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-bridge-"));
    const doc = llmAgentRoutes.setRoute(llmAgentRoutes.emptyDoc(), "claude", "deepseek::deepseek-chat");
    llmAgentRoutes.saveRoutes(dataRoot, doc.doc);
    const gw = llmGateway.createGateway({
      dataRoot,
      catalog: () => ({ ok: true, version: 1, providers: [], active: {} }),
      authFor: () => ({ api_key: "", base_url: "" }),
      sourceOf: () => "catalog",
    });
    llmGateway.setSharedGateway(gw);
    let routeDoc = llmAgentRoutes.loadRoutes(dataRoot);
    for (const eng of ["pi", "opencode"]) routeDoc = llmAgentRoutes.setRoute(routeDoc, eng, "deepseek::deepseek-chat").doc;
    llmAgentRoutes.saveRoutes(dataRoot, routeDoc);
    const r = await bridge.prepare({ spec: { engine: "claude", modelSource: "project" }, dataRoot:
      dataRoot, env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: "should-be-dropped" } });
    check(r.ok && r.active === true, "MB-04 项目模型桥准备成功", JSON.stringify({ ok: r.ok, error: r.error, message: r.message }));
    check(r.model === "deepseek/deepseek-chat", "MB-05 agent_routes 选择带入模型", r.model);
    check(r.env && r.env.ANTHROPIC_MODEL === "deepseek/deepseek-chat", "MB-05 Claude env 使用所选模型", r.env && r.env.ANTHROPIC_MODEL);
    check(r.env && !Object.prototype.hasOwnProperty.call(r.env, "ANTHROPIC_API_KEY"), "MB-04 清掉用户 ANTHROPIC_API_KEY，避免抢优先级");
    const settingsFile = r.extraArgs[r.extraArgs.indexOf("--settings") + 1];
    check(settingsFile && fs.existsSync(settingsFile), "MB-04 临时 settings 已生成", settingsFile);
    const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    check(settings.env.ANTHROPIC_BASE_URL === r.env.ANTHROPIC_BASE_URL && settings.env.ANTHROPIC_AUTH_TOKEN === r.env.ANTHROPIC_AUTH_TOKEN, "MB-04 settings 与 env 一致");
    const st = gw.status();
    check(st.running && st.bind === "127.0.0.1", "MB-04 网关只绑回环", JSON.stringify({ running: st.running, bind: st.bind, port: st.port }));
    const good = await httpGetJson(st.url + "/models", { "x-api-key": r.env.ANTHROPIC_AUTH_TOKEN });
    check(good.status === 200, "MB-04 临时 key 可访问 /v1/models", good.status + " " + good.body.slice(0, 120));
    r.cleanup();
    check(!fs.existsSync(settingsFile) && !fs.existsSync(path.dirname(settingsFile)), "MB-04 cleanup 清理临时配置目录");
    const revoked = await httpGetJson(st.url + "/models", { "x-api-key": r.env.ANTHROPIC_AUTH_TOKEN });
    check(revoked.status === 401, "MB-04 cleanup 后临时 key 立即失效", revoked.status);

    const rp = await bridge.prepare({ spec: { engine: "pi", modelSource: "project" }, dataRoot, env: { PATH: process.env.PATH } });
    check(rp.ok && rp.active && rp.model === "deepseek/deepseek-chat", "MB-06 Pi 项目模型桥准备成功", JSON.stringify({ ok: rp.ok, error: rp.error, model: rp.model }));
    const piDir = rp.env && rp.env.PI_CODING_AGENT_DIR;
    const piModels = piDir && JSON.parse(fs.readFileSync(path.join(piDir, "models.json"), "utf8"));
    check(Boolean(piModels && piModels.providers && piModels.providers.bitbot), "MB-06 Pi models.json 已生成");
    check(piModels.providers.bitbot.baseUrl === rp.baseUrl && piModels.providers.bitbot.models[0].id === rp.model, "MB-06 Pi models.json 指向回环与所选模型", JSON.stringify(piModels.providers.bitbot));
    check(rp.extraArgs.join(" ") === "--provider bitbot --model deepseek/deepseek-chat", "MB-06 Pi 桥接参数", JSON.stringify(rp.extraArgs));
    rp.cleanup();
    check(!fs.existsSync(piDir), "MB-06 Pi cleanup 清理隔离配置目录");

    const ro = await bridge.prepare({ spec: { engine: "opencode", modelSource: "project" }, dataRoot, env: { PATH: process.env.PATH } });
    check(ro.ok && ro.active && ro.model === "deepseek/deepseek-chat", "MB-06 OpenCode 项目模型桥准备成功", JSON.stringify({ ok: ro.ok, error: ro.error, model: ro.model }));
    const ocCfgPath = ro.env && ro.env.OPENCODE_CONFIG;
    const ocCfg = ocCfgPath && JSON.parse(fs.readFileSync(ocCfgPath, "utf8"));
    check(Boolean(ocCfg && ocCfg.provider && ocCfg.provider.bitbot), "MB-06 OpenCode opencode.json 已生成");
    check(ocCfg.provider.bitbot.options.baseURL === ro.baseUrl && ocCfg.provider.bitbot.models[ro.model], "MB-06 OpenCode provider 指向回环与所选模型", JSON.stringify(ocCfg.provider.bitbot));
    check(ro.extraArgs.join(" ") === "-m bitbot/deepseek/deepseek-chat", "MB-06 OpenCode 桥接参数", JSON.stringify(ro.extraArgs));
    ro.cleanup();
    check(!fs.existsSync(ocCfgPath) && !fs.existsSync(path.dirname(ocCfgPath)), "MB-06 OpenCode cleanup 清理隔离目录");

    await gw.stop();
    llmGateway.setSharedGateway(null);
    try { fs.rmSync(dataRoot, { recursive: true, force: true }); } catch (_) {}
  }

  console.log(`\n${fail ? "FAIL" : "PASS"} — ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error("FATAL", err);
  process.exit(1);
});
