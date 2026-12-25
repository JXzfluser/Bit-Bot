/* botark_article_card.js — 第 200 轮：BotArk 长报告 Article Card 复刻（A7）
 *
 * 对照来源（/tmp/botark/src/renderer/src/components/chat/MessageBubble.tsx）：
 *   isLongMarkdownReport：!mine && text.length > 360 &&
 *     (含标题/表格/围栏代码块 || text.length > 800)
 *   文章卡：surface 卡（rounded-2xl + hairline + shadow-soft）+ 头（图标砖 + 标题 +
 *     字数元信息 + 展开/收起胶囊 + 「右侧画布阅读」实心胶囊）+ 正文（折叠时 max-h 340px
 *     + 底部渐变遮罩）+ 底栏（展开完整长文 / 在右侧分栏打开）。
 *
 * 落地口径（vanilla JS，不改 app_main.js / 既有 id）：
 *   - 后处理 #log 里已渲染的助手消息：满足阈值才把 .body 包成 .ark-ac 文章卡；
 *   - 标题取正文第一个 h1–h4，去掉 *`；取不到用默认三语标题；
 *   - 阅读入口复用既有 #doc-pane 阅读面（app_main 的打开/关闭/Esc/返回对话接线不动）：
 *     把卡内已渲染的正文节点克隆进 #dp-body，标题写进 #dp-title，隐藏保存钮；
 *   - 跳过外部围栏内容 / 调试行 / 媒体文件卡 / 各类群聊业务卡 / 已有产物卡的消息；
 *   - 文案全部走 i18n_dict.js 的 arkAc* 三语键。
 */
