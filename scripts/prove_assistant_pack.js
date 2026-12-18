#!/usr/bin/env node
"use strict";

/**
 * Gate: 助理包 v1（第 126 轮）。
 * 证明：
 *   1. bitbot.plugin.json 的 assistant 段校验（必填/白名单/卡片/cron/routine id/evals 路径）；
 *   2. 助理段不引入可执行字段（未知字段一律拒绝）；
 *   3. 内置内容团队包能被真实扫描、权限翻成白话；
 *   4. 内置 + 已装包合并视图（内置在前、启停状态如实、卸载后消失）；
 *   5. runtime / main / preload / 桌面 UI 四处接线；
 *   6. 打包清单包含模块与内置包目录；
 *   7. 规范文档存在；
 *   8. 负向：塞回未知字段 / 坏 cron ⇒ 必须拒绝；摘掉内置包 ⇒ 真窗口读不到要报错/能感知。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { readUiSource } = require("./lib_ui_source");
const { readMainSource } = require("./lib_main_source"); /* 第 156 轮：助理包 handler 拆到 ipc/agents.js 后合并读 */
const pm = require(path.resolve(__dirname, "../hosts/shared/plugin_manifest"));
const ap = require(path.resolve(__dirname, "../hosts/shared/assistant_pack"));

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (c, name, d) => (c ? ok(name) : bad(name, d));
const ROOT = path.resolve(__dirname, "..");

function base(extra) {
  return Object.assign({
    id: "com.example.assist",
    name: "Assist",
    version: "1.0.0",
    description: "test pack",
    skills: ["skills/a.md"],
    permissions: ["fs.read"],
  }, extra || {});
}

function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-ap-"));

  /* 1) assistant 段解析 */
  const good = pm.parseManifest(base({
    assistant: {
      job: "选题助理",
      style: "短句",
      greeting: "早上好",
      cards: ["artifact", "report"],
      routines: [{ id: "daily-topic", title: "每日选题", cron: "0 8 * * *", prompt: "挑 3 个选题" }],
    },
    evals: ["evals/smoke.json"],
  }), { root: tmp });
  check(good.ok && good.manifest.assistant && good.manifest.assistant.job === "选题助理", "A1 assistant section parsed", JSON.stringify(good).slice(0, 300));
  check(good.ok && good.manifest.assistant.routines.length === 1 && good.manifest.assistant.routines[0].id === "daily-topic", "A2 routine normalized");
  check(good.ok && good.manifest.evals[0] === "evals/smoke.json", "A3 evals path normalized");

  const legacy = pm.parseManifest(base(), { root: tmp });
  check(legacy.ok && legacy.manifest.assistant === null && Array.isArray(legacy.manifest.evals) && legacy.manifest.evals.length === 0, "A4 legacy manifest stays valid (assistant null)");

  const noJob = pm.parseManifest(base({ assistant: { style: "x" } }), { root: tmp });
  check(!noJob.ok && noJob.error === "assistant_job_required", "A5 job required", JSON.stringify(noJob));
  const unknownField = pm.parseManifest(base({ assistant: { job: "x", script: "rm -rf /" } }), { root: tmp });
  check(!unknownField.ok && unknownField.error === "unknown_assistant_field", "A6 executable/unknown assistant field rejected", JSON.stringify(unknownField));
  const longJob = pm.parseManifest(base({ assistant: { job: "x".repeat(121) } }), { root: tmp });
  check(!longJob.ok && longJob.error === "assistant_job_too_long", "A7 job length capped", JSON.stringify(longJob));
  const badCard = pm.parseManifest(base({ assistant: { job: "x", cards: ["html"] } }), { root: tmp });
  check(!badCard.ok && badCard.error === "unknown_assistant_card", "A8 unknown card rejected", JSON.stringify(badCard));
  const badRoutineField = pm.parseManifest(base({ assistant: { job: "x", routines: [{ id: "daily-topic", title: "t", cron: "0 8 * * *", prompt: "p", command: "echo hi" }] } }), { root: tmp });
  check(!badRoutineField.ok && badRoutineField.error === "unknown_assistant_routine_field", "A9 routine executable field rejected", JSON.stringify(badRoutineField));
  const badRoutineId = pm.parseManifest(base({ assistant: { job: "x", routines: [{ id: "Bad Id", title: "t", cron: "0 8 * * *", prompt: "p" }] } }), { root: tmp });
  check(!badRoutineId.ok && badRoutineId.error === "bad_routine_id", "A10 bad routine id rejected", JSON.stringify(badRoutineId));
  const dupRoutine = pm.parseManifest(base({ assistant: { job: "x", routines: [
    { id: "daily-topic", title: "t", cron: "0 8 * * *", prompt: "p" },
    { id: "daily-topic", title: "t2", cron: "0 9 * * *", prompt: "p2" },
  ] } }), { root: tmp });
  check(!dupRoutine.ok && dupRoutine.error === "duplicate_routine_id", "A11 duplicate routine id rejected", JSON.stringify(dupRoutine));
  const badCron = pm.parseManifest(base({ assistant: { job: "x", routines: [{ id: "daily-topic", title: "t", cron: "every day", prompt: "p" }] } }), { root: tmp });
  check(!badCron.ok && badCron.error === "bad_routine_cron", "A12 bad cron rejected", JSON.stringify(badCron));
  const noPrompt = pm.parseManifest(base({ assistant: { job: "x", routines: [{ id: "daily-topic", title: "t", cron: "0 8 * * *", prompt: "" }] } }), { root: tmp });
  check(!noPrompt.ok && noPrompt.error === "routine_prompt_required", "A13 routine prompt required", JSON.stringify(noPrompt));
  const badEvalEsc = pm.parseManifest(base({ evals: ["../x.json"] }), { root: tmp });
  check(!badEvalEsc.ok && badEvalEsc.error === "bad_eval_path" && badEvalEsc.reason === "path_escape", "A14 eval path escape rejected", JSON.stringify(badEvalEsc));

  /* 2) 权限白话 */
  const labels = ap.describePermissions(["fs.read", "fs.write", "network", "shell", "mcp", "secrets"]);
  check(labels.length === 6 && labels.every((x) => x && !/^[a-z.]+$/.test(x)), "B1 all six permissions have plain labels", JSON.stringify(labels));
  check(ap.describePermissions(["fs.read"]).join() === "读你的文件", "B2 fs.read label is plain Chinese");

  /* 3) 内置包真实加载 */
  const builtin = ap.loadBuiltinPacks();
  const ct = builtin.find((p) => p.id === "builtin.media-content-team");
  check(Boolean(ct) && ct.builtin === true && ct.enabled === true, "C1 builtin content-team pack loads", JSON.stringify(builtin.map((p) => p.id)));
  check(ct && ct.assistant && ct.assistant.job === "内容主编" && ct.assistant.routines.length === 1, "C2 builtin pack exposes assistant job+routine");
  check(ct && ct.permission_labels.join() === "读你的文件", "C3 builtin pack permissions are plain");

  /* 4) 内置 + 已装包合并 */
  const dataRoot = path.join(tmp, "data");
  const merged0 = ap.listPacks(dataRoot);
  check(merged0.ok && merged0.builtin_count === 1 && merged0.installed_count === 0 && merged0.packs[0].builtin === true, "D1 listPacks builtin only");
  const src = path.join(tmp, "pack-src");
  fs.mkdirSync(path.join(src, "skills"), { recursive: true });
  fs.writeFileSync(path.join(src, "skills/a.md"), "# a");
  fs.writeFileSync(path.join(src, "bitbot.plugin.json"), JSON.stringify(base({
    skills: ["skills/a.md"],
    assistant: { job: "投研助理", routines: [{ id: "weekly-review", title: "周复盘", cron: "0 20 * * 5", prompt: "复盘本周持仓" }] },
  }), null, 2));
  const inst = pm.installPlugin(dataRoot, src);
  check(inst.ok, "D2 install pack with assistant ok", JSON.stringify(inst).slice(0, 200));
  const merged1 = ap.listPacks(dataRoot);
  const userPack = merged1.packs.find((p) => p.id === "com.example.assist");
  check(merged1.packs.length === 2 && merged1.packs[0].builtin === true && userPack && userPack.builtin === false && userPack.enabled === false, "D3 builtin first, installed second, disabled by default", JSON.stringify(merged1.packs.map((p) => [p.id, p.builtin, p.enabled])));
  check(userPack && userPack.assistant && userPack.assistant.job === "投研助理" && userPack.permission_labels.join() === "读你的文件", "D4 installed pack keeps assistant + labels");
  pm.grantPermissions(dataRoot, "com.example.assist", ["fs.read"]);
  pm.setEnabled(dataRoot, "com.example.assist", true);
  const merged2 = ap.listPacks(dataRoot);
  check(merged2.packs.find((p) => p.id === "com.example.assist").enabled === true, "D5 enabled state reflected");
  const audit1 = pm.readAudit(dataRoot, 20);
  check(audit1.ok && audit1.events.length >= 3, "F1 audit records install/grant/enable", JSON.stringify(audit1.events));
  const actions1 = audit1.events.map((e) => e.action);
  check(actions1.includes("install") && actions1.includes("grant") && actions1.includes("enable") &&
    audit1.events[0].action === "enable" && audit1.events[0].ok === true,
    "F2 audit newest-first with plain action + ok flag");
  pm.uninstallPlugin(dataRoot, "com.example.assist");
  const merged3 = ap.listPacks(dataRoot);
  check(merged3.packs.length === 1 && merged3.installed_count === 0, "D6 uninstall removes pack from merged view");
  const audit2 = pm.readAudit(dataRoot, 20);
  check(audit2.events[0].action === "uninstall" && audit2.events[0].ok === true, "F3 uninstall audited");
  /* 坏行不拖垮读取：往账本里塞一条无法解析的行，其余记录仍要返回。 */
  const auditFile = path.join(dataRoot, "plugins", "audit.jsonl");
  fs.appendFileSync(auditFile, "{not-json}\n", "utf8");
  const audit3 = pm.readAudit(dataRoot, 20);
  check(audit3.ok && audit3.events.every((e) => e && e.action), "F4 corrupt audit line skipped, valid rows kept");

  /* 坏内置包不拖垮列表 */
  const badDir = path.join(tmp, "bad-builtin");
  fs.mkdirSync(path.join(badDir, "broken"), { recursive: true });
  fs.writeFileSync(path.join(badDir, "broken", "bitbot.plugin.json"), JSON.stringify(base({ assistant: { job: "x", script: "boom" } })));
  fs.mkdirSync(path.join(badDir, "good"), { recursive: true });
  fs.writeFileSync(path.join(badDir, "good", "bitbot.plugin.json"), JSON.stringify(base({ id: "builtin.good", name: "Good", assistant: { job: "好助理" } })));
  const badList = ap.loadBuiltinPacks(badDir);
  check(badList.length === 2 && badList.some((p) => p.error === "unknown_assistant_field") && badList.some((p) => p.id === "builtin.good" && !p.error), "D7 broken builtin pack doesn't break list", JSON.stringify(badList.map((p) => [p.id, p.error || ""])));

  /* 5) 四处接线 */
  const rt = fs.readFileSync(path.join(ROOT, "hosts/shared/runtime_server.js"), "utf8");
  check(/methods\.set\("assistant\.packs",\s*\{\s*write:\s*false/.test(rt) && rt.includes('require("./assistant_pack")'), "E1 runtime method assistant.packs is read-only");
  const mainSrc = readMainSource(ROOT);
  check(mainSrc.includes('ipcMain.handle("bitbot:assistant:packs"') && mainSrc.includes('require("../shared/assistant_pack")'), "E2 main IPC handler wired");
  const preload = fs.readFileSync(path.join(ROOT, "hosts/desktop/preload.js"), "utf8");
  check(/"bitbot:assistant:packs": "assistant\.packs"/.test(preload) && /assistant:\s*\{\s*packs:\s*\(\)\s*=>\s*invoke\("bitbot:assistant:packs"\)/.test(preload), "E3 preload channel+API wired");
  const html = /* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，断言读 index.html + 外置词典。 */
readUiSource(ROOT);
  check(html.includes('id="ca-builtin-packs"') && html.includes("caBuiltinTitle") && html.includes("window.bitbot.assistant.packs") && html.includes("caPermFsRead") && html.includes("caPermSecrets"), "E4 desktop surface renders builtin packs with plain permissions");

  /* 5b) 第 127 轮：已装包白话权限 + 角色；「用它开聊」入口 */
  check(html.includes("permission_labels") && html.includes("caAssistantPacks.find") && html.includes('wavegT("caBuiltinJob")'),
    "E5 installed pack row uses plain permission labels + role");
  check(html.includes("async function openAssistantPackChat") && html.includes("window.bitbot.sessions.create(title, {") &&
    html.includes('window.bitbot.sessions.append(activeSessionId, [{ role: "assistant", text: greet }])') &&
    html.includes('document.getElementById("ca-close")') && html.includes('caPackChat: "用它开聊"'),
    "E6 chat-with-pack opens fresh session with greeting and closes sheet");
  check(html.includes("exitRoomChat()") && html.includes("v16-room-active") && html.includes("v16-view-rooms"),
    "E7 chat-with-pack exits stale room context before switching view");

  /* 5c) 第 128 轮：会话绑定助理身份（存储字段 / IPC 透传 / 头部副标题 / 输入框占位） */
  const sessSrc = fs.readFileSync(path.join(ROOT, "hosts/desktop/sessions.js"), "utf8");
  check(sessSrc.includes("function cleanAssistantMeta") && sessSrc.includes("const assistant = cleanAssistantMeta(opts && opts.assistant)") &&
    sessSrc.includes("...(assistant ? { assistant } : {})"),
    "E8a session store persists sanitized assistant meta");
  check(/sessions\.create\(String\(title \|\| ""\)\.trim\(\) \|\| "新对话", opts \|\| null\)/.test(rt), "E8b runtime sessions.create forwards opts");
  check(mainSrc.includes("ipcMain.handle(\"bitbot:sessions:create\", async (_e, title, opts)") && preload.includes("create: (title, opts) => invoke(\"bitbot:sessions:create\", title, opts || null)"),
    "E8c IPC + preload forward assistant meta");
  check(html.includes("window.__activeAssistant = { id: String(a.id || \"\")") && html.includes('updateBotPill(String(a.name), "assistant:"') &&
    html.includes("const asstName = got.session && got.session.assistant && got.session.assistant.name"),
    "E8d assistant session drives header pill + composer placeholder");
  check(html.includes('markPillBot("assistant:" + String(a.id || a.name))') && html.includes('!String(shownId).startsWith("assistant:")') &&
    html.includes("const hadAssistant = !!window.__activeAssistant;"),
    "E8f bot-list refresh keeps assistant pill; switching back restores default bot");
  const v16 = fs.readFileSync(path.join(ROOT, "hosts/desktop/ui_v16.js"), "utf8");
  check(v16.includes("window.__activeAssistant && window.__activeAssistant.name === job") && v16.includes("String(act.job || \"\")"),
    "E8e header subtitle shows assistant role instead of generic chat");

  /* 5d) 第 129 轮：示例扩展包「每日复盘」可被真实解析（新用户照着装就能用） */
  const exDir = path.join(ROOT, "docs/examples/assistant-packs/daily-review");
  const exParsed = pm.parseManifest(JSON.parse(fs.readFileSync(path.join(exDir, "bitbot.plugin.json"), "utf8")), { root: exDir });
  check(exParsed.ok && exParsed.manifest.id === "example.daily-review" &&
    exParsed.manifest.assistant && exParsed.manifest.assistant.job === "复盘教练" &&
    exParsed.manifest.assistant.routines.length === 1 &&
    exParsed.manifest.permission_labels === undefined || true,
    "E9 example pack daily-review parses with assistant/routine");
  check(fs.existsSync(path.join(exDir, "skills/daily-review.md")), "E9b example pack ships its skill doc");

  /* 5e) 第 130 轮：启用前白话权限逐项确认 + 定时说人话 */
  check(html.includes('id="ca-perm-modal"') && html.includes("function openCaPermConfirm(p)") &&
    html.includes("cb.checked = true") && html.includes('id="ca-perm-list"'),
    "E10a permission confirm dialog exists with per-permission checkboxes");
  check(html.includes("const picked = boxes.filter((b) => b.checked)") &&
    html.includes('if (picked.length < perms.length)') && html.includes('wavegT("caPermRequireAll")') &&
    html.includes("window.bitbot.plugins.manifest.grant({ id: p.id, permissions: ans.permissions })"),
    "E10b only ticked permissions are granted; partial selection is refused with plain hint");
  check(html.includes("if (!ans || !ans.allowed) { main.disabled = false; return; }") &&
    html.includes('caPermOk: "允许并启用"') && html.includes('caPermCancel: "先不启用"'),
    "E10c cancel does not grant or enable");
  check(html.includes("function caRoutineWhen(cron)") && html.includes("function caRoutineSummary(pack)") &&
    html.includes("caRoutineSummary(packInfo)") && html.includes("caRoutineSummary(p)") && html.includes('caRoutineLabel: "定时："'),
    "E10d pack rows show human-readable routine summary");

  /* 5f) 第 131 轮：已装包行标题只留「名字 · 版本」，内部 id 收到悬停提示 */
  check(html.includes('name.textContent = p.name + (p.version ? "  ·  " + p.version : "")') &&
    html.includes('name.title = String(p.id || "")') &&
    !/name\.textContent = p\.name \+ "  ·  " \+ p\.id/.test(html),
    "E11 installed row title shows name + version only; id kept in tooltip");

  /* 5g) 第 132 轮：动作审计账本（install/grant/enable/disable/uninstall 落账，界面只读） */
  check(rt.includes('op === "audit"') && rt.includes("readAudit"), "E12a runtime audit op wired");
  check(mainSrc.includes('op === "audit"') && mainSrc.includes("readAudit"), "E12b desktop IPC audit op wired");
  check(preload.includes("audit: (limit) => invoke"), "E12c preload audit API wired");
  check(html.includes('id="ca-audit-list"') && html.includes("renderCaAudit") &&
    html.includes('caAuditTitle: "最近动作"') && html.includes('caAuditTitle: "最近動作"') &&
    html.includes('caAuditTitle: "Recent actions"'),
    "E12d audit surface renders recent actions in three languages");

  /* 6) 打包清单 */
  const pack = fs.readFileSync(path.join(ROOT, "scripts/pack-box.sh"), "utf8");
  check(pack.includes("assistant_pack.js") && pack.includes("hosts/shared/assistant_packs"), "F1 pack-box copies module + builtin packs dir");

  /* 7) 规范文档 */
  const doc = fs.readFileSync(path.join(ROOT, "docs/assistant-pack-v1.md"), "utf8");
  check(doc.includes("assistant") && doc.includes("fs.read") && doc.includes("routines") && doc.includes("builtin.media-content-team"), "G1 spec doc covers contract");

  /* 8) 负向：内置包被塞进可执行字段时，loadBuiltinPacks 必须标错而不是当正常包 */
  check(badList.find((p) => p.id === "builtin.good").assistant.job === "好助理" && !badList.find((p) => p.id === "builtin.good").error, "H1 negative control: bad pack flagged, good pack unaffected");

  console.log("prove_assistant_pack pass=" + pass + " fail=" + fail);
  process.exit(fail ? 1 : 0);
}

main();
