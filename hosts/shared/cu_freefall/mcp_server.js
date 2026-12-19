#!/usr/bin/env node
// BitBot Freefall MCP server (stdio, Content-Length framed JSON-RPC, JS port).
// Adapted from Freefall (MIT, https://github.com/walidboulanouar/freefall).
//
// Run:
//   node hosts/shared/cu_freefall/mcp_server.js [--mode background|dry-run|guide|drive]
//        [--artifact-root DIR] [--audit-log PATH]

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const swiftHelper = require("./swift_helper.js");
const { normalizeMode, runCommandLines, captureScreenshot } = require("./driver.js");
const { MODES, defaultStopFile } = require("./safety.js");

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_NAME = "bitbot-freefall-cu-mcp";
const SERVER_VERSION = "0.1.0";

const TOOLS = [
  {
    name: "freefall_observe",
    description: "Observe this Mac: permissions, frontmost app, cursor, screen bounds and (optional) latest screenshot.",
    inputSchema: {
      type: "object",
      properties: {
        capture: { type: "boolean", default: true, description: "Capture a fresh screenshot (needs Screen Recording)." },
        include_image: { type: "boolean", default: false, description: "Return the screenshot as MCP image content (base64 PNG)." },
      },
    },
  },
  {
    name: "freefall_act",
    description: ("Run Freefall command lines in order through the safety gate. Grammar: "
      + "click X Y, type \"text\", press cmd+t, scroll X Y DX DY, drag X1 Y1 X2 Y2, "
      + "open \"Safari\", focus \"Safari\", inspect X Y W H, point X Y \"label\", done \"summary\". "
      + "Coordinates are screenshot pixels of the main display. Modes: dry-run, guide, background (default), drive."),
    inputSchema: {
      type: "object",
      properties: {
        lines: { type: "array", items: { type: "string" }, description: "Freefall command lines, executed in order." },
        mode: { type: "string", enum: MODES, description: "Override session mode for this call." },
        target_app: { type: "string", description: "Optional app name/bundle id for background mode." },
        allow_risky: { type: "boolean", default: false, description: "Allow confirm-level actions (send/delete/pay) for this call." },
      },
      required: ["lines"],
    },
  },
  {
    name: "freefall_elements",
    description: "List the Accessibility element table (#N, role, name, frame) of the frontmost or named app.",
    inputSchema: {
      type: "object",
      properties: {
        app: { type: "string", description: "App name or bundle id (default: frontmost app)." },
        limit: { type: "integer", default: 150 },
      },
    },
  },
  {
    name: "freefall_stop",
    description: "Cancel the current task / stop flag: a fresh act is required to resume.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "freefall_status",
    description: "Session mode, stop flag, kill switch state, helper availability and last act summary.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "freefall_set_mode",
    description: "Select the session input mode while idle (dry-run|guide|background|drive).",
    inputSchema: {
      type: "object",
      properties: { mode: { type: "string", enum: MODES } },
      required: ["mode"],
    },
  },
];

class AuditLog {
  constructor(filePath) {
    this.path = filePath || null;
    this.fd = null;
    if (filePath) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      this.fd = fs.openSync(filePath, "a");
    }
  }
  write(span) {
    const line = JSON.stringify(span);
    process.stderr.write(line + "\n");
    if (this.fd !== null) {
      try { fs.writeSync(this.fd, line + "\n"); } catch (_) { /* ignore */ }
    }
  }
  close() {
    if (this.fd !== null) {
      try { fs.closeSync(this.fd); } catch (_) { /* ignore */ }
      this.fd = null;
    }
  }
}

function toolResult(text, isError = false, imageBytes = null) {
  const content = [{ type: "text", text }];
  if (imageBytes) {
    content.push({ type: "image", data: Buffer.from(imageBytes).toString("base64"), mimeType: "image/png" });
  }
  return { content, isError };
}

