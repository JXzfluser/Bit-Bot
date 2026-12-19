#!/usr/bin/env node
/* 门禁：公众号工具结果必须真的到模型眼前。
 *
 * 事故背景（第 33 轮）：`wechat_mp` 在 Host 侧算出 history/insight/plan 的读数，
 * 但 wire 层手写了一份字段白名单，新 action 的字段全被静默丢掉 ——
 * 模型只看到 {ok, action:"", code:"", hint:"", dry_run:false} 这个空壳，
 * 于是对话里既没法诊断也没法规划。白名单是「加了能力，模型永远看不见」的债。
 *
 * 本门禁用假 Host 回包走真实产品工具链路，锁住 7 件事：
 *   A insight 的人话 notes/text 必须到模型手里
 *   B 顶层 action 必须回填（不然模型不知道刚做了哪步）
 *   C 任意「未来字段」都能通（防白名单回归）
 *   D 密钥类字段一律不出门
 *   E 超长数组裁剪且带显式标记
 *   F 有 path 的成品要同时进 deliveries（界面才看得到图）
 *   G 失败结果（48001）的 code/hint 不得被瘦身吃掉
 */
const path = require("path");
const repoRoot = path.resolve(__dirname, "..");
const wire = require(path.join(repoRoot, "hosts/shared/agent_loop_product_wire.js"));

let pass = 0;
let fail = 0;
const ok = (name, cond, detail) => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${detail ? " — " + detail : ""}`);
  }
};

function fakeState(wechat, rowExtra = {}) {
  return {
    ffi: {
      executeHostEffects: async () => [
        { ok: true, stdout: JSON.stringify({ ok: true, wechat }), ...rowExtra },
      ],
    },
    botId: "bot-test",
    turnId: "turn-test",
    sessionId: "sess-test",
  };
}

async function callTool(wechat, rowExtra) {
  const state = fakeState(wechat, rowExtra);
  const res = await wire.execProductTool(
    { name: "wechat_mp", arguments: JSON.stringify({ action: wechat.action || "insight" }) },
    state,
  );
  let parsed = {};
  try {
    parsed = JSON.parse(String(res && res.output) || "{}");
  } catch (_) {
    parsed = { __raw: String(res && res.output) };
  }
  return { state, parsed };
}

(async () => {
  console.log("prove_wechat_tool_payload");

  /* A/B：insight 的读数与结论 */
  const insight = {
    ok: true,
    action: "insight",
    published: 0,
    with_stats: 0,
    median_views: null,
    pending: 9,
    pending_missing_cards: 5,
    title_warns: 2,
    api_diagnosis: { code: 48001, hint: "未认证订阅号不支持发布接口" },
    notes: ["已发布 0 篇；能读到阅读的 0 篇。", "有 5 篇待发稿一张图都没有。"],
    text: "已发布 0 篇；能读到阅读的 0 篇。\n· 有 5 篇稿在等发表，但一张图都没有",
  };
  {
    const { parsed } = await callTool(insight);
    ok("A1 notes 到模型手里", Array.isArray(parsed.notes) && parsed.notes.length === 2, JSON.stringify(parsed.notes));
    ok("A2 text 人话结论到模型手里", typeof parsed.text === "string" && parsed.text.includes("一张图都没有"), String(parsed.text || "").slice(0, 60));
    ok("A3 诊断字段未丢", parsed.api_diagnosis && parsed.api_diagnosis.code === 48001, JSON.stringify(parsed.api_diagnosis));
    ok("A4 计数类字段未丢", parsed.pending === 9 && parsed.pending_missing_cards === 5, `${parsed.pending}/${parsed.pending_missing_cards}`);
    ok("B action 回填", parsed.action === "insight", String(parsed.action));
    ok("B2 ok 透传", parsed.ok === true, String(parsed.ok));
  }

  /* C：未来字段（没进任何白名单）也要通 */
  {
    const { parsed } = await callTool({ ok: true, action: "insight", future_field: { a: 1 }, brand_new_list: ["x", "y"] });
    ok("C1 未知字段 new", parsed.future_field && parsed.future_field.a === 1, JSON.stringify(parsed.future_field));
    ok("C2 未知数组 new", Array.isArray(parsed.brand_new_list) && parsed.brand_new_list.length === 2, JSON.stringify(parsed.brand_new_list));
  }

  /* D：密钥不外泄 */
  {
    const { parsed } = await callTool({ ok: true, action: "status", secret: "S3CR3T", appsecret: "S3CR3T2", access_token: "T", credentials: { appid: "wx1", secret: "S3CR3T" } });
    const dump = JSON.stringify(parsed);
    ok("D1 secret 不出门", !dump.includes("S3CR3T"), dump.slice(0, 120));
    ok("D2 access_token 不出门", !dump.includes('"T"'), dump.slice(0, 120));
    ok("D3 appid 仍可见（不是密钥）", dump.includes("wx1"), dump.slice(0, 120));
  }

  /* E：超长数组裁剪 + 显式标记 */
  {
    const articles = Array.from({ length: 120 }, (_, i) => ({ id: "a" + i }));
    const { parsed } = await callTool({ ok: true, action: "drafts", articles });
    ok("E1 数组被裁到 20 条以内", Array.isArray(parsed.articles) && parsed.articles.length <= 21, String(parsed.articles && parsed.articles.length));
    ok("E2 裁剪有显式标记", Array.isArray(parsed._truncated) && parsed._truncated.includes("array>20"), JSON.stringify(parsed._truncated));
    ok("E3 尾部给出总数", String(parsed.articles[parsed.articles.length - 1]).includes("120"), String(parsed.articles[parsed.articles.length - 1]));
  }

  /* F：成品坐标 + deliveries */
  {
    const { state, parsed } = await callTool({ ok: true, action: "card", path: "/tmp/card.png", bytes: 1024, width: 1080, height: 1440, card_kind: "arch" });
    ok("F1 path 到模型手里", parsed.path === "/tmp/card.png", String(parsed.path));
    ok("F2 尺寸到模型手里", parsed.width === 1080 && parsed.height === 1440, `${parsed.width}x${parsed.height}`);
    ok("F3 同时进 deliveries（界面才看得到图）", Array.isArray(state.deliveries) && state.deliveries.length === 1, String(state.deliveries && state.deliveries.length));
    ok("F4 delivery 标了 quiet（不重复刷一行）", state.deliveries[0].quiet === true, String(state.deliveries[0].quiet));
  }

  /* G：失败结果照旧可诊断 */
  {
    const { parsed } = await callTool({ ok: false, action: "history", code: "48001", hint: "未认证订阅号不支持草稿/发布接口", action_detail: "freepublish/batchget" });
    ok("G1 code 保留", parsed.code === "48001", String(parsed.code));
    ok("G2 hint 保留", String(parsed.hint).includes("48001") || String(parsed.hint).includes("未认证"), String(parsed.hint));
    ok("G3 失败时 ok=false", parsed.ok === false, String(parsed.ok));
    ok("G4 失败详情保留", parsed.action_detail === "freepublish/batchget", String(parsed.action_detail));
  }

  /* H：体积上限（防把整库倒给模型） */
  {
    const big = { ok: true, action: "insight", text: "字".repeat(50000) };
    const { parsed } = await callTool(big);
    ok("H1 超长文本被截断且标出来", parsed.text.length < 5000 && /…\(|已截断/.test(parsed.text), String(parsed.text.length));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
})().catch((err) => {
  console.error("prove_wechat_tool_payload crashed:", err && err.stack ? err.stack : err);
  process.exit(1);
});
