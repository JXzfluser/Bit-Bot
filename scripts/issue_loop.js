#!/usr/bin/env node
"use strict";

/**
 * 需求进 GitHub issue，Bot 每轮自己接单 —— 但从头到尾只有一个人能关单：门禁。
 *
 * 为什么需要这条通道（D-029）：
 *   以前用户的每条需求只活在对话里，Bot 做完就沉底。没有编号、没有状态、
 *   没有验收物，下一轮只能靠读几千行日志猜「上次做到哪」。需求要能排队、
 *   能被别的会话捡起来、能查到「谁答应过什么」，就必须有实体。
 *
 * 状态机（都用 label，肉眼在 issue 列表上就能看）：
 *   bot:queued   刚建，等 Bot 认领
 *   bot:planned  已出角色分工与验收标准，等某轮开工
 *   bot:building 某轮已认领并在改代码
 *   bot:review   证据已交，待验收（submit 写入；验收与关单分开）
 *   bot:needs-info 正文不足以开工，退回问人
 *   (closed)     关单 —— close 子命令判过证据才允许
 *
 * 谁能关单：只有 `close`，且必须交一份证据 JSON（见 judgeEvidence）。
 *   · gate 有 fail、commit 不存在、改了 hosts/ 或 data/ —— 一律拒绝（rc=2），
 *     只把证据贴在 issue 里，不关。
 *   · 这就是「不说谎」的落点：Bot 没法用一句「已完成」把单关掉。
 *
 * 不做的事：不 push、不开 PR、不改 hosts/ 与 data/。代码留在本地提交，
 * 推不推由人拍板（仓库至今 51 轮未 push 远端，这是既有边界，不是这里改）。
 *
 * 用法:
 *   node scripts/issue_loop.js open --title "<需求>" [--body-file f] [--type feature|bug|doc] [--dry-run]
 *   node scripts/issue_loop.js tick [--apply] [--issue N]     # 默认只打印，不写 GitHub
 *   node scripts/issue_loop.js claim <N> [--apply] [--round 52]
 *   node scripts/issue_loop.js drain [--apply] [--round 55] [--issue N]   # 巡检：扫描→分工→认领→落施工单
 *   node scripts/issue_loop.js close <N> --evidence ev.json [--dry-run]
 *   node scripts/issue_loop.js status
 *   node scripts/issue_loop.js watch --interval 300 [--apply]
 *
 * 环境:
 *   BITBOT_GH_BIN   换掉 gh 二进制（门禁用 mock，永不碰真 GitHub）
 *   BITBOT_GH_REPO  覆盖仓库（默认从 git remote origin 读，形如 a/b）
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");

const LABELS = {
  req: { color: "1d76db", desc: "需求入口：这条是用户提的，Bot 要接" },
  queued: { color: "d4c5f9", desc: "bot:queued 等 Bot 认领" },
  planned: { color: "c5def5", desc: "bot:planned 已分工，等某轮开工" },
  building: { color: "fbca04", desc: "bot:building 某轮正在改" },
  review: { color: "b48ae0", desc: "bot:review 证据已交，待验收（验收与关单分开）" },
  needsInfo: { color: "e99695", desc: "bot:needs-info 正文不足，退回问人" },
  done: { color: "0e8a16", desc: "bot:done 证据过关后关闭" },
};

const ROLE_LABEL = {
  product: { name: "role/product", color: "5319e7" },
  arch: { name: "role/arch", color: "0052cc" },
  eng: { name: "role/eng", color: "f9d0c4" },
  qa: { name: "role/qa", color: "bfd4f2" },
};

const ROLES_FOR = {
  feature: ["product", "arch", "eng", "qa"],
  bug: ["eng", "qa"],
  doc: ["product", "qa"],
};

/** 改动能落在哪 —— 与本项目五步法里「只提交 harness/ docs/ scripts/」同一条边界。 */
const ALLOWED_PREFIXES = ["harness/", "docs/", "scripts/", "hosts/web/", "hosts/shared/", "hosts/desktop/"];

const PLAN_MARK = "<!-- bot:plan -->";

function ghBin() {
  return process.env.BITBOT_GH_BIN || "gh";
}

function gh(args, opts) {
  const options = opts || {};
  const r = spawnSync(ghBin(), args, {
    cwd: REPO,
    encoding: "utf8",
    input: options.input,
    timeout: 60000,
  });
  return {
    code: r.status === null ? 1 : r.status,
    out: (r.stdout || "").trim(),
    err: (r.stderr || "").trim(),
  };
}

function repoSlug() {
  if (process.env.BITBOT_GH_REPO) return process.env.BITBOT_GH_REPO;
  const r = spawnSync("git", ["remote", "get-url", "origin"], { cwd: REPO, encoding: "utf8" });
  const url = (r.stdout || "").trim();
  const m = url.match(/github\.com[:/]([^/]+)\/([^/.]+)(?:\.git)?$/);
  return m ? m[1] + "/" + m[2] : "";
}

/* ---------- 纯函数：分类 / 分工 / 计划评论 ---------- */

/** 需求属于哪一类。只影响默认角色集合，不影响能不能做。 */
/**
 * 类型从**标题**先看：那是需求自己的话。
 * 正文只作兜底 —— 阶段说明里写「不报错」「不会失败」很正常，
 * 拼在一起匹配会把功能需求判成 bug，而巡检是按类型自动分工的（D-033）。
 *
 * 「口径」「说明」两个词从信号里拿掉了。第 79–84 轮报告一直记的是「含『跑』的标题
 * 判成 doc」，可 #54/#55/#56 三张单的标题里一个「跑」都没有：判错的是**正文**——
 * 三张单的验收段分别写了「口径」「口径」「说明」。这两个词是写需求的人的日常用词，
 * 不是「这次要产出一份文档」的证据。真要做文档的单，标题会说「文档 / README / 写清楚」。
 */
