"use strict";

/* 第 304 轮门禁：旧版 WorkBuddy 原始 tool_call 残渣清洗 + 对话步骤条压缩。
 * 覆盖纯函数、sessions store 的读/写过滤、Agent 上下文裁剪、app_main 接入与三语。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const leak = require("../hosts/shared/tool_call_leak");
const { getSessionStore } = require("../hosts/desktop/sessions");

const REPO = path.resolve(__dirname, "..");
let pass = 0;
let fail = 0;
function check(cond, msg) {
  if (cond) { pass++; console.log("  ✓ " + msg); }
  else { fail++; console.log("  ✗ " + msg); }
}

console.log("TL-01 旧版 tool_call 泄漏识别");
const leakText =
  'wechat_mp {"action": "card", "card_kind": "cover", "title": "OpenAI 推出 Voyager 计划"}' +
  "</arg_value:6124c78e></tool_call:6124c78e></tool_calls:6124c78e>";
check(leak.isToolCallLeak(leakText), "带闭合标签的工具残渣可识别");
check(leak.isToolCallLeak('web_fetch {"url": "https://www.kimi.ai/blog/kimi-k3-2-flash"}'), "裸 web_fetch JSON 可识别");
check(leak.sanitizeAssistantText(leakText).text === "", "纯残渣清洗后为空");
check(!leak.isToolCallLeak("帮你做一张贴图：\n1. OpenAI 推出 Voyager 计划"), "正常中文回复不误判");
const mixed = leak.sanitizeAssistantText('已经处理好。\nweb_fetch {"url": "https://example.com"}');
check(mixed.leaked && mixed.text === "已经处理好。", "混合内容只去掉残渣行");
check(leak.looksLikeLeakStream("web_fetch {"), "流式阶段的工具前缀会隐藏");
check(leak.looksLikeLeakStream("web"), "流式工具名前缀会隐藏");
check(!leak.looksLikeLeakStream("今天深圳天气"), "正常流式文本不隐藏");

console.log("TL-02 Agent 上下文剪掉被污染的一轮");
const ctx = [
  "v1\ts0\t24000\t4\t0",
  "s\t",
  "e\tu\t0\t0\t\t帮我去制作一个公众号贴图\t\t",
  "e\ta\t1\t0\tweb_fetch\tweb_fetch {\"url\": \"https://example.com\"}\tcall_1\t{}",
  "e\ta\t2\t0\t\t" + leakText,
  "t\twechat_mp\t{\"action\": \"topic_list\"}\t{\"ok\":true}",
  "",
].join("\n");
const trimmed = leak.sanitizeAgentContext(ctx);
check(trimmed.cleaned, "含泄漏的上下文被清理");
check(!trimmed.text.includes("tool_call"), "清理后上下文不再含 tool_call 标签");
check(trimmed.text.includes('t\twechat_mp'), "尾部工具摘要保留");
check(trimmed.text.startsWith("v1\ts0\t24000\t4\t0"), "上下文头部保留");
const cleanCtx = leak.sanitizeAgentContext('v1\ts0\t24000\t4\t0\ns\t\ne\tu\t0\t0\t\thi\t\t\n');
check(!cleanCtx.cleaned && cleanCtx.text.startsWith("v1\t"), "干净上下文逐字节不变");

console.log("TL-03 sessions store 读写过滤");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-tool-leak-"));
try {
  const dir = path.join(tmp, "desktop");
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date().toISOString();
  const store = {
    version: 1,
    active_id: "sess-a",
    sessions: [{
      id: "sess-a",
      title: "测试bot · DM",
      created_at: now,
      updated_at: now,
      messages: [
        { id: "m1", role: "user", text: "帮我去制作一个公众号贴图", at: now },
        { id: "m2", role: "assistant", text: leakText, at: now },
        { id: "m3", role: "user", text: "再试一次", at: now },
        { id: "m4", role: "assistant", text: "正常回复", at: now },
      ],
    }],
  };
  fs.writeFileSync(path.join(dir, "sessions.json"), JSON.stringify(store, null, 2));
  const s = getSessionStore(REPO, { dataRoot: tmp });
  const got = s.get("sess-a");
  check(got.ok && got.session.messages.length === 3, "get() 过滤旧残渣消息，保留正常消息");
  check(got.session.messages.every((m) => !leak.isToolCallLeak(m.text)), "get() 返回的消息不含残渣");
  const listed = s.list();
  check(listed.sessions[0].preview === "正常回复", "侧栏 preview 不展示残渣");
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "sessions.json"), "utf8"));
  check(onDisk.sessions[0].messages.length === 4, "get()/list() 不改写原始会话文件");
  s.appendMessages("sess-a", [
    { role: "assistant", text: leakText },
    { role: "assistant", text: "新的正常回复" },
  ]);
  const after = JSON.parse(fs.readFileSync(path.join(dir, "sessions.json"), "utf8"));
  const texts = after.sessions[0].messages.map((m) => m.text);
  check(texts.filter((t) => leak.isToolCallLeak(t)).length === 1, "appendMessages 不再新增残渣（旧的仅保留原样）");
  check(texts.includes("新的正常回复") && !texts.slice(4).some((t) => leak.isToolCallLeak(t)), "正常助手消息照常落盘");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log("TL-04 渲染层与三语接入");
const appMain = fs.readFileSync(path.join(REPO, "hosts/desktop/app_main.js"), "utf8");
const html = fs.readFileSync(path.join(REPO, "hosts/desktop/index.html"), "utf8");
const i18n = fs.readFileSync(path.join(REPO, "hosts/desktop/i18n_dict.js"), "utf8");
const css = fs.readFileSync(path.join(REPO, "hosts/desktop/features/botark_chat_rows.css"), "utf8");
const wire = fs.readFileSync(path.join(REPO, "hosts/shared/agent_loop_product_wire.js"), "utf8");
check(html.includes("../shared/tool_call_leak.js"), "index.html 在 app_main 前加载共享清洗模块");
check(html.indexOf("tool_call_leak.js") < html.indexOf("app_main.js"), "加载顺序正确");
check(appMain.includes("window.__bbToolLeak.sanitizeAssistantText"), "最终回复渲染前清洗残渣");
check(appMain.includes("looksLikeLeakStream"), "流式输出阶段隐藏残渣");
check(appMain.includes("agentStepCount") && appMain.includes("paintAgentStepItem"), "步骤条只保留当前一步并带步数");
check((appMain.match(/as-item/g) || []).length <= 4, "步骤条不再按事件无限追加多段");
check((i18n.match(/agentStepCount:/g) || []).length === 3, "agentStepCount 三语齐全");
check(css.includes("#agent-step-live.agent-steps") && css.includes(".as-count"), "步骤条胶囊样式落地");
check(wire.includes("toolCallLeak.sanitizeAgentContext"), "Agent 上下文读/写接入清洗");

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);