"use strict";

/* 后台导出表的读取层（不是公众号专用，但当前唯一的调用方是它）。
 *
 * 为什么要有这一层：运营回路的入口是「人从公众号后台导一张表」。后台给的是
 * **.xlsx**，偶尔是 **GBK 的 .csv**；而原来的导入只认「UTF-8 文本 + 逗号」，
 * 于是真文件进来要么读到乱码标题，要么一行都读不出来 —— 分析链路就在第一步断了。
 *
 * 三条硬规矩：
 * 1) 不装依赖：xlsx 就是 zip + 两段 XML，用 zlib 自己解，门禁里能跑；
 * 2) 不猜编码：先严格 UTF-8，失败才按 GB18030 解（中文后台导出的事实标准）；
 * 3) 读不懂就直说：返回 code + 人话 hint（比如「.xls 请在后台另存为 .xlsx」），
 *    绝不把乱码当数据写进 history.json。
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

/* ---------- 1. 极简 zip 读取（只读，够 xlsx 用） ---------- */

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

function zipEntries(buf) {
  /* EOCD 在文件尾，可能带注释，所以从后往前找签名。 */
  let eocd = -1;
  const from = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= from; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CD_SIG) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    out.set(name, { method, compSize, localOff });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function zipRead(buf, entry) {
  const lo = entry.localOff;
  if (lo + 30 > buf.length || buf.readUInt32LE(lo) !== LFH_SIG) return null;
  const nameLen = buf.readUInt16LE(lo + 26);
  const extraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + entry.compSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) {
    try {
      return zlib.inflateRawSync(raw);
    } catch (_) {
      return null;
    }
  }
  return null;
}

/* ---------- 2. XML 小工具（只处理 xlsx 会出现的形状） ---------- */

function xmlUnescape(s) {
  return String(s)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

function sharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = re.exec(xml))) {
    /* 一个 si 里可能有多个 <t>（富文本分段），拼起来才是完整字符串。 */
    const parts = [];
    const tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tre.exec(m[1]))) parts.push(xmlUnescape(t[1]));
    out.push(parts.join(""));
  }
  return out;
}

function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(String(ref || "").toUpperCase());
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/* 1899-12-30 起算的日期序列号 → YYYY-MM-DD（xlsx 里时间列可能被存成数字）。 */
function excelDate(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n) || n < 20000 || n > 80000) return "";
  const ms = Math.round((n - 25569) * 86400000);
  return new Date(ms).toISOString().slice(0, 10);
}

function sheetRows(xml, strings) {
  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const cells = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cellRe.exec(rm[1]))) {
      const attrs = cm[1] || "";
      const inner = cm[2] || "";
      const ref = /r="([^"]+)"/.exec(attrs);
      const idx = ref ? colIndex(ref[1]) : cells.length;
      const type = /t="([^"]+)"/.exec(attrs);
      const t = type ? type[1] : "n";
      let value = "";
      if (t === "s") {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        value = v ? strings[Number(v[1])] || "" : "";
      } else if (t === "inlineStr" || t === "str") {
        const is = /<is>([\s\S]*?)<\/is>/.exec(inner);
        const tMatch = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(is ? is[1] : inner);
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        value = tMatch ? xmlUnescape(tMatch[1]) : v ? xmlUnescape(v[1]) : "";
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
        value = v ? xmlUnescape(v[1]) : "";
      }
      if (idx >= 0) cells[idx] = value;
    }
    rows.push(Array.from(cells, (x) => (x == null ? "" : String(x))));
  }
  return rows;
}

