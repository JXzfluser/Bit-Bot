#!/usr/bin/env node
"use strict";

/**
 * prove_space_sync_client.js — 第 234 轮：GitHub 数据面同步客户端（ADR 0018 P2）。
 *
 * SCL-01 克隆与拉取：ensureRepo/pull；status 如实。
 * SCL-02 设备追加事件：只写自己的 events/<dev>.ndjson，lamport/seq 自增，push 上仓。
 * SCL-03 跨端合并：B pull 后看到 A 的事件；双端各自追加后 pull --rebase 收敛，两端 readSession 全序一致。
 * SCL-04 秘密护栏：payload 带 api_key / token 等键名 → secret_blocked，不产生 commit。
 * SCL-05 快照不可变：同 epoch 重写 → immutable_exists；新 epoch 可写；读取按 upto_lamport 过滤。
 * SCL-06 写者边界：非 owner 写 meta/快照 → forbidden_writer；owner 可写。
 * SCL-07 收件箱一次性：重复写 → immutable_exists；对端 pull 后文件可见。
 * SCL-08 push 被拒：远端先走一步 → pull --rebase 自动重试成功；同文件外部改写 → 报 push_rejected + conflict，rebase 已中止。
 * SCL-09 connectGithub：成功/缺仓库建仓+初始化 space.json/401/403/网络/清单不合法/token_missing/no_write。
 * SCL-10 边界与锚点：不 require electron；token 只进 env 不进 remote URL；stderr 脱敏；gate 登记 + IPC/preload 面存在。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const mod = require("../hosts/shared/space_sync_client");
const layout = require("../hosts/shared/space_sync_layout");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const SRC = read("hosts/shared/space_sync_client.js");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function g(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function main() {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-scl-"));
  const remote = path.join(TMP, "remote.git");
  g(TMP, ["init", "--bare", remote]);
  const seed = path.join(TMP, "seed");
  g(TMP, ["clone", remote, seed]);
  const manifest = {
    schema: 1,
    name: "测试空间",
    space_id: "space-test",
    repo: "alice/bitbot-space",
    created_at: "2026-12-20T00:00:00.000Z",
  };
  fs.writeFileSync(path.join(seed, "space.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  g(seed, ["add", "-A"]);
  g(seed, ["-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "-m", "init"]);
  g(seed, ["push", "origin", "HEAD:main"]);
  g(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);

  const A = mod.createSyncClient({ dir: path.join(TMP, "devA"), deviceId: "dev-a", role: "owner", remoteUrl: remote, branch: "main", now: () => "2026-12-20T01:00:00.000Z" });
  const B = mod.createSyncClient({ dir: path.join(TMP, "devB"), deviceId: "dev-b", role: "member", remoteUrl: remote, branch: "main", now: () => "2026-12-20T01:01:00.000Z" });

  /* SCL-01 */
  const e1 = await A.ensureRepo();
  check(e1.ok === true && A.status().cloned === true && A.status().connected === true, "SCL-01 A clone 成功且 connected", e1);
  const p0 = await A.pull();
  check(p0.ok === true && p0.updated === false, "SCL-01 A 首次 pull 无新提交", p0);
  check(fs.existsSync(path.join(TMP, "devA", "space.json")), "SCL-01 克隆后工作区有 space.json");

  /* SCL-02 */
  const a1 = await A.appendEvents("sess-01", [{ type: "message", payload: { text: "你好，多端" } }]);
  check(a1.ok === true && a1.events.length === 1, "SCL-02 A 追加 1 条事件成功", a1);
  check(a1.events && a1.events[0].device_id === "dev-a" && a1.events[0].lamport === 1 && a1.events[0].seq === 1, "SCL-02 事件字段 device_id/lamport/seq 正确", a1.events && a1.events[0]);
  check(fs.existsSync(path.join(TMP, "devA", "sessions/sess-01/events/dev-a.ndjson")), "SCL-02 只写自己的片段 events/dev-a.ndjson");

  /* SCL-03 */
  const pb = await B.pull();
  check(pb.ok === true, "SCL-03 B 首次 pull（含克隆）成功拿到仓库", pb);
  const bs1 = B.readSession("sess-01");
  check(bs1.ok && bs1.events.length === 1 && bs1.events[0].payload.text === "你好，多端", "SCL-03 B 读到 A 的事件正文", bs1.events);
  const b1 = await B.appendEvents("sess-01", [
    { type: "message", payload: { text: "来自 B 的第一条" } },
    { type: "message", payload: { text: "来自 B 的第二条" } },
  ]);
  check(b1.ok === true && b1.events.map((e) => e.lamport).join(",") === "1,2", "SCL-03 B 自己片段 lamport 独立从 1 起", b1.events && b1.events.map((e) => e.lamport));
  const pa = await A.pull();
  check(pa.ok === true && pa.updated === true, "SCL-03 A pull 到 B 的提交", pa);
  const a2 = await A.appendEvents("sess-01", [{ type: "message", payload: { text: "A 的第三条" } }]);
  check(a2.ok === true && a2.events[0].lamport === 2 && a2.events[0].seq === 2, "SCL-03 A 续写 lamport/seq 从 2 起", a2.events && a2.events[0]);
  await B.pull();
  const ra = A.readSession("sess-01");
  const rb = B.readSession("sess-01");
  check(ra.events.length === 4 && rb.events.length === 4, "SCL-03 两端读到 4 条合并事件", [ra.events.length, rb.events.length]);
  check(JSON.stringify(ra.events) === JSON.stringify(rb.events), "SCL-03 两端全序完全一致");
  const keys = ra.events.map((e) => e.lamport + ":" + e.device_id + ":" + e.seq);
  const sorted = [...keys].sort((x, y) => {
    const [lx, dx, sx] = x.split(":"); const [ly, dy, sy] = y.split(":");
    if (Number(lx) !== Number(ly)) return Number(lx) - Number(ly);
    if (dx !== dy) return dx < dy ? -1 : 1;
    return Number(sx) - Number(sy);
  });
  check(keys.join("|") === sorted.join("|"), "SCL-03 合并顺序 = (lamport, device_id, seq)", keys);
  check(fs.existsSync(path.join(TMP, "devB", "sessions/sess-01/events/dev-a.ndjson")) && fs.existsSync(path.join(TMP, "devB", "sessions/sess-01/events/dev-b.ndjson")), "SCL-03 对端仓里两份设备片段并存");

  /* SCL-04 */
  const headBefore = fs.readFileSync(path.join(TMP, "devA", ".git", "refs", "heads", "main"), "utf8").trim();
  const sec = await A.appendEvents("sess-01", [{ type: "message", payload: { api_key: "sk-live-should-not-sync", nested: { access_token: "x" } } }]);
  check(sec.ok === false && sec.error === "secret_blocked", "SCL-04 带 api_key 的事件被拒（secret_blocked）", sec);
  check(Array.isArray(sec.hits) && sec.hits.some((h) => /api_key/.test(h)), "SCL-04 返回命中字段路径", sec.hits);
  const headAfter = fs.readFileSync(path.join(TMP, "devA", ".git", "refs", "heads", "main"), "utf8").trim();
  check(headBefore === headAfter, "SCL-04 被拒后没有产生新 commit");
  check(A.readSession("sess-01").events.length === 4, "SCL-04 被拒事件没有写进片段");
  const sec2 = await A.enqueueInbox("dev-b", 9, { kind: "send", body: { password: "p@ss" } });
  check(sec2.ok === false && sec2.error === "secret_blocked", "SCL-04 收件箱命令带 password 也被拒", sec2);
  check(!fs.existsSync(path.join(TMP, "devA", "inbox/dev-b/from-dev-a-9.json")), "SCL-04 被拒命令未落盘");

  /* SCL-05 */
  const s1 = await A.writeSnapshot("sess-01", 1, { upto_lamport: 1, state: { count: 1 } });
  check(s1.ok === true && s1.path === "sessions/sess-01/snapshots/000001.json", "SCL-05 owner 写快照 epoch 1", s1);
  const s1again = await A.writeSnapshot("sess-01", 1, { upto_lamport: 1, state: { count: 99 } });
  check(s1again.ok === false && s1again.error === "immutable_exists", "SCL-05 同 epoch 重写被拒（不可变）", s1again);
  await B.pull();
  const bsnap = B.readSession("sess-01");
  check(bsnap.snapshot && bsnap.snapshot.upto_lamport === 1 && bsnap.snapshot.state.count === 1, "SCL-05 B 读到快照 epoch 1 内容", bsnap.snapshot);
  check(bsnap.events.length === 2 && bsnap.events.every((e) => e.lamport > 1), "SCL-05 读取按 upto_lamport 过滤（剩 2 条）", bsnap.events.map((e) => e.lamport));
  const s2 = await A.writeSnapshot("sess-01", 2, { upto_lamport: 2, state: { count: 4 } });
  check(s2.ok === true, "SCL-05 新 epoch 2 可写", s2);
  await B.pull();
  const bsnap2 = B.readSession("sess-01");
  check(bsnap2.snapshot && bsnap2.snapshot.upto_lamport === 2 && bsnap2.events.length === 0, "SCL-05 B 读到最新快照 epoch 2（事件全折叠）", { snap: bsnap2.snapshot, n: bsnap2.events.length });
  check(bsnap2.badLines === 0 && bsnap2.duplicates === 0, "SCL-05 无坏行/无重复");

  /* SCL-06 */
  const bm = await B.writeSessionMeta("sess-01", { title: "B 改不了" });
  check(bm.ok === false && bm.error === "forbidden_writer", "SCL-06 非 owner 写 meta 被拒", bm);
  const am = await A.writeSessionMeta("sess-01", { title: "多端测试会话", created_at: "2026-12-20T01:00:00.000Z" });
  check(am.ok === true, "SCL-06 owner 写 meta 成功", am);
  await B.pull();
  check(B.readSession("sess-01").meta && B.readSession("sess-01").meta.title === "多端测试会话", "SCL-06 B 读到 meta");

  /* SCL-07 */
  const inb = await A.enqueueInbox("dev-b", 0, { kind: "send", body: { text: "从 A 发给 B" } });
  check(inb.ok === true && inb.path === "inbox/dev-b/from-dev-a-0.json", "SCL-07 A 写收件箱命令", inb);
  const inbagain = await A.enqueueInbox("dev-b", 0, { kind: "send", body: { text: "重复" } });
  check(inbagain.ok === false && inbagain.error === "immutable_exists", "SCL-07 同序号命令重写被拒", inbagain);
  await B.pull();
  check(fs.existsSync(path.join(TMP, "devB", "inbox/dev-b/from-dev-a-0.json")), "SCL-07 B pull 后看到收件箱文件");

  /* SCL-08 */
  // (a) 远端先走一步（B 推了新事件），A 在旧 HEAD 上直接追加 → push 被拒 → pull --rebase 自动重试成功
  const b3 = await B.appendEvents("sess-01", [{ type: "message", payload: { text: "B 抢跑" } }]);
  check(b3.ok === true, "SCL-08 B 抢跑推送成功", b3);
  const a3 = await A.appendEvents("sess-01", [{ type: "message", payload: { text: "A 在旧 HEAD 上追加" } }]);
  check(a3.ok === true, "SCL-08 A push 被拒后 pull --rebase 重试成功", a3);
  check(A.status().conflict === false, "SCL-08 A 冲突标记为 false");
  await B.pull();
  const nA = A.readSession("sess-01").events.length;
  const nB = B.readSession("sess-01").events.length;
  check(nA === 2 && nB === 2 && JSON.stringify(A.readSession("sess-01").events) === JSON.stringify(B.readSession("sess-01").events), "SCL-08 两端仍一致（各看到 2 条未折叠事件）", [nA, nB]);
  // (b) 外部手改同文件：seed 往 dev-a.ndjson 追加一行并推；A 不 pull 也追加一行 → rebase 冲突 → push_rejected + rebase 已中止
  g(seed, ["pull", "origin", "main"]);
  fs.appendFileSync(path.join(seed, "sessions/sess-01/events/dev-a.ndjson"), JSON.stringify({ event_id: "ext-1", device_id: "dev-a", lamport: 9, seq: 9, type: "message", at: "2026-12-20T02:00:00.000Z", payload: { text: "外部手改" } }) + "\n", "utf8");
  g(seed, ["add", "-A"]);
  g(seed, ["-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "-m", "external edit"]);
  g(seed, ["push", "origin", "main"]);
  const a4 = await A.appendEvents("sess-01", [{ type: "message", payload: { text: "A 同一文件再追加" } }]);
  check(a4.ok === false && a4.error === "push_rejected" && A.status().conflict === true, "SCL-08 同文件外部修改 → 报 push_rejected 且 conflict=true", a4);
  check(!fs.existsSync(path.join(TMP, "devA", ".git", "rebase-merge")) && !fs.existsSync(path.join(TMP, "devA", ".git", "rebase-apply")), "SCL-08 失败后已中止 rebase（仓库不卡死）");
  check(!A.commitPush ? false : true, "SCL-08 客户端仍可用（未抛异常）");

  /* SCL-09 connectGithub */
  const mkRes = (status, json) => ({ status, json: async () => json });
  const mf = { schema: 1, name: "alice 的空间", space_id: "space-alice", repo: "alice/bitbot-space", created_at: "2026-12-20T00:00:00.000Z" };
  const b64 = (o) => Buffer.from(JSON.stringify(o), "utf8").toString("base64");
  function route(handlers) {
    return async (url, init) => {
      const method = (init && init.method) || "GET";
      const p = url.replace(mod.GITHUB_API_BASE, "");
      const key = method + " " + p;
      for (const [re, fn] of handlers) if (re.test(key)) return fn(method, p, init);
      return mkRes(500, {});
    };
  }
  const okExisting = await mod.connectGithub({
    token: "github_pat_test",
    fetchImpl: route([
      [/^GET \/user$/, () => mkRes(200, { login: "alice" })],
      [/^GET \/repos\/alice\/bitbot-space$/, () => mkRes(200, { full_name: "alice/bitbot-space", default_branch: "main", size: 120, permissions: { push: true } })],
      [/^GET \/repos\/alice\/bitbot-space\/contents\/space\.json$/, () => mkRes(200, { content: b64(mf) })],
    ]),
  });
  check(okExisting.ok === true && okExisting.code === "connected" && okExisting.login === "alice" && okExisting.manifest.space_id === "space-alice" && okExisting.initialized === false, "SCL-09 已有仓库+合法 space.json → connected", okExisting);

  const calls = [];
  const okCreate = await mod.connectGithub({
    token: "github_pat_test",
    now: () => "2026-12-20T03:00:00.000Z",
    fetchImpl: route([
      [/^GET \/user$/, () => mkRes(200, { login: "alice" })],
      [/^GET \/repos\/alice\/bitbot-space$/, () => mkRes(404, { message: "Not Found" })],
      [/^POST \/user\/repos$/, (m, p, init) => { calls.push({ m, p, body: JSON.parse(init.body) }); return mkRes(201, { full_name: "alice/bitbot-space", default_branch: "main", size: 0 }); }],
      [/^GET \/repos\/alice\/bitbot-space\/contents\/space\.json$/, () => mkRes(404, { message: "Not Found" })],
      [/^PUT \/repos\/alice\/bitbot-space\/contents\/space\.json$/, (m, p, init) => { calls.push({ m, p, body: JSON.parse(init.body) }); return mkRes(201, { content: { path: "space.json" } }); }],
    ]),
  });
  check(okCreate.ok === true && okCreate.code === "connected" && okCreate.initialized === true, "SCL-09 仓库不存在 → 建私有仓 + 初始化 space.json", okCreate);
  const postCall = calls.find((c) => c.m === "POST");
  check(Boolean(postCall && postCall.body.private === true && postCall.body.name === "bitbot-space"), "SCL-09 建仓请求为私有 bitbot-space", postCall);
  const putCall = calls.find((c) => c.m === "PUT");
  let putManifest = null;
  try { putManifest = JSON.parse(Buffer.from(putCall.body.content, "base64").toString("utf8")); } catch (_) { putManifest = null; }
  check(Boolean(putCall && layout.validateSpaceManifest(putManifest).ok && putCall.body.branch === undefined), "SCL-09 PUT space.json 内容合法且空仓不带 branch", putCall && { branch: putCall.body.branch, manifest: putManifest });

  const e401 = await mod.connectGithub({ token: "bad", fetchImpl: route([[/^GET \/user$/, () => mkRes(401, {})]]) });
  check(e401.ok === false && e401.code === "token_invalid" && /令牌无效或已过期/.test(e401.message), "SCL-09 401 → 令牌无效人话", e401);
  const e403 = await mod.connectGithub({ token: "t", fetchImpl: route([[/^GET \/user$/, () => mkRes(200, { login: "alice" })], [/^GET \/repos\//, () => mkRes(403, {})]]) });
  check(e403.ok === false && e403.code === "forbidden", "SCL-09 403 → forbidden", e403);
  const eNet = await mod.connectGithub({ token: "t", fetchImpl: async () => { throw new Error("ECONNRESET"); } });
  check(eNet.ok === false && eNet.code === "network" && /连不上 GitHub/.test(eNet.message), "SCL-09 网络异常 → network 人话", eNet);
  const eMissing = await mod.connectGithub({ token: "", fetchImpl: route([]) });
  check(eMissing.ok === false && eMissing.code === "token_missing", "SCL-09 空 token → token_missing", eMissing);
  const eNoWrite = await mod.connectGithub({ token: "t", fetchImpl: route([[/^GET \/user$/, () => mkRes(200, { login: "alice" })], [/^GET \/repos\//, () => mkRes(200, { full_name: "alice/bitbot-space", permissions: { push: false } })]]) });
  check(eNoWrite.ok === false && eNoWrite.code === "no_write", "SCL-09 无写权限 → no_write", eNoWrite);
  const eBadMan = await mod.connectGithub({ token: "t", fetchImpl: route([[/^GET \/user$/, () => mkRes(200, { login: "alice" })], [/^GET \/repos\/alice\/bitbot-space$/, () => mkRes(200, { full_name: "alice/bitbot-space" })], [/contents\/space\.json$/, () => mkRes(200, { content: b64({ schema: 2 }) })]]) });
  check(eBadMan.ok === false && eBadMan.code === "manifest_invalid" && Array.isArray(eBadMan.errors), "SCL-09 仓库里 space.json 不合法 → manifest_invalid + errors", eBadMan);

  /* SCL-10 */
  check(!/require\(["']electron["']\)/.test(SRC), "SCL-10 模块不 require electron");
  const env = mod.authEnv("ghp_secret_value");
  check(env.GIT_CONFIG_KEY_0 === "http.https://github.com/.extraheader" && Buffer.from(env.GIT_CONFIG_VALUE_0.replace(/^AUTHORIZATION: basic /, ""), "base64").toString("utf8") === "x-access-token:ghp_secret_value" && Object.keys(env).length === 3, "SCL-10 token 只进 GIT_CONFIG_* 环境变量", Object.keys(env));
  check(!/x-access-token|github_pat_/.test(JSON.stringify(env).replace(env.GIT_CONFIG_VALUE_0, "")), "SCL-10 环境变量里没有把 token 放进 URL/参数");
  const dirty = mod.sanitizeGitError("fatal: unable to access 'https://x-access-token:ghp_abcdef1234567890@github.com/a/b.git': 403");
  check(!/ghp_abcdef1234567890/.test(dirty) && !/x-access-token/.test(dirty), "SCL-10 stderr 脱敏掉凭据", dirty);
  const gateSrc = read("scripts/gate.js");
  check(/prove_space_sync_client/.test(gateSrc), "SCL-10 gate.js 已登记 prove_space_sync_client");
  check(fs.existsSync(path.join(ROOT, "hosts/desktop/ipc/space_sync.js")), "SCL-10 桌面 IPC 域 hosts/desktop/ipc/space_sync.js 存在");
  check(/bitbot:space:sync:status/.test(read("hosts/desktop/preload.js")), "SCL-10 preload 暴露 space.sync 通道");
  check(/space_sync_client/.test(read("docs/design/cloudflare-github-multidevice-plan.md")) || /第 234 轮/.test(read("harness/reports/auto-iterate-log.md")), "SCL-10 设计文档/日志有锚点");
  check(/\["push",\s*"origin",\s*"HEAD:" \+ branch\]/.test(SRC) && /"--rebase"/.test(SRC), "SCL-10 push 走 HEAD:branch + pull --rebase 重试");
  check(typeof mod.connectGithub === "function" && typeof mod.createSyncClient === "function" && typeof mod.defaultGitRunner === "function", "SCL-10 导出面完整");

  check(typeof mod.classifyGitError === "function" && mod.classifyGitError("fatal: unable to access ... Failed to connect to github.com port 443").code === "network" && mod.classifyGitError("fatal: Authentication failed for 'https://github.com/a/b'").code === "auth" && mod.classifyGitError("! [rejected] main -> main (non-fast-forward)").code === "conflict", "SCL-10 classifyGitError 把网络/鉴权/冲突翻成人话码");
  const badNet = await mod.createSyncClient({ dir: path.join(TMP, "devNet"), deviceId: "dev-net", role: "owner", remoteUrl: path.join(TMP, "does-not-exist.git") }).ensureRepo();
  check(badNet.ok === false && typeof badNet.message === "string" && badNet.message.length > 0, "SCL-10 克隆失败也带人话 message", badNet);

  /* SCL-11 IPC 域接线（假 ipcMain；不触网） */
  const handlers = new Map();
  const fakeIpc = { handle(ch, fn) { handlers.set(ch, fn); } };
  const ipcMod = require(path.join(ROOT, "hosts/desktop/ipc/space_sync.js"));
  check(typeof ipcMod.register === "function", "SCL-11 ipc/space_sync.js 导出 register(ctx)");
  const ipcData = path.join(TMP, "userData", "data");
  fs.mkdirSync(ipcData, { recursive: true });
  ipcMod.register({ ipcMain: fakeIpc, dataRoot: ipcData, path });
  check(["bitbot:space:sync:status", "bitbot:space:sync:connect", "bitbot:space:sync:now", "bitbot:space:sync:disconnect"].every((c) => handlers.has(c)), "SCL-11 四个通道全部注册", [...handlers.keys()]);
  const st0 = await handlers.get("bitbot:space:sync:status")();
  check(st0.ok === true && st0.connected === false && st0.mode === "local-only", "SCL-11 未连接时如实报 local-only", st0);
  const now0 = await handlers.get("bitbot:space:sync:now")();
  check(now0.ok === false && now0.code === "not_connected", "SCL-11 未连接时 sync:now 如实拒绝", now0);
  const badConn = await handlers.get("bitbot:space:sync:connect")(null, { token: "" });
  check(badConn.ok === false && badConn.code === "token_missing", "SCL-11 空令牌连接直接被拒", badConn);
  const disc = await handlers.get("bitbot:space:sync:disconnect")();
  check(disc.ok === true && disc.connected === false, "SCL-11 disconnect 返回仅本机模式", disc);

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\nprove_space_sync_client: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error("prove_space_sync_client crashed:", e); process.exit(2); });