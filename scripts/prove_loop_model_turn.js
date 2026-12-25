#!/usr/bin/env node
"use strict";

/**
 * prove_loop_model_turn.js — 第 352 轮：起流程接真模型回合。
 *
 * 为什么这一轮：第 349 轮面板能起流程了，但 `wechat-content`（要模型写稿的那条）点了只回
 * `model_turn_unavailable` —— 桌面 IPC 没给 `inbox_service` 注入 `modelTurn`，面板上那条
 * 「公众号一篇稿 · 选题 → 写稿 → 校验 → 审稿 → 人审 → 交付」永远起不来。
 * 这一轮补上：`hosts/shared/loop/model_turn.js` 造 modelTurn —— 走本机模型网关（llm_gateway，
 * OpenAI 协议 /v1/chat/completions，进程内临时 key，用完吊销，与「外援 Bot 跟随项目模型」同一条路）；
 * `ipc/loop_inbox.js` 在 start（要模型的流程先 preflight）/ answer 注入它；网关没就绪如实回
 * `model_gateway_unavailable` + hint，面板给专门人话（三语）。
 *
 * 本门禁**不连真上游**：临时网关 + 假上游（本地 HTTP 回 OpenAI chat 响应），走的是真网关代码。
 *
 * LM-01 没网关：preflight 如实回 model_gateway_unavailable；调用 modelTurn 也如实失败（不抛）
 * LM-02 真网关 + 假上游一次回合：文本回对；上游收到的 model 是网关别名 `fake/fake-model`、stream:false、
 *       messages[0].content 就是 prompt；每回合一把临时 key、finally 里吊销同一把；网关审计留痕
 * LM-03 上游 500 → ok:false + 人话（含状态码），不假装写成
 * LM-04 上游超时 → ok:false 含「超时」
 * LM-05 wechat-content 真跑（inbox_service + 真 modelTurn）：起 → 停在 gate；draft.md 就是模型给的那篇；prompt 带标题
 * LM-06 批 → deliver 出 article.html → done（上游没被多调）
 * LM-07 打回重做 → 模型再被调一次 → 同一条 run 停在 gate、attempts≥2、draft.md 换成第二稿
 * LM-08 IPC 层：网关没就绪 → start wechat-content 回 model_gateway_unavailable + hint 且不落 run；
 *       网关在 → start → 停 gate → answer approve → done；platform-check 不受影响
 * LM-09 静态合同：ipc 注入 modelTurn / features 认 model_gateway_unavailable / 三语键齐 / 门禁登记 / needsOf 导出
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const REPO = path.resolve(__dirname, "..");
const llmGateway = require(path.join(REPO, "hosts/shared/llm_gateway"));
const { createModelTurn } = require(path.join(REPO, "hosts/shared/loop/model_turn"));
const inbox = require(path.join(REPO, "hosts/shared/loop/inbox_service"));
const { createRunStore } = require(path.join(REPO, "hosts/shared/loop/run_store"));
const { createWechatPipeline } = require(path.join(REPO, "hosts/shared/wechat_pipeline"));

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 420))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

/* 过得了格式校验 + 审稿规则的一篇稿（与 prove_loop_wechat 同一份口径）。 */
const GOOD_DRAFT = `# 给旧笔记本装 Agent，我踩了 3 个坑

先说结论：能跑，但你别急着装。我把一台 2020 年的旧本子翻出来，折腾了两天，踩了 3 个坑。今天把过程摊开讲。

## 坑一：显卡不是瓶颈

我原以为会卡在显卡。其实不是。

本地跑 8B 模型，风扇转得像吹风机。换成本地网关以后，请求延迟只多了 1.2 秒。这个数我记了 12 次。

数据来源：我自己记的请求日志。

## 坑二：内存不够

旧本子只有 8G 内存。开两个 Agent 就 swap。讲真，这一步就该停。

我试过砍掉插件，只留一个 mcp，能省下 600MB。但这只是续命，不是解法。

- 先关掉不用的插件
- 只留一个 mcp server
- 把浏览器标签全关
- 日志级别调到 warn

## 坑三：电池策略

macOS 的定时任务锁屏会停。我踩过这个坑，第一次跑完是第二天早上才看到结果。

上周我把休眠时间改成 3 小时，问题就没了。你不改，就会以为它跑完了。

## 一句题外话

旧本子还有个毛病：合盖就断网。我把它改成不合盖，只关屏幕。这样夜里跑完，早上还能看到完整的日志。代价是桌面上多了一台亮着灯的机器。

## 电费和噪音

还有一笔账：这台旧本子一晚要走 0.4 度电，风扇响得能听见。我把它塞在书架最下层，线用魔术贴绑紧，免得半夜被猫拽下去。

## 我现在的做法

说白了，旧本子只当入口。重活丢给新机器。你要先想清楚一件事：你到底要它替你做什么，别为了尝鲜把整晚都耗进去。

2026年12月，我又试了一遍。还是这个结论。两分钟装好，剩下的交给定时任务，人只看结果。

你要不要试一试？

**A.** 今晚就动手把旧本子装上，跑一条任务看看日志
**B.** 先放着，等我把清单整理好再说`;

