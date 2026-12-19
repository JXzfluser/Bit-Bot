/* botark_error_copy.js — 第 202 轮：失败卡网络错误人话归一化（A10 剩余）
 *                    第 204 轮：同一套规则扩到指挥台「任务推进」列表 / 任务步骤
 *
 * 背景：app_main 的 hopFailPlain 在 code 未命中已知类别时，回退把 reason 前 120 字
 * 直接放进 `.room-qa-why` 公开行；reason 里常带 `connect ETIMEDOUT IP:443` /
 * `ECONNREFUSED` / `getaddrinfo ENOTFOUND` / `ECONNRESET` / `socket hang up` /
 * 502-504 等原始英文网络错误。指挥台（command_center.js）的「任务推进」列表与任务步骤
 * 也把同一份 reason 原样塞进 `.cmd-line` / `.cmd-step-text`（第 204 轮实测 25 条任务里
 * 11 条 = 22 个节点是 `connect ECONNREFUSED 128.242.245.221:443` 这类串）。
 * 按 botark-design 铁律 8（错误态说人话、不回显 errcode、路径、技术词），本模块在渲染后做后处理：
 *   - 识别尾部网络错误类别，替换为三语人话（保留「<谁> 这一步没交出可用的结果：」「<谁>：」前缀）；
 *   - 原始错误保留在既有 `.room-qa-raw` 技术详情（app_main 已渲染），另存 `dataset.arkEcRaw`；
 *   - 不改 app_main.js / command_center.js / 既有 id / 业务逻辑；纯渲染层增量，不新增同步 IPC。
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

  /* 归一化扫描面：群聊失败卡公开行 + 指挥台任务推进行 / 任务步骤行。
     第 204 轮只加选择器，不加新规则、不新造文案键（复用 202 轮三语 15 键）。 */
  var TARGETS = [
    "#log .room-qa-why",
    "#cmd-detail .cmd-line",
    "#cmd-detail .cmd-step-text",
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

  /* 前缀只认「冒号后面紧跟一段网络错误」的情况：
     - `.room-qa-why`：「情报侦察员 这一步没交出可用的结果：connect ETIMEDOUT 1.2.3.4:443」→ 保留冒号前；
     - 指挥台 `.cmd-line`：「情报侦察员：connect ECONNREFUSED 1.2.3.4:443」→ 保留「情报侦察员：」；
     - 指挥台 `.cmd-step-text`：「connect ETIMEDOUT 1.2.3.4:443」里的冒号属于 IP:端口（后面是 443，
       不是错误类别）→ 不算前缀，整段替换。 */
  function prefixOf(raw) {
    var idx = raw.search(/[:：]/);
    if (idx < 0 || idx > 40) return "";
    var after = raw.slice(idx + 1).trim();
    if (!after || !classify(after)) return "";
    var head = raw.slice(0, idx + 1);
    if (/[\/\\]|https?:|\b(error|err|exception|failed|connect)\b/i.test(head)) return "";
    return head;
  }

  function normalize(node) {
    if (!node || node.dataset[FLAG] === "1") return false;
    var raw = String(node.textContent || "");
    if (!raw) return false;
    var key = classify(raw);
    if (!key) return false;
    var prefix = prefixOf(raw);
    node.dataset.arkEcRaw = raw;
    node.textContent = prefix + T(key);
    node.dataset[FLAG] = "1";
    return true;
  }

  function scan() {
    for (var t = 0; t < TARGETS.length; t++) {
      var nodes = document.querySelectorAll(TARGETS[t]);
      for (var i = 0; i < nodes.length; i++) normalize(nodes[i]);
    }
  }

  setInterval(scan, 1000);
  window.__bitbotArkErrorCopy = { scan: scan, classify: classify, normalize: normalize, targets: TARGETS };
})();