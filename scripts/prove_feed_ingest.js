#!/usr/bin/env node
"use strict";

/**
 * prove_feed_ingest —— 群的信源 → 今日料（2026-12-05）
 *
 * 缘起：群里成员各自上网抓料，一棒 165~322 次抓取，登录墙与 30 次调用上限
 * 都从这里来。这一层把「抓、判重、按时间排、压进预算」搬到 Host。
 *
 * 判据：
 *   F1 RSS 解析出标题/链接/时间，Atom 的 link href 也认
 *   F2 同一 item 抓两次只入库一次（duplicates 计数如实）
 *   F3 一个源坏掉不拖垮整轮：整体 ok，坏源单独标错误
 *   F4 今天的料按时间倒序，坏行跳过
 *   F5 注入文本有条数/字数上限，且带链接
 *   F6 没绑信源 / 今天没料 ⇒ null（老行为不变）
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

const RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>demo</title>
<item><title>Alpha</title><link>https://example.com/a</link><description>first &amp; best</description><pubDate>Fri, 05 Dec 2026 08:00:00 GMT</pubDate></item>
<item><title>Beta</title><link>https://example.com/b?utm=1</link><description>second</description><pubDate>Fri, 05 Dec 2026 09:00:00 GMT</pubDate></item>
<item><title>Alpha dup</title><link>https://example.com/a</link><description>same url</description><pubDate>Fri, 05 Dec 2026 08:00:00 GMT</pubDate></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>atom</title>
<entry><title>Gamma</title><link href="https://example.com/g"/><updated>2026-12-05T10:00:00Z</updated><summary>third</summary></entry>
</feed>`;

function serve(routes) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const body = routes[req.url];
      if (body == null) {
        res.writeHead(404);
        return res.end("nope");
      }
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(body);
    });
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-feed-"));
  const { srv, port } = await serve({ "/rss": RSS, "/atom": ATOM });
  const base = "http://127.0.0.1:" + port;
  const room = { id: "room-f", title: "信源群" };
  const feeds = [
    { url: base + "/rss", name: "rss", tier: "official" },
    { url: base + "/atom", name: "atom", tier: "media" },
    { url: base + "/missing", name: "broken", tier: "media" },
  ];

  const r1 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-05" });
  check("F1a 整体成功（一个源坏不拖垮）", r1.ok === true, JSON.stringify(r1).slice(0, 200));
  check("F1b RSS 与 Atom 都解析出来", r1.fetched >= 4, "fetched=" + r1.fetched);
  check("F1c 同 URL 的重复条目不重复入库", r1.added === 3, "added=" + r1.added);
  const broken = (r1.sources || []).find((x) => x.name === "broken");
  check("F1d 坏源单独标错误", broken && broken.ok === false && !!broken.error, JSON.stringify(broken));
  const atom = (r1.sources || []).find((x) => x.name === "atom");
  check("F1e Atom 的 link href 认得出", atom && atom.added === 1, JSON.stringify(atom));

  const r2 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-05" });
  check("F2 再抓一次 ⇒ 一条都不新增、重复数如实", r2.added === 0 && r2.duplicates >= 3, JSON.stringify({ added: r2.added, dup: r2.duplicates }));

  const file = feed.feedPaths(root, room.id, room.title).dayFile("2026-12-05");
  fs.appendFileSync(file, "{bad json line\n", "utf8");
  const items = feed.readDayItems({ dataRoot: root, roomId: room.id, roomTitle: room.title, day: "2026-12-05" });
  check("F3a 坏行跳过，好行还在", items.length === 3, "items=" + items.length);
  check("F3b 按时间倒序（Gamma 10:00 在前）", items[0] && /Gamma/.test(items[0].title), items[0] && items[0].title);

  const text = feed.materialsText(items, { max_items: 2, max_chars: 400 });
  const lines = text.split("\n").filter((l) => l.startsWith("- ["));
  check("F4a 注入文本按 max_items 截断", lines.length === 2, "lines=" + lines.length);
  check("F4b 每条带链接", lines.every((l) => /http/.test(l)), lines[0]);
  /* max_chars 管的是**正文条目的预算**，固定表头/表尾另计（约 170 字）。 */
  const longText = feed.materialsText(items, { max_items: 12, max_chars: 120 });
  const longLines = longText.split("\n").filter((l) => l.startsWith("- ["));
  check("F4c 正文字数上限生效（下限 200，防无理小值）", longLines.join("").length <= 200, "body=" + longLines.join("").length);
  check("F4d 表头不吞掉预算（总长仍可控）", longText.length <= 120 + 220, "len=" + longText.length);

  const dirty = feed.parseFeedItems(`<rss><channel><item><title>T</title><link>https://e.com/t</link><description>&lt;p&gt;hi &amp;amp; bye&lt;/p&gt;&lt;a href=&#34;https://e.com/t&#34;&gt;x&lt;/a&gt;</description></item></channel></rss>`);
  const dirtyText = (dirty[0] && dirty[0].summary) || "";
  check("F7 双重转义 + 内嵌 <a> 洗成纯文本", !/<|&lt;|&#|&amp;/.test(dirtyText) && /hi & bye/.test(dirtyText), JSON.stringify(dirtyText));

  const none = feed.todayMaterialsFor({ dataRoot: root, room: { id: room.id, title: room.title }, feeds: [] });
  check("F5 没绑信源 ⇒ null（老行为不变）", none === null, JSON.stringify(none));
  const got = feed.todayMaterialsFor({ dataRoot: root, room: { id: room.id, title: room.title, feeds }, day: "2026-12-05" });
  check("F6 绑了信源且有料 ⇒ 拿到一段话", got && got.text && got.count === 3, JSON.stringify(got && { count: got.count }));

  srv.close();
  console.log("prove_feed_ingest: PASS=" + pass + " FAIL=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); });
