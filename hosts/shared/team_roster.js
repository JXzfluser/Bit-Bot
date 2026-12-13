/**
 * team_roster.js —— 读 `harness/team/*.md` 的角色卡，给运行时用
 *
 * 一张卡 = 流水线的一棒。运行时拿它做两件事：
 *   1. 认出「这一棒是谁」：按 Bot 的名字/岗位描述对卡片名，或按 id 对 slug；
 *   2. 给这一棒的 prompt 补一段**短标准**（使命 / 交付 / 验收 / 卡住就停）。
 *
 * 为什么要短：自述型 prompt 越长，模型越容易复读岗位描述而不干活；而且
 * roomContext 有总预算（见 room_context.js 的 maxTotal），角色标准不能把
 * 材料、上一棒成果挤掉。所以只取四行，最长 MAX_BRIEF 字。
 *
 * 解析逻辑与 `scripts/team_roles.js --check` 共用这一份，不写第二套。
 */
const fs = require("fs");
const path = require("path");

const MAX_BRIEF = 560;

function defaultTeamDir() {
  return path.join(__dirname, "..", "..", "harness", "team");
}

function parseCard(raw, fileLabel) {
  const fm = {};
  let body = raw;
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (m) {
    body = raw.slice(m[0].length);
    for (const line of m[1].split("\n")) {
      const kv = line.match(/^([a-z_]+):\s*(.*)$/);
      if (kv) fm[kv[1]] = kv[2].trim();
    }
  }
  const sections = {};
  for (const p of body.split(/^##\s+/m).slice(1)) {
    const nl = p.indexOf("\n");
    const head = (nl < 0 ? p : p.slice(0, nl)).trim();
    const key = head.startsWith("验收") ? "验收" : head;
    sections[key] = (nl < 0 ? "" : p.slice(nl + 1)).trim();
  }
  return {
    file: fileLabel || "",
    slug: fm.slug || "",
    name: fm.name || "",
    stage: (fm.stage || "").split(",").map((s) => s.trim()).filter(Boolean),
    upstream: fm.upstream || "",
    emoji: fm.emoji || "",
    vibe: fm.vibe || "",
    tools: fm.tools || "",
    sections,
    raw,
  };
}

const cache = new Map();

function loadTeam(teamDir) {
  const dir = path.resolve(teamDir || defaultTeamDir());
  if (cache.has(dir)) return cache.get(dir);
  let cards = [];
  try {
    cards = fs.readdirSync(dir)
      .filter((f) => /^\d+.*\.md$/.test(f))
      .sort()
      .map((f) => parseCard(fs.readFileSync(path.join(dir, f), "utf8"), f));
  } catch (_) {
    cards = [];  // 打包后的 app 里没有 harness/ —— 没有卡就是没有，不编
  }
  cache.set(dir, cards);
  return cards;
}

/** 这一位成员对应哪张卡；对不上就是 null（不猜）。 */
function cardForMember(member, cards) {
  const m = member || {};
  const hay = [m.name, m.job, m.description, m.title].filter(Boolean).join(" ");
  const id = String(m.id || "");
  for (const c of cards || []) {
    if (c.slug && (id === c.slug || id === "agent-" + c.slug)) return c;
    if (c.name && hay.includes(c.name)) return c;
  }
  return null;
}

/* 卡片里的条目会折行（写卡时按 100 列断的）。折行不是新条目：
   只有以 `- ` / `1. ` 开头的才算下一条，其余接到上一条后面。
   不接的话，短标准会拿到半句（实测：情报侦察员那张卡停在「或丢进」）。 */
function itemize(text) {
  const items = [];
  let cur = "";
  for (const raw of String(text || "").split("\n")) {
    const t = raw.trim();
    if (!t) {
      if (cur) { items.push(cur); cur = ""; }
      continue;
    }
    if (/^(-|\d+\.)\s/.test(t)) {
      if (cur) items.push(cur);
      cur = t.replace(/^(-|\d+\.)\s*/, "");
    } else if (cur) {
      /* 折行拼接：中文接英文/数字时补一个空格（「或丢进data/」→「或丢进 data/」），
         中文接中文不补（补了反而像机器翻译）。 */
      const needSpace = /[A-Za-z0-9`<>{}[\]()]$/.test(cur) || /^[A-Za-z0-9`<>{}[\]()]/.test(t);
      cur += (needSpace ? " " : "") + t;
    }
  }
  if (cur) items.push(cur);
  return items.map((x) => x.replace(/`/g, "").trim()).filter(Boolean);
}

function firstBullet(text) {
  return itemize(text)[0] || "";
}

function bullets(text, n) {
  return itemize(text).slice(0, n);
}

/** 按句读截：宁可少一句，不给半句（半句会被模型当成可以自由补全的邀请）。 */
function clampSentence(text, max) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const stops = [cut.lastIndexOf("。"), cut.lastIndexOf("；"), cut.lastIndexOf("，")];
  for (const at of stops) {
    if (at > max * 0.5) return cut.slice(0, at + 1);
  }
  return cut;
}

/* 卡片里的长句会折行：折行的尾巴是「/」「，」这种续行符。
   把它留在短标准里，模型会以为清单没说完 ⇒ 直接丢掉这条，不给半句。 */
function tidy(list) {
  return list
    .map((x) => String(x || "").replace(/[。；;]+$/, "").trim())
    .filter((x) => x && !/[\/、，,]$/.test(x));
}

/** 四行短标准：使命一句、交付两句、验收两条、卡住一条。 */
function standardsBrief(card) {
  if (!card || !card.name) return "";
  const S = card.sections || {};
  const lines = ["【本棒标准 · " + card.name + "】"];
  const mission = clampSentence(String(S["使命"] || "").replace(/\n+/g, ""), 90);
  if (mission) lines.push("使命：" + mission);
  const deliver = tidy(bullets(S["交付物"], 2).map((b) => b.replace(/`/g, "")));
  if (deliver.length) lines.push("交付：" + clampSentence(deliver.join("；"), 110));
  const gates = tidy(bullets(S["验收"], 2).map((b) => b.replace(/`/g, "")));
  if (gates.length) lines.push("验收：" + clampSentence(gates.join("；"), 150) + "。");
  const stop = clampSentence(firstBullet(S["卡住就停"]).replace(/`/g, ""), 120);
  if (stop) lines.push("卡住就停：" + stop);
  /* 收尾清理：只清「；，、」贴句号这种排版事故。
     不能连 `/` 一起清——路径尾巴（`imports/`）会被吃掉一个字符，变成假路径。 */
  return lines.join("\n").replace(/[；，、]+。/g, "。");
}

module.exports = {
  MAX_BRIEF,
  defaultTeamDir,
  parseCard,
  loadTeam,
  cardForMember,
  standardsBrief,
};
