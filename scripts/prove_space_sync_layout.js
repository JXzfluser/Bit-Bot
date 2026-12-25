#!/usr/bin/env node
"use strict";

/**
 * prove_space_sync_layout.js — 第 231 轮：GitHub 数据面路径契约（ADR 0018）。
 *
 * SSL-01 路径构造：四类路径格式固定；非法 id / 路径穿越 / 坏 epoch / 坏扩展名一律抛错。
 * SSL-02 单写者：每设备事件片段互不相同，写者 = 该设备；别人写不了。
 * SSL-03 不可变：快照 / 收件箱命令 / 产物 exists=true 后不可写；新版本换新名字。
 * SSL-04 属主：space.json 与会话 meta 只有 @owner 能写。
 * SSL-05 收件箱：写者 = 发起设备，目标设备自己不能"替别人写"。
 * SSL-06 合并：乱序 + 重复 + 非法事件 → 去重、全序、与输入顺序无关。
 * SSL-07 秘密护栏：键名命中 api_key/token/secret/password/authorization/cookie 即报；安全键不误报。
 * SSL-08 清单校验：space.json 最小必填；缺字段逐项报。
 * SSL-09 边界：纯模块不写盘、不联网、不 spawn、不依赖 Electron。
 * SSL-10 文档锚点：ADR 0018 + 设计文档 + ADR 0017 修订指针 + gate 登记。
 */

const fs = require("fs");
const path = require("path");
const mod = require("../hosts/shared/space_sync_layout");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };
const throws = (fn) => { try { fn(); return false; } catch (_) { return true; } };

/* SSL-01 路径构造 */
const S = "sess-1";
const A = "dev-a";
const B = "dev-b";
check(mod.spaceFile() === "space.json", "SSL-01 space.json 路径");
check(mod.sessionMeta(S) === "sessions/sess-1/meta.json", "SSL-01 会话 meta 路径", mod.sessionMeta(S));
check(mod.eventsSegment(S, A) === "sessions/sess-1/events/dev-a.ndjson", "SSL-01 事件片段路径", mod.eventsSegment(S, A));
check(mod.snapshot(S, 1) === "sessions/sess-1/snapshots/000001.json", "SSL-01 快照六位零填充", mod.snapshot(S, 1));
check(mod.snapshot(S, 42) === "sessions/sess-1/snapshots/000042.json", "SSL-01 快照 epoch 42", mod.snapshot(S, 42));
check(mod.inboxCommand("dev-b", "dev-a", 3) === "inbox/dev-b/from-dev-a-3.json", "SSL-01 收件箱命令路径", mod.inboxCommand("dev-b", "dev-a", 3));
check(mod.artifact(S, A, "a1", 2, "md") === "sessions/sess-1/artifacts/dev-a/a1/2.md", "SSL-01 产物路径", mod.artifact(S, A, "a1", 2, "md"));
check(throws(() => mod.eventsSegment("../x", A)), "SSL-01 会话 id 路径穿越被拒");
check(throws(() => mod.eventsSegment(S, "Dev-A")), "SSL-01 大写设备 id 被拒");
check(throws(() => mod.eventsSegment(S, "")), "SSL-01 空 id 被拒");
check(throws(() => mod.eventsSegment(S, "a".repeat(65))), "SSL-01 超长 id 被拒");
check(throws(() => mod.snapshot(S, 0)) && throws(() => mod.snapshot(S, 1.5)) && throws(() => mod.snapshot(S, 1000000)), "SSL-01 非法 epoch 被拒");
check(throws(() => mod.inboxCommand("dev-b", "dev-a", -1)), "SSL-01 负 seq 被拒");
check(throws(() => mod.artifact(S, A, "a1", 1, "m/d")), "SSL-01 非法扩展名被拒");
check(mod.isSafeId("a-b_c9") === true && mod.isSafeId("-a") === false && mod.isSafeId(null) === false, "SSL-01 标识符白名单");

/* SSL-02 单写者：事件片段 */
const evA = mod.eventsSegment(S, A);
const evB = mod.eventsSegment(S, B);
check(evA !== evB, "SSL-02 两台设备事件片段路径不同");
check(mod.writerOf(evA) === "device:dev-a" && mod.writerOf(evB) === "device:dev-b", "SSL-02 写者 = 该设备", [mod.writerOf(evA), mod.writerOf(evB)]);
check(mod.canWrite("device:dev-a", evA) === true && mod.canWrite("device:dev-a", evA, { exists: true }) === true, "SSL-02 设备可追加自己的片段（已存在也可追加）");
check(mod.canWrite("device:dev-b", evA) === false, "SSL-02 别的设备写不了他人片段");
check(mod.canWrite(mod.OWNER, evA) === false && mod.canWrite(mod.COMPACTOR, evA) === false, "SSL-02 属主/压缩者也不写事件片段");
check(mod.writerOf("sessions/../etc/passwd") === null && mod.writerOf("unknown/file.txt") === null, "SSL-02 未知路径无写者");
check(mod.canWrite("device:dev-a", "unknown/file.txt") === false, "SSL-02 未知路径不可写");

