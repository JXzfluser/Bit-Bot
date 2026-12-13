"use strict";

/**
 * 账号这一格：白名单（errcode 40164）是唯一还需人动手的阻塞。
 *
 * Bot 改不了白名单，但能把它从「你自己去查出口 IP」缩成「加这一条」。出口 IP 会变
 * （12-11 加过的 113.80.15.229 后来又失效），所以每次都现查，不缓存、不写死。
 *
 * 只做两件事：查当前出口 IP、拼那一句照做的话。查不到就说查不到，不编。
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
 * @param {{ errcode?: number, ip?: string }} opts
 * @returns {string} 不需要说时返回空串
 */
function doctorLine(opts) {
  const errcode = Number((opts && opts.errcode) || 0);
  const ip = String((opts && opts.ip) || "").trim();
  if (errcode !== 40164) return "";
  const tail = "（加完跑 node scripts/wx.js doctor 复验；出口 IP 会变，变了要重加）";
  if (!ip) {
    return "出口 IP 不在白名单，本机没查到当前 IP：自己查一下，再加进「设置与开发 → 基本配置 → IP 白名单」" + tail;
  }
  return "把这一个 IP 加进「设置与开发 → 基本配置 → IP 白名单」：" + ip + tail;
}

module.exports = { egressIp, doctorLine, pickIpv4 };
