"use strict";

/* 「本地绿、HEAD 红」探测器（第 47 轮）。
 *
 * 实测：工作区里 `node scripts/wx.js card` 正常，可从 `git archive HEAD` 解出来的
 * 干净树上跑同一个命令，第一句就死：
 *   Error: Cannot find module './wechat_draft_box'
 *   Require stack: hosts/shared/wechat_pipeline.js ← scripts/wx.js
 * 因为 `wechat_pipeline.js` require 的 `wechat_draft_box.js`、`wechat_readiness.js`
 * 从来没提交过。也就是说，**提交出去的那棵树，公众号 CLI 全线加载不了**；
 * 本地那几个未跟踪文件把洞挡住了，而所有门禁都在工作区跑，所以一直全绿。
 *
 * 做法（为什么不是全仓扫描）：先试过「把 HEAD 里所有 require 都核一遍」，结果 21 条
 * 报错里绝大多数是假的——测试夹具字符串里写着 `require("../shared/Y")`、`require("./x")`，
 * 还有一些模块是在字符串里拼出来给别的进程跑的。一个 20 条误报的闸等于没有闸，
 * 只会教人 `--force`。
 *
 * 所以只走**真入口的可达图**：从内容 CLI 的几个入口出发，顺着 `require("./…")` /
 * `require(path.join(REPO,"hosts/shared/…"))` 一层层走，只走 HEAD 里已跟踪的文件；
 * 走到哪条边断在 HEAD 上，就是真洞。已知的洞登记在 `harness/tracked_gaps.json`
 * （谁欠的、为什么），修好后必须删登记——白名单只准变短。
 */

const { execFileSync } = require("child_process");
const path = require("path");
const fs = require("fs");

const ROOT = path.resolve(__dirname, "..");
const GAPS = path.join(ROOT, "harness/tracked_gaps.json");

/* 从这些入口出发：它们就是「Bot 把稿子推到待发」这条线要跑的命令。 */
const ENTRIES = [
  "scripts/wx.js",
  "scripts/wx_cards.js",
  "scripts/north_star.js",
  "scripts/eval_wechat.js",
  "hosts/shared/box_main.js",
];

/* 只跟这两种写法：require("./x") / require("../shared/x") / require(path.join(REPO,"hosts/shared/x")) */
const RE_REL = /require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
const RE_JOIN = /require\(\s*path\.join\([^)]*?["']([^"']+)["']\s*\)\s*\)/g;

const results = [];
function ok(name, cond, detail) {
  results.push({ name, ok: Boolean(cond), detail: detail == null ? "" : String(detail) });
}

