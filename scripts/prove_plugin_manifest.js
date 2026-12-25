"use strict";

/**
 * Gate: Plugin manifest v1。
 *
 * 证明外部能力不是“扔个文件夹就生效”：
 *   1. id/version/路径/重复项都先校验；
 *   2. hook 必须显式申请 shell，mcp 必须显式申请 mcp；
 *   3. 未声明权限的目录直接拒绝；
 *   4. 安装只复制、不执行 hook；
 *   5. 安装 ≠ 启用，权限逐项授予后才能启用；
 *   6. symlink 指向插件目录外时拒绝；
 *   7. 卸载移除目录与记录。
 */

const fs = require("fs");
const { readUiSource } = require("./lib_ui_source"); /* 第 151 轮：主脚本外移到 app_main.js 后，按界面源文本断言统一读合并源 */
const { readMainSource } = require("./lib_main_source"); /* 第 156 轮：插件域 handler 拆到 ipc/plugins.js 后合并读 */
const os = require("os");
const path = require("path");
const pm = require(path.resolve(__dirname, "../hosts/shared/plugin_manifest"));

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (c, name, d) => (c ? ok(name) : bad(name, d));

function base(extra) {
  return Object.assign({
    id: "com.example.hello",
    name: "Hello Plugin",
    version: "1.0.0",
    description: "test",
    skills: ["skills/hello.md"],
    permissions: ["fs.read"],
  }, extra || {});
}