class FreefallMcpServer {
  constructor(mode, artifactRoot, audit) {
    this.mode = mode;
    this.artifactRoot = artifactRoot;
    this.audit = audit;
    this.initialized = false;
    this.lastResult = null;
    this.actSeq = 0;
    this.busy = false;
  }
  _writeStopFlag() {
    const sf = defaultStopFile();
    fs.mkdirSync(path.dirname(sf), { recursive: true });
    fs.writeFileSync(sf, `stopped ${Date.now() / 1000}\n`, "utf8");
    return sf;
  }
  // Stop must bypass the serial request queue: otherwise a stop request waits
  // behind the very act it is trying to interrupt.
  handleFastStop(msg) {
    const id = msg.id;
    try {
      const sf = this._writeStopFlag();
      this._span("freefall_stop", true, `${sf} (fast)`);
      return {
        jsonrpc: "2.0", id,
        result: toolResult(JSON.stringify({ ok: true, stop_file: sf, note: "next act requires a fresh call" })),
      };
    } catch (e) {
      const text = `error: cannot write stop flag: ${e.message || e}`;
      this._span("freefall_stop", false, text.slice(0, 300));
      return { jsonrpc: "2.0", id, result: toolResult(text, true) };
    }
  }
  _span(method, ok, detail = "", extra = {}) {
    this.audit.write({ ts: Date.now() / 1000, method, ok, detail, ...extra });
  }
  async handle(msg) {
    const method = msg.method;
    const id = msg.id;
    const params = msg.params || {};
    if (method === "initialize") {
      this.initialized = true;
      this._span("initialize", true, "mcp initialize");
      return {
        jsonrpc: "2.0", id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      };
    }
    if (method === "notifications/initialized" || method === "initialized") return null;
    if (method === "tools/list") {
      this._span("tools/list", true, `n=${TOOLS.length}`);
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    }
    if (method === "tools/call") {
      const name = params.name || "";
      const args = params.arguments || {};
      const result = await this._callTool(name, args);
      return { jsonrpc: "2.0", id, result };
    }
    if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
    if (id !== undefined && id !== null) {
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
    }
    return null;
  }
  async _callTool(name, args) {
    try {
      if (name === "freefall_observe") return await this._observe(args);
      if (name === "freefall_act") return await this._act(args);
      if (name === "freefall_elements") return await this._elements(args);
      if (name === "freefall_stop") {
        let sf;
        try {
          sf = this._writeStopFlag();
        } catch (e) {
          return toolResult(`error: cannot write stop flag: ${e.message || e}`, true);
        }
        this._span("freefall_stop", true, sf);
        return toolResult(JSON.stringify({ ok: true, stop_file: sf, note: "next act requires a fresh call" }));
      }
      if (name === "freefall_status") {
        const sf = defaultStopFile();
        const status = {
          ok: true,
          mode: this.mode,
          modes: [...MODES],
          busy: this.busy,
          act_count: this.actSeq,
          stop_flag: fs.existsSync(sf),
          stop_file: sf,
          helper: {
            source: swiftHelper.SOURCE,
            source_present: fs.existsSync(swiftHelper.SOURCE),
            bundled_binary: swiftHelper.BUNDLED,
            bundled_present: swiftHelper.isExec(swiftHelper.BUNDLED),
          },
          last_summary: this._lastSummary(),
        };
        this._span("freefall_status", true, "status");
        return toolResult(JSON.stringify(status));
      }
      if (name === "freefall_set_mode") {
        const mode = String(args.mode || "").trim().toLowerCase();
        if (!MODES.includes(mode)) {
          return toolResult(`error: unknown mode '${mode}'; use one of ${MODES.join(", ")}`, true);
        }
        this.mode = mode;
        this._span("freefall_set_mode", true, mode);
        return toolResult(JSON.stringify({ ok: true, mode: this.mode }));
      }
      return toolResult(`error: unknown tool ${name}`, true);
    } catch (e) {
      this._span("tools/call", false, String(e && e.message ? e.message : e).slice(0, 300), { tool: name });
      return toolResult(`error: ${e && e.message ? e.message : e}`, true);
    }
  }
  _lastSummary() {
    const r = this.lastResult;
    if (!r) return null;
    return {
      ok: r.ok,
      mode: r.mode,
      needs_approval: r.needs_approval,
      done: r.done || null,
      results_count: (r.results || []).length,
      summary: r.summary || null,
    };
  }
  async _observe(args) {
    let probe;
    try {
      probe = await swiftHelper.run("probe", [], 10);
    } catch (e) {
      probe = { ok: false, error: e.message || String(e) };
    }
    const capture = args.capture === undefined ? true : Boolean(args.capture);
    const includeImage = Boolean(args.include_image);
    let shot = {
      ok: false,
      error: !capture ? "capture_disabled" : (probe.screen_recording ? "not_captured" : "screen_recording_not_granted"),
    };
    let imageBytes = null;
    if (capture && probe.screen_recording) {
      const outDir = path.join(this.artifactRoot, `observe-${Date.now()}`);
      try {
        fs.mkdirSync(outDir, { recursive: true });
        shot = await captureScreenshot(path.join(outDir, "screenshot.png"));
      } catch (e) {
        shot = { ok: false, error: String(e && e.message ? e.message : e).slice(0, 200) };
      }
      if (includeImage && shot.ok) {
        try { imageBytes = fs.readFileSync(shot.path); } catch (_) { imageBytes = null; }
      }
    }
    const data = {
      ok: Boolean(probe.ok),
      mode: this.mode,
      permissions: {
        accessibility_trusted: Boolean(probe.accessibility_trusted),
        screen_recording: Boolean(probe.screen_recording),
      },
      frontmost: probe.frontmost || {},
      cursor: probe.cursor || {},
      screens: probe.screens || [],
      screenshot: shot,
      stop_flag: fs.existsSync(defaultStopFile()),
      last_summary: this._lastSummary(),
    };
    this._span("freefall_observe", Boolean(probe.ok), `capture=${capture} include_image=${includeImage}`);
    return toolResult(JSON.stringify(data), !probe.ok, imageBytes);
  }
  async _act(args) {
    const lines = args.lines;
    let text;
    if (typeof lines === "string") text = lines;
    else if (Array.isArray(lines)) text = lines.map((x) => String(x)).join("\n");
    else return toolResult("error: lines must be an array of command strings", true);
    if (!text.trim()) return toolResult("error: lines is empty", true);
    const mode = String(args.mode || this.mode).trim().toLowerCase();
    if (!MODES.includes(mode)) return toolResult(`error: unknown mode '${mode}'`, true);
    if (args.allow_risky !== undefined && typeof args.allow_risky !== "boolean") {
      return toolResult("error: allow_risky must be a boolean", true);
    }
    const targetApp = String(args.target_app || "").trim();
    const allowRisky = args.allow_risky === true;
    this.actSeq += 1;
    const runDir = path.join(this.artifactRoot, `mcp-${Date.now()}-${this.actSeq}`);
    this.busy = true;
    let res;
    try {
      res = await runCommandLines(text, {
        mode, defaultMode: mode, artifactDir: runDir, targetApp, allowRisky,
      });
    } finally {
      this.busy = false;
    }
    this.lastResult = res;
    this._span("freefall_act", Boolean(res.ok), `mode=${mode} lines=${text.split("\n").length}`, {
      needs_approval: Boolean(res.needs_approval), denied: Boolean(res.denied),
    });
    const out = { ...res, artifact_dir: runDir };
    const isErr = !res.ok || Boolean(res.needs_approval) || Boolean(res.denied) || Boolean(res.stopped);
    return toolResult(JSON.stringify(out), isErr);
  }
  async _elements(args) {
    const argv = [];
    const app = String(args.app || "").trim();
    if (app) argv.push("--app", app);
    const limit = Number.isFinite(Number(args.limit)) ? Math.trunc(Number(args.limit)) : 150;
    argv.push("--limit", String(limit));
    let r;
    try {
      r = await swiftHelper.run("elements", argv, 10);
    } catch (e) {
      r = { ok: false, error: e.message || String(e) };
    }
    this._span("freefall_elements", Boolean(r.ok), `app=${app || "frontmost"} count=${r.count}`);
    return toolResult(JSON.stringify(r), !r.ok);
  }
}