(function () {
  "use strict";

  var FLAG = "arkAcWrapped";
  /* 这些消息形态不包文章卡（宿主通知 / 外部围栏 / 调试 / 媒体 / 群聊业务卡） */
  var SKIP_CLASSES = [
    "has-untrusted",
    "debug-only",
    "media",
    "file-card",
    "host-notice-card",
    "room-qa-card",
    "room-handoff-card",
    "room-phase-gate-card",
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

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }

  function svgFileText() {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/></svg>';
  }

  function svgMaximize() {
    return '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
  }

  function detect(body) {
    var raw = (body.innerText || "").replace(/\s+/g, " ").trim();
    if (raw.length <= 360) return null;
    var structural = body.querySelectorAll("h1,h2,h3,h4,table,pre").length > 0;
    if (!structural && raw.length <= 800) return null;
    return raw;
  }

  function extractTitle(body) {
    var h = body.querySelector("h1,h2,h3,h4");
    if (!h) return T("arkAcTitleDefault");
    var t = (h.textContent || "").replace(/[*`]/g, "").trim();
    return t || T("arkAcTitleDefault");
  }

  function openReader(card, acBody, title) {
    var pane = document.getElementById("doc-pane");
    var dpBody = document.getElementById("dp-body");
    var dpTitle = document.getElementById("dp-title");
    var save = document.getElementById("dp-save");
    if (!pane || !dpBody) return;
    dpBody.textContent = "";
    dpBody.classList.remove("is-md", "is-media");
    var clone = acBody.cloneNode(true);
    clone.classList.add("ark-ac-reader");
    dpBody.appendChild(clone);
    if (dpTitle) dpTitle.textContent = title;
    if (save) save.hidden = true;
    pane.dataset.view = "doc";
    document.body.classList.add("bb-doc-open");
  }

  function buildCard(msg, body) {
    if (body.dataset[FLAG]) return;
    var raw = detect(body);
    if (!raw) return;
    var title = extractTitle(body);
    var len = raw.length;
    var collapsible = len > 720;
    var expanded = false;

    body.classList.add("ark-ac-host");
    if (msg && msg.classList) msg.classList.add("ark-row--article");
    if (msg && msg.dataset) msg.dataset.rowKind = "article";
    var card = el("div", "ark-ac");
    card.dataset.title = title;
    card.dataset.len = String(len);
    if (collapsible) card.classList.add("is-collapsible");

    /* 头部：图标砖 + 标题/元信息 | 展开收起 + 右侧阅读 */
    var head = el("div", "ark-ac-head");
    var titleBtn = el("button", "ark-ac-title-btn");
    titleBtn.type = "button";
    var icon = el("span", "ark-ac-icon");
    icon.innerHTML = svgFileText();
    var titles = el("span", "ark-ac-titles");
    titles.appendChild(el("span", "ark-ac-title", title));
    titles.appendChild(el("span", "ark-ac-meta", T("arkAcMeta", { n: len })));
    titleBtn.appendChild(icon);
    titleBtn.appendChild(titles);
    head.appendChild(titleBtn);

    var acts = el("div", "ark-ac-acts");
    var toggle = null;
    if (collapsible) {
      toggle = el("button", "ark-ac-toggle");
      toggle.type = "button";
      toggle.textContent = T("arkAcToggleExpand");
      acts.appendChild(toggle);
    }
    var open = el("button", "ark-ac-open");
    open.type = "button";
    open.innerHTML = svgMaximize() + "<span>" + T("arkAcOpen") + "</span>";
    acts.appendChild(open);
    head.appendChild(acts);
    card.appendChild(head);

    /* 正文：把既有渲染节点搬进卡片（不重渲 markdown） */
    var acBody = el("div", "ark-ac-body");
    while (body.firstChild) acBody.appendChild(body.firstChild);
    card.appendChild(acBody);

    var fade = el("div", "ark-ac-fade");
    card.appendChild(fade);

    /* 底栏：仅折叠且 >720 字时出现 */
    var foot = null;
    var ft = null;
    if (collapsible) {
      foot = el("div", "ark-ac-foot");
      ft = el("button", "ark-ac-foot-expand");
      ft.type = "button";
      ft.textContent = T("arkAcFooterExpand", { n: len });
      var fo = el("button", "ark-ac-foot-open");
      fo.type = "button";
      fo.textContent = T("arkAcFooterOpen");
      foot.appendChild(ft);
      foot.appendChild(fo);
      card.appendChild(foot);
    }

    body.appendChild(card);
    body.dataset[FLAG] = "1";

    function renderState() {
      card.classList.toggle("is-expanded", expanded);
      if (toggle) toggle.textContent = expanded ? T("arkAcToggleCollapse") : T("arkAcToggleExpand");
      fade.style.display = (!expanded && collapsible) ? "" : "none";
      if (foot) foot.style.display = (!expanded && collapsible) ? "" : "none";
    }
    renderState();

    if (toggle) toggle.addEventListener("click", function () { expanded = !expanded; renderState(); });
    if (ft) ft.addEventListener("click", function () { expanded = true; renderState(); });
    var openReaderHandler = function () { openReader(card, acBody, title); };
    open.addEventListener("click", openReaderHandler);
    if (foot) {
      var fo = foot.querySelector(".ark-ac-foot-open");
      if (fo) fo.addEventListener("click", openReaderHandler);
    }
  }

  var scanning = false;
  function scan() {
    if (scanning) return;
    var log = document.getElementById("log");
    if (!log) return;
    scanning = true;
    try {
      var msgs = log.querySelectorAll(".msg.assistant");
      for (var i = 0; i < msgs.length; i++) {
        var msg = msgs[i];
        var skip = false;
        for (var c = 0; c < SKIP_CLASSES.length; c++) {
          if (msg.classList.contains(SKIP_CLASSES[c])) { skip = true; break; }
        }
        if (skip) continue;
        if (msg.querySelector(".bb-artifact-card")) continue;
        var body = msg.querySelector(".body");
        if (!body || body.dataset[FLAG]) continue;
        try { buildCard(msg, body); } catch (_) { /* 单条失败不挡其它消息 */ }
      }
    } finally {
      scanning = false;
    }
  }

  function wire() {
    scan();
    /* 轮询代替 MutationObserver：避免卡片自身的 DOM 搬迁触发观察者回调形成反馈循环。 */
    setInterval(scan, 1000);
  }

  window.__bitbotArkArticleCard = { scan: scan };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();
})();
