"use strict";

/* 图账本自查 —— 门禁。
 *
 * 被守的事：`meta.cards` 写了几条，不等于「有几张图」，更不等于「这张图能复核」。
 * 第 47 轮实测到的现场：全箱 22 条记录里 2 条指向已删除的文件、20 张图没有 spec
 * （第 47 轮之前出图只走 `/tmp/*.json`），所以「可复核」是 0 张。而产品里
 * 「有图」这个判断，一直只看记录条数。
 *
 * 这里只测账本本身：四种状态（可复核 / 遗留 / 悬挂 / 不过闸 / 图字不符）分得清、
 * 不冒充、且**只读**——审计跑完，data 目录里一个字节都不许变。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const { auditArticle, auditBox, formatReport, writeSidecar, sidecarPath } = require(path.join(ROOT, "scripts/card_audit.js"));
const { renderCardsFromSpec, findChrome } = require(path.join(ROOT, "scripts/wx_cards.js"));
const { validateCard } = require(path.join(ROOT, "scripts/wx_card_spec.js"));

const results = [];
function ok(name, cond, detail) {
  results.push({ name, ok: Boolean(cond), detail: detail == null ? "" : String(detail) });
}
function eq(name, got, want) {
  ok(name, got === want, "got=" + JSON.stringify(got) + " want=" + JSON.stringify(want));
}

const FIXTURE = path.join(ROOT, "harness/evals/wechat/card-specs/arch-agent-loop.json");
const SPEC = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));

function tmpBox(id) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "card-audit-"));
  const dir = path.join(root, "wechat-mp", "articles", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id, title: "gate", cards: [] }) + "\n");
  fs.writeFileSync(path.join(dir, "draft.md"), "找题 定题 成稿 审稿 排版 贴图 —— 一条能跑完的链路，人点审稿、人点群发。\n");
  return { root, dir };
}

function hashTree(dir) {
  const h = crypto.createHash("sha1");
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n);
      const st = fs.statSync(p);
      if (st.isDirectory()) { h.update("D:" + p); walk(p); }
      else { h.update("F:" + p + ":" + st.size + ":"); h.update(fs.readFileSync(p)); }
    }
  };
  walk(dir);
  return h.digest("hex");
}

/* ---------- C1 出图同时落 spec 侧车 ---------- */
let rendered = null;
if (!findChrome()) {
  results.push({ name: "C1 出图落侧车", ok: true, skipped: true, detail: "SKIP：本机没有 Chrome，渲染层用 C2 的静态侧车覆盖" });
} else {
  const { root, dir } = tmpBox("gate-render");
  const spec = JSON.parse(JSON.stringify(SPEC));
  spec.id = "gate-render";
  spec.cards[0].name = "c1";
  rendered = renderCardsFromSpec(spec, { dataRoot: root });
  const png = rendered.cards && rendered.cards[0] && rendered.cards[0].path;
  ok("C1 渲染成功", rendered.ok === true && Boolean(png), JSON.stringify(rendered.cards && rendered.cards[0]));
  const side = png ? sidecarPath(png) : "";
  ok("C1b 侧车文件在 png 旁边", Boolean(side) && fs.existsSync(side), side);
  if (side && fs.existsSync(side)) {
    const raw = JSON.parse(fs.readFileSync(side, "utf8"));
    ok("C1c 侧车存的是「按什么画的」", raw && raw.card && raw.card.title === spec.cards[0].title, JSON.stringify(raw && raw.card && raw.card.title));
    ok("C1d 侧车过闸", validateCard(raw.card).ok === true, JSON.stringify(validateCard(raw.card).errors.slice(0, 2)));
    ok("C1e 侧车记了来源", /render/.test(String(raw.source || "")), String(raw.source));
  }
  fs.rmSync(root, { recursive: true, force: true });
}

/* ---------- C2 只读：审计不改 data ---------- */
{
  const { root, dir } = tmpBox("gate-ro");
  const png = path.join(dir, "cards", "ro.png");
  fs.mkdirSync(path.dirname(png), { recursive: true });
  fs.writeFileSync(png, "not-a-real-png");
  writeSidecar(png, SPEC.cards[0], { id: "gate-ro", source: "render" });
  const before = hashTree(root);
  auditBox({ dataRoot: root });
  eq("C2 审计前 data 树 hash 不变", hashTree(root), before);
  fs.rmSync(root, { recursive: true, force: true });
}

/* ---------- C3 悬挂：记录存、文件亡 ---------- */
{
  const { root, dir } = tmpBox("gate-dangling");
  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  fs.writeFileSync(path.join(dir, "cards", "there.png"), "x");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  meta.cards = [path.join(dir, "cards", "there.png"), path.join(dir, "cards", "gone.png")];
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta) + "\n");
  const a = auditArticle(dir);
  eq("C3 悬挂计数", a.counts.dangling, 1);
  eq("C3b 文件计数只数真在的", a.counts.files, 1);
  ok("C3c 悬挂那条标成 dangling", a.entries.some((e) => e.status === "dangling" && /gone/.test(e.file)));
  fs.rmSync(root, { recursive: true, force: true });
}

