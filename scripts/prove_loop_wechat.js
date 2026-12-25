#!/usr/bin/env node
"use strict";

/**
 * prove_loop_wechat.js — 公众号 LOOP 的真实执行者门禁（第 343 轮）。
 *
 * 把仓库已有流水线（wechat_pipeline：选题池 → 立稿 → 落稿 → 审稿 → 排版）接到
 * stage 342 的 LOOP 引擎上；模型那一步由测试注入 modelTurn（不联网）。
 *
 * LW-01 全链通过：选题(立稿) → 写稿(落稿) → 格式校验 → 审稿 → 人审批准 → 交付(排版 html)
 * LW-02 格式校验不过 → 按 on_fail 回到写稿重跑，第二稿才过
 * LW-03 审稿不过 → 按 on_fail 回到写稿重跑（格式关照过，审稿规则拦下）
 * LW-04 没接模型 → 写稿如实失败，不假装写成
 * LW-05 选题池空 / topicId 不存在 → 选题如实失败
 * LW-06 人工打回 → 回到写稿重跑，再批准才交付
 * LW-07 写出的是真实产物：data/wechat-mp/articles/<id>/ 下 draft.md / article.html 存在，stage=design
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const runner = require("../hosts/shared/loop/runner");
const templates = require("../hosts/shared/loop/templates");
const { wechatContentExecutors } = require("../hosts/shared/loop/wechat_executors");
const { createWechatPipeline } = require("../hosts/shared/wechat_pipeline");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 500))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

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

const BAD_FORMAT_DRAFT = `太短了。

## 只有一个小标题`;

/* 过得了格式关（≥300 字、≥2 个小标题），但过不了审稿关（全文不足 600 字 / 没清单没表格）。 */
const BAD_REVIEW_DRAFT = `# 旧本子装 Agent

## 先说结论

我把一台旧本子翻出来试了试，能用。装完以后打开页面，输入一句话，它就开始跑。跑完给我一个结果，我看着还行。整个过程没有想象中那么麻烦，就是设置项有点多。

## 中间的过程

中间有点卡。等了一会儿。后来好了。我又试了一次，这次快一些。总体上没出什么大问题，就是慢。风扇转得厉害，屏幕也有点烫手。我关掉几个后台程序以后，情况好了一些。后来又调了调参数，勉强算是能跑起来了。

## 最后

大概就是这样。下次再折腾别的吧，先把这台机器上的坑一条条记下来。这台旧本子还能再战一阵，等哪天真的跑不动了，再说换新机器的事。反正平时也就是写写东西，看看日志，够用了。真要说有什么不方便的地方，大概就是风扇声音大，晚上得关上门。`;

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-wx-" + tag + "-"));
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