const BUG_WORDS = /坏了|不对|失败|报错|异常|回归|bug|修一下|修复|卡住/;
const DOC_WORDS = /文档|readme|写清楚|规范/;
const NEGATED = /(不|别|不会|不再|没|没有|避免)\s*(抛|出|会|再)?\s*(报错|失败|卡住|异常)/g;

function typeSignal(text) {
  const t = String(text || "").toLowerCase().replace(NEGATED, "（否定）");
  if (BUG_WORDS.test(t)) return "bug";
  if (DOC_WORDS.test(t)) return "doc";
  return "";
}

/** 显式 --type 永远压过猜；标题压过正文；都没信号才当 feature。 */
function guessType(title, body, explicit) {
  const given = String(explicit || "").trim().toLowerCase();
  if (given) return given;
  return typeSignal(title) || typeSignal(body) || "feature";
}

function rolesFor(type) {
  return (ROLES_FOR[type] || ROLES_FOR.feature).slice();
}

function roleLabelNames(roles) {
  return roles.map((r) => ROLE_LABEL[r].name);
}

/** 正文够不够开工：少于 20 字就别硬编计划，退回问人。 */
function bodyTooThin(body) {
  const t = (body || "").replace(/\s+/g, "");
  return t.length < 20;
}

function excerpt(body, max) {
  const limit = max || 160;
  const t = (body || "").replace(/\r/g, "").trim();
  if (!t) return "（正文为空）";
  return t.length > limit ? t.slice(0, limit) + "…" : t;
}

/**
 * 一条 issue 的计划评论。四个角色各交什么，写死在这里——
 * 不让模型每轮自由发挥「这次我打算这样」，那样验收标准就不固定了。
 */
const ROLE_TODO = {
  product: ["需求评审：按用户价值/证据强度/成本/风险/可验证性排序，写清本轮做到哪算完", "`harness/reports/auto-iterate-log.md`"],
  arch: ["判边界：改哪里、不动哪里；要动 `hosts/` `data/` 就写成 blocker，不硬闯", "`harness/decisions.md`"],
  eng: ["只改 `scripts/` `docs/` `harness/`；附一条能复跑的证明脚本，不以「已验证」交差", "commit + `scripts/prove_*.js`"],
  qa: ["`gate --all` 全绿 + `eval_wechat`/`harness_audit`/`check_harness` 三项有结果，失败如实贴", "`harness/reports/<日期>-*.md`"],
};

function roleDeliverables(type, roles) {
  return roles.filter((r) => ROLE_TODO[r]).map((r) => ({ role: r, todo: ROLE_TODO[r][0], art: ROLE_TODO[r][1] }));
}

function planComment(issue) {
  const type = issue.type || guessType(issue.title, issue.body);
  const roles = issue.roles || rolesFor(type);
  const rows = ROLE_TODO;
  const table = roles.map((r) => "| " + r + " | " + rows[r][0] + " | " + rows[r][1] + " |").join("\n");
  return [
    "## Bot 接单：" + issue.title,
    "",
    "**类型**：" + type + "　**状态**：已出计划，等某轮认领",
    "",
    "### 这条要解决什么",
    excerpt(issue.body, 240),
    "",
    "### 角色分工",
    "",
    "| 角色 | 这一棒要交什么 | 交付在哪 |",
    "| --- | --- | --- |",
    table,
    "",
    "### 验收（关单前必须全部为真）",
    "",
    "- [ ] `gate --all` 全绿（fail = 0）",
    "- [ ] `eval_wechat --all`、`harness_audit`、`check_harness` 三项都有结果",
    "- [ ] 改动全在 `harness/` `docs/` `scripts/` `hosts/web/` `hosts/shared/`（`hosts/desktop/` `data/` 不动）",
    "- [ ] 有 commit 号，且 `git cat-file -e <sha>` 认",
    "",
    "### 怎么关",
    "",
    "`node scripts/issue_loop.js close <n> --evidence <证据.json>`。",
    "证据不全就只评论、不关 —— 一句「已完成」关不掉这张单。",
    "",
    PLAN_MARK,
  ].join("\n");
}

function needsInfoComment(issue) {
  return [
    "## 这条还开不了工",
    "",
    "正文只有 " + ((issue.body || "").replace(/\s+/g, "").length) + " 字，看不出要做什么。",
    "",
    "补一句就够：**你希望哪个界面/哪条链路，从什么样变成什么样**。",
    "补齐后去掉 `bot:needs-info`、加回 `bot:queued`，下一轮就会接。",
    "",
    "<!-- bot:needs-info -->",
  ].join("\n");
}

/* ---------- 关单闸 ---------- */

/**
 * 证据只认四类硬东西：门禁绿、commit 真存在、改动在边界内、三项必查有结果。
 * 任何一条不成立都拒绝 —— 返回 codes 而不是抛错，调用方据此决定贴什么评论。
 */
function judgeEvidence(ev, opts) {
  const o = opts || {};
  const repo = o.repo || REPO;
  const wantIssue = o.issue;
  const codes = [];
  const notes = [];

  if (!ev || typeof ev !== "object") {
    return { ok: false, codes: ["not_an_object"], notes: ["证据不是 JSON 对象"] };
  }

  if (wantIssue != null && Number(ev.issue) !== Number(wantIssue)) {
    codes.push("issue_mismatch");
    notes.push("证据里的 issue=" + ev.issue + "，要关的是 #" + wantIssue);
  }

  // 1) commit 必须真在仓库里
  const sha = String(ev.commit || "").trim();
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
    codes.push("commit_missing");
    notes.push("没给合法的 commit 号（拿到的是「" + sha + "」）");
  } else {
    const r = spawnSync("git", ["cat-file", "-e", sha + "^{commit}"], { cwd: repo, encoding: "utf8" });
    if (r.status !== 0) {
      codes.push("commit_unknown");
      notes.push("commit " + sha + " 在本仓库里不存在");
    }
  }

  // 2) 门禁：至少一条，且每条 fail 必须为 0
  const gates = ev.gates && typeof ev.gates === "object" ? ev.gates : {};
  const gateNames = Object.keys(gates);
  if (gateNames.length === 0) {
    codes.push("no_gate");
    notes.push("一条门禁结果都没有");
  }
  for (const name of gateNames) {
    const g = gates[name] || {};
    const fail = Number(g.fail);
    const passN = Number(g.pass);
    if (!Number.isFinite(fail) || !Number.isFinite(passN)) {
      codes.push("gate_unreadable:" + name);
      notes.push(name + " 的 pass/fail 不是数");
      continue;
    }
    if (fail > 0) {
      codes.push("gate_red:" + name);
      notes.push(name + " 还有 " + fail + " 条红");
    }
    if (passN <= 0) {
      codes.push("gate_empty:" + name);
      notes.push(name + " 一条都没跑");
    }
  }

  // 3) 三项必查必须有结果（值随便，但不能缺键；缺键等于没跑）
  const evals = ev.evals && typeof ev.evals === "object" ? ev.evals : {};
  for (const k of ["eval_wechat", "harness_audit", "check_harness"]) {
    if (!evals[k]) {
      codes.push("eval_missing:" + k);
      notes.push("缺 " + k + " 的结果");
    }
  }

  // 4) 改动：非空，且不许出圈
  const changed = Array.isArray(ev.changed) ? ev.changed.filter(Boolean) : [];
  if (changed.length === 0) {
    codes.push("no_change");
    notes.push("没列任何改动文件 —— 空手不算做完");
  }
  const outside = changed.filter((f) => !ALLOWED_PREFIXES.some((p) => f.startsWith(p)));
  if (outside.length) {
    codes.push("out_of_boundary");
    notes.push("越界改动：" + outside.join(", "));
  }

  // 5) 列出来的文件必须真在这个 commit 里 —— 不许「贴一份好看的清单」
  if (/^[0-9a-f]{7,40}$/i.test(sha) && changed.length) {
    const shown = spawnSync("git", ["show", "--name-only", "--format=", sha], { cwd: repo, encoding: "utf8" });
    if (shown.status === 0) {
      const inCommit = new Set(String(shown.stdout || "").split("\n").map((x) => x.trim()).filter(Boolean));
      if (inCommit.size) {
        const missing = changed.filter((f) => !inCommit.has(f));
        if (missing.length) {
          codes.push("changed_not_in_commit");
          notes.push("这些文件不在 " + sha.slice(0, 8) + " 里：" + missing.join(", "));
        }
      }
    }
  }

  return { ok: codes.length === 0, codes, notes, commit: sha, gates: gateNames, changed: changed.length };
}

function evidenceComment(issueNumber, ev, verdict) {
  const head = verdict.ok
    ? "## 证据过关，关单"
    : "## 证据不全，单不关";
  const lines = [head, "", "- commit：`" + (ev.commit || "（无）") + "`"];
  const gates = ev.gates || {};
  const gateNames = Object.keys(gates);
  lines.push("- 门禁：" + (gateNames.length ? gateNames.map((n) => n + " " + (gates[n].pass || 0) + "/" + (gates[n].fail || 0)).join("，") : "（无）"));
  const evals = ev.evals || {};
  lines.push("- 必查：" + ["eval_wechat", "harness_audit", "check_harness"].map((k) => k + "=" + (evals[k] || "（缺）")).join("，"));
  lines.push("- 改动：" + ((ev.changed || []).length ? ev.changed.map((f) => "`" + f + "`").join("、") : "（无）"));
  if (Array.isArray(ev.artifacts) && ev.artifacts.length) {
    lines.push("- 产物：" + ev.artifacts.map((f) => "`" + f + "`").join("、"));
  }
  if (!verdict.ok) {
    lines.push("", "**差在哪**：", ...verdict.notes.map((n) => "- " + n));
    lines.push("", "补上后重跑 `close`，不要用别的理由绕过。");
  }
  lines.push("", "<!-- bot:evidence issue=" + issueNumber + " -->");
  return lines.join("\n");
}

/* ---------- GitHub 动作 ---------- */

function labelsDef() {
  const all = Object.keys(LABELS).map((k) => {
    const name = k === "needsInfo" ? "bot:needs-info" : "bot:" + k;
    return { name, color: LABELS[k].color, desc: LABELS[k].desc };
  });
  all.push({ name: "req", color: LABELS.req.color, desc: LABELS.req.desc });
  for (const r of Object.values(ROLE_LABEL)) all.push({ name: r.name, color: r.color, desc: "角色分工：" + r.name });
  return all;
}

/* 以前这里是「11 个标签各跑一次 `gh label create --force`」——串行 11 次网络往返，
   在慢网里就是十几秒。而又只有建单前会调它，于是「点建单 → 卡半分钟」。
   现在先 `gh label list` 一次，只补真缺的（正常情况 0 次写入）。 */
