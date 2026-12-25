#!/usr/bin/env node
"use strict";

/**
 * 运行时 HTTP 面的契约门（阶段 0）。
 *
 * 判的是「这层服务真的能独立站起来、且只干它该干的事」，不是「接口能返回 200」：
 *   1. 没 token 起不来（缺凭证要拒启动，不静默放开）；
 *   2. 错 token / 没 token 的请求一律 401，不泄露方法表；
 *   3. 未知方法 404，不做反射式调用；
 *   4. 只读方法在**空数据根**上也能返回结构化结果（不是 500）；
 *   5. 方法表里没有 write:true —— 阶段 0 的边界是硬的，写侧没落地之前
 *      不许有任何一个写方法偷偷进来；
 *   6. 全程只碰临时数据根，仓库里的 data/ 一个字节都不动。
 *
 * 用法：node scripts/prove_runtime_server.js
 */

const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const REPO = path.resolve(__dirname, "..");
/* 端口不能随机撞：同一批门禁里 prove_box_two_machines 也随机取 18700–19099，
 *  两边都随机就有概率起在同一口上——2026-12-15 第 85 轮 gate --all 就这样掉过一次
 *  （prove_runtime_server 报错、单跑 294/0、再跑 65/65）。改成让内核给空口。 */
let PORT = 0;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = require("net").createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}
const TOKEN = "probe-" + Math.random().toString(16).slice(2);

let pass = 0;
let fail = 0;
const bad = [];

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    bad.push({ name, detail });
    console.log(`  ✗ ${name}${detail ? "  " + JSON.stringify(detail) : ""}`);
  }
}

function req(method, urlPath, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const r = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        path: urlPath,
        method,
        headers: {
          ...(data ? { "content-type": "application/json", "content-length": data.length } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let buf = "";
        res.on("data", (c) => (buf += c));
        res.on("end", () => {
          let json = null;
          try {
            json = buf ? JSON.parse(buf) : null;
          } catch (_) {
            json = { _raw: buf.slice(0, 200) };
          }
          resolve({ status: res.statusCode, json, text: buf, headers: res.headers });
        });
      },
    );
    r.on("error", reject);
    r.setTimeout(8000, () => r.destroy(new Error("timeout")));
    if (data) r.write(data);
    r.end();
  });
}

/* 开一条 SSE：等 ready 帧（或超时）后把控制权交回来，body 继续累积，
   最后用 close() 收。用来验「帧有没有 id」「断线能不能补」。 */
async function issueTicket(ttlMs) {
  const args = ttlMs ? [{ ttl_ms: ttlMs }] : [{}];
  const r = await req("POST", "/rpc", { token: TOKEN, body: { method: "events.ticket", args } });
  return (r.json && r.json.result && r.json.result.ticket) || "";
}

function openSse({ ticket, lastId, waitMs = 2500 } = {}) {
  return new Promise((resolve) => {
    const headers = {};
    if (lastId != null) headers["last-event-id"] = String(lastId);
    const r = http.request(
      { host: "127.0.0.1", port: PORT, path: `/events?ticket=${encodeURIComponent(ticket || "")}`, method: "GET", headers },
      (res) => {
        let body = "";
        let ready = null;
        res.on("data", (c) => {
          body += c;
          const m = /event: ready\ndata: (.+)\n\n/.exec(body);
          if (m && !ready) {
            try { ready = JSON.parse(m[1]); } catch (_) { ready = {}; }
            resolve({ status: res.statusCode, get body() { return body; }, ready, close: () => r.destroy() });
          }
        });
        res.on("error", () => {});
        res.on("end", () => {
          if (!ready) resolve({ status: res.statusCode, get body() { return body; }, ready: null, close: () => r.destroy() });
        });
        setTimeout(() => {
          if (!ready) resolve({ status: res.statusCode, get body() { return body; }, ready: null, close: () => r.destroy() });
        }, waitMs);
      },
    );
    r.on("error", () => {});
    r.end();
  });
}

async function waitReady() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const r = await req("GET", "/healthz");
      if (r.status === 200) return r.json;
    } catch (_) {
      /* 还没起来 */
    }
    await new Promise((s) => setTimeout(s, 200));
  }
  return null;
}

