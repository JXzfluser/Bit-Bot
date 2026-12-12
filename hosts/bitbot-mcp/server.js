#!/usr/bin/env node
"use strict";

/**
 * Bit Bot MCP adapter.
 *
 * This is the seam an external open-source desktop UI (Orkas) consumes:
 *   Orkas Commander ──MCP stdio──> this adapter ──loopback HTTP──> Bit Bot Host
 *
 * The adapter intentionally has zero npm dependencies. It speaks MCP over
 * newline-delimited JSON-RPC on stdio and forwards only through the bridge's
 * allow-list; it never reads data/desktop/bridge.json into model prompts.
 */

const fs = require("fs");
const path = require("path");
const http = require("http");
const readline = require("readline");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const BRIDGE_FILE = process.env.BITBOT_BRIDGE_FILE
  || path.join(REPO_ROOT, "data", "desktop", "bridge.json");

const PROTOCOL_VERSION = "2025-06-18";

function bridgeInfo() {
  let info;
  try {
    info = JSON.parse(fs.readFileSync(BRIDGE_FILE, "utf8"));
  } catch (_) {
    throw new Error(
      `Bit Bot bridge file not found at ${BRIDGE_FILE}. Start Bit Bot with BITBOT_BRIDGE=1.`,
    );
  }
  if (!info || !info.port || !info.token) throw new Error("Bit Bot bridge file is incomplete.");
  return info;
}

function request(method, urlPath, body) {
  const info = bridgeInfo();
  const payload = body ? JSON.stringify(body) : "";
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port: info.port,
      path: urlPath,
      method,
      headers: {
        "x-bitbot-token": info.token,
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
      },
      timeout: 15 * 60 * 1000,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let parsed;
        try { parsed = JSON.parse(text); } catch (_) {
          return reject(new Error(`bridge returned non-JSON (${res.statusCode})`));
        }
        if (res.statusCode !== 200 || parsed.ok === false) {
          return reject(new Error(parsed.message || parsed.error || `bridge HTTP ${res.statusCode}`));
        }
        resolve(parsed);
      });
    });
    req.on("timeout", () => req.destroy(new Error("bridge request timed out")));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function state() {
  const res = await request("GET", "/state");
  return res.data;
}

function botsOf(s) {
  return (s && s.bots && Array.isArray(s.bots.bots)) ? s.bots.bots : [];
}
function roomsOf(s) {
  if (!s || !s.rooms) return [];
  const v = s.rooms.rooms;
  return Array.isArray(v) ? v : (Array.isArray(v && v.rooms) ? v.rooms : []);
}
function tasksOf(s) {
  return (s && s.tasks && Array.isArray(s.tasks.tasks)) ? s.tasks.tasks : [];
}

function findBot(s, needle) {
  if (!needle) return null;
  const q = String(needle).toLowerCase();
  const bots = botsOf(s);
  return bots.find((b) => String(b.id || "").toLowerCase() === q)
    || bots.find((b) => String(b.name || "").toLowerCase() === q)
    || bots.find((b) => String(b.name || "").toLowerCase().includes(q))
    || null;
}

function findRoom(s, needle) {
  if (!needle) return null;
  const q = String(needle).toLowerCase();
  const rooms = roomsOf(s);
  return rooms.find((r) => String(r.id || "").toLowerCase() === q)
    || rooms.find((r) => String(r.name || r.title || "").toLowerCase() === q)
    || rooms.find((r) => String(r.name || r.title || "").toLowerCase().includes(q))
    || null;
}

function botLine(b) {
  return {
    id: b.id,
    name: b.name,
    job: b.job || b.description || "",
    pinned: Boolean(b.pinned),
  };
}

function roomLine(r, allTasks) {
  const members = Array.isArray(r.members) ? r.members : [];
  const transcript = Array.isArray(r.transcript) ? r.transcript : [];
  const roomTasks = allTasks.filter((t) => String(t.room_id || "") === String(r.id || ""));
  const deliverables = transcript
    .filter((m) => m && m.kind === "final_report" && m.deliverable && m.deliverable.path)
    .map((m) => ({
      name: m.deliverable.name || "",
      path: m.deliverable.path,
      bytes: Number(m.deliverable.bytes || 0),
      task: m.task_title || m.task || "",
    }));
  const unique = [];
  const seen = new Set();
  for (const d of deliverables) {
    if (seen.has(d.path)) continue;
    seen.add(d.path);
    unique.push(d);
  }
  return {
    id: r.id,
    name: r.name || r.title || "",
    member_count: members.length,
    task_count: roomTasks.length,
    completed_task_count: roomTasks.filter((t) => String(t.state || "").toLowerCase() === "done").length,
    artifacts: unique.map((d) => d.path),
    artifact_count: unique.length,
  };
}

function summarizeTurn(result) {
  if (!result || typeof result !== "object") return String(result || "");
  const reply = result.reply || result.assistant_text || result.text || result.final_text;
  const ok = result.ok !== false;
  const parts = [];
  parts.push(ok ? "Bit Bot turn completed." : "Bit Bot turn failed.");
  if (reply) parts.push(String(reply));
  if (result.error) parts.push(`error: ${result.error}`);
  const artifacts = result.artifacts || result.files || [];
  if (Array.isArray(artifacts) && artifacts.length) {
    parts.push("artifacts:\n" + artifacts.map((a) => (typeof a === "string" ? a : (a && a.path) || "")).filter(Boolean).join("\n"));
  }
  if (!reply && !result.error) parts.push(JSON.stringify(result).slice(0, 6000));
  return parts.join("\n\n");
}

const TOOLS = [
  {
    name: "bitbot_bots",
    description: "List the real Bit Bot bots (id, name, role) from the running desktop host. Use this before bitbot_chat.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "bitbot_rooms",
    description: "List the real Bit Bot group rooms with member count, task count and artifact paths. Use this before bitbot_room.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "bitbot_tasks",
    description: "List real Bit Bot tasks and their status. Read-only.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "bitbot_chat",
    description: "Send one message to a real Bit Bot bot and wait for the real turn result, including tool work and artifacts.",
    inputSchema: {
      type: "object",
      properties: {
        bot: { type: "string", description: "Bot id or display name." },
        text: { type: "string", description: "Message to send." },
        session_id: { type: "string", description: "Optional existing Bit Bot session id." },
      },
      required: ["bot", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "bitbot_room",
    description: "Send one message into a real Bit Bot group room and run the real multi-bot orchestration. This can take a while.",
    inputSchema: {
      type: "object",
      properties: {
        room: { type: "string", description: "Room id or display name." },
        text: { type: "string", description: "Task or message for the group." },
      },
      required: ["room", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "bitbot_read_artifact",
    description: "Read a real artifact file from the Bit Bot workspace by absolute path.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "bitbot_open_artifact",
    description: "Open a real artifact file in the user's default application. Requires a path returned by bitbot_rooms or bitbot_tasks.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
];

async function callTool(name, args) {
  const s = await state();
  if (name === "bitbot_bots") {
    return JSON.stringify({ bots: botsOf(s).map(botLine) }, null, 2);
  }
  if (name === "bitbot_rooms") {
    return JSON.stringify({ rooms: roomsOf(s).map((r) => roomLine(r, tasksOf(s))) }, null, 2);
  }
  if (name === "bitbot_tasks") {
    return JSON.stringify({ tasks: tasksOf(s).map((t) => ({
      id: t.id,
      title: t.title || t.task || t.prompt || "",
      status: t.state || t.status || "",
      room_id: t.room_id || "",
      updated_at: t.updated_at || t.at || "",
    })) }, null, 2);
  }
  if (name === "bitbot_chat") {
    const bot = findBot(s, args && args.bot);
    if (!bot) throw new Error(`Unknown Bit Bot bot: ${(args && args.bot) || ""}`);
    const opts = { botId: bot.id };
    if (args && args.session_id) opts.sessionId = String(args.session_id);
    const res = await request("POST", "/call", {
      method: "turn",
      args: [String((args && args.text) || ""), opts],
    });
    return summarizeTurn(res.result);
  }
  if (name === "bitbot_room") {
    const room = findRoom(s, args && args.room);
    if (!room) throw new Error(`Unknown Bit Bot room: ${(args && args.room) || ""}`);
    const res = await request("POST", "/call", {
      method: "rooms.orchestrate",
      args: [{ room_id: room.id, text: String((args && args.text) || "") }],
    });
    const r = res.result || {};
    return [
      r.ok === false ? "Bit Bot room failed." : "Bit Bot room completed.",
      `room: ${room.name || room.id}`,
      `returned: ${r.returned != null ? r.returned : "?"} / ${r.total != null ? r.total : "?"}`,
      r.error ? `error: ${r.error}` : "",
      r.final_report ? `\nfinal_report:\n${r.final_report}` : "",
    ].filter(Boolean).join("\n");
  }
  if (name === "bitbot_read_artifact") {
    const res = await request("POST", "/call", {
      method: "readArtifact",
      args: [String((args && args.path) || "")],
    });
    return typeof res.result === "string"
      ? res.result
      : JSON.stringify(res.result, null, 2);
  }
  if (name === "bitbot_open_artifact") {
    const res = await request("POST", "/call", {
      method: "openArtifact",
      args: [String((args && args.path) || "")],
    });
    return JSON.stringify(res.result || { ok: true }, null, 2);
  }
  throw new Error(`Unknown tool: ${name}`);
}

function send(payload) {
  process.stdout.write(JSON.stringify(payload) + "\n");
}

function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value });
}
function error(id, message) {
  send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(message) } });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch (_) {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
  }
  const id = msg.id;
  const method = msg.method;
  try {
    if (method === "initialize") {
      return result(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {}, logging: {} },
        serverInfo: { name: "bitbot-core", version: "0.1.0" },
      });
    }
    if (method === "notifications/initialized") return;
    if (method === "ping") return result(id, {});
    if (method === "tools/list") {
      return result(id, { tools: TOOLS });
    }
    if (method === "tools/call") {
      const name = msg.params && msg.params.name;
      const args = (msg.params && msg.params.arguments) || {};
      try {
        const text = await callTool(name, args);
        return result(id, { content: [{ type: "text", text }], isError: false });
      } catch (err) {
        return result(id, {
          content: [{ type: "text", text: `Bit Bot MCP error: ${String((err && err.message) || err)}` }],
          isError: true,
        });
      }
    }
    if (method === "resources/list") return result(id, { resources: [] });
    if (method === "prompts/list") return result(id, { prompts: [] });
    if (id !== undefined) error(id, `method not found: ${method}`);
  } catch (err) {
    if (id !== undefined) error(id, (err && err.message) || err);
  }
});