const GOOD_DRAFT_2 = GOOD_DRAFT.replace("今天把过程摊开讲。", "这次是第二稿，我把过程又摊开讲一遍。");

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-mt-" + tag + "-"));
}

function seedTopic(dataRoot) {
  const p = createWechatPipeline({ dataRoot });
  return p.addTopic({
    title: "旧笔记本装 Agent 踩 3 个坑",
    kind: "实测",
    hook: "只有 8G 内存的旧本子还能不能跑",
    evidence: "我自己在两台机器上各试了一遍，记了 12 次请求的延迟",
  });
}

/* 假上游：本地 HTTP，回 OpenAI chat 响应；行为由 up.mode 控制。 */
function startFakeUpstream() {
  const up = { calls: [], mode: "ok" };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = null;
      try { body = JSON.parse(raw); } catch (_) { body = null; }
      up.calls.push({ path: req.url, method: req.method, headers: req.headers, body });
      if (up.mode === "hang") return; /* 不回：等客户端超时 */
      if (up.mode === "error") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "fake upstream exploded" } }));
        return;
      }
      const text = up.mode === "draft2" ? GOOD_DRAFT_2 : GOOD_DRAFT;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "chatcmpl-fake",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: (body && body.model) || "fake-model",
        choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({
        up,
        server,
        baseUrl: "http://127.0.0.1:" + port + "/v1",
        close: () => new Promise((r) => { try { server.closeAllConnections && server.closeAllConnections(); } catch (_) {} server.close(() => r()); }),
      });
    });
  });
}

