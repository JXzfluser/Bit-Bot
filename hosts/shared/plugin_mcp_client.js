"use strict";

/**
 * plugin_mcp_client.js — 最小 stdio MCP 工具调用客户端。
 *
 * 只做一件事：起插件声明的 MCP server 子进程，完成 initialize → initialized →
 * tools/call 三次 JSON-RPC，拿回结果后关进程。不做工具发现、不常驻、不缓存，
 * 每次调用都是一次有超时上限的短进程；服务端命令只能来自插件 manifest，
 * 且只有 enabled + 已授权 mcp 的插件才会走到这里。
 */

const { spawn } = require("child_process");

const MAX_STDERR = 2048;
const MAX_BODY_CHARS = 20000;

function extractText(result) {
  if (!result || typeof result !== "object") return "";
  if (Array.isArray(result.content)) {
    return result.content
      .map((item) => {
        if (!item || typeof item !== "object") return String(item == null ? "" : item);
        if (item.type === "text" && typeof item.text === "string") return item.text;
        return JSON.stringify(item);
      })
      .join("\n");
  }
  if (typeof result.content === "string") return result.content;
  try { return JSON.stringify(result); } catch (_) { return String(result); }
}

function callTool(opts) {
  const o = opts || {};
  const timeoutMs = Math.max(1000, Math.min(Number(o.timeoutMs) || 20000, 60000));
  return new Promise((resolve) => {
    const started = Date.now();
    let finished = false;
    let stderr = "";
    let buf = "";
    let nextId = 0;
    const pending = new Map();
    let child;
    const finish = (v) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { if (child && !child.killed) child.kill("SIGKILL"); } catch (_) {}
      resolve(Object.assign({ ms: Date.now() - started }, v));
    };
    const timer = setTimeout(() => {
      finish({ ok: false, status: 0, error: "mcp_timeout", message: "MCP tool call timed out", stderr: stderr.slice(-300) });
    }, timeoutMs);

    const writeMsg = (msg) => {
      try {
        child.stdin.write(JSON.stringify(msg) + "\n");
      } catch (err) {
        finish({ ok: false, status: 0, error: "mcp_write_failed", message: String((err && err.message) || err).slice(0, 300) });
      }
    };
    const request = (method, params) => {
      const id = ++nextId;
      return new Promise((res, rej) => {
        pending.set(id, { res, rej });
        writeMsg({ jsonrpc: "2.0", id, method, params: params || {} });
      });
    };
    const onMessage = (line) => {
      const txt = String(line || "").trim();
      if (!txt) return;
      let msg;
      try { msg = JSON.parse(txt); } catch (_) { return; }
      if (msg && msg.id != null && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(String(msg.error.message || msg.error.code || "mcp_error")));
        else p.res(msg.result == null ? {} : msg.result);
      }
    };

    try {
      child = spawn(String(o.command || ""), Array.isArray(o.args) ? o.args.map(String) : [], {
        cwd: o.cwd || process.cwd(),
        env: Object.assign({}, process.env, o.env || {}),
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      finish({ ok: false, status: 0, error: "mcp_spawn_failed", message: String((err && err.message) || err).slice(0, 300) });
      return;
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        onMessage(line);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-MAX_STDERR);
    });
    child.on("error", (err) => {
      finish({ ok: false, status: 0, error: "mcp_spawn_failed", message: String((err && err.message) || err).slice(0, 300) });
    });
    child.on("exit", (code, signal) => {
      if (!finished) {
        finish({
          ok: false,
          status: 0,
          error: "mcp_exited",
          message: "MCP server exited before replying (code=" + String(code) + ", signal=" + String(signal || "") + ")",
          stderr: stderr.slice(-300),
        });
      }
    });

    (async () => {
      try {
        await request("initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "bitbot", version: "1.0.0" },
        });
        try { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"); } catch (_) {}
        const result = await request("tools/call", {
          name: String(o.tool || ""),
          arguments: o.arguments && typeof o.arguments === "object" && !Array.isArray(o.arguments) ? o.arguments : {},
        });
        const isError = result && result.isError === true;
        let text = extractText(result);
        const truncated = text.length > MAX_BODY_CHARS;
        if (truncated) text = text.slice(0, MAX_BODY_CHARS);
        finish({
          ok: !isError,
          status: 200,
          body: text,
          truncated,
          isError,
          result,
          server: String(o.server || ""),
          tool: String(o.tool || ""),
        });
      } catch (err) {
        finish({
          ok: false,
          status: 0,
          error: "mcp_protocol_error",
          message: String((err && err.message) || err).slice(0, 300),
          stderr: stderr.slice(-300),
        });
      }
    })();
  });
}

module.exports = { MAX_BODY_CHARS, extractText, callTool };
