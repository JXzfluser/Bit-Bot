/* 失败后的下一步：不是再加错误页，是给用户一个能点的“重试”。
   判据：只有整轮失败或团队动作真失败才出按钮；取消不出；点击才重放。 */
const fs = require("fs");
const path = require("path");
const { readUiSource } = require("./lib_ui_source");

const root = path.resolve(__dirname, "..");
const html = /* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，断言读 index.html + 外置词典。 */
readUiSource(root);
const css = fs.readFileSync(path.join(root, "hosts/desktop/ui_components.css"), "utf8");

let pass = 0;
let fail = 0;
const check = (cond, label, extra) => {
  if (cond) {
    pass++;
    console.log("  ✓ " + label);
  } else {
    fail++;
    console.log("  ✗ " + label + (extra ? " — " + extra : ""));
  }
};

function extractFunction(name) {
  const start = html.indexOf("function " + name);
  if (start < 0) return "";
  let i = html.indexOf("{", start);
  let depth = 0;
  for (; i < html.length; i++) {
    if (html[i] === "{") depth++;
    else if (html[i] === "}") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  return "";
}

const fnSrc = extractFunction("turnFailureCode");
check(!!fnSrc, "TR-01 找到 turnFailureCode");
const fn = new Function(fnSrc + "\nreturn turnFailureCode;")();
check(fn({ ok: false, error_code: "provider_down" }) === "provider_down", "TR-02 整轮失败给码");
check(fn({ ok: true, messages: [] }) === "", "TR-03 成功不回退");
check(fn({ ok: false, cancelled: true }) === "", "TR-04 用户取消不出重试");
check(fn({ ok: true, host_results: [{ kind: "group_chat", ok: false }] }) === "group_chat", "TR-05 团队动作失败出重试");
check(fn({ ok: true, host_results: [{ kind: "shell", ok: false }] }) === "", "TR-06 普通工具失败不误判整轮");

check(html.includes("function renderTurnRecovery"), "TR-07 有恢复行");
check(html.includes('await runUserTurn(text, { retryOf: code })'), "TR-08 点击才按原话重放");
check(html.includes('renderTurnRecovery(text, r)'), "TR-09 回合结束调用恢复行");
check(!/renderTurnRecovery\([^)]*settingsAction/.test(html), "TR-10 设置操作不混进对话");
check(/\.turn-recovery\s*\{/.test(css), "TR-11 恢复行有样式");
check(/\.turn-recovery \.tr-btn/.test(css), "TR-12 重试按钮有样式");
check((html.match(/turnRetryTitle:/g) || []).length === 3, "TR-13 三语 turnRetryTitle 齐全");
check((html.match(/turnRetryAction:/g) || []).length === 3, "TR-14 三语 turnRetryAction 齐全");
check((html.match(/turnRetrying:/g) || []).length === 3, "TR-15 三语 turnRetrying 齐全");
check(/if \(!settingsAction && !activeSessionId\)/.test(html), "TR-16 冷启动首句才建会话");

console.log(`prove_turn_recovery: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
