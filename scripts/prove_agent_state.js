"use strict";

/**
 * Gate: AgentState v0.
 *
 * 证明五件事：
 *   1. 每个 Bot 一份 state.json，A/B 物理隔离；
 *   2. 写入后重新读取仍在（重启不丢）；
 *   3. working → error/idle 会清掉 current，不挂脏状态；
 *   4. inbox 有上限、同 id 去重、可认领、密钥脱敏；
 *   5. listStates 能给出团队当前态。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { readUiSource } = require("./lib_ui_source");

const ROOT = path.resolve(__dirname, "..");
const state = require(path.join(ROOT, "hosts/shared/agent_state"));

const SECRET = "sk-live-state-0123456789";
process.env.BITBOT_STATE_API_KEY = SECRET;

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-state-"));
  const dataRoot = path.join(root, "data");

  const a = state.setStatus(dataRoot, "bot-a", {
    status: "working",
    profile: { name: "小 A", role: "writer", job: "写作" },
    workspace_id: "ws-a",
    role_contract: "写作者：只写公众号长文，不替评审下结论",
    model: { provider: "stub", name: "stub-model" },
    goals: [{ id: "g1", text: "把第 3 版改到能发", state: "open" }],
    routines: [{ id: "r1", cron: "0 8 * * *", prompt: "每天 8 点检查选题", enabled: true }],
    permissions: { tools: ["Read", "write_artifact"], allowed_rooms: ["room-1"], can_write: true },
    station: { workspace_id: "ws-a", root: "/tmp/ws-a", mode: "rw" },
    current: { room_id: "room-1", task_sig: "room-1|m1", since: "2026-11-30T00:00:00Z" },
  });
  check(a.ok, "S1 写入 bot-a working");
  const loadedA = state.loadState(dataRoot, "bot-a");
  check(loadedA.status === "working" && loadedA.profile.name === "小 A", "S2 重新读取仍在（重启不丢）");
  check(loadedA.workspace_id === "ws-a", "S3 workspace 绑定保留");
  check(loadedA.current && loadedA.current.task_sig === "room-1|m1", "S4 current 指向当前任务");
  check(loadedA.role_contract.includes("写作者"), "S4a role contract 可持久化");
  check(loadedA.model.name === "stub-model", "S4b model 可持久化");
  check(loadedA.goals.length === 1 && loadedA.goals[0].text.includes("第 3 版"), "S4c goals 可持久化");
  check(loadedA.routines.length === 1 && loadedA.routines[0].cron === "0 8 * * *", "S4d routines 可持久化");
  check(loadedA.permissions.can_write === true && loadedA.permissions.tools.includes("write_artifact"), "S4e permissions 可持久化");
  check(loadedA.station.workspace_id === "ws-a" && loadedA.station.mode === "rw", "S4f station 绑定可持久化");

  const b = state.loadState(dataRoot, "bot-b");
  check(b.status === "idle" && b.profile.name === "", "S5 bot-b 是独立空状态（A/B 隔离）");
  check(state.statePath(dataRoot, "bot-a") !== state.statePath(dataRoot, "bot-b"), "S6 两份 state.json 路径不同");

  state.setStatus(dataRoot, "bot-a", { status: "error", last_error: "provider_timeout" });
  const errored = state.loadState(dataRoot, "bot-a");
  check(errored.status === "error" && errored.last_error === "provider_timeout", "S7 错误状态保留");
  check(errored.current === null, "S8 非 working 清掉 current，不挂脏任务");

  const inbox = state.pushInbox(dataRoot, "bot-a", {
    id: "in-1",
    from: "user",
    room_id: "room-1",
    text: "把这件事做完",
  });
  check(inbox.ok && inbox.item.state === "unread", "S9 inbox 默认 unread");
  state.pushInbox(dataRoot, "bot-a", { id: "in-2", text: "第二件事" });
  const dup = state.pushInbox(dataRoot, "bot-a", { id: "in-1", text: "改过的一件事" });
  const withInbox = state.loadState(dataRoot, "bot-a");
  check(withInbox.inbox.length === 2, "S10 同 id 去重，不重复加", withInbox.inbox.length);
  check(dup.item.text === "改过的一件事", "S11 同 id 更新内容");

  const claimed = state.claimInbox(dataRoot, "bot-a", "in-1");
  check(claimed.ok && claimed.item.state === "claimed", "S12 inbox 可被认领");

  state.pushInbox(dataRoot, "bot-a", {
    id: "in-secret",
    text: "token 是 " + SECRET + " 别外传",
  });
  const raw = fs.readFileSync(state.statePath(dataRoot, "bot-a"), "utf8");
  check(!raw.includes(SECRET), "S13 state.json 里没有原样密钥");
  check(raw.includes("[redacted]"), "S14 密钥被替换成占位符");

  state.setStatus(dataRoot, "bot-a", {
    goals: [{ id: "g2", text: "密钥是 " + SECRET }],
    routines: [{ id: "r2", prompt: "token " + SECRET }],
  });
  const raw2 = fs.readFileSync(state.statePath(dataRoot, "bot-a"), "utf8");
  check(!raw2.includes(SECRET), "S14a goals/routines 也脱敏");

  for (let i = 0; i < 120; i += 1) state.pushInbox(dataRoot, "bot-a", { id: "bulk-" + i, text: "t" });
  const capped = state.loadState(dataRoot, "bot-a");
  check(capped.inbox.length === 100, "S15 inbox 有上限，不会无限长", capped.inbox.length);

  const list = state.listStates(dataRoot);
  check(list.length === 1 && list[0].bot_id === "bot-a", "S16 listStates 只列真实 Bot 状态", JSON.stringify(list.map((x) => x.bot_id)));
  const summary = state.summarizeStates(list);
  check(summary.total === 1 && summary.by_status.error === 1, "S17 团队当前态汇总", JSON.stringify(summary));
  check(summary.unread >= 0, "S18 unread 计数存在");

  // S19-S21：状态不是只躺在 data/agents 里；Bot 详情面板要真的把它读出来。
  const idx = /* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，断言读 index.html + 外置词典。 */
readUiSource(process.cwd());
  check(idx.includes('window.bitbot.agents.state({ bot_id: botRailId })'), "S19 Bot rail reads agent state");
  check(idx.includes('brAgentStatus') && idx.includes('brAgentStation') && idx.includes('brAgentInbox'), "S20 Bot rail renders state/inbox/station rows");
  check((idx.match(/brStatusWaiting:/g) || []).length === 3, "S21 status labels exist in all 3 locales");
  check(idx.includes('brAgentLastAction') && idx.includes('window.bitbot.activity.list({ bot_id: botRailId'), "S22 Bot rail shows latest action");
  check(idx.includes('id="br-memory"') && idx.includes('window.bitbot.memory.list({ bot_id: botRailId })'), "S23 Bot rail shows layered memory");
  check(idx.includes('br-notify-row') && idx.includes('br-notify-copy'), "S24 long notification copy is not squeezed by the value column");
  check(idx.includes('br-row-wide') && idx.includes('classList.add("br-row-wide")'), "S25 long stat values drop to their own line");
  check(idx.includes('brMemoryLayerLabel(e.layer)') && idx.includes('brMemorySourceLabel(e.source)'), "S26 memory rows speak Chinese, not internal layer/source codes");
  const langFn = idx.slice(idx.indexOf('function wavegLangApply'), idx.indexOf('function wavegLangApply') + 6000);
  check(langFn.includes('refreshBotRail') && langFn.includes('refreshActivity'), "S27 switching language redraws rail and action ledger, no half-translated screen");
  check(idx.includes('actionKindLabel(a.kind)') && idx.includes('actionKindLabel(act.kind)'), "S28 audit surfaces say what happened, not raw event ids");
  check(idx.includes('workspaceModeLabel(st.station.mode)'), "S29 station mode reads as 可写/只读, not rw/ro");

  console.log("prove_agent_state pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main();
