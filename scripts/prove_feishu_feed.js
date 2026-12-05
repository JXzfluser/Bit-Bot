#!/usr/bin/env node
"use strict";

/**
 * prove_feishu_feed —— 飞书文档当「今日料」（2026-12-05）
 *
 * 为什么要有它：群里真正在用的是飞书文档（选题池/素材表/排期表），不是 RSS。
 * 语义不是「新条目」而是「今天这一版」：
 *   同内容一天只入一次；改了内容当天再入一条；第二天没改也重新入（不然今天空）。
 *
 * 判据：
 *   L1 从文档链接/token 里解析出 doc token
 *   L2 APP_ID+SECRET 换 tenant token、读标题与 raw_content，落成一条料
 *   L3 同一天重复拉 ⇒ 不重复入库
 *   L4 文档改了 ⇒ 当天多一条新版本
 *   L5 没配凭证 ⇒ 该源标错，但不生成假料
 *   L6 注入文本里能看到这份文档的标题与链接
 *   L7 文档换行保留（「1. 2. 3.」各自成行）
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

const state = { content: "选题池\n1. AI 阅读器\n2. 桌面自动化", tokenCalls: 0 };

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (req.url === "/open-apis/auth/v3/tenant_access_token/internal") {
        state.tokenCalls += 1;
        return send(200, { code: 0, tenant_access_token: "t-mock", expire: 7200 });
      }
      if (req.url === "/open-apis/docx/v1/documents/doccnABC123") {
        return send(200, { code: 0, data: { document: { title: "选题池 · 12 月" } } });
      }
      if (req.url === "/open-apis/docx/v1/documents/doccnABC123/raw_content") {
        return send(200, { code: 0, data: { content: state.content } });
      }
      return send(404, { code: 404, msg: "not found" });
    });
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

async function main() {
  check("L1 从链接解析 doc token", feed.parseFeishuDocToken("https://xxx.feishu.cn/docx/doccnABC123?from=chat") === "doccnABC123", "");
  check("L1b 裸 token 也认", feed.parseFeishuDocToken("doccnABC1234567890abcdef") === "doccnABC1234567890abcdef", "");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-feishu-"));
  const { srv, port } = await serve();
  process.env.BITBOT_FEISHU_BASE = "http://127.0.0.1:" + port;
  process.env.BITBOT_FEISHU_APP_ID = "cli_mock";
  process.env.BITBOT_FEISHU_APP_SECRET = "sec_mock";
  delete process.env.BITBOT_FEISHU_TOKEN;

  const room = { id: "room-doc", title: "飞书供料群" };
  const feeds = [{ url: "https://xxx.feishu.cn/docx/doccnABC123", name: "选题池", kind: "feishu_doc" }];

  const r1 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-05" });
  const s1 = (r1.sources || [])[0] || {};
  check("L2 换 token 并读回文档", r1.added === 1 && s1.ok === true, JSON.stringify(r1).slice(0, 220));
  check("L2b token 只换一次（缓存生效）", state.tokenCalls === 1, "calls=" + state.tokenCalls);

  const r2 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-05" });
  check("L3 同日重复拉 ⇒ 不重复入库", r2.added === 0 && r2.duplicates >= 1, JSON.stringify({ added: r2.added, dup: r2.duplicates }));

  state.content = "选题池\n1. AI 阅读器\n2. 桌面自动化\n3. 飞书供料";
  const r3 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-05" });
  check("L4 文档改了 ⇒ 当天多一条新版本", r3.added === 1, JSON.stringify({ added: r3.added }));

  const items = feed.readDayItems({ dataRoot: root, roomId: room.id, roomTitle: room.title, day: "2026-12-05" });
  check("L4b 两版都在、标题来自文档", items.length === 2 && /选题池/.test(items[0].title), "items=" + items.length);
  check("L7 文档换行保留（编号条目不被压成一行）", /1\.[^\n]*\n/.test(items[0].summary) || /1\.[^\n]*\n/.test(items[0].summary), JSON.stringify(items[0].summary).slice(0, 160));
  const mat = feed.materialsText(items, { max_items: 3, max_chars: 600 });
  check("L6 注入文本带标题与链接", /选题池/.test(mat) && /feishu\.cn\/docx\/doccnABC123/.test(mat), mat.slice(0, 160));

  delete process.env.BITBOT_FEISHU_APP_ID;
  delete process.env.BITBOT_FEISHU_APP_SECRET;
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-feishu-nocred-"));
  const r4 = await feed.ingestRoomFeeds({ dataRoot: root2, room, feeds, day: "2026-12-05" });
  const s4 = (r4.sources || [])[0] || {};
  const items4 = feed.readDayItems({ dataRoot: root2, roomId: room.id, roomTitle: room.title, day: "2026-12-05" });
  check("L5 没凭证 ⇒ 标错、不造假料", s4.ok === false && /no_credentials/.test(String(s4.error)) && items4.length === 0, JSON.stringify(s4));

  srv.close();
  console.log("prove_feishu_feed: PASS=" + pass + " FAIL=" + fail);
  for (const d of [root, root2]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); });
