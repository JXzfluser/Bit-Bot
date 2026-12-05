#!/usr/bin/env node
"use strict";

/**
 * prove_feishu_sheet —— 飞书表格 / 多维表格当「今日料」（2026-12-05）
 *
 * 为什么：选题池最常见的形态不是文档，是「一行一条」的表格。
 * 语义是「新行才算新料」：同一行改过 ⇒ 新料；没改 ⇒ 不重复。
 *
 * 判据：
 *   S1 /sheets/ 与 /base/?table= 链接能解析出 token
 *   S2 表格按首行表头映射成「主题：… · 状态：…」，一行一条
 *   S3 同日重复拉 ⇒ 不新增；加一行 ⇒ 只新增那一行
 *   S4 多维表格按字段拼条目，record_id 做身份
 *   S5 没凭证 / 空表 ⇒ 标错，不生成假料
 *   S6 filter=状态:待写 ⇒ 只入「待写」行；列名不存在 ⇒ 不筛（不静默吃空表）
 *   S7 多维表格同款 filter
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const feed = require("../hosts/shared/feed_ingest");

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log("ok", name); }
  else { fail += 1; console.error("FAIL", name, detail || ""); }
};

const state = {
  rows: [
    ["主题", "状态", "备注"],
    ["AI 阅读器：每次只读 100 字", "待写", "少数派那条"],
    ["桌面自动化周报", "已发", ""],
  ],
  records: [
    { record_id: "rec1", fields: { 主题: "飞书供料", 状态: "做完", 链接: { link: "https://e.com/1", text: "e.com" } } },
    { record_id: "rec2", fields: { 主题: "表格选题池", 状态: "待写" } },
  ],
};

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const send = (c, o) => { res.writeHead(c, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
      if (req.url === "/open-apis/auth/v3/tenant_access_token/internal") {
        return send(200, { code: 0, tenant_access_token: "t-mock", expire: 7200 });
      }
      if (req.url === "/open-apis/sheets/v3/spreadsheets/shtDEMO0001") {
        return send(200, { code: 0, data: { spreadsheet: { title: "选题池 · 表格" } } });
      }
      if (req.url.startsWith("/open-apis/sheets/v2/spreadsheets/shtDEMO0001/values/")) {
        return send(200, { code: 0, data: { valueRange: { values: state.rows } } });
      }
      if (req.url === "/open-apis/bitable/v1/apps/baseDEMO01/tables/tblDEMO01/records/search") {
        return send(200, { code: 0, data: { items: state.records } });
      }
      return send(404, { code: 404, msg: "nf" });
    });
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

async function main() {
  check("S1 /sheets/ 链接解析", feed.parseFeishuSheetToken("https://x.feishu.cn/sheets/shtDEMO0001?sheet=abc") === "shtDEMO0001", "");
  const b = feed.parseFeishuBitable("https://x.feishu.cn/base/baseDEMO01?table=tblDEMO01&view=vew1");
  check("S1b /base/?table= 解析", b.app_token === "baseDEMO01" && b.table_id === "tblDEMO01", JSON.stringify(b));

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-sheet-"));
  const { srv, port } = await serve();
  process.env.BITBOT_FEISHU_BASE = "http://127.0.0.1:" + port;
  process.env.BITBOT_FEISHU_APP_ID = "cli_sheet";
  process.env.BITBOT_FEISHU_APP_SECRET = "sec_sheet";
  delete process.env.BITBOT_FEISHU_TOKEN;

  const room = { id: "room-sheet", title: "表格供料群" };
  const feeds = [{ url: "https://x.feishu.cn/sheets/shtDEMO0001", name: "选题池表", kind: "feishu_sheet" }];

  const r1 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-05" });
  check("S2 表头映射 + 一行一条", r1.added === 2, JSON.stringify(r1).slice(0, 200));
  const items1 = feed.readDayItems({ dataRoot: root, roomId: room.id, roomTitle: room.title, day: "2026-12-05" });
  check("S2b 摘要带列名", /主题：AI 阅读器/.test(items1.map((x) => x.summary).join("|")) && /状态：已发/.test(items1.map((x) => x.summary).join("|")), items1[0] && items1[0].summary);

  const r2 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-05" });
  check("S3 重复拉不新增", r2.added === 0 && r2.duplicates === 2, JSON.stringify({ added: r2.added, dup: r2.duplicates }));

  state.rows.push(["新选题：飞书多维表格", "待写", ""]);
  const r3 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-05" });
  check("S3b 加一行只新增一行", r3.added === 1, JSON.stringify({ added: r3.added }));

  const baseFeeds = [{ url: "https://x.feishu.cn/base/baseDEMO01?table=tblDEMO01", name: "选题库", kind: "feishu_bitable" }];
  const r4 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds: baseFeeds, day: "2026-12-05" });
  check("S4 多维表格按字段入料", r4.added === 2, JSON.stringify(r4).slice(0, 200));
  const items4 = feed.readDayItems({ dataRoot: root, roomId: room.id, roomTitle: room.title, day: "2026-12-05" });
  check("S4b 链接字段被读成文本", items4.some((x) => /链接：e\.com/.test(x.summary)), JSON.stringify(items4.map((x) => x.summary)).slice(0, 200));

  delete process.env.BITBOT_FEISHU_APP_ID;
  delete process.env.BITBOT_FEISHU_APP_SECRET;
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-sheet-nocred-"));
  const r5 = await feed.ingestRoomFeeds({ dataRoot: root2, room, feeds, day: "2026-12-05" });
  const s5 = (r5.sources || [])[0] || {};
  const items5 = feed.readDayItems({ dataRoot: root2, roomId: room.id, roomTitle: room.title, day: "2026-12-05" });
  check("S5 没凭证 ⇒ 标错、不造假", s5.ok === false && /no_credentials/.test(String(s5.error)) && items5.length === 0, JSON.stringify(s5));

  const rootF = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-sheet-filter-"));
  process.env.BITBOT_FEISHU_APP_ID = "cli_sheet";
  process.env.BITBOT_FEISHU_APP_SECRET = "sec_sheet";
  const fFeeds = [{ url: "https://x.feishu.cn/sheets/shtDEMO0001", name: "选题池表", kind: "feishu_sheet", filter: "状态=待写" }];
  const rf = await feed.ingestRoomFeeds({ dataRoot: rootF, room: { id: "room-f", title: "筛选群" }, feeds: fFeeds, day: "2026-12-05" });
  const itsF = feed.readDayItems({ dataRoot: rootF, roomId: "room-f", roomTitle: "筛选群", day: "2026-12-05" });
  check("S6 filter 只入待写行", rf.added === 2 && itsF.every((x) => /状态：待写/.test(x.summary)), JSON.stringify({ added: rf.added, s: itsF.map((x) => x.summary) }));
  const badFeeds = [{ url: "https://x.feishu.cn/sheets/shtDEMO0001", name: "选题池表", kind: "feishu_sheet", filter: "不存在的列=xx" }];
  const rootB = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-sheet-nocol-"));
  const rb = await feed.ingestRoomFeeds({ dataRoot: rootB, room: { id: "room-b", title: "坏列群" }, feeds: badFeeds, day: "2026-12-05" });
  check("S6b 列名不存在 ⇒ 不筛、不吃空表", rb.added === 3, JSON.stringify({ added: rb.added }));
  const bFeeds = [{ url: "https://x.feishu.cn/base/baseDEMO01?table=tblDEMO01", name: "选题库", kind: "feishu_bitable", filter: "状态=待写" }];
  const rootG = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-base-filter-"));
  const rg = await feed.ingestRoomFeeds({ dataRoot: rootG, room: { id: "room-g", title: "多维筛选群" }, feeds: bFeeds, day: "2026-12-05" });
  const itsG = feed.readDayItems({ dataRoot: rootG, roomId: "room-g", roomTitle: "多维筛选群", day: "2026-12-05" });
  check("S7 多维表格 filter", rg.added === 1 && itsG.some((x) => /表格选题池/.test(x.summary)), JSON.stringify({ added: rg.added, s: itsG.map((x) => x.summary) }));
  for (const d of [rootF, rootB, rootG]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }

  srv.close();
  console.log("prove_feishu_sheet: PASS=" + pass + " FAIL=" + fail);
  for (const d of [root, root2]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); });
