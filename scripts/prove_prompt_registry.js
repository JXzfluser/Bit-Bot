"use strict";

/**
 * Gate: Prompt Registry v0。
 *
 * 证明系统提示词不是只能是代码字符串：
 *   1. 版本只追加，active 明确；
 *   2. 没有 eval.pass 不能 promote；
 *   3. rollback 到已评估旧版可以；
 *   4. 没注册表时用 fallback，不阻塞；
 *   5. 文本脱敏，重复文本复用。
 */

const fs = require("fs");
const { readUiSource } = require("./lib_ui_source"); /* 第 151 轮：主脚本外移到 app_main.js 后，按界面源文本断言统一读合并源 */
const os = require("os");
const path = require("path");
const pr = require(path.resolve(__dirname, "../hosts/shared/prompt_registry"));
const { createHostFfi } = require(path.resolve(__dirname, "../hosts/shared/host_ffi"));

let pass = 0;
let fail = 0;
const ok = (n) => { pass += 1; console.log("ok", n); };
const bad = (n, d) => { fail += 1; console.error("FAIL", n, d || ""); };
const check = (c, n, d) => (c ? ok(n) : bad(n, d));

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-prompt-"));

  check(pr.resolvePrompt(root, "system_base", "fallback") === "fallback", "P1 missing registry uses fallback");
  check(pr.putVersion(root, "", { text: "x" }).error === "name_required", "P2 name required");
  check(pr.putVersion(root, "system_base", { text: "  " }).error === "text_required", "P3 text required");

  const v1 = pr.putVersion(root, "system_base", { text: "你是 Bit Bot 基线 v1", author: "test", note: "baseline" });
  check(v1.ok && v1.active === true, "P4 first version becomes active", JSON.stringify(v1));
  check(pr.resolvePrompt(root, "system_base", "fallback") === "你是 Bit Bot 基线 v1", "P5 active version drives prompt");

  const dup = pr.putVersion(root, "system_base", { text: "你是 Bit Bot 基线 v1" });
  check(dup.reused === true && dup.version.id === v1.version.id, "P6 duplicate text reuses version");

  process.env.BITBOT_PROMPT_TEST_SECRET = "sk-prompt-live-secret";
  const v2 = pr.putVersion(root, "system_base", { text: "你是 Bit Bot v2 token=sk-prompt-live-secret", author: "test" });
  delete process.env.BITBOT_PROMPT_TEST_SECRET;
  check(v2.ok && !v2.version.text.includes("sk-prompt-live-secret"), "P7 prompt text scrubbed", v2.version.text);
  check(v2.active === false, "P8 second version is not active automatically");

  const early = pr.promote(root, "system_base", v2.version.id);
  check(early.error === "eval_required", "P9 cannot promote without eval", JSON.stringify(early));

  pr.recordEval(root, "system_base", v2.version.id, { pass: false, score: 0.4, cases: ["case-a"], note: "worse" });
  const failedEval = pr.promote(root, "system_base", v2.version.id);
  check(failedEval.error === "eval_required", "P10 failed eval cannot promote", JSON.stringify(failedEval));

  pr.recordEval(root, "system_base", v2.version.id, { pass: true, score: 0.95, cases: ["case-a", "case-b"], note: "ok" });
  const promoted = pr.promote(root, "system_base", v2.version.id);
  check(promoted.ok && promoted.active_version === v2.version.id && promoted.previous === v1.version.id, "P11 promoted after eval pass", JSON.stringify(promoted));
  check(pr.resolvePrompt(root, "system_base", "fallback").includes("v2"), "P12 active prompt is v2");

  const unevaluated = pr.putVersion(root, "system_base", { text: "你是 Bit Bot 基线 v3（未评估）", author: "test" });
  const badRollback = pr.promote(root, "system_base", unevaluated.version.id, { rollback: true });
  check(badRollback.error === "eval_required", "P12b rollback cannot bypass eval", JSON.stringify(badRollback));
  pr.recordEval(root, "system_base", v1.version.id, { pass: true, score: 1, cases: ["rollback"], note: "ok" });
  const rollback = pr.promote(root, "system_base", v1.version.id, { rollback: true });
  check(rollback.ok && rollback.active_version === v1.version.id, "P13 rollback to evaluated v1", JSON.stringify(rollback));
  check(pr.resolvePrompt(root, "system_base", "fallback") === "你是 Bit Bot 基线 v1", "P14 rollback changes prompt");

  const listed = pr.listVersions(root, "system_base");
  check(listed.ok && listed.versions.length === 3 && listed.active_version === v1.version.id, "P15 list keeps all versions", JSON.stringify(listed.active_version));
  check(pr.promote(root, "system_base", "v-nope").error === "version_not_found", "P16 unknown version rejected");
  check(pr.listVersions(root, "").error === "name_required", "P17 invalid registry name rejected");

  // P18: the real system prompt reads the registry.
  const ffi = createHostFfi(process.cwd(), { dataRoot: root });
  pr.recordEval(root, "system_base", v2.version.id, { pass: true, score: 1 });
  pr.promote(root, "system_base", v2.version.id);
  const sys = ffi.llmSystemPrompt("bot-p", null, null);
  check(sys.includes("Bit Bot v2") && sys.includes("[redacted]"), "P18 llmSystemPrompt uses active registry version", sys.slice(0, 120));

  // P19-P21：编辑器不是只有 IPC；页面上真的有入口、正文框和四个动作。
  const idx = readUiSource(process.cwd());
  const main = fs.readFileSync(path.join(process.cwd(), "hosts/desktop/main.js"), "utf8");
  const preload = fs.readFileSync(path.join(process.cwd(), "hosts/desktop/preload.js"), "utf8");
  check(idx.includes('data-stab="prompts"') && idx.includes('id="st-prompt-text"') && idx.includes('id="st-prompt-promote"'), "P19 prompt editor UI exists");
  check(main.includes('op === "rollback"'), "P20 prompt rollback IPC exists");
  const promptNamespaces = (preload.match(/\bprompts: \{/g) || []).length;
  check(promptNamespaces === 1 && preload.includes('op: "rollback"'), "P21 single prompts namespace with rollback", "count=" + promptNamespaces);

  console.log("prove_prompt_registry pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main();
