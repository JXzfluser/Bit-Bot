"use strict";

/**
 * Gate: Layered Agent Memory v0。
 *
 * 证明：
 *   1. 三层分开存，不再是一个 key/value 口袋；
 *   2. 每条带来源与置信度，注入 prompt 时能看见出处；
 *   3. 低置信度不进 prompt，重复事实是“强化”不是复制；
 *   4. 遗忘有审计，不静默消失；
 *   5. A/B 物理隔离，密钥脱敏。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const mem = require(path.resolve(__dirname, "../hosts/shared/agent_memory"));

let pass = 0;
let fail = 0;
const ok = (n) => { pass += 1; console.log("ok", n); };
const bad = (n, d) => { fail += 1; console.error("FAIL", n, d || ""); };
const check = (c, n, d) => (c ? ok(n) : bad(n, d));

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-mem-"));
  const bot = "bot-mem";

  const empty = mem.listMemory(root, bot);
  check(empty.ok && empty.total === 0, "M1 empty memory", JSON.stringify(empty));

  check(mem.addMemory(root, bot, { layer: "nope", text: "x" }).error === "unknown_layer", "M2 unknown layer rejected");
  check(mem.addMemory(root, bot, { layer: "semantic", text: "  " }).error === "text_required", "M3 empty text rejected");

  const sem = mem.addMemory(root, bot, { layer: "semantic", text: "用户要求所有交付默认中文", source: "user", confidence: 0.9 });
  check(sem.ok && sem.memory.source === "user" && sem.memory.confidence === 0.9, "M4 semantic fact added", JSON.stringify(sem));
  const proc = mem.addMemory(root, bot, { layer: "procedural", text: "交付前先跑 moon test", source: "review", confidence: 0.7 });
  check(proc.ok, "M5 procedural rule added", JSON.stringify(proc));
  const epi = mem.addMemory(root, bot, { layer: "episodic", text: "11 月 30 日修好了 DAG 脱敏", source: "tool", confidence: 0.6, room_id: "r1", task_sig: "r1|m1" });
  check(epi.ok && epi.memory.room_id === "r1", "M6 episodic event added with provenance", JSON.stringify(epi));

  const clamp = mem.addMemory(root, bot, { layer: "semantic", text: "这条置信度越界", confidence: 1.9 });
  check(clamp.memory.confidence === 1, "M7 confidence clamped", JSON.stringify(clamp.memory));

  const again = mem.addMemory(root, bot, { layer: "semantic", text: "用户要求所有交付默认中文", source: "user", confidence: 0.95 });
  check(again.reinforced === true && again.memory.seen_count === 2, "M8 duplicate reinforces instead of copy", JSON.stringify(again.memory));

  const listed = mem.listMemory(root, bot);
  check(listed.total === 4 && listed.layers.semantic.length === 2 && listed.layers.procedural.length === 1, "M9 layers are separate", JSON.stringify(listed.total));

  const summary = mem.summarizeMemory(root, bot);
  check(summary.ok && summary.layers.semantic.total === 2, "M10 summary per layer", JSON.stringify(summary));
  check(summary.layers.episodic.by_source.tool === 1, "M11 summary keeps source counts", JSON.stringify(summary.layers.episodic.by_source));

  const longText = "长".repeat(600);
  const long = mem.addMemory(root, bot, { layer: "episodic", text: longText });
  check(long.ok && long.memory.text.length === 500, "M12 long text truncated to 500", String(long.memory.text.length));

  mem.addMemory(root, bot, { layer: "semantic", text: "这条不该进提示词", confidence: 0.1 });
  const block = mem.buildMemoryBlock(root, bot);
  check(block.includes("[semantic · 0.95 · user]"), "M13 prompt keeps layer/source/confidence", block);
  check(block.includes("[procedural · 0.70 · review]"), "M14 procedural included", block);
  check(!block.includes("这条不该进提示词"), "M15 low confidence excluded", block);

  process.env.BITBOT_MEM_TEST_SECRET = "sk-mem-live-secret";
  const secret = mem.addMemory(root, bot, { layer: "episodic", text: "用户把 api_key=sk-mem-live-secret 贴进来了" });
  delete process.env.BITBOT_MEM_TEST_SECRET;
  check(secret.ok && !JSON.stringify(secret.memory).includes("sk-mem-live-secret"), "M16 memory secret scrubbed", JSON.stringify(secret.memory));
  check(!mem.buildMemoryBlock(root, bot).includes("sk-mem-live-secret"), "M17 prompt secret scrubbed");

  const forgotten = mem.forgetMemory(root, bot, sem.memory.id);
  check(forgotten.ok && mem.listMemory(root, bot).total === 6, "M18 forget removes entry", JSON.stringify(forgotten));
  check(mem.forgetMemory(root, bot, "no-such").error === "memory_not_found", "M19 forgetting unknown id fails");
  const events = fs.readFileSync(path.join(root, "agents", bot, "memory_events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  check(events.some((e) => e.kind === "memory.forgotten" && e.memory_id === sem.memory.id), "M20 forget is audited", JSON.stringify(events.map((e) => e.kind)));

  const cleared = mem.clearLayer(root, bot, "semantic");
  check(cleared.ok && cleared.cleared >= 1 && mem.listMemory(root, bot).layers.semantic.length === 0, "M21 clear layer", JSON.stringify(cleared));
  check(mem.clearLayer(root, bot, "nope").error === "unknown_layer", "M22 clear unknown layer rejected");

  const other = mem.addMemory(root, "bot-other", { layer: "semantic", text: "另一个 Bot 的事实" });
  check(other.ok && mem.listMemory(root, bot).total === 4 && mem.listMemory(root, "bot-other").total === 1, "M23 A/B isolation", JSON.stringify(mem.summarizeMemory(root, bot)));

  const reread = mem.listMemory(root, bot);
  check(reread.layers.episodic.length === 3 && reread.layers.procedural.length === 1, "M24 persists across calls", JSON.stringify(reread.total));

  console.log("prove_agent_memory pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main();
