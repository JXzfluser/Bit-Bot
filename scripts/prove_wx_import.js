"use strict";

/**
 * prove_wx_import.js — 后台导出的那张表，真的能读进来。
 *
 * 为什么这条门禁必须有：运营回路的入口是「人从公众号后台导一张表」。真文件是
 * .xlsx（zip + XML），中文后台的 CSV 还常是 GBK，表尾带一行「全部」汇总；而
 * 老实现只认「UTF-8 文本 + 逗号 + 固定列序」。也就是说，链路不是「分析不准」，
 * 是**在第 0 步就一行都读不进来**。这里用真文件形状把这件事钉住：
 *
 *   W-90  .xlsx（deflate + sharedStrings）能读出表头与行
 *   W-91  GBK 的 .csv 不被读成乱码，引号里的逗号不切列
 *   W-92  「全部」汇总行不进库，表头按人话字段认（标题/时间/阅读/分享）
 *   W-93  导入后 history.json 的形状与数量对
 *   W-94  导入 → insight：中位数、最好/最差、发布间隔真的算出来
 *   W-95  没有阅读列 → 明确说「没读到阅读数」，不拿 0 冒充
 *   W-96  老版 .xls → 直说另存为 .xlsx，不假装成功
 *   W-97  空文件 / 坏文件 → 有 code 有人话
 *   W-98  48001 的提示是可执行步骤（后台路径 + 命令），不是一句「没权限」
 *
 * 不装依赖：zip 用 zlib 自己拼，GBK 用静态字节（真导出表里那几行的字节）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const ROOT = path.resolve(__dirname, "..");
const { createWechatInsight } = require(path.join(ROOT, "hosts/shared/wechat_insight.js"));

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass += 1;
    console.log("ok", name);
  } else {
    fail += 1;
    console.error("FAIL", name, detail == null ? "" : detail);
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prove-wx-import-"));

/* ---------- 极简 zip 打包（deflate 压缩，xlsx 就用这个） ---------- */

function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const raw = Buffer.from(f.data, "utf8");
    const comp = zlib.deflateRawSync(raw);
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(0, 14);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(name.length, 26);
    lfh.writeUInt16LE(0, 28);
    locals.push(lfh, name, comp);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(0, 16);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(name.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    centrals.push(cdh, name);
    offset += 30 + name.length + comp.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(locals), cdBuf, eocd]);
}

/* ---------- 真导出表的形状：标题 / 发表时间 / 阅读次数 / 分享次数 ---------- */