function writeMessage(stdout, msg) {
  const raw = Buffer.from(JSON.stringify(msg), "utf8");
  stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${raw.length}\r\n\r\n`, "ascii"), raw]));
}

function safeAudit(audit, span) {
  try {
    if (audit && typeof audit.write === "function") audit.write(span);
  } catch (_) { /* audit failure must never stall the queue */ }
}

// Serial request queue with per-request error isolation: a malformed call or
// a handler exception becomes a JSON-RPC error for that id and never wedges
// all following requests behind processing=true.
function createSerialQueue(server, stdout, audit) {
  const queue = [];
  let processing = false;
  let closing = false;
  let closed = false;
  const processQueue = async () => {
    if (processing) return;
    processing = true;
    try {
      while (queue.length) {
        const msg = queue.shift();
        const isNotification = Boolean(msg && msg.method && msg.id === undefined);
        try {
          const resp = await server.handle(msg);
          if (!isNotification && resp !== null && resp !== undefined) writeMessage(stdout, resp);
        } catch (e) {
          const detail = String(e && e.message ? e.message : e).slice(0, 300);
          safeAudit(audit, { ts: Date.now() / 1000, method: "internal_error", ok: false, detail });
          if (!isNotification && msg && msg.id !== undefined) {
            try {
              writeMessage(stdout, {
                jsonrpc: "2.0", id: msg.id,
                error: { code: -32603, message: "Internal error", data: detail },
              });
            } catch (_) { /* stdout gone */ }
          }
        }
      }
    } finally {
      processing = false;
      if (!queue.length && closing && !closed) {
        closed = true;
        try { if (audit && typeof audit.close === "function") audit.close(); } catch (_) { /* ignore */ }
      }
    }
  };
  return {
    push(msg) { queue.push(msg); },
    process() { return processQueue(); },
    close() { closing = true; return processQueue(); },
    get processing() { return processing; },
    get pending() { return queue.length; },
  };
}

async function runServer(argv) {
  let modeArg = process.env.BITBOT_CU_MODE || "background";
  let artifactRoot = null;
  let auditPath = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      process.stdout.write("Usage: node hosts/shared/cu_freefall/mcp_server.js [--mode MODE] [--artifact-root DIR] [--audit-log PATH]\n");
      return 0;
    }
    if (a === "--mode") modeArg = argv[++i] || "";
    else if (a === "--artifact-root") artifactRoot = argv[++i] || null;
    else if (a === "--audit-log") auditPath = argv[++i] || null;
    else if (a.startsWith("--mode=")) modeArg = a.slice(7);
    else if (a.startsWith("--artifact-root=")) artifactRoot = a.slice(16);
    else if (a.startsWith("--audit-log=")) auditPath = a.slice(12);
  }
  const mode = normalizeMode(modeArg, "background");
  const root = artifactRoot || path.join(os.homedir(), ".bitbot", "computer_use", "mcp-runs");
  fs.mkdirSync(root, { recursive: true });
  const audit = new AuditLog(auditPath);
  const server = new FreefallMcpServer(mode, root, audit);
  audit.write({
    ts: Date.now() / 1000, server: SERVER_NAME, method: "boot", ok: true,
    detail: "stdio MCP server started", pid: process.pid, mode,
  });

  // Content-Length frames are byte lengths: parse raw stdin buffers, never text.
  let buf = Buffer.alloc(0);
  const queue = createSerialQueue(server, process.stdout, audit);
  const safeProcess = () => {
    Promise.resolve(queue.process()).catch((e) => {
      try { process.stderr.write(`queue_error: ${e && e.message ? e.message : e}\n`); } catch (_) { /* ignore */ }
    });
  };

  process.stdin.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const head = buf.indexOf("\r\n\r\n");
      if (head < 0) break;
      const header = buf.slice(0, head).toString("ascii");
      const m = /content-length:\s*(\d+)/i.exec(header);
      if (!m) { buf = buf.slice(head + 4); continue; }
      const len = parseInt(m[1], 10);
      if (buf.length < head + 4 + len) break;
      const body = buf.slice(head + 4, head + 4 + len).toString("utf8");
      buf = buf.slice(head + 4 + len);
      let parsed = null;
      try { parsed = JSON.parse(body); } catch (_) { continue; }
      if (parsed && parsed.method === "tools/call" && parsed.params && parsed.params.name === "freefall_stop") {
        const resp = server.handleFastStop(parsed);
        if (resp && resp.id !== undefined) writeMessage(process.stdout, resp);
        continue;
      }
      queue.push(parsed);
    }
    safeProcess();
  });
  process.stdin.on("end", () => {
    Promise.resolve(queue.close()).catch((e) => {
      try { process.stderr.write(`queue_close_error: ${e && e.message ? e.message : e}\n`); } catch (_) { /* ignore */ }
    });
  });
  return null;
}

if (require.main === module) {
  runServer(process.argv.slice(2)).then((code) => {
    if (code !== null && code !== undefined) process.exitCode = code;
  }).catch((e) => {
    process.stderr.write(`fatal: ${e && e.stack ? e.stack : e}\n`);
    process.exitCode = 1;
  });
}

module.exports = { TOOLS, SERVER_NAME, SERVER_VERSION, FreefallMcpServer, writeMessage, createSerialQueue };