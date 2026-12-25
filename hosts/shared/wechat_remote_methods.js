"use strict";

/**
 * wechat_remote_methods.js — 公众号远程同步的运行时方法（第 296 轮）。
 *
 * 桌面 IPC（hosts/desktop/ipc/wx.js）、移动端/远端 runtime_server 都走同一个
 * wechat_remote_sync.syncRemote：把后台真实可达的草稿箱拉进 local 快照，
 * 未授权接口（48001）如实记 not_authorized，不伪造发布历史或阅读数据。
 */

function register(methods, dataRoot) {
  methods.set("wechat.pipeline.sync", {
    write: true,
    run: async () => {
      try {
        const connections = require("./connections");
        const { createWechatMp } = require("./wechat_mp");
        const remoteSync = require("./wechat_remote_sync");
        const cfg = connections.resolvedWechat(dataRoot, process.env);
        if (!cfg.appid || !cfg.secret) {
          return { ok: false, code: "no_credentials", hint: "还没配置公众号 AppID/Secret：先在「设置 → 连接应用 → 微信公众号」填好" };
        }
        const mp = createWechatMp({
          dataRoot,
          env: Object.assign({}, process.env, {
            BITBOT_WX_MP_APPID: cfg.appid,
            BITBOT_WX_MP_SECRET: cfg.secret,
            BITBOT_WX_MP_DRY_RUN: cfg.dry_run ? "1" : "0",
            BITBOT_WX_MP_API_BASE: cfg.api_base,
          }),
        });
        return await remoteSync.syncRemote({ mp, dataRoot });
      } catch (err) {
        return { ok: false, code: "sync_failed", error: String((err && err.message) || err), hint: "公众号同步没成功，稍后再试" };
      }
    },
  });
}

module.exports = { register };
