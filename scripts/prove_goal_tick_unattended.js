// prove_goal_tick_unattended.js — Goal 每日推进无人值守门禁：
// 1) 模型把工具调用写成正文时，只按本轮 tools 白名单接管为原生调用；
// 2) 只自动放行公众号内容流水线可逆动作，群发 live / Shell 仍拒绝。
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
const { createProductSession } = require(path.join(ROOT, "hosts/shared/agent_loop_product_wire"));
const leak = require(path.join(ROOT, "hosts/shared/tool_call_leak"));

let pass = 0, fail = 0;
function check(ok, name, detail) {
  if (ok) { pass++; console.log("ok", name); }
  else { fail++; console.log("FAIL", name, detail || ""); }
}
function fakeFfi(text, calls) {
  return {
    DATA_ROOT: "/tmp/bb-goal-tick-test",
    resolveLlmConfig: () => ({ provider_id: "stub", model: "stub-model" }),
    executeLlmChat: async () => ({ ok: true, stdout: text, tool_calls: calls || [], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
  };
}
const TOOLS = [{ type: "function", function: { name: "wechat_mp", parameters: { type: "object" } } }];

async function main() {
  const raw = 'wechat_mp {"action": "new", "title": "标题", "form": "essay"}</tool_call:abc></tool_calls:abc>';
  check(leak.extractTextToolCall(raw, ["wechat_mp"]) !== null, "G1 纯文本工具调用可识别");
  check(leak.extractTextToolCall(raw, ["web_fetch"]) === null, "G2 不在本轮白名单的工具名拒绝接管");
  check(leak.extractTextToolCall("wechat_mp {not json}", ["wechat_mp"]) === null, "G3 非 JSON 参数拒绝接管");
  check(leak.extractTextToolCall("前言\nwechat_mp {\"action\":\"status\"}", ["wechat_mp"]) === null, "G4 夹带正文不接管，避免误执行");

  const ps = createProductSession(fakeFfi(raw), { dataRoot: "/tmp/bb-goal-tick-test", botId: "agent-bit" });
  const out = await ps.dispatch({ op: "llm_chat", messages: [{ role: "user", content: "推进" }], tools: TOOLS });
  check(Array.isArray(out.calls) && out.calls.length === 1 && out.calls[0].name === "wechat_mp", "G5 llm_chat 把文本调用归一为原生 calls", JSON.stringify(out));
  check(out.content === "", "G6 协议残渣不进入可见正文", JSON.stringify(out.content));
  const badName = createProductSession(fakeFfi('send_mail {"to":"a@b.c"}'), { dataRoot: "/tmp/bb-goal-tick-test" });
  const badOut = await badName.dispatch({ op: "llm_chat", messages: [{ role: "user", content: "推进" }], tools: TOOLS });
  check(Array.isArray(badOut.calls) && badOut.calls.length === 0, "G7 白名单外文本调用不执行", JSON.stringify(badOut.calls));

  const goal = createProductSession(fakeFfi(""), { dataRoot: "/tmp/bb-goal-tick-test", autoApproveContent: true });
  const allowNew = await goal.dispatch({ op: "request_approval", name: "wechat_mp", arguments: '{"action":"new","title":"x"}' });
  check(allowNew.verdict === "allow" && allowNew.auto === "goal_tick_content", "G8 Goal 推进自动放行 wechat_mp new", JSON.stringify(allowNew));
  const allowDraft = await goal.dispatch({ op: "request_approval", name: "wechat_mp", arguments: '{"action":"draft","id":"a"}' });
  check(allowDraft.verdict === "allow", "G9 Goal 推进自动放行 draft", JSON.stringify(allowDraft));
  const denyLive = await goal.dispatch({ op: "request_approval", name: "wechat_mp", arguments: '{"action":"live","confirm":true}' });
  check(denyLive.verdict === "deny", "G10 群发 live 仍拒绝自动放行", JSON.stringify(denyLive));
  const denyShell = await goal.dispatch({ op: "request_approval", name: "Shell", arguments: '{"command":"rm -rf /tmp/x"}' });
  check(denyShell.verdict === "deny", "G11 Shell 仍拒绝自动放行", JSON.stringify(denyShell));
  const noFlag = createProductSession(fakeFfi(""), { dataRoot: "/tmp/bb-goal-tick-test" });
  const denyNew = await noFlag.dispatch({ op: "request_approval", name: "wechat_mp", arguments: '{"action":"new","title":"x"}' });
  check(denyNew.verdict === "deny", "G12 非 Goal 回合不享受内容自动放行", JSON.stringify(denyNew));

  console.log("prove_goal_tick_unattended pass=" + pass + " fail=" + fail);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