/* ---------- C4 遗留：图在、spec 没了，不许冒充可复核 ---------- */
{
  const { root, dir } = tmpBox("gate-legacy");
  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  const png = path.join(dir, "cards", "old.png");
  fs.writeFileSync(png, "x");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  meta.cards = [png];
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta) + "\n");
  const a = auditArticle(dir);
  eq("C4 遗留计数", a.counts.legacy, 1);
  eq("C4b 遗留不算可复核", a.counts.auditable, 0);
  fs.rmSync(root, { recursive: true, force: true });
}

/* ---------- C5 不过闸：侧车塞空壳 ---------- */
{
  const { root, dir } = tmpBox("gate-invalid");
  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  const png = path.join(dir, "cards", "hollow.png");
  fs.writeFileSync(png, "x");
  writeSidecar(png, { kind: "arch", title: "空壳测一下" }, { id: "gate-invalid" });
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  meta.cards = [png];
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta) + "\n");
  const a = auditArticle(dir);
  eq("C5 空壳侧车判不过闸", a.counts.invalid_spec, 1);
  ok("C5b 报出缺主流程", a.entries[0].errors.some((e) => e.field === "lines"), JSON.stringify(a.entries[0].errors.map((e) => e.field)));
  fs.rmSync(root, { recursive: true, force: true });
}

/* ---------- C6 图字不符 ---------- */
{
  const { root, dir } = tmpBox("gate-words");
  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  const png = path.join(dir, "cards", "w.png");
  fs.writeFileSync(png, "x");
  writeSidecar(png, SPEC.cards[0], { id: "gate-words" });
  fs.writeFileSync(path.join(dir, "draft.md"), "这篇正文只讲我换了键盘。\n");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  meta.cards = [png];
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta) + "\n");
  const a = auditArticle(dir);
  eq("C6 图字不符计数", a.counts.words_not_in_draft, 1);
  ok("C6b 报出正文没有的词", /正文里没有/.test((a.entries[0].coverage || {}).message || ""), (a.entries[0].coverage || {}).message);
  fs.rmSync(root, { recursive: true, force: true });
}

/* ---------- C7 可复核：有 spec、过闸、字也在 ---------- */
{
  const { root, dir } = tmpBox("gate-ok");
  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  const png = path.join(dir, "cards", "ok.png");
  fs.writeFileSync(png, "x");
  writeSidecar(png, SPEC.cards[0], { id: "gate-ok" });
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  meta.cards = [png];
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta) + "\n");
  /* 正文照抄卡上的词，模拟「图字一致」的那一篇。 */
  const card = SPEC.cards[0];
  const draft = [card.goal, card.summary].concat(String(card.lines), String(card.loop), String(card.outputs)).join("\n");
  fs.writeFileSync(path.join(dir, "draft.md"), draft + "\n");
  const a = auditArticle(dir);
  eq("C7 可复核计数", a.counts.auditable, 1);
  eq("C7b 可复核无问题", a.counts.problems, 0);
  fs.rmSync(root, { recursive: true, force: true });
}

/* ---------- C8 报告可读、计数齐全 ---------- */
{
  const { root, dir } = tmpBox("gate-report");
  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  fs.writeFileSync(path.join(dir, "cards", "gone.png"), "x");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  meta.cards = [path.join(dir, "cards", "gone.png"), path.join(dir, "cards", "missing.png")];
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta) + "\n");
  const r = auditBox({ dataRoot: root });
  eq("C8b 箱级 totals 汇总 2 条记录", r.totals.records, 2);
  const md = formatReport(r);
  ok("C8c 报告说清悬挂", /悬挂/.test(md) && /missing\.png/.test(md));
  ok("C8d 报告不说谎（有悬挂就不写「都没有问题」）", !/所有图记录都没有问题/.test(md));
  fs.rmSync(root, { recursive: true, force: true });
}

const pass = results.filter((r) => r.ok && !r.skipped).length;
const hard = results.filter((r) => !r.skipped).length;
const fail = hard - pass;
for (const r of results) {
  if (!r.ok) process.stdout.write("FAIL " + r.name + " :: " + r.detail + "\n");
  else if (r.skipped) process.stdout.write("SKIP " + r.name + " :: " + r.detail + "\n");
}
process.stdout.write("prove_card_audit: " + pass + "/" + hard + " 通过" + (fail ? "，" + fail + " 失败" : "") + "\n");
process.exit(fail ? 1 : 0);
