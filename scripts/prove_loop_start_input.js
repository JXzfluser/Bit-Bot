#!/usr/bin/env node
"use strict";

/**
 * prove_loop_start_input.js — 起流程能带输入（选选题）、固化能改 id / 标题（第 353 轮）。
 *
 * 第 352 轮面板能起 wechat-content 了，但只能「执行者自己取池里分最高的选题」：
 *   - 人想写哪条题选不了（界面/接口都没有 input 这条路）；
 *   - 选题池空时只给一句通用「这条没起起来」；
 *   - 固化只能沿用原 id / 标题（同 id 固化第二次就没法区分）。
 * 这一轮补上：
 *   LS-01 loopChoices.inputs + listInbox.topics（wechat-content 要 topicId；脚本类不要；选题池按分排）
 *   LS-02 已经立过稿的选题不再列进可选项（池空了就是空）
 *   LS-03 startLoopRun 起跑前核输入：空池 → topic_pool_empty + hint（不落 run）；不存在的 topicId → topic_not_found；
 *         不要选题的流程不受影响
 *   LS-04 带 topicId 起 wechat-content（真 wechat 执行者 + 假 modelTurn）：用的就是指定那条题；
 *         不传 topicId 时取池里分最高的未立稿选题
 *   LS-05 固化改名：promoteRun({runId, id, title}) → 新 id/标题/仍按 base 认执行者、还能起；
 *         bad_loop_id 如实回；同 run 改 id 再固化 → 旧 id 那条不丢
 *   LS-06 走真 IPC（假 ipcMain + 真 ipc/loop_inbox.js）：start 把 input 传给 run；promote 把 id / title 传下去
 *   LS-07 界面静态合同：选题下拉 / 固化小表单锚点、新错误分支、词典键、CSS token、?v= bump
 *   LS-08 三语 9 个新键齐全、英文无中文
 *   LS-09 门禁已登记
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const inbox = require("../hosts/shared/loop/inbox_service");
const library = require("../hosts/shared/loop/library");
const { createWechatPipeline } = require("../hosts/shared/wechat_pipeline");
const { createRunStore } = require("../hosts/shared/loop/run_store");

const REPO = path.resolve(__dirname, "..");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d === undefined ? "" : " — " + String(d).slice(0, 420))); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-loop-si-" + tag + "-"));
}

function fakeIpc(dataRoot) {
  const handlers = {};
  require("../hosts/desktop/ipc/index.js").registerAll({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, dataRoot, repoRoot: REPO }, { only: ["loop_inbox.js"] });
  return handlers;
}

let seedN = 0;
function seedTopic(dataRoot, title, extra) {
  seedN++;
  const p = createWechatPipeline({ dataRoot });
  return p.addTopic(Object.assign({
    /* 显式给 id：addTopic 默认用 "t"+毫秒时间戳，同一毫秒连入两条会撞 id */
    id: "t-si" + seedN + "-" + Math.random().toString(36).slice(2, 6),
    title: title || ("选题" + seedN),
    kind: "实测",
    hook: "一个具体的钩子",
    evidence: "我自己试过，记了数",
  }, extra || {}));
}

/* 过得了格式校验 + 审稿规则的一篇稿（与 prove_loop_model_turn / prove_loop_wechat 同一份口径）。 */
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

const NEW_KEYS = [
  "loopInboxTopicLabel", "loopInboxTopicPick", "loopInboxTopicEmpty", "loopInboxTopicNotFound",
  "loopInboxPromoteId", "loopInboxPromoteTitle", "loopInboxPromoteOk", "loopInboxCancel", "loopInboxBadId",
];