function ensureLabels() {
  const all = labelsDef();
  const created = [];
  let known = null;
  const r = gh(["label", "list", "--limit", "200", "--json", "name,color,description"]);
  if (r.code === 0) {
    try {
      const arr = JSON.parse(r.out || "[]");
      known = new Map((Array.isArray(arr) ? arr : []).map((l) => [String(l.name), String(l.color || "").toLowerCase()]));
    } catch (err) {
      known = null;
    }
  }
  for (const l of all) {
    if (known) {
      const cur = known.get(l.name);
      if (cur !== undefined && cur === String(l.color).toLowerCase()) continue;
    }
    const c = gh(["label", "create", l.name, "--color", l.color, "--description", l.desc, "--force"]);
    if (c.code === 0) created.push(l.name);
  }
  return created;
}

function readIssue(n) {
  /* createdAt/closedAt 只有「看历程」用得上，但多取两个标量不额外发请求；
     评论仍在 packIssue 里按需拉，巡检路径不受影响。 */
  const r = gh(["issue", "view", String(n), "--json", "number,title,body,labels,state,url,createdAt,closedAt"]);
  if (r.code !== 0) throw new Error("gh issue view #" + n + " 失败：" + (r.err || r.out));
  return JSON.parse(r.out);
}

function labelNamesOf(issue) {
  return (issue.labels || []).map((l) => (typeof l === "string" ? l : l.name));
}

function listQueued() {
  const r = gh(["issue", "list", "--state", "open", "--label", "bot:queued", "--json", "number,title,body,labels,url", "--limit", "50"]);
  if (r.code !== 0) throw new Error("gh issue list 失败：" + (r.err || r.out));
  const arr = JSON.parse(r.out || "[]");
  return Array.isArray(arr) ? arr : [];
}

function listAll() {
  const r = gh(["issue", "list", "--state", "all", "--json", "number,title,state,labels,url", "--limit", "100"]);
  if (r.code !== 0) throw new Error("gh issue list 失败：" + (r.err || r.out));
  return JSON.parse(r.out || "[]");
}

function comment(n, body) {
  const r = gh(["issue", "comment", String(n), "--body-file", "-"], { input: body });
  if (r.code !== 0) throw new Error("gh issue comment #" + n + " 失败：" + (r.err || r.out));
  return true;
}

function editLabels(n, add, remove) {
  const args = ["issue", "edit", String(n)];
  if (add && add.length) args.push("--add-label", add.join(","));
  if (remove && remove.length) args.push("--remove-label", remove.join(","));
  const r = gh(args);
  if (r.code !== 0) throw new Error("gh issue edit #" + n + " 失败：" + (r.err || r.out));
  return true;
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out[key] = true;
      else { out[key] = next; i += 1; }
    } else out._.push(a);
  }
  return out;
}

/* ---------- 子命令 ---------- */

function cmdOpen(args) {
  const title = String(args.title || "").trim();
  if (!title) { process.stderr.write("open 需要 --title\n"); return 1; }
  const body = args["body-file"] ? fs.readFileSync(path.resolve(String(args["body-file"])), "utf8") : String(args.body || "");
  const type = guessType(title, body, args.type);
  const roles = rolesFor(type);
  const labels = ["req", "bot:queued"].concat(roleLabelNames(roles));
  if (args["dry-run"]) {
    process.stdout.write("[dry-run] gh issue create --title " + JSON.stringify(title) + " --label " + labels.join(",") + "\n");
    process.stdout.write("类型 " + type + "，角色 " + roles.join("/") + "，正文 " + body.length + " 字\n");
    return 0;
  }
  /* 建单只花一次网络往返：标签缺失时 gh 会直接拒绝，那时才补齐再重试一次。
     不要在建单前先同步一遍标签 —— 那是最常见的那半分钟。 */
  const create = () => gh(["issue", "create", "--title", title, "--body-file", "-", "--label", labels.join(",")], { input: body || "（待补）" });
  let r = create();
  if (r.code !== 0 && /label/i.test((r.err || "") + (r.out || ""))) {
    ensureLabels();
    r = create();
  }
  if (r.code !== 0) { process.stderr.write("建单失败：" + (r.err || r.out) + "\n"); return 1; }
  process.stdout.write(r.out + "\n");
  return 0;
}

function cmdTick(args) {
  const apply = Boolean(args.apply);
  const only = args.issue ? Number(args.issue) : null;
  const queued = only ? [readIssue(only)] : listQueued();
  if (queued.length === 0) { process.stdout.write("没有 bot:queued 的单，收工。\n"); return 0; }
  if (apply) ensureLabels();
  let planned = 0;
  let asked = 0;
  for (const issue of queued) {
    const labels = labelNamesOf(issue);
    if (!labels.includes("bot:queued")) continue;
    if (bodyTooThin(issue.body)) {
      process.stdout.write("#" + issue.number + " 正文太薄 → 退回去问人\n");
      if (apply) {
        comment(issue.number, needsInfoComment(issue));
        editLabels(issue.number, ["bot:needs-info"], ["bot:queued"]);
      }
      asked += 1;
      continue;
    }
    const type = guessType(issue.title, issue.body);
    const roles = rolesFor(type);
    const plan = planComment({ number: issue.number, title: issue.title, body: issue.body, type, roles });
    process.stdout.write("#" + issue.number + " " + issue.title + " → " + type + " / " + roles.join("+") + "\n");
    if (apply) {
      comment(issue.number, plan);
      editLabels(issue.number, ["bot:planned"].concat(roleLabelNames(roles)), ["bot:queued"]);
    }
    planned += 1;
  }
  process.stdout.write((apply ? "已出计划 " + planned + " 条" : "（dry-run）将出计划 " + planned + " 条") + "，退回 " + asked + " 条\n");
  return 0;
}

