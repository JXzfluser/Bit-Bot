#!/usr/bin/env node
"use strict";

/**
 * prove_wechat_feed —— 公众号当群料源（2026-12-05）
 *
 * 语义：
 *   · 历史内容 = 已发布文章列表（freepublish/batchget）
 *   · 访问情况 = 图文数据（datacube/getarticletotal）按标题合并成「阅读/分享/收藏」
 *   · 图文数据取不到时，补本机手动记录（wx.js track），并标「本机记录」
 *   · 每天一份快照：同一天重复拉不新增；第二天重新入（阅读数会变）
 *   · 没凭证 ⇒ 明确报错，绝不拿 0 阅读冒充访问情况
 *
 * 判据：
 *   W1 概览 + 每篇一条
 *   W2 阅读/分享/收藏按标题合并
 *   W3 没有接口数据的文章用本机 metrics 补，来源如实标
 *   W4 同日重复拉不新增；第二天重新入一份
 *   W5 没凭证 ⇒ 标错、不落假料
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

const NEWS = [
  {
    article_id: "a1",
    update_time: 1764800000,
    content: { news_item: [{ title: "实测：周报交给群里 bot 的两周", url: "https://mp.weixin.qq.com/s/a1", update_time: 1764800000 }] },
  },
  {
    article_id: "a2",
    update_time: 1764880000,
    content: { news_item: [{ title: "Agent 接手周报后，我每周省下 90 分钟", url: "https://mp.weixin.qq.com/s/a2", update_time: 1764880000 }] },
  },
];

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const send = (c, o) => { res.writeHead(c, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        if (req.url.startsWith("/cgi-bin/stable_token")) {
          return send(200, { access_token: "t-mock", expires_in: 7200 });
        }
        if (req.url.startsWith("/cgi-bin/freepublish/batchget")) {
          return send(200, { total_count: NEWS.length, item_count: NEWS.length, item: NEWS });
        }
        if (req.url.startsWith("/datacube/getarticletotal")) {
          return send(200, {
            list: [{ news_item: [{ title: NEWS[0].content.news_item[0].title, int_page_read_count: 312, share_count: 9, add_to_fav_count: 3 }] }],
          });
        }
        return send(404, { errcode: 404, errmsg: "nf" });
      });
    });
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-wxfeed-"));
  /* W3 的本机记录：第二篇没接口数据，但手动记过数 */
  const artDir = path.join(root, "wechat-mp", "articles", "20261204-agent");
  fs.mkdirSync(artDir, { recursive: true });
  fs.writeFileSync(path.join(artDir, "meta.json"), JSON.stringify({ title: NEWS[1].content.news_item[0].title }), "utf8");
  fs.writeFileSync(path.join(artDir, "state.json"), JSON.stringify({ stage: "track" }), "utf8");
  fs.writeFileSync(path.join(artDir, "metrics.json"), JSON.stringify({ samples: [{ at: "2026-12-05T01:00:00Z", read: 120, share: 4 }] }), "utf8");

  const { srv, port } = await serve();
  process.env.BITBOT_WX_MP_API_BASE = "http://127.0.0.1:" + port;
  process.env.BITBOT_WX_MP_APPID = "wx_mock";
  process.env.BITBOT_WX_MP_SECRET = "sec_mock";
  delete process.env.BITBOT_WX_MP_DRY_RUN;

  const room = { id: "room-wx", title: "公众号运营群" };
  const feeds = [{ url: "wechat_mp", name: "公众号", kind: "wechat_mp", days: 7 }];

  const r1 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-05" });
  check("W1 概览 + 每篇一条", r1.added === 3 && r1.ok === true, JSON.stringify(r1).slice(0, 240));
  const items = feed.readDayItems({ dataRoot: root, roomId: room.id, roomTitle: room.title, day: "2026-12-05" });
  const all = items.map((x) => x.title + " :: " + x.summary).join("\n");
  check("W2 阅读/分享/收藏按标题合并", /实测：周报交给群里 bot 的两周 :: .*阅读 312 · 分享 9 · 收藏 3/.test(all.replace(/\n/g, " ")), all);
  check("W3 无接口数据用本机记录并标来源", /Agent 接手周报后.*阅读 120.*来源 本机记录/.test(all.replace(/\n/g, " ")), all);
  check("W3b 概览统计对得上", /总阅读 432/.test(all) && /篇均 216/.test(all), all);

  const r2 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-05" });
  check("W4 同日重复拉不新增", r2.added === 0 && r2.duplicates === 3, JSON.stringify({ added: r2.added, dup: r2.duplicates }));

  const r3 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds, day: "2026-12-06" });
  check("W4b 第二天重新入一份", r3.added === 3, JSON.stringify({ added: r3.added }));

  delete process.env.BITBOT_WX_MP_APPID;
  delete process.env.BITBOT_WX_MP_SECRET;
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-wxfeed-none-"));
  const r4 = await feed.ingestRoomFeeds({ dataRoot: root2, room, feeds, day: "2026-12-05" });
  const s4 = (r4.sources || [])[0] || {};
  const items2 = feed.readDayItems({ dataRoot: root2, roomId: room.id, roomTitle: room.title, day: "2026-12-05" });
  check("W5 没凭证 ⇒ 标错、不造假", s4.ok === false && /wechat_no_credentials/.test(String(s4.error)) && items2.length === 0, JSON.stringify(s4));

  /* W6 本机存档：没接口也要能拿真实历史稿（标题/阶段/本机记的数） */
  const r5 = await feed.ingestRoomFeeds({ dataRoot: root, room, feeds: [{ url: "wechat_local", name: "本机存档", kind: "wechat_local" }], day: "2026-12-05" });
  const arch = feed.readDayItems({ dataRoot: root, roomId: room.id, roomTitle: room.title, day: "2026-12-05" })
    .filter((x) => /本机存档/.test(String(x.source)));
  const archText = arch.map((x) => x.title + " :: " + x.summary).join(" | ");
  check("W6 本机存档出真实历史稿", r5.added >= 1 && /阶段 track|阶段 design/.test(archText) && /阅读 120/.test(archText), archText);

  /* W7 凭证两条来源：界面（连接应用）落盘 vs 环境变量
     —— 2026-12-05 真机：界面填过，但运行时只读 env ⇒ 一直报未配置。 */
  const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-wxstore-"));
  fs.mkdirSync(path.join(storeRoot, "desktop"), { recursive: true });
  fs.writeFileSync(path.join(storeRoot, "desktop", "connections.json"),
    JSON.stringify({ items: { wechat_mp: { config: { appid: "wx_from_ui" } } } }), "utf8");
  fs.writeFileSync(path.join(storeRoot, "desktop", "connection-secrets.json"),
    JSON.stringify({ wechat_mp: { secret: "sec_from_ui" } }), "utf8");
  const wx = require("../hosts/shared/wechat_mp");
  const r6 = wx.resolveCredentials({}, storeRoot);
  check("W7 界面配置能被运行时认到", r6.source === "store" && r6.appid === "wx_from_ui" && r6.secret === "sec_from_ui", JSON.stringify(r6));
  const r7 = wx.resolveCredentials({ BITBOT_WX_MP_APPID: "wx_env", BITBOT_WX_MP_SECRET: "sec_env" }, storeRoot);
  check("W7b 环境变量优先", r7.source === "env" && r7.appid === "wx_env", JSON.stringify(r7));
  try { fs.rmSync(storeRoot, { recursive: true, force: true }); } catch (_) {}

  srv.close();
  for (const d of [root, root2]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
  console.log("prove_wechat_feed: PASS=" + pass + " FAIL=" + fail);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error("FAIL", err && err.stack ? err.stack : err); process.exit(1); });