function makePlugin(dir, manifest, files) {
  fs.mkdirSync(path.join(dir, "skills"), { recursive: true });
  fs.writeFileSync(path.join(dir, "bitbot.plugin.json"), JSON.stringify(manifest, null, 2));
  for (const [rel, text] of Object.entries(files || { "skills/hello.md": "# hello" })) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-plugin-"));

  const good = pm.parseManifest(base(), { root });
  check(good.ok && good.manifest.id === "com.example.hello", "T1 valid manifest", JSON.stringify(good));
  check(good.manifest.skills[0] === "skills/hello.md", "T2 skill path normalized");

  const badId = pm.parseManifest(base({ id: "Bad Id" }), { root });
  check(badId.error === "bad_id", "T3 bad id rejected", JSON.stringify(badId));
  const badVer = pm.parseManifest(base({ version: "1.0" }), { root });
  check(badVer.error === "bad_version", "T4 bad version rejected", JSON.stringify(badVer));
  const noName = pm.parseManifest(base({ name: "" }), { root });
  check(noName.error === "missing_name", "T5 missing name rejected", JSON.stringify(noName));

  const esc = pm.parseManifest(base({ skills: ["../outside.md"] }), { root });
  check(esc.error === "bad_skill_path" && esc.reason === "path_escape", "T6 ../ skill rejected", JSON.stringify(esc));
  const abs = pm.parseManifest(base({ skills: ["/tmp/x.md"] }), { root });
  check(abs.error === "bad_skill_path" && abs.reason === "absolute_path", "T7 absolute skill rejected", JSON.stringify(abs));
  const dup = pm.parseManifest(base({ skills: ["skills/a.md", "skills/a.md"] }), { root });
  check(dup.error === "duplicate_skill", "T8 duplicate skill rejected", JSON.stringify(dup));

  const hookNoShell = pm.parseManifest(base({ hooks: [{ event: "turn.end", command: "touch /tmp/x" }] }), { root });
  check(hookNoShell.error === "hook_requires_shell", "T9 hook requires shell", JSON.stringify(hookNoShell));
  const hookOk = pm.parseManifest(base({ hooks: [{ event: "turn.end", command: "echo hi" }], permissions: ["fs.read", "shell"] }), { root });
  check(hookOk.ok && hookOk.manifest.hooks.length === 1, "T10 hook with shell accepted", JSON.stringify(hookOk));

  const mcpNoPerm = pm.parseManifest(base({ mcpServers: { demo: { command: "node", args: ["server.js"] } } }), { root });
  check(mcpNoPerm.error === "mcp_requires_permission", "T11 mcp requires permission", JSON.stringify(mcpNoPerm));
  const mcpOk = pm.parseManifest(base({ mcpServers: { demo: { command: "node", args: ["server.js"], env: { DEMO_TOKEN: "x" } } }, permissions: ["fs.read", "mcp"] }), { root });
  check(mcpOk.ok && mcpOk.manifest.mcpServers[0].name === "demo", "T12 mcp with permission accepted", JSON.stringify(mcpOk));
  const mcpBadEnv = pm.parseManifest(base({ mcpServers: { demo: { command: "node", env: { bad_key: "x" } } } }), { root });
  check(mcpBadEnv.error === "bad_mcp_env_key", "T13 bad env key rejected", JSON.stringify(mcpBadEnv));
  const unknownPerm = pm.parseManifest(base({ permissions: ["fs.read", "root"] }), { root });
  check(unknownPerm.error === "unknown_permission", "T14 unknown permission rejected", JSON.stringify(unknownPerm));

  const src = path.join(root, "src");
  makePlugin(src, base({ permissions: ["fs.read"] }));
  const marker = path.join(root, "hook-ran");
  const hookManifest = base({ hooks: [{ event: "turn.end", command: "touch " + marker }], permissions: ["fs.read", "shell"] });
  makePlugin(src, hookManifest);
  const dataRoot = path.join(root, "data");
  const installed = pm.installPlugin(dataRoot, src);
  check(installed.ok && installed.plugin.enabled === false, "T15 install ok and disabled", JSON.stringify(installed).slice(0, 300));
  check(!fs.existsSync(marker), "T16 install did not execute hook");
  const list = pm.listPlugins(dataRoot);
  check(list.ok && list.plugins.length === 1 && list.plugins[0].id === "com.example.hello", "T17 list sees plugin", JSON.stringify(list));

  const enableEarly = pm.setEnabled(dataRoot, "com.example.hello", true);
  check(enableEarly.error === "permissions_not_granted", "T18 enable refused before grant", JSON.stringify(enableEarly));
  const grant = pm.grantPermissions(dataRoot, "com.example.hello", ["fs.read", "shell"]);
  check(grant.ok && grant.plugin.granted.includes("shell"), "T19 grant declared permissions", JSON.stringify(grant));
  const undeclared = pm.grantPermissions(dataRoot, "com.example.hello", ["mcp"]);
  check(undeclared.error === "permission_not_declared", "T20 cannot grant undeclared", JSON.stringify(undeclared));
  const enable = pm.setEnabled(dataRoot, "com.example.hello", true);
  check(enable.ok && enable.plugin.enabled === true, "T21 enable after grant", JSON.stringify(enable));

  // symlink escape
  const src2 = path.join(root, "src2");
  makePlugin(src2, base({ id: "com.example.link", skills: ["skills/link.md"], permissions: ["fs.read"] }));
  try { fs.unlinkSync(path.join(src2, "skills/link.md")); } catch (_) {}
  const outside = path.join(root, "outside-secret.txt");
  fs.writeFileSync(outside, "secret");
  fs.symlinkSync(outside, path.join(src2, "skills/link.md"));
  const link = pm.installPlugin(dataRoot, src2);
  check(!link.ok && String(link.error).includes("symlink_escape"), "T22 symlink escape refused", JSON.stringify(link));

  const un = pm.uninstallPlugin(dataRoot, "com.example.hello");
  check(un.ok, "T23 uninstall ok");
  check(!fs.existsSync(path.join(dataRoot, "plugins", "com.example.hello")), "T24 uninstall removed dir");
  check(pm.listPlugins(dataRoot).plugins.length === 0, "T25 list empty after uninstall");

  // T26-T29: the desktop surface must expose the local manifest API without
  // overwriting the existing MCP marketplace API (a duplicate `plugins` key
  // silently did exactly that).
  const ROOT = path.resolve(__dirname, "..");
  const preload = fs.readFileSync(path.join(ROOT, "hosts/desktop/preload.js"), "utf8");
  const pluginKeys = (preload.match(/^  plugins: \{/gm) || []).length;
  check(pluginKeys === 1, "T26 preload has one plugins namespace", String(pluginKeys));
  check(/manifest:\s*\{[\s\S]{0,120}list:\s*\(\)\s*=>\s*invoke\("bitbot:plugins",\s*\{\s*op:\s*"list"\s*\}\)/.test(preload), "T27 preload keeps MCP list and adds manifest.list");
  const mainSrc = readMainSource(ROOT);
  check(mainSrc.includes('ipcMain.handle("bitbot:plugins:pick"'), "T28 directory picker IPC exists");
  const html = readUiSource(ROOT);
  check(html.includes('id="ca-local-install"') && html.includes('caLocalTitle: "本地插件包"') && html.includes("plugins.manifest.install"), "T29 local plugin UI is wired");

  // T30-T37: DeepSeek / OpenAI 兼容的 function tools 声明。
  const pt = require(path.resolve(__dirname, "../hosts/shared/plugin_tools"));
  const nested = pt.parseTools([{ type: "function", function: { name: "get_weather", description: "查天气", parameters: { type: "object", properties: { city: { type: "string" } } }, strict: true } }]);
  check(nested.ok && nested.tools[0].function.name === "get_weather" && nested.tools[0].function.strict === true, "T30 OpenAI 嵌套 function tool 归一化", JSON.stringify(nested));
  const flat = pt.parseTools([{ type: "function", name: "search_docs", description: "查文档", parameters: { type: "object", properties: { q: { type: "string" } } } }]);
  check(flat.ok && flat.tools[0].function.name === "search_docs" && flat.tools[0].function.parameters.properties.q.type === "string", "T31 DeepSeek Responses 扁平 tool 归一化", JSON.stringify(flat));
  const resp = pt.toResponsesTools(flat.tools);
  check(resp[0].name === "search_docs" && resp[0].function === undefined && resp[0].type === "function", "T32 转回 Responses API 扁平格式", JSON.stringify(resp));
  const badName = pt.parseTools([{ type: "function", function: { name: "bad name!", description: "x" } }]);
  check(!badName.ok && badName.error === "bad_tool_name", "T33 非法工具名拒绝", JSON.stringify(badName));
  const dupTool = pt.parseTools([{ type: "function", function: { name: "a" } }, { type: "function", function: { name: "a" } }]);
  check(!dupTool.ok && dupTool.error === "duplicate_tool", "T34 重复工具名拒绝", JSON.stringify(dupTool));
  const tooMany = pt.parseTools(Array.from({ length: 129 }, (_, i) => ({ type: "function", function: { name: "t" + i } })));
  check(!tooMany.ok && tooMany.error === "too_many_tools", "T35 超过 128 个工具拒绝", JSON.stringify(tooMany));
  const badParams = pt.parseTools([{ type: "function", function: { name: "x", parameters: [] } }]);
  check(!badParams.ok && badParams.error === "bad_tool_parameters", "T36 非对象 parameters 拒绝", JSON.stringify(badParams));
  const withTools = pm.parseManifest(base({ tools: [{ type: "function", function: { name: "get_weather", description: "查天气", parameters: { type: "object" } } }] }), { root });
  check(withTools.ok && withTools.manifest.tools.length === 1 && withTools.manifest.tools[0].type === "function", "T37 manifest 接受 tools 并保持 DeepSeek 兼容格式", JSON.stringify(withTools));
  const dataRoot2 = path.join(root, "data2");
  const src3 = path.join(root, "src3");
  makePlugin(src3, base({ id: "com.example.tools", tools: withTools.manifest.tools }));
  pm.installPlugin(dataRoot2, src3);
  const listed = pm.listPlugins(dataRoot2);
  check(listed.ok && listed.plugins[0].tools && listed.plugins[0].tools[0].name === "get_weather", "T38 listPlugins 暴露 tools 摘要", JSON.stringify(listed));

  // T39-T46: 插件 tools[] 运行时适配器（HTTP handler + 权限/启用门禁 + 审计 + 内核 seed）。
  const http = require("http");
  const rt = require(path.resolve(__dirname, "../hosts/shared/plugin_tool_runtime"));
  const wire = require(path.resolve(__dirname, "../hosts/shared/agent_loop_product_wire"));
  let seenBody = null, seenPath = "";
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seenPath = req.url || "";
      try { seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch (_) { seenBody = null; }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ weather: "sunny", city: seenBody && seenBody.city }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const handler = { type: "http", url: "http://127.0.0.1:" + port + "/weather", timeout_ms: 5000 };
  const toolDef = { type: "function", function: { name: "get_weather", description: "查天气", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } } };

  const noNet = pm.parseManifest(base({ id: "com.example.webtool", tools: [Object.assign({}, toolDef, { handler })] }), { root });
  check(!noNet.ok && noNet.error === "tool_requires_network", "T39 带 HTTP handler 的工具必须声明 network 权限", JSON.stringify(noNet));

  const dataRoot3 = path.join(root, "data3");
  const src4 = path.join(root, "src4");
  makePlugin(src4, base({ id: "com.example.webtool", permissions: ["fs.read", "network"], tools: [Object.assign({}, toolDef, { handler })] }));
  const inst4 = pm.installPlugin(dataRoot3, src4);
  check(inst4.ok && inst4.plugin.enabled === false, "T40 工具插件可安装且默认禁用", JSON.stringify(inst4).slice(0, 200));

  const before = rt.listActiveTools(dataRoot3);
  check(before.ok && before.tools.length === 0, "T41 未授权/未启用时插件工具不可见", JSON.stringify(before));
  const beforeExec = await rt.execute(dataRoot3, "get_weather", { city: "深圳" });
  check(beforeExec.handled === false, "T42 未启用时 Host 不执行插件工具", JSON.stringify(beforeExec));

  pm.grantPermissions(dataRoot3, "com.example.webtool", ["fs.read", "network"]);
  pm.setEnabled(dataRoot3, "com.example.webtool", true);
  const active = rt.listActiveTools(dataRoot3);
  check(active.tools.length === 1 && active.tools[0].name === "get_weather", "T43 授权并启用后工具进入 active 目录", JSON.stringify(active));

  const seedArgs = rt.seedArgs(dataRoot3);
  check(seedArgs[0] === "--seed-tool" && seedArgs[1].startsWith("get_weather::查天气::"), "T44 生成 --seed-tool 参数（name::description::schema）", JSON.stringify(seedArgs));

  const exec = await rt.execute(dataRoot3, "get_weather", { city: "深圳" });
  const execJson = JSON.parse(exec.output || "{}");
  check(exec.handled && execJson.ok === true && execJson.status === 200 && /sunny/.test(execJson.body) && seenPath === "/weather" && seenBody && seenBody.city === "深圳", "T45 Host 通过 HTTP handler 执行工具并回填真实结果", JSON.stringify({ exec, seenPath, seenBody }));

  const viaWire = await wire.execProductTool({ name: "get_weather", arguments: JSON.stringify({ city: "北京" }) }, { dataRoot: dataRoot3 });
  const viaJson = JSON.parse(viaWire.output || "{}");
  check(viaJson.ok === true && viaJson.body && /北京/.test(viaJson.body), "T46 sub-agent 工具调用经 execProductTool 路由到插件执行", JSON.stringify(viaWire));

  const audit = pm.readAudit(dataRoot3, 20);
  const toolCalls = (audit.events || []).filter((e) => e.action === "tool_call" && e.tool === "get_weather");
  check(toolCalls.length >= 2 && toolCalls[0].ok === true, "T47 每次插件工具调用写入审计（tool_call）", JSON.stringify(toolCalls.slice(0, 3)));

  pm.setEnabled(dataRoot3, "com.example.webtool", false);
  const offExec = await rt.execute(dataRoot3, "get_weather", { city: "深圳" });
  check(rt.listActiveTools(dataRoot3).tools.length === 0 && offExec.handled === false, "T48 禁用后工具立即不可见且不可执行", JSON.stringify(offExec));
  // server 保持到文件末尾，供按工具开关测试复用。

  // T49-T58: MCP stdio 工具映射（mcpServers + tools[].handler.type=mcp）。
  const mcpx_mcpTool = (name, extra) => Object.assign({ type: "function", function: { name, description: name, parameters: { type: "object", properties: { text: { type: "string" } } } }, handler: { type: "mcp", server: "mock", tool: name, timeout_ms: 5000 } }, extra || {});
  const mcpx_mcpBase = (extra) => base(Object.assign({ id: "com.example.mcptool", permissions: ["fs.read", "mcp"], mcpServers: { mock: { command: "node", args: ["server.js"] } }, tools: [mcpx_mcpTool("echo_tool")] }, extra || {}));

  const mcpx_mcpNoPerm = pm.parseManifest(base({ id: "com.example.mcptool", mcpServers: { mock: { command: "node", args: ["server.js"] } } }), { root });
  check(!mcpx_mcpNoPerm.ok && mcpx_mcpNoPerm.error === "mcp_requires_permission", "T49 声明 mcpServers 必须申请 mcp 权限", JSON.stringify(mcpx_mcpNoPerm));

  const mcpx_mcpToolNoPerm = pm.parseManifest(base({ id: "com.example.mcptool", tools: [mcpx_mcpTool("echo_tool")] }), { root });
  check(!mcpx_mcpToolNoPerm.ok && (mcpx_mcpToolNoPerm.error === "tool_requires_mcp" || mcpx_mcpToolNoPerm.error === "mcp_requires_permission"), "T50 mcp handler 未授权被拒绝", JSON.stringify(mcpx_mcpToolNoPerm));

  const mcpx_mcpServerMissing = pm.parseManifest(base({ id: "com.example.mcptool", permissions: ["fs.read", "mcp"], tools: [mcpx_mcpTool("echo_tool")] }), { root });
  check(!mcpx_mcpServerMissing.ok && mcpx_mcpServerMissing.error === "unknown_mcp_server", "T51 mcp handler 指向未声明 server 被拒绝", JSON.stringify(mcpx_mcpServerMissing));

  const mcpx_mcpWrongServer = pm.parseManifest(mcpx_mcpBase({ tools: [mcpx_mcpTool("echo_tool", { handler: { type: "mcp", server: "nope", tool: "echo" } })] }), { root });
  check(!mcpx_mcpWrongServer.ok && mcpx_mcpWrongServer.error === "unknown_mcp_server", "T52 mcp handler server 必须在 mcpServers 中声明", JSON.stringify(mcpx_mcpWrongServer));

  const mcpx_mcpOk = pm.parseManifest(mcpx_mcpBase(), { root });
  check(mcpx_mcpOk.ok && mcpx_mcpOk.manifest.mcpServers[0].name === "mock" && mcpx_mcpOk.manifest.toolHandlers[0].handler.type === "mcp" && mcpx_mcpOk.manifest.toolHandlers[0].handler.server === "mock", "T53 合法 mcp handler 归一化并保留 server 映射", JSON.stringify(mcpx_mcpOk).slice(0, 300));

  const mcpx_dataRoot4 = path.join(root, "data4");
  const mcpx_src5 = path.join(root, "mcpx_src5");
  const mcpx_mockMcp = [
    'const readline=require("node:readline");',
    'const rl=readline.createInterface({input:process.stdin});',
    'const send=(m)=>process.stdout.write(JSON.stringify(m)+"\\n");',
    'rl.on("line",(line)=>{let m;try{m=JSON.parse(line)}catch(_){return} if(!m||!m.method)return;',
    ' if(m.method==="initialize"){send({jsonrpc:"2.0",id:m.id,result:{protocolVersion:"2024-11-05",capabilities:{tools:{}},serverInfo:{name:"mock",version:"1"}}});return}',
    ' if(m.method==="tools/call"){const name=m.params&&m.params.name;const a=(m.params&&m.params.arguments)||{};',
    '  if(name==="echo_tool"){send({jsonrpc:"2.0",id:m.id,result:{content:[{type:"text",text:"mcp-echo:"+String(a.text||"")}]}});return}',
    '  if(name==="fail_tool"){send({jsonrpc:"2.0",id:m.id,result:{isError:true,content:[{type:"text",text:"boom"}]}});return}',
    '  if(name==="slow_tool"){setTimeout(()=>send({jsonrpc:"2.0",id:m.id,result:{content:[{type:"text",text:"late"}]}}),1500);return}',
    '  if(name==="crash_tool"){process.exit(2)}',
    ' }});',
  ].join("\n");
  const mcpx_tools5 = [
    mcpx_mcpTool("echo_tool"),
    mcpx_mcpTool("fail_tool"),
    mcpx_mcpTool("slow_tool", { handler: { type: "mcp", server: "mock", tool: "slow_tool", timeout_ms: 1000 } }),
    mcpx_mcpTool("crash_tool"),
  ];
  makePlugin(mcpx_src5, mcpx_mcpBase({ tools: mcpx_tools5 }), { "skills/hello.md": "# hello", "server.js": mcpx_mockMcp });
  const mcpx_inst5 = pm.installPlugin(mcpx_dataRoot4, mcpx_src5);
  check(mcpx_inst5.ok, "T54 MCP 工具插件可安装", JSON.stringify(mcpx_inst5).slice(0, 200));
  check(rt.listActiveTools(mcpx_dataRoot4).tools.length === 0, "T55 MCP 插件未授权启用时工具不可见", JSON.stringify(rt.listActiveTools(mcpx_dataRoot4)));
  pm.grantPermissions(mcpx_dataRoot4, "com.example.mcptool", ["fs.read", "mcp"]);
  pm.setEnabled(mcpx_dataRoot4, "com.example.mcptool", true);
  const mcpx_active4 = rt.listActiveTools(mcpx_dataRoot4);
  check(mcpx_active4.tools.length === 4 && mcpx_active4.tools.every((r) => r.handler.type === "mcp" && r.mcpServer && r.mcpServer.command === "node"), "T56 授权启用后 MCP 映射工具进入 active 目录", JSON.stringify(mcpx_active4.tools.map((r) => r.name)));

  const mcpx_mcpSeed = rt.seedArgs(mcpx_dataRoot4);
  check(mcpx_mcpSeed[0] === "--seed-tool" && mcpx_mcpSeed.join(" ").includes("echo_tool::echo_tool::"), "T57 MCP 工具生成 --seed-tool 参数", JSON.stringify(mcpx_mcpSeed).slice(0, 200));

  const mcpx_mcpExec = await rt.execute(mcpx_dataRoot4, "echo_tool", { text: "你好MCP" });
  const mcpx_mcpJson = JSON.parse(mcpx_mcpExec.output || "{}");
  check(mcpx_mcpExec.handled && mcpx_mcpJson.ok === true && mcpx_mcpJson.transport === "mcp" && mcpx_mcpJson.status === 200 && mcpx_mcpJson.body === "mcp-echo:你好MCP", "T58 Host 启动 stdio MCP server 并回填 tools/call 结果", JSON.stringify(mcpx_mcpExec));

  const mcpx_mcpWire = await wire.execProductTool({ name: "echo_tool", arguments: JSON.stringify({ text: "经过wire" }) }, { dataRoot: mcpx_dataRoot4 });
  const mcpx_mcpWireJson = JSON.parse(mcpx_mcpWire.output || "{}");
  check(mcpx_mcpWireJson.ok === true && mcpx_mcpWireJson.body === "mcp-echo:经过wire", "T59 sub-agent 工具调用经 execProductTool 路由到 MCP server", JSON.stringify(mcpx_mcpWire));

  const mcpx_mcpFail = JSON.parse((await rt.execute(mcpx_dataRoot4, "fail_tool", {})).output || "{}");
  check(mcpx_mcpFail.ok === false && /boom/.test(mcpx_mcpFail.body || ""), "T60 MCP 工具 isError 如实回给模型", JSON.stringify(mcpx_mcpFail));

  const mcpx_mcpSlow = JSON.parse((await rt.execute(mcpx_dataRoot4, "slow_tool", {})).output || "{}");
  check(mcpx_mcpSlow.ok === false && mcpx_mcpSlow.error === "mcp_timeout", "T61 MCP 超时被中止并报 mcp_timeout", JSON.stringify(mcpx_mcpSlow));

  const mcpx_mcpCrash = JSON.parse((await rt.execute(mcpx_dataRoot4, "crash_tool", {})).output || "{}");
  check(mcpx_mcpCrash.ok === false && (mcpx_mcpCrash.error === "mcp_exited" || mcpx_mcpCrash.error === "mcp_protocol_error"), "T62 MCP server 提前退出不挂死回合", JSON.stringify(mcpx_mcpCrash));

  const mcpx_audit4 = pm.readAudit(mcpx_dataRoot4, 50);
  const mcpx_mcpAudit = (mcpx_audit4.events || []).filter((e) => e.action === "tool_call" && e.id === "com.example.mcptool");
  check(mcpx_mcpAudit.length >= 5 && mcpx_mcpAudit.some((e) => e.tool === "echo_tool" && e.ok === true) && mcpx_mcpAudit.some((e) => e.tool === "slow_tool" && e.ok === false), "T63 每次 MCP 调用（含失败/超时）写 tool_call 审计", JSON.stringify(mcpx_mcpAudit.slice(0, 6)));

  pm.setEnabled(mcpx_dataRoot4, "com.example.mcptool", false);
  const mcpx_mcpOff = await rt.execute(mcpx_dataRoot4, "echo_tool", { text: "x" });
  check(rt.listActiveTools(mcpx_dataRoot4).tools.length === 0 && mcpx_mcpOff.handled === false, "T64 禁用后 MCP 工具立即不可见且不可执行", JSON.stringify(mcpx_mcpOff));

  // T65-T70: 按工具单独开关（install.json disabled_tools + active 过滤 + 列表状态 + 审计）。
  pm.setEnabled(dataRoot3, "com.example.webtool", true);
  const lt0 = pm.listPlugins(dataRoot3).plugins.find((p) => p.id === "com.example.webtool");
  check(lt0 && lt0.tools && lt0.tools[0].enabled === true && lt0.tools[0].transport === "http", "T65 listPlugins 返回工具 enabled/transport", JSON.stringify(lt0 && lt0.tools));

  const offTool = pm.setToolEnabled(dataRoot3, "com.example.webtool", "get_weather", false);
  const lt1 = pm.listPlugins(dataRoot3).plugins.find((p) => p.id === "com.example.webtool");
  check(offTool.ok && lt1.tools[0].enabled === false && rt.listActiveTools(dataRoot3).tools.length === 0, "T66 关闭单个工具后 active 目录立即排除它", JSON.stringify({ offTool, tools: lt1.tools }));
  const offToolExec = await rt.execute(dataRoot3, "get_weather", { city: "深圳" });
  check(offToolExec.handled === false, "T67 已关闭工具即使模型伪造调用也不执行", JSON.stringify(offToolExec));

  const onTool = pm.setToolEnabled(dataRoot3, "com.example.webtool", "get_weather", true);
  const onToolExec = await rt.execute(dataRoot3, "get_weather", { city: "深圳" });
  const onToolJson = JSON.parse(onToolExec.output || "{}");
  check(onTool.ok && rt.listActiveTools(dataRoot3).tools.length === 1 && onToolJson.ok === true && /sunny/.test(onToolJson.body), "T68 重新打开工具后恢复可见与执行", JSON.stringify({ onTool, onToolExec }));

  const unknownTool = pm.setToolEnabled(dataRoot3, "com.example.webtool", "nope", false);
  check(!unknownTool.ok && unknownTool.error === "tool_not_found", "T69 不存在的工具名拒绝切换", JSON.stringify(unknownTool));

  const toggleAudit = pm.readAudit(dataRoot3, 30);
  const toggleEvents = (toggleAudit.events || []).filter((e) => e.action === "tool_toggle" && e.id === "com.example.webtool");
  check(toggleEvents.length >= 2 && toggleEvents.some((e) => e.tool === "get_weather" && e.enabled === false) && toggleEvents.some((e) => e.tool === "get_weather" && e.enabled === true), "T70 工具开关写 tool_toggle 审计", JSON.stringify(toggleEvents.slice(0, 4)));

  pm.setEnabled(mcpx_dataRoot4, "com.example.mcptool", true);
  pm.setToolEnabled(mcpx_dataRoot4, "com.example.mcptool", "echo_tool", false);
  const mcpDisabled = rt.listActiveTools(mcpx_dataRoot4).tools.map((r) => r.name);
  check(!mcpDisabled.includes("echo_tool") && mcpDisabled.includes("fail_tool"), "T71 按工具开关同样作用于 MCP 映射工具", JSON.stringify(mcpDisabled));

  await new Promise((resolve) => server.close(resolve));
  console.log("prove_plugin_manifest pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("prove_plugin_manifest crashed:", err && err.stack ? err.stack : err);
  process.exit(1);
});
