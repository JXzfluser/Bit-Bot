#!/usr/bin/env node
/* 把**已经落盘的旧交付文档**改成规范骨架（docs/design/artifacts.md §2）。
 *
 * 为什么单独有这一步：生成侧改成新骨架之后，新写的文件是自己对的，但存量文件
 * 还躺在 data/desktop/room-deliverables/ 里 —— 用户在群里点「打开」看到的
 * 就是它，首屏一个裸 ISO 时间戳、正文是成员原话串烧。换代码不改文件，
 * 用户那边的观感一点没变。
 *
 * 做什么：
 *   旧：  # 标题 / > 群｜时间｜成员 / ## 交付内容 / ### 成员 / (成员正文，内含 ##)
 *   新：  frontmatter / # 标题 / > 一句结论 / ## 交付概览表 / ## N. 成员 · 状态 / 正文
 *   —— 成员正文逐字保留，只把其中标题降一级（否则和文档分节抢目录）。
 *
 * 不做：不改正文措辞、不改文件名、不动 artifact、不重建整篇。
 *
 * 用法：
 *   node scripts/reshape_room_deliverable_md.js                 # 整个目录 dry-run
 *   node scripts/reshape_room_deliverable_md.js --apply
 *   node scripts/reshape_room_deliverable_md.js --file a.md --apply
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { selfReportsNotDelivered } = require(path.join(REPO, "hosts/desktop/room_orchestrator.js"));

const DATA = path.join(REPO, "data");
const DELIV_DIR = path.join(DATA, "desktop", "room-deliverables");
const ARTIFACT_DIR = path.join(DATA, "artifacts");

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

function p2(n) { return String(n).padStart(2, "0"); }
function fmtNow(d) {
  return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
}

function splitFront(text) {
  const src = text.replace(/\r\n?/g, "\n");
  if (!/^---\n/.test(src)) return { meta: {}, body: src };
  const end = src.indexOf("\n---", 4);
  if (end < 0) return { meta: {}, body: src };
  const meta = {};
  for (const line of src.slice(4, end).split("\n")) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: src.slice(end + 4).replace(/^\n+/, "") };
}

/* 结论：优先用同一轮报告 artifact 的最新版本（那句 > 就是它算出来的结论），
   没有就退回一句实话，不编。 */
function conclusionFor(roomId, slug) {
  if (!roomId || !slug) return "";
  const dir = path.join(ARTIFACT_DIR, roomId);
  if (!fs.existsSync(dir)) return "";
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json") || !f.includes(slug)) continue;
    try {
      const a = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      const v = (a.versions || []).find((x) => x.version === a.current_version) ||
        (a.versions || []).slice(-1)[0];
      const line = String((v && v.text) || "").split("\n").find((l) => /^> /.test(l));
      if (line) return line.replace(/^>\s*/, "").trim();
    } catch (_) { /* 单个 artifact 坏了不影响整批 */ }
  }
  return "";
}