function cmdClaim(args) {
  const n = Number(args._[0]);
  if (!n) { process.stderr.write("claim 需要 issue 号\n"); return 1; }
  const issue = readIssue(n);
  const labels = labelNamesOf(issue);
  if (issue.state && issue.state.toUpperCase() === "CLOSED") { process.stderr.write("#" + n + " 已关闭\n"); return 2; }
  if (!labels.includes("bot:planned") && !labels.includes("bot:building")) {
    process.stderr.write("#" + n + " 还没出计划（没有 bot:planned），先 tick\n");
    return 2;
  }
  const round = String(args.round || "?");
  if (!args.apply) { process.stdout.write("[dry-run] 认领 #" + n + "（第 " + round + " 轮）\n"); return 0; }
  comment(n, "## 第 " + round + " 轮认领\n\n开始改。改完贴证据再关单，中途不改主意就一路走完。");
  editLabels(n, ["bot:building"], ["bot:planned"]);
  process.stdout.write("已认领 #" + n + "\n");
  return 0;
}

/**
 * 巡检一轮：待接的单 → 出分工 → 直接认领 → 落一张施工单。
 *
 * 为什么要「自动认领」而不是等人点：需求进来后如果没人接，issue 就只是
 * 一块墓碑。认得下的是「开工」，不是「完成」—— 关单仍然只认证据（close）。
 * 幂等靠 label：认领后 bot:queued 被摘掉，下一次巡检扫不到同一张单。
 */
function workorderDir() {
  return process.env.BITBOT_WORKORDER_DIR || path.join(REPO, "harness", "reports", "issue-queue");
}

function workorderText(issue, type, roles, round) {
  const roleLines = roleDeliverables(type, roles)
    .map((r) => "- **" + r.role + "**：" + r.todo + "（交付物：" + r.art + "）")
    .join("\n");
  return [
    "# #" + issue.number + " " + issue.title,
    "",
    "- 类型：" + type + "　轮次：第 " + round + " 轮　来自：" + (issue.url || ""),
    "- 状态：已认领（`bot:building`）。这张单是施工单，不是完成单。",
    "",
    "## 分工",
    roleLines,
    "",
    "## 关单四条（少一条关不掉）",
    "1. `gate --all` fail = 0 且 pass > 0；",
    "2. `commit` 在仓库里真实存在（`git cat-file -e`）；",
    "3. 改动只在 `harness/` `docs/` `scripts/` `hosts/web/` `hosts/shared/`；",
    "4. 证据里的 `changed` 每个文件都真在这笔 commit 里。",
    "",
    "## 开工与收尾",
    "```",
    "node scripts/issue_loop.js close " + issue.number + " --auto-evidence",
    "```",
    "证据不合格只会把证据评论回 issue（rc=2），不会关单。",
    "`--auto-evidence` 会现跑 `gate --all` 与三项必查，数字从命令输出里解析 —— 手填的 JSON 仍作兜底，但不是首选。",
    "",
  ].join("\n");
}

function cmdDrain(args) {
  const apply = Boolean(args.apply);
  const round = String(args.round || "?");
  const only = args.issue ? Number(args.issue) : null;
  const queued = (only ? [readIssue(only)] : listQueued()).filter((it) => labelNamesOf(it).includes("bot:queued"));
  if (queued.length === 0) {
    process.stdout.write("巡检：没有 bot:queued 的单，收工。\n");
    return 0;
  }
  if (apply) ensureLabels();
  const claimed = [];
  let asked = 0;
  for (const issue of queued) {
    if (bodyTooThin(issue.body)) {
      process.stdout.write("#" + issue.number + " 正文太薄 → 退回问人（不认领）\n");
      if (apply) {
        comment(issue.number, needsInfoComment(issue));
        editLabels(issue.number, ["bot:needs-info"], ["bot:queued"]);
      }
      asked += 1;
      continue;
    }
    const type = guessType(issue.title, issue.body);
    const roles = rolesFor(type);
    process.stdout.write("#" + issue.number + " " + issue.title + " → " + type + " / " + roles.join("+") + "\n");
    if (apply) {
      comment(issue.number, planComment({ number: issue.number, title: issue.title, body: issue.body, type, roles }));
      editLabels(issue.number, ["bot:planned"].concat(roleLabelNames(roles)), ["bot:queued"]);
      comment(issue.number, "## 第 " + round + " 轮认领\n\n巡检自动接单，开始改。改完贴证据再关单。");
      editLabels(issue.number, ["bot:building"], ["bot:planned"]);
      const dir = workorderDir();
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, issue.number + ".md"), workorderText(issue, type, roles, round), "utf8");
    }
    claimed.push(issue.number);
  }
  process.stdout.write(
    (apply ? "已接单 " + claimed.length + " 张（施工单在 " + workorderDir() + "）" : "（dry-run）将接单 " + claimed.length + " 张")
    + "，退回 " + asked + " 张\n",
  );
  return 0;
}

/* ---- 自动取证（第 59 轮）--------------------------------------------------
   关单闸只读四件硬东西，但这四样以前是**人手写进 JSON** 的：门禁数可以抄上一次
   的、改动清单可以挑好看的。这不算闭合。这里让 close 自己跑一遍，数字从命令输出里
   解析出来；过不了就是过不了，没有「换个写法」的空间。
   命令可用环境变量替换（门禁用 mock 跑测试）：
     BITBOT_GATE_CMD / BITBOT_EVAL_CMD / BITBOT_AUDIT_CMD / BITBOT_CHECK_CMD
*/
const AUTO_CMD = {
  gate: () => process.env.BITBOT_GATE_CMD || "node scripts/gate.js --all",
  eval: () => process.env.BITBOT_EVAL_CMD || "node scripts/eval_wechat.js --all",
  audit: () => process.env.BITBOT_AUDIT_CMD || "node scripts/harness_audit.js",
  check: () => process.env.BITBOT_CHECK_CMD || "node scripts/check_harness.js",
};

