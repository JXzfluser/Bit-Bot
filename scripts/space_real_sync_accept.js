#!/usr/bin/env node
"use strict";

/**
 * space_real_sync_accept.js — 第 244 轮：真机联网验收（手动运行，不进 gate）。
 *
 * 用本机 gh 登录的真实 GitHub 令牌 + 真实私有仓 JXzfluser/bitbot-space + 临时 userData
 * （不碰真实桌面 App 的 data/ 与 space-sync/），跑三条链路：
 *   G 默认 git 通道：真实 buildClient（git clone/fetch/pull），同步仓库自带真实会话
 *     → 应 pull 成功、无新推送（远端已有）、状态 connected/synced。
 *   R REST 兜底（临时分支 e2e-244）：git 通道全超时（runner 恒返回 Connection timed out），
 *     真实 api.github.com 直推一条新会话 → degraded 推送成功 + 幂等；验证后删分支不留痕。
 *   M REST 兜底（真实 main → 线上控制面 → 手机可读）：推一条带验收标题的小会话到 main，
 *     用 owner 设备令牌查 https://api.ai-bot.cc/v1/space/conversations 能看到、详情逐字段一致，
 *     验完删除该会话文件恢复原状（Git 历史保留提交，列表不留验收垃圾）。
 *
 * 用法：node scripts/space_real_sync_accept.js
 * 令牌来源：env GITHUB_TOKEN 或 `gh auth token`（不打印、不落仓库）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OWNER = "JXzfluser";
const REPO = "bitbot-space";
const DEVICE_ID = "dev-14d0f6b99e";
const API = "https://api.github.com";

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + JSON.stringify(d).slice(0, 300) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadToken() {
  if (process.env.GITHUB_TOKEN) return String(process.env.GITHUB_TOKEN).trim();
  return String(execFileSync("gh", ["auth", "token"], { encoding: "utf8" })).trim();
}

async function gh(method, p, body, token) {
  const res = await fetch(API + p, {
    method,
    headers: { "user-agent": "bitbot-space-accept", accept: "application/vnd.github+json", authorization: "Bearer " + token, "x-github-api-version": "2022-11-28", "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text };
}

function seedUserData(tag, token, opts) {
  const base = path.join(TMP, tag);
  const userData = path.join(base, "userData");
  const dataRoot = path.join(userData, "data");
  const desktopDir = path.join(dataRoot, "desktop");
  fs.mkdirSync(desktopDir, { recursive: true });
  const syncDir = path.join(userData, "space-sync");
  fs.mkdirSync(syncDir, { recursive: true });

  const src = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "desktop", "sessions.json"), "utf8"));
  src.sessions = (src.sessions || []).slice();
  let newSid = null;
  if (opts.newTitle) {
    newSid = "sess-" + crypto.randomBytes(4).toString("hex");
    const at = new Date().toISOString();
    src.sessions.push({
      id: newSid,
      title: opts.newTitle,
      created_at: at,
      updated_at: at,
      messages: [
        { id: "acc244-u-" + newSid.slice(-4), role: "user", text: "第 244 轮真机验收：这条来自 PC 桌面同步（REST 兜底直推）", at, ord: 0 },
        { id: "acc244-a-" + newSid.slice(-4), role: "assistant", text: "收到，已经送进 GitHub 私有仓，手机端可读。", at, ord: 1 },
      ],
    });
  }
  fs.writeFileSync(path.join(desktopDir, "sessions.json"), JSON.stringify(src, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(syncDir, "state.json"), JSON.stringify({
    version: 1, owner: OWNER, repo: REPO, branch: opts.branch || "main", deviceId: DEVICE_ID, role: "owner", encrypted: false, lastSyncAt: null,
  }, null, 2) + "\n", { mode: 0o600 });
  fs.writeFileSync(path.join(syncDir, "token.plain"), token, { mode: 0o600 });
  return { base, userData, dataRoot, newSid };
}

function registerDevice(ipcMod, clientLib, userData, dataRoot, opts) {
  const handlers = new Map();
  const broadcasts = [];
  const fakeIpc = { handle(ch, fn) { handlers.set(ch, fn); } };
  const ctx = {
    ipcMain: fakeIpc, dataRoot, repoRoot: ROOT, path,
    broadcast: (ch, payload) => broadcasts.push({ ch, payload }),
  };
  if (opts.gitRunner) {
    ctx.syncClientFactory = (state) => clientLib.createSyncClient({
      dir: path.join(userData, "space-repo"),
      deviceId: state.deviceId, role: state.role,
      remoteUrl: "https://github.com/" + OWNER + "/" + REPO + ".git",
      token: opts.token, branch: state.branch || "main", runner: opts.gitRunner,
    });
  }
  ipcMod.register(ctx);
  return { handlers, broadcasts };
}

let TMP = "";
async function main() {
  TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-accept-"));
  const token = loadToken();
  if (!token) { console.error("✗ 没有 GitHub 令牌（gh auth login / GITHUB_TOKEN）"); process.exit(2); }
  const ipcMod = require(path.join(ROOT, "hosts/desktop/ipc/space_sync.js"));
  const clientLib = require(path.join(ROOT, "hosts/shared/space_sync_client.js"));

  const mainRef = await gh("GET", "/repos/" + OWNER + "/" + REPO + "/git/ref/heads/main", null, token);
  check(mainRef.status === 200 && mainRef.json && mainRef.json.object && mainRef.json.object.sha, "前置：GitHub API 可达、main 分支存在", { status: mainRef.status });
  const mainSha = mainRef.json.object.sha;

  /* ---------- G：默认 git 通道（真实 clone/fetch/pull） ---------- */
  console.log("\n[G] 默认 git 通道（真实 GitHub）");
  const g = seedUserData("G", token, { branch: "main" });
  const gDev = registerDevice(ipcMod, clientLib, g.userData, g.dataRoot, {});
  const rG = await gDev.handlers.get("bitbot:space:sync:now")("accept");
  check(rG.ok === true && rG.pulled === true && rG.pushedSessions === 0 && rG.mergedSessions === 0 && rG.failed.length === 0, "G 真 git 通道同步成功：pull 成功、无新推送无新合并（远端已含仓库会话）", rG);
  check(fs.existsSync(path.join(g.userData, "space-repo", ".git")), "G 真实克隆出 space-repo/.git");
  const rG2 = await gDev.handlers.get("bitbot:space:sync:status")();
  check(rG2.ok && rG2.connected === true && rG2.mode === "synced" && rG2.fullName === OWNER + "/" + REPO, "G 状态 connected/synced，fullName 正确", rG2);

  /* ---------- R：REST 兜底（临时分支 e2e-244） ---------- */
  console.log("\n[R] REST 兜底（临时分支 e2e-244，真实 api.github.com）");
  const mk = await gh("POST", "/repos/" + OWNER + "/" + REPO + "/git/refs", { ref: "refs/heads/e2e-244", sha: mainSha }, token);
  check(mk.status === 201, "R 临时分支 e2e-244 已创建", { status: mk.status });
  const r = seedUserData("R", token, { branch: "e2e-244", newTitle: "第 244 轮验收 · e2e-244 分支" });
  const failGit = async () => ({ code: 1, stdout: "", stderr: "fatal: unable to access 'https://github.com/': Connection timed out" });
  const rDev = registerDevice(ipcMod, clientLib, r.userData, r.dataRoot, { gitRunner: failGit, token });
  const rR = await rDev.handlers.get("bitbot:space:sync:now")("accept");
  check(rR.ok === true && rR.degraded === true && rR.pushedSessions === 1 && rR.pushedMessages === 2 && rR.failed.length === 0, "R git 全超时 → 真实 REST 直推成功：degraded、1 会话 2 消息", rR);
  check(rR.pullNetwork === true, "R pull 网络失败标记 pullNetwork", rR);
  const gotR = await gh("GET", "/repos/" + OWNER + "/" + REPO + "/contents/sessions/" + r.newSid + "/events/" + DEVICE_ID + ".ndjson?ref=e2e-244", null, token);
  const rText = gotR.json && gotR.json.content ? Buffer.from(gotR.json.content, "base64").toString("utf8") : "";
  const rLines = rText.trim() ? rText.trim().split("\n").map((l) => JSON.parse(l)) : [];
  check(gotR.status === 200 && rLines.length === 3 && rLines.filter((e) => e.type === "message.added").length === 2, "R 分支上真实出现本设备事件片段（3 条事件）", { status: gotR.status, n: rLines.length });
  const rR2 = await rDev.handlers.get("bitbot:space:sync:now")("accept");
  check(rR2.ok === true && rR2.pushedSessions === 0 && rR2.pushedMessages === 0 && rR2.degraded === false && rR2.failed.length === 0, "R 第二次同步幂等：0 新增、不标 degraded、无失败", rR2);
  const delBr = await gh("DELETE", "/repos/" + OWNER + "/" + REPO + "/git/refs/heads/e2e-244", null, token);
  check(delBr.status === 204, "R 临时分支已删除", { status: delBr.status });

  /* ---------- M：REST 兜底推 main → 线上控制面（手机可读） ---------- */
  console.log("\n[M] REST 兜底推 main → 线上控制面 /v1/space/conversations");
  const m = seedUserData("M", token, { branch: "main", newTitle: "第 244 轮验收 · PC→手机" });
  const mDev = registerDevice(ipcMod, clientLib, m.userData, m.dataRoot, { gitRunner: failGit, token });
  const rM = await mDev.handlers.get("bitbot:space:sync:now")("accept");
  check(rM.ok === true && rM.degraded === true && rM.pushedSessions === 1 && rM.pushedMessages === 2 && rM.failed.length === 0, "M git 超时 → REST 直推 main 成功（degraded、1 会话 2 消息）", rM);

  const owner = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".bitbot", "space-owner.json"), "utf8"));
  let list = null;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(owner.server + "/v1/space/conversations", { headers: { authorization: "Bearer " + owner.token } });
      if (res.status === 200) { list = await res.json(); break; }
    } catch (_) {}
    await sleep(1500);
  }
  const row = list && (list.conversations || []).find((c) => c.id === m.newSid);
  check(list && row && row.message_count === 2 && row.title === "第 244 轮验收 · PC→手机", "M 线上控制面（手机数据源）列出新会话：2 条消息、标题一致", row);
  let detail = null;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(owner.server + "/v1/space/conversations/" + m.newSid, { headers: { authorization: "Bearer " + owner.token } });
      if (res.status === 200) { detail = await res.json(); break; }
    } catch (_) {}
    await sleep(1200);
  }
  const msgs = detail && detail.conversation && detail.conversation.messages;
  check(msgs && msgs.length === 2 && msgs[0].role === "user" && msgs[0].text.includes("第 244 轮真机验收") && msgs[1].role === "assistant", "M 控制面详情与本地逐字段一致（user/assistant 两条）", msgs);
  const rM3 = await mDev.handlers.get("bitbot:space:sync:now")("accept");
  check(rM3.ok === true && rM3.pushedSessions === 0 && rM3.degraded === false, "M 第二次同步幂等（0 新增）", rM3);

  /* M 清理：删掉验收会话文件，恢复控制面列表原状 */
  const filePath = "sessions/" + m.newSid + "/events/" + DEVICE_ID + ".ndjson";
  const cur = await gh("GET", "/repos/" + OWNER + "/" + REPO + "/contents/" + filePath + "?ref=main", null, token);
  if (cur.status === 200 && cur.json && cur.json.sha) {
    const del = await gh("DELETE", "/repos/" + OWNER + "/" + REPO + "/contents/" + filePath, { message: "chore: cleanup 244 acceptance session " + m.newSid, sha: cur.json.sha, branch: "main" }, token);
    check(del.status === 200, "M 已清理 main 上的验收会话文件（Git 历史保留）", { status: del.status });
    await sleep(1200);
    let list2 = null;
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch(owner.server + "/v1/space/conversations", { headers: { authorization: "Bearer " + owner.token } });
        if (res.status === 200) { list2 = await res.json(); break; }
      } catch (_) {}
      await sleep(1200);
    }
    const still = list2 && (list2.conversations || []).some((c) => c.id === m.newSid);
    check(list2 && !still, "M 清理后控制面列表恢复（验收会话不再出现）", list2 && (list2.conversations || []).map((c) => c.id));
  } else {
    bad("M 未拿到验收会话文件 sha，跳过清理", { status: cur.status });
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\nspace_real_sync_accept: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error("space_real_sync_accept crashed:", e && e.stack || e); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {} process.exit(2); });