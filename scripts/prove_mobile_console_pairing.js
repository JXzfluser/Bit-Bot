#!/usr/bin/env node
"use strict";

/**
 * 手机浏览器（/m）按「设备」配对的线。
 *
 * 背景：桌面登记过设备之后，/v1/turn 只认设备签名（ADR 0008 + B-4a）。
 * 浏览器手里只有口令，于是「健康检查通过、一发言就 401」。修法不是给浏览器
 * 开一条口令后门，而是让它和手机 App 一样：自己生成 ed25519，只把公钥交给
 * 桌面（6 位配对码换登记），之后每个回合带 x-bitbot-* 签名。
 *
 * 这条门直接起真服务、用 node 的 ed25519 走同一条路：
 *   P1 配对码 + 公钥 → 登记成功，id 由公钥派生（dev-mobile-*）
 *   P2 登记表里只有公钥（私钥永远不出设备）
 *   P3 带签名的回合被接受，机器类型来自凭证
 *   P4 只带口令（浏览器没配对时的老路）→ 401 missing_device_credential
 *   P5 签名被篡改 → 401 bad_signature
 *   P6 同一个 nonce 重放 → 401 nonce_reused
 *   P7 配对码是一次性的，第二次换 → invalid_code
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const { createCnInboundServer } = require(path.join(ROOT, "hosts/shared/cn_inbound_server"));
const { createPairingCodeManager } = require(path.join(ROOT, "hosts/shared/desktop_pairing"));
const deviceKeys = require(path.join(ROOT, "hosts/shared/device_keys"));
const { createSessionStore } = require(path.join(ROOT, "hosts/desktop/sessions"));

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass += 1; console.log("ok", name); }
  else { fail += 1; console.error("FAIL", name, detail || ""); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-webpair-"));
const DEVICES_PATH = path.join(TMP, "devices.json");

function request(port, method, p, body, headers) {
  return new Promise((resolve) => {
    const payload = body == null ? null : Buffer.from(body, "utf8");
    const h = Object.assign({}, headers || {});
    if (payload) h["Content-Length"] = payload.length;
    const req = http.request(
      { host: "127.0.0.1", port, path: p, method, headers: h },
      (res) => {
        let raw = "";
        res.on("data", (c) => { raw += c; });
        res.on("end", () => {
          let parsed = {};
          try { parsed = JSON.parse(raw || "{}"); } catch (_) { parsed = {}; }
          resolve({ status: res.statusCode, body: parsed, raw });
        });
      },
    );
    req.on("error", (e) => resolve({ status: 0, body: { error: String(e) }, raw: "" }));
    if (payload) req.write(payload);
    req.end();
  });
}

/** 浏览器侧：生成 ed25519，导出公钥 PEM（私钥只在内存里，模拟 IndexedDB 里的不可导出 Key）。 */
function browserKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  return { privateKey, pem };
}

(async function main() {
  /* 桌面那一侧的最小数据面：workspace 要四份文件，会话库要一条真会话。
     这是「手机看到的是桌面上那条对话」的验收入口，不是又造一份平行数据。 */
  const DATA = path.join(TMP, "data");
  fs.mkdirSync(path.join(DATA, "desktop"), { recursive: true });
  const writeJson = (name, obj) =>
    fs.writeFileSync(path.join(DATA, "desktop", name), JSON.stringify(obj, null, 2));
  writeJson("bots.json", { bots: [{ id: "bot-1", name: "Grok", job: "对标", pinned: true }] });
  writeJson("rooms.json", { rooms: [{ id: "room-test", title: "内容组", bots: ["bot-1"] }] });
  writeJson("tasks.json", { tasks: [] });
  /* 先落一张空会话表：store 第一次 load 到不存在的文件时会种一条「新对话」，
     那不是产品行为，是初始化默认值 —— 门禁要数的是「手机有没有多造会话」。 */
  writeJson("sessions.json", { version: 1, active_id: "", sessions: [] });
  const deskSessions = createSessionStore(TMP, { dataRoot: DATA });
  const deskSess = deskSessions.create("Grok · 能力对标").session;
  deskSessions.appendMessages(deskSess.id, [
    { role: "user", text: "桌面上问的第一句" },
    { role: "assistant", text: "桌面上答的第一句" },
  ]);

  const pairing = createPairingCodeManager({ ttlMs: 10 * 60 * 1000 });
  /* 审批面：手机回合是 limited 信任，出网/改状态会挂进来等桌面批。
     这里给一个真队列，钉住「手机能看见待批，也能批」。 */
  const approvalQueue = [
    { id: "ap-1", kind: "network", command: "curl https://example.com", requested_at: new Date().toISOString(), status: "pending" },
  ];
  const roomCalls = [];
  const taskCalls = [];
  const transcriptRows = [];
  const surfaceStub = {
    /* 会话面 / 群面：手机侧现在**只**从 surface 读（SW-06：直接读
       data/desktop/sessions.json 在 EVENT_ONLY 下读到的是永不更新的旧副本）。
       所以这个假 surface 必须像真 surface 一样交出这两个读口，
       而不是让服务器去读盘 —— 那正是 SW-06 要钉死的旁路。 */
    sessionGet: (id) => deskSessions.get(id),
    loadRooms: () => JSON.parse(fs.readFileSync(path.join(TMP, "data", "desktop", "rooms.json"), "utf8")),
    pendingApprovals: () => approvalQueue.filter((a) => a.status === "pending"),
    approvalDecide: (id, decision) => {
      const row = approvalQueue.find((a) => a.id === id);
      if (!row) return { ok: false, error: "approval_not_found" };
      row.status = "decided";
      row.decision = decision;
      return { ok: true, kind: row.kind };
    },
    /* 群发言：桌面同一个编排函数。门禁只钉「手机发的话原样交到它手上」。 */
    orchestrateRoom: (payload) => {
      roomCalls.push(payload);
      return Promise.resolve({ ok: true });
    },
    /* 任务面：手机此前一条都没接。这里钉「列得出、刹得住、插得进」，
       并且参数按桌面那四个函数的形状原样转交。 */
    roomsStoreStatus: () => ({
      ok: true,
      rooms: {
        rooms: [{
          id: "room-test", title: "内容组", members: ["bot-1"],
          transcript: [
            { kind: "bot_reply", room_id: "room-test", task_sig: "room-test|m1", name: "公众号情报", bot_id: "bot-1", ok: true, text: "已出选题", at: "2026-12-05T10:01:00.000Z" },
          ],
        }],
      },
    }),
    listTasks: () => ([
      {
        id: "room-test|m1", task_sig: "room-test|m1", room_id: "room-test", task_title: "写一篇实测稿",
        state: "working", updated_at: "2026-12-05T10:00:00.000Z",
      },
    ]),
    steerRoomTask: (sig, roomId, text) => {
      taskCalls.push({ action: "steer", sig, roomId, text });
      return { ok: true, scope: "next_turn", current_turn_sees: false };
    },
    cancelRoomTask: (sig, reason) => {
      taskCalls.push({ action: "cancel", sig, reason });
      return { ok: true, cancelled: 1 };
    },
    /* 改向 / 换人：手机点下去必须真的落到桌面同一个函数上，参数原样。 */
    replanRoomTask: (sig, roomId, task) => {
      taskCalls.push({ action: "replan", sig, roomId, task });
      return { ok: true, task, message_id: "msg-replan-1" };
    },
    reassignRoomTask: (sig, roomId, fromBot, toBot) => {
      taskCalls.push({ action: "swap", sig, roomId, fromBot, toBot });
      if (toBot === "b-amb") return { ok: false, error: "ambiguous_bot" };
      return { ok: true, from_bot: fromBot, to_bot: toBot, to_bot_name: "主笔", scope: "next_turn" };
    },
    appendRoomTranscript: (roomId, row) => { transcriptRows.push({ roomId, row }); return { ok: true }; },
  };
  /* 产物：手机按 artifact_id 读成稿正文（不传路径）。 */
  fs.mkdirSync(path.join(TMP, "data", "artifacts", "room-test"), { recursive: true });
  fs.writeFileSync(
    path.join(TMP, "data", "artifacts", "room-test", "report-room-test_1.json"),
    JSON.stringify({
      version: 1,
      artifact_id: "report-room-test_1",
      type: "text/markdown",
      title: "手机看得到的成稿",
      room_id: "room-test",
      owner_bot: "room",
      current_version: 1,
      versions: [{ version: 1, at: "2026-12-05T10:00:00.000Z", text: "# 成稿\n\n- 第一条\n- 第二条" }],
      created_at: "2026-12-05T10:00:00.000Z",
      updated_at: "2026-12-05T10:00:00.000Z",
    }),
    "utf8",
  );

  const server = createCnInboundServer({
    repoRoot: TMP,
    port: 0,
    host: "0.0.0.0",
    devicesPath: DEVICES_PATH,
    pairingManager: pairing,
    /* 远端回合写回桌面会话（手机与桌面对同一份历史） */
    sessions: deskSessions,
    surface: surfaceStub,
    turnToken: "legacy-browser-token",
    onTurn: async (prompt, meta) => ({
      ok: true,
      messages: [{ role: "assistant", text: "收到:" + String(prompt || "") }],
      host_results: [],
      stdout: "",
      machine_kind: meta && meta.machine_kind,
    }),
  });
  const info = await server.start();
  const port = Number(info && info.port) || server.server.address().port;

  try {
    const browser = browserKey();
    const code = pairing.issue().code;

    // ---- P1 配对码 + 公钥 → 登记 --------------------------------------
    const redeem = await request(
      port,
      "POST",
      "/v1/pair/redeem",
      JSON.stringify({
        code,
        machine_kind: "mobile",
        device_name: "浏览器控制台",
        device_public_key: browser.pem,
        omit_turn_token: true,
      }),
      { "Content-Type": "application/json" },
    );
    const devId = redeem.body && redeem.body.device && redeem.body.device.id;
    check("P1 配对码 + 公钥登记成功", redeem.status === 200 && !!devId && /^dev-mobile-/.test(devId), JSON.stringify(redeem.body).slice(0, 200));
    check(
      "P1b 浏览器拿不到共享 bearer",
      redeem.body && redeem.body.turn_token === "",
      String(redeem.body && redeem.body.turn_token).slice(0, 24),
    );

    // ---- P2 登记表只有公钥 -------------------------------------------
    const regRaw = fs.readFileSync(DEVICES_PATH, "utf8");
    const reg = JSON.parse(regRaw);
    const rec = (reg.devices || []).find((d) => d && d.id === devId);
    check(
      "P2 登记表只存公钥",
      !!rec && /BEGIN PUBLIC KEY/.test(rec.public_key_pem || "") && !/PRIVATE KEY/.test(regRaw),
      regRaw.slice(0, 160),
    );

    // ---- P3 带签名的回合被接受 ----------------------------------------
    const body = JSON.stringify({ text: "从浏览器发一条", machine_kind: "desktop", session_id: "web-test" });
    const ts = String(Date.now());
    const nonce = "web-test-" + crypto.randomBytes(6).toString("hex");
    const sig = deviceKeys.signTurn(browser.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), devId, ts, nonce, body);
    const signed = await request(port, "POST", "/v1/turn", body, {
      "Content-Type": "application/json",
      "x-bitbot-device": devId,
      "x-bitbot-timestamp": ts,
      "x-bitbot-nonce": nonce,
      "x-bitbot-signature": sig,
    });
    check(
      "P3 浏览器签名能过 /v1/turn",
      signed.status === 200 && signed.body.ok === true && signed.body.device_id === devId,
      JSON.stringify(signed.body).slice(0, 200),
    );
    check(
      "P3b 机器类型来自凭证（payload 说 desktop 也不算）",
      signed.body.machine_kind === "mobile",
      String(signed.body.machine_kind),
    );

    // ---- P4 只有口令 → 401 -------------------------------------------
    const bearerOnly = await request(port, "POST", "/v1/turn", body, {
      "Content-Type": "application/json",
      Authorization: "Bearer legacy-browser-token",
    });
    check(
      "P4 登记过设备后，浏览器口令不再够",
      bearerOnly.status === 401 &&
        (bearerOnly.body.device_error === "missing_device_credential" ||
          bearerOnly.body.error === "missing_device_credential" ||
          bearerOnly.body.error === "unauthorized"),
      JSON.stringify(bearerOnly.body).slice(0, 200),
    );

    // ---- P5 篡改签名 → 401 ------------------------------------------
    const tampered = await request(port, "POST", "/v1/turn", body, {
      "Content-Type": "application/json",
      "x-bitbot-device": devId,
      "x-bitbot-timestamp": ts,
      "x-bitbot-nonce": "tampered-nonce",
      "x-bitbot-signature": sig,
    });
    check(
      "P5 签名被篡改就拒",
      tampered.status === 401 &&
        (tampered.body.device_error === "bad_signature" || tampered.body.error === "bad_signature"),
      JSON.stringify(tampered.body).slice(0, 160),
    );

    // ---- P6 重放 nonce → 401 ----------------------------------------
    const replay = await request(port, "POST", "/v1/turn", body, {
      "Content-Type": "application/json",
      "x-bitbot-device": devId,
      "x-bitbot-timestamp": ts,
      "x-bitbot-nonce": nonce,
      "x-bitbot-signature": sig,
    });
    check(
      "P6 同一个 nonce 重放就拒",
      replay.status === 401 &&
        (replay.body.device_error === "nonce_reused" || replay.body.error === "nonce_reused"),
      JSON.stringify(replay.body).slice(0, 160),
    );

    // ---- P8 签名读桌面工作区 -----------------------------------------
    const getSigned = async (p) => {
      const ts2 = String(Date.now());
      const nonce2 = "web-get-" + crypto.randomBytes(6).toString("hex");
      const sig2 = deviceKeys.signTurn(
        browser.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        devId,
        ts2,
        nonce2,
        "",
      );
      return request(port, "GET", p, null, {
        "x-bitbot-device": devId,
        "x-bitbot-timestamp": ts2,
        "x-bitbot-nonce": nonce2,
        "x-bitbot-signature": sig2,
      });
    };
    const ws = await getSigned("/v1/workspace");
    check(
      "P8 签名能读桌面工作区",
      ws.status === 200 && ws.body.ok === true && Array.isArray(ws.body.bots) && ws.body.bots.length === 1,
      JSON.stringify(ws.body).slice(0, 200),
    );

    // ---- P9 读桌面会话正文 -------------------------------------------
    const ses = await getSigned("/v1/session?id=" + encodeURIComponent(deskSess.id));
    check(
      "P9 签名能读桌面会话历史",
      ses.status === 200 && ses.body.ok === true && ses.body.messages.length === 2,
      JSON.stringify(ses.body).slice(0, 200),
    );

    // ---- P10 手机发进桌面会话 → 桌面历史真的长了两条 -------------------
    const before = (deskSessions.get(deskSess.id).session.messages || []).length;
    const body2 = JSON.stringify({ text: "手机上接一句", machine_kind: "mobile", session_id: deskSess.id });
    const ts3 = String(Date.now());
    const nonce3 = "web-turn-" + crypto.randomBytes(6).toString("hex");
    const sig3 = deviceKeys.signTurn(
      browser.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      devId,
      ts3,
      nonce3,
      body2,
    );
    const turn2 = await request(port, "POST", "/v1/turn", body2, {
      "Content-Type": "application/json",
      "x-bitbot-device": devId,
      "x-bitbot-timestamp": ts3,
      "x-bitbot-nonce": nonce3,
      "x-bitbot-signature": sig3,
    });
    const afterRows = deskSessions.get(deskSess.id).session.messages || [];
    check(
      "P10 手机回合写进桌面同一条会话",
      turn2.status === 200 && afterRows.length === before + 2 &&
        afterRows[afterRows.length - 2].text === "手机上接一句" &&
        afterRows[afterRows.length - 1].role === "assistant",
      JSON.stringify(afterRows.slice(-2)).slice(0, 200),
    );

    // ---- P11 ad-hoc 会话不凭空造桌面会话 -------------------------------
    const n0 = deskSessions.list().sessions.length;
    const adhoc = JSON.stringify({ text: "随手一问", machine_kind: "mobile", session_id: "remote-web-xyz" });
    const ts4 = String(Date.now());
    const nonce4 = "web-adhoc-" + crypto.randomBytes(6).toString("hex");
    const sig4 = deviceKeys.signTurn(
      browser.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      devId,
      ts4,
      nonce4,
      adhoc,
    );
    await request(port, "POST", "/v1/turn", adhoc, {
      "Content-Type": "application/json",
      "x-bitbot-device": devId,
      "x-bitbot-timestamp": ts4,
      "x-bitbot-nonce": nonce4,
      "x-bitbot-signature": sig4,
    });
    const n1 = deskSessions.list().sessions.length;
    check(
      "P11 手机本地会话不会凭空造出桌面会话",
      n1 === n0 && !deskSessions.list().sessions.some((x) => x.id === "remote-web-xyz"),
      "before=" + n0 + " after=" + n1 + " " + JSON.stringify(deskSessions.list().sessions.map((x) => x.id)),
    );

    const signedPost = async (pathname, payload) => {
      const ts = String(Date.now());
      const nonce = "web-room-" + crypto.randomBytes(6).toString("hex");
      const sig = deviceKeys.signTurn(
        browser.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        devId,
        ts,
        nonce,
        payload,
      );
      return request(port, "POST", pathname, payload, {
        "Content-Type": "application/json",
        "x-bitbot-device": devId,
        "x-bitbot-timestamp": ts,
        "x-bitbot-nonce": nonce,
        "x-bitbot-signature": sig,
      });
    };

    // ---- P14 手机上能看到产物清单 -------------------------------------
    const arts = await getSigned("/v1/artifacts");
    check(
      "P14 签名能读产物清单",
      arts.status === 200 && arts.body.ok === true && arts.body.count === 1 &&
        arts.body.artifacts[0].id === "report-room-test_1" &&
        arts.body.artifacts[0].title === "手机看得到的成稿",
      JSON.stringify(arts.body).slice(0, 240),
    );

    // ---- P15 按 id 读正文；坏 id / 不存在都要拒绝 ----------------------
    const one = await getSigned("/v1/artifact?id=" + encodeURIComponent("report-room-test_1"));
    const badId = await getSigned("/v1/artifact?id=" + encodeURIComponent("../secrets"));
    const missing = await getSigned("/v1/artifact?id=nope-404");
    check(
      "P15 产物正文只按 id 读，坏 id 与不存在都拒",
      one.status === 200 && one.body.ok === true && one.body.text.includes("# 成稿") &&
        badId.status === 400 && badId.body.error === "bad_artifact_id" &&
        missing.status === 404 && missing.body.error === "artifact_not_found",
      JSON.stringify({ one: one.status, bad: badId.body, missing: missing.body }).slice(0, 260),
    );


    // ---- P17 手机上看得见正在跑的团队 ---------------------------------
    const tl = await getSigned("/v1/tasks");
    const item = ((tl.body && tl.body.tasks) || [])[0] || {};
    check(
      "P17 签名能读任务清单（含可刹停/可插话标记）",
      tl.status === 200 && tl.body.ok === true && tl.body.count === 1 &&
        item.task_sig === "room-test|m1" && item.room_title === "内容组" &&
        item.can && item.can.cancel === true && item.can.steer === true,
      JSON.stringify(tl.body).slice(0, 260),
    );

    // ---- P18 手机能刹停 / 插话（参数按桌面函数形状转交） --------------
    const sigSeg = encodeURIComponent("room-test|m1");
    const cancelled = await signedPost("/v1/tasks/" + sigSeg + "/cancel", JSON.stringify({ room_id: "room-test", reason: "user_stop" }));
    const steerBody = JSON.stringify({ room_id: "room-test", text: "换成第二个选题" });
    const steered = await signedPost("/v1/tasks/" + sigSeg + "/steer", steerBody);
    check(
      "P18 手机能刹停并插话（原样交给桌面函数）",
      cancelled.status === 200 && cancelled.body.ok === true && cancelled.body.cancelled === 1 &&
        taskCalls[0] && taskCalls[0].action === "cancel" && taskCalls[0].sig === "room-test|m1" &&
        steered.status === 200 && steered.body.ok === true && steered.body.current_turn_sees === false &&
        taskCalls[1] && taskCalls[1].action === "steer" && taskCalls[1].text === "换成第二个选题",
      JSON.stringify({ c: cancelled.body, s: steered.body, calls: taskCalls }).slice(0, 300),
    );

    // ---- P18b 刹停/插话的拒绝口径（缺群号 400、没签名 401） -----------
    const noRoomId = await signedPost("/v1/tasks/" + sigSeg + "/cancel", JSON.stringify({}));
    const unsignedTask = await request(port, "POST", "/v1/tasks/" + sigSeg + "/cancel", JSON.stringify({ room_id: "room-test" }), { "Content-Type": "application/json" });
    check(
      "P18b 任务指令的拒绝口径（缺 room_id 400 / 没签名 401）",
      noRoomId.status === 400 && noRoomId.body.error === "room_id_required" &&
        unsignedTask.status === 401,
      JSON.stringify({ noRoom: [noRoomId.status, noRoomId.body.error], unsigned: unsignedTask.status }).slice(0, 200),
    );

    // ---- P19 改向：真的换目标并让团队重跑（不是只写一行转录） ---------
    {
      const before = roomCalls.length;
      const replanned = await signedPost("/v1/tasks/" + sigSeg + "/replan", JSON.stringify({ room_id: "room-test", task: "改成讲园区储能" }));
      const call = taskCalls.filter((c) => c.action === "replan").slice(-1)[0] || null;
      const rerun = roomCalls.slice(before).slice(-1)[0] || null;
      check(
        "P19 手机能改向（原样交给 replanRoomTask，并触发这一轮重跑）",
        replanned.status === 200 && replanned.body.ok === true && replanned.body.restarted === true &&
          call && call.task === "改成讲园区储能" && call.sig === "room-test|m1" &&
          rerun && rerun.room === "room-test" && rerun.force === true,
        JSON.stringify({ r: replanned.body, call, rerun }).slice(0, 300),
      );
      const noTask = await signedPost("/v1/tasks/" + sigSeg + "/replan", JSON.stringify({ room_id: "room-test" }));
      check("P19b 改向缺新目标 ⇒ 400 task_required", noTask.status === 400 && noTask.body.error === "task_required", JSON.stringify(noTask.body).slice(0, 160));
    }

    // ---- P20 换人：from 按 id、to 按 id，歧义如实 409 -------------------
    {
      const swapped = await signedPost("/v1/tasks/" + sigSeg + "/swap", JSON.stringify({ room_id: "room-test", from_bot: "b-1", to_bot: "b-2" }));
      const call = taskCalls.filter((c) => c.action === "swap").slice(-1)[0] || null;
      check(
        "P20 手机能换人（from_bot/to_bot 原样转交，回执带接手的人）",
        swapped.status === 200 && swapped.body.ok === true && swapped.body.to_bot_name === "主笔" &&
          call && call.fromBot === "b-1" && call.toBot === "b-2" && call.roomId === "room-test",
        JSON.stringify({ s: swapped.body, call }).slice(0, 260),
      );
      const noFrom = await signedPost("/v1/tasks/" + sigSeg + "/swap", JSON.stringify({ room_id: "room-test", to_bot: "b-2" }));
      const amb = await signedPost("/v1/tasks/" + sigSeg + "/swap", JSON.stringify({ room_id: "room-test", from_bot: "b-1", to_bot: "b-amb" }));
      check(
        "P20b 换人的拒绝口径（缺 from 400 / 同名歧义 409）",
        noFrom.status === 400 && noFrom.body.error === "from_bot_required" &&
          amb.status === 409 && amb.body.error === "ambiguous_bot",
        JSON.stringify({ noFrom: [noFrom.status, noFrom.body.error], amb: [amb.status, amb.body.error] }).slice(0, 200),
      );
    }

    // ---- P12 手机能看见「谁在等批准」 ---------------------------------
    const pend = await getSigned("/v1/approvals");
    check(
      "P12 签名能读待批准清单",
      pend.status === 200 && pend.body.ok === true && pend.body.count === 1 &&
        pend.body.pending[0].id === "ap-1" && pend.body.pending[0].kind === "network",
      JSON.stringify(pend.body).slice(0, 220),
    );

    // ---- P13 手机上能批（批完队列里就没了）----------------------------
    const decideBody = JSON.stringify({ decision: "allow_once" });
    const ts5 = String(Date.now());
    const nonce5 = "web-approve-" + crypto.randomBytes(6).toString("hex");
    const sig5 = deviceKeys.signTurn(
      browser.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      devId,
      ts5,
      nonce5,
      decideBody,
    );
    const decided = await request(port, "POST", "/v1/approvals/ap-1/decide", decideBody, {
      "Content-Type": "application/json",
      "x-bitbot-device": devId,
      "x-bitbot-timestamp": ts5,
      "x-bitbot-nonce": nonce5,
      "x-bitbot-signature": sig5,
    });
    const pend2 = await getSigned("/v1/approvals");
    check(
      "P13 手机上批准这一次，队列清空",
      decided.status === 200 && decided.body.ok === true &&
        pend2.status === 200 && pend2.body.count === 0,
      JSON.stringify({ decided: decided.body, after: pend2.body }).slice(0, 260),
    );

    // ---- P16 手机能往群里发话：202 接下 + 原样交给桌面编排 -----------
    const roomBody = JSON.stringify({ room_id: "room-test", text: "这次换第二个选题" });
    const ts6 = String(Date.now());
    const nonce6 = "web-room-" + crypto.randomBytes(6).toString("hex");
    const sig6 = deviceKeys.signTurn(
      browser.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      devId,
      ts6,
      nonce6,
      roomBody,
    );
    const roomSend = await request(port, "POST", "/v1/room/send", roomBody, {
      "Content-Type": "application/json",
      "x-bitbot-device": devId,
      "x-bitbot-timestamp": ts6,
      "x-bitbot-nonce": nonce6,
      "x-bitbot-signature": sig6,
    });
    /* 只数**手机发话**那一种编排；改向触发的重跑也在 roomCalls 里（force:true），
       但它不是「群里发了一句」。按 force 分开数，别让前一条断言吃掉后一条的样本。 */
    const plainRoomCalls = () => roomCalls.filter((c) => c.force !== true);
    const roomCall = plainRoomCalls()[0] || {};
    check(
      "P16 手机能往群里发话（202 接下、原样交给桌面编排）",
      roomSend.status === 202 && roomSend.body.ok === true && roomSend.body.accepted === true &&
        roomSend.body.room_id === "room-test" &&
        roomCall.room === "room-test" && roomCall.task === "这次换第二个选题" &&
        /^mobile-/.test(String(roomCall.message_id || "")),
      JSON.stringify({ res: roomSend.body, call: roomCall }).slice(0, 240),
    );

    // ---- P16b 群不存在 / 没正文 / 没签名：都要拒 ----------------------
    const noRoom = await signedPost("/v1/room/send", JSON.stringify({ room_id: "room-nope", text: "喂" }));
    const noText = await signedPost("/v1/room/send", JSON.stringify({ room_id: "room-test", text: "  " }));
    const unsigned = await request(port, "POST", "/v1/room/send", roomBody, { "Content-Type": "application/json" });
    check(
      "P16b 群发言的拒绝口径（群不存在 404 / 没正文 400 / 没签名 401）",
      noRoom.status === 404 && noRoom.body.error === "room_not_found" &&
        noText.status === 400 && noText.body.error === "text_required" &&
        unsigned.status === 401 && plainRoomCalls().length === 1,
      JSON.stringify({ noRoom: [noRoom.status, noRoom.body.error], noText: [noText.status, noText.body.error], unsigned: unsigned.status, calls: plainRoomCalls().length }).slice(0, 240),
    );

    // ---- P7 配对码一次性 ---------------------------------------------
    const again = await request(
      port,
      "POST",
      "/v1/pair/redeem",
      JSON.stringify({ code, machine_kind: "mobile", device_public_key: browser.pem }),
      { "Content-Type": "application/json" },
    );
    check("P7 配对码只能用一次", again.status === 400 && again.body.error === "invalid_code", JSON.stringify(again.body).slice(0, 160));
  } finally {
    await server.stop();
  }

  console.log("prove_mobile_console_pairing: PASS=" + pass + " FAIL=" + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("prove_mobile_console_pairing crashed:", e);
  process.exit(1);
});
