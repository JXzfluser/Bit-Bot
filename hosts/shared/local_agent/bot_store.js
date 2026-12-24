"use strict";

/**
 * bot_store.js — 创建「外援 Bot」（kind=local_agent）的持久化入口。
 *
 * 内置 Bot 仍走内核 `create bot` 意图链；外援 Bot 带 engine/cwd/permission 等
 * 规格，不能由只认识 name/job/description 的旧入口写入，因此单独提供——
 * 只写 bots.json，不改其他表面；写入前校验规格，写入用临时文件重命名。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const specModule = require("../local_agent_bot");

function clean(v) {
  return typeof v === "string" ? v.trim() : "";
}

function readBots(botsPath) {
  if (!fs.existsSync(botsPath)) return { bots: [] };
  const parsed = JSON.parse(fs.readFileSync(botsPath, "utf8"));
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.bots)) return parsed;
  throw new Error("bots_store_invalid");
}

function writeBots(botsPath, data) {
  fs.mkdirSync(path.dirname(botsPath), { recursive: true });
  const tmp = botsPath + ".tmp-" + process.pid + "-" + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, botsPath);
}

function createLocalAgentBot(input) {
  const i = input || {};
  const dataRoot = clean(i.dataRoot);
  if (!dataRoot) return { ok: false, error: "missing_data_root", message: "缺少数据目录，无法创建外援 Bot" };
  const engine = clean(i.engine).toLowerCase();
  const supported = specModule.ENGINE_IDS.includes(engine);
  if (!supported) return { ok: false, error: "invalid_engine", message: "不支持的外援引擎" };

  const spec = specModule.normalizeSpec({
    kind: specModule.KIND_LOCAL_AGENT,
    engine,
    cwd: clean(i.cwd),
    permission: clean(i.permission) || "workspace",
    modelSource: clean(i.modelSource) || "project",
    model: clean(i.model),
  });
  const v = specModule.validateLocalAgentBot(spec);
  if (!v.ok) return { ok: false, error: "invalid_spec", message: v.errors.join("; "), errors: v.errors };

  const botsPath = path.join(dataRoot, "desktop", "bots.json");
  let loaded;
  try {
    loaded = readBots(botsPath);
  } catch (_) {
    return { ok: false, error: "bots_store_unreadable", message: "Bot 列表读取失败，本次没有写入" };
  }
  const list = Array.isArray(loaded) ? loaded : loaded.bots;
  const ENGINE_NAMES = { claude: "Claude Code", codex: "Codex", pi: "Pi", opencode: "OpenCode" };
  const engineLabel = ENGINE_NAMES[engine] || engine;
  const name = clean(i.name) || engineLabel;
  if (list.some((b) => b && clean(b.name).toLowerCase() === name.toLowerCase())) {
    return { ok: false, error: "duplicate_name", message: "已有同名 Bot，请换一个名字" };
  }
  let id = "bot-" + crypto.randomBytes(4).toString("hex");
  while (list.some((b) => b && b.id === id)) id = "bot-" + crypto.randomBytes(4).toString("hex");
  const now = clean(i.now) || new Date().toISOString();
  const record = {
    id,
    name,
    job: clean(i.job) || (engineLabel + " 外援"),
    description: clean(i.description),
    prompt: clean(i.prompt) || clean(i.description),
    avatar: "",
    tags: ["local-agent", engine],
    group: "",
    kind: spec.kind,
    engine: spec.engine,
    cwd: spec.cwd,
    permission: spec.permission,
    modelSource: spec.modelSource,
    model: spec.model,
    source: "local_agent",
    created_at: now,
    updated_at: now,
  };
  list.push(record);
  if (Array.isArray(loaded)) writeBots(botsPath, list);
  else { loaded.bots = list; writeBots(botsPath, loaded); }
  return { ok: true, mode: "local_agent_bot_create", bot: record };
}

module.exports = { createLocalAgentBot, readBots, writeBots };
