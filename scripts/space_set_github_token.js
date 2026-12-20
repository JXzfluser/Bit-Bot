#!/usr/bin/env node
"use strict";

/**
 * space_set_github_token.js — 第 242 轮：把「手机只读代理」要用的 GitHub 只读令牌交给控制面。
 *
 * 用法：
 *   node scripts/space_set_github_token.js --from-gh                 # 用本机 gh CLI 已登录的令牌
 *   node scripts/space_set_github_token.js --token <PAT>             # 显式给一个（推荐 fine-grained 只读 Contents）
 *   node scripts/space_set_github_token.js --show                    # 只看配置状态（不写）
 * 可选：--server https://api.ai-bot.cc  --owner-file ~/.bitbot/space-owner.json
 *
 * 安全：令牌不打印、不进日志、不落到仓库；只经 HTTPS 发给自己的控制面（/v1/space/github-token，
 * 要求 owner 设备 + write scope）。服务端校验仓库可读后才落盘（dataDir/github.json 0600），失败不落盘。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

function argOf(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : dflt;
}
const has = (name) => process.argv.includes(name);

const server = String(argOf("--server", process.env.BITBOT_CONTROL_URL || "https://api.ai-bot.cc")).replace(/\/+$/, "");
const ownerFile = argOf("--owner-file", path.join(os.homedir(), ".bitbot", "space-owner.json"));

function ownerToken() {
  if (process.env.BITBOT_OWNER_TOKEN) return String(process.env.BITBOT_OWNER_TOKEN);
  try {
    const j = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
    if (j && typeof j.token === "string" && j.token) return j.token;
  } catch (_) { /* fallthrough */ }
  return "";
}
function ghToken() {
  if (process.env.BITBOT_GITHUB_READ_TOKEN) return String(process.env.BITBOT_GITHUB_READ_TOKEN);
  return String(execFileSync("gh", ["auth", "token"], { encoding: "utf8" })).trim();
}

async function callOnce(method, p, body, token) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(server + p, {
      method,
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { json = null; }
    return { status: res.status, json, text };
  } finally { clearTimeout(timer); }
}

/* 公网走 Cloudflare 隧道，偶发单次超时：非幂等 POST 只在「明确没拿到响应」时重试一次。 */
async function call(method, p, body, token) {
  let lastErr = null;
  for (let i = 0; i < 2; i++) {
    try { return await callOnce(method, p, body, token); }
    catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("network");
}

(async () => {
  const ot = ownerToken();
  if (!ot) {
    console.error("✗ 找不到 owner 设备令牌：请先在本机完成控制面登录（~/.bitbot/space-owner.json），或设 BITBOT_OWNER_TOKEN");
    process.exit(2);
  }
  if (has("--show") || (!has("--from-gh") && !has("--token") && !process.env.BITBOT_GITHUB_READ_TOKEN)) {
    const r = await call("GET", "/v1/space/github-token", null, ot);
    if (r.status !== 200) { console.error("✗ 查配置失败 HTTP " + r.status + " " + (r.json && r.json.error || "")); process.exit(1); }
    console.log(r.json.configured ? "✓ 手机读取已开启 · 仓库 " + r.json.repo + " · 配置于 " + r.json.configured_at : "· 手机读取尚未开启（configured:false）");
    process.exit(0);
  }
  let token = "";
  try {
    token = has("--from-gh") ? ghToken() : String(argOf("--token", process.env.BITBOT_GITHUB_READ_TOKEN || ""));
  } catch (_) { token = ""; }
  token = token.trim();
  if (!token) { console.error("✗ 没有可用的 GitHub 令牌（--token 或 gh auth login 后再 --from-gh）"); process.exit(2); }
  const r = await call("POST", "/v1/space/github-token", { token }, ot);
  if (r.status !== 200 || !r.json || !r.json.ok) {
    console.error("✗ 授权失败 HTTP " + r.status + " " + ((r.json && r.json.error) || "unknown"));
    process.exit(1);
  }
  console.log("✓ 已开启手机读取：仓库 " + r.json.repo + (r.json.private ? "（私有）" : "（公开）") + " · 配置于 " + r.json.configured_at);
  try {
    const st = await call("GET", "/v1/space/conversations", null, ot);
    if (st.status === 200 && st.json && st.json.ok) console.log("✓ 自检：能读到 " + (st.json.conversations || []).length + " 条对话");
    else console.log("· 自检未通过：HTTP " + st.status + " " + ((st.json && st.json.error) || ""));
  } catch (_) { /* best effort */ }
})().catch((e) => { console.error("✗ " + (e && e.message || e)); process.exit(1); });