async function main() {
  const { WECHAT_CONTENT } = templates;

  /* LW-01 全链通过 */
  {
    const dataRoot = tmpRoot("full");
    const topic = seedTopic(dataRoot);
    let promptSeen = "";
    const ex = wechatContentExecutors({
      dataRoot,
      modelTurn: async (prompt) => { promptSeen = prompt; return GOOD_DRAFT; },
    });
    const input = { topicId: topic.id };
    const s = await runner.startRun({ definition: WECHAT_CONTENT, input, executors: ex, gate: async () => ({ decision: "approve", note: "可以发" }) });
    check(s.status === "done", "LW-01 全链跑到 done", s.status + " " + s.error);
    const order = ["topic", "draft", "check", "review", "gate", "deliver"].filter((id) => s.nodes[id] && s.nodes[id].status === "done");
    check(order.length === 6, "LW-01 六个节点全部 done", JSON.stringify(Object.keys(s.nodes).map((k) => k + ":" + s.nodes[k].status)));
    check(/旧笔记本装 Agent 踩 3 个坑/.test(promptSeen) && /## /.test(promptSeen), "LW-01 给模型的 prompt 里面有标题与格式要求", promptSeen.slice(0, 120));
    check(String(s.nodes.check.text || "").includes("格式合格") && String(s.nodes.review.text || "").includes("审稿通过"), "LW-01 格式校验与审稿都真的执行了", s.nodes.check.text + " / " + s.nodes.review.text);
    check(Boolean(input.articleId) && /^\d{8}-/.test(input.articleId), "LW-01 立稿产生了真实稿件 id 并记进 input", input.articleId);

    /* LW-07 真实产物 */
    const dir = path.join(dataRoot, "wechat-mp", "articles", input.articleId);
    check(fs.existsSync(path.join(dir, "draft.md")) && fs.readFileSync(path.join(dir, "draft.md"), "utf8") === GOOD_DRAFT, "LW-07 落稿真的写进 data/wechat-mp/articles/<id>/draft.md");
    check(fs.existsSync(path.join(dir, "article.html")), "LW-07 交付节点真的排出了 article.html");
    const st = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
    check(st.stage === "design", "LW-07 稿件阶段被推进到 design（排版完成）", st.stage);
    const deliverArt = s.artifacts.find((a) => a.node === "deliver");
    check(deliverArt && deliverArt.path.endsWith("article.html"), "LW-07 交付产物路径挂在 deliver 节点上", JSON.stringify(s.artifacts));
  }

  /* LW-02 格式校验不过 → 回写稿重跑 */
  {
    const dataRoot = tmpRoot("fmt");
    const topic = seedTopic(dataRoot);
    let calls = 0;
    const ex = wechatContentExecutors({
      dataRoot,
      modelTurn: async () => { calls++; return calls === 1 ? BAD_FORMAT_DRAFT : GOOD_DRAFT; },
    });
    const s = await runner.startRun({ definition: WECHAT_CONTENT, input: { topicId: topic.id }, executors: ex, gate: async () => ({ decision: "approve" }) });
    check(s.status === "done", "LW-02 第一稿格式不过，重写后跑完", s.status + " " + s.error);
    check(calls === 2 && s.nodes.draft.attempts === 2 && s.nodes.check.attempts === 2, "LW-02 格式校验失败真的回到写稿重跑（draft×2 / check×2）", calls + "/" + s.nodes.draft.attempts + "/" + s.nodes.check.attempts);
    check(s.history.some((h) => h.node === "check" && h.event === "fail" && /小标题|字/.test(h.detail || "")), "LW-02 失败原因是人话（字数/小标题）", JSON.stringify(s.history.filter((h) => h.event === "fail").slice(0, 2)));
  }

  /* LW-03 审稿不过 → 回写稿重跑 */
  {
    const dataRoot = tmpRoot("rev");
    const topic = seedTopic(dataRoot);
    let calls = 0;
    const ex = wechatContentExecutors({
      dataRoot,
      modelTurn: async () => { calls++; return calls === 1 ? BAD_REVIEW_DRAFT : GOOD_DRAFT; },
    });
    const s = await runner.startRun({ definition: WECHAT_CONTENT, input: { topicId: topic.id }, executors: ex, gate: async () => ({ decision: "approve" }) });
    check(s.status === "done", "LW-03 第一稿审稿不过，重写后跑完", s.status + " " + s.error);
    check(calls === 2 && s.nodes.review.attempts === 2 && s.nodes.draft.attempts === 2, "LW-03 审稿失败真的回到写稿重跑（draft×2 / review×2）", calls + "/" + s.nodes.draft.attempts + "/" + s.nodes.review.attempts);
    const revFail = s.history.find((h) => h.node === "review" && h.event === "fail");
    check(revFail && /审稿没过/.test(revFail.detail || ""), "LW-03 审稿失败写明理由", revFail && revFail.detail);
  }

  /* LW-04 没接模型 */
  {
    const dataRoot = tmpRoot("nomodel");
    const topic = seedTopic(dataRoot);
    const ex = wechatContentExecutors({ dataRoot });
    const s = await runner.startRun({ definition: WECHAT_CONTENT, input: { topicId: topic.id }, executors: ex, gate: async () => ({ decision: "approve" }) });
    check(s.status === "failed" && /没接模型回合/.test(String(s.error || "")), "LW-04 没接 modelTurn 时写稿如实失败", s.status + " / " + s.error);
    check(s.nodes.draft.status === "failed" && s.nodes.check.status === "pending", "LW-04 失败停在那儿，后面节点没跑（不假装写成）");
  }

  /* LW-05 选题失败 */
  {
    const dataRoot = tmpRoot("empty");
    const ex = wechatContentExecutors({ dataRoot, modelTurn: async () => GOOD_DRAFT });
    const s = await runner.startRun({ definition: WECHAT_CONTENT, input: {}, executors: ex, gate: async () => ({ decision: "approve" }) });
    check(s.status === "failed" && /没有可立的选题/.test(String(s.error || "")), "LW-05 选题池空时如实失败", s.status + " / " + s.error);
    const s2 = await runner.startRun({ definition: WECHAT_CONTENT, input: { topicId: "t-not-exist" }, executors: ex, gate: async () => ({ decision: "approve" }) });
    check(s2.status === "failed" && /没有这个选题/.test(String(s2.error || "")), "LW-05 不存在的 topicId 如实失败", s2.status + " / " + s2.error);
  }

  /* LW-06 人工打回 */
  {
    const dataRoot = tmpRoot("gate");
    const topic = seedTopic(dataRoot);
    let calls = 0;
    let first = true;
    const ex = wechatContentExecutors({ dataRoot, modelTurn: async () => { calls++; return GOOD_DRAFT; } });
    const s = await runner.startRun({
      definition: WECHAT_CONTENT,
      input: { topicId: topic.id },
      executors: ex,
      gate: async () => {
        if (first) { first = false; return { decision: "send_back", message: "再改改开头" }; }
        return { decision: "approve" };
      },
    });
    check(s.status === "done", "LW-06 人审打回一次后再批准，最终 done", s.status + " " + s.error);
    check(calls === 2 && s.nodes.draft.attempts === 2 && s.nodes.gate.attempts === 2, "LW-06 打回真的回到写稿重跑（draft×2 / gate×2）", calls + "/" + s.nodes.draft.attempts + "/" + s.nodes.gate.attempts);
    check(s.nodes.review.attempts >= 2, "LW-06 重写后审稿也重新过了一遍", s.nodes.review.attempts);
  }

  console.log(`\nprove_loop_wechat: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });