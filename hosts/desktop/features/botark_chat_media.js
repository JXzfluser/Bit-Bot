/* botark_chat_media.js — 第 219 轮：A25 Phase 0 对话富内容阅读装饰器（不重写 app_main）
 *
 * 依据 harness/reports/2026-12-19-chat-rich-content-reading-design.md（第 211 轮设计）。
 * 旧 DOM（app_main.js renderDeliveryMedia / renderMediaGroup / renderDeliveryTextFile /
 * renderDeliveryHtml / voice-memo-card）类名与监听一律不动，这里只在渲染后做一层增强：
 *   - .msg.media .role（attachment）→ 只留读屏（.ark-sr-only）；
 *   - .media-label → 对象卡头：32px 类型图标块（window.__arkIcon）+ 标题（.ark-obj-head）；
 *   - .media-grid → 2 列 4:3（CSS）；>4 张第 4 格叠 +N，其余隐藏（.ark-img-cell / .ark-img-more）；
 *   - 文件卡 pre.fc-snippet 高度超过时加「展开全文 / 收起」胶囊；
 *   - 动作按钮里文案等于「保存」的那颗标 .is-primary（一卡只一颗实心）；
 *   - 灯箱 #dp-body.is-media 的图片加工具条：缩小 / 百分比 / 放大 / 适配窗口（+/−/0 键）。
 * 不改任何业务监听；只读/改自身加的节点。 */
(function () {
  "use strict";
  if (window.__bbArkChatMedia) return;

  function T(k) {
    if (typeof window.t === "function") {
      try { var v = window.t(k); if (v && v !== k) return v; } catch (_) { /* 走兜底 */ }
    }
    return k;
  }

  function icon(name, size) {
    return typeof window.__arkIcon === "function" ? String(window.__arkIcon(name, size || 16)) : "";
  }

  var KIND_ICON = { image: "image", group: "image", audio: "music", video: "video", file: "file-text", html: "layout", other: "file-text" };

  function kindOf(el) {
    if (el.querySelector(".voice-memo-card")) return "audio";
    if (el.classList.contains("media-group") || el.querySelector(".media-grid")) return "group";
    if (el.querySelector("img.delivery-media")) return "image";
    if (el.querySelector("audio.delivery-media")) return "audio";
    if (el.querySelector("video.delivery-media")) return "video";
    if (el.classList.contains("file-card") || el.querySelector("pre.fc-snippet")) return "file";
    if (el.querySelector("iframe.delivery-html")) return "html";
    return "other";
  }

  function makeIc(kind) {
    var ic = document.createElement("span");
    ic.className = "ark-obj-ic";
    ic.setAttribute("aria-hidden", "true");
    ic.innerHTML = icon(KIND_ICON[kind] || "file-text", 16);
    return ic;
  }

  function decorateMediaLabel(body, kind) {
    var lab = body.querySelector(":scope > .media-label");
    if (!lab || lab.dataset.arkObj === "1") return;
    lab.dataset.arkObj = "1";
    lab.classList.add("ark-obj-head");
    var tx = document.createElement("span");
    tx.className = "ark-obj-tx";
    tx.textContent = String(lab.textContent || "").trim();
    lab.textContent = "";
    lab.appendChild(makeIc(kind));
    lab.appendChild(tx);
  }

  function decorateVoiceMemo(el) {
    var vm = el.querySelector(".voice-memo-card");
    if (!vm || vm.dataset.arkObj === "1") return;
    vm.dataset.arkObj = "1";
    var row = vm.querySelector(".vm-row");
    if (row) row.insertBefore(makeIc("audio"), row.firstChild);
  }

  function decorateGrid(body) {
    var grid = body.querySelector(".media-grid");
    if (!grid || grid.dataset.arkGrid === "1") return;
    grid.dataset.arkGrid = "1";
    grid.classList.add("ark-imggrid");
    var imgs = grid.querySelectorAll("img.delivery-media");
    if (imgs.length <= 4) return;
    for (var i = 4; i < imgs.length; i++) imgs[i].classList.add("ark-img-extra");
    var fourth = imgs[3];
    var cell = document.createElement("span");
    cell.className = "ark-img-cell";
    fourth.parentNode.insertBefore(cell, fourth);
    cell.appendChild(fourth);
    var more = document.createElement("span");
    more.className = "ark-img-more";
    more.textContent = "+" + String(imgs.length - 4);
    more.setAttribute("aria-hidden", "true");
    cell.appendChild(more);
  }

  function decorateSnippet(body) {
    var pre = body.querySelector("pre.fc-snippet");
    if (!pre || pre.dataset.arkSnip === "1") return;
    pre.dataset.arkSnip = "1";
    var check = function () {
      if (pre.dataset.arkToggle === "1") return;
      if (pre.scrollHeight <= pre.clientHeight + 6) return;
      pre.dataset.arkToggle = "1";
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ark-snippet-toggle";
      btn.textContent = T("arkObjMore");
      btn.setAttribute("aria-expanded", "false");
      btn.addEventListener("click", function () {
        var on = pre.classList.toggle("is-open");
        btn.textContent = on ? T("arkObjLess") : T("arkObjMore");
        btn.setAttribute("aria-expanded", on ? "true" : "false");
      });
      pre.insertAdjacentElement("afterend", btn);
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(check);
    else setTimeout(check, 60);
  }

  function markPrimaryButtons(body) {
    var saveTxt = T("fcSave");
    var btns = body.querySelectorAll(".fc-actions button");
    for (var i = 0; i < btns.length; i++) {
      if (String(btns[i].textContent || "").trim() === saveTxt) btns[i].classList.add("is-primary");
    }
  }

  /* 第 296 轮：对话内容阅读增强（仍只做渲染后装饰，不改 app_main / 业务监听）
     - 「依据」注脚原本塞在 .body 气泡里，长回复会像正文尾巴；挪到 .ark-row 网格的独立一行（气泡下、meta 上）。
     - Markdown 图片降级成 a.md-extimg 外链卡片后，给左侧图标槽填上 registry 里的 image 图标（不加载远端图）。 */
  function decorateEvidence(sc) {
    if (!sc || !sc.querySelectorAll) return;
    var list = sc.querySelectorAll(".msg.assistant.ark-row > .body > .msg-evidence");
    for (var i = 0; i < list.length; i++) {
      var ev = list[i];
      var body = ev.parentNode;
      var msg = body && body.parentNode;
      if (!msg || !msg.classList || !msg.classList.contains("ark-row")) continue;
      var meta = msg.querySelector(":scope > .msg-actions");
      if (meta) msg.insertBefore(ev, meta);
      else msg.appendChild(ev);
      ev.dataset.arkEv = "1";
    }
  }

  function decorateExtimg(sc) {
    if (!sc || !sc.querySelectorAll) return;
    var list = sc.querySelectorAll("a.md-extimg");
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      var ic = a.querySelector(".md-extimg-ic");
      if (!ic || ic.dataset.arkIc === "1") continue;
      ic.dataset.arkIc = "1";
      ic.innerHTML = icon("image", 14);
    }
  }

  function decorate(el) {
    if (!el || el.nodeType !== 1) return;
    if (!el.classList.contains("msg") || !el.classList.contains("media")) return;
    if (el.dataset.arkMedia === "1") return;
    var body = el.querySelector(":scope > .body");
    if (!body) return;
    var kind = kindOf(el);
    el.dataset.arkMedia = "1";
    el.dataset.arkKind = kind;
    el.classList.add("ark-media");
    var role = el.querySelector(":scope > .role");
    if (role) role.classList.add("ark-sr-only");
    if (el.querySelector(".voice-memo-card")) {
      decorateVoiceMemo(el);
    } else {
      decorateMediaLabel(body, kind);
      decorateGrid(body);
      decorateSnippet(body);
      markPrimaryButtons(body);
    }
  }

  function decorateAll(root) {
    var sc = root || document.getElementById("log");
    if (!sc) return;
    if (sc.classList && sc.classList.contains("msg")) {
      decorate(sc);
      decorateEvidence(sc);
      decorateExtimg(sc);
      return;
    }
    var list = sc.querySelectorAll ? sc.querySelectorAll(".msg.media") : [];
    for (var i = 0; i < list.length; i++) decorate(list[i]);
    decorateEvidence(sc);
    decorateExtimg(sc);
  }

  /* ── 灯箱图片工具条（#doc-pane .dp-bar 一体化） ─────────────────────────
     第 305 轮：阅读面头部统一为「返回图标 + 标题/元信息 + 缩放段控 + 保存主按钮」，
     原来独立悬在正文顶部的四颗文字胶囊收进头部胶囊槽；图片区只留画布与图片，
     默认适配窗口、缩放时出现滚动条，不再被工具条挤掉底部。 */
  var lbZoom = 1;
  var lbImgRef = null;

  function formatBytes(n) {
    var v = Number(n) || 0;
    if (!v) return "";
    if (v < 1024) return v + " B";
    if (v < 1048576) return Math.max(1, Math.round(v / 1024)) + " KB";
    return (v / 1048576).toFixed(1) + " MB";
  }

  function buildDpTitle(img, force) {
    var title = document.getElementById("dp-title");
    if (!title) return;
    var has = !!title.querySelector(".dp-title-main");
    var raw;
    if (has) {
      if (!force) return;
      raw = title.dataset.arkMediaTitle || "";
    } else {
      raw = String(title.textContent || "").trim();
      title.dataset.arkMediaTitle = raw;
    }
    var text = raw;
    var bytes = "";
    var mb = text.match(/(\d+)\s*B$/);
    if (mb) {
      bytes = mb[1];
      text = text.replace(/\s*·\s*\d+\s*B$/, "").trim();
    }
    var parts = text.split(" · ").map(function (x) { return x.trim(); }).filter(Boolean);
    var file = "";
    if (parts.length > 1) file = parts.pop();
    var lead = parts.join(" · ");
    var main = lead || file || raw;
    var meta = [];
    if (lead && file) meta.push(file);
    if (img && img.naturalWidth && img.naturalHeight) meta.push(img.naturalWidth + " × " + img.naturalHeight);
    var bs = formatBytes(bytes);
    if (bs) meta.push(bs);
    title.textContent = "";
    var tMain = document.createElement("span");
    tMain.className = "dp-title-main";
    tMain.textContent = main;
    tMain.title = main;
    var tMeta = document.createElement("span");
    tMeta.className = "dp-title-meta";
    tMeta.textContent = meta.join(" · ");
    title.appendChild(tMain);
    title.appendChild(tMeta);
  }

  function ensureLbBar(body) {
    var pane = document.getElementById("doc-pane");
    var head = pane && pane.querySelector(":scope > .dp-bar");
    if (!head) return null;
    var bar = head.querySelector(".ark-lb-bar");
    if (bar) return bar;
    bar = document.createElement("div");
    bar.className = "ark-lb-bar";
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", T("arkLbGroup"));
    function mkIconBtn(name, key, fn) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "ark-lb-btn";
      b.innerHTML = icon(name, 16);
      b.title = T(key);
      b.setAttribute("aria-label", T(key));
      b.addEventListener("click", fn);
      return b;
    }
    var out = mkIconBtn("minus", "arkLbZoomOut", function () { setLbZoom(body, lbZoom - 0.25); });
    var pct = document.createElement("button");
    pct.type = "button";
    pct.className = "ark-lb-pct";
    pct.textContent = "100%";
    pct.title = T("arkLbZoomReset");
    pct.setAttribute("aria-label", T("arkLbZoomReset"));
    pct.addEventListener("click", function () { setLbZoom(body, 1); });
    var inc = mkIconBtn("plus", "arkLbZoomIn", function () { setLbZoom(body, lbZoom + 0.25); });
    var sep = document.createElement("span");
    sep.className = "ark-lb-sep";
    sep.setAttribute("aria-hidden", "true");
    var fit = mkIconBtn("fit", "arkLbZoomFit", function () { setLbZoom(body, 1); });
    bar.appendChild(out);
    bar.appendChild(pct);
    bar.appendChild(inc);
    bar.appendChild(sep);
    bar.appendChild(fit);
    var save = head.querySelector("#dp-save");
    if (save) head.insertBefore(bar, save);
    else head.appendChild(bar);
    return bar;
  }

  function clearLbChrome(head) {
    if (!head) return;
    var old = head.querySelector(".ark-lb-bar");
    if (old) old.remove();
  }

  function applyLbZoom(body) {
    var img = body.querySelector(":scope > img.ark-lb-img");
    if (!img) return;
    if (lbZoom === 1) img.style.transform = "";
    else img.style.transform = "scale(" + String(Math.round(lbZoom * 100) / 100) + ")";
    var zoomed = lbZoom !== 1;
    if (body.classList.contains("is-zoomed") !== zoomed) body.classList.toggle("is-zoomed", zoomed);
    var pct = document.querySelector("#doc-pane .ark-lb-pct");
    var label = String(Math.round(lbZoom * 100)) + "%";
    if (pct && pct.textContent !== label) pct.textContent = label;
  }

  function setLbZoom(body, v) {
    lbZoom = Math.max(0.5, Math.min(3, Math.round(v * 100) / 100));
    applyLbZoom(body);
  }

  function decorateLightbox() {
    var body = document.getElementById("dp-body");
    if (!body) return;
    var pane = document.getElementById("doc-pane");
    var head = pane && pane.querySelector(":scope > .dp-bar");
    var img = body.classList.contains("is-media") ? body.querySelector(":scope > img") : null;
    if (!img) {
      if (lbImgRef) { lbImgRef = null; lbZoom = 1; }
      if (body.dataset.arkLb) delete body.dataset.arkLb;
      if (body.classList.contains("is-zoomed")) body.classList.remove("is-zoomed");
      clearLbChrome(head);
      return;
    }
    if (lbImgRef !== img) {
      lbImgRef = img;
      lbZoom = 1;
      body.dataset.arkLb = "1";
      if (!img.classList.contains("ark-lb-img")) img.classList.add("ark-lb-img");
      if (img.dataset.arkLbBound !== "1") {
        img.dataset.arkLbBound = "1";
        img.addEventListener("load", function () {
          if (body.contains(img)) {
            buildDpTitle(img, true);
            applyLbZoom(body);
          }
        });
      }
    }
    ensureLbBar(body);
    buildDpTitle(img, false);
    applyLbZoom(body);
  }

  function decorateChrome() {
    var back = document.getElementById("dp-back");
    if (!back) return;
    var ic = back.querySelector(".dp-back-ic");
    if (ic && !ic.firstChild) ic.innerHTML = icon("chevron-left", 18);
  }

  document.addEventListener("keydown", function (ev) {
    var body = document.getElementById("dp-body");
    if (!body || body.dataset.arkLb !== "1" || !body.classList.contains("is-media")) return;
    if (ev.key === "+" || ev.key === "=") { ev.preventDefault(); setLbZoom(body, lbZoom + 0.25); }
    else if (ev.key === "-") { ev.preventDefault(); setLbZoom(body, lbZoom - 0.25); }
    else if (ev.key === "0") { ev.preventDefault(); setLbZoom(body, 1); }
  });

  function boot() {
    decorateChrome();
    var log = document.getElementById("log");
    if (log) {
      decorateAll(log);
      try {
        new MutationObserver(function (muts) {
          for (var i = 0; i < muts.length; i++) {
            var added = muts[i].addedNodes || [];
            for (var j = 0; j < added.length; j++) {
              var n = added[j];
              if (n.nodeType !== 1) continue;
              if (n.classList && n.classList.contains("msg") && n.classList.contains("media")) decorate(n);
              else if (n.querySelectorAll) decorateAll(n);
            }
          }
          decorateEvidence(log);
          decorateExtimg(log);
        }).observe(log, { childList: true, subtree: true });
      } catch (_) { /* 无 MutationObserver 时首屏 decorateAll 仍生效 */ }
    }
    /* 行重排（ark-row）与注脚挂载可能不同拍：低频补扫一次，幂等且只动未处理的节点。 */
    setInterval(function () { decorateEvidence(log); decorateExtimg(log); }, 800);
    var pane = document.getElementById("doc-pane");
    if (pane) {
      try {
        new MutationObserver(function () { decorateLightbox(); }).observe(pane, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
      } catch (_) { /* ignore */ }
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  /* 切会话 / 重进对话后的补扫（app_main 每次重渲染 log 都是新建节点，观察者已盯住 #log）。 */
  window.__bbArkChatMedia = {
    decorate: decorate,
    decorateAll: function () { decorateAll(null); },
    decorateEvidence: function () { decorateEvidence(document.getElementById("log")); },
    decorateExtimg: function () { decorateExtimg(document.getElementById("log")); },
    decorateLightbox: decorateLightbox,
  };
})();