function buildXlsx(file) {
  const header = ["标题", "发表时间", "阅读次数", "分享次数"];
  const data = [
    ["草稿箱堆了 9 篇，5 篇是裸稿", "2026-12-12", 186, 7],
    ["一张图看懂 Agent 怎么跑完一件事", "2026-12-11", 342, 19],
    ["6 步从找题走到待发", "2026-12-10", 97, 3],
    ["全部", "", 625, 29],
  ];
  const strings = [];
  const sidx = (s) => {
    if (strings.indexOf(s) < 0) strings.push(s);
    return strings.indexOf(s);
  };
  const cell = (ref, v) =>
    typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="s"><v>${sidx(v)}</v></c>`;
  const rows = [];
  const cols = ["A", "B", "C", "D"];
  rows.push('<row r="1">' + cols.map((c, i) => cell(c + "1", header[i])).join("") + "</row>");
  data.forEach((line, n) => {
    const r = n + 2;
    rows.push(`<row r="${r}">` + cols.map((c, i) => cell(c + r, line[i])).join("") + "</row>");
  });
  const sheet =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    rows.join("") +
    "</sheetData></worksheet>";
  const ss =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' +
    strings.length +
    '" uniqueCount="' +
    strings.length +
    '">' +
    strings.map((s) => "<si><t>" + s + "</t></si>").join("") +
    "</sst>";
  const wb =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="图文分析" sheetId="1" r:id="rId1"/></sheets></workbook>';
  const rels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>';
  const ct =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>';
  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
  const buf = makeZip([
    { name: "[Content_Types].xml", data: ct },
    { name: "_rels/.rels", data: rootRels },
    { name: "xl/workbook.xml", data: wb },
    { name: "xl/_rels/workbook.xml.rels", data: rels },
    { name: "xl/worksheets/sheet1.xml", data: sheet },
    { name: "xl/sharedStrings.xml", data: ss },
  ]);
  fs.writeFileSync(file, buf);
}

/* 真 GBK 导出的字节（标题里带中文逗号、字段带引号、末尾一行「全部」） */
const GBK_BYTES = [
  177, 234, 204, 226, 44, 183, 162, 177, 237, 202, 177, 188, 228, 44, 212, 196, 182, 193, 180, 206, 202, 253, 44, 183,
  214, 207, 237, 180, 206, 202, 253, 13, 10, 34, 178, 221, 184, 229, 207, 228, 182, 209, 193, 203, 32, 57, 32, 198,
  170, 163, 172, 53, 32, 198, 170, 202, 199, 194, 227, 184, 229, 34, 44, 50, 48, 50, 54, 45, 49, 50, 45, 49, 50, 44,
  49, 56, 54, 44, 55, 13, 10, 34, 210, 187, 213, 197, 205, 188, 191, 180, 182, 174, 32, 65, 103, 101, 110, 116, 32,
  212, 245, 195, 180, 197, 220, 205, 234, 210, 187, 188, 254, 202, 194, 34, 44, 50, 48, 50, 54, 45, 49, 50, 45, 49,
  49, 44, 51, 52, 50, 44, 49, 57, 13, 10, 200, 171, 178, 191, 44, 44, 54, 50, 53, 44, 50, 57,
];

/* ---------- W-90/W-91/W-92: 读表 ---------- */

const tableImport = require(path.join(ROOT, "hosts/shared/table_import.js"));
const xlsxPath = path.join(tmp, "图文分析.xlsx");
buildXlsx(xlsxPath);

{
  const t = tableImport.readTable(xlsxPath);
  check("W-90 .xlsx 能读出表头与行", t.ok && t.format === "xlsx" && Array.isArray(t.rows) && t.rows.length === 5, JSON.stringify({ ok: t.ok, format: t.format, rows: t.rows && t.rows.length }));
  check("W-90b sharedStrings 解出中文表头", t.ok && JSON.stringify(t.rows[0]) === JSON.stringify(["标题", "发表时间", "阅读次数", "分享次数"]), t.ok ? JSON.stringify(t.rows[0]) : "");
}

{
  const gbkPath = path.join(tmp, "gbk.csv");
  fs.writeFileSync(gbkPath, Buffer.from(GBK_BYTES));
  const t = tableImport.readTable(gbkPath);
  const flat = JSON.stringify(t.rows || []);
  check("W-91 GBK 的 csv 没被读成乱码", t.ok && t.encoding === "gb18030" && flat.indexOf("草稿箱堆了 9 篇，5 篇是裸稿") >= 0, t.ok ? t.encoding + " " + flat.slice(0, 120) : t.hint);
  check("W-91b 引号里的中文逗号不切列", t.ok && t.rows[1].length === 4 && t.rows[1][1] === "2026-12-12", t.ok ? JSON.stringify(t.rows[1]) : "");
}

{
  const split = tableImport.__internal.splitDelimited('"a,b","c""d",e', ",");
  check("W-91c 双引号转义按 CSV 规则还原", JSON.stringify(split) === JSON.stringify(["a,b", 'c"d', "e"]), JSON.stringify(split));
}

/* ---------- W-93/W-94: 导入 + 洞察（走真 dataRoot） ---------- */

const dataRoot = path.join(tmp, "data");
const ins = createWechatInsight({ dataRoot });

{
  const r = ins.importHistory(xlsxPath);
  check("W-92 汇总行不进库、表头按人话字段认", r.ok && r.import_report.columns.by === "header" && r.total === 3, JSON.stringify({ ok: r.ok, total: r.total, by: r.import_report && r.import_report.columns.by }));
  check("W-93 导入后 3 篇、3 篇带阅读", r.ok && r.with_read === 3, JSON.stringify({ total: r.total, with_read: r.with_read }));
  const hist = JSON.parse(fs.readFileSync(path.join(dataRoot, "wechat-mp/history.json"), "utf8"));
  const titles = hist.published.map((p) => p.title);
  check("W-93b 库里没有「全部」这一行", titles.indexOf("全部") < 0, JSON.stringify(titles));
  check("W-93c 阅读数按数字入库", hist.published.every((p) => typeof p.read === "number"), JSON.stringify(hist.published.map((p) => p.read)));
}

{
  const i = ins.computeInsight();
  check("W-94 洞察：已发布 3 篇", i.history.published === 3 && i.history.with_read === 3, JSON.stringify(i.history));
  check("W-94b 洞察：中位数 186", i.reads.median === 186, String(i.reads.median));
  check("W-94c 洞察：最好的一篇是 342 阅读", i.reads.best[0] && i.reads.best[0].read === 342, JSON.stringify(i.reads.best[0] || null));
  check("W-94d 洞察：发布间隔中位数 1 天", i.cadence.median_gap_days === 1, String(i.cadence.median_gap_days));
}

/* ---------- W-95: 没有阅读列 ---------- */

{
  const p = path.join(tmp, "no-read.csv");
  fs.writeFileSync(p, "标题,分享次数\n只有标题和分享,3\n", "utf8");
  const r = ins.importHistory(p);
  check("W-95 没有阅读列 → stats.ok=false 并说清原因", r.ok && r.stats.ok === false && /阅读/.test(r.hint), JSON.stringify({ ok: r.ok, stats: r.stats, hint: r.hint }));
}

/* ---------- W-96/W-97: 坏输入不假装成功 ---------- */

{
  const p = path.join(tmp, "old.xls");
  fs.writeFileSync(p, Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]));
  const r = ins.importHistory(p);
  check("W-96 老版 .xls 直说另存为 .xlsx", r.ok === false && r.code === "legacy_xls" && /xlsx/i.test(r.hint), JSON.stringify(r));
}

{
  const p = path.join(tmp, "empty.csv");
  fs.writeFileSync(p, "");
  const r = ins.importHistory(p);
  check("W-97 空文件有 code 有人话", r.ok === false && r.code === "empty" && Boolean(r.hint), JSON.stringify(r));
}

/* ---------- W-98: 48001 的提示是可执行步骤 ---------- */

{
  const src = fs.readFileSync(path.join(ROOT, "hosts/shared/wechat_insight.js"), "utf8");
  check("W-98 48001 提示写清了后台路径与命令", /内容分析/.test(src) && /导出 Excel/.test(src) && /history --import/.test(src));
}

/* ---------- W-99: 人把表丢进 imports/ 就该被认领 ---------- */

(async () => {
  const root2 = path.join(tmp, "data2");
  const ins2 = createWechatInsight({ dataRoot: root2 });
  const importsDir = path.join(root2, "wechat-mp", "imports");
  fs.mkdirSync(importsDir, { recursive: true });
  fs.copyFileSync(xlsxPath, path.join(importsDir, "图文分析.xlsx"));

  const r = await ins2.syncOrImport({});
  check(
    "W-99 imports/ 里的表被认领（不碰后台接口）",
    r.ok && r.from === "imports" && r.total === 3 && /imports/.test(String(r.note || "")),
    JSON.stringify({ ok: r.ok, from: r.from, total: r.total, note: r.note })
  );

  const root3 = path.join(tmp, "data3");
  const ins3 = createWechatInsight({ dataRoot: root3 });
  const r3 = await ins3.syncOrImport({});
  check(
    "W-99b 没有表也没有 mp → 说清两条路（接口 + imports/）",
    r3 && r3.ok === false && /imports/.test(String(r3.hint || "")),
    JSON.stringify(r3)
  );

  const hostSrc = fs.readFileSync(path.join(ROOT, "hosts/shared/host_ffi.js"), "utf8");
  const cliSrc = fs.readFileSync(path.join(ROOT, "scripts/wx.js"), "utf8");
  check("W-99c 对话侧 history 走 syncOrImport", /insight\.syncOrImport\(/.test(hostSrc));
  check("W-99d CLI history 走 syncOrImport", /insight\.syncOrImport\(/.test(cliSrc));

  console.log(`\nprove_wx_import: ${pass} pass, ${fail} fail`);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (_) {}
  process.exit(fail === 0 ? 0 : 1);
})();
