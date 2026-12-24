#!/usr/bin/env node
"use strict";

/**
 * prove_local_agent_bot.js — 第 225 轮：本地 Agent Bot 规格模型契约（Phase 1 切片 A）。
 *
 * LAB-01 枚举对齐：ENGINE_IDS 与探测模块 ENGINES 一一对应；权限/模型来源枚举齐全。
 * LAB-02 host 记录：无新字段 → kind=host，回落默认 permission/modelSource，model 清空。
 * LAB-03 最小外援记录：{kind, engine} → 默认权限 workspace、默认来源 project；校验通过。
 * LAB-04 白名单归一：多余字段不进规格；非法枚举回落默认值；非法 engine 不被静默改写。
 * LAB-05 模型来源：project/follow 清空 model；model 时 model 必填且保留。
 * LAB-06 判定与校验：isLocalAgentBot 真假双向；host 规格校验无约束。
 * LAB-07 边界：纯模块不写盘、不联网、不 spawn、不依赖 Electron。
 */

const fs = require("fs");
const path = require("path");
const mod = require("../hosts/shared/local_agent_bot");
const probe = require("../hosts/shared/local_agents_probe");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

/* LAB-01 枚举对齐 */
check(
  JSON.stringify(mod.ENGINE_IDS) === JSON.stringify(probe.ENGINES.map((e) => e.id)),
  "LAB-01 ENGINE_IDS 与探测模块 ENGINES 对齐",
  mod.ENGINE_IDS,
);
check(JSON.stringify(mod.PERMISSION_IDS) === JSON.stringify(["plan", "workspace", "ask"]), "LAB-01 权限枚举 plan/workspace/ask", mod.PERMISSION_IDS);
check(JSON.stringify(mod.MODEL_SOURCE_IDS) === JSON.stringify(["project", "follow", "model"]), "LAB-01 模型来源枚举 project/follow/model", mod.MODEL_SOURCE_IDS);
check(mod.DEFAULT_PERMISSION === "workspace", "LAB-01 默认权限为 workspace");
check(mod.DEFAULT_MODEL_SOURCE === "project", "LAB-01 默认模型来源为 project");

/* LAB-02 host 记录 */
const hostBot = { id: "b-1", name: "主理人", job: "写稿", prompt: "岗位职责", group: "默认", tags: [] };
const hostSpec = mod.botSpec(hostBot);
check(hostSpec.kind === mod.KIND_HOST, "LAB-02 旧记录 → kind=host");
check(hostSpec.engine === "" && hostSpec.cwd === "" && hostSpec.model === "", "LAB-02 host 记录 engine/cwd/model 为空");
check(hostSpec.permission === "workspace" && hostSpec.modelSource === "project", "LAB-02 host 记录回落默认权限/来源");
check(mod.isLocalAgentBot(hostBot) === false, "LAB-02 isLocalAgentBot(host) = false");
const hostValid = mod.validateLocalAgentBot(hostSpec);
check(hostValid.ok === true && hostValid.errors.length === 0, "LAB-02 host 规格校验通过");

/* LAB-03 最小外援记录 */
const minBot = { kind: "local_agent", engine: "pi" };
const minSpec = mod.botSpec(minBot);
check(minSpec.kind === mod.KIND_LOCAL_AGENT && minSpec.engine === "pi", "LAB-03 最小外援记录 kind/engine 就位");
check(minSpec.permission === "workspace" && minSpec.modelSource === "project", "LAB-03 回落默认权限 workspace / 来源 project");
check(minSpec.cwd === "" && minSpec.model === "", "LAB-03 未填 cwd/model 为空");
const minValid = mod.validateLocalAgentBot(minSpec);
check(minValid.ok === true && minValid.errors.length === 0, "LAB-03 最小外援记录校验通过", JSON.stringify(minValid.errors));
check(mod.isLocalAgentBot(minBot) === true, "LAB-03 isLocalAgentBot(local_agent) = true");

/* LAB-04 白名单归一 + 非法枚举回落 + 非法 engine 不静默改写 */
const dirtyBot = {
  kind: "local_agent",
  engine: "UNKNOWN-X",
  permission: "sudo",
  modelSource: "xyz",
  cwd: "  /tmp/repowork  ",
  model: "gpt-x",
  extra: "不该进规格",
};
const dirtySpec = mod.botSpec(dirtyBot);
check(dirtySpec.permission === "workspace" && dirtySpec.modelSource === "project", "LAB-04 非法权限/来源回落默认值", JSON.stringify(dirtySpec));
check(dirtySpec.engine === "unknown-x", "LAB-04 非法 engine 保留小写原样、不被静默换成默认引擎", dirtySpec.engine);
check(dirtySpec.cwd === "/tmp/repowork", "LAB-04 cwd 去首尾空白", dirtySpec.cwd);
check(dirtySpec.model === "", "LAB-04 非 model 来源清空 model", dirtySpec.model);
check(!Object.prototype.hasOwnProperty.call(dirtySpec, "extra"), "LAB-04 多余字段不进规格");
const dirtyValid = mod.validateLocalAgentBot(dirtySpec);
check(dirtyValid.ok === false, "LAB-04 非法 engine 校验不通过");
check(dirtyValid.errors.some((e) => e.includes("engine")), "LAB-04 校验错误指向 engine", JSON.stringify(dirtyValid.errors));

/* LAB-05 模型来源三档 */
const modelBot = { kind: "local_agent", engine: "codex", modelSource: "model", model: "gpt-5-codex" };
const modelSpec = mod.botSpec(modelBot);
check(modelSpec.model === "gpt-5-codex", "LAB-05 model 来源保留指定模型名", modelSpec.model);
check(mod.validateLocalAgentBot(modelSpec).ok === true, "LAB-05 指定模型记录校验通过");

const modelMissing = mod.botSpec({ kind: "local_agent", engine: "codex", modelSource: "model" });
const mmValid = mod.validateLocalAgentBot(modelMissing);
check(mmValid.ok === false && mmValid.errors.some((e) => e.includes("model")), "LAB-05 model 来源缺 model → 报错", JSON.stringify(mmValid.errors));

for (const src of ["project", "follow"]) {
  const s = mod.botSpec({ kind: "local_agent", engine: "claude", modelSource: src, model: "should-drop" });
  check(s.model === "", `LAB-05 ${src} 来源清空 model`);
}

/* LAB-06 判定边界：空输入 / 非对象 */
check(mod.isLocalAgentBot(null) === false, "LAB-06 null 记录 → 非外援");
check(mod.isLocalAgentBot(undefined) === false, "LAB-06 undefined 记录 → 非外援");
check(mod.validateLocalAgentBot(null).ok === false, "LAB-06 空规格校验不通过");

/* LAB-07 边界：纯模块不写盘 / 不联网 / 不 spawn / 不依赖 Electron */
const sharedSrc = read("hosts/shared/local_agent_bot.js");
check(!/writeFile|readFileSync|readdirSync|fetch\(|https?\.request|spawnSync|execSync|require\(["']electron/.test(sharedSrc),
  "LAB-07 纯模块不写盘、不联网、不 spawn、不依赖 Electron", sharedSrc.slice(0, 160));
check(sharedSrc.includes('require("./local_agents_probe")'), "LAB-07 仅依赖探测共享模块");

/* LAB-08 群里就地提档（第 335 轮）：只改这一个成员的 permission，别的规格一个不动 */
{
  const os = require("os");
  const fs = require("fs");
  const path = require("path");
  const store = require("../hosts/shared/local_agent/bot_store");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-lab08-"));
  const dataRoot = path.join(tmp, "data");
  fs.mkdirSync(path.join(dataRoot, "desktop"), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, "desktop", "bots.json"), JSON.stringify({ bots: [
    { id: "host-1", name: "内置助手", job: "协作" },
  ] }, null, 2));
  const made = store.createLocalAgentBot({
    dataRoot, name: "Claude 群里", job: "改代码", description: "公认", engine: "claude",
    cwd: tmp, permission: "plan", modelSource: "follow",
  });
  const botId = made.bot.id;
  const before = JSON.parse(fs.readFileSync(path.join(dataRoot, "desktop", "bots.json"), "utf8"));
  const beforeRow = before.bots.find((b) => b.id === botId);

  const up = store.updateLocalAgentPermission({ dataRoot, botId, permission: "workspace" });
  const after = JSON.parse(fs.readFileSync(path.join(dataRoot, "desktop", "bots.json"), "utf8"));
  const afterRow = after.bots.find((b) => b.id === botId);
  check(up.ok === true && up.before === "plan" && up.after === "workspace", "LAB-08 提档成功并回传前后档位", JSON.stringify({ b: up.before, a: up.after }));
  check(afterRow.permission === "workspace", "LAB-08 落盘后档位真的是 workspace", afterRow.permission);
  check(
    afterRow.cwd === beforeRow.cwd && afterRow.engine === beforeRow.engine &&
    afterRow.name === beforeRow.name && afterRow.modelSource === beforeRow.modelSource &&
    afterRow.job === beforeRow.job && afterRow.description === beforeRow.description,
    "LAB-08 只动档位：cwd/engine/名字/模型来源/职责一个都没变",
    JSON.stringify({ c: afterRow.cwd === beforeRow.cwd, e: afterRow.engine === beforeRow.engine, n: afterRow.name === beforeRow.name })
  );
  check(after.bots.length === before.bots.length && after.bots[0].name === "内置助手", "LAB-08 内置 Bot 与成员数量不受影响", after.bots.length);

  const same = store.updateLocalAgentPermission({ dataRoot, botId, permission: "workspace" });
  check(same.ok === true && same.mode === "local_agent_permission_unchanged", "LAB-08 已经是这一档就不重复写", same.mode);
  const badPerm = store.updateLocalAgentPermission({ dataRoot, botId, permission: "root" });
  check(badPerm.ok === false && badPerm.error === "invalid_permission", "LAB-08 非白名单档位拒绝", badPerm.error);
  const noBot = store.updateLocalAgentPermission({ dataRoot, botId: "bot-nope", permission: "workspace" });
  check(noBot.ok === false && noBot.error === "bot_not_found", "LAB-08 不存在的 Bot 拒绝", noBot.error);
  const hostBot = store.updateLocalAgentPermission({ dataRoot, botId: "host-1", permission: "workspace" });
  check(hostBot.ok === false && hostBot.error === "not_local_agent", "LAB-08 内置 Bot 没有可调档位", hostBot.error);
  const noRoot = store.updateLocalAgentPermission({ dataRoot: "", botId, permission: "workspace" });
  check(noRoot.ok === false && noRoot.error === "missing_data_root", "LAB-08 缺数据目录拒绝", noRoot.error);
  const after2 = JSON.parse(fs.readFileSync(path.join(dataRoot, "desktop", "bots.json"), "utf8"));
  check(after2.bots.find((b) => b.id === botId).permission === "workspace", "LAB-08 被拒的调用一个字段都没写坏", after2.bots.find((b) => b.id === botId).permission);
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nprove_local_agent_bot: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
