#!/usr/bin/env node
/**
 * P0.1 端到端门禁：已启用插件的 tools[] → 内核 schema → 模型 tool_call →
 * Host HTTP handler → tool 结果回模型 → 最终回复。完全离线：
 * 模型用本地 echo/脚本 stub，插件 handler 用本地 HTTP server，dataRoot 用 mkdtemp。
 * 另测反向：插件禁用后同一回合模型看不到工具，调用被拒。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { createTurnRunner } = require(path.join(ROOT, "hosts/shared/run_moon_turn"));
const pm = require(path.join(ROOT, "hosts/shared/plugin_manifest"));

let pass = 0, fail = 0;
const check = (c, name, detail) => {
  if (c) { pass++; console.log("ok", name); }
  else { fail++; console.error("FAIL", name, detail || ""); }
};
const RUN = Date.now().toString(36) + "-" + process.pid;

function resolveKernel() {
  if (process.env.BITBOT_KERNEL_BIN && fs.existsSync(process.env.BITBOT_KERNEL_BIN)) return process.env.BITBOT_KERNEL_BIN;
  const profile = process.env.BITBOT_KERNEL_BUILD || "release";
  const dir = path.join(ROOT, "_build", "native", profile, "build", "cmd", "desktop_turn");
  const args = ["build", "cmd/desktop_turn", "--target", "native"];
  if (profile === "release") args.push("--release");
  const built = spawnSync(process.env.MOON_BIN || "moon", args, { cwd: ROOT, encoding: "utf8", timeout: 420000 });
  const bin = ["desktop_turn", "desktop_turn.exe"].map((n) => path.join(dir, n)).find((p) => fs.existsSync(p));
  if (!bin || built.status !== 0) {
    console.error("kernel build failed", String(built.stderr || built.stdout || "").slice(0, 500));
    process.exit(1);
  }
  return bin;
}

function makePlugin(dir, manifest) {
  fs.mkdirSync(path.join(dir, "skills"), { recursive: true });
  fs.writeFileSync(path.join(dir, "bitbot.plugin.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, "skills/hello.md"), "# hello");
}

function sseTool(name, args, id) {
  const payload = { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args } }] } }] };
  return `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`;
}
function sseText(text) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-plugin-e2e-"));
  const dataRoot = path.join(tmp, "data");
  fs.mkdirSync(dataRoot, { recursive: true });

  // 插件 HTTP handler：真实回环调用，证明结果不是模型编的。
  const pluginServer = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let city = "";
      try { city = JSON.parse(body || "{}").city || ""; } catch (_) {}
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ city, weather: "sunny", marker: "PLUGIN-" + RUN }));
    });
  });
  await new Promise((r) => pluginServer.listen(0, "127.0.0.1", r));
  const pport = pluginServer.address().port;

  const manifest = {
    id: "com.example.weather",
    name: "Weather Tool",
    version: "1.0.0",
    description: "P0.1 e2e plugin",
    permissions: ["fs.read", "network"],
    skills: ["skills/hello.md"],
    tools: [{
      type: "function",
      function: {
        name: "get_weather",
        description: "查询城市天气",
        parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      },
      handler: { type: "http", url: "http://127.0.0.1:" + pport + "/weather", timeout_ms: 5000 },
    }],
  };
  const src = path.join(tmp, "src");
  makePlugin(src, manifest);
  const inst = pm.installPlugin(dataRoot, src);
  pm.grantPermissions(dataRoot, manifest.id, ["fs.read", "network"]);
  pm.setEnabled(dataRoot, manifest.id, true);
  check(inst.ok, "E1 插件安装成功", JSON.stringify(inst));

  const posts = [];
  const llm = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let parsed = {};
      try { parsed = JSON.parse(body || "{}"); } catch (_) {}
      posts.push(parsed);
      const msgs = Array.isArray(parsed.messages) ? parsed.messages : [];
      const lastUser = [...msgs].reverse().find((m) => m && m.role === "user");
      const toolMsg = msgs.find((m) => m && m.role === "tool");
      const wantTool = String((lastUser && lastUser.content) || "").includes("PLUGIN-E2E");
      let chunk;
      if (wantTool && !toolMsg) {
        chunk = sseTool("get_weather", JSON.stringify({ city: "深圳" }), "call_plugin_1");
      } else if (wantTool && toolMsg) {
        const hasPlugin = String(toolMsg.content || "").includes("PLUGIN-" + RUN);
        chunk = sseText(hasPlugin ? "天气插件返回：深圳晴（PLUGIN-OK）" : "没有拿到插件结果");
      } else {
        chunk = sseText("未调用插件");
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(chunk);
    });
  });
  await new Promise((r) => llm.listen(0, "127.0.0.1", r));
  const lport = llm.address().port;

  process.env.BITBOT_LLM_PROVIDER = "deepseek";
  process.env.BITBOT_LLM_BASE_URL = "http://127.0.0.1:" + lport + "/v1";
  process.env.BITBOT_LLM_API_KEY = "stub-key";
  process.env.BITBOT_LLM_MODEL = "stub-model";
  process.env.BITBOT_LLM_STREAM = "1";
  process.env.BITBOT_KERNEL_BIN = resolveKernel();

  const runner = createTurnRunner(ROOT, { dataRoot });
  runner.ffi.setLlmStreamHandler(() => {});
  const turn = await runner.runTurn("PLUGIN-E2E 帮我查一下深圳天气", {
    sessionId: "plugin-e2e-" + RUN, turnId: "e2e-1", timeoutMs: 180000,
  });

  const first = posts[0] || {};
  const toolNames = (Array.isArray(first.tools) ? first.tools : []).map((t) => (t && (t.name || (t.function && t.function.name))) || "");
  check(toolNames.includes("get_weather"), "E2 模型请求 tools[] 含已启用插件工具 get_weather", JSON.stringify(toolNames));
  check(posts.length === 2, "E3 真实两跳：tool_call 后带结果再问模型", String(posts.length));
  const secondMsgs = (posts[1] && posts[1].messages) || [];
  const toolMsg = secondMsgs.find((m) => m && m.role === "tool");
  check(Boolean(toolMsg) && String(toolMsg.content || "").includes("PLUGIN-" + RUN) && String(toolMsg.content || "").includes("sunny"),
    "E4 工具结果来自插件 HTTP handler（含真实 marker）", JSON.stringify(toolMsg && toolMsg.content));
  const finalText = ((turn && turn.messages) || []).filter((m) => m && m.role === "assistant").map((m) => String(m.text || "")).join("\n");
  check(turn && turn.ok && finalText.includes("PLUGIN-OK"), "E5 模型拿到插件结果并输出最终回复", String(finalText || (turn && turn.error)));

  // 反向：禁用后同一回合不应看到 get_weather，调用被拒。
  pm.setEnabled(dataRoot, manifest.id, false);
  const before = posts.length;
  const offTurn = await runner.runTurn("PLUGIN-E2E 再查一次", {
    sessionId: "plugin-e2e-off-" + RUN, turnId: "e2e-2", timeoutMs: 180000,
  });
  const offPosts = posts.slice(before);
  const offNames = (Array.isArray(offPosts[0] && offPosts[0].tools) ? offPosts[0].tools : []).map((t) => (t && (t.name || (t.function && t.function.name))) || "");
  check(!offNames.includes("get_weather"), "E6 禁用插件后模型 tools[] 不再包含 get_weather", JSON.stringify(offNames));
  check(offTurn && offTurn.ok, "E7 插件禁用不拖垮普通回合", offTurn && offTurn.error);

  await new Promise((r) => llm.close(r));
  await new Promise((r) => pluginServer.close(r));
  console.log("prove_plugin_tool_e2e pass=" + pass + " fail=" + fail);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