/* SSL-03 不可变：快照 / 收件箱 / 产物 */
const snap1 = mod.snapshot(S, 1);
const snap2 = mod.snapshot(S, 2);
check(snap1 !== snap2, "SSL-03 新快照换新文件名");
check(mod.isImmutable(snap1) && mod.isImmutable(mod.inboxCommand("dev-b", A, 1)) && mod.isImmutable(mod.artifact(S, A, "a1", 1, "md")), "SSL-03 快照/命令/产物均不可变");
check(mod.isImmutable(evA) === false && mod.isImmutable(mod.sessionMeta(S)) === false && mod.isImmutable(mod.spaceFile()) === false, "SSL-03 事件片段/meta/space.json 可变");
check(mod.canWrite(mod.COMPACTOR, snap1, { exists: false }) === true, "SSL-03 压缩者可创建新快照");
check(mod.canWrite(mod.COMPACTOR, snap1, { exists: true }) === false, "SSL-03 已存在的快照不可改写");
check(mod.canWrite("device:dev-a", snap1, { exists: false }) === false, "SSL-03 普通设备不能写快照");

/* SSL-04 属主 */
check(mod.writerOf(mod.spaceFile()) === mod.OWNER && mod.canWrite(mod.OWNER, mod.spaceFile()) === true, "SSL-04 space.json 写者 = @owner");
check(mod.canWrite("device:dev-a", mod.spaceFile()) === false, "SSL-04 设备写不了 space.json");
check(mod.writerOf(mod.sessionMeta(S)) === mod.OWNER && mod.canWrite("device:dev-a", mod.sessionMeta(S)) === false, "SSL-04 会话 meta 只归 @owner");

/* SSL-05 收件箱命令 */
const cmd = mod.inboxCommand(B, A, 7);
check(mod.writerOf(cmd) === "device:dev-a", "SSL-05 命令写者 = 发起设备", mod.writerOf(cmd));
check(mod.canWrite("device:dev-a", cmd, { exists: false }) === true, "SSL-05 发起设备可写自己发的命令");
check(mod.canWrite("device:dev-a", cmd, { exists: true }) === false, "SSL-05 命令一次性：已存在不可改写");
check(mod.canWrite("device:dev-b", cmd, { exists: false }) === false, "SSL-05 目标设备不能替发起设备写");

/* SSL-06 合并 */
const evs = [
  { event_id: "e1", device_id: "dev-b", lamport: 1, seq: 1, text: "b1" },
  { event_id: "e2", device_id: "dev-a", lamport: 1, seq: 1, text: "a1" },
  { event_id: "e3", device_id: "dev-a", lamport: 2, seq: 2, text: "a2" },
  { event_id: "e2", device_id: "dev-a", lamport: 1, seq: 1, text: "a1-dup" },
  { event_id: "e4", device_id: "dev-b", lamport: 2, seq: 2, text: "b2" },
  { event_id: "e5", device_id: "dev-b", lamport: 3, seq: 3, text: "b3" },
];
const shuffled = [evs[4], evs[2], evs[0], evs[5], evs[3], evs[1]];
const m1 = mod.mergeEvents(evs);
const m2 = mod.mergeEvents(shuffled);
check(m1.events.map((e) => e.event_id).join(",") === "e2,e1,e3,e4,e5", "SSL-06 全序：lamport → device_id → seq", m1.events.map((e) => e.event_id));
check(m1.duplicates === 1 && m1.dropped === 0, "SSL-06 重复 event_id 去重且保留先到那条", { d: m1.duplicates, x: m1.dropped });
check(m1.events[0].text === "a1", "SSL-06 重复 event_id 取规范 JSON 字典序较小者（确定性）");
check(mod.mergeEvents(shuffled.slice().reverse()).events.find((e) => e.event_id === "e2").text === "a1", "SSL-06 重复内容胜者与输入顺序无关");
check(JSON.stringify(m1) === JSON.stringify(m2), "SSL-06 结果与输入顺序无关（确定性）");
const m3 = mod.mergeEvents([null, { event_id: "x" }, { event_id: "y", device_id: "../z", lamport: 1, seq: 1 }, { event_id: "z", device_id: "dev-a", lamport: "2", seq: 1 }, { event_id: "ok", device_id: "dev-a", lamport: 0, seq: 0 }]);
check(m3.events.length === 1 && m3.dropped === 4, "SSL-06 非法事件被丢弃并计数", { kept: m3.events.length, dropped: m3.dropped });
check(mod.mergeEvents(null).events.length === 0, "SSL-06 空输入安全");

