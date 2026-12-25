"use strict";

/**
 * prove_wechat_remote_sync.js — 第 296 轮：公众号未认证账号的真实可达数据 + 诚实能力探测。
 *
 * 真实世界（2026-12-21 实测）：
 *   - draft/batchget 通（10 篇草稿）；freepublish/batchget 与 datacube 恒 48001；
 *   - 过去 capabilities() 只看 token 就报「发布/统计可用」，工作台只读本地 articles（重置后为空）→ 全 0。
 * 本门禁用本地 stub 锁住：
 *   1) probe 能力按三个接口真实回包报 can_draft / can_publish / can_read_stats；
 *   2) syncRemote 落 remote-sync.json，只留标题/摘要/更新时间，不把临时链接/密钥写盘；
 *   3) collectStudio 合并草稿箱真数据到 need_you / counts，且同标题不重复计数；
 *   4) 草稿箱接口失败（40164/48001）如实报，不伪造成功；
 *   5) 工作台同步入口、preload 通道与三语文案接线存在。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const ROOT = path.resolve(__dirname, "..");
const { createWechatMp } = require(path.join(ROOT, "hosts/shared/wechat_mp.js"));
const remoteSync = require(path.join(ROOT, "hosts/shared/wechat_remote_sync.js"));
const sources = require(path.join(ROOT, "hosts/shared/cockpit_sources.js"));

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log("ok", name);
  } else {
    fail += 1;
    console.error("FAIL", name, detail == null ? "" : JSON.stringify(detail).slice(0, 600));
  }
}
function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-wx-remote-" + tag + "-"));
}

function wxStub(opts) {
  const o = opts || {};
  const seen = [];
  const draftItems = [
    {
      media_id: "MID-A",
      update_time: 1797148807,
      content: {
        news_item: [{
          title: "草稿一：六步走到待发",
          digest: "第一篇摘要",
          url: "https://mp.weixin.qq.com/s?tempkey=SECRET_TEMP",
          thumb_url: "https://mmbiz.qpic.cn/secret.jpg",
        }],
      },
    },
    {
      media_id: "MID-B",
      update_time: 1797148829,
      content: { news_item: [{ title: "草稿二：封面缺图", digest: "第二篇摘要", url: "https://mp.weixin.qq.com/s?tempkey=SECRET_TEMP2" }] },
    },
  ];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const url = new URL(req.url, "http://127.0.0.1");
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch (_) { body = null; }
      seen.push({ path: url.pathname, body });
      const send = (obj) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      if (url.pathname === "/cgi-bin/stable_token") {
        if (o.tokenFail) return send(o.tokenFail);
        return send({ access_token: "tk-remote", expires_in: 7200 });
      }
      if (url.pathname === "/cgi-bin/draft/batchget") {
        if (o.draftFail) return send(o.draftFail);
        const offset = Number(body && body.offset) || 0;
        return send({ total_count: draftItems.length, item_count: offset === 0 ? draftItems.length : 0, item: offset === 0 ? draftItems : [] });
      }
      if (url.pathname === "/cgi-bin/freepublish/batchget") {
        if (o.publishOk) return send({ total_count: 1, item: [], item_count: 0 });
        return send({ errcode: 48001, errmsg: "api unauthorized" });
      }
      if (url.pathname === "/datacube/getarticletotal") {
        if (o.statsOk) return send({ list: [] });
        return send({ errcode: 48001, errmsg: "api unauthorized" });
      }
      return send({ errcode: 404, errmsg: "stub unknown path " + url.pathname });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      server,
      port: server.address().port,
      seen: () => seen.slice(),
      close: () => new Promise((r) => server.close(r)),
    }));
  });
}

async function main() {
  /* ---- 1. 未认证账号：能力按接口如实报（草稿可用，发布/统计不可用） ---- */
  const stub = await wxStub({});
  const root1 = tmpRoot("ok");
  const env = {
    BITBOT_WX_MP_APPID: "appid-test",
    BITBOT_WX_MP_SECRET: "secret-test",
    BITBOT_WX_MP_API_BASE: "http://127.0.0.1:" + stub.port,
    BITBOT_WX_MP_DRY_RUN: "0",
  };
  const mp = createWechatMp({ dataRoot: root1, env });
  const caps = await mp.capabilities({ probe: true });
  check(
    "RS-01 probe 能力如实报：草稿可用 / 发布历史不可用 / 阅读统计不可用",
    caps && caps.probed === true && caps.can_draft === true && caps.can_publish === false && caps.can_read_stats === false,
    caps,
  );
  check(
    "RS-02 能力说明用人话且不甩 errcode（提示未认证订阅号限制）",
    typeof caps.hint === "string" && /草稿箱可用/.test(caps.hint) && /未开放/.test(caps.hint) && !/48001/.test(caps.hint),
    caps.hint,
  );

  /* ---- 2. 远程同步：草稿箱真数据落盘，但不写临时链接 / 密钥 ---- */
  const snap = await remoteSync.syncRemote({ mp, dataRoot: root1, now: Date.UTC(2026, 11, 21, 14, 40, 0) });
  check(
    "RS-03 syncRemote 成功：草稿箱 2 篇，发布/统计如实标不可用",
    snap && snap.ok === true && snap.partial === true &&
      snap.drafts.ok === true && snap.drafts.total === 2 && snap.drafts.items.length === 2 &&
      snap.published_list.ok === false && snap.published_list.kind === "not_authorized" &&
      snap.stats.ok === false && snap.stats.kind === "not_authorized" &&
      snap.capabilities.can_draft === true && snap.capabilities.can_publish === false && snap.capabilities.can_read_stats === false,
    snap,
  );
  const file = remoteSync.remoteSyncFile(root1);
  const rawText = fs.readFileSync(file, "utf8");
  const onDisk = JSON.parse(rawText);
  check(
    "RS-04 remote-sync.json 只留标题/摘要/更新时间，不写临时链接/图片 URL/tempkey",
    onDisk && onDisk.drafts.items[0].title === "草稿一：六步走到待发" &&
      onDisk.drafts.items[0].digest === "第一篇摘要" &&
      /^\d{4}-\d{2}-\d{2}T/.test(onDisk.drafts.items[0].updated_at) &&
      !/SECRET_TEMP|mmbiz\.qpic\.cn|tempkey|access_token/i.test(rawText),
    rawText.slice(0, 500),
  );
  check(
    "RS-05 同步人话说明：已同步草稿箱 2 篇 + 阅读数据需导出表导入，不含 errcode",
    /已同步公众号草稿箱 2 篇/.test(snap.hint) && /导出 Excel/.test(snap.hint) && !/48001/.test(snap.hint),
    snap.hint,
  );

  /* ---- 3. 工作台 studio 源：读快照，把草稿箱真数据放到「等你发表」 ---- */
  const st = sources.collectAll(root1).studio;
  check(
    "RS-06 studio 源把草稿箱 2 篇并入 need_you / counts，并标 wechat_remote",
    st && st.ok && st.data.counts.need_you === 2 && st.data.counts.drafts_remote === 2 &&
      st.data.need_you.length === 2 &&
      st.data.need_you.every((r) => r.source === "wechat_remote" && /^wx-draft-/.test(r.id)) &&
      st.data.need_you[0].title === "草稿一：六步走到待发" &&
      st.data.remote && st.data.remote.drafts_ok === true && st.data.remote.stats_ok === false,
    st && st.data && { counts: st.data.counts, need: st.data.need_you, remote: st.data.remote },
  );
  check(
    "RS-07 返回给工作台的 id 不回传微信 media_id",
    st && st.ok && !JSON.stringify(st.data.need_you).includes("MID-A"),
    st && st.data && st.data.need_you,
  );

  /* ---- 4. 同标题去重：不会因为重复快照把一篇稿算两次 ---- */
  const rootDup = tmpRoot("dup");
  fs.mkdirSync(path.join(rootDup, "wechat-mp"), { recursive: true });
  fs.writeFileSync(
    path.join(rootDup, "wechat-mp", "remote-sync.json"),
    JSON.stringify({
      synced_at: "2026-12-21T14:40:00.000Z",
      drafts: { ok: true, total: 3, items: [
        { media_id: "M1", title: "同一篇", digest: "a", updated_at: "" },
        { media_id: "M2", title: "同一篇 ", digest: "b", updated_at: "" },
        { media_id: "M3", title: "另一篇", digest: "c", updated_at: "" },
      ] },
      published_list: { ok: false, kind: "not_authorized" },
      stats: { ok: false, kind: "not_authorized" },
    }),
  );
  const stDup = sources.collectAll(rootDup).studio;
  check(
    "RS-08 快照里同标题只计一次（need_you=2）",
    stDup && stDup.ok && stDup.data.need_you.length === 2 && stDup.data.counts.need_you === 2,
    stDup && stDup.data && stDup.data.counts,
  );

  /* ---- 5. 草稿箱接口被拒（40164）：不伪造成功 ---- */
  const stubBad = await wxStub({ draftFail: { errcode: 40164, errmsg: "invalid ip" } });
  const rootBad = tmpRoot("bad");
  const mpBad = createWechatMp({ dataRoot: rootBad, env: Object.assign({}, env, { BITBOT_WX_MP_API_BASE: "http://127.0.0.1:" + stubBad.port }) });
  const snapBad = await remoteSync.syncRemote({ mp: mpBad, dataRoot: rootBad });
  check(
    "RS-09 草稿箱接口被拒时 ok=false / drafts.ok=false / kind=ip_whitelist，提示不甩 errcode",
    snapBad && snapBad.ok === false && snapBad.drafts.ok === false && snapBad.drafts.kind === "ip_whitelist" &&
      /白名单/.test(snapBad.hint) && !/40164/.test(snapBad.hint),
    snapBad,
  );

  /* ---- 6. 没凭证：不假装拿回来 ---- */
  const rootNone = tmpRoot("none");
  const mpNone = createWechatMp({ dataRoot: rootNone, env: {} });
  const snapNone = await remoteSync.syncRemote({ mp: mpNone, dataRoot: rootNone });
  check(
    "RS-10 没凭证时如实报 no_credentials",
    snapNone && snapNone.ok === false && snapNone.code === "no_credentials",
    snapNone,
  );

  /* ---- 7. 接线：IPC / preload / 工作台按钮 / 三语 ---- */
  const ipcWx = fs.readFileSync(path.join(ROOT, "hosts/desktop/ipc/wx.js"), "utf8");
  const preload = fs.readFileSync(path.join(ROOT, "hosts/desktop/preload.js"), "utf8");
  const cockpit = fs.readFileSync(path.join(ROOT, "hosts/desktop/features/cockpit.js"), "utf8");
  const i18n = fs.readFileSync(path.join(ROOT, "hosts/desktop/i18n_dict.js"), "utf8");
  check(
    "RS-11 桌面同步入口接线：ipc/wx:sync + preload wx.sync + 工作台按钮 + 三语键",
    /ipcMain\.handle\("bitbot:wx:sync"/.test(ipcWx) &&
      /"bitbot:wx:sync": "wechat\.pipeline\.sync"/.test(preload) &&
      /sync: \(\) => invoke\("bitbot:wx:sync"\)/.test(preload) &&
      /cp-ops-sync/.test(cockpit) && /syncWechat/.test(cockpit) &&
      (i18n.match(/wbWxSync:/g) || []).length === 3 &&
      (i18n.match(/wbWxSyncStatsHint:/g) || []).length === 3,
    { ipc: /bitbot:wx:sync/.test(ipcWx), preload: /bitbot:wx:sync/.test(preload), cockpit: /syncWechat/.test(cockpit) },
  );
  const cockpitCss = fs.readFileSync(path.join(ROOT, "hosts/desktop/features/cockpit.css"), "utf8");
  check(
    "RS-12 工作台同步按钮走 Sand token（hairline/surface/ink-2）",
    /\.cp-ops-sync\s*\{[^}]*border:\s*1px solid var\(--ark-hairline\)/.test(cockpitCss) &&
      /\.cp-ops-sync\s*\{[^}]*background:\s*var\(--ark-surface\)/.test(cockpitCss),
    null,
  );

  await stub.close();
  await stubBad.close();
  console.log(`\nprove_wechat_remote_sync: PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error("prove_wechat_remote_sync fatal", err);
  process.exit(1);
});