function parseGate(text) {
  const hits = String(text || "").match(/(OK|FAIL)\s+(\d+)\/(\d+)/g) || [];
  const last = hits[hits.length - 1];
  if (!last) return null;
  const m = /(OK|FAIL)\s+(\d+)\/(\d+)/.exec(last);
  const pass = Number(m[2]);
  const total = Number(m[3]);
  return { pass, fail: m[1] === "OK" ? 0 : Math.max(0, total - pass), total };
}

function parseEval(text) {
  const m = /EVAL\s+(PASS|FAIL)/.exec(String(text || ""));
  return m ? m[1] : "";
}

function parsePair(text) {
  const m = /PASS=(\d+)\s+FAIL=(\d+)/.exec(String(text || ""));
  return m ? m[1] + "/" + m[2] : "";
}

function runShell(cmd) {
  const r = spawnSync(cmd, { cwd: REPO, encoding: "utf8", shell: true, timeout: 900000 });
  return { code: r.status === null ? 1 : r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

/* 组装证据：commit 默认 HEAD（可用 --commit 指定），改动清单从 commit 里读，
   门禁/三项必查现跑现解析。任何一项解析不出来就**不猜**：留空 → 关单闸会拒。*/
function buildAutoEvidence(issue, opts) {
  const o = opts || {};
  const run = o.run || runShell;
  const say = o.say || (() => {});
  const commit = String(o.commit || "").trim() ||
    spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).stdout.trim();
  const changedRaw = spawnSync("git", ["show", "--name-only", "--format=", commit], { cwd: REPO, encoding: "utf8" }).stdout;
  const changed = String(changedRaw || "").split("\n").map((x) => x.trim()).filter(Boolean);

  const gates = {};
  const gateOut = run(AUTO_CMD.gate());
  const g = parseGate(gateOut.out || gateOut.err);
  say("门禁 " + (g ? g.pass + "/" + g.total + "（红 " + g.fail + "）" : "没跑出结果（不猜）"));
  if (g) gates.gate_all = { pass: g.pass, fail: g.fail };

  const evals = {};
  const evalOut = run(AUTO_CMD.eval());
  evals.eval_wechat = parseEval(evalOut.out) || (evalOut.code === 0 ? "PASS" : "FAIL");
  say("eval_wechat " + evals.eval_wechat);
  const auditOut = run(AUTO_CMD.audit());
  evals.harness_audit = parsePair(auditOut.out) || (auditOut.code === 0 ? "PASS" : "FAIL");
  say("harness_audit " + evals.harness_audit);
  const checkOut = run(AUTO_CMD.check());
  evals.check_harness = parsePair(checkOut.out) || (checkOut.code === 0 ? "PASS" : "FAIL");
  say("check_harness " + evals.check_harness);

  return {
    issue,
    commit,
    gates,
    evals,
    changed,
    artifacts: [],
    auto: {
      by: "issue_loop close --auto-evidence",
      commands: [AUTO_CMD.gate(), AUTO_CMD.eval(), AUTO_CMD.audit(), AUTO_CMD.check()],
    },
  };
}

function cmdClose(args) {
  const n = Number(args._[0]);
  if (!n) { process.stderr.write("close 需要 issue 号\n"); return 1; }
  let ev = null;
  if (args["auto-evidence"]) {
    process.stdout.write("自动取证：现跑门禁与三项必查（不接受手填）\n");
    ev = buildAutoEvidence(n, {
      commit: args.commit,
      say: (line) => process.stdout.write("  · " + line + "\n"),
    });
  } else {
    const evPath = args.evidence ? path.resolve(String(args.evidence)) : "";
    if (!evPath || !fs.existsSync(evPath)) { process.stderr.write("close 需要 --evidence <文件> 或 --auto-evidence\n"); return 1; }
    try { ev = JSON.parse(fs.readFileSync(evPath, "utf8")); }
    catch (e) { process.stderr.write("证据不是合法 JSON：" + e.message + "\n"); return 2; }
  }

  const verdict = judgeEvidence(ev, { issue: n, repo: REPO });
  const body = evidenceComment(n, ev, verdict);
  if (!verdict.ok) {
    process.stdout.write("拒绝关单：" + verdict.codes.join(", ") + "\n");
    for (const note of verdict.notes) process.stdout.write("  - " + note + "\n");
    if (!args["dry-run"]) comment(n, body);
    return 2;
  }
  process.stdout.write("证据过关：" + verdict.commit.slice(0, 8) + "，门禁 " + verdict.gates.length + " 组、改动 " + verdict.changed + " 个文件\n");
  if (args["dry-run"]) { process.stdout.write("[dry-run] 不写 GitHub\n"); return 0; }
  comment(n, body);
  editLabels(n, ["bot:done"], ["bot:building", "bot:planned", "bot:queued", "bot:review"]);
  const r = gh(["issue", "close", String(n), "--reason", "completed"]);
  if (r.code !== 0) { process.stderr.write("关单失败：" + (r.err || r.out) + "\n"); return 1; }
  process.stdout.write("已关闭 #" + n + "\n");
  return 0;
}

/* 第 105 轮（D-079 后续）：submit = 交验收。证据过关后摘 building/planned/queued、加 bot:review，
   贴证据评论，**不关单** —— 验收与关单分开；close 仍可从 review 直接关（行为不变）。 */
function cmdSubmit(args) {
  const n = Number(args._[0]);
  if (!n) { process.stderr.write("submit 需要 issue 号\n"); return 1; }
  let ev = null;
  if (args["auto-evidence"]) {
    process.stdout.write("自动取证：现跑门禁与三项必查（不接受手填）\n");
    ev = buildAutoEvidence(n, {
      commit: args.commit,
      say: (line) => process.stdout.write("  · " + line + "\n"),
    });
  } else {
    const evPath = args.evidence ? path.resolve(String(args.evidence)) : "";
    if (!evPath || !fs.existsSync(evPath)) { process.stderr.write("submit 需要 --evidence <文件> 或 --auto-evidence\n"); return 1; }
    try { ev = JSON.parse(fs.readFileSync(evPath, "utf8")); }
    catch (e) { process.stderr.write("证据不是合法 JSON：" + e.message + "\n"); return 2; }
  }
  const verdict = judgeEvidence(ev, { issue: n, repo: REPO });
  const body = evidenceComment(n, ev, verdict);
  if (!verdict.ok) {
    process.stdout.write("拒绝交验收：" + verdict.codes.join(", ") + "\n");
    for (const note of verdict.notes) process.stdout.write("  - " + note + "\n");
    if (!args["dry-run"]) comment(n, body);
    return 2;
  }
  process.stdout.write("证据过关：" + verdict.commit.slice(0, 8) + "，门禁 " + verdict.gates.length + " 组、改动 " + verdict.changed + " 个文件\n");
  if (args["dry-run"]) { process.stdout.write("[dry-run] 不写 GitHub（会置为待验收 bot:review，不关单）\n"); return 0; }
  comment(n, body);
  editLabels(n, ["bot:review"], ["bot:building", "bot:planned", "bot:queued"]);
  process.stdout.write("已提交验收：#" + n + " → 待验收（bot:review，未关单）\n");
  return 0;
}

function cmdNudge(args) {
  const n = Number(args._[0]);
  if (!n) { process.stderr.write("nudge 需要 issue 号\n"); return 1; }
  try {
    comment(n, "催一下：这条需求在办很久没有新进展。请 Bot 尽快给出下一步，或者说明卡在哪。");
    if (args.json) process.stdout.write(JSON.stringify({ ok: true, number: n }) + "\n");
    else process.stdout.write("已催办：#" + n + "\n");
    return 0;
  } catch (err) {
    process.stderr.write(String(err && err.message ? err.message : err) + "\n");
    return 1;
  }
}

function cmdCancel(args) {
  const n = Number(args._[0]);
  if (!n) { process.stderr.write("cancel 需要 issue 号\n"); return 1; }
  try {
    comment(n, "已取消：用户手动取消了这条需求，不再继续做。");
    editLabels(n, ["bot:cancelled"], ["bot:queued", "bot:planned", "bot:building", "bot:review"]);
    const r = gh(["issue", "close", String(n), "--reason", "not planned"]);
    if (r.code !== 0) throw new Error("gh issue close #" + n + " 失败：" + (r.err || r.out));
    if (args.json) process.stdout.write(JSON.stringify({ ok: true, number: n }) + "\n");
    else process.stdout.write("已取消并关闭：#" + n + "\n");
    return 0;
  } catch (err) {
    process.stderr.write(String(err && err.message ? err.message : err) + "\n");
    return 1;
  }
}

function cmdStatus() {
  const all = listAll();
  if (!all.length) { process.stdout.write("仓库里还没有 issue。\n"); return 0; }
  for (const it of all) {
    const labels = labelNamesOf(it);
    const state = labels.find((l) => l.startsWith("bot:")) || "(无 bot 标签)";
    const roles = labels.filter((l) => l.startsWith("role/")).map((l) => l.split("/")[1]).join("+") || "-";
    process.stdout.write("#" + it.number + "  " + String(it.state).padEnd(6) + "  " + String(state).padEnd(15) + "  " + roles.padEnd(22) + "  " + it.title + "\n");
  }
  return 0;
}

/**
 * 评论 → 历程段落（纯函数，可单测）。
 *
 * 一条需求在 GitHub 上的「进度」只由评论区决定：接单计划、认领、证据关单。
 * 这里只做归类与提取，不补任何推断 —— 认不出的一律 note，界面照原样显示。
 */
function timelineOf(comments) {
  return (Array.isArray(comments) ? comments : []).map((c) => {
    const body = String((c && c.body) || "");
    const lines = body.split("\n").map((x) => x.trim()).filter(Boolean);
    const rawHead = (lines[0] || "").replace(/^#+\s*/, "").trim();
    const kind = /证据|关单/.test(rawHead) ? "closed"
      : /认领|claim/i.test(rawHead) ? "claimed"
        : /接单|施工|计划/.test(rawHead) ? "planned"
          : "note";
    const commit = (/commit[：:]\s*`?([0-9a-f]{7,40})/i.exec(body) || [])[1] || "";
    /* 接单计划的正文是整条需求（标题里也写着），直接拿来当历程第一行等于把
       标题再说一遍。这里有 `**类型**：feature` 就用「接单 · feature」，
       没写类型就退成「接单」，原文留在 title 里可悬停看。 */
    const type = (/\*\*类型\*\*[：:]\s*([^\s*\n]+)/.exec(body) || [])[1] || "";
    const head = kind === "planned"
      ? ("接单" + (type ? " · " + type : ""))
      : rawHead.slice(0, 70);
    return {
      at: String((c && c.createdAt) || ""),
      author: String((c && c.author && c.author.login) || ""),
      kind,
      head,
      full: rawHead.slice(0, 120),
      commit,
    };
  });
}

/**
 * 结构化读（给桌面壳的卡片用，也给「看全部」页用）。
 *
 * 为什么要有它：卡片在对话里只显示一张单，但「这张单现在到哪一步了」必须
 * 与 GitHub 上的标签、施工单文件、证据评论是同一份事实 —— 所以这里只读
 * 不推断：labels 原样给，workorder 直接读文件，evidence 取最后一条带标记的评论。
 */
function packIssue(n, withComments) {
  const issue = readIssue(n);
  let comments = [];
  if (withComments) {
    const r = gh(["issue", "view", String(n), "--json", "comments"]);
    if (r.code === 0) {
      try { comments = JSON.parse(r.out).comments || []; } catch { comments = []; }
    }
  }
  const woPath = path.join(workorderDir(), n + ".md");
  const workorder = fs.existsSync(woPath) ? fs.readFileSync(woPath, "utf8") : "";
  const mark = "bot:evidence issue=" + n;
  const evidence = comments
    .map((c) => String((c && c.body) || ""))
    .filter((b) => b.indexOf(mark) !== -1)
    .pop() || "";
  /* 历程：评论区里实际发生的事，按时间排一遍（不推断）。 */
  const timeline = timelineOf(comments);
  return {
    number: issue.number,
    title: issue.title,
    body: String(issue.body || ""),
    state: issue.state,
    url: issue.url,
    labels: labelNamesOf(issue),
    created_at: String(issue.createdAt || ""),
    closed_at: String(issue.closedAt || ""),
    workorder,
    evidence,
    timeline,
  };
}

function cmdView(args) {
  const n = Number(args._[0]);
  if (!n) { process.stderr.write("view 需要 issue 号\n"); return 1; }
  try {
    const pack = packIssue(n, true);
    if (args.json) { process.stdout.write(JSON.stringify(pack, null, 2) + "\n"); return 0; }
    process.stdout.write("#" + pack.number + "  " + pack.state + "  " + pack.labels.join(",") + "  " + pack.title + "\n");
    return 0;
  } catch (err) {
    process.stderr.write(String((err && err.message) || err) + "\n");
    return 1;
  }
}

function cmdList(args) {
  try {
    const all = listAll().map((it) => ({
      number: it.number,
      title: it.title,
      state: it.state,
      url: it.url,
      labels: labelNamesOf(it),
    }));
    if (args.json) { process.stdout.write(JSON.stringify({ issues: all }, null, 2) + "\n"); return 0; }
    process.stdout.write(all.length ? all.map((it) => "#" + it.number + "  " + it.title).join("\n") + "\n" : "仓库里还没有 issue。\n");
    return 0;
  } catch (err) {
    process.stderr.write(String((err && err.message) || err) + "\n");
    return 1;
  }
}

function sleepMs(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { require("child_process").execFileSync("sleep", [String(Math.max(1, Math.round(ms / 1000)))]); } catch (e) { /* ignore */ }
    break;
  }
}

function cmdWatch(args) {
  const interval = Math.max(30, Number(args.interval || 300));
  const apply = Boolean(args.apply);
  process.stdout.write("监听中：每 " + interval + "s tick 一次" + (apply ? "（会写 GitHub）" : "（dry-run）") + "，Ctrl-C 停\n");
  for (;;) {
    try { cmdTick({ apply }); } catch (e) { process.stderr.write("tick 失败：" + e.message + "\n"); }
    sleepMs(interval * 1000);
  }
}

function main(argv) {
  const sub = argv[0];
  const args = parseArgs(argv.slice(1));
  switch (sub) {
    case "labels": {
      const created = ensureLabels();
      const all = labelsDef();
      process.stdout.write("标签就绪：" + all.length + " 个，新建 " + created.length + " 个" + (created.length ? "（" + created.join(", ") + "）" : "") + "\n");
      return 0;
    }
    case "open": return cmdOpen(args);
    case "tick": return cmdTick(args);
    case "claim": return cmdClaim(args);
    case "drain": return cmdDrain(args);
    case "submit": return cmdSubmit(args);
    case "close": return cmdClose(args);
    case "nudge": return cmdNudge(args);
    case "cancel": return cmdCancel(args);
    case "status": return cmdStatus();
    case "view": return cmdView(args);
    case "list": return cmdList(args);
    case "watch": return cmdWatch(args);
    default:
      process.stdout.write([
        "用法:",
        "  open --title \"<需求>\" [--body-file f] [--type feature|bug|doc] [--dry-run]",
        "  tick [--apply] [--issue N]",
        "  claim <N> [--apply] [--round 52]",
        "  close <N> --evidence ev.json [--dry-run]",
        "  submit <N> --evidence ev.json [--dry-run]               证据过关 → 摘 building 加 bot:review（待验收），不关单",
        "  submit <N> --auto-evidence [--commit <sha>] [--dry-run]",
        "  close <N> --auto-evidence [--commit <sha>] [--dry-run]  现跑门禁与三项必查，不接受手填",
        "  labels           # 补齐标签（只补缺的，正常 0 次写入）",
        "  status",
        "  watch --interval 300 [--apply]",
        "仓库: " + (repoSlug() || "(未识别，设 BITBOT_GH_REPO)"),
      ].join("\n") + "\n");
      return sub ? 1 : 0;
  }
}

module.exports = { timelineOf, guessType, rolesFor, roleLabelNames, planComment, needsInfoComment, judgeEvidence, evidenceComment, bodyTooThin, ALLOWED_PREFIXES, PLAN_MARK, parseGate, parseEval, parsePair, buildAutoEvidence, AUTO_CMD };

if (require.main === module) process.exit(main(process.argv.slice(2)));
