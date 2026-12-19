#!/usr/bin/env node
"use strict";

/**
 * first_run_setup_audit.js — 首启配置引导 readiness 只读审计（第 174 轮）。
 *
 * 用途：回答产品落地前的事实问题——当前机器模型、公众号连接、稿件是否就绪；
 * 不写配置、不回显密钥、不联网、不要求终端操作。
 *
 * 与门禁的区别：本脚本是产品验收前的诊断/账本，不新增“检查别的门禁”的元门；
 * 桌面端真实首启流程仍需在后续轮次接渲染层并做 CDP 真机复验。
 *
 * 用法：
 *   node scripts/first_run_setup_audit.js
 *   node scripts/first_run_setup_audit.js --json
 *   BITBOT_DATA_ROOT=/tmp/bitbot-data node scripts/first_run_setup_audit.js --json
 *   node scripts/first_run_setup_audit.js --fixture model|channel|empty --json
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function parseArgs(argv) {
  const out = { json: false, fixture: "", dataRoot: process.env.BITBOT_DATA_ROOT || path.join(REPO, "data") };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--fixture") out.fixture = argv[++i];
    else if (a === "--data-root") out.dataRoot = argv[++i];
  }
  if (!["", "model", "channel", "empty"].includes(out.fixture)) {
    throw new Error(`未知首启夹具：${out.fixture}`);
  }
  return out;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
}

function buildFixtureRoot(scenario) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-first-run-"));
  const now = new Date().toISOString();
  if (scenario === "channel" || scenario === "empty") {
    writeJson(path.join(root, "llm", "active.json"), {
      provider_id: "deepseek",
      base_url: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      updated_at: now,
    });
  }
  if (scenario === "empty") {
    writeJson(path.join(root, "desktop", "connections.json"), {
      version: 1,
      items: {
        wechat_mp: {
          config: { appid: "wx-fixture-account", dry_run: false, group_confirm: true },
          updated_at: now,
        },
      },
    });
    writeJson(path.join(root, "desktop", "connection-secrets.json"), {
      wechat_mp: { secret: "fixture-local-secret" },
    });
  }
  return root;
}

function loadEnv() {
  const merged = {};
  for (const file of [path.join(REPO, "hosts/desktop/.env.local"), path.join(REPO, ".env.local")]) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq <= 0) continue;
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (k) merged[k] = v;
    }
  }
  return Object.assign(merged, process.env);
}

function nonEmpty(v) {
  return String(v || "").trim().length > 0;
}

function llmStatus(env, dataRoot) {
  const active = readJson(path.join(dataRoot, "llm", "active.json"), null) || {};
  const activeProfile = {
    provider: active.provider_id || active.provider || "",
    base_url: active.base_url || "",
    model: active.model || "",
  };
  const envProfile = {
    provider: env.BITBOT_LLM_PROVIDER || "",
    base_url: env.BITBOT_LLM_BASE_URL || "",
    model: env.BITBOT_LLM_MODEL || "",
  };
  const profile = activeProfile.provider && activeProfile.model ? activeProfile : envProfile;
  const keyPresent = Boolean(
    env.BITBOT_LLM_API_KEY ||
      env.BITBOT_LLM_AGNES_API_KEY ||
      env.BITBOT_LLM_QWEN_API_KEY ||
      env.BITBOT_LLM_MOON_KEY ||
      env.BITBOT_LLM_MINIMAX_KEY,
  );
  const missing = [];
  if (!nonEmpty(profile.provider)) missing.push("provider");
  if (!nonEmpty(profile.base_url)) missing.push("base_url");
  if (!nonEmpty(profile.model)) missing.push("model");
  if (!keyPresent) missing.push("api_key");

  return {
    configured: missing.length === 0,
    source: activeProfile.provider && activeProfile.model ? "active.json" : envProfile.provider ? "env.local" : "none",
    profile,
    key_present: keyPresent,
    missing,
  };
}

function wechatStatus(env, dataRoot) {
  const conn = readJson(path.join(dataRoot, "desktop", "connections.json"), {}) || {};
  const secrets = readJson(path.join(dataRoot, "desktop", "connection-secrets.json"), {}) || {};
  const config = (conn.items && conn.items.wechat_mp && conn.items.wechat_mp.config) || {};
  const secretEntry = secrets.wechat_mp || {};
  const appid = nonEmpty(config.appid) ? config.appid : env.BITBOT_WX_MP_APPID;
  const secret = nonEmpty(secretEntry.secret) ? secretEntry.secret : env.BITBOT_WX_MP_SECRET;
  const missing = [];
  if (!nonEmpty(appid)) missing.push("appid");
  if (!nonEmpty(secret)) missing.push("secret");

  return {
    configured: missing.length === 0,
    source: nonEmpty(config.appid) ? "connections.json" : env.BITBOT_WX_MP_APPID ? "env.local" : "none",
    appid_present: nonEmpty(appid),
    secret_present: nonEmpty(secret),
    missing,
    dry_run: Boolean(config.dry_run),
  };
}

function contentBuckets(dataRoot) {
  const result = {
    total: 0,
    draft_box: 0,
    local_ready: 0,
    broken: 0,
    writing: 0,
    published: 0,
    removed: 0,
    rows: [],
  };
  let pipe;
  try {
    pipe = require(path.join(REPO, "hosts/shared/wechat_pipeline.js")).createWechatPipeline({ dataRoot });
  } catch (err) {
    result.error = String((err && err.message) || err);
    return result;
  }

  const rows = pipe.listArticles().map((a) => pipe.describeArticle(a));
  for (const row of rows) {
    result.total += 1;
    const status = String(row.status || "");
    if (status === "已在微信草稿箱") result.draft_box += 1;
    else if (status === "本机已排版" || status === "本机待发") result.local_ready += 1;
    else if (status === "箱里那版缺件" || status === "审稿没过") result.broken += 1;
    else if (status === "已发布") result.published += 1;
    else if (status === "已从草稿箱移除") result.removed += 1;
    else result.writing += 1;
    result.rows.push({ id: row.id, title: row.title, status, who: row.who });
  }
  return result;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let dataRoot = args.dataRoot;
  let env = loadEnv();
  if (args.fixture) {
    dataRoot = buildFixtureRoot(args.fixture);
    env = args.fixture === "model" ? {} : { BITBOT_LLM_API_KEY: "fixture-local-key" };
  }
  const llm = llmStatus(env, dataRoot);
  const wechat = wechatStatus(env, dataRoot);
  const content = contentBuckets(dataRoot);

  let state = "ready";
  if (!llm.configured) state = "setup-model";
  else if (!wechat.configured) state = "setup-channel";
  else if (!content.total) state = "empty-content";

  const gaps = [];
  for (const field of llm.missing) gaps.push(`模型缺 ${field}`);
  for (const field of wechat.missing) gaps.push(`公众号缺 ${field}`);
  if (!content.total) gaps.push("本机没有稿件；首启需要引导写下一篇或选择选题");

  const report = {
    round: 178,
    audited_at: new Date().toISOString(),
    data_root: dataRoot,
    fixture: args.fixture || null,
    fixture_verified: Boolean(args.fixture),
    state,
    llm,
    wechat,
    content,
    gaps,
    acceptance: [
      {
        id: "AR-01",
        label: "干净首启直接落在今天屏，不要求打开终端、仓库或命令行",
        checked: false,
        note: "待桌面渲染层接首启空态；本审计只核对配置事实。",
      },
      {
        id: "AR-02",
        label: "模型未配置时，首屏给出模型凭证配置入口，并能说明缺哪一项",
        checked: false,
        note: "CLI model 夹具已复现模型缺项；待 Electron CDP 复验模型面板跳转。",
      },
      {
        id: "AR-03",
        label: "公众号未配置时，首屏给出 AppID/Secret 入口，并区分未配置、IP 白名单、dry-run",
        checked: false,
        note: "CLI channel 夹具已复现缺 AppID/Secret；IP 白名单与 dry-run 分支仍需 doctor/CDP 复验。",
      },
      {
        id: "AR-04",
        label: "无稿件时，今天屏给“写下一篇”主动作；不展示空数字和内部状态码",
        checked: false,
        note: "CLI empty 夹具已复现无稿件分类；工作台“写下一篇”预填仍需 CDP 复验。",
      },
      {
        id: "AR-05",
        label: "配置成功后，工作台事实与稿件列表来自既有真实接口，不伪造已连接/已发",
        checked: false,
        note: "接入时必须复用 wx.board / wx.article / describeArticle 同一数据源。",
      },
    ],
  };

  if (args.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    return;
  }

  const stateText = {
    "setup-model": "缺模型配置",
    "setup-channel": "缺公众号配置",
    "empty-content": "配置完成但还没有稿件",
    ready: "主路径配置就绪",
  }[state];
  process.stdout.write(`首启配置审计：${stateText}\n`);
  process.stdout.write(`模型：${llm.configured ? "已配置" : "未配置"}（来源：${llm.source}；缺：${llm.missing.join("、") || "无"}）\n`);
  process.stdout.write(`公众号：${wechat.configured ? "已配置" : "未配置"}（来源：${wechat.source}；缺：${wechat.missing.join("、") || "无"}；dry_run=${wechat.dry_run}）\n`);
  process.stdout.write(`稿件：${content.total} 篇（草稿箱 ${content.draft_box} / 本机已排版 ${content.local_ready} / 缺件 ${content.broken} / 还在写 ${content.writing} / 已发布 ${content.published} / 移除 ${content.removed}）\n`);
  if (gaps.length) {
    process.stdout.write(`待补：\n`);
    for (const gap of gaps) process.stdout.write(`- ${gap}\n`);
  }
  process.stdout.write(`JSON：node scripts/first_run_setup_audit.js --json\n`);
}

main();
