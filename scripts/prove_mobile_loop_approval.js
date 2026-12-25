#!/usr/bin/env node
"use strict";

/**
 * prove_mobile_loop_approval.js — 手机点批准（第 351 轮 · 345b）：
 * 桌面入站服务的 /m 页（手机远程指挥页）能看到 / 决定桌面上停在人工审批的 LOOP。
 *
 * 为什么要这一轮：第 345 轮做了桌面收件箱（铃铛 + 面板），第 350 轮把嵌套子流程的审批也冒泡进收件箱 ——
 * 但**人不在电脑前就批不了**：LOOP 停在 human gate 时，手机上只有「工具审批」那张表（/v1/approvals），
 * 看不到流程审批。这一轮把 loop.inbox 接到手机 /m 页：
 *   - 服务端（hosts/shared/cn_inbound_server.js，与桌面同一进程、同一个数据根）：新增
 *       GET  /v1/loop/inbox          → 停在 human gate 的 run（读模型与桌面 IPC 同一份 inbox_service.listInbox）
 *       POST /v1/loop/inbox/answer   → {runId, action: approve|send_back|rerun_from, goto?, node?, note?}
 *     鉴权**只认设备签名**（与 /v1/approvals 同构，不回落共享 bearer）；
 *   - 手机页（hosts/shared/mobile_console.js + mobile_console_client.js）：顶栏下多一条「N 条流程等你决定」bar，
 *     抽屉里「流程等你决定」区显示卡（标题 / 说明 / 步骤状态 / 子流程标记）+ 「批准」「打回重做」，textContent 渲染。
 *
 * ML-01 未签名 / 非设备 bearer 打 /v1/loop/inbox 与 answer → 401，且**不产生任何 effect**
 * ML-02 设备签名 GET → 200 形状对（count / gates / 字段 / steps）
 * ML-03 设备签名 approve → 200 status done；再 GET count 0；events.jsonl 留了 v1_loop_inbox
 * ML-04 参数校验：缺 runId 400 runId_required；坏 action 400 bad_action；不存在 runId 404 run_not_found；GET answer 405
 * ML-05 嵌套审批走手机：stacked-gate 起流程 → gates 只有子流程那张卡（parentRunId 非空）→ 对上层 run 直接 approve
 *       → 409 waiting_on_sub_loop（带 childRunId）→ 批子 → 200 resumed 指向上层、gates 换成上层卡 → 批上层 → done、count 0
 * ML-06 打回重做：send_back 子流程 → 200 status waiting、gates 还是同一条子 run 那张卡、上层不被接回
 * ML-07 手机页静态合同：mobile_console.js 有 loopBar / loopSec / loopList / loopHint；client 走 signedFetch 调
 *       /v1/loop/inbox 与 /v1/loop/inbox/answer、有「批准」「打回重做」、用 el()/textContent 渲染（不拼 innerHTML）
 * ML-08 桌面主进程把 DATA_ROOT 传给入站服务（loopDataRoot），入站服务默认回落 repoRoot/data
 * ML-09 门禁已登记
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");

const REPO = path.resolve(__dirname, "..");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 420))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-mobile-loop-" + tag + "-"));
}

function request(port, method, urlPath, headers, bodyStr) {
  return new Promise((resolve, reject) => {
    const body = bodyStr === undefined || bodyStr === null ? "" : String(bodyStr);
    const h = Object.assign({}, headers || {});
    if (body) {
      h["content-type"] = h["content-type"] || "application/json";
      h["content-length"] = String(Buffer.byteLength(body));
    }
    const req = http.request({ host: "127.0.0.1", port, path: urlPath, method, headers: h }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { raw += c; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (_) { json = null; }
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  const deviceKeys = require(path.join(REPO, "hosts", "shared", "device_keys.js"));
  const inbox = require(path.join(REPO, "hosts", "shared", "loop", "inbox_service.js"));
  const { createRunStore } = require(path.join(REPO, "hosts", "shared", "loop", "run_store.js"));
  const { createCnInboundServer } = require(path.join(REPO, "hosts", "shared", "cn_inbound_server.js"));

  const root = tmpRoot("main");
  const dataRoot = path.join(root, "data");
  fs.mkdirSync(path.join(dataRoot, "host"), { recursive: true });
  const devicesPath = path.join(dataRoot, "host", "devices.json");
  const device = deviceKeys.generateDeviceKey({ kind: "ios", name: "手机点批准门禁" });
  deviceKeys.saveDevices(devicesPath, {
    version: 1,
    devices: [{ id: device.id, name: device.name, kind: device.kind, public_key_pem: device.public_key_pem, created_at: new Date().toISOString(), revoked_at: null }],
  });

  const bearer = "loop-mobile-bearer-" + "x".repeat(40);
  const server = createCnInboundServer({ repoRoot: root, port: 0, host: "127.0.0.1", devicesPath, turnToken: bearer, loopDataRoot: dataRoot });
  const st = await server.start();
  const port = st.port;
  check(port > 0 && st.listening === true, "环境：入站服务在随机端口真监听（" + port + "）");

  const signed = (method, urlPath, bodyObj, extra) => {
    const bodyStr = bodyObj === undefined ? "" : JSON.stringify(bodyObj);
    const headers = deviceKeys.signRequest({ id: device.id, private_key_pem: device.private_key_pem }, bodyStr) || {};
    return request(port, method, urlPath, Object.assign({}, headers, extra || {}), bodyStr);
  };
  const store = createRunStore(dataRoot);

  try {
    console.log("== ML-01 只认设备签名：未签名 / 共享 bearer 都 401，且不产生 effect ==");
    {
      const started = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", input: {} });
      check(started.ok && started.run.status === "waiting", "ML-01 先起一条停在 gate 的 platform-check", started.error);
      const runId = started.run.id;

      const noAuth = await request(port, "GET", "/v1/loop/inbox", {}, "");
      check(noAuth.status === 401 && noAuth.json && noAuth.json.ok === false, "ML-01 不带凭证 GET → 401", noAuth.status + "/" + noAuth.raw.slice(0, 120));
      const withBearer = await request(port, "GET", "/v1/loop/inbox", { authorization: "Bearer " + bearer }, "");
      check(withBearer.status === 401, "ML-01 共享 bearer（非设备签名）GET → 401（不回落）", withBearer.status);
      const answerNoAuth = await request(port, "POST", "/v1/loop/inbox/answer", {}, JSON.stringify({ runId, action: "approve" }));
      check(answerNoAuth.status === 401, "ML-01 不带凭证 POST answer → 401", answerNoAuth.status);
      const answerBearer = await request(port, "POST", "/v1/loop/inbox/answer", { authorization: "Bearer " + bearer }, JSON.stringify({ runId, action: "approve" }));
      check(answerBearer.status === 401, "ML-01 共享 bearer POST answer → 401（不回落）", answerBearer.status);
      const after = store.load(runId);
      check(after.status === "waiting" && after.nodes.accept.status === "waiting", "ML-01 被挡回的请求没有产生任何 effect（run 仍停在 gate）", after.status);
      const badSig = await request(port, "POST", "/v1/loop/inbox/answer", Object.assign({}, deviceKeys.signRequest({ id: device.id, private_key_pem: device.private_key_pem }, "{\"runId\":\"x\"}")), JSON.stringify({ runId, action: "approve" }));
      check(badSig.status === 401, "ML-01 签名对不上请求体 → 401（签的是请求体字节）", badSig.status);
      const still = store.load(runId);
      check(still.status === "waiting", "ML-01 假签名也没有 effect", still.status);
      global.__ml01 = runId;
    }

    console.log("== ML-02 设备签名 GET：形状对 ==");
    {
      const g = await signed("GET", "/v1/loop/inbox");
      check(g.status === 200 && g.json && g.json.ok === true, "ML-02 设备签名 GET → 200 ok:true", g.status + "/" + g.raw.slice(0, 120));
      check(g.json.count === 1 && Array.isArray(g.json.gates) && g.json.gates.length === 1, "ML-02 count=1、gates 一条", JSON.stringify({ count: g.json.count }));
      const card = g.json.gates[0];
      check(card.runId === global.__ml01 && card.loopId === "platform-check", "ML-02 卡上带 runId / loopId", JSON.stringify({ runId: card.runId, loopId: card.loopId }));
      check(typeof card.title === "string" && card.title.length > 0 && typeof card.detail === "string" && card.detail.length > 0, "ML-02 卡上有标题与人话说明");
      check(card.node === "accept" && card.nodeTitle && Array.isArray(card.steps) && card.steps.length === 3, "ML-02 卡上有停在哪步 / 步骤清单", JSON.stringify({ node: card.node, steps: card.steps }));
      check(card.steps.some((s) => s.status === "waiting") && card.steps.some((s) => s.status === "done"), "ML-02 步骤带状态（哪步做完、哪步在等）", JSON.stringify(card.steps));
      check(Array.isArray(card.actions) && card.actions.includes("approve") && card.actions.includes("send_back"), "ML-02 动作清单带 approve / send_back", JSON.stringify(card.actions));
      check(card.parentRunId === "" && g.json.device_id === device.id, "ML-02 顶层流程 parentRunId 为空；回执带 device_id");
      const h = await signed("GET", "/v1/loop/inbox");
      check(h.status === 200 && h.json.count === 1, "ML-02 连读两次都是同一份（只读、不消耗 nonce 之外的东西）", h.status);
    }

    console.log("== ML-03 手机上点批准 → 真的往下跑 ==");
    {
      const runId = global.__ml01;
      const a = await signed("POST", "/v1/loop/inbox/answer", { runId, action: "approve" });
      check(a.status === 200 && a.json && a.json.ok === true && a.json.status === "done", "ML-03 approve → 200、status done", a.status + "/" + a.raw.slice(0, 160));
      check(a.json.count === 0 && Array.isArray(a.json.gates) && a.json.gates.length === 0, "ML-03 回执里 gates 已经清零（不用再点一次）", JSON.stringify({ count: a.json.count }));
      check(Array.isArray(a.json.resumed) && a.json.resumed.length === 0, "ML-03 顶层流程 resumed 为空");
      const run = store.load(runId);
      const arch = (run.artifacts || []).find((x) => String(x.path || "").endsWith("platform-check-archive.txt"));
      check(run.status === "done" && Boolean(arch) && fs.existsSync(arch.path), "ML-03 桌面上这条 run 真的跑完、归档文件写出来了", JSON.stringify(arch));
      const g2 = await signed("GET", "/v1/loop/inbox");
      check(g2.json.count === 0, "ML-03 再 GET count 0");
      const ev = path.join(root, "data", "routines", "webhooks", "cn-inbound", "events.jsonl");
      const evSrc = fs.existsSync(ev) ? fs.readFileSync(ev, "utf8") : "";
      check(/"channel":"v1_loop_inbox"/.test(evSrc.replace(/\s+/g, "")) && evSrc.includes(runId), "ML-03 events.jsonl 记了 v1_loop_inbox（设备 / runId / 决定）", evSrc.slice(-200));
    }

    console.log("== ML-04 参数校验与错误码 ==");
    {
      const r1 = await signed("POST", "/v1/loop/inbox/answer", { action: "approve" });
      check(r1.status === 400 && r1.json && r1.json.error === "runId_required", "ML-04 缺 runId → 400 runId_required", r1.status + "/" + r1.raw.slice(0, 120));
      const r2 = await signed("POST", "/v1/loop/inbox/answer", { runId: "lp-nope", action: "approve" });
      check(r2.status === 404 && r2.json && r2.json.error === "run_not_found", "ML-04 不存在的 runId → 404 run_not_found", r2.status + "/" + r2.raw.slice(0, 120));
      const r3 = await signed("POST", "/v1/loop/inbox/answer", { runId: "lp-nope", action: "delete_everything" });
      check(r3.status === 400 && r3.json && r3.json.error === "bad_action", "ML-04 不在白名单里的动作 → 400 bad_action", r3.status + "/" + r3.raw.slice(0, 120));
      const r4 = await signed("POST", "/v1/loop/inbox", {});
      check(r4.status === 405, "ML-04 POST /v1/loop/inbox → 405（只读端点只给 GET）", r4.status);
      const r5 = await signed("GET", "/v1/loop/inbox/answer");
      check(r5.status === 405, "ML-04 GET /v1/loop/inbox/answer → 405（决定只走 POST）", r5.status);
      const doneRun = await inbox.startLoopRun({ dataRoot, loopId: "quiet-check", input: {} });
      const r6 = await signed("POST", "/v1/loop/inbox/answer", { runId: doneRun.run.id, action: "approve" });
      check(r6.status === 409 && r6.json && r6.json.error === "run_not_waiting", "ML-04 对没在等人的 run 点批准 → 409 run_not_waiting（不假装批了）", r6.status + "/" + r6.raw.slice(0, 140));
    }

    console.log("== ML-05 嵌套审批走手机：出的是子流程卡，批完自动接回上层 ==");
    {
      const s = await inbox.startLoopRun({ dataRoot, loopId: "stacked-gate", input: {} });
      check(s.ok && s.run.status === "waiting" && s.run.nodes.inner.waitFor, "ML-05 起 stacked-gate（上层停住等子流程）");
      const parentId = s.run.id;
      const childId = s.run.nodes.inner.waitFor.runId;
      const g1 = await signed("GET", "/v1/loop/inbox");
      check(g1.json.count === 1 && g1.json.gates[0].runId === childId, "ML-05 手机上看到的只有子流程那张卡", JSON.stringify(g1.json.gates.map((x) => x.runId)));
      check(g1.json.gates[0].parentRunId === parentId, "ML-05 卡上标着 parentRunId（手机端据此标「子流程」）", g1.json.gates[0].parentRunId);
      const wrong = await signed("POST", "/v1/loop/inbox/answer", { runId: parentId, action: "approve" });
      check(wrong.status === 409 && wrong.json && wrong.json.error === "waiting_on_sub_loop" && wrong.json.childRunId === childId, "ML-05 直接批上层 run → 409 waiting_on_sub_loop 并指出子 run", wrong.status + "/" + wrong.raw.slice(0, 180));
      const a1 = await signed("POST", "/v1/loop/inbox/answer", { runId: childId, action: "approve" });
      check(a1.status === 200 && a1.json.ok === true && a1.json.status === "done", "ML-05 批子流程 → 子 run done", a1.status + "/" + a1.raw.slice(0, 160));
      check(Array.isArray(a1.json.resumed) && a1.json.resumed.length === 1 && a1.json.resumed[0].runId === parentId && a1.json.resumed[0].status === "waiting", "ML-05 回执里 resumed 指出上层已接回并停在自己的门", JSON.stringify(a1.json.resumed));
      check(a1.json.count === 1 && a1.json.gates[0].runId === parentId && a1.json.gates[0].node === "accept", "ML-05 回执的 gates 已经换成上层那张卡（手机不用再拉一次）", JSON.stringify(a1.json.gates.map((x) => x.runId + ":" + x.node)));
      const a2 = await signed("POST", "/v1/loop/inbox/answer", { runId: parentId, action: "approve" });
      check(a2.status === 200 && a2.json.status === "done" && a2.json.count === 0, "ML-05 批上层自己的门 → done、count 0", a2.status + "/" + a2.raw.slice(0, 160));
      const pf = store.load(parentId);
      const cf = store.load(childId);
      check(pf.status === "done" && cf.status === "done", "ML-05 落盘：父子两条都 done", pf.status + "/" + cf.status);
    }

    console.log("== ML-06 手机上打回重做 ==");
    {
      const s = await inbox.startLoopRun({ dataRoot, loopId: "stacked-gate", input: {} });
      const parentId = s.run.id;
      const childId = s.run.nodes.inner.waitFor.runId;
      const before = store.load(childId);
      const sb = await signed("POST", "/v1/loop/inbox/answer", { runId: childId, action: "send_back" });
      check(sb.status === 200 && sb.json.ok === true && sb.json.status === "waiting", "ML-06 send_back → 200、子 run 重跑完停回门口", sb.status + "/" + sb.raw.slice(0, 160));
      check(Array.isArray(sb.json.resumed) && sb.json.resumed.length === 0, "ML-06 子流程还停着，上层不被接回");
      check(sb.json.count === 1 && sb.json.gates[0].runId === childId && sb.json.gates[0].parentRunId === parentId, "ML-06 回执里还是同一条子 run 那张卡", JSON.stringify(sb.json.gates.map((x) => x.runId)));
      const after = store.load(childId);
      check(after.steps > before.steps && (after.nodes.report.attempts || 0) >= 2, "ML-06 子流程真重跑了（步数 / report 次数增加）", JSON.stringify({ before: before.steps, after: after.steps }));
      const pNow = store.load(parentId);
      check(pNow.status === "waiting" && pNow.nodes.inner.waitFor.runId === childId, "ML-06 上层仍等着同一条子 run");
    }

    console.log("== ML-07 手机页静态合同 ==");
    {
      const pageSrc = fs.readFileSync(path.join(REPO, "hosts", "shared", "mobile_console.js"), "utf8");
      const cliSrc = fs.readFileSync(path.join(REPO, "hosts", "shared", "mobile_console_client.js"), "utf8");
      for (const id of ["loopBar", "loopText", "loopOpen", "loopSec", "loopList", "loopHint"]) {
        check(pageSrc.includes('id="' + id + '"'), "ML-07 手机页有 #" + id);
      }
      check(/id="loopBar"[\s\S]{0,160}hidden/.test(pageSrc) && /id="loopSec"[\s\S]{0,200}hidden/.test(pageSrc), "ML-07 bar 与区默认 hidden（没有待决定的不占位）");
      check(cliSrc.includes("signedFetch('/v1/loop/inbox'") && cliSrc.includes("signedFetch('/v1/loop/inbox/answer'"), "ML-07 客户端走 signedFetch 调 /v1/loop/inbox 与 /v1/loop/inbox/answer");
      check(cliSrc.includes("'批准'") && cliSrc.includes("'打回重做'"), "ML-07 卡上有「批准」「打回重做」两个动作");
      check(cliSrc.includes("子流程 · 等你决定") && cliSrc.includes("parentRunId"), "ML-07 子流程那张卡标「子流程 · 等你决定」");
      check(cliSrc.includes("resumed") && cliSrc.includes("上层已经接着跑了"), "ML-07 批完子流程回执里 resumed 非空时给人话");
      check(/refreshLoopInbox\(\)/.test(cliSrc.slice(cliSrc.indexOf("async function openSheet"))) && /if \(paired\(\)\)\{ refreshApprovals\(\); refreshLoopInbox\(\)/.test(cliSrc), "ML-07 抽屉打开 / 启动（已配对）都会拉一次流程待办");
      /* textContent 渲染：流程卡的文案都走 el()（内部 textContent），不是 innerHTML 拼接 */
      const paint = cliSrc.slice(cliSrc.indexOf("function paintLoopGates"), cliSrc.indexOf("async function refreshLoopInbox"));
      check(paint.includes("el(") && !/innerHTML\s*\+=|insertAdjacentHTML/.test(paint), "ML-07 流程卡只用 el()/textContent 渲染（不拼 innerHTML）");
    }

    console.log("== ML-08 数据根注入 ==");
    {
      const srvSrc = fs.readFileSync(path.join(REPO, "hosts", "shared", "cn_inbound_server.js"), "utf8");
      const mainSrc = fs.readFileSync(path.join(REPO, "hosts", "desktop", "main.js"), "utf8");
      check(/const loopDataRoot =\s*\n?\s*String\(opts\.loopDataRoot \|\| process\.env\.BITBOT_LOOP_DATA_ROOT \|\| ""\) \|\|\s*\n?\s*path\.join\(repoRoot, "data"\)/.test(srvSrc), "ML-08 入站服务接受 opts.loopDataRoot / BITBOT_LOOP_DATA_ROOT，缺省回落 repoRoot/data");
      check(/createCnInboundServer\(\{[\s\S]{0,400}?\bloopDataRoot: DATA_ROOT,/.test(mainSrc), "ML-08 桌面主进程把 DATA_ROOT 传给入站服务（手机批的就是桌面上那几条 run）");
    }

    console.log("== ML-09 门禁已登记 ==");
    {
      const gateSrc = fs.readFileSync(path.join(REPO, "scripts", "gate.js"), "utf8");
      check(/prove_mobile_loop_approval:\s*"prove_mobile_loop_approval\.js"/.test(gateSrc), "ML-09 scripts/gate.js 已登记 prove_mobile_loop_approval");
    }
  } finally {
    try { await server.stop(); } catch (_) { /* ignore */ }
  }

  console.log(`\nprove_mobile_loop_approval: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });