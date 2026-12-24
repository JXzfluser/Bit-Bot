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

/* 第 335 轮：把某个外援成员的可信档位改掉（群里被挡住之后要能就地提档）。
   只改这一个字段，别的规格一个都不碰：不动 cwd / engine / 名字 / 模型来源，
   也不顺手「修」用户填过的值。档位取值仍由 local_agent_bot 的白名单校验。 */
function updateLocalAgentPermission(input) {
  const i = input || {};
  const dataRoot = clean(i.dataRoot);
  if (!dataRoot) return { ok: false, error: "missing_data_root", message: "缺少数据目录，无法修改档位" };
  const botId = clean(i.botId);
  if (!botId) return { ok: false, error: "missing_bot_id", message: "缺少 Bot 标识" };
  const permission = clean(i.permission).toLowerCase();
  if (!specModule.PERMISSION_IDS.includes(permission)) {
    return { ok: false, error: "invalid_permission", message: "不支持的档位" };
  }
  const botsPath = path.join(dataRoot, "desktop", "bots.json");
  let loaded;
  try {
    loaded = readBots(botsPath);
  } catch (_) {
    return { ok: false, error: "bots_store_unreadable", message: "Bot 列表读取失败，本次没有写入" };
  }
  const list = Array.isArray(loaded) ? loaded : loaded.bots;
  const target = (list || []).find((b) => b && clean(b.id) === botId);
  if (!target) return { ok: false, error: "bot_not_found", message: "没有这个 Bot" };
  if (clean(target.kind) !== specModule.KIND_LOCAL_AGENT) {
    return { ok: false, error: "not_local_agent", message: "只有外援 Bot 有可调档位" };
  }
  const before = clean(target.permission) || "workspace";
  if (before === permission) {
    return { ok: true, mode: "local_agent_permission_unchanged", before, after: permission, bot: target };
  }
  target.permission = permission;
  target.updated_at = clean(i.now) || new Date().toISOString();
  try {
    if (Array.isArray(loaded)) writeBots(botsPath, list);
    else { loaded.bots = list; writeBots(botsPath, loaded); }
  } catch (err) {
    return { ok: false, error: "write_failed", message: String((err && err.message) || err) };
  }
  return { ok: true, mode: "local_agent_permission_update", before, after: permission, bot: target };
}

module.exports = { createLocalAgentBot, readBots, writeBots, updateLocalAgentPermission };
