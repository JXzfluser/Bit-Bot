"use strict";

/* 贴图批渲染入口（纯 Node，不依赖 Electron）。
 *
 * 为什么不用 Electron：桌面端 `wechat_mp action=card` 一次只出一张，且只能在
 * 应用进程里跑；每天一套四张时，命令行/定时任务没有可复用入口。这里直接复用
 * 同一个 `hosts/shared/wx_card.js` 生成 HTML，再用本机 Chrome 无头截图。
 * 模板、尺寸、字体与桌面端一致；区别只是渲染器从离屏 BrowserWindow 换成
 * Chrome headless，便于脚本和 CI 调用。
 *
 * 用法：
 *   node scripts/wx_cards.js <spec.json>
 *
 * spec.json：
 *   { "id": "20261212-...", "cards": [
 *       { "kind": "cover", "name": "cover-01", "title": "...", "lead": "...",
 *         "bullets": ["...", "...", "..."], "account": "...", "date": "..." },
 *       { "kind": "point", "name": "point-01", "head": "...", "body": "...",
 *         "index": 1, "total": 2 },
 *       { "kind": "end", "name": "end-01", "title": "...", "body": "..." }
 *   ] }
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { renderCard } = require("../hosts/shared/wx_card");
const { validateCard } = require("./wx_card_spec.js");
const { writeSidecar } = require("./card_audit.js");

const ROOT = path.resolve(__dirname, "..");
const CHROME_CANDIDATES = [
  process.env.BITBOT_CHROME_BIN,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);

function fail(code, message) {
  process.stdout.write(JSON.stringify({ ok: false, code, message }) + "\n");
  process.exit(1);
}

function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.length < 24 || b.toString("ascii", 1, 4) !== "PNG") return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  return "";
}

function renderWithChrome(chrome, html, width, height, outFile) {
  const tmp = path.join(os.tmpdir(), "bitbot-card-" + process.pid + "-" + Date.now() + ".html");
  fs.writeFileSync(tmp, html, "utf8");
  try {
    execFileSync(chrome, [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--window-size=" + width + "," + height,
      "--screenshot=" + outFile,
      "file://" + tmp,
    ], { stdio: "pipe", timeout: 60000 });
  } finally {
    try { fs.unlinkSync(tmp); } catch (_) { /* 已删 */ }
  }
  const size = pngSize(outFile);
  if (!size) return { ok: false, error: "capture_empty" };
  if (size.width !== width || size.height !== height) {
    return { ok: false, error: "capture_size", got: size, want: { width, height } };
  }
  return { ok: true, path: outFile, width, height, bytes: fs.statSync(outFile).size };
}

/**
 * 按 spec 批渲贴图并写回 meta.cards。
 *
 * 出图前先过 `wx_card_spec.validateCard`：空壳 spec 渲出来的不是图，是一个
 * 「看起来成功」的空色块（1080×1760、内容只占顶部、目标框里写着「用户目标」），
 * 而且会被记进 meta.cards —— 后面复查会被算成「有图」。这类产物代价最高，
 * 所以默认**不渲、不写 meta**，只把缺哪一行报清楚。`opts.force` 才放行。
 *
 * @param {object} spec `{ id, cards: [...] }`
 * @param {{ dataRoot?: string, force?: boolean }} [opts]
 * @returns {{ ok: boolean, code?: string, message?: string, cards?: object[] }}
 */
function renderCardsFromSpec(spec, opts = {}) {
  const id = String((spec && spec.id) || "").trim();
  const cards = Array.isArray(spec && spec.cards) ? spec.cards : [];
  if (!id || !cards.length) {
    return { ok: false, code: "bad_spec", message: "id and cards[] are required" };
  }

  /* 先校验，全部过了才找浏览器：校验不过连 Chrome 都不用起，
   * 报错也不该因为「本机没装 Chrome」而变成另一个原因。 */
  const force = Boolean(opts.force);
  const checked = cards.map((c) => {
    const v = validateCard(c);
    return { card: c, kind: v.kind, errors: v.errors, warnings: v.warnings, ok: v.ok || force };
  });
  const invalid = checked.filter((c) => !c.ok);
  if (invalid.length) {
    return {
      ok: false,
      code: "spec_invalid",
      message: "有 " + invalid.length + " 张卡还没填好，没有出图：" +
        invalid.map((c) => "第 " + (checked.indexOf(c) + 1) + " 张缺 " + c.errors.map((e) => e.field).join("/")).join("；"),
      cards: checked.map((c, i) => ({
        index: i, kind: c.kind, ok: c.ok, code: c.ok ? null : "spec_invalid", errors: c.errors, warnings: c.warnings,
      })),
    };
  }

  const chrome = findChrome();
  if (!chrome) {
    return { ok: false, code: "no_chrome", message: "Chrome/Chromium not found; set BITBOT_CHROME_BIN" };
  }

  const dataRoot = opts.dataRoot || path.join(ROOT, "data");
  const dir = path.join(dataRoot, "wechat-mp", "articles", id);
  const metaFile = path.join(dir, "meta.json");
  if (!fs.existsSync(metaFile)) {
    return { ok: false, code: "no_article", message: "meta.json not found: " + metaFile };
  }
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  } catch (err) {
    return { ok: false, code: "bad_meta", message: String((err && err.message) || err) };
  }

  fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
  const out = [];
  for (const item of checked) {
    const raw = item.card;
    const s = Object.assign({}, raw);
    const name = String(s.name || (s.kind || "cover") + "-" + Date.now()).replace(/[^\w.\-\u4e00-\u9fa5]/g, "-");
    const file = path.join(dir, "cards", name.endsWith(".png") ? name : name + ".png");
    delete s.name;
    let r;
    let kind = s.kind || "cover";
    try {
      const rendered = renderCard(s);
      kind = rendered.kind;
      r = renderWithChrome(chrome, rendered.html, rendered.width, rendered.height, file);
    } catch (err) {
      r = { ok: false, error: String((err && err.message) || err) };
    }
    out.push(Object.assign({ name: path.basename(file), kind }, r));
    if (r.ok) {
      const list = Array.isArray(meta.cards) ? meta.cards : [];
      if (!list.includes(r.path)) list.push(r.path);
      meta.cards = list;
      /* 图存下的同时把「按什么画的」存下来（`X.spec.json`）：
       * 第 47 轮之前 spec 只活在 /tmp，图在、账没了，后面既复核不了也重画不了。 */
      const side = writeSidecar(r.path, s, { id });
      out[out.length - 1].spec = side;
    }
  }
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
  const warns = [];
  checked.forEach((c, i) => { for (const w of c.warnings || []) warns.push(Object.assign({ card: i }, w)); });
  return { ok: out.every((x) => x.ok), forced: force, cards: out, warnings: warns };
}

function main() {
  const specFile = process.argv[2] || process.env.WX_CARDS_SPEC;
  if (!specFile) return fail("missing_spec", "usage: node scripts/wx_cards.js <spec.json> [--check] [--force]");
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
  } catch (err) {
    return fail("bad_spec", String((err && err.message) || err));
  }
  const { validateSpec } = require("./wx_card_spec.js");
  if (process.argv.includes("--check")) {
    const v = validateSpec(spec);
    process.stdout.write(JSON.stringify(v) + "\n");
    if (!v.ok) process.exit(2);
    return;
  }
  const result = renderCardsFromSpec(spec, { force: process.argv.includes("--force") });
  process.stdout.write(JSON.stringify(result) + "\n");
  if (!result.ok) process.exit(1);
}

module.exports = { renderCardsFromSpec, findChrome, renderWithChrome };

if (require.main === module) main();