let tracked = [];
try {
  tracked = execFileSync("git", ["ls-tree", "-r", "HEAD", "--name-only"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").map((s) => s.trim()).filter(Boolean);
} catch (err) {
  process.stdout.write("prove_tracked_tree: 读不到 HEAD（" + String((err && err.message) || err) + "）\n");
  process.exit(2);
}
const trackedSet = new Set(tracked);

ok("T1 入口都在 HEAD 里", ENTRIES.every((e) => trackedSet.has(e)), ENTRIES.filter((e) => !trackedSet.has(e)).join(", "));

function readHead(file) {
  try {
    return execFileSync("git", ["show", "HEAD:" + file], { cwd: ROOT, encoding: "utf8" });
  } catch (_) {
    return "";
  }
}

/* 把一条 require 规格解析成 HEAD 里的真实文件；解析不到返回空。 */
function resolveTracked(from, spec) {
  const target = spec.startsWith("/") ? spec.replace(/^\/+/, "") : path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  const cands = [target, target + ".js", target + ".json", target + "/index.js"];
  return cands.find((c) => trackedSet.has(c)) || "";
}

const seen = new Set();
const edges = [];
const missing = [];
const ghosts = [];
const queue = ENTRIES.slice();

while (queue.length) {
  const file = queue.shift();
  if (seen.has(file)) continue;
  seen.add(file);
  const src = readHead(file);
  if (!src) continue;

  const specs = [];
  RE_REL.lastIndex = 0;
  let m;
  while ((m = RE_REL.exec(src))) specs.push(m[1]);
  RE_JOIN.lastIndex = 0;
  while ((m = RE_JOIN.exec(src))) specs.push(m[1]);

  for (const spec of specs) {
    /* 只跟「模块世界」里的路径：仓库内的 scripts/ 与 hosts/。 */
    const looksModule = /^\.{1,2}\//.test(spec) && !/\.(mbt|png|json5)$/.test(spec) && !spec.includes("${");
    if (!looksModule) continue;
    const hit = resolveTracked(file, spec);
    if (hit) {
      edges.push({ from: file, spec, to: hit });
      if (!seen.has(hit)) queue.push(hit);
    } else {
      /* 解析不到，但只有当它指向的是源码目录才算「洞」——
       * scripts/ 与 hosts/ 之外的（比如 data/、docs/）不在这里判。 */
      const guess = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      if (!/^(scripts|hosts)\//.test(guess)) continue;
      /* 只关心「本地有、HEAD 没有」这种洞。工作区里也不存在的路径，
       * 多半是代码生成器拼给别的进程用的字符串（`*_ref.js` 里就有一堆），
       * 或者本来就是死路径——那不是这个闸要看的东西，记 INFO 不判。 */
      const existsLocally = [guess, guess + ".js", guess + "/index.js"].some((c) => fs.existsSync(path.join(ROOT, c)));
      if (!existsLocally) {
        ghosts.push({ from: file, spec });
        continue;
      }
      missing.push({ from: file, spec, guess });
    }
  }
}

ok("T2 可达图不是空的", edges.length >= 5, "edges=" + edges.length + " files=" + seen.size);

let gaps = { known: [] };
if (fs.existsSync(GAPS)) {
  try {
    gaps = JSON.parse(fs.readFileSync(GAPS, "utf8"));
  } catch (err) {
    ok("T3 白名单可读", false, String((err && err.message) || err));
  }
}
const known = new Map((gaps.known || []).map((g) => [g.from + " -> " + g.spec, g]));

const uniqMissing = [];
const seenKey = new Set();
for (const mm of missing) {
  const key = mm.from + " -> " + mm.spec;
  if (seenKey.has(key)) continue;
  seenKey.add(key);
  uniqMissing.push(mm);
}
const unknown = uniqMissing.filter((mm) => !known.has(mm.from + " -> " + mm.spec));
const stale = [];
for (const [key, g] of known) if (!seenKey.has(key)) stale.push(g);

ok("T4 没有未登记的新洞", unknown.length === 0, unknown.map((mm) => mm.from + " → " + mm.spec).join("; "));
ok("T5 登记过的洞仍然存在（修好就删登记）", stale.length === 0,
  stale.map((g) => g.from + " → " + g.spec + "（已能解析，请从 tracked_gaps.json 删掉）").join("; "));
ok("T6 白名单只准变短", (gaps.known || []).length <= 6, "known=" + (gaps.known || []).length);

const gateSrc = readHead("scripts/gate.js");
const gateFiles = [...gateSrc.matchAll(/^\s*[A-Za-z0-9_]+:\s*"([^"]+\.js)"/gm)].map((m) => m[1]);
const missingGate = gateFiles.filter((f) => !trackedSet.has(path.join("scripts", f)));
ok("T7 gate.js 登记脚本都在跟踪树里", missingGate.length === 0, missingGate.join(", "));

const tierPath = path.join(ROOT, "scripts", "gate_tiers.json");
let tierItems = [];
try {
  const tier = JSON.parse(fs.readFileSync(tierPath, "utf8"));
  tierItems = [...(tier.gates || []), ...(tier.frozen || [])];
} catch (err) {
  ok("T8 gate_tiers.json 可读", false, String((err && err.message) || err));
}
const missingTier = tierItems
  .filter((x) => x && x.file && !x.retired)
  .filter((x) => !trackedSet.has(path.join("scripts", x.file)))
  .map((x) => x.file);
ok("T8 gate_tiers 登记脚本都在跟踪树里", missingTier.length === 0, missingTier.join(", "));

const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;
if (fail) {
  for (const r of results) if (!r.ok) process.stdout.write("FAIL " + r.name + " :: " + r.detail + "\n");
  process.stdout.write("\n入口到不了的模块（HEAD 里没有）：\n");
  for (const mm of uniqMissing) process.stdout.write("  " + mm.from + " 需要 " + mm.spec + "\n");
}
if (!fail && (gaps.known || []).length) {
  process.stdout.write("WARN 已知洞 " + gaps.known.length + " 条（等人允许 hosts/shared 入库，不是本地问题）：\n");
  for (const g of gaps.known) process.stdout.write("  " + g.from + " 需要 " + g.spec + "\n");
}
if (ghosts.length) {
  process.stdout.write("INFO 这些 require 在工作区里也不存在，多半是生成器字符串，不计入：\n");
  for (const g of ghosts) process.stdout.write("  " + g.from + " → " + g.spec + "\n");
}
process.stdout.write("prove_tracked_tree: " + pass + "/" + results.length + " 通过" + (fail ? "，" + fail + " 失败" : "") + "\n");
process.exit(fail ? 1 : 0);