async function main() {
  const upstream = await startFakeUpstream();
  const up = upstream.up;
  /* 每条用例段用独立的 dataRoot + 独立网关实例：上游 500 会让网关把账号记进冷却（冷却 20s），
     同一个账户被后面用例沿用会把「冷却中」当成本来要测的失败。 */
  const mkGateway = () => {
    const dr = tmpRoot("gw");
    fs.mkdirSync(path.join(dr, "llm"), { recursive: true });
    const g = llmGateway.createGateway({
      dataRoot: dr,
      catalog: () => ({
        ok: true,
        version: 1,
        active: { provider_id: "fake", model: "fake-model" },
        providers: [{ id: "fake", label: "Fake", models: ["fake-model"], adapter_status: "ready", key_configured: true }],
      }),
      authFor: () => ({ api_key: "upstream-key", base_url: upstream.baseUrl }),
      sourceOf: () => "catalog",
    });
    g.__root = dr;
    return g;
  };
  const gwA = mkGateway();
  const gwB = mkGateway();
  const gwC = mkGateway();
  const gwD = mkGateway();
  const gwT = mkGateway();
  let gw = gwA;

  /* 数一数每回合的临时 key：发一把、finally 吊销同一把（不落盘、不留着能再用）。 */
  const issued = [];
  const revoked = [];
  const origIssue = llmGateway.issueEphemeralKey;
  const origRevoke = llmGateway.revokeEphemeralKey;
  llmGateway.issueEphemeralKey = (o) => { const k = origIssue(o); issued.push(k); return k; };
  llmGateway.revokeEphemeralKey = (id) => { revoked.push(String(id)); return origRevoke(id); };

  try {
    console.log("== LM-01 没网关：如实说，不抛 ==");
    {
      const mt = createModelTurn({ dataRoot: gwA.__root, gateway: () => null });
      const pre = await mt.preflight();
      check(pre.ok === false && pre.error === "model_gateway_unavailable", "LM-01 preflight → model_gateway_unavailable", JSON.stringify(pre));
      check(String(pre.message || "").includes("模型"), "LM-01 preflight 带人话（说清是模型网关没就绪）", pre.message);
      const r = await mt();
      check(r && r.ok === false && /模型网关/.test(String(r.error || "")), "LM-01 直接调 modelTurn 也如实失败（不抛）", JSON.stringify(r));
      check(issued.length === 0, "LM-01 网关没就绪连临时 key 都不发");
    }

    console.log("== LM-02 真网关 + 假上游一次回合 ==");
    {
      llmGateway.setSharedGateway(gwA);
      const mt = createModelTurn({ dataRoot: gwA.__root, model: "fake::fake-model" });
      const pre = await mt.preflight();
      check(pre.ok === true && /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(String(pre.url || "")), "LM-02 preflight 把网关起在回环上并给出 /v1 地址", JSON.stringify({ ok: pre.ok, url: pre.url, error: pre.error }));
      check(pre.model === "fake/fake-model", "LM-02 池 key `fake::fake-model` 归一成网关别名 `fake/fake-model`", pre.model);
      const r = await mt("请写一段话", { purpose: "prove" });
      check(r && r.ok === true && String(r.text).includes("旧笔记本装 Agent"), "LM-02 模型回合拿回正文", JSON.stringify({ ok: r && r.ok, error: r && r.error }));
      const call = up.calls[up.calls.length - 1];
      check(up.calls.length === 1 && call && call.path === "/v1/chat/completions" && call.method === "POST", "LM-02 走的是网关 → 上游 /chat/completions（一次）", JSON.stringify({ n: up.calls.length, path: call && call.path }));
      check(call.body && call.body.model === "fake-model" && call.body.stream === false, "LM-02 上游收到的是解析后的模型名 + 非流式", JSON.stringify({ model: call.body && call.body.model, stream: call.body && call.body.stream }));
      check(call.body && Array.isArray(call.body.messages) && call.body.messages[0].content === "请写一段话", "LM-02 prompt 原样进了 messages[0]", JSON.stringify(call.body && call.body.messages));
      check(call.headers && String(call.headers.authorization || "").includes("upstream-key"), "LM-02 上游收到的是 provider 那把 key（不是临时 key 外泄）");
      check(issued.length === 1 && /^gwe_/.test(String(issued[0].id || "")) && revoked.length === 1 && revoked[0] === issued[0].id, "LM-02 一回合一把临时 key，finally 里吊销同一把", JSON.stringify({ issued: issued.length, revoked }));
      const auditFile = path.join(gwA.__root, "llm", "gateway", "audit.jsonl");
      const audit = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, "utf8").trim().split(/\r?\n/).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean) : [];
      const hit = audit.find((a) => a.key_id === issued[0].id);
      check(Boolean(hit) && hit.ok === true && hit.stream === false && hit.provider_id === "fake", "LM-02 网关审计留了这次调用（key_id / ok / 非流式 / provider）", JSON.stringify(hit));
    }

    console.log("== LM-03 上游 500 / LM-04 超时 ==");
    {
      llmGateway.setSharedGateway(gwB);
      const mt = createModelTurn({ dataRoot: gwB.__root, model: "fake::fake-model" });
      up.mode = "error";
      const before = issued.length;
      const r = await mt("会失败的一次");
      check(r && r.ok === false && /模型网关回 \d/.test(String(r.error || "")), "LM-03 上游 500 → ok:false + 人话带状态码", JSON.stringify(r));
      check(issued.length === before + 1 && revoked.length === issued.length, "LM-03 失败也把这一回合的临时 key 吊销了", JSON.stringify({ issued: issued.length, revoked: revoked.length }));
      up.mode = "hang";
      llmGateway.setSharedGateway(gwT);
      const mtFast = createModelTurn({ dataRoot: gwT.__root, model: "fake::fake-model", timeoutMs: 400 });
      const t0 = Date.now();
      const r2 = await mtFast("会超时的一次");
      check(r2 && r2.ok === false && /超时/.test(String(r2.error || "")) && Date.now() - t0 < 5000, "LM-04 上游不回 → 按 timeoutMs 超时、回 ok:false 含「超时」", JSON.stringify(r2));
      check(issued.length === revoked.length, "LM-04 超时路径同样吊销临时 key", JSON.stringify({ issued: issued.length, revoked: revoked.length }));
      up.mode = "ok";
    }

    console.log("== LM-05…07 wechat-content 真跑（inbox_service + 真 modelTurn）==");
    {
      const dr = tmpRoot("wx");
      seedTopic(dr);
      llmGateway.setSharedGateway(gwC);
      const mt = createModelTurn({ dataRoot: dr, gateway: () => gwC, model: "fake::fake-model" });
      up.mode = "ok";
      const calls0 = up.calls.length;
      const s = await inbox.startLoopRun({ dataRoot: dr, loopId: "wechat-content", modelTurn: mt });
      check(s.ok === true && s.run.status === "waiting" && s.run.nodes.gate.status === "waiting", "LM-05 从桌面同一条路起 wechat-content → 停在人审 gate", JSON.stringify({ ok: s.ok, error: s.error, status: s.run && s.run.status }));
      const runId = s.run.id;
      check(s.run.nodes.topic.status === "done" && s.run.nodes.draft.status === "done" && s.run.nodes.check.status === "done" && s.run.nodes.review.status === "done", "LM-05 选题 / 写稿（模型）/ 格式校验 / 审稿 四步都过", JSON.stringify(Object.fromEntries(Object.entries(s.run.nodes).map(([k, v]) => [k, v.status]))));
      const draftPath = String(s.run.nodes.draft.output && (s.run.nodes.draft.output.text || ""));
      const draftArt = (s.run.artifacts || []).find((a) => /draft\.md$/.test(String(a.path || "")));
      const body = draftArt && fs.existsSync(draftArt.path) ? fs.readFileSync(draftArt.path, "utf8") : "";
      check(Boolean(draftArt) && body.trim() === GOOD_DRAFT.trim(), "LM-05 draft.md 就是模型通过网关给的那篇（不是模板塞字）", String(draftPath).slice(0, 80));
      const call = up.calls[up.calls.length - 1];
      const prompt = call.body.messages[0].content;
      check(up.calls.length === calls0 + 1 && /旧笔记本装 Agent 踩 3 个坑/.test(prompt) && /## /.test(prompt), "LM-05 模型只被调了一次，prompt 带标题与格式要求", prompt.slice(0, 120));

      /* LM-07 先测打回（run 正停在 gate，才是能打回的时候）：打回 → 重写稿 → 再调一次模型 → 停回门口 */
      up.mode = "draft2";
      const sb = await inbox.answerGate({ dataRoot: dr, runId, action: "send_back", modelTurn: mt });
      const run2 = createRunStore(dr).load(runId);
      check(sb.ok === true && run2.status === "waiting" && run2.nodes.gate.status === "waiting", "LM-07 打回 → 重写稿后停回门口（waiting）", JSON.stringify({ ok: sb.ok, status: run2.status, err: sb.error }));
      check(up.calls.length === calls0 + 2, "LM-07 打回真的又调了一次模型（上游计数 +1）", String(up.calls.length - calls0));
      const body2 = draftArt && fs.existsSync(draftArt.path) ? fs.readFileSync(draftArt.path, "utf8") : "";
      check(body2.includes("第二稿"), "LM-07 draft.md 已换成第二稿", body2.slice(0, 60));
      check((run2.nodes.draft.attempts || 0) >= 2, "LM-07 draft 步骤 attempts≥2", String(run2.nodes.draft && run2.nodes.draft.attempts));
      up.mode = "ok";

      /* LM-06 批这一稿 → 交付排版 → done（审稿 / 交付不再调模型） */
      const a = await inbox.answerGate({ dataRoot: dr, runId, action: "approve", modelTurn: mt });
      check(a.ok === true && a.status === "done", "LM-06 批准 → 交付跑完、run done", JSON.stringify({ ok: a.ok, status: a.status, error: a.error }));
      const run1 = createRunStore(dr).load(runId);
      const htmlArt = (run1.artifacts || []).find((x) => /article\.html$/.test(String(x.path || "")));
      check(Boolean(htmlArt) && fs.existsSync(htmlArt.path) && fs.statSync(htmlArt.path).size > 200, "LM-06 真的排出了 article.html（用的是第二稿）", JSON.stringify(htmlArt));
      const html = htmlArt && fs.existsSync(htmlArt.path) ? fs.readFileSync(htmlArt.path, "utf8") : "";
      check(html.includes("第二稿"), "LM-06 article.html 里是打回后重写的那一稿", html.slice(0, 80));
      check(up.calls.length === calls0 + 2, "LM-06 批准 / 交付没再多调模型");
      up.mode = "ok";
    }

    console.log("== LM-08 IPC 层（真 ipc/loop_inbox.js）==");
    {
      const dr = tmpRoot("ipc");
      seedTopic(dr);
      const handlers = {};
      const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
      require(path.join(REPO, "hosts/desktop/ipc/loop_inbox.js")).register({ ipcMain, dataRoot: dr });
      check(typeof handlers["bitbot:loop-inbox:start"] === "function" && typeof handlers["bitbot:loop-inbox:answer"] === "function", "LM-08 IPC 通道注册齐");

      llmGateway.setSharedGateway(null);
      const deny = await handlers["bitbot:loop-inbox:start"](null, { loopId: "wechat-content" });
      check(deny && deny.ok === false && deny.error === "model_gateway_unavailable" && typeof deny.hint === "string" && deny.hint.length > 0, "LM-08 网关没就绪：start wechat-content 回 model_gateway_unavailable + hint", JSON.stringify(deny));
      const runsAfterDeny = createRunStore(dr).list ? createRunStore(dr).list() : [];
      check(!runsAfterDeny.some((x) => x && x.loopId === "wechat-content"), "LM-08 被挡回的那次没有留下半截 run", JSON.stringify(runsAfterDeny.map((x) => x.loopId)));

      const pc = await handlers["bitbot:loop-inbox:start"](null, { loopId: "platform-check" });
      check(pc && pc.ok === true && pc.run && pc.run.status === "waiting", "LM-08 不用模型的 platform-check 照常能起（不受网关影响）", JSON.stringify({ ok: pc && pc.ok, err: pc && pc.error }));

      llmGateway.setSharedGateway(gwD);
      const started = await handlers["bitbot:loop-inbox:start"](null, { loopId: "wechat-content" });
      check(started && started.ok === true && started.run && started.run.status === "waiting" && started.run.nodes.gate.status === "waiting", "LM-08 网关在：IPC start wechat-content → 停 gate", JSON.stringify({ ok: started && started.ok, err: started && started.error, hint: started && started.hint }));
      const answered = await handlers["bitbot:loop-inbox:answer"](null, { runId: started.run.id, action: "approve" });
      check(answered && answered.ok === true && answered.status === "done", "LM-08 IPC answer approve → done", JSON.stringify({ ok: answered && answered.ok, status: answered && answered.status, error: answered && answered.error }));
      const list = await handlers["bitbot:loop-inbox:list"](null, {});
      check(list && list.ok === true, "LM-08 list 照常能读");
    }

    console.log("== LM-09 静态合同 / 三语 / 登记 ==");
    {
      const ipcSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/ipc/loop_inbox.js"), "utf8");
      const featSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/features/loop_inbox.js"), "utf8");
      const i18nSrc = fs.readFileSync(path.join(REPO, "hosts/desktop/i18n_dict.js"), "utf8");
      const gateSrc = fs.readFileSync(path.join(REPO, "scripts/gate.js"), "utf8");
      check(ipcSrc.includes("makeModelTurn(dataRoot)") && ipcSrc.includes("createModelTurn(") && ipcSrc.includes(".preflight()"), "LM-09 ipc/loop_inbox.js 造 modelTurn 并先 preflight");
      check(ipcSrc.includes("modelTurn: makeModelTurn(dataRoot) || undefined"), "LM-09 ipc/loop_inbox.js 在 answer 也注入 modelTurn（打回重写稿才会再用模型）");
      check(featSrc.includes('res.error === "model_gateway_unavailable"') && featSrc.includes("loopInboxStartNeedsGateway"), "LM-09 面板认 model_gateway_unavailable 并给专门人话");
      const keyCount = (i18nSrc.match(/loopInboxStartNeedsGateway:/g) || []).length;
      check(keyCount === 3, "LM-09 三语都有 loopInboxStartNeedsGateway（3 处）", String(keyCount));
      const enLine = (i18nSrc.match(/loopInboxStartNeedsGateway: "([^"]+)"/g) || [])[2] || "";
      check(/[A-Za-z]/.test(enLine) && !/[\u4e00-\u9fff]/.test(enLine), "LM-09 英文那条不含中文", enLine);
      check(typeof inbox.needsOf === "function" && inbox.needsOf({ base: "wechat-content" }, "") === "model", "LM-09 inbox_service 导出 needsOf");
      check(/prove_loop_model_turn:\s*"prove_loop_model_turn\.js"/.test(gateSrc), "LM-09 scripts/gate.js 已登记 prove_loop_model_turn");
    }
  } finally {
    for (const g of [gwA, gwB, gwC, gwD, gwT]) { try { await g.stop(); } catch (_) { /* ignore */ } }
    llmGateway.setSharedGateway(null);
    llmGateway.issueEphemeralKey = origIssue;
    llmGateway.revokeEphemeralKey = origRevoke;
    try { await upstream.close(); } catch (_) { /* ignore */ }
  }

  console.log(`\nprove_loop_model_turn: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });