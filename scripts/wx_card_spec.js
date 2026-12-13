"use strict";

/* 出图前的 spec 闸：空壳 spec 不许渲成「成功」。
 *
 * 为什么需要它：`renderCardsFromSpec` 只认「有没有 id、cards 是否非空」，
 * 于是 `{kind:"arch", title:"空壳测一下"}` 也会 exit 0 —— 渲出一张 1080×1760、
 * 内容只占顶部 1/5、底部大半是空蓝块、目标框里写着「用户目标」占位词的图，
 * 并且 `ok:true`、写进 `meta.cards`，后面 `drafts --check` 会把它算成「有图」。
 * 这类「看起来成了」的产物比失败更贵：它会一路穿到草稿箱，人点开才发现不对。
 *
 * 所以出图这件事拆成两段：
 *   1) 先校验要画的东西够不够（字段齐、长度装得下、没有占位词）；
 *   2) 再渲染。校验不过就不渲、不写 meta，报清楚缺哪一行。
 *
 * 长度上限不是拍脑袋，也不是「凭感觉短一点」：先拿已经渲出来、人看过的三张真卡
 * 量了一遍（`/tmp/arch-agent-loop|thin-shell|zero-topics.json`），把它们的字数当基准线
 * ——能过闸的必须包含这三张，否则闸比现实更严，只会逼人绕过它。
 * 上限＝实测最大值再留一点余量；「快装不下」的那档只报 warn，不拦。
 *
 * 第三件事：图上每个词都要能在正文里找到（`coverage`）。这是稿子自己写的承诺
 * ——「图上的字全部来自正文，没有额外加料」。以前只有人肉核；现在能机器核：
 * 写真名/句子，正文里没有这条，就是「图字不符」，该退回改正文。
 */

const LIMITS = {
  title: 22,
  accent: 12,
  lead: 40,
  goalName: 14,
  goalDesc: 30,
  lineName: 12,
  lineDesc: 28,
  chipName: 10,
  chipDesc: 30,
  outName: 12,
  outDesc: 20,
  summary: 48,
  linesMin: 4,
  linesMax: 8,
  loopMax: 3,
  outsMin: 1,
  outsMax: 2,
  bulletsMin: 2,
  bulletsMax: 4,
};

/* 「快装不下」的那档：只提醒，不拦。真卡里最长一条 chip 说明是 28 字，
 * 渲出来是一行，所以 24 字以上报 warn 是提醒换行风险，不是判死。 */
const SOFT = {
  chipDesc: 24,
  lineDesc: 24,
  summary: 42,
};

/* 骨架里用来标「这里还没填」的记号。校验器见到它就判 missing，
 * 所以骨架能生成、但绝不能直接拿去渲。 */
const HOLE = "（待补）";

/* 编辑器/模型爱写的占位词。它们上不了图。 */
const PLACEHOLDER = [/待补/, /待填/, /TODO/i, /TBD/i, /占位/, /xxx/i, /\.\.\.$/, /…$/];

/* 与渲染器同一套解析口径：数组也认，行内 `名字|说明` 也认。
 * 校验必须看「最后真正画出来的那几个字」，不是原始 JSON 长什么样。 */
function asLines(v) {
  if (Array.isArray(v)) return v.map((x) => String(x == null ? "" : x).trim()).filter(Boolean).join("\n");
  return String(v == null ? "" : v);
}

function splitRows(text, max) {
  return String(text || "").split(/\r?\n+/).map((x) => x.trim()).filter(Boolean).slice(0, max);
}

function rawRows(v) {
  return String(asLines(v) || "").split(/\r?\n+/).map((x) => x.trim()).filter(Boolean);
}

function pairs(v, max) {
  return splitRows(asLines(v), max).map((line) => {
    const i = line.indexOf("|");
    if (i < 0) return { name: line, desc: "" };
    return { name: line.slice(0, i).trim(), desc: line.slice(i + 1).trim() };
  }).filter((n) => n.name);
}

const len = (s) => [...String(s == null ? "" : s)].length;

function isPlaceholder(s) {
  const t = String(s == null ? "" : s);
  if (t.includes(HOLE)) return true;
  return PLACEHOLDER.some((re) => re.test(t));
}

function pushErr(errors, field, code, message, extra) {
  errors.push(Object.assign({ field, code, message }, extra || {}));
}

/* 一行一行查：名字必须有、不超长、不是占位词；说明同理但可以没有。 */
function checkPair(errors, warnings, field, pair, nameMax, descMax, softDesc) {
  if (!pair || !pair.name) {
    pushErr(errors, field, "missing_field", "这一行没有名字");
    return;
  }
  if (isPlaceholder(pair.name)) pushErr(errors, field, "placeholder", "还是占位词，没写真内容：" + pair.name);
  if (len(pair.name) > nameMax) {
    pushErr(errors, field, "too_long", "名字 " + len(pair.name) + " 字，图上装不下（上限 " + nameMax + "）：" + pair.name);
  }
  if (pair.desc) {
    if (isPlaceholder(pair.desc)) pushErr(errors, field, "placeholder", "说明还是占位词：" + pair.desc);
    if (len(pair.desc) > descMax) {
      pushErr(errors, field, "too_long", "说明 " + len(pair.desc) + " 字（上限 " + descMax + "）：" + pair.desc);
    } else if (softDesc && len(pair.desc) > softDesc) {
      warnings.push({ field, code: "near_limit", message: "说明 " + len(pair.desc) + " 字，快到换行边界（" + softDesc + " 起要留意）：" + pair.desc });
    }
  }
}

function validateArch(spec) {
  const errors = [];
  const warnings = [];

  const title = String(spec.title || "").trim();
  if (!title) pushErr(errors, "title", "missing_field", "标题为空");
  else {
    if (isPlaceholder(title)) pushErr(errors, "title", "placeholder", "标题是占位词：" + title);
    if (len(title) > LIMITS.title) pushErr(errors, "title", "too_long", "标题 " + len(title) + " 字（上限 " + LIMITS.title + "）：" + title);
  }

  /* 强调词不是必填：模板不点红也画得出来。但「点了却不在标题里」是硬错
   * ——那是想强调一个图上根本不存在的词。空着只提醒一声，别逼人硬凑一个。 */
  const accent = String(spec.accent || "").trim();
  if (!accent) warnings.push({ field: "accent", code: "missing_field", message: "没点强调词：标题里最好有一处红，给读者一个抓手" });
  else if (title && !title.includes(accent)) {
    pushErr(errors, "accent", "accent_not_in_title", "强调词「" + accent + "」不在标题里，画不出来");
  }

  const lead = String(spec.lead || "").trim();
  if (!lead) warnings.push({ field: "lead", code: "missing_field", message: "没有引导句：光有图没有一句话，读者不知道看什么" });
  else if (len(lead) > LIMITS.lead) {
    pushErr(errors, "lead", "too_long", "引导句 " + len(lead) + " 字（上限 " + LIMITS.lead + "）");
  }

  const goal = pairs(spec.goal, 1)[0];
  if (!goal) pushErr(errors, "goal", "missing_field", "没有目标框：这张图在替谁解决什么");
  else checkPair(errors, warnings, "goal", goal, LIMITS.goalName, LIMITS.goalDesc);

  const nodes = pairs(spec.lines, LIMITS.linesMax);
  if (!nodes.length) {
    pushErr(errors, "lines", "missing_field", "主流程一行都没有：图会渲成一个空色块");
  } else if (nodes.length < LIMITS.linesMin) {
    pushErr(errors, "lines", "too_few", "主流程只有 " + nodes.length + " 步（至少要 " + LIMITS.linesMin + " 步才算一条链路）");
  }
  nodes.forEach((n, i) => checkPair(errors, warnings, "lines[" + (i + 1) + "]", n, LIMITS.lineName, LIMITS.lineDesc, SOFT.lineDesc));
  /* 渲染器只画前 8 步，第 9 步会被**静默丢掉** —— 图上少一步，正文里还在讲，
   * 就是「图字不符」。这种静默截断一律当错，不许「渲出来了就算成」。 */
  if (rawRows(spec.lines).length > LIMITS.linesMax) {
    pushErr(errors, "lines", "too_many", "主流程写了 " + rawRows(spec.lines).length + " 步，图上只画前 " + LIMITS.linesMax + " 步，后面的会被悄悄丢掉");
  }

  const loop = pairs(spec.loop, LIMITS.loopMax);
  loop.forEach((c, i) => checkPair(errors, warnings, "loop[" + (i + 1) + "]", c, LIMITS.chipName, LIMITS.chipDesc, SOFT.chipDesc));
  if (rawRows(spec.loop).length > LIMITS.loopMax) {
    pushErr(errors, "loop", "too_many", "循环写了 " + rawRows(spec.loop).length + " 个 chip，图上只放 " + LIMITS.loopMax + " 个");
  }
  if (loop.length === 1) {
    warnings.push({ field: "loop", code: "single_chip", message: "循环只有一个 chip：两条（怎么不过 → 退到哪）才讲得清" });
  }

  const at = Number(spec.loop_at);
  if (loop.length) {
    if (!Number.isFinite(at) || at < 1) {
      warnings.push({ field: "loop_at", code: "default_loop_at", message: "没写 loop_at，循环会挂在倒数第二步之后" });
    } else if (nodes.length && at >= nodes.length) {
      pushErr(errors, "loop_at", "loop_at_out_of_range", "loop_at=" + at + " 落在最后一步之后，循环会掉出主流程（应在 1.." + (nodes.length - 1) + "）");
    }
  }

  const outs = pairs(spec.outputs, LIMITS.outsMax);
  if (!outs.length) pushErr(errors, "outputs", "missing_field", "没有出口：这张图通向哪");
  outs.forEach((o, i) => checkPair(errors, warnings, "outputs[" + (i + 1) + "]", o, LIMITS.outName, LIMITS.outDesc));
  if (rawRows(spec.outputs).length > LIMITS.outsMax) {
    pushErr(errors, "outputs", "too_many", "出口写了 " + rawRows(spec.outputs).length + " 个，图上只放 " + LIMITS.outsMax + " 个");
  }

  const summary = String(spec.summary || "").trim();
  if (!summary) pushErr(errors, "summary", "missing_field", "没有总结条：一句话收口");
  else {
    if (isPlaceholder(summary)) pushErr(errors, "summary", "placeholder", "总结是占位词：" + summary);
    if (len(summary) > LIMITS.summary) pushErr(errors, "summary", "too_long", "总结 " + len(summary) + " 字（上限 " + LIMITS.summary + "）：" + summary);
    else if (len(summary) > SOFT.summary) warnings.push({ field: "summary", code: "near_limit", message: "总结 " + len(summary) + " 字，会折两行（" + SOFT.summary + " 起要留意）" });
  }

  return { ok: errors.length === 0, errors, warnings };
}

function validateCover(spec) {
  const errors = [];
  const warnings = [];
  const title = String(spec.title || "").trim();
  if (!title) pushErr(errors, "title", "missing_field", "封面没有标题");
  else if (len(title) > LIMITS.title) pushErr(errors, "title", "too_long", "标题 " + len(title) + " 字（上限 " + LIMITS.title + "）");
  const lead = String(spec.lead || "").trim();
  if (!lead) pushErr(errors, "lead", "missing_field", "封面没有引导句");
  else if (len(lead) > LIMITS.lead * 2) pushErr(errors, "lead", "too_long", "引导句 " + len(lead) + " 字（上限 " + LIMITS.lead * 2 + "）");
  const bullets = splitRows(asLines(spec.bullets), LIMITS.bulletsMax);
  if (bullets.length < LIMITS.bulletsMin) pushErr(errors, "bullets", "too_few", "封面要点至少 " + LIMITS.bulletsMin + " 条，现在 " + bullets.length + " 条");
  bullets.forEach((b, i) => {
    if (isPlaceholder(b)) pushErr(errors, "bullets[" + (i + 1) + "]", "placeholder", "要点是占位词：" + b);
    if (len(b) > 28) pushErr(errors, "bullets[" + (i + 1) + "]", "too_long", "要点 " + len(b) + " 字（上限 28）：" + b);
  });
  return { ok: errors.length === 0, errors, warnings };
}

function validatePoint(spec) {
  const errors = [];
  const warnings = [];
  const head = String(spec.head || "").trim();
  if (!head) pushErr(errors, "head", "missing_field", "要点卡没有小标题");
  else if (len(head) > 20) pushErr(errors, "head", "too_long", "小标题 " + len(head) + " 字（上限 20）");
  const body = String(spec.body || "").trim();
  if (!body) pushErr(errors, "body", "missing_field", "要点卡没有正文");
  else if (len(body) < 30) warnings.push({ field: "body", code: "too_short", message: "正文只有 " + len(body) + " 字，一张卡讲不清一件事" });
  else if (len(body) > 260) pushErr(errors, "body", "too_long", "要点卡正文 " + len(body) + " 字（上限 260）");
  return { ok: errors.length === 0, errors, warnings };
}

function validateEnd(spec) {
  const errors = [];
  const warnings = [];
  const title = String(spec.title || "").trim();
  if (!title) pushErr(errors, "title", "missing_field", "收尾卡没有标题");
  else if (len(title) > 24) pushErr(errors, "title", "too_long", "标题 " + len(title) + " 字（上限 24）");
  const body = String(spec.body || "").trim();
  if (!body) pushErr(errors, "body", "missing_field", "收尾卡没有正文");
  else if (len(body) > 120) pushErr(errors, "body", "too_long", "收尾卡正文 " + len(body) + " 字（上限 120）");
  return { ok: errors.length === 0, errors, warnings };
}

/* 单张卡：先规整 kind（和渲染器同口径：认不出的一律当 cover），再按类校验。 */
function validateCard(spec) {
  const s = spec && typeof spec === "object" ? spec : {};
  const raw = String(s.kind || "cover");
  const kind = raw === "point" ? "point" : raw === "end" ? "end" : (raw === "map" || raw === "arch") ? "arch" : "cover";
  const r = kind === "arch" ? validateArch(s) : kind === "point" ? validatePoint(s) : kind === "end" ? validateEnd(s) : validateCover(s);
  return Object.assign({ kind }, r);
}

/* 整份 spec：一处不过就整份不过。渲染器/CLI 只给第一个失败的卡，但要把
 * 所有卡的问题一次说全，别让人改一版渲一次。
 * 骨架（还没填的）单独收成一条：读「还差这几位」比读 12 条「还是占位词」有用。 */
function validateSpec(spec) {
  const cards = Array.isArray(spec && spec.cards) ? spec.cards : [];
  const id = String((spec && spec.id) || "").trim();
  let errors = [];
  const warnings = [];
  if (!id) errors.push({ field: "id", code: "missing_field", message: "缺 id（文章目录名）" });
  if (!cards.length) errors.push({ field: "cards", code: "missing_field", message: "cards 是空的" });
  const per = cards.map((c, i) => {
    const v = validateCard(c);
    for (const e of v.errors) errors.push(Object.assign({ card: i, kind: v.kind }, e));
    for (const w of v.warnings) warnings.push(Object.assign({ card: i, kind: v.kind }, w));
    return { index: i, kind: v.kind, name: String((c && c.name) || ""), ok: v.ok };
  });

  const holeFields = errors.filter((e) => e.code === "placeholder" && String(e.message).includes(HOLE));
  if (holeFields.length) {
    const names = [...new Set(holeFields.map((e) => e.field))];
    errors = errors.filter((e) => !holeFields.includes(e));
    errors.unshift({
      card: holeFields[0].card, kind: holeFields[0].kind, field: "(skeleton)", code: "spec_incomplete",
      message: "骨架还没填：" + names.join("、") + " —— 照着正文把这几个位填掉再出图（骨架只借形状，不借内容）",
    });
    per.forEach((p) => { if (p.index === holeFields[0].card) p.ok = false; });
  }
  return { ok: errors.length === 0, id, cards: per, errors, warnings };
}

/* plan 的骨架：结构齐全、内容留洞。洞用 HOLE 标出来，
 * 所以骨架天然过不了校验 —— 想渲，先照着正文把字填进去。 */
function skeleton(topic) {
  const t = topic || {};
  const title = String(t.title || "").trim();
  /* 强调词怎么挑：先认数字（「6 步」「90 分钟」这类最有抓力），
   * 再认结果词（项目的稿子反复落到这几个词上），
   * 都没有就空着——空着比点一个莫名其妙的词强。 */
  const RESULT_WORDS = ["一张图", "待发", "薄壳", "回滚", "草稿箱", "0 条", "卡在 0", "审批", "发表"];
  const pickAccent = () => {
    const m = title.match(/[0-9]+/);
    if (m) return m[0];
    for (const w of RESULT_WORDS) if (title.includes(w)) return w;
    return "";
  };
  return {
    kind: "arch",
    title,
    accent: pickAccent(),
    lead: HOLE,
    goal: "用户目标|" + HOLE,
    lines: [
      "第1步|" + HOLE,
      "第2步|" + HOLE,
      "第3步|" + HOLE,
      "第4步|" + HOLE,
      "第5步|" + HOLE,
    ],
    loop: ["不过|" + HOLE],
    loop_at: 3,
    outputs: ["出口|" + HOLE],
    summary: HOLE,
    holes: ["lead", "goal", "lines[*]", "loop", "outputs", "summary"],
    from_topic: t.topic_id || t.id || "",
  };
}