function readXlsx(buf) {
  const entries = zipEntries(buf);
  if (!entries) return { ok: false, code: "bad_zip", hint: "这个 .xlsx 打不开（zip 结构坏了），重新导一次" };
  const read = (name) => {
    const e = entries.get(name);
    return e ? zipRead(buf, e) : null;
  };
  const wb = read("xl/workbook.xml");
  if (!wb) return { ok: false, code: "bad_zip", hint: "这个 .xlsx 不是 Excel 工作簿，重新导一次" };
  const ssRaw = read("xl/sharedStrings.xml");
  const strings = ssRaw ? sharedStrings(ssRaw.toString("utf8")) : [];

  /* 用 workbook.xml.rels 找「第一张表」的真实路径，别假定它叫 sheet1.xml。 */
  let sheetPath = "";
  const rels = read("xl/_rels/workbook.xml.rels");
  const wbText = wb.toString("utf8");
  const firstSheet = /<sheet\b[^>]*r:id="([^"]+)"/.exec(wbText);
  if (firstSheet && rels) {
    const rid = firstSheet[1];
    const relRe = new RegExp('<Relationship\\b[^>]*Id="' + rid + '"[^>]*Target="([^"]+)"');
    const m = relRe.exec(rels.toString("utf8"));
    if (m) sheetPath = "xl/" + m[1].replace(/^\/?xl\//, "").replace(/^\.\//, "");
  }
  if (!sheetPath || !entries.get(sheetPath)) {
    const candidates = Array.from(entries.keys())
      .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
      .sort();
    sheetPath = candidates[0] || "";
  }
  if (!sheetPath) return { ok: false, code: "no_sheet", hint: "这个 .xlsx 里没有工作表" };
  const sheetRaw = read(sheetPath);
  const rows = sheetRows(sheetRaw.toString("utf8"), strings);
  return { ok: true, format: "xlsx", encoding: "utf-8", rows, sheet: path.basename(sheetPath) };
}

/* ---------- 3. 文本表：编码 + 分隔符 + 带引号字段 ---------- */

function decodeText(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { ok: true, text: buf.subarray(3).toString("utf8"), encoding: "utf-8" };
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { ok: true, text: new TextDecoder("utf-16le").decode(buf.subarray(2)), encoding: "utf-16le" };
  }
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(buf), encoding: "utf-8" };
  } catch (_) {
    /* 中文后台导出的 CSV 常见的其实是 GBK/GB18030。 */
    try {
      return { ok: true, text: new TextDecoder("gb18030").decode(buf), encoding: "gb18030" };
    } catch (e) {
      return { ok: false, code: "bad_encoding", hint: "这份表既不是 UTF-8 也不是 GBK，另存为 UTF-8 CSV 再试" };
    }
  }
}

/* CSV 里标题可能带逗号（"标题，第二部分"），所以要按引号状态切，不能 split(',')。 */
function splitDelimited(line, delim) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === delim) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function pickDelimiter(line) {
  const tabs = (line.match(/\t/g) || []).length;
  const commas = (line.match(/,/g) || []).length;
  const semis = (line.match(/;/g) || []).length;
  if (tabs >= commas && tabs >= semis && tabs > 0) return "\t";
  if (semis > commas) return ";";
  return ",";
}

function readDelimited(text) {
  const lines = text.split(/\r\n|\n|\r/).filter((l) => l.trim() !== "");
  if (!lines.length) return { ok: false, code: "empty", hint: "表里一行数据都没有" };
  const delim = pickDelimiter(lines[0]);
  const rows = lines.map((l) => splitDelimited(l, delim));
  return { ok: true, format: "delimited", delimiter: delim === "\t" ? "tab" : delim, rows };
}

/* ---------- 4. 对外：一张表读成 rows ---------- */

function readTable(filePath) {
  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch (err) {
    return { ok: false, code: "file_unreadable", hint: String((err && err.message) || err) };
  }
  if (!buf.length) return { ok: false, code: "empty", hint: "这个文件是空的" };
  if (/\.xls$/i.test(filePath) && !(buf[0] === 0x50 && buf[1] === 0x4b)) {
    return {
      ok: false,
      code: "legacy_xls",
      hint: "这是老版 .xls（二进制格式）：在后台导出时选 .xlsx，或先另存为 .xlsx / CSV",
    };
  }
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const r = readXlsx(buf);
    return Object.assign({ path: filePath }, r);
  }
  const dec = decodeText(buf);
  if (!dec.ok) return Object.assign({ path: filePath }, dec);
  const text = dec.text;
  if (/^\s*[\[{]/.test(text)) {
    try {
      const j = JSON.parse(text);
      const rows = Array.isArray(j) ? j : j.published || j.list || j.rows || [];
      return { ok: true, path: filePath, format: "json", encoding: dec.encoding, rows, jsonRows: true };
    } catch (err) {
      return { ok: false, code: "bad_json", hint: String((err && err.message) || err) };
    }
  }
  const r = readDelimited(text);
  return Object.assign({ path: filePath, encoding: dec.encoding }, r);
}

module.exports = {
  readTable,
  /* 给门禁用：单独暴露内部件，别为了测一个函数就把整张表拼出来 */
  __internal: { zipEntries, zipRead, sharedStrings, sheetRows, splitDelimited, decodeText, excelDate },
};
