#!/usr/bin/env node
// 最小 stdio MCP server 示例：实现 initialize 与 tools/call(echo)。
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
rl.on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch (_) { return; }
  if (!m || !m.method) return;
  if (m.method === "initialize") {
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mcp-echo", version: "1.0.0" } } });
    return;
  }
  if (m.method === "tools/list") {
    send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "echo", description: "回显输入文本", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } });
    return;
  }
  if (m.method === "tools/call") {
    const args = (m.params && m.params.arguments) || {};
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "echo: " + String(args.text == null ? "" : args.text) }] } });
  }
});
