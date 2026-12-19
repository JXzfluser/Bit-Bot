/* botark_error_copy.js — 第 202 轮：失败卡网络错误人话归一化（A10 剩余）
 *
 * 背景：app_main 的 hopFailPlain 在 code 未命中已知类别时，回退把 reason 前 120 字
 * 直接放进 `.room-qa-why` 公开行；reason 里常带 `connect ETIMEDOUT IP:443` /
 * `ECONNREFUSED` / `getaddrinfo ENOTFOUND` / `ECONNRESET` / `socket hang up` /
 * 502-504 等原始英文网络错误。按 botark-design 铁律 8（错误态说人话、不回显 errcode、
 * 路径、技术词），本模块在渲染后对 `#log` 里的 `.room-qa-why` 做后处理：
 *   - 识别尾部网络错误类别，替换为三语人话（保留头部「<谁> 这一步没交出可用的结果」前缀）；
 *   - 原始错误保留在既有 `.room-qa-raw` 技术详情（app_main 已渲染），另存 `dataset.arkEcRaw`；
 *   - 不改 app_main.js / 既有 id / 业务逻辑；纯渲染层增量，不新增同步 IPC。
 */
(function () {
  "use strict";

  var FLAG = "arkEcNorm";

  /* 规则顺序即优先级：先超时/拒绝，再 DNS，再中断，再服务端 5xx。 */
  var RULES = [
    { re: /ETIMEDOUT|timed?\s*out|handshake timed out|connect timeout/i, key: "roomQaNetTimeout" },
    { re: /ECONNREFUSED|connection refused|connect refused/i, key: "roomQaNetRefused" },
    { re: /ENOTFOUND|EAI_AGAIN|getaddrinfo|dns lookup|resolve\s+(domain|host)/i, key: "roomQaNetDns" },
    { re: /ECONNRESET|EPIPE|socket hang up|connection reset|broken pipe/i, key: "roomQaNetReset" },
    { re: /\b(502|503|504)\b|bad gateway|service unavailable|gateway timeout/i, key: "roomQaNetUnavailable" },
  ];

  function T(key, params) {
    var dict = window.__bitbotI18nDict || {};
    var lang = "";
    try { lang = String(document.documentElement.lang || ""); } catch (_) { lang = ""; }
    var d = dict[lang] || dict["zh-CN"] || {};
    var s = d[key];
    if (s == null) s = (dict["zh-CN"] || {})[key];
    if (s == null) s = key;
    if (params) {
      s = s.replace(/\{\{\s*(\w+)\s*\}\}|\{\s*(\w+)\s*\}/g, function (m, a, b) {
        var v = params[a || b];
        return v == null ? m : String(v);
      });
    }
    return s;
  }

  function classify(text) {
    for (var i = 0; i < RULES.length; i++) {
      if (RULES[i].re.test(text)) return RULES[i].key;
    }
    return null;
  }

  function normalize(node) {
    if (!node || node.dataset[FLAG] === "1") return false;
    var raw = String(node.textContent || "");
    if (!raw) return false;
    var key = classify(raw);
    if (!key) return false;
    /* 前缀：第一个冒号前的「<谁> 这一步没交出可用的结果」；冒号后的原始错误整段替换。 */
    var m = raw.match(/^([^:：]*[:：])?\s*([\s\S]*)$/);
    var prefix = m && m[1] ? m[1] : "";
    node.dataset.arkEcRaw = raw;
    node.textContent = prefix + T(key);
    node.dataset[FLAG] = "1";
    return true;
  }

  function scan() {
    var log = document.getElementById("log");
    if (!log) return;
    var nodes = log.querySelectorAll(".room-qa-why");
    for (var i = 0; i < nodes.length; i++) normalize(nodes[i]);
  }

  setInterval(scan, 1000);
  window.__bitbotArkErrorCopy = { scan: scan, classify: classify, normalize: normalize };
})();