/* 图上每个词都要在正文里找得到。
 * 只查「名词性」的位（步骤名、目标、出口、总结、循环 chip 的名字），
 * 不查说明文字 —— 说明允许是正文的压缩，不是原文照抄。 */
function normalize(s) {
  return String(s == null ? "" : s).replace(/[\s，,。.：:；;、「」“”"'（）()【】\-—–·|]/g, "").toLowerCase();
}

function coverage(card, draftText) {
  const text = normalize(draftText);
  if (!text) return { ok: false, code: "no_draft", checked: 0, misses: [], message: "没有正文可比" };
  const items = [];
  const g = pairs(card.goal, 1)[0];
  if (g) items.push({ field: "goal", text: g.name });
  pairs(card.lines, LIMITS.linesMax).forEach((n, i) => items.push({ field: "lines[" + (i + 1) + "]", text: n.name }));
  pairs(card.loop, LIMITS.loopMax).forEach((c, i) => items.push({ field: "loop[" + (i + 1) + "]", text: c.name }));
  pairs(card.outputs, LIMITS.outsMax).forEach((o, i) => items.push({ field: "outputs[" + (i + 1) + "]", text: o.name }));
  /* 两档判：**原话**在正文里没有，但开头至少一半能在正文里找到（「三端入口」对「三端」、
     「审稿点头」对「人点审稿」）—— 这叫措辞不同，不是图字不符。只有连一个字都对不上
     才算真的不符。混成一档会让工具天天喊狼来了，最后没人看它。 */
  const misses = [];
  const near = [];
  for (const it of items) {
    const n = normalize(it.text);
    if (!n) continue;
    if (text.includes(n)) continue;
    let hit = 0;
    for (let k = n.length - 1; k >= 2; k--) {
      if (text.includes(n.slice(0, k))) { hit = k; break; }
    }
    if (hit && hit / n.length >= 0.5) near.push(Object.assign({ hit, ratio: Number((hit / n.length).toFixed(2)) }, it));
    else misses.push(it);
  }
  const code = misses.length ? "words_not_in_draft" : near.length ? "wording_diff" : "ok";
  return {
    ok: misses.length === 0,
    code,
    checked: items.length,
    misses,
    near,
    message: misses.length
      ? "图上有 " + misses.length + " 个词正文里没有：" + misses.map((m) => m.field + "「" + m.text + "」").join("、") + " —— 按稿子的规矩，退回改正文，不要改图"
      : near.length
        ? "图上 " + near.length + " 个词是正文的改写，不是原话：" + near.map((m) => m.field + "「" + m.text + "」").join("、") + "（能对上开头，不算不符）"
        : "图上的 " + items.length + " 个词都能在正文里找到",
  };
}

module.exports = {
  LIMITS, HOLE, validateCard, validateSpec, validateArch, skeleton, coverage,
  normalize, isPlaceholder, asLines, pairs,
};

if (require.main === module) {
  const fs = require("fs");
  const file = process.argv[2] || "";
  if (!file) {
    process.stdout.write("usage: node scripts/wx_card_spec.js <spec.json> [--draft <draft.md>] [--skeleton --title <t>]\n");
    process.exit(2);
  }
  if (process.argv.includes("--skeleton")) {
    const i = process.argv.indexOf("--title");
    process.stdout.write(JSON.stringify({ id: "", cards: [skeleton({ title: i > 0 ? process.argv[i + 1] : "" })] }, null, 2) + "\n");
    process.exit(0);
  }
  const spec = JSON.parse(fs.readFileSync(file, "utf8"));
  const r = validateSpec(spec);
  const di = process.argv.indexOf("--draft");
  if (di > 0 && process.argv[di + 1] && fs.existsSync(process.argv[di + 1])) {
    const draft = fs.readFileSync(process.argv[di + 1], "utf8");
    r.coverage = (spec.cards || []).map((c, i) => Object.assign({ card: i }, coverage(c, draft)));
  }
  process.stdout.write(JSON.stringify(r, null, 2) + "\n");
  process.exit(r.ok ? 0 : 2);
}