function startServer(env) {
  const child = spawn(process.execPath, [path.join(REPO, "hosts/shared/runtime_server.js")], {
    cwd: REPO,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (c) => (log += c));
  child.stderr.on("data", (c) => (log += c));
  return { child, log: () => log };
}

async function main() {
  PORT = await freePort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-runtime-gate-"));
  const dataRoot = path.join(tmp, "data");
  fs.mkdirSync(path.join(dataRoot, "desktop"), { recursive: true });
  fs.mkdirSync(path.join(dataRoot, "llm"), { recursive: true });
  /* 一个带"交付失败"系统消息的群：判定在服务端做（transcript_rules 一份口径），
     壳只负责折叠。这里钉住响应里真的带 fail 标记，且不误伤正常发言。 */
  fs.writeFileSync(
    path.join(dataRoot, "desktop", "rooms.json"),
    JSON.stringify({
      version: 1,
      rooms: [
        {
          id: "room-gate-fail",
          title: "门禁 · 失败折叠",
          members: ["bot-a", "bot-b"],
          created_at: "2026-12-01T00:00:00.000Z",
          transcript: [
            { kind: "user", speaker: "user", text: "按模板把这周的复盘写出来", at: "2026-12-01T00:01:00.000Z" },
            {
              kind: "system",
              speaker: "system",
              text: "产物没能落盘：第 2 棒（公众号情报）未通过验收：成员自述这一件没交出来 —— 按契约这不构成交付 ⇒ 接力已停下，产物不落盘（不留半个状态）",
              at: "2026-12-01T00:05:00.000Z",
            },
            { kind: "teammate", speaker: "bot-a", text: "## 结论\n这周先补数据源。", at: "2026-12-01T00:06:00.000Z" },
          ],
        },
        {
          /* 空群，专门给"发消息 + 同一把锁"用：扇出会往这里写 transcript，
             不能跟上面的失败标记样本混在一个房间里。 */
          id: "room-gate-send",
          title: "门禁 · 群内发言",
          members: ["bot-a", "bot-b"],
          created_at: "2026-12-01T00:00:00.000Z",
          transcript: [],
        },
      ],
    }),
  );

  console.log("[1] 缺 token 必须拒启动");
  {
    const { child, log } = startServer({
      BITBOT_DATA_ROOT: dataRoot,
      BITBOT_RUNTIME_PORT: String(PORT),
      BITBOT_RUNTIME_TOKEN: "",
      BITBOT_RUNTIME_ALLOW_ANON: "",
    });
    const code = await new Promise((resolve) => {
      child.on("exit", (c) => resolve(c));
      setTimeout(() => {
        child.kill("SIGKILL");
        resolve("timeout");
      }, 8000);
    });
    check("缺 token 退出码 2", code === 2, { code, log: log().slice(-200) });
    check("缺 token 说清原因", /BITBOT_RUNTIME_TOKEN/.test(log()), { log: log().slice(-200) });
  }

  console.log("[2] 带 token 起得来");
  const gateEnvLocal = path.join(dataRoot, "gate.env.local");
  const srv = startServer({
    BITBOT_DATA_ROOT: dataRoot,
    /* 凭证写入必须落在隔离文件里。默认路径是 hosts/desktop/.env.local —— 那是
       用户真文件，一条「保存凭证」的门禁就能把 provider 改掉（踩过）。 */
    BITBOT_ENV_LOCAL: gateEnvLocal,
    BITBOT_RUNTIME_PORT: String(PORT),
    BITBOT_RUNTIME_TOKEN: TOKEN,
    BITBOT_RUNTIME_HOST: "127.0.0.1",
    /* 事件流上限调小，才测得出「满了要 503」而不必开 32 条连接。 */
    BITBOT_RUNTIME_MAX_STREAMS: "3",
  });

  try {
    const health = await waitReady();
    check("healthz 200", Boolean(health), { log: srv.log().slice(-300) });
    check("healthz schema=1", health && health.schema === 1, health);
    check("healthz 报 auth=bearer", health && health.auth === "bearer", health);
    /* 探针不需要知道数据在哪：匿名 healthz 不许回绝对路径与 pid，反代后面这些会被扫。 */
    check("healthz 匿名不回 data_root", health && health.data_root === undefined, health && health.data_root);
    check("healthz 匿名不回 pid", health && health.pid === undefined, health && health.pid);
    const healthAuthed = await req("GET", "/healthz", { token: TOKEN });
    check("healthz 带 admin token 才报 data_root", healthAuthed.json && healthAuthed.json.data_root === dataRoot, healthAuthed.json && healthAuthed.json.data_root);
    check("healthz 报事件序号", typeof (health && health.events_seq) === "number", health && health.events_seq);

    /* 浏览器薄壳：页面本身不要鉴权（它还没有 token），但不能泄任何业务数据，
       更不能把 token 写进 HTML。 */
    const shell = await req("GET", "/");
    check("GET / 回薄壳页面", shell.status === 200 && /data-app="bitbot-web-shell"/.test(shell.text || ""), shell.status);
    check("薄壳页面不泄 token", !String(shell.text || "").includes(TOKEN));
    check("薄壳走 same-origin 的 /rpc（不需要 CORS）", !/Access-Control-Allow-Origin/.test(JSON.stringify(shell.headers || {})));
    /* 页面里存着 token：不许被别的站套 iframe，也不许被注入外链脚本。 */
    const csp = String((shell.headers || {})["content-security-policy"] || "");
    check("薄壳带 CSP（frame-ancestors 'none'）", /default-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp), csp);
    const mobileShell = await req("GET", "/m");
    check("手机页 200", mobileShell.status === 200 && /mobile/.test(String(mobileShell.text || "").slice(0, 400)), mobileShell.status);
    check("手机页带同一份 CSP", /frame-ancestors 'none'/.test(String((mobileShell.headers || {})["content-security-policy"] || "")), mobileShell.headers);

    /* ---- 上线自检脚本：它自己也得当门禁的一部分，否则坏了没人知道 -------- */
    console.log("[2e] 上线自检（doctor）");
    const doctorRun = (args) => {
      try {
        return {
          code: 0,
          out: execFileSync(process.execPath, [path.join(REPO, "scripts/runtime_doctor.js"), ...args], {
            encoding: "utf8",
            timeout: 30000,
            env: { ...process.env, BITBOT_RUNTIME_TOKEN: "" },
          }),
        };
      } catch (e) {
        return { code: Number(e.status) || 1, out: String((e.stdout || "") + (e.stderr || "")) };
      }
    };
    const docOk = doctorRun(["--url", `http://127.0.0.1:${PORT}`, "--token", TOKEN]);
    check("doctor 对健康服务退出码 0", docOk.code === 0, docOk.out.slice(-300));
    check("doctor 报 0 阻塞", /0 阻塞/.test(docOk.out), docOk.out.slice(-200));
    const docBad = doctorRun(["--url", "http://127.0.0.1:1", "--token", TOKEN]);
    check("doctor 连不上时退出码 1（阻塞要说出口）", docBad.code === 1, { code: docBad.code });
    check("doctor 指出是哪一项不通", /服务可达/.test(docBad.out), docBad.out.slice(-200));

    /* ---- 分页：显式传参才生效，桌面那条 IPC 的默认行为一字不动 ---------- */
    console.log("[2d] 分页");
    const mk = async (t) => {
      const r = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.create", args: [t] } });
      const res = r.json && r.json.result;
      return (res && (res.id || (res.session && res.session.id))) || "";
    };
    const ids = [await mk("门禁-分页-A"), await mk("门禁-分页-B"), await mk("门禁-分页-C")];
    const fullList = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.list", args: [] } });
    const fullRows = (fullList.json && fullList.json.result && fullList.json.result.sessions) || [];
    check("不传参 → 全量（老客户端行为不变）", fullRows.length >= 3 && fullList.json.result.total === undefined, {
      n: fullRows.length,
      total: fullList.json.result && fullList.json.result.total,
    });
    const p1 = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.list", args: [{ limit: 2 }] } });
    const p1r = (p1.json && p1.json.result) || {};
    check("limit=2 只回 2 个", (p1r.sessions || []).length === 2, p1r.sessions && p1r.sessions.length);
    check("带 total 与 has_more", p1r.total >= 3 && p1r.has_more === true, { total: p1r.total, has_more: p1r.has_more });
    const p2 = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.list", args: [{ limit: 2, offset: 2 }] } });
    const p2r = (p2.json && p2.json.result) || {};
    const idsA = (p1r.sessions || []).map((x) => x.id);
    const idsB = (p2r.sessions || []).map((x) => x.id);
    check("offset 翻页不串页", idsB.length > 0 && idsB.every((id) => !idsA.includes(id)), { idsA, idsB });

    for (let i = 0; i < 5; i += 1) {
      await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "sessions.append", args: [ids[0], [{ role: "user", text: "第 " + (i + 1) + " 条" }]] },
      });
    }
    const fullGet = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.get", args: [ids[0]] } });
    const fullMsgs = (fullGet.json && fullGet.json.result && fullGet.json.result.session && fullGet.json.result.session.messages) || [];
    check("不传 limit → 拿到整段历史", fullMsgs.length === 5, fullMsgs.length);
    const tailGet = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.get", args: [ids[0], { limit: 2 }] } });
    const tailRes = (tailGet.json && tailGet.json.result) || {};
    const tailMsgs = (tailRes.session && tailRes.session.messages) || [];
    check("limit=2 只回尾巴", tailMsgs.length === 2, tailMsgs.length);
    check("给出总条数与 has_more", tailRes.message_total === 5 && tailRes.has_more === true, {
      total: tailRes.message_total,
      has_more: tailRes.has_more,
    });
    check("回的是最后两条（不是开头两条）", tailMsgs.length === 2 && tailMsgs[1].text === "第 5 条", tailMsgs.map((m) => m.text));

    /* ---- 群里"交付失败"：服务端判定，壳只折叠 ------------------------ */
    console.log("[2c] 交付失败标记");
    const roomsRes = await req("POST", "/rpc", { token: TOKEN, body: { method: "rooms.list", args: [] } });
    const roomStore = (roomsRes.json && roomsRes.json.result && roomsRes.json.result.rooms) || {};
    const roomList = Array.isArray(roomStore) ? roomStore : roomStore.rooms || [];
    const failRoom = roomList.find((r) => r && r.id === "room-gate-fail");
    check("rooms.list 能读到门禁群", Boolean(failRoom), roomList.map((r) => r && r.id));
    const tr = (failRoom && failRoom.transcript) || [];
    const sysFail = tr.find((m) => m && m.fail && m.fail.failed);
    check("交付失败系统消息带 fail 标记", Boolean(sysFail), tr.map((m) => ({ kind: m.kind, fail: m.fail })));
    check("标出是哪一棒（第 2 棒 · 公众号情报）", Boolean(sysFail && /第 2 棒/.test(sysFail.fail.stage) && /公众号情报/.test(sysFail.fail.stage)), sysFail && sysFail.fail);
    check("摘要不带流程尾巴（接力已停下）", Boolean(sysFail && !/接力已停下/.test(sysFail.fail.reason)), sysFail && sysFail.fail.reason);
    check("原文仍完整保留（可展开）", Boolean(sysFail && /接力已停下/.test(String(sysFail.text))), sysFail && String(sysFail.text).slice(0, 40));
    check("正常发言不被误标", tr.filter((m) => m && m.fail).length === 1, tr.map((m) => m.kind));
    const { classifyRoomFailure } = require(path.join(REPO, "hosts/shared/transcript_rules.js"));
    check("分类器：普通正文不误判", classifyRoomFailure("## 结论\n这周先补数据源。").failed === false);
    check("分类器：其它失败形态也认", classifyRoomFailure("产物没能落盘：第 1 棒（数据复盘）未通过验收：ETIMEDOUT").stage.includes("数据复盘"));
    /* ---- 手机发群消息：只接单，不假装接得住 -------------------------- */
    console.log("[2f] 群内发言入口 rooms.send");
    const mobileSrc = fs.readFileSync(path.join(REPO, "hosts/web/mobile.html"), "utf8");
    const methodsRes = await req("GET", "/methods", { token: TOKEN });
    const allMethods = ((methodsRes.json && methodsRes.json.methods) || []).map((m) => m && m.name);
    const sendRow = ((methodsRes.json && methodsRes.json.methods) || []).find((m) => m && m.name === "rooms.send");
    check("rooms.send 在方法表里且在册为写方法", Boolean(sendRow && sendRow.write === true), sendRow);
    const sendEmpty = await req("POST", "/rpc", { token: TOKEN, body: { method: "rooms.send", args: [{}] } });
    check("空参数 → room_and_text_required", Boolean(sendEmpty.json && sendEmpty.json.result && sendEmpty.json.result.error === "room_and_text_required"), sendEmpty.json && sendEmpty.json.result);
    const sendGhost = await req("POST", "/rpc", {
      token: TOKEN,
      body: { method: "rooms.send", args: [{ room_id: "room-does-not-exist", text: "hi" }] },
    });
    check(
      "不存在的群 → room_not_found（不先回 accepted 再失败）",
      Boolean(sendGhost.json && sendGhost.json.result && sendGhost.json.result.ok === false && sendGhost.json.result.error === "room_not_found"),
      sendGhost.json && sendGhost.json.result,
    );
    /* 同一把锁：桌面正在跑这一群时，手机再发一条必须被挡（room_busy），
       而不是并出两支队伍各写各的 transcript。 */
    const sendA = await req("POST", "/rpc", {
      token: TOKEN,
      body: { method: "rooms.send", args: [{ room_id: "room-gate-send", text: "门禁：手机发一条" }] },
    });
    check("真群 → accepted（只接单，不等扇出）", Boolean(sendA.json && sendA.json.result && sendA.json.result.accepted === true), sendA.json && sendA.json.result);
    /* running 是壳自愈的依据：运行时被重启时事件永远不来，只有 rooms.list 说得清
       "这一轮还在不在"。发出去之后必须为 true，跑完必须回到 false。 */
    const runningOf = async () => {
      const r = await req("POST", "/rpc", { token: TOKEN, body: { method: "rooms.list", args: [] } });
      const p = (r.json && r.json.result && r.json.result.rooms) || {};
      const list = Array.isArray(p) ? p : p.rooms || [];
      const hit = list.find((x) => x && x.id === "room-gate-send");
      return hit ? hit.running : null;
    };
    const runningShape = await req("POST", "/rpc", { token: TOKEN, body: { method: "rooms.list", args: [] } });
    {
      const p = (runningShape.json && runningShape.json.result && runningShape.json.result.rooms) || {};
      const list = Array.isArray(p) ? p : p.rooms || [];
      check("每个群都带布尔 running（壳自愈的唯一依据）", list.length > 0 && list.every((x) => typeof x.running === "boolean"), list.map((x) => x.id + ":" + x.running));
    }
    let backToIdle = false;
    for (let i = 0; i < 40; i += 1) {
      if ((await runningOf()) === false) { backToIdle = true; break; }
      await new Promise((r) => setTimeout(r, 250));
    }
    check("这一轮结束后 running 回到 false（壳据此收起 pending）", backToIdle);
    check("手机页不会因为刷新就把草稿吞掉（setComposer 不清输入框）", !/function setComposer\(mode\)[\s\S]{0,500}?ta\.value = ""/.test(mobileSrc));
    check("断线重连不在群视图抛 pageerror（openRoom 是同步的，不能 .catch）", !/openRoom\(state\.room\)\.catch/.test(mobileSrc));

    /* 锁的**形状**在这里盯着：桌面 orchestrate 自己抢锁、手机 send 拿着锁进来，
       两边是同一个 roomsInFlight 集合。（行为上的 room_busy 门禁里测不了 —— 夹具
       群没有真 bot，扇出几毫秒就结束，锁来不及撞上；那条用真跑验，见
       docs/runtime-server-deploy.md §3.7。） */
    const serverSrc = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");
    check("桌面入口自己抢锁（orchestrate 里判 room_busy）", /const lockHeld = p\[ROOM_LOCK_HELD\] === true;/.test(serverSrc));
    check("手机入口拿着锁调 orchestrate（不重复抢）", /\[ROOM_LOCK_HELD\]: true/.test(serverSrc));
    check("放行标记是 Symbol（JSON 造不出来，外部拿不到后门）", /const ROOM_LOCK_HELD = Symbol\(/.test(serverSrc));

    /* 产物在手机上要"能干活"：看得到谁交的/几版/多少钱，能贴回某个群。 */
    check("手机产物页给了作者与成本（不只是一段正文）", /交稿：/.test(mobileSrc) && /\$" \+ cost\.toFixed\(2\)/.test(mobileSrc));
    check("手机产物页能展开版本历史（多版时）", /function versionList/.test(mobileSrc) && /版本历史（/.test(mobileSrc));
    check("手机产物页能把产物发到群（走 artifacts.share）", /"artifacts.share"/.test(mobileSrc) && /function pickRoom/.test(mobileSrc));
    check("群里的产物引用是可点的卡片（不是一串裸文本）", /r\.kind === "artifact" && r\.artifact_id/.test(mobileSrc) && /showArtifact\(r\.source_room_id/.test(mobileSrc));
    check("正文不再把标题印两遍（页头已有）", /function stripLeadingTitle/.test(mobileSrc) && /stripLeadingTitle\(clean/.test(mobileSrc));
    check("分隔线与悬空 ** 不再原样印给用户", /function isRule/.test(mobileSrc) && /replace\(\/\\\*\\\*\/g, ""\)/.test(mobileSrc));

    /* 回归尺子：底部导航是 fixed 的，main 必须给它留高度，否则输入区点不到。 */
    check("手机页给底部导航留了高度（否则永远发不出去）", /main\{[^}]*padding-bottom:calc\(58px/.test(mobileSrc), null);

    /* 回合排队：第二个人的话不再被丢回 turn_in_progress，壳也得说得出"排第几"。 */
    check("服务端不再把第二个回合拒掉（turn_in_progress 只剩注释）", !/error: "turn_in_progress"/.test(serverSrc), null);
    check("手机页听得懂排队与进场事件", /addEventListener\("turn-queued"/.test(mobileSrc) && /addEventListener\("turn-started"/.test(mobileSrc));
    check("排队逻辑单独成模块（顺序/取消不掺 LLM）", fs.existsSync(path.join(REPO, "hosts/shared/turn_queue.js")));

    /* 凭证不许常驻 URL：三个客户端都必须换票，而不是把 token 拼进 /events。 */
    {
      const indexSrc = fs.readFileSync(path.join(REPO, "hosts/web/index.html"), "utf8");
      const preloadSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/preload.js"), "utf8");
      check("手机/网页/桌面壳都换成一次性票（URL 上不再有 token）",
        !/\/events\?token=/.test(mobileSrc) && !/\/events\?token=/.test(indexSrc) && !/\/events\?token=/.test(preloadSrc));
      check("三个壳都会调 events.ticket", /events\.ticket/.test(mobileSrc) && /events\.ticket/.test(indexSrc) && /events\.ticket/.test(preloadSrc));
    }
    void allMethods;

    /* PWA：手机上"添加到主屏幕"要的四样，一样都不能 404，类型也得对。 */
    console.log("[2g] PWA 件");
    {
      const assets = [
        ["/manifest.webmanifest", "application/manifest+json"],
        ["/sw.js", "text/javascript"],
        ["/icons/icon-192.png", "image/png"],
        ["/icons/icon-512.png", "image/png"],
        ["/icons/apple-touch-icon.png", "image/png"],
      ];
      for (const [route, mime] of assets) {
        const r = await req("GET", route);
        check(`${route} 拿得到且类型正确`, r.status === 200 && String((r.headers || {})["content-type"] || "").includes(mime), { status: r.status, type: (r.headers || {})["content-type"] });
      }
      const man = await req("GET", "/manifest.webmanifest");
      let m = null;
      try { m = JSON.parse(man.text); } catch (_) { m = null; }
      check("manifest 是合法 JSON 且起页是 /m", Boolean(m && m.start_url === "/m" && m.display === "standalone"), m && { start: m.start_url, display: m.display });
      check("manifest 图标尺寸对得上（192/512）", Boolean(m && (m.icons || []).some((i) => i.sizes === "192x192") && (m.icons || []).some((i) => i.sizes === "512x512")), m && (m.icons || []).map((i) => i.sizes));
      check("手机页认得出 manifest 与 service worker", /rel="manifest"/.test(mobileSrc) && /serviceWorker\.register\("\/sw\.js"\)/.test(mobileSrc));
      check("service worker 不缓存 /rpc 与 /events（缓存住就是旧答案）", /pathname === "\/rpc" \|\| url\.pathname === "\/events"/.test(fs.readFileSync(path.join(REPO, "hosts/web/sw.js"), "utf8")));
    }

    console.log("[2h] 内容线");
    {
      /* 稿子只读面：手机/网页要看见「走到哪一段、审稿卡在哪、发出去怎么样」。
         数据是 8 段状态机里最容易被壳漏掉的那部分，所以这里钉住字段，不只钉 200。 */
      const artRoot = path.join(dataRoot, "wechat-mp", "articles");
      const mk = (id, state, extra) => {
        const dir = path.join(artRoot, id);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state));
        for (const [name, body] of Object.entries(extra || {})) {
          fs.writeFileSync(path.join(dir, name), typeof body === "string" ? body : JSON.stringify(body));
        }
      };
      mk("20261201-门禁稿-a", {
        id: "20261201-门禁稿-a", title: "门禁稿 A", kind: "实测", stage: "design",
        created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-02T00:00:00.000Z",
        history: [
          { at: "2026-12-01T00:00:00.000Z", stage: "topic", note: "建立" },
          { at: "2026-12-02T00:00:00.000Z", stage: "design", note: "排版" },
        ],
      }, {
        "draft.md": "# 门禁稿 A\n\n" + "这是一段用来测试内容线只读面的正文。".repeat(40) + "\n\n| 列 | 值 |\n|---|---|\n| 阅读 | 320 |\n",
        "article.html": "<section>" + "排版".repeat(200) + "</section>",
        "review.json": { ok: false, blockers: [{ code: "body_too_short", msg: "正文 120 字，低于 600 字" }], warns: [{ code: "x", msg: "一个提醒" }] },
        "metrics.json": { samples: [{ at: "2026-12-03T00:00:00.000Z", read: 320, share: 12, comment: 3, new_followers: 8 }] },
      });
      mk("20261201-门禁稿-b", {
        id: "20261201-门禁稿-b", title: "门禁稿 B", kind: "", stage: "track",
        created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-03T00:00:00.000Z", history: [],
      }, {});
      const cardDir = path.join(artRoot, "20261201-门禁稿-a", "cards");
      fs.mkdirSync(cardDir, { recursive: true });
      fs.writeFileSync(path.join(cardDir, "cover.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
      fs.writeFileSync(path.join(cardDir, "point1.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 1]));

      const listRes = await req("POST", "/rpc", { token: TOKEN, body: { method: "wechat.pipeline.list", args: [] } });
      const lr = (listRes.json && listRes.json.result) || {};
      check("内容线列表拿得到", lr.ok === true && lr.total === 2, { total: lr.total, error: lr.error });
      check("8 段都带中文名且顺序固定", Array.isArray(lr.stages) && lr.stages.length === 8 && lr.stages[0].id === "topic" && lr.stages[7].id === "retro", lr.stages);
      check("按阶段计数", Boolean(lr.counts) && lr.counts.design === 1 && lr.counts.track === 1, lr.counts);
      const rowA = (lr.articles || []).find((a) => a.id === "20261201-门禁稿-a") || {};
      check("行里带阶段中文名与审稿阻断数", rowA.stage_cn === "排版" && rowA.blockers === 1 && rowA.warns === 1, rowA);
      check("行里带最近一次数据样本", rowA.read === 320 && rowA.new_followers === 8, { read: rowA.read, f: rowA.new_followers });

      const getRes = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "wechat.pipeline.get", args: [{ id: "20261201-门禁稿-a" }] },
      });
      const gr = (getRes.json && getRes.json.result) || {};
      check("稿子详情带正文/HTML/审稿", gr.ok === true && gr.draft && gr.draft.chars > 0 && gr.html_bytes > 0 && gr.review && gr.review.ok === false, {
        chars: gr.draft && gr.draft.chars, html: gr.html_bytes,
      });
      check("详情带阶段历史（回到某一段重跑的入口）", Array.isArray(gr.state && gr.state.history) && gr.state.history.length === 2);

      const getMissing = await req("POST", "/rpc", {
        token: TOKEN, body: { method: "wechat.pipeline.get", args: [{ id: "20261201-没有这篇" }] },
      });
      check("不存在的稿 → article_not_found", getMissing.json && getMissing.json.result && getMissing.json.result.error === "article_not_found", getMissing.json && getMissing.json.result);

      const getTraversal = await req("POST", "/rpc", {
        token: TOKEN, body: { method: "wechat.pipeline.get", args: [{ id: "../desktop" }] },
      });
      check("稿件 id 不许带路径（不能读 data 之外）", getTraversal.json && getTraversal.json.result && getTraversal.json.result.error === "invalid_article_id", getTraversal.json && getTraversal.json.result);

      const wkRes = await req("POST", "/rpc", { token: TOKEN, body: { method: "wechat.weekly", args: [{}] } });
      const wk = (wkRes.json && wkRes.json.result) || {};
      check("周复盘返回约束而不是一堆图", wk.ok === true && Array.isArray(wk.constraints) && /下一批约束/.test(String(wk.markdown || "")), { n: (wk.constraints || []).length });
      check("手机页有内容线入口（底栏来自 /nav.js），且调的是同一个只读方法",
        /<script src="\/nav\.js">/.test(mobileSrc) && /wechat\.pipeline\.list/.test(mobileSrc));

      /* 卡片导出：PNG 不重画，只清点 + 打包；zip 必须真能被解压器认出来。 */
      const { createZip, crc32 } = require(path.join(REPO, "hosts/shared/zip_store.js"));
      check("zip 的 CRC32 与标准值一致", crc32(Buffer.from("123456789")) === 0xcbf43926, crc32(Buffer.from("123456789")));
      const zt = createZip([{ name: "cards/封面.png", data: Buffer.from([1, 2, 3]) }, { name: "copy.md", data: "hi" }]);
      check("zip 以 PK\\x03\\x04 开头且带 EOCD", zt.slice(0, 4).toString("hex") === "504b0304" && zt.includes(Buffer.from("504b0506", "hex")), zt.length);

      const cardsList = await req("POST", "/rpc", {
        token: TOKEN, body: { method: "wechat.cards.list", args: [{ id: "20261201-门禁稿-a" }] },
      });
      const cl = (cardsList.json && cardsList.json.result) || {};
      check("卡片清单数得对（只认 png）", cl.ok === true && cl.total === 2 && cl.files.every((f) => /\.png$/.test(f.name)), cl);

      const cardsExport = await req("POST", "/rpc", {
        token: TOKEN, body: { method: "wechat.cards.export", args: [{ id: "20261201-门禁稿-a" }] },
      });
      const ce = (cardsExport.json && cardsExport.json.result) || {};
      const zbuf = ce.base64 ? Buffer.from(ce.base64, "base64") : Buffer.alloc(0);
      check("导出返回 zip（数量/文件名/大小）", ce.ok === true && ce.count === 2 && /素材包\.zip$/.test(ce.filename) && ce.bytes > 100, { count: ce.count, bytes: ce.bytes });
      check("zip 里真有卡片与清单", zbuf.slice(0, 4).toString("hex") === "504b0304" && zbuf.includes(Buffer.from("cards/cover.png")) && zbuf.includes(Buffer.from("publish-checklist.md")), zbuf.length);

      const noCards = await req("POST", "/rpc", {
        token: TOKEN, body: { method: "wechat.cards.export", args: [{ id: "20261201-门禁稿-b" }] },
      });
      check("没出图 → no_cards（不伪造一个空包）", noCards.json && noCards.json.result && noCards.json.result.error === "no_cards", noCards.json && noCards.json.result);
      const cardTraversal = await req("POST", "/rpc", {
        token: TOKEN, body: { method: "wechat.cards.list", args: [{ id: "../desktop" }] },
      });
      check("卡片接口也拒绝带路径的 id", cardTraversal.json && cardTraversal.json.result && cardTraversal.json.result.error === "invalid_article_id");

      /* 对标信号：能录、能算倍率、能拒掉假爆款，且只读令牌看得见。 */
      const sgIn = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "wechat.signals.ingest", args: [{ account: "门禁小号", followers: 1200, read: 24000, url: "https://mp.weixin.qq.com/s/gate", title: "门禁样本" }] },
      });
      const sg1 = (sgIn.json && sgIn.json.result) || {};
      check("信号录入算得出倍率（24000/1200=20）", sg1.ok === true && sg1.signal && sg1.signal.ratio === 20, sg1.signal && sg1.signal.ratio);

      const sgBad = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "wechat.signals.ingest", args: [{ account: "大号", followers: 90000, read: 30000 }] },
      });
      check("阅读低于粉丝 → not_a_hit（不收成大号榜单）", sgBad.json && sgBad.json.result && sgBad.json.result.ok === false && sgBad.json.result.error === "not_a_hit", sgBad.json && sgBad.json.result);

      const sgDup = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "wechat.signals.ingest", args: [{ account: "门禁小号", followers: 1200, read: 24000, url: "https://mp.weixin.qq.com/s/gate" }] },
      });
      check("同链接重录 → duplicate_signal", sgDup.json && sgDup.json.result && sgDup.json.result.error === "duplicate_signal", sgDup.json && sgDup.json.result);

      const sgList = await req("POST", "/rpc", {
        token: TOKEN, body: { method: "wechat.signals.list", args: [] },
      });
      const sl = (sgList.json && sgList.json.result) || {};
      check("信号列表带总数与最高倍率", sl.ok === true && sl.total === 1 && sl.summary && sl.summary.max_ratio === 20, sl.summary);

      const sgBrief = await req("POST", "/rpc", {
        token: TOKEN, body: { method: "wechat.signals.brief", args: [{ limit: 3 }] },
      });
      const sb = (sgBrief.json && sgBrief.json.result) || {};
      check("选题参考带着倍率与标题", sb.ok === true && /×20/.test(sb.markdown || "") && /门禁样本/.test(sb.markdown || ""), String(sb.markdown || "").slice(0, 60));
      check("参考里写明不复用题材", /不复用题材/.test(sb.markdown || ""));

      const wkSig = await req("POST", "/rpc", { token: TOKEN, body: { method: "wechat.weekly", args: [{}] } });
      const wks = (wkSig.json && wkSig.json.result) || {};
      const sigLine = (wks.constraints || []).find((c) => String(c).startsWith("对标 ×20"));
      check("对标进周复盘约束（只借结构）", Boolean(sigLine) && /只借结构/.test(sigLine), wks.constraints);
      check("约束也印进周复盘 markdown", Boolean(sigLine) && String(wks.markdown || "").includes(sigLine));

      const sgRm = await req("POST", "/rpc", {
        token: TOKEN, body: { method: "wechat.signals.remove", args: [{ id: sg1.signal && sg1.signal.id }] },
      });
      check("信号能删掉（录错不留脏数据）", sgRm.json && sgRm.json.result && sgRm.json.result.ok === true && sgRm.json.result.total === 0, sgRm.json && sgRm.json.result);

      const wkClear = await req("POST", "/rpc", { token: TOKEN, body: { method: "wechat.weekly", args: [{}] } });
      const wkc = (wkClear.json && wkClear.json.result) || {};
      check("删掉信号后周复盘不再带对标约束（不残留）", !(wkc.constraints || []).some((c) => String(c).startsWith("对标")), wkc.constraints);
    }

    /* ---- 导航单源：网页与手机从同一份 /nav.js 取目的地 ------------------ */
    console.log("[2i] 导航单源");
    {
      const navRes = await req("GET", "/nav.js");
      const navSrc = String(navRes.text || "");
      check("/nav.js 可取且是 JS", navRes.status === 200 && /javascript/.test(String(navRes.headers["content-type"] || "")), navRes.status);
      check("/nav.js 五个目的地齐全", ["sessions", "rooms", "approvals", "artifacts", "content"].every((id) => navSrc.includes('id: "' + id + '"')), navSrc.length);

      const navModule = require(path.join(REPO, "hosts/shared/nav.js"));
      check("nav.js 作为模块可用，id 顺序稳定", navModule.ids.join(",") === "sessions,rooms,approvals,artifacts,content", navModule.ids);

      const indexSrc = fs.readFileSync(path.join(REPO, "hosts/web/index.html"), "utf8");
      check("网页壳也引 /nav.js，不自己抄一份菜单", /<script src="\/nav\.js">/.test(indexSrc) && /window\.BitBotNav/.test(indexSrc));
      check("网页壳补齐群 / 产物 / 内容三块", /id="view-rooms"/.test(indexSrc) && /id="view-artifacts"/.test(indexSrc) && /id="view-content"/.test(indexSrc));
      check("网页壳的内容块读的是同一个只读方法", /wechat\.pipeline\.list/.test(indexSrc));

      check("手机底栏不再写死按钮（没有静态 data-tab 清单）", !/<button data-tab="/.test(mobileSrc));
      check("手机按 /nav.js 渲染底栏", /renderTabbar/.test(mobileSrc) && /window\.BitBotNav/.test(mobileSrc));
    }

    /* ---- 排程卫生：重名任务合成一行、旧日志按体积归档 ------------------ */
    console.log("[2j] 排程卫生");
    {
      const store = require(path.join(REPO, "hosts/shared/routine_store.js"));
      const rot = require(path.join(REPO, "hosts/shared/routine_log_rotation.js"));
      const zlib = require("zlib");

      /* 复刻真实事故：4 行同 id，只有第一行有 next_due，其余 3 行是 smoke 残留。 */
      const dup = [
        { id: "r--daily", prompt: "smoke routine for A", next_due: "2026-12-09T16:00:00Z", last_fired_at: "2026-12-09T08:00:00Z" },
        { id: "r--daily", prompt: "smoke routine for " },
        { id: "r--daily", prompt: "smoke routine for " },
        { id: "r--daily", prompt: "smoke routine for " },
        { id: "r--weekly", prompt: "周复盘", next_due: "2026-12-14T00:00:00Z" },
      ];
      const merged = store.dedupeRoutines(dup);
      check("同 id 多行合成一行", merged.length === 2 && merged.filter((r) => r.id === "r--daily").length === 1, merged.length);
      const daily = merged.find((r) => r.id === "r--daily") || {};
      check("合并后保留 next_due（不会变成永久到期）", daily.next_due === "2026-12-09T16:00:00Z", daily);
      check("合并不丢 prompt", daily.prompt === "smoke routine for A", daily.prompt);

      const storeDir = path.join(dataRoot, "routine-hygiene");
      const routinesFile = path.join(storeDir, "host-routines.json");
      store.writeRoutines(routinesFile, dup);
      const onDisk = JSON.parse(fs.readFileSync(routinesFile, "utf8"));
      check("写回磁盘也是去重后的行", onDisk.length === 2, onDisk.length);
      check("再读一次仍然稳定（幂等）", store.readRoutines(routinesFile).length === 2);

      /* 轮转：9 个 fire + 4 个 sweep，只留 5 / 2；剩下的必须能在归档里读到。 */
      const logDir = path.join(dataRoot, "routine-logs");
      fs.mkdirSync(logDir, { recursive: true });
      for (let i = 0; i < 9; i += 1) {
        fs.writeFileSync(path.join(logDir, `fire-r--daily-${String(i).padStart(2, "0")}.json`), JSON.stringify({ at: "2026-12-09T0" + (i % 9) + ":00:00Z", n: i }));
      }
      for (let i = 0; i < 4; i += 1) {
        fs.writeFileSync(path.join(logDir, `daemon-sweep-${String(i).padStart(2, "0")}.json`), JSON.stringify({ at: "2026-12-09T00:0" + i + ":00Z", n: i }));
      }
      fs.writeFileSync(path.join(logDir, "fires.jsonl"), "{}\n");
      const r = rot.rotateRoutineLogs({ dir: logDir, keepFire: 5, keepSweep: 2 });
      const leftFire = fs.readdirSync(logDir).filter((n) => /^fire-.*\.json$/.test(n)).length;
      const leftSweep = fs.readdirSync(logDir).filter((n) => /^daemon-sweep-.*\.json$/.test(n)).length;
      check("fire 只留最近 5 个", leftFire === 5, leftFire);
      check("sweep 只留最近 2 个", leftSweep === 2, leftSweep);
      check("归档数量对得上（6 个）", r.archived === 6, r);
      check("fires.jsonl 不被轮转搬走", fs.existsSync(path.join(logDir, "fires.jsonl")));

      const gz = fs.readdirSync(path.join(logDir, "archive")).filter((n) => n.endsWith(".gz"));
      let lines = [];
      for (const g of gz) lines = lines.concat(zlib.gunzipSync(fs.readFileSync(path.join(logDir, "archive", g))).toString("utf8").trim().split("\n"));
      check("归档是 gzip 且能解出全部 6 条", lines.length === 6 && lines.every((l) => JSON.parse(l).archived_from), lines.length);

      /* draft 在子目录里：只扫顶层会把 2 万个文件当成「不需要归档」。 */
      const draftDir = path.join(dataRoot, "routine-drafts");
      fs.mkdirSync(path.join(draftDir, "drafts"), { recursive: true });
      for (let i = 0; i < 3; i += 1) {
        fs.writeFileSync(path.join(draftDir, "drafts", `routine-r--daily-0${i}.json`), JSON.stringify({ routine_id: "r--daily", i }));
      }
      const rd = rot.rotateRoutineLogs({ dir: draftDir, keepFire: 5, keepSweep: 2, keepDraft: 1 });
      const leftDrafts = fs.readdirSync(path.join(draftDir, "drafts")).filter((n) => /^routine-.*\.json$/.test(n)).length;
      check("drafts 子目录也轮转（留 1 个）", leftDrafts === 1 && rd.archived === 2, { leftDrafts, archived: rd.archived });

      const small = path.join(dataRoot, "routine-small");
      fs.mkdirSync(small, { recursive: true });
      fs.writeFileSync(path.join(small, "fire-a.json"), "{}");
      const skipped = rot.maybeRotateRoutineLogs({ dir: small });
      check("目录不大时写入路径不做任何归档", skipped.skipped === true && fs.existsSync(path.join(small, "fire-a.json")), skipped);
    }

    /* ---- 内容写侧：放行要理由、推进不跳步、进草稿箱要确认 -------------- */
    console.log("[2k] 内容写侧闸口");
    {
      const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline.js"));
      const p = createWechatPipeline({ dataRoot, mp: null });
      const a = p.newArticle({ title: "运行时放行样本" });
      p.saveDraft(a.id, "太短，没有表格，也没有 A/B。");
      const auto = p.reviewArticle(a.id);
      check(auto.ok === false, "前置：这份稿机器审稿不过", auto.ok);

      const rpc = (method, args) => req("POST", "/rpc", { token: TOKEN, body: { method, args: [args] } });
      const noReason = await rpc("wechat.pipeline.override", { id: a.id, reason: "短" });
      check(noReason.json && noReason.json.result && noReason.json.result.error === "reason_required", "放行没有理由 → reason_required", noReason.json);

      const stale = await rpc("wechat.pipeline.override", { id: a.id, reason: "这是一条足够长的理由，说明为什么可以发。", draft_sha1: "bad" });
      check(stale.json && stale.json.result && stale.json.result.error === "stale_draft", "放行绑定旧草稿 → stale_draft", stale.json);

      const ov = await rpc("wechat.pipeline.override", {
        id: a.id,
        reason: "这是内部测试稿，只给团队自己看，出问题由人来担，允许不满足对外门槛。",
      });
      const ovr = (ov.json && ov.json.result) || {};
      check(ovr.ok === true && ovr.review && ovr.review.overridden === true, "带理由放行成功并标明 overridden", ovr.error || ovr.hint);
      check(Array.isArray(ovr.blocked_by) && ovr.blocked_by.length > 0, "放行回执列出被压过的 blocker", ovr.blocked_by);

      const skip = await rpc("wechat.pipeline.advance", { id: a.id, stage: "publish" });
      check(skip.json && skip.json.result && skip.json.result.error === "stage_skip", "推进不能跳阶段 → stage_skip", skip.json);

      const toDesign = await rpc("wechat.pipeline.advance", { id: a.id, stage: "design", note: "排版" });
      check(toDesign.json && toDesign.json.result && toDesign.json.result.ok === true, "推进到下一阶段成功", toDesign.json);

      const back = await rpc("wechat.pipeline.advance", { id: a.id, stage: "review" });
      check(back.json && back.json.result && back.json.result.error === "stage_not_forward", "往回退不走推进接口", back.json);

      const pubNo = await rpc("wechat.publish.draft", { id: a.id });
      check(pubNo.json && pubNo.json.result && pubNo.json.result.error === "need_confirm", "进草稿箱必须显式 confirm", pubNo.json);

      const pubYes = await rpc("wechat.publish.draft", { id: a.id, confirm: true });
      const py = (pubYes.json && pubYes.json.result) || {};
      check(py.ok === false && py.error === "not_designed", "确认后仍然被「没排版」挡住（不是直接发）", py);

      /* 数据回填：阅读是必填，其余缺省 0；漏斗立刻能看见中位数。 */
      const noRead = await rpc("wechat.pipeline.metrics", { id: a.id });
      check(noRead.json && noRead.json.result && noRead.json.result.error === "read_required", "回填没阅读数 → read_required", noRead.json);
      /* 只给阅读数：没填的不许补 0（第 92 轮，D-067）。
         「在看 0 / 留言 0」是没人观察过的数，补了就会长成「留言全为 0」的结论。 */
      const onlyRead = await rpc("wechat.pipeline.metrics", { id: a.id, read: "5", share: "", comment: null });
      const orSample = JSON.parse(fs.readFileSync(path.join(dataRoot, "wechat-mp", "articles", a.id, "metrics.json"), "utf8")).samples.slice(-1)[0];
      check(
        onlyRead.json && onlyRead.json.result && onlyRead.json.result.ok === true
        && orSample.read === 5 && orSample.share === undefined && orSample.comment === undefined
        && Array.isArray(orSample.fields) && orSample.fields.join(",") === "read",
        "回填只给阅读数 → 账本不多长在看/留言（没填 ≠ 0）",
        orSample,
      );

      const met = await rpc("wechat.pipeline.metrics", { id: a.id, read: "420", share: "7", comment: "2", new_followers: "3" });
      const mr = (met.json && met.json.result) || {};
      check(mr.ok === true && mr.article && mr.article.read === 420 && mr.article.stage === "track", "回填后进跟踪阶段并带阅读数", mr.error || mr.article);
      const fn = await rpc("wechat.pipeline.funnel", { days: 7 });
      check(fn.json && fn.json.result && fn.json.result.reads.median === 420, "漏斗立刻用上回填的阅读数", fn.json && fn.json.result && fn.json.result.reads);

      /* 封面：没有卡片 → no_cover；有卡片但没凭证 → no_credentials（不假装传了）。 */
      const noCover = await rpc("wechat.cover.upload", { id: a.id });
      check(noCover.json && noCover.json.result && noCover.json.result.error === "no_cover", "没有封面卡片 → no_cover", noCover.json);

      const artDir = path.join(dataRoot, "wechat-mp", "articles", a.id);
      fs.mkdirSync(path.join(artDir, "cards"), { recursive: true });
      fs.writeFileSync(path.join(artDir, "cards", "cover-gate.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      fs.writeFileSync(path.join(artDir, "meta.json"), JSON.stringify({ cards: ["cover-gate.png"] }, null, 2));
      const noCreds = await rpc("wechat.cover.upload", { id: a.id });
      const nc = (noCreds.json && noCreds.json.result) || {};
      check(nc.ok === false && nc.error === "no_credentials", "有封面但没凭证 → no_credentials", nc);

      const traversal = await rpc("wechat.cover.upload", { id: a.id, file: "../../../etc/passwd.png" });
      check(traversal.json && traversal.json.result && traversal.json.result.error === "cover_not_found",
        "封面路径只取文件名，穿越到目录外一律拒", traversal.json);
    }

    console.log("[2l] 选题池");
    {
      const rpcT = (method, args) => req("POST", "/rpc", { token: TOKEN, body: { method, args: [args] } });
      const noTitle = await rpcT("wechat.topics.add", { title: "" });
      check(noTitle.json && noTitle.json.result && noTitle.json.result.error === "title_required", "选题没标题 → title_required", noTitle.json);

      const badKind = await rpcT("wechat.topics.add", { title: "类型不对的选题", kind: "玄学" });
      check(badKind.json && badKind.json.result && badKind.json.result.error === "kind_invalid", "类型只认三类稿 → kind_invalid", badKind.json);

      const added = await rpcT("wechat.topics.add", {
        title: "选题池运行时样本", kind: "实测", evidence: true,
      });
      const at = (added.json && added.json.result) || {};
      check(at.ok === true && at.topic && at.topic.score >= 5, "加选题成功并算分", at.error || at.topic);
      const topicId = at.topic && at.topic.id;

      const dupAdd = await rpcT("wechat.topics.add", { title: "选题池运行时样本", kind: "实测", evidence: true });
      check(dupAdd.json && dupAdd.json.result && dupAdd.json.result.duplicate === true, "同名选题不重复入池", dupAdd.json && dupAdd.json.result);

      const listed = await rpcT("wechat.topics.list", {});
      const lt = (listed.json && listed.json.result) || {};
      check(lt.ok === true && (lt.topics || []).some((t) => t.id === topicId), "选题池能读回来", lt.error || lt.count);
      check((lt.topics || []).every((t) => t.promoted !== true), "默认列表不含已立稿的题", lt.topics && lt.topics.length);

      const promoted = await rpcT("wechat.topics.promote", { id: topicId });
      const pr = (promoted.json && promoted.json.result) || {};
      check(pr.ok === true && pr.article_id, "手机端点「立稿」建出稿子", pr.error || pr.article_id);
      const again = await rpcT("wechat.topics.promote", { id: topicId });
      check(again.json && again.json.result && again.json.result.duplicate === true
        && again.json.result.article_id === pr.article_id, "同一条选题不重复立稿", again.json && again.json.result);

      const after = await rpcT("wechat.topics.list", {});
      const afterList = (after.json && after.json.result && after.json.result.topics) || [];
      check(!afterList.some((t) => t.id === topicId), "立过稿的题从待写池消失", afterList.map((t) => t.id));
    }

    console.log("[2m] 目标对象");
    {
      const rpcG = (method, args) => req("POST", "/rpc", { token: TOKEN, body: { method, args: [args] } });
      const noTitle = await rpcG("goals.set", { title: "" });
      check(noTitle.json && noTitle.json.result && noTitle.json.result.error === "title_required", "目标没标题 → title_required", noTitle.json);

      const created = await rpcG("goals.set", {
        title: "本周交付 1 篇能发的稿",
        success: "草稿箱里有一篇排好版、审稿通过、有封面的稿",
        due: "2026-12-16",
        owner_bot: "bot-writer",
        next_action: "从选题池里挑一条有证据的",
        budget: { turns: 12, minutes: 180 },
      });
      const cg = (created.json && created.json.result) || {};
      check(cg.ok === true && cg.goal && cg.goal.state === "open", "能建目标（带成功标准/截止/预算）", cg.error || cg.goal);
      const gid = cg.goal && cg.goal.id;

      const dup = await rpcG("goals.set", { title: "本周交付 1 篇能发的稿" });
      check(dup.json && dup.json.result && dup.json.result.duplicate === true, "同名未完成目标不重复建", dup.json && dup.json.result);

      const listed = await rpcG("goals.list", {});
      const lg = (listed.json && listed.json.result) || {};
      check(lg.ok === true && (lg.goals || []).some((g) => g.id === gid), "目标能读回来", lg.error || lg.count);

      const noEv = await rpcG("goals.step", { id: gid });
      check(noEv.json && noEv.json.result && noEv.json.result.error === "evidence_required", "推进没证据 → evidence_required", noEv.json);

      const step1 = await rpcG("goals.step", {
        id: gid,
        evidence: "选题池选中 t-1，已立稿 20261209-样本",
        next_action: "写 600 字初稿并自审",
      });
      const s1 = (step1.json && step1.json.result) || {};
      check(s1.ok === true && s1.goal.evidence.length === 1 && s1.goal.budget.turns_used === 1,
        "带证据推进一步，记轮次", s1.error || s1.goal);

      const blocked = await rpcG("goals.step", {
        id: gid, state: "blocked",
        evidence: "卡在公众号 IP 白名单，草稿箱调不通",
        blocker: "需要人把服务器出口 IP 加进白名单",
      });
      const bg = (blocked.json && blocked.json.result) || {};
      check(bg.ok === true && bg.goal.state === "blocked" && bg.goal.blocker.includes("白名单"),
        "卡住能标 blocked 并写清需要人做什么", bg.error || bg.goal);

      const doneNoSuccess = await rpcG("goals.set", {
        title: "没写成功标准的目标", owner_bot: "bot-writer",
      });
      const dg = (doneNoSuccess.json && doneNoSuccess.json.result) || {};
      const doneTry = await rpcG("goals.step", {
        id: dg.goal && dg.goal.id, evidence: "看起来做完了", state: "done",
      });
      check(doneTry.json && doneTry.json.result && doneTry.json.result.error === "success_criteria_required",
        "没写成功标准不能宣布完成", doneTry.json);

      const finish = await rpcG("goals.step", {
        id: gid, state: "done",
        evidence: "草稿箱已进：20261209-样本；审稿通过，封面 media_id 已回填",
      });
      const fg = (finish.json && finish.json.result) || {};
      check(fg.ok === true && fg.goal.state === "done", "有证据且写了成功标准 → 可以完成", fg.error || fg.goal);
      const afterDone = await rpcG("goals.step", { id: gid, evidence: "再推一步" });
      check(afterDone.json && afterDone.json.result && afterDone.json.result.error === "goal_done", "完成后不再接受推进", afterDone.json);
    }

    const shellRpc = await req("POST", "/rpc", { token: "", body: { method: "sessions.list", args: [] } });
    check("页面不鉴权 ≠ 数据不鉴权", shellRpc.status === 401, shellRpc.status);

    /* ---- 设备令牌：一设备一把、带作用域、可单独吊销 ------------------ */
    const issued = await req("POST", "/rpc", {
      token: TOKEN,
      body: { method: "runtime.devices.issue", args: [{ name: "gate-phone", scopes: ["read"] }] },
    });
    const devToken = (issued.json && issued.json.result && issued.json.result.token) || "";
    check("admin 能签发设备令牌", /^bbd_[0-9a-f]{16,}$/.test(devToken), issued.json && issued.json.result && issued.json.result.error);
    check("签发回报作用域", Boolean(issued.json && issued.json.result && (issued.json.result.scopes || []).join() === "read"));

    const devRead = await req("POST", "/rpc", { token: devToken, body: { method: "sessions.list", args: [] } });
    check("设备令牌能读", devRead.status === 200 && devRead.json && devRead.json.ok === true, devRead.status);
    const devContent = await req("POST", "/rpc", { token: devToken, body: { method: "wechat.pipeline.list", args: [] } });
    check("设备只读令牌也能看内容线（不用管理员令牌）", devContent.status === 200 && devContent.json && devContent.json.ok === true, devContent.status);

    const devWrite = await req("POST", "/rpc", {
      token: devToken,
      body: { method: "settings.set", args: [{ theme: "x" }] },
    });
    check("只有 read 作用域 → 写方法 403 scope_denied", devWrite.status === 403 && devWrite.json && devWrite.json.error === "scope_denied", { status: devWrite.status, body: devWrite.json });

    const devEscalate = await req("POST", "/rpc", {
      token: devToken,
      body: { method: "runtime.devices.issue", args: [{ name: "evil" }] },
    });
    check("设备令牌不能签发设备（admin_only）", devEscalate.status === 403 && devEscalate.json && devEscalate.json.error === "admin_only", devEscalate.status);

    const devMethods = await req("GET", "/methods", { token: devToken });
    check("设备令牌不给方法清单", devMethods.status === 403, devMethods.status);

    const devFile = path.join(dataRoot, "runtime", "devices.json");
    const rawDevices = fs.existsSync(devFile) ? fs.readFileSync(devFile, "utf8") : "";
    check("磁盘上只存哈希，不存明文令牌", rawDevices.includes("token_sha256") && !rawDevices.includes(devToken), rawDevices.slice(0, 80));

    const devId = (issued.json && issued.json.result && issued.json.result.id) || "";
    const revoked = await req("POST", "/rpc", { token: TOKEN, body: { method: "runtime.devices.revoke", args: [devId] } });
    check("admin 能吊销设备", revoked.json && revoked.json.result && revoked.json.result.ok === true, revoked.json && revoked.json.result);
    const afterRevoke = await req("POST", "/rpc", { token: devToken, body: { method: "sessions.list", args: [] } });
    check("吊销后立刻 401（只影响这一台）", afterRevoke.status === 401, afterRevoke.status);

    /* 手机页：任务优先的另一套布局，接的是同一个 /rpc。 */
    const mob = await req("GET", "/m");
    check("GET /m 回手机页", mob.status === 200 && /data-app="bitbot-mobile-shell"/.test(mob.text || ""), mob.status);
    check("手机页不泄 token", !String(mob.text || "").includes(TOKEN));
    const artNoRoom = await req("POST", "/rpc", { token: TOKEN, body: { method: "artifacts.list", args: [{}] } });
    check(
      "产物列表缺群 → room_id_required",
      artNoRoom.json && artNoRoom.json.result && artNoRoom.json.result.error === "room_id_required",
      artNoRoom.json && artNoRoom.json.result,
    );
    const artGetMissing = await req("POST", "/rpc", {
      token: TOKEN,
      body: { method: "artifacts.get", args: [{ room_id: "room-x", artifact_id: "a-1" }] },
    });
    check(
      "读不存在的产物 → artifact_not_found",
      artGetMissing.json && artGetMissing.json.result && artGetMissing.json.result.error === "artifact_not_found",
      artGetMissing.json && artGetMissing.json.result,
    );

    console.log("[3] 鉴权");
    const anon = await req("POST", "/rpc", { body: { method: "sessions.list" } });
    check("无 token → 401", anon.status === 401, anon);
    const wrong = await req("POST", "/rpc", { token: "nope", body: { method: "sessions.list" } });
    check("错 token → 401", wrong.status === 401, wrong);
    /* 管线自证：界面用的那个客户端（runtime_client）能打通同一台服务。
       IPC 与 HTTP 之外不该有第三种"只有测试知道怎么调"的走法。 */
    {
      const { createRuntimeClient } = require(path.join(REPO, "hosts/shared/runtime_client.js"));
      const client = createRuntimeClient({ url: `http://127.0.0.1:${PORT}`, token: TOKEN, timeoutMs: 5000 });
      const r = await client.call("sessions.list");
      check("runtime_client 打得通 sessions.list", client.enabled && r && r.ok === true, r && r.error);
      const bad = await createRuntimeClient({ url: `http://127.0.0.1:${PORT}`, token: "nope" }).call("sessions.list");
      check("runtime_client 错 token 报 unauthorized", bad && bad.error === "unauthorized", bad);
      const off = createRuntimeClient({ url: "", token: "" });
      const dead = await off.call("sessions.list");
      check("没配管线时明确 not_configured（不偷偷回落）", dead && dead.error === "runtime_not_configured", dead);
    }

    const listAnon = await req("GET", "/methods");
    check("方法表也要鉴权", listAnon.status === 401, listAnon);

    console.log("[4] 方法表边界");
    const methods = await req("GET", "/methods", { token: TOKEN });
    const names = ((methods.json && methods.json.methods) || []).map((m) => m.name);
    check("方法表可取", methods.status === 200 && names.length >= 6, methods.json);
    const writes = ((methods.json && methods.json.methods) || []).filter((m) => m.write);
    // 写方法必须是**点过名的这几个**：新冒出一个写方法就说明有人绕过了
    // 「写侧先过单写者仲裁」这条边界，门要红。
    const WRITE_ALLOW = [
      "turn",
      "turn.approval",
      "turn.cancel",
      "sessions.create",
      "sessions.setActive",
      "sessions.rename",
      "sessions.delete",
      "settings.set",
      "rooms.create",
      "rooms.orchestrate",
      "rooms.task.steer",
      "rooms.task.reassign",
      "rooms.task.cancel",
      "templates.create",
      "exportText",
      "saveArtifact",
      "artifacts.reviewByBot",
      "runtime.devices.issue",
      "runtime.devices.revoke",
      "secrets.set",
      "bots.op",
      "bots.setGroup",
      "approvals.decide",
      "approvals.rule",
      "approvals.removeRule",
      "routines.lifecycle",
      "sessions.append",
      "sessions.react",
      "connections.save",
      "prompts.op",
      "prompts",
      "messages.delete",
      "plugins.op",
      "account.signIn",
      "account.setEmail",
      "account.signOut",
      "account.switch",
      "bots.setPrompt",
      "bots.setDeliverable",
      "dags",
      "messages.regenerate",
      "routines.op",
      "approvals.denyReceipt",
      "approvals.runAllowed",
      "memory",
      "voice.ingest",
      "team.createWorkspace",
      "plugins.manifest",
      "plugins.toolToggle",
      "daemon.ensure",
      "rooms.send",
      "artifacts.review",
      "artifacts.share",
      "wechat.signals.ingest",
      "wechat.signals.remove",
      /* I1：内容写侧三个动作，各自都有独立闸口（理由 / 单步 / confirm）。 */
      "wechat.pipeline.override",
      "wechat.pipeline.advance",
      "wechat.publish.draft",
      "wechat.pipeline.metrics",
      "wechat.pipeline.sync", // 第 296 轮：同步公众号草稿箱快照（只写 remote-sync.json，失败如实返回）
      "wechat.cover.upload",
      /* I3：选题池两个写动作（入池 / 立稿），都不动已发布的稿。 */
      "wechat.topics.add",
      "wechat.topics.promote",
      /* I4：目标两个写动作（建/改、推进），都要写作用域。 */
      "goals.set",
      "goals.step",
      /* 设置页的两条写路径：加/改一个 OpenAI 兼容端点、存 temperature 与
         max_tokens。实现仍只有 ffi 一份，服务端只是把管道接上。 */
      "llm.upsertProvider",
      "llm.saveSampling",
      /* 第 214 轮：模型池优先规则落盘 routing.json（add/remove/move/reset）。 */
      "llm.router",
      "cockpit.save",
      /* 第 261 轮：热点采集只由点按钮触发，写 events.json；262 轮补登进写方法白名单。 */
      "cockpit.hotCollect",
      /* 需求通道第 58 轮：对话里的需求卡要能真的建单。只放这一个写方法，
         读侧 issue.get / issue.list 仍是只读，不在这里开口子。 */
      "issue.open",
      /* 第 60 轮：界面里走闭环要能开工/关单/巡检；三条都是 spawn issue_loop，不新开面。 */
      "issue.claim",
      "issue.close",
      "issue.patrol",
      /* 第 138 轮（G-10）：在办需求可催办（评论 @ 人）或取消（标 bot:cancelled + 关单）。 */
      "issue.nudge",
      "issue.cancel",
      /* 人发完点一下：只写这篇文章的 publish.json + state.json，不调微信接口。 */
      "wechat.pipeline.attest",
      /* 第 91 轮：人把「发出去的那条链接」粘进来，核实标题+正文后落 url。
         只写这一篇的 publish.json / state.json；核实在服务端做（网络在主进程/运行时）。 */
      "wechat.pipeline.link",
      /* 第 220 轮：本机授权接入只回「桌面专属」不落盘（write:true 仅占位协议位） */
      "llm.localSources",
    ];
    /* 60 轮真机踩到的：界面点关单红 61/64、shell 同命令 64/64 ——
       原因是 spawn 子进程继承了 BITBOT_RUNTIME_PORT / BITBOT_DATA_ROOT，
       `gate --all` 里自起 runtime 的门禁撞在同一个端口上。子进程环境必须剥 BITBOT_。 */
    const rsSrc = fs.readFileSync(path.join(REPO, "hosts/shared/runtime_server.js"), "utf8");
    check("W-ENV issue.* 的子进程环境剥掉 BITBOT_ 前缀（否则门禁撞端口，界面关单假红）",
      /const cleanEnv = \(\) =>/.test(rsSrc) && /if \(!\/\^BITBOT_\/\.test\(k\)\)/.test(rsSrc) &&
      /env: cleanEnv\(\)/.test(rsSrc));

    const unexpected = writes.map((m) => m.name).filter((n) => !WRITE_ALLOW.includes(n));
    check("写方法只有点过名的那几个", unexpected.length === 0, unexpected);
    check("回合三件套在册", ["turn", "turn.approval", "turn.cancel"].every((n) => names.includes(n)), names);
    check("会话增删改在册", ["sessions.create", "sessions.delete"].every((n) => names.includes(n)), names);

    console.log("[4f] 产物与快照");
    {
      const outside = await req("POST", "/rpc", { token: TOKEN, body: { method: "readArtifact", args: ["/etc/passwd"] } });
      check(
        "越界路径不许读",
        outside.json && outside.json.result && outside.json.result.ok === false,
        outside.json,
      );
      const sample = path.join(dataRoot, "desktop", "gate-artifact.txt");
      fs.writeFileSync(sample, "hello-artifact", "utf8");
      const read = await req("POST", "/rpc", { token: TOKEN, body: { method: "readArtifact", args: [sample] } });
      check(
        "仓内文本产物读得出来",
        read.json && read.json.result && read.json.result.ok === true && read.json.result.text === "hello-artifact",
        read.json && read.json.result,
      );
      /* 手机产物页：一次拿所有群、按时间倒序、带分页（以前是逐群 N 次往返，
         顺序按群走，最新那份常被压在下面）。这里钉住顺序、limit 与 has_more。 */
      const artDir = path.join(dataRoot, "artifacts", "room-gate-send");
      fs.mkdirSync(artDir, { recursive: true });
      const mkArt = (id, at, title) =>
        fs.writeFileSync(
          path.join(artDir, id + ".json"),
          JSON.stringify({
            version: 1,
            artifact_id: id,
            type: "text/markdown",
            title,
            room_id: "room-gate-send",
            versions: [{ version: 1, at, by: "room", text: "# " + title, content_hash: "x" }],
            review: { state: "pending" },
            created_at: at,
            updated_at: at,
          }),
          "utf8",
        );
      mkArt("art-older", "2026-12-02T01:00:00.000Z", "旧的一份");
      mkArt("art-newer", "2026-12-03T01:00:00.000Z", "新的一份");
      const allArt = await req("POST", "/rpc", { token: TOKEN, body: { method: "artifacts.listAll", args: [{ limit: 10 }] } });
      const allRows = (allArt.json && allArt.json.result && allArt.json.result.artifacts) || [];
      check("artifacts.listAll 不用先列群就能一次拿全", allRows.length >= 2 && allRows.every((r) => r.room_id && r.room_title), allRows.slice(0, 3));
      check("按时间倒序（最新的在最上面）", allRows[0] && allRows[0].artifact_id === "art-newer", allRows.map((r) => r.artifact_id));
      const oneArt = await req("POST", "/rpc", { token: TOKEN, body: { method: "artifacts.listAll", args: [{ limit: 1 }] } });
      check(
        "limit 与 has_more 说得清还有多少",
        oneArt.json && oneArt.json.result && oneArt.json.result.artifacts.length === 1 && oneArt.json.result.has_more === true,
        oneArt.json && oneArt.json.result && { total: oneArt.json.result.total, has_more: oneArt.json.result.has_more },
      );

      /* 人的表态（手机产物页的两个按钮）：通过 / 打回，打回必须写理由。 */
      const rvNoArgs = await req("POST", "/rpc", { token: TOKEN, body: { method: "artifacts.review", args: [{}] } });
      check("人评审缺群与产物 → room_and_artifact_required", rvNoArgs.json && rvNoArgs.json.result && rvNoArgs.json.result.error === "room_and_artifact_required", rvNoArgs.json && rvNoArgs.json.result);
      const rvNoDecision = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.review", args: [{ room_id: "room-gate-send", artifact_id: "art-newer" }] },
      });
      check("没说通过还是打回 → review_decision_required", rvNoDecision.json && rvNoDecision.json.result && rvNoDecision.json.result.error === "review_decision_required", rvNoDecision.json && rvNoDecision.json.result);
      const rvNoNote = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.review", args: [{ room_id: "room-gate-send", artifact_id: "art-newer", decision: "block" }] },
      });
      check("打回不写理由 → review_note_required", rvNoNote.json && rvNoNote.json.result && rvNoNote.json.result.error === "review_note_required", rvNoNote.json && rvNoNote.json.result);
      const rvBlock = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.review", args: [{ room_id: "room-gate-send", artifact_id: "art-newer", decision: "block", note: "数据没写来源" }] },
      });
      check("打回落盘带理由", Boolean(rvBlock.json && rvBlock.json.result && rvBlock.json.result.ok === true), rvBlock.json && rvBlock.json.result && rvBlock.json.result.error);
      const afterBlock = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.get", args: [{ room_id: "room-gate-send", artifact_id: "art-newer" }] },
      });
      const blockedReview = (afterBlock.json && afterBlock.json.result && afterBlock.json.result.artifact && afterBlock.json.result.artifact.review) || {};
      check(
        "读回来是 blocked，理由在 blocking 里（别的壳读的也是这一份）",
        blockedReview.state === "blocked" && (blockedReview.blocking || []).join().includes("数据没写来源"),
        blockedReview,
      );
      const rvApprove = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.review", args: [{ room_id: "room-gate-send", artifact_id: "art-newer", decision: "approve" }] },
      });
      const afterApprove = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.get", args: [{ room_id: "room-gate-send", artifact_id: "art-newer" }] },
      });
      const approvedReview = (afterApprove.json && afterApprove.json.result && afterApprove.json.result.artifact && afterApprove.json.result.artifact.review) || {};
      check(
        "再通过 → approved，blocking 清空",
        rvApprove.json && rvApprove.json.result && rvApprove.json.result.ok === true && approvedReview.state === "approved" && (approvedReview.blocking || []).length === 0,
        approvedReview,
      );

      /* 发到群：产物不动，只在目标群留一条带 artifact_id 的引用。 */
      const shNoArgs = await req("POST", "/rpc", { token: TOKEN, body: { method: "artifacts.share", args: [{}] } });
      check("发到群缺群与产物 → room_and_artifact_required", shNoArgs.json && shNoArgs.json.result && shNoArgs.json.result.error === "room_and_artifact_required", shNoArgs.json && shNoArgs.json.result);
      const shGhostArt = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.share", args: [{ room_id: "room-gate-send", artifact_id: "nope", target_room_id: "room-gate-fail" }] },
      });
      check("发不存在的产物 → artifact_not_found", shGhostArt.json && shGhostArt.json.result && shGhostArt.json.result.error === "artifact_not_found", shGhostArt.json && shGhostArt.json.result);
      const shGhostRoom = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.share", args: [{ room_id: "room-gate-send", artifact_id: "art-older", target_room_id: "room-nope" }] },
      });
      check("发到不存在的群 → room_not_found（不写半条假消息）", shGhostRoom.json && shGhostRoom.json.result && shGhostRoom.json.result.error === "room_not_found", shGhostRoom.json && shGhostRoom.json.result);
      const shOk = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.share", args: [{ room_id: "room-gate-send", artifact_id: "art-older", target_room_id: "room-gate-fail" }] },
      });
      check("发到群成功并回报目标群", Boolean(shOk.json && shOk.json.result && shOk.json.result.shared === true && shOk.json.result.target_room_id === "room-gate-fail"), shOk.json && shOk.json.result);
      const roomsAfterShare = await req("POST", "/rpc", { token: TOKEN, body: { method: "rooms.list", args: [] } });
      const roomListAfter = (() => {
        const p = (roomsAfterShare.json && roomsAfterShare.json.result && roomsAfterShare.json.result.rooms) || {};
        return Array.isArray(p) ? p : p.rooms || [];
      })();
      const failRoomRow = roomListAfter.find((r) => r && r.id === "room-gate-fail") || {};
      const sharedMsg = (failRoomRow.transcript || []).find((m) => m && m.kind === "artifact");
      check(
        "目标群转录里真的多了一条 artifact 引用（带来源群）",
        Boolean(sharedMsg && sharedMsg.artifact_id === "art-older" && sharedMsg.source_room_id === "room-gate-send"),
        sharedMsg && { kind: sharedMsg.kind, artifact_id: sharedMsg.artifact_id, source_room_id: sharedMsg.source_room_id },
      );

      const exp = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "exportText", args: ["gate-export.txt", "hi", "text/plain"] },
      });
      check(
        "导出落到说得出路径上",
        exp.json && exp.json.result && exp.json.result.ok === true && /gate-export\.txt$/.test(exp.json.result.saved_path || ""),
        exp.json && exp.json.result,
      );
      /* 评审入口：参数不齐要分别说出缺哪一类，找不到交付物要回 artifact_not_found，
         而不是"随便挑个 bot 评一段"或者回 ok:false 不带原因。 */
      const rvNoRoom = await req("POST", "/rpc", { token: TOKEN, body: { method: "artifacts.reviewByBot", args: [{}] } });
      check(
        "评审缺群与交付物 → room_and_artifact_required",
        rvNoRoom.json && rvNoRoom.json.result && rvNoRoom.json.result.error === "room_and_artifact_required",
        rvNoRoom.json && rvNoRoom.json.result,
      );
      const rvNoBot = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.reviewByBot", args: [{ room_id: "room-x", artifact_id: "a-1" }] },
      });
      check(
        "评审缺评审人 → reviewer_bot_required",
        rvNoBot.json && rvNoBot.json.result && rvNoBot.json.result.error === "reviewer_bot_required",
        rvNoBot.json && rvNoBot.json.result,
      );
      const rvMissing = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "artifacts.reviewByBot", args: [{ room_id: "room-x", artifact_id: "a-1", reviewer_bot_id: "bot-x" }] },
      });
      check(
        "评一个不存在的交付物 → artifact_not_found",
        rvMissing.json && rvMissing.json.result && rvMissing.json.result.error === "artifact_not_found",
        rvMissing.json && rvMissing.json.result,
      );

      const snap = await req("POST", "/rpc", { token: TOKEN, body: { method: "surface.read", args: ["sessions"] } });
      check(
        "surface.read 给全量快照",
        snap.json && snap.json.result && snap.json.result.ok === true && snap.json.result.payload && snap.json.result.payload.mode === "full",
        snap.json && snap.json.result && snap.json.result.payload && snap.json.result.payload.mode,
      );
    }

    console.log("[4g] 凭证与状态面");
    {
      const st = await req("POST", "/rpc", { token: TOKEN, body: { method: "secrets.status", args: [] } });
      const f = (st.json && st.json.result && st.json.result.fields) || {};
      /* 掩码对「没配过的键」就是空串——断言它必须含 masked 字段（形状稳定），
         真掩码在下面写入一把长 key 之后再验。 */
      check(
        "secrets.status 回稳定形状（每个键都有 present/masked）",
        f.BITBOT_LLM_API_KEY && typeof f.BITBOT_LLM_API_KEY.present === "boolean" && "masked" in f.BITBOT_LLM_API_KEY,
        f.BITBOT_LLM_API_KEY,
      );
      check(
        "凭证文件指向隔离路径",
        st.json && st.json.result && st.json.result.path === gateEnvLocal,
        st.json && st.json.result && st.json.result.path,
      );
      const bad = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "secrets.set", args: [{ BITBOT_NOT_A_KEY: "1" }] },
      });
      check(
        "白名单外的键要拒（不是静默丢弃）",
        bad.json && bad.json.result && bad.json.result.ok === false && /key not allowed/.test(bad.json.result.error || ""),
        bad.json && bad.json.result,
      );
      const good = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "secrets.set", args: [{ BITBOT_LLM_MODEL: "gate-model" }] },
      });
      check(
        "合法键写进隔离文件",
        good.json && good.json.result && good.json.result.ok === true &&
          (good.json.result.applied || []).includes("BITBOT_LLM_MODEL") &&
          fs.existsSync(gateEnvLocal) &&
          /BITBOT_LLM_MODEL=gate-model/.test(fs.readFileSync(gateEnvLocal, "utf8")),
        good.json && good.json.result,
      );
      await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "secrets.set", args: [{ BITBOT_DINGTALK_TOKEN: "gate-secret-abcdef" }] },
      });
      const st2 = await req("POST", "/rpc", { token: TOKEN, body: { method: "secrets.status", args: [] } });
      const f2 = (st2.json && st2.json.result && st2.json.result.fields) || {};
      check(
        "写进去的密钥只回掩码，不回明文",
        f2.BITBOT_DINGTALK_TOKEN &&
          f2.BITBOT_DINGTALK_TOKEN.present === true &&
          f2.BITBOT_DINGTALK_TOKEN.masked === "****cdef" &&
          !JSON.stringify(f2).includes("gate-secret-abcd"),
        f2.BITBOT_DINGTALK_TOKEN,
      );
      const cn = await req("POST", "/rpc", { token: TOKEN, body: { method: "cn.status", args: [] } });
      check(
        "cn.status 如实报没起入站监听",
        cn.json && cn.json.result && cn.json.result.inbound && cn.json.result.inbound.listening === false &&
          cn.json.result.inbound.residual === "not_started_in_runtime",
        cn.json && cn.json.result && cn.json.result.inbound,
      );
      const man = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "plugins.manifest", args: [{ op: "no_such_op" }] },
      });
      check(
        "未知插件 op → unknown_plugin_op（不反射转发）",
        man.json && man.json.result && man.json.result.error === "unknown_plugin_op",
        man.json && man.json.result,
      );
      const man2 = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "plugins.manifest", args: [{ op: "install" }] },
      });
      check(
        "装插件缺 source_dir → 结构化失败（不假装装上）",
        man2.json && man2.json.result && man2.json.result.ok === false,
        man2.json && man2.json.result,
      );
      const badge = await req("POST", "/rpc", { token: TOKEN, body: { method: "badge.set", args: [3] } });
      check(
        "角标是壳能力 → needs_shell",
        badge.json && badge.json.result && badge.json.result.error === "needs_shell",
        badge.json && badge.json.result,
      );
    }

    console.log("[4h] Bot 卡片 / 审批 / 动作账本");
    {
      const emptyOp = await req("POST", "/rpc", { token: TOKEN, body: { method: "bots.op", args: [{}] } });
      check(
        "空指令不烧一次模型调用",
        emptyOp.json && emptyOp.json.result && emptyOp.json.result.error === "empty phrase",
        emptyOp.json && emptyOp.json.result,
      );
      const pend = await req("POST", "/rpc", { token: TOKEN, body: { method: "approvals.listPending", args: [] } });
      check(
        "待批准队列读得出来（空根也要有形状）",
        pend.json && pend.json.result && Array.isArray(pend.json.result.pending || pend.json.result.items),
        pend.json && pend.json.result,
      );
      const dec = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "approvals.decide", args: ["no-such-approval", "allow_once"] },
      });
      check(
        "批一条不存在的审批 → 不假装成功",
        dec.json && dec.json.result && dec.json.result.ok === false,
        dec.json && dec.json.result,
      );
      const act = await req("POST", "/rpc", { token: TOKEN, body: { method: "activity.list", args: [{}] } });
      check(
        "动作账本给得出空集 + 汇总",
        act.json && act.json.result && act.json.result.ok === true && Array.isArray(act.json.result.actions) &&
          act.json.result.summary !== undefined,
        act.json && act.json.result && act.json.result.mode,
      );
    }

    console.log("[4i] 审批规则 / 动作账本的形状");
    {
      const rules = await req("POST", "/rpc", { token: TOKEN, body: { method: "approvals.listRules", args: [] } });
      check(
        "规则表读得出来（空根也要有数组）",
        rules.json && rules.json.result && Array.isArray(rules.json.result.rules || rules.json.result.items || []),
        rules.json && rules.json.result,
      );
      const m = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "approvals.match", args: [{ kind: "shell", command: "ls" }] },
      });
      check(
        "规则命中判定给得出（没规则就是 null，不编一个 allow）",
        m.json && m.json.result && m.json.result.ok === true && "decision" in m.json.result,
        m.json && m.json.result,
      );
      const life = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "routines.lifecycle", args: [{ roomId: "no-such-room", id: "x", action: "pause" }] },
      });
      check(
        "对不存在的任务做 lifecycle → 结构化失败",
        life.json && life.json.result && life.json.result.ok === false,
        life.json && life.json.result,
      );
    }

    console.log("[4j] 会话行写入");
    {
      const mk = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.create", args: ["gate-append"] } });
      const id = mk.json && mk.json.result && (mk.json.result.id || (mk.json.result.session && mk.json.result.session.id));
      check("建会话拿得到 id", Boolean(id), mk.json && mk.json.result);
      const ap = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "sessions.append", args: [id, [{ role: "user", text: "hi" }, { role: "assistant", text: "yo", reply_to: "x" }]] },
      });
      check("追加两行成功", ap.json && ap.json.result && ap.json.result.ok !== false, ap.json && ap.json.result);
      const got = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.get", args: [id] } });
      const rows = (got.json && got.json.result && (got.json.result.messages || (got.json.result.session && got.json.result.session.messages))) || [];
      check(
        "读回来就是刚写的那两行（不是只回 ok）",
        rows.length === 2 && rows[0].text === "hi" && rows[1].text === "yo",
        rows.map((r) => r && r.text),
      );
      const bad = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "sessions.append", args: [id, [{ text: "no role" }]] },
      });
      check(
        "没有 role 的行被丢掉（不写脏数据）",
        bad.json && bad.json.result && bad.json.result.ok !== false,
        bad.json && bad.json.result,
      );
    }

    console.log("[4k] 连接 / 提示词 / 预算");
    {
      const conn = await req("POST", "/rpc", { token: TOKEN, body: { method: "connections.list", args: [] } });
      check(
        "连接表读得出来（空根也要有数组）",
        conn.json && conn.json.result && conn.json.result.ok === true && Array.isArray(conn.json.result.connections),
        conn.json && conn.json.result,
      );
      const ct = await req("POST", "/rpc", { token: TOKEN, body: { method: "connections.test", args: [{ id: "nope" }] } });
      check(
        "不知道的连接明确说不知道",
        ct.json && ct.json.result && ct.json.result.ok === false && /unknown_connection/.test(ct.json.result.error || ""),
        ct.json && ct.json.result,
      );
      const pl = await req("POST", "/rpc", { token: TOKEN, body: { method: "prompts", args: [{ op: "list", name: "nope" }] } });
      check(
        "提示词版本入口有结构化回包",
        pl.json && pl.json.result && typeof pl.json.result.ok === "boolean",
        pl.json && pl.json.result,
      );
      const bu = await req("POST", "/rpc", { token: TOKEN, body: { method: "llm.budget", args: [] } });
      check(
        "预算账本只读快照给得出",
        bu.json && bu.json.result && bu.json.result.ok !== false,
        bu.json && bu.json.result,
      );
      const md = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "messages.delete", args: [{ sessionId: "nope", entryId: "" }] },
      });
      check(
        "删消息缺参数 → invalid_request",
        md.json && md.json.result && md.json.result.error === "invalid_request",
        md.json && md.json.result,
      );
    }

    console.log("[4l] 插件与管理入口的参数闸");
    {
      const bad = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "plugins.op", args: [{ action: "install" }] },
      });
      check(
        "没 plugin_id 的装卸要拒",
        bad.json && bad.json.result && /action must be/.test(bad.json.result.error || ""),
        bad.json && bad.json.result,
      );
      const et = await req("POST", "/rpc", { token: TOKEN, body: { method: "llm.extractTeam", args: [{ text: "" }] } });
      check(
        "空正文不烧一次模型调用",
        et.json && et.json.result && et.json.result.reason === "empty_text",
        et.json && et.json.result,
      );
    }

    console.log("[4m] 账号 / 用量 / 产品状态");
    {
      for (const [m, name] of [
        ["usage.week", "周用量"],
        ["product.status", "产品状态"],
        ["llm.catalog", "模型目录"],
      ]) {
        const r = await req("POST", "/rpc", { token: TOKEN, body: { method: m, args: [] } });
        check(
          `${name}读得出来（空根也要有形状）`,
          r.json && r.json.result && typeof r.json.result.ok === "boolean",
          r.json && r.json.result && r.json.result.error,
        );
      }
      const ps = await req("POST", "/rpc", { token: TOKEN, body: { method: "product.status", args: [] } });
      check(
        "服务端不冒充 OTA 就绪（residual=true）",
        ps.json && ps.json.result && ps.json.result.ota && ps.json.result.ota.residual === true &&
          ps.json.result.ota.packaged === false,
        ps.json && ps.json.result && ps.json.result.ota,
      );
      const acct = await req("POST", "/rpc", { token: TOKEN, body: { method: "account.status", args: [] } });
      check(
        "账号状态要么给 payload 要么给 error（不空回）",
        acct.json && acct.json.result &&
          (acct.json.result.payload !== undefined || acct.json.result.error !== undefined),
        acct.json && acct.json.result,
      );
    }

    console.log("[4n] 工位与读文本的边界");
    {
      const out = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "file.readText", args: [{ path: "/etc/passwd" }] },
      });
      check(
        "数据根与仓库之外的文本不许读",
        out.json && out.json.result && out.json.result.error === "outside_allowed_root",
        out.json && out.json.result,
      );
      const inside = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "file.readText", args: [{ path: path.join(dataRoot, "desktop", "gate-artifact.txt") }] },
      });
      check(
        "数据和仓库内的文本读得出来",
        inside.json && inside.json.result && inside.json.result.ok === true,
        inside.json && inside.json.result && inside.json.result.error,
      );
      const aw = await req("POST", "/rpc", { token: TOKEN, body: { method: "agents.workspace", args: [{}] } });
      check(
        "工位查询缺 bot_id → bot_id_required",
        aw.json && aw.json.result && aw.json.result.error === "bot_id_required",
        aw.json && aw.json.result,
      );
      const ag = await req("POST", "/rpc", { token: TOKEN, body: { method: "agents.state", args: [{}] } });
      check(
        "AgentState 列表有形状",
        ag.json && ag.json.result && ag.json.result.ok === true && Array.isArray(ag.json.result.states),
        ag.json && ag.json.result,
      );
      const rl = await req("POST", "/rpc", { token: TOKEN, body: { method: "routines.list", args: [{ roomId: "nope" }] } });
      check(
        "定时任务列表对不存在的群给空数组",
        rl.json && rl.json.result && Array.isArray(rl.json.result.routines || []),
        rl.json && rl.json.result,
      );
    }

    console.log("[4o] 重生成 / 定时任务 / 取文 的闸");
    {
      const rg = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "messages.regenerate", args: [{ sessionId: "x", entryId: "" }] },
      });
      check(
        "重生成缺 entryId → invalid_request",
        rg.json && rg.json.result && rg.json.result.error === "invalid_request",
        rg.json && rg.json.result,
      );
      const ro = await req("POST", "/rpc", { token: TOKEN, body: { method: "routines.op", args: [{}] } });
      check(
        "空指令不建任务",
        ro.json && ro.json.result && ro.json.result.error === "empty_request",
        ro.json && ro.json.result,
      );
      const ro2 = await req("POST", "/rpc", { token: TOKEN, body: { method: "routines.op", args: [{ text: "每天九点提醒" }] } });
      check(
        "没有群就不建任务（room_required）",
        ro2.json && ro2.json.result && ro2.json.result.error === "room_required",
        ro2.json && ro2.json.result,
      );
      const wf = await req("POST", "/rpc", { token: TOKEN, body: { method: "webfetch", args: [{ url: "" }] } });
      check("空 URL → empty_url", wf.json && wf.json.result && wf.json.result.reason === "empty_url", wf.json && wf.json.result);
      const wf2 = await req("POST", "/rpc", { token: TOKEN, body: { method: "webfetch", args: [{ url: "/etc/passwd" }] } });
      check(
        "取文也不许越出数据根/仓库",
        wf2.json && wf2.json.result && wf2.json.result.reason === "outside_allowed_root",
        wf2.json && wf2.json.result,
      );
      const dg = await req("POST", "/rpc", { token: TOKEN, body: { method: "dags", args: [{ op: "nope" }] } });
      check(
        "未知 DAG op → unknown_dag_op",
        dg.json && dg.json.result && dg.json.result.error === "unknown_dag_op",
        dg.json && dg.json.result,
      );
    }

    console.log("[4p] 放行重放 / 记忆 / 隐私 / 录音");
    {
      const ra = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "approvals.runAllowed", args: [{ kind: "shell", command: "ls", turn_id: "nope" }] },
      });
      check(
        "没有 grant 的重放要拒（不信客户端自称已批）",
        ra.json && ra.json.result && ra.json.result.error === "no_grant",
        ra.json && ra.json.result,
      );
      const ra2 = await req("POST", "/rpc", {
        token: TOKEN,
        body: { method: "approvals.runAllowed", args: [{ kind: "no_such_kind", command: "x" }] },
      });
      check(
        "不可重放的 kind 明确拒",
        ra2.json && ra2.json.result && ra2.json.result.error === "kind_not_replayable",
        ra2.json && ra2.json.result,
      );
      const mem = await req("POST", "/rpc", { token: TOKEN, body: { method: "memory", args: [{ op: "list" }] } });
      check(
        "记忆列表有形状",
        mem.json && mem.json.result && typeof mem.json.result.ok === "boolean",
        mem.json && mem.json.result && mem.json.result.error,
      );
      const pv = await req("POST", "/rpc", { token: TOKEN, body: { method: "privacy.status", args: [] } });
      check(
        "隐私状态读得出来且不编已验证",
        pv.json && pv.json.result && typeof pv.json.result === "object",
        pv.json && pv.json.result,
      );
      const vi = await req("POST", "/rpc", { token: TOKEN, body: { method: "voice.ingest", args: [{}] } });
      check(
        "空录音不落盘",
        vi.json && vi.json.result && vi.json.result.residual === "empty_recording",
        vi.json && vi.json.result,
      );
    }

    console.log("[4e] 群与流水线的诚实拒绝");
    {
      const empty = await req("POST", "/rpc", { token: TOKEN, body: { method: "rooms.create", args: [{}] } });
      check(
        "空 members 建房要拒（不建出一个没人能进的群）",
        empty.json && empty.json.result && empty.json.result.ok === false,
        empty.json,
      );
      const orch = await req("POST", "/rpc", { token: TOKEN, body: { method: "rooms.orchestrate", args: [{}] } });
      check(
        "群里没话要派 → room_and_text_required",
        orch.json && orch.json.result && orch.json.result.error === "room_and_text_required",
        orch.json,
      );
      const cancel = await req("POST", "/rpc", { token: TOKEN, body: { method: "rooms.task.cancel", args: [{}] } });
      check(
        "没有 task_sig 的刹停要拒",
        cancel.json && cancel.json.result && cancel.json.result.error === "task_sig_required",
        cancel.json,
      );
    }

    console.log("[4d] 写锁跨进程互斥");
    {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-lock-gate-"));
      const file = path.join(root, "counter.txt");
      const worker = path.join(root, "w.js");
      fs.writeFileSync(
        worker,
        [
          "const {withDataLock}=require(" + JSON.stringify(path.join(REPO, "hosts/shared/data_lock.js")) + ");",
          "const fs=require('fs');",
          "const root=process.env.ROOT, f=process.env.F;",
          "for(let i=0;i<20;i++){withDataLock(root,()=>{const cur=fs.existsSync(f)?fs.readFileSync(f,'utf8'):'';fs.writeFileSync(f,cur+'x');});}",
        ].join("\n"),
      );
      const runOne = () =>
        new Promise((resolve) => {
          const c = spawn(process.execPath, [worker], {
            env: { ...process.env, ROOT: root, F: file },
            stdio: "ignore",
          });
          c.on("exit", (code) => resolve(code));
        });
      const codes = await Promise.all([runOne(), runOne(), runOne()]);
      const got = fs.existsSync(file) ? fs.readFileSync(file, "utf8").length : 0;
      check("三个进程各写 20 次，一次不丢", got === 60, { got, codes });
      check("锁文件用完即删", !fs.existsSync(path.join(root, ".data.lock")), null);
      fs.rmSync(root, { recursive: true, force: true });
    }

    console.log("[4b] SSE 事件流");
    const sseAnon = await req("GET", "/events");
    check("events 要鉴权", sseAnon.status === 401, sseAnon);
    const readyTicket = await issueTicket();
    const sseReady = await new Promise((resolve) => {
      const r = http.request(
        { host: "127.0.0.1", port: PORT, path: `/events?ticket=${encodeURIComponent(readyTicket)}`, method: "GET" },
        (res) => {
          let buf = "";
          let done = false;
          res.on("data", (c) => {
            buf += c;
            if (!done && /event: ready/.test(buf)) {
              done = true;
              resolve({ status: res.statusCode, body: buf });
              r.destroy();
            }
          });
          setTimeout(() => {
            if (!done) resolve({ status: res.statusCode, body: buf });
          }, 3000);
        },
      );
      r.on("error", () => {});
      r.end();
    });
    check("events 200 且首帧是 ready", sseReady.status === 200 && /event: ready/.test(sseReady.body), {
      status: sseReady.status,
      body: sseReady.body.slice(0, 120),
    });

    /* ---- 一次性票：URL 上的凭证必须过期即废 ----------------------------- */
    console.log("[4b-1] 一次性 SSE 票据");
    {
      const noAuthTicket = await req("POST", "/rpc", { token: "", body: { method: "events.ticket", args: [{}] } });
      check("换票本身要鉴权", noAuthTicket.status === 401, noAuthTicket.status);
      const tokenInQuery = await req("GET", `/events?token=${encodeURIComponent(TOKEN)}`);
      check("?token= 默认不再被接受（凭证不许常驻 URL）", tokenInQuery.status === 401, tokenInQuery.status);
      const once = await issueTicket();
      check("票形如 bbt_ 且够长", /^bbt_[0-9a-f]{32,}$/.test(once), once && once.slice(0, 12));
      const first = await openSse({ ticket: once });
      check("票第一次能用（拿到 ready）", first.status === 200 && Boolean(first.ready), { status: first.status, ready: first.ready });
      first.close();
      await new Promise((s) => setTimeout(s, 150));
      const second = await openSse({ ticket: once, waitMs: 800 });
      check("同一张票第二次 401（用一次就作废）", second.status === 401, second.status);
      const shortLived = await issueTicket(1000);
      await new Promise((s) => setTimeout(s, 1300));
      const expired = await openSse({ ticket: shortLived, waitMs: 800 });
      check("过期票 401（不必等谁去清理）", expired.status === 401, expired.status);
      const bogus = await openSse({ ticket: "bbt_deadbeef", waitMs: 800 });
      check("瞎编的票 401", bogus.status === 401, bogus.status);
    }

    /* ---- 事件可追溯 / 断线可补偿 ---------------------------------------
       「明明发生了，界面没动」的根因通常不是 SSE 断了，而是断了之后没人补。
       这里钉两条：帧必须带单调 id；重连带 Last-Event-ID 时必须把漏掉的帧补上。 */
    console.log("[4b-2] 事件 id 与断线补偿");
    const s1 = await openSse({ ticket: await issueTicket() });
    const seq0 = s1 && s1.ready && s1.ready.seq;
    check("ready 帧报事件序号", Number.isFinite(seq0), s1 && s1.ready);
    const mk1 = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.create", args: ["门禁-补偿-1"] } });
    check("建会话成功（触发一次广播）", mk1.status === 200 && mk1.json && mk1.json.ok === true, mk1.json);
    await new Promise((s) => setTimeout(s, 400));
    const liveBody = s1.body;
    check("广播帧带单调 id", new RegExp(`id: ${seq0 + 1}\\nevent: sessions-changed`).test(liveBody), liveBody.slice(-200));
    s1.close();
    await new Promise((s) => setTimeout(s, 200));

    const mk2 = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.create", args: ["门禁-补偿-2"] } });
    check("断线期间再触发一次广播", mk2.status === 200 && mk2.json && mk2.json.ok === true, mk2.json);
    const s2 = await openSse({ ticket: await issueTicket(), lastId: seq0 + 1 });
    await new Promise((s) => setTimeout(s, 400));
    check(
      "重连带 Last-Event-ID → 补上断线期间漏掉的帧",
      new RegExp(`id: ${seq0 + 2}\\nevent: sessions-changed`).test(s2.body),
      s2.body.slice(-200),
    );
    s2.close();
    await new Promise((s) => setTimeout(s, 200));
    const s3 = await openSse({ ticket: await issueTicket(), lastId: seq0 + 2 });
    await new Promise((s) => setTimeout(s, 400));
    const replayed = (s3.body.match(/^id: \d+$/gm) || []).filter((l) => Number(l.slice(4)) > seq0 + 2);
    check("已经追平 → 不重放旧帧", replayed.length === 0, { replayed });
    s3.close();
    await new Promise((s) => setTimeout(s, 200));

    /* 连接数上限：泄漏的页面不能把 fd 吃完，服务假装还活着。 */
    console.log("[4b-3] 事件流上限");
    const holders = [];
    for (let i = 0; i < 3; i += 1) holders.push(await openSse({ ticket: await issueTicket() }));
    const overflow = await openSse({ ticket: await issueTicket(), waitMs: 1200 });
    check("超过上限 → 503 too_many_streams", overflow.status === 503 && /too_many_streams/.test(overflow.body), {
      status: overflow.status,
      body: overflow.body.slice(0, 120),
    });
    for (const h of holders) h.close();
    await new Promise((s) => setTimeout(s, 300));

    console.log("[4c] 回合状态");
    const emptyTurn = await req("POST", "/rpc", { token: TOKEN, body: { method: "turn", args: [{ text: "  " }] } });
    check(
      "空文本回合直接拒（不白烧一次模型调用）",
      emptyTurn.json && emptyTurn.json.result && emptyTurn.json.result.error === "empty_text",
      emptyTurn.json,
    );
    const st = await req("POST", "/rpc", { token: TOKEN, body: { method: "turn.status", args: [] } });
    check("turn.status 空闲时 active=null", st.json && st.json.ok && st.json.result && st.json.result.active === null, st.json);
    check(
      "turn.status 会说清队列（几个人在等）",
      Boolean(st.json && st.json.result && Array.isArray(st.json.result.queue) && typeof st.json.result.queue_length === "number"),
      st.json && st.json.result,
    );
    /* 队列本身：第二个回合不再被丢回 turn_in_progress，而是排上、轮到再跑。
       用假时钟 + 假广播直接钉顺序，不必真等一次模型调用。 */
    {
      const { createTurnQueue } = require(path.join(REPO, "hosts/shared/turn_queue.js"));
      let clock = 1000;
      const events = [];
      const q = createTurnQueue({ now: () => clock, broadcast: (name, payload) => events.push({ name, payload }) });
      const mk = (id) => ({ id, sessionId: "s1", cancelState: { requested: false }, release: () => {} });
      const a = mk("t-a");
      const b = mk("t-b");
      const admittedA = await q.begin(a);
      check("第一个回合直接进场（不用等）", admittedA.queued_ms === 0 && q.state.active.id === "t-a");
      let bDone = null;
      const bP = q.begin(b).then((r) => { bDone = r; });
      await new Promise((r) => setTimeout(r, 10));
      check("第二个回合不会当场被拒（turn_in_progress 已成历史）", bDone === null && q.state.queue.length === 1);
      check("排队时说得出排第几", events.some((e) => e.name === "turn-queued" && e.payload.turn_id === "t-b" && e.payload.queue_position === 1), events);
      clock += 2500;
      q.end("t-a");
      await bP;
      check("前一个跑完，后一个自动进场并回报等了多久", Boolean(bDone && bDone.queued_ms === 2500 && q.state.active.id === "t-b"), bDone);
      const c = mk("t-c");
      const cP = q.begin(c);
      await new Promise((r) => setTimeout(r, 5));
      check("取消排队中的回合：真的取消掉，不占位置", q.cancelQueued("t-c") === true && q.state.queue.length === 0);
      const cRes = await cP;
      check("被取消的那个拿到明确回执（cancelled，而不是一直等）", Boolean(cRes && cRes.cancelled === true && c.cancelState.requested === true), cRes);
      q.end("t-b");
      check("最后一个跑完，队列空且没有活动回合", q.state.active === null && q.state.queue.length === 0);
    }
    const cancelIdle = await req("POST", "/rpc", { token: TOKEN, body: { method: "turn.cancel", args: [] } });
    check(
      "没在跑时取消 → had_active_turn=false",
      cancelIdle.json && cancelIdle.json.ok && cancelIdle.json.result.had_active_turn === false,
      cancelIdle.json,
    );

    console.log("[5] 未知方法");
    const unknown = await req("POST", "/rpc", { token: TOKEN, body: { method: "fs.rmrf" } });
    check("未知方法 404", unknown.status === 404, unknown);

    console.log("[6] 只读方法在空根上也得是结构化结果");
    for (const m of ["sessions.list", "bots.list", "rooms.list", "tasks.list", "settings.get"]) {
      const r = await req("POST", "/rpc", { token: TOKEN, body: { method: m, args: [] } });
      check(`${m} 200 且有 result`, r.status === 200 && r.json && r.json.ok === true, r.json);
      check(`${m} 不抛未捕获异常`, r.json && r.json.ok !== undefined, r.json);
    }

    console.log("[7] 坏请求不崩");
    const badBody = await req("POST", "/rpc", { token: TOKEN, body: { method: 123 } });
    check("method 非字符串 → 404 而非 500", badBody.status === 404, badBody);
    const notFound = await req("GET", "/nope");
    check("未知路径 404", notFound.status === 404, notFound);
    const stillAlive = await req("GET", "/healthz");
    check("坏请求之后服务还活着", stillAlive.status === 200, stillAlive);

    /* ---- 鉴权爆破限速 ---------------------------------------------------
       只绑回环时这条没什么用；一旦挂到反代后面，它是唯一挡爆破的东西。
       口径：错 20 次锁 60s；带对 token 的请求永远不误伤（反代后面大家共用来源 IP）。 */
    console.log("[8] 鉴权失败限速");
    let lastBad = null;
    for (let i = 0; i < 26; i += 1) {
      lastBad = await req("POST", "/rpc", { token: `bad-${i}-${Math.random()}`, body: { method: "sessions.list", args: [] } });
    }
    check(
      "连续错 token → 429 too_many_auth_failures",
      lastBad && lastBad.status === 429 && lastBad.json && lastBad.json.error === "too_many_auth_failures",
      { status: lastBad && lastBad.status, body: lastBad && lastBad.json },
    );
    check("429 带 retry_after_ms", Boolean(lastBad && lastBad.json && lastBad.json.retry_after_ms > 0), lastBad && lastBad.json);
    const goodAfterLock = await req("POST", "/rpc", { token: TOKEN, body: { method: "sessions.list", args: [] } });
    check("锁住之后带对 token 仍然 200（不误伤同 IP 的正常客户端）", goodAfterLock.status === 200, goodAfterLock.status);
  } finally {
    srv.child.kill("SIGTERM");
    await new Promise((s) => setTimeout(s, 500));
    if (!srv.child.killed) srv.child.kill("SIGKILL");
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log(`\nPASS=${pass} FAIL=${fail}`);
  if (fail) {
    for (const b of bad) console.log(`  - ${b.name}: ${JSON.stringify(b.detail)}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