/* SSL-07 秘密护栏 */
const hits = mod.scanForSecrets({
  title: "正常标题",
  max_tokens: 4096,
  session_id: "sess-1",
  payload: { api_key: "sk-xxx", nested: [{ Authorization: "Bearer x" }] },
  connector: { refresh_token: "r", password: "p", client_secret: "s" },
});
const hitStr = hits.join("|");
check(hitStr.includes("payload.api_key") && hitStr.includes("payload.nested[0].Authorization"), "SSL-07 捕获 api_key / Authorization", hits);
check(hitStr.includes("connector.refresh_token") && hitStr.includes("connector.password") && hitStr.includes("connector.client_secret"), "SSL-07 捕获 token/password/secret");
check(!hitStr.includes("max_tokens") && !hitStr.includes("session_id") && !hitStr.includes("title"), "SSL-07 安全键不误报", hits);
check(mod.scanForSecrets({ events: [{ device_id: "dev-a", lamport: 1, seq: 1, text: "hi" }] }).length === 0, "SSL-07 正常事件零命中");
check(mod.scanForSecrets(null).length === 0 && mod.scanForSecrets("str").length === 0, "SSL-07 非对象输入安全");

/* SSL-08 空间清单 */
const good = { schema: 1, name: "我的空间", space_id: "space-1", repo: "alice/bitbot-space", created_at: "2026-12-20T00:00:00.000Z" };
const g = mod.validateSpaceManifest(good);
check(g.ok === true && g.errors.length === 0, "SSL-08 合法清单通过", g.errors);
check(g.manifest.schema === mod.SPACE_SCHEMA && g.manifest.repo === good.repo, "SSL-08 归一清单字段");
const b = mod.validateSpaceManifest({ schema: 2, name: "", space_id: "../x", repo: "not a repo", created_at: "" });
check(b.ok === false && b.errors.length === 5, "SSL-08 五项非法逐项报错", b.errors);
check(mod.validateSpaceManifest(null).ok === false, "SSL-08 null 不通过");

/* SSL-09 纯模块边界 */
const src = read("hosts/shared/space_sync_layout.js");
check(!/writeFile|readFileSync|readdirSync|fetch\(|https?\.request|spawnSync|execSync|require\(["']electron|require\(["']fs/.test(src), "SSL-09 纯模块不写盘/不联网/不 spawn/不依赖 Electron/不碰 fs");
check(mod.GITHUB_REPO_DEFAULT_NAME === "bitbot-space", "SSL-09 默认仓库名 bitbot-space");

/* SSL-10 文档锚点 */
const adrPath = "docs/adr/0018-github-data-plane-cloudflare-control-plane.md";
check(fs.existsSync(path.join(ROOT, adrPath)), "SSL-10 ADR 0018 存在");
const adr = fs.existsSync(path.join(ROOT, adrPath)) ? read(adrPath) : "";
check(adr.includes("api.ai-bot.cc") && adr.includes("bitbot.ai-bot.cc") && adr.includes("cloudflared"), "SSL-10 ADR 0018 点名域名与 cloudflared");
check(adr.includes("fine-grained") && adr.includes("bitbot-space"), "SSL-10 ADR 0018 含 GitHub 引导（fine-grained / bitbot-space）");
const adr17 = read("docs/adr/0017-self-hosted-space-and-account.md");
check(adr17.includes("Amended by ADR 0018"), "SSL-10 ADR 0017 标注被 0018 修订");
const planPath = "docs/design/cloudflare-github-multidevice-plan.md";
check(fs.existsSync(path.join(ROOT, planPath)), "SSL-10 设计文档存在");
const plan = fs.existsSync(path.join(ROOT, planPath)) ? read(planPath) : "";
check(plan.includes("control-plane") || plan.includes("控制面"), "SSL-10 设计文档含控制面/数据面划分");
check(plan.includes("cloudflared tunnel") || plan.includes("Cloudflare Tunnel"), "SSL-10 设计文档含 Cloudflare Tunnel 操作");
const gate = read("scripts/gate.js");
check(gate.includes("prove_space_sync_layout"), "SSL-10 gate.js 已登记 prove_space_sync_layout");

console.log(`\nprove_space_sync_layout: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);