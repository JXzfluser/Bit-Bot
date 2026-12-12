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

function main() {
  const specFile = process.argv[2] || process.env.WX_CARDS_SPEC;
  if (!specFile) return fail("missing_spec", "usage: node scripts/wx_cards.js <spec.json>");
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
  } catch (err) {
    return fail("bad_spec", String((err && err.message) || err));
  }
  const id = String(spec.id || "").trim();
  const cards = Array.isArray(spec.cards) ? spec.cards : [];
  if (!id || !cards.length) return fail("bad_spec", "id and cards[] are required");

  const chrome = findChrome();
  if (!chrome) return fail("no_chrome", "Chrome/Chromium not found; set BITBOT_CHROME_BIN");

  const dir = path.join(ROOT, "data", "wechat-mp", "articles", id);
  const metaFile = path.join(dir, "meta.json");
  if (!fs.existsSync(metaFile)) return fail("no_article", "meta.json not found: " + metaFile);
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  } catch (err) {
    return fail("bad_meta", String((err && err.message) || err));
  }

  const out = [];
  for (const raw of cards) {
    const s = Object.assign({}, raw);
    const kind = s.kind === "point" ? "point" : s.kind === "end" ? "end" : "cover";
    const name = String(s.name || kind + "-" + Date.now()).replace(/[^\w.\-\u4e00-\u9fa5]/g, "-");
    const file = path.join(dir, "cards", name.endsWith(".png") ? name : name + ".png");
    delete s.name;
    let r;
    try {
      r = renderWithChrome(chrome, renderCard(Object.assign({}, s, { kind })).html,
        1080, kind === "end" ? 1080 : 1440, file);
    } catch (err) {
      r = { ok: false, error: String((err && err.message) || err) };
    }
    out.push(Object.assign({ name: path.basename(file), kind }, r));
    if (r.ok) {
      const list = Array.isArray(meta.cards) ? meta.cards : [];
      if (!list.includes(r.path)) list.push(r.path);
      meta.cards = list;
    }
  }
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
  process.stdout.write(JSON.stringify({ ok: out.every((x) => x.ok), cards: out }) + "\n");
  process.exit(out.every((x) => x.ok) ? 0 : 1);
}

main();
