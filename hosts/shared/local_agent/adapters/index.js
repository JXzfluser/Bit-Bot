"use strict";

/**
 * adapters/index.js — 引擎适配器登记表。
 * 新增引擎只在这里挂一行；不支持/未安装的引擎返回 null，由房间运行时给出
 * 明确错误，绝不把内置 Bot 的回合偷偷当成外援执行。
 */

const claude = require("./claude");
const codex = require("./codex");
const pi = require("./pi");
const opencode = require("./opencode");

const FACTORIES = {
  claude,
  codex,
  pi,
  opencode,
};

function supportedEngines() {
  return Object.keys(FACTORIES);
}

function adapterFor(engine, opts) {
  const id = String(engine || "").trim().toLowerCase();
  const mod = FACTORIES[id];
  if (!mod || typeof mod.createAdapter !== "function") return null;
  return mod.createAdapter(opts || {});
}

module.exports = { adapterFor, supportedEngines, FACTORIES };