async function main() {
  console.log("== LS-01 loopChoices.inputs + listInbox.topics ==");
  {
    const dataRoot = tmpRoot("choices");
    let rep = inbox.listInbox({ dataRoot });
    const byId = new Map(rep.loops.map((l) => [l.id, l]));
    check(Array.isArray(byId.get("wechat-content").inputs) && byId.get("wechat-content").inputs.length === 1 && byId.get("wechat-content").inputs[0].key === "topicId" && byId.get("wechat-content").inputs[0].kind === "topic", "LS-01 wechat-content 声明要选 topicId", JSON.stringify(byId.get("wechat-content").inputs));
    check(Array.isArray(byId.get("platform-check").inputs) && byId.get("platform-check").inputs.length === 0 && Array.isArray(byId.get("stacked-gate").inputs) && byId.get("stacked-gate").inputs.length === 0, "LS-01 脚本类 / 子流程类模板不要输入");
    check(Array.isArray(rep.topics) && rep.topics.length === 0, "LS-01 空池时 topics 是空数组", JSON.stringify(rep.topics));

    const t1 = seedTopic(dataRoot, "低分选题", { evidence: "" });
    const t2 = seedTopic(dataRoot, "高分选题", { evidence: "我跑了两台机器、记了 12 次请求延迟、对比了三种网关", kind: "实测" });
    rep = inbox.listInbox({ dataRoot });
    check(Array.isArray(rep.topics) && rep.topics.length === 2, "LS-01 入池 2 条，topics 列出 2 条", JSON.stringify(rep.topics));
    check(rep.topics.every((t) => t.id && t.title && typeof t.score === "number"), "LS-01 每条带 id / 标题 / 分数");
    check(rep.topics[0].id === t2.id, "LS-01 按分数排（高分在前）", JSON.stringify(rep.topics.map((t) => t.title + ":" + t.score)));
    check(t1.id && t1.title === "低分选题", "LS-01 入池成功");
  }

  console.log("== LS-02 已立稿的选题不再列 ==");
  {
    const dataRoot = tmpRoot("promoted");
    const a = seedTopic(dataRoot, "会被立稿的题");
    const b = seedTopic(dataRoot, "还留着的题");
    const p = createWechatPipeline({ dataRoot });
    p.promoteTopic(a.id, {});
    let rep = inbox.listInbox({ dataRoot });
    check(rep.topics.length === 1 && rep.topics[0].id === b.id, "LS-02 立过稿的选题不在可选项里", JSON.stringify(rep.topics.map((t) => t.id)));
    p.promoteTopic(b.id, {});
    rep = inbox.listInbox({ dataRoot });
    check(rep.topics.length === 0, "LS-02 全部立过稿后选题池为空（不拿旧题再起一条）", JSON.stringify(rep.topics));
  }

  console.log("== LS-03 起跑前核输入 ==");
  {
    const dataRoot = tmpRoot("guard");
    const empty = await inbox.startLoopRun({ dataRoot, loopId: "wechat-content", modelTurn: async () => GOOD_DRAFT });
    check(empty.ok === false && empty.error === "topic_pool_empty" && typeof empty.hint === "string" && /内容工作台/.test(empty.hint), "LS-03 空池起 wechat-content → topic_pool_empty + 人话 hint", JSON.stringify({ ok: empty.ok, error: empty.error, hint: empty.hint }));
    check(createRunStore(dataRoot).list().length === 0, "LS-03 空池被拦下时不留半截 run", JSON.stringify(createRunStore(dataRoot).list().map((r) => r.id)));

    const pc = await inbox.startLoopRun({ dataRoot, loopId: "platform-check" });
    check(pc.ok === true && pc.run.status === "waiting", "LS-03 不要选题的流程不受影响（空池也能起 platform-check）", JSON.stringify({ ok: pc.ok, error: pc.error }));

    /* 缺什么先说什么：没接模型回合的入口，空池时仍报 model_turn_unavailable（不拿「选题池空」挡在前面） */
    const noModel = await inbox.startLoopRun({ dataRoot, loopId: "wechat-content" });
    check(noModel.ok === false && noModel.error === "model_turn_unavailable", "LS-03 没接 modelTurn 时先如实报 model_turn_unavailable（不拿空池挡）", JSON.stringify({ ok: noModel.ok, error: noModel.error }));

    const t = seedTopic(dataRoot, "存在的题");
    const nf = await inbox.startLoopRun({ dataRoot, loopId: "wechat-content", input: { topicId: "t-does-not-exist" }, modelTurn: async () => GOOD_DRAFT });
    check(nf.ok === false && nf.error === "topic_not_found" && typeof nf.hint === "string", "LS-03 不存在的 topicId → topic_not_found + hint", JSON.stringify({ ok: nf.ok, error: nf.error }));
    const runs = createRunStore(dataRoot).list();
    check(!runs.some((r) => r.loopId === "wechat-content"), "LS-03 选题不存在也不落 run", JSON.stringify(runs.map((r) => r.loopId)));

    /* 已立过稿的 topicId 也不能再拿来起（它已经不在可选项里） */
    createWechatPipeline({ dataRoot }).promoteTopic(t.id, {});
    const used = await inbox.startLoopRun({ dataRoot, loopId: "wechat-content", input: { topicId: t.id }, modelTurn: async () => GOOD_DRAFT });
    check(used.ok === false && used.error === "topic_not_found", "LS-03 已经立过稿的 topicId → topic_not_found（不重复立稿）", JSON.stringify({ ok: used.ok, error: used.error }));
  }

  console.log("== LS-04 带 topicId 起 wechat-content / 不传取最高分 ==");
  {
    const dataRoot = tmpRoot("pick");
    const low = seedTopic(dataRoot, "低分旧题", { evidence: "" });
    const high = seedTopic(dataRoot, "高分新题", { evidence: "我跑了两台机器、记了 12 次请求延迟、对比了三种网关", kind: "实测" });
    const prompts = [];
    const mt = async (prompt) => { prompts.push(prompt); return GOOD_DRAFT; };

    const chosen = await inbox.startLoopRun({ dataRoot, loopId: "wechat-content", input: { topicId: low.id }, modelTurn: mt });
    check(chosen.ok === true && chosen.run.status === "waiting" && chosen.run.nodes.gate.status === "waiting", "LS-04 指定低分题也能起、停在 gate", JSON.stringify({ ok: chosen.ok, error: chosen.error }));
    const artId = chosen.run.input.articleId;
    const art = createWechatPipeline({ dataRoot }).loadArticle(artId);
    check(art && art.topic_id === low.id, "LS-04 立稿立的就是指定的那条选题", JSON.stringify({ topic_id: art && art.topic_id, want: low.id }));
    check(prompts.length === 1 && prompts[0].includes("低分旧题"), "LS-04 写稿 prompt 带的是指定选题的标题", String(prompts[0] || "").slice(0, 40));
    check(chosen.requirement && chosen.requirement.input && chosen.requirement.input.topicId === low.id, "LS-04 需求上留了 topicId 输入", JSON.stringify(chosen.requirement && chosen.requirement.input));

    const auto = await inbox.startLoopRun({ dataRoot, loopId: "wechat-content", modelTurn: mt });
    check(auto.ok === true && auto.run.status === "waiting", "LS-04 不传 topicId 照旧能起", JSON.stringify({ ok: auto.ok, error: auto.error }));
    const art2 = createWechatPipeline({ dataRoot }).loadArticle(auto.run.input.articleId);
    check(art2 && art2.topic_id === high.id, "LS-04 不传 topicId 时取池里分最高的未立稿选题", JSON.stringify({ topic_id: art2 && art2.topic_id, want: high.id }));
  }

  console.log("== LS-05 固化改 id / 标题 ==");
  {
    const dataRoot = tmpRoot("promote");
    const r = await inbox.startLoopRun({ dataRoot, loopId: "platform-check", gate: async () => ({ decision: "approve" }) });
    check(r.ok && r.run.status === "done", "LS-05 先跑完一条 platform-check");
    const pr = inbox.promoteRun({ dataRoot, runId: r.run.id, id: "my-platform-check", title: "我的平台自检" });
    check(pr.ok === true && pr.definition.id === "my-platform-check" && pr.definition.title === "我的平台自检", "LS-05 按改过的 id / 标题固化", JSON.stringify({ ok: pr.ok, id: pr.definition && pr.definition.id, title: pr.definition && pr.definition.title, error: pr.error }));
    check(pr.definition.base === "platform-check" && pr.definition.source && pr.definition.source.fromRunId === r.run.id, "LS-05 固化出来的定义还记着 base 与来源 run");
    const rep = inbox.listInbox({ dataRoot });
    const mine = rep.loops.find((l) => l.id === "my-platform-check");
    const orig = rep.loops.find((l) => l.id === "platform-check");
    check(Boolean(mine) && mine.source === "library" && mine.title === "我的平台自检" && mine.version === 2, "LS-05 列表里出现新 id（库版本 v2、标题是新的）", JSON.stringify(mine));
    check(Boolean(orig) && orig.source === "builtin" && orig.version === 1, "LS-05 原来的内置模板还在（没被改名盖掉）", JSON.stringify(orig));

    const again = await inbox.startLoopRun({ dataRoot, loopId: "my-platform-check", gate: async () => ({ decision: "approve" }) });
    check(again.ok === true && again.run.status === "done" && again.run.loopId === "my-platform-check", "LS-05 改过名的固化流程能起、还能用原执行者跑完", JSON.stringify({ ok: again.ok, status: again.run && again.run.status, error: again.error }));

    const badId = inbox.promoteRun({ dataRoot, runId: again.run.id, id: "Bad ID!!" });
    check(badId.ok === false && badId.error === "bad_loop_id", "LS-05 非法 id 如实回 bad_loop_id", JSON.stringify(badId));
    const noTitle = inbox.promoteRun({ dataRoot, runId: again.run.id, id: "my-platform-check-2" });
    check(noTitle.ok === true && noTitle.definition.title === "我的平台自检", "LS-05 不改标题时沿用原流程标题", String(noTitle.definition && noTitle.definition.title));
    check(library.resolveDefinition(dataRoot, "my-platform-check").id === "my-platform-check", "LS-05 库里解析得到新 id");
  }

  console.log("== LS-06 走真 IPC（start 带 input / promote 带 id+title） ==");
  {
    const dataRoot = tmpRoot("ipc");
    const h = fakeIpc(dataRoot);
    const st = await h["bitbot:loop-inbox:start"](null, { loopId: "platform-check", input: { note: "带进来的输入" } });
    check(st.ok === true && st.run && st.run.input && st.run.input.note === "带进来的输入", "LS-06 IPC start 把 input 传进 run", JSON.stringify({ ok: st.ok, input: st.run && st.run.input }));
    const ans = await h["bitbot:loop-inbox:answer"](null, { runId: st.run.id, action: "approve" });
    check(ans.ok === true && ans.status === "done", "LS-06 IPC approve 跑到 done", JSON.stringify({ ok: ans.ok, error: ans.error }));
    const pm = await h["bitbot:loop-inbox:promote"](null, { runId: st.run.id, id: "ipc-renamed", title: "从 IPC 改名" });
    check(pm.ok === true && pm.definition && pm.definition.id === "ipc-renamed" && pm.definition.title === "从 IPC 改名", "LS-06 IPC promote 把 id / title 传下去", JSON.stringify({ ok: pm.ok, id: pm.definition && pm.definition.id, error: pm.error }));
    const list = await h["bitbot:loop-inbox:list"](null, { limit: 20 });
    check(list.ok === true && list.loops.some((l) => l.id === "ipc-renamed" && l.title === "从 IPC 改名") && Array.isArray(list.topics), "LS-06 IPC list 带回改名后的流程与 topics 字段");
  }

  console.log("== LS-07 界面静态合同 ==");
  {
    const js = fs.readFileSync(path.join(REPO, "hosts", "desktop", "features", "loop_inbox.js"), "utf8");
    check(js.includes("loop-inbox-topic") && js.includes("topicId") && /payload\.input\s*=/.test(js), "LS-07 面板有选题下拉锚点，起跑把 { topicId } 当 input 传");
    check(js.includes("topic_pool_empty") && js.includes("topic_not_found") && js.includes("loopInboxTopicEmpty") && js.includes("loopInboxTopicNotFound"), "LS-07 选题池空 / 选题没了都有专门人话分支");
    check(js.includes("loop-inbox-promote-id") && js.includes("loop-inbox-promote-title") && js.includes("loop-inbox-promote-ok") && js.includes("loop-inbox-promote-cancel"), "LS-07 固化卡内有 id / 标题输入与确定 / 取消锚点");
    check(js.includes("loopInboxPromoteOk") && js.includes("loopInboxCancel") && js.includes("loopInboxBadId") && /payload\.id\s*=\s*String\(o\.id\)/.test(js) && /payload\.title\s*=\s*String\(o\.title\)/.test(js), "LS-07 固化把改过的 id / title 传给 promote；bad_loop_id 有专门人话");
    const css = fs.readFileSync(path.join(REPO, "hosts", "desktop", "features", "loop_inbox.css"), "utf8");
    check(css.includes(".loop-inbox-start-row") && css.includes(".loop-inbox-start-hint") && css.includes(".loop-inbox-promote") && css.includes(".loop-inbox-input"), "LS-07 CSS 有两行 bar、空池提示、固化表单与输入框样式");
    check(!/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, "")) && !/rgba?\(/.test(css), "LS-07 CSS 没写裸色值（全走 --ark-* token）");
    const html = fs.readFileSync(path.join(REPO, "hosts", "desktop", "index.html"), "utf8");
    const m = html.match(/loop_inbox\.css\?v=([0-9a-z]+)/);
    check(Boolean(m) && m[1] !== "20261225b", "LS-07 index.html 的 loop_inbox.css 版本号已 bump", m && m[1]);
  }

  console.log("== LS-08 三语文案 ==");
  {
    const src = fs.readFileSync(path.join(REPO, "hosts", "desktop", "i18n_dict.js"), "utf8");
    const iTw = src.indexOf('"zh-TW": {');
    const iEn = src.indexOf("\n      en: {");
    check(iTw > 0 && iEn > iTw, "LS-08 词典三语块定位得到");
    const zhSec = src.slice(0, iTw);
    const twSec = src.slice(iTw, iEn);
    const enSec = src.slice(iEn);
    const val = (sec, k) => {
      const m = sec.match(new RegExp("\\b" + k + ':\\s*"((?:[^"\\\\]|\\\\.)*)"'));
      return m ? m[1] : null;
    };
    const missing = NEW_KEYS.filter((k) => val(zhSec, k) === null || val(twSec, k) === null || val(enSec, k) === null);
    check(missing.length === 0, "LS-08 新增 9 个键 zh-CN / zh-TW / en 三语齐全", JSON.stringify(missing));
    const zhInEn = NEW_KEYS.filter((k) => /[\u4e00-\u9fff]/.test(val(enSec, k) || ""));
    check(zhInEn.length === 0, "LS-08 英文词典里没有中文", JSON.stringify(zhInEn));
    check(val(zhSec, "loopInboxTopicLabel") === "选题" && val(enSec, "loopInboxCancel") === "Cancel", "LS-08 抽查两条文案内容对得上");
  }

  console.log("== LS-09 门禁已登记 ==");
  {
    const gateSrc = fs.readFileSync(path.join(REPO, "scripts", "gate.js"), "utf8");
    check(/prove_loop_start_input:\s*"prove_loop_start_input\.js"/.test(gateSrc), "LS-09 scripts/gate.js 已登记 prove_loop_start_input");
  }

  console.log(`\nprove_loop_start_input: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
