"use strict";

/**
 * 账号这一格：白名单（errcode 40164）是 Bot 侧推箱的唯一阻塞，但不是发表的阻塞。
 *
 * Bot 改不了白名单，但能把它从「你自己去查出口 IP」缩成「加这一条」。出口 IP 会变
 * （12-11 加过的 113.80.15.229 后来失效；12-14 112.97.84.95、12-15 112.97.80.78），
 * 所以每次都现查，不缓存、不写死，也不把它讲成发表的前置条件。
 *
 * 只做三件事：查当前出口 IP、拼「加这一条」那句话、分清「凭据没配」和「IP 被挡」。
 * 查不到就说查不到，不编。
 */

const https = require("https");

const IP_RE = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/;

function pickIpv4(text) {
  const m = String(text || "").match(IP_RE);
  if (!m) return "";
  const parts = m[1].split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !(n >= 0 && n <= 255))) return "";
  return m[1];
}

/**
 * 出口 IP 会变，所以现查；查不到（离线 / 被墙）就返回空串，由调用方说人话。
 * @returns {Promise<string>}
 */
function egressIp(opts) {
  const timeoutMs = Number((opts && opts.timeoutMs) || 4000);
  const url = (opts && opts.url) || "https://myip.ipip.net";
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v || "");
    };
    let req = null;
    try {
      req = https.get(url, { timeout: timeoutMs, headers: { "user-agent": "curl/8" } }, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          buf += c;
          if (buf.length > 4096) req && req.destroy();
        });
        res.on("end", () => finish(pickIpv4(buf)));
        res.on("error", () => finish(""));
      });
    } catch (_) {
      return finish("");
    }
    req.on("timeout", () => {
      req.destroy();
      finish("");
    });
    req.on("error", () => finish(""));
  });
}

/**
 * 白名单那句话：只在 40164 时说，且说得出一条能照做的动作。
 *
 * 顺序是先「发表不用这条路」，再「要加就加这条」。第 84 轮把出口 IP 现查出来之后，
 * 这句被读成了「加白名单是发表的前置」——可 12-14 是 112.97.84.95、12-15 就是
 * 112.97.80.78，24 小时内自己失效过一次。把一条随时会断的快捷通道讲成门槛，
 * 人就会先去折腾白名单，而不是去后台点那一下发表。
 *
 * @param {{ errcode?: number, ip?: string }} opts
 * @returns {string} 不需要说时返回空串
 */
function doctorLine(opts) {
  const errcode = Number((opts && opts.errcode) || 0);
  const ip = String((opts && opts.ip) || "").trim();
  if (errcode !== 40164) return "";
  /* 第 271 轮：走阿里云固定出口时另说 —— 本机 IP 怎么变都不影响，只需把固定出口 IP 加一次。 */
  if (opts && opts.egress === "relay") {
    const notNeededR = "发表不需要它：箱里已有的稿子去后台点发表，本机没进箱的跑 node scripts/wx.js handoff 出包再粘。";
    const menuR = "「设置与开发 → 基本配置 → IP 白名单」";
    const head = ip ? ("固定出口 IP 不在白名单：" + ip + "。") : "固定出口 IP 不在白名单（没查到固定出口 IP）。";
    return head + notNeededR
      + "想让 Bot 直接推箱（可选）：现在走的是阿里云固定出口，把" + (ip ? "上面这个 IP" : "阿里云的出口 IP")
      + "加进" + menuR + "一次就长期有效，以后本机 IP 怎么变都不受影响（加完跑 node scripts/wx.js doctor 复验）。";
  }
  const notNeeded = "发表不需要它：箱里已有的稿子去后台点发表，本机没进箱的跑 node scripts/wx.js handoff 出包再粘。";
  const tail = "（加完跑 node scripts/wx.js doctor 复验；出口 IP 会变，变了要重加）";
  const menu = "「设置与开发 → 基本配置 → IP 白名单」";
  if (!ip) {
    return "出口 IP 不在白名单，本机没查到当前 IP。" + notNeeded
      + "想让 Bot 直接推箱（可选）：自己查一下 IP，再加进" + menu + tail;
  }
  return "出口 IP 不在白名单：" + ip + "。" + notNeeded
    + "想让 Bot 直接推箱（可选）：把上面这个 IP 加进" + menu + tail;
}

/**
 * 凭据这一格的两句话不能混。`can_draft=false` 有两个原因：凭据没配、或者凭据
 * 好好的只是出口 IP 被挡。都说成「没有可用凭据」，人会去翻 AppID/Secret
 * —— 而那里本来就是对的（AppID/Secret 均已配置）。
 * @param {{ can_draft?: boolean, errcode?: number }} opts
 * @returns {string}
 */
function capsLine(opts) {
  const canDraft = Boolean(opts && opts.can_draft);
  const errcode = Number((opts && opts.errcode) || 0);
  if (canDraft) return "凭据已通：先 publish 到草稿箱，人看过再 --live";
  if (errcode === 40164) {
    if (opts && opts.egress === "relay") {
      return "凭据是通的，卡在阿里云固定出口 IP 不在白名单：把它加进白名单一次就长期有效；Bot 现在推不了草稿箱，但发表不用 API（箱里那篇去后台点发表）";
    }
    return "凭据是通的，卡在出口 IP 不在白名单：Bot 推不了草稿箱，但发表不用 API（箱里那篇去后台点发表）";
  }
  return "没有可用凭据：全链路可以干跑（选题/写稿/审稿/排版/复盘都不受影响）";
}

module.exports = { egressIp, doctorLine, capsLine, pickIpv4 };