function reshape(text, opts) {
  const o = opts || {};
  const head = splitFront(text);
  const lines = head.body.split("\n");
  let title = "";
  const members = [];
  let cur = null;
  let phase = "pre";
  for (const line of lines) {
    const h1 = /^#\s+(.*)$/.exec(line);
    if (h1 && !title) { title = h1[1].trim(); continue; }
    /* 只认「交付内容」之后的一级成员小节；成员正文里的 ## / ### 一律当内容。 */
    if (/^##\s*交付内容\s*$/.test(line)) { phase = "body"; continue; }
    if (/^##\s*交付概览\s*$/.test(line) || /^##\s*过程\s*$/.test(line) || /^##\s*卡在哪里\s*$/.test(line)) {
      phase = "skip"; continue;
    }
    const h3 = /^###\s+(?:第\s*\d+\s*棒\s*·\s*)?(.+)$/.exec(line);
    if (h3 && phase === "body") {
      const name = h3[1].trim();
      if (!o.members || !o.members.length || o.members.indexOf(name) >= 0) {
        cur = { name, body: [] };
        members.push(cur);
        continue;
      }
    }
    if (cur) cur.body.push(line);
  }
  if (!members.length) return null;

  const rows = members.map((m, i) => {
    const body = m.body.join("\n").trim();
    const onlyNote = selfReportsNotDelivered(body);
    return {
      i,
      name: m.name,
      body,
      chars: body.replace(/\s+/g, "").length,
      state: onlyNote ? "只交了说明" : "已交付",
    };
  });
  const delivered = rows.filter((r) => r.state === "已交付").length;
  const onlyNote = rows.filter((r) => r.state !== "已交付").length;
  const fmTitle = String((head.meta && head.meta.title) || title || "群任务产物");
  const room = String((head.meta && head.meta.room) || o.roomTitle || "群任务");
  const conclusion = o.conclusion ||
    ("本轮 " + rows.length + " 位成员有产出：" + delivered + " 位交了内容" +
      (onlyNote ? "，" + onlyNote + " 位只交了说明（自述这一件没交出来），不计入交付" : "") + "。");

  const out = [];
  out.push("---");
  out.push("artifact: deliverable");
  out.push("title: " + fmTitle);
  out.push("room: " + room);
  out.push("participants: [" + rows.map((r) => r.name).join(", ") + "]");
  out.push("status: " + (onlyNote ? "partial" : "complete"));
  out.push("updated: " + new Date().toISOString());
  out.push("---");
  out.push("");
  out.push("# " + fmTitle);
  out.push("");
  out.push("> " + conclusion);
  out.push("");
  out.push("## 交付概览");
  out.push("");
  out.push("| # | 成员 | 状态 | 字数 |");
  out.push("|---|---|---|---|");
  rows.forEach((r) => {
    out.push("| " + (r.i + 1) + " | " + r.name + " | " + r.state + " | " +
      (r.state === "已交付" ? String(r.chars) : "—") + " |");
  });
  out.push("");
  rows.forEach((r) => {
    out.push("## " + (r.i + 1) + ". " + r.name + " · " + r.state);
    out.push("");
    /* 成员正文里的标题降一级：它们原来和文档分节同级，目录会被成员的小标题占满。 */
    const body = r.body.split("\n").map((l) => (/^#{1,4}\s/.test(l) ? "#" + l : l)).join("\n").trim();
    out.push(body || "（无内容）");
    out.push("");
  });
  return out.join("\n");
}

function main() {
  const apply = arg("apply", false) === true;
  const one = arg("file", "");
  const targets = [];
  if (one && typeof one === "string") targets.push(path.resolve(one));
  else if (fs.existsSync(DELIV_DIR)) {
    for (const room of fs.readdirSync(DELIV_DIR)) {
      const dir = path.join(DELIV_DIR, room);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith(".md")) targets.push(path.join(dir, f));
      }
    }
  }
  if (!targets.length) { console.log("没有找到交付文档：" + DELIV_DIR); return 0; }

  let changed = 0;
  for (const p of targets) {
    const text = fs.readFileSync(p, "utf8");
    const had = /^---\n[\s\S]*?\n---\n/.test(text) && /##\s*交付概览/.test(text);
    if (had && !arg("force", false)) continue;
    /* 成员名：从群成员表拿，避免把成员正文里的 ### 小标题误当成员。 */
    let members = [];
    let roomTitle = "";
    const roomId = path.basename(path.dirname(p));
    try {
      const store = JSON.parse(fs.readFileSync(path.join(DATA, "desktop", "rooms.json"), "utf8"));
      const room = (store.rooms || []).find((r) => r.id === roomId);
      const bots = JSON.parse(fs.readFileSync(path.join(DATA, "desktop", "bots.json"), "utf8")).bots || [];
      if (room) {
        roomTitle = String(room.title || "");
        members = (room.members || []).map((id) => {
          const b = bots.find((x) => x.id === id);
          return b ? String(b.name || id) : String(id);
        });
      }
    } catch (_) { /* 没成员表就按「交付内容」后所有 ### 收 */ }
    const slug = String(path.basename(p)).match(/-([a-z0-9]{5})-?[a-z0-9]*\.md$/);
    const conclusion = conclusionFor(roomId, slug ? "room-msg-" + slug[1] : "");
    const next = reshape(text, { members, conclusion, roomTitle });
    if (!next) { console.log("跳过（没识别出成员小节）：" + path.basename(p)); continue; }
    console.log((apply ? "改写 " : "[dry-run] 改写 ") + path.relative(REPO, p) +
      "  " + text.length + "B → " + next.length + "B");
    if (!apply) continue;
    const backup = path.join(DATA, "desktop", "backups",
      "room-deliverables-" + new Date().toISOString().replace(/[:.]/g, "-"));
    fs.mkdirSync(backup, { recursive: true });
    fs.writeFileSync(path.join(backup, path.basename(p)), text, "utf8");
    fs.writeFileSync(p, next, "utf8");
    changed += 1;
  }
  if (!apply) console.log("\ndry-run：加 --apply 才会写盘（写前自动备份到 data/desktop/backups/）。");
  else console.log("\n已改写 " + changed + " 个文件。");
  return 0;
}

process.exit(main());
