/* botark_image_lightbox.js — 第 306 轮：图片灯箱弹层（主流 Agent 查看器交互）
 *
 * 为什么不再把图片塞进 #doc-pane：那张阅读面一次性接管整列对话，
 * 看一张图要先「离开对话」再「返回对话」。图片是快看一眼的轻内容，
 * 主流 Agent 都做成覆盖在对话上的弹层：点遮罩 / Esc 关闭，对话滚动位置不变。
 *
 * 只处理 mime=image/*；文档/分享仍走 #doc-pane。入口由 app_main 的
 * openArtifactLightbox 在开头拦截并调用 window.__bbImageLightbox.open。
 * 行为：滚轮/双击缩放、放大后拖拽平移、+-/0 键、左右键切图、底栏缩略图、保存、焦点回退。
 */
(function () {
  "use strict";
  if (window.__bbImageLightbox) return;

  function T(k) {
    if (typeof window.t === "function") {
      try { var v = window.t(k); if (v && v !== k) return v; } catch (_) { /* fall back */ }
    }
    var dict = window.__bitbotI18nDict || {};
    var lang = "";
    try { lang = String(document.documentElement.lang || ""); } catch (_) { lang = ""; }
    var d = dict[lang] || dict["zh-CN"] || {};
    return d[k] || k;
  }

  function icon(name, size) {
    return typeof window.__arkIcon === "function" ? String(window.__arkIcon(name, size || 16)) : "";
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }

  function basename(p) {
    var s = String(p || "");
    var i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
    return i >= 0 ? s.slice(i + 1) : s;
  }

  function fmtBytes(n) {
    var v = Number(n) || 0;
    if (!v) return "";
    if (v < 1024) return v + " B";
    if (v < 1048576) return Math.max(1, Math.round(v / 1024)) + " KB";
    return (v / 1048576).toFixed(1) + " MB";
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  var active = null;

  function close() {
    if (!active) return;
    var a = active;
    active = null;
    document.removeEventListener("keydown", a.onKey, true);
    if (a.observer) { try { a.observer.disconnect(); } catch (_) { /* ignore */ } }
    if (a.el && a.el.parentNode) a.el.parentNode.removeChild(a.el);
    if (document.body.classList.contains("img-lb-open")) document.body.classList.remove("img-lb-open");
    if (a.prevFocus && typeof a.prevFocus.focus === "function") {
      try { a.prevFocus.focus(); } catch (_) { /* ignore */ }
    }
  }

  function open(art, titleText, gallery) {
    if (!art) return false;
    close();

    var items = [];
    if (gallery && Array.isArray(gallery.items) && gallery.items.length > 1) {
      for (var gi = 0; gi < gallery.items.length; gi++) {
        var it = gallery.items[gi];
        if (it && it.art) items.push({ art: it.art, path: it.path || it.art.path || "", label: it.label || "" });
      }
    }
    if (!items.length) items.push({ art: art, path: art.path || "", label: titleText || "" });
    var startIdx = gallery && gallery.items && gallery.items.length > 1 ? Math.max(0, Math.min(items.length - 1, Number(gallery.index) || 0)) : 0;

    var ctx = {
      zoom: 1,
      panX: 0,
      panY: 0,
      dragging: false,
      idx: startIdx,
      items: items,
      leadTitle: "",
      toastTimer: 0,
      prevFocus: document.activeElement,
    };

    var root = el("div", "img-lb");
    var panel = el("div", "img-lb-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", T("lbGalleryAria"));

    /* ── 头部 ── */
    var head = el("div", "img-lb-head");
    var closeBtn = el("button", "img-lb-icon img-lb-close");
    closeBtn.type = "button";
    closeBtn.innerHTML = icon("close", 18);
    closeBtn.title = T("lbClose");
    closeBtn.setAttribute("aria-label", T("lbClose"));
    closeBtn.addEventListener("click", close);

    var titles = el("div", "img-lb-titles");
    var titleEl = el("span", "img-lb-title");
    var metaEl = el("span", "img-lb-meta");
    titles.appendChild(titleEl);
    titles.appendChild(metaEl);

    var tools = el("div", "img-lb-tools");
    var zoomBar = el("div", "img-lb-zoom");
    zoomBar.setAttribute("role", "group");
    zoomBar.setAttribute("aria-label", T("arkLbGroup"));

    function mkZoomBtn(name, key, fn) {
      var b = el("button");
      b.type = "button";
      b.innerHTML = icon(name, 16);
      b.title = T(key);
      b.setAttribute("aria-label", T(key));
      b.addEventListener("click", fn);
      return b;
    }
    var outBtn = mkZoomBtn("minus", "arkLbZoomOut", function () { setZoom(ctx.zoom - 0.25, null, null); });
    var pctBtn = el("button", "img-lb-pct", "100%");
    pctBtn.type = "button";
    pctBtn.title = T("arkLbZoomReset");
    pctBtn.setAttribute("aria-label", T("arkLbZoomReset"));
    pctBtn.addEventListener("click", function () { resetView(); });
    var inBtn = mkZoomBtn("plus", "arkLbZoomIn", function () { setZoom(ctx.zoom + 0.25, null, null); });
    zoomBar.appendChild(outBtn);
    zoomBar.appendChild(pctBtn);
    zoomBar.appendChild(inBtn);
    var zsep = el("span", "img-lb-sep");
    zsep.setAttribute("aria-hidden", "true");
    zoomBar.appendChild(zsep);
    zoomBar.appendChild(mkZoomBtn("fit", "arkLbZoomFit", function () { resetView(); }));

    var saveBtn = el("button", "img-lb-icon img-lb-save");
    saveBtn.type = "button";
    saveBtn.innerHTML = icon("download", 16);
    saveBtn.title = T("lbSave");
    saveBtn.setAttribute("aria-label", T("lbSave"));

    tools.appendChild(zoomBar);
    tools.appendChild(saveBtn);
    head.appendChild(closeBtn);
    head.appendChild(titles);
    head.appendChild(tools);

    /* ── 画布 ── */
    var stage = el("div", "img-lb-stage");
    var img = el("img", "img-lb-img");
    img.alt = "";
    img.draggable = false;
    stage.title = T("lbZoomHint");
    stage.appendChild(img);

    /* ── 底栏画廊 ── */
    var foot = el("div", "img-lb-gallery");
    var prevBtn = el("button", "img-lb-nav img-lb-prev");
    prevBtn.type = "button";
    prevBtn.innerHTML = icon("chevron-left", 18);
    prevBtn.title = T("lbGalleryPrev");
    prevBtn.setAttribute("aria-label", T("lbGalleryPrev"));
    var countEl = el("span", "img-lb-count", "1 / 1");
    var nextBtn = el("button", "img-lb-nav img-lb-next");
    nextBtn.type = "button";
    nextBtn.innerHTML = icon("chevron-right", 18);
    nextBtn.title = T("lbGalleryNext");
    nextBtn.setAttribute("aria-label", T("lbGalleryNext"));
    var thumbsEl = el("div", "img-lb-thumbs");
    var thumbBtns = [];
    for (var ti = 0; ti < items.length; ti++) {
      (function (index) {
        var tb = el("button", "img-lb-thumb");
        tb.type = "button";
        tb.title = items[index].label || String(index + 1);
        var timg = document.createElement("img");
        timg.src = (items[index].art && items[index].art.data_url) || "";
        timg.alt = items[index].label || String(index + 1);
        tb.appendChild(timg);
        tb.addEventListener("click", function () { renderItem(index); });
        thumbsEl.appendChild(tb);
        thumbBtns.push(tb);
      })(ti);
    }
    foot.appendChild(prevBtn);
    foot.appendChild(countEl);
    foot.appendChild(nextBtn);
    foot.appendChild(thumbsEl);
    if (items.length <= 1) foot.hidden = true;
    prevBtn.addEventListener("click", function () { renderItem(ctx.idx - 1); });
    nextBtn.addEventListener("click", function () { renderItem(ctx.idx + 1); });

    var toast = el("div", "img-lb-toast");
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");

    panel.appendChild(head);
    panel.appendChild(stage);
    panel.appendChild(foot);
    panel.appendChild(toast);
    root.appendChild(panel);

    /* ── 状态与视图 ── */
    function showToast(text) {
      toast.textContent = String(text || "");
      toast.classList.add("is-on");
      if (ctx.toastTimer) clearTimeout(ctx.toastTimer);
      ctx.toastTimer = setTimeout(function () { toast.classList.remove("is-on"); }, 2400);
    }

    function fitImage() {
      var sr = stage.getBoundingClientRect();
      var availW = Math.max(0, sr.width - 40);
      var availH = Math.max(0, sr.height - 40);
      var nw = img.naturalWidth || 0;
      var nh = img.naturalHeight || 0;
      if (!nw || !nh || !availW || !availH) return;
      var scale = Math.min(availW / nw, availH / nh, 1);
      var w = Math.max(1, Math.round(nw * scale));
      var h = Math.max(1, Math.round(nh * scale));
      if (img.style.width !== w + "px") img.style.width = w + "px";
      if (img.style.height !== h + "px") img.style.height = h + "px";
    }

    function updateMeta(item) {
      var itemArt = (item && item.art) || {};
      var file = basename((item && item.path) || itemArt.path || itemArt.name || (item && item.label) || "");
      var lead = ctx.leadTitle && ctx.leadTitle !== file ? ctx.leadTitle : "";
      var main = lead || file || ctx.leadTitle || "Image";
      titleEl.textContent = main;
      titleEl.title = main;
      img.alt = main;
      var parts = [];
      if (lead && file) parts.push(file);
      var w = itemArt.width || img.naturalWidth || 0;
      var h = itemArt.height || img.naturalHeight || 0;
      if (w && h) parts.push(w + " × " + h);
      var bs = fmtBytes(itemArt.bytes);
      if (bs) parts.push(bs);
      metaEl.textContent = parts.join(" · ");
    }

    function updateGallery() {
      var n = items.length;
      countEl.textContent = String(ctx.idx + 1) + " / " + String(n);
      countEl.dataset.i18nSkip = "1";
      for (var i = 0; i < thumbBtns.length; i++) {
        var on = i === ctx.idx;
        if (thumbBtns[i].classList.contains("is-active") !== on) thumbBtns[i].classList.toggle("is-active", on);
        if (on) thumbBtns[i].setAttribute("aria-current", "true");
        else thumbBtns[i].removeAttribute("aria-current");
      }
    }

    function clampPan() {
      if (ctx.zoom <= 1) { ctx.panX = 0; ctx.panY = 0; return; }
      var sr = stage.getBoundingClientRect();
      var baseW = img.offsetWidth || sr.width;
      var baseH = img.offsetHeight || sr.height;
      var maxX = Math.max(0, (baseW * ctx.zoom - sr.width) / 2);
      var maxY = Math.max(0, (baseH * ctx.zoom - sr.height) / 2);
      ctx.panX = clamp(ctx.panX, -maxX, maxX);
      ctx.panY = clamp(ctx.panY, -maxY, maxY);
    }

    function applyTransform() {
      clampPan();
      if (ctx.zoom === 1 && ctx.panX === 0 && ctx.panY === 0) img.style.transform = "";
      else img.style.transform = "translate(" + Math.round(ctx.panX) + "px," + Math.round(ctx.panY) + "px) scale(" + ctx.zoom + ")";
      fitImage();
      if (img.classList.contains("is-dragging") !== ctx.dragging) img.classList.toggle("is-dragging", ctx.dragging);
      var zoomed = ctx.zoom > 1 || ctx.zoom < 1;
      if (stage.classList.contains("is-zoomed") !== zoomed) stage.classList.toggle("is-zoomed", zoomed);
      if (stage.classList.contains("is-dragging") !== ctx.dragging) stage.classList.toggle("is-dragging", ctx.dragging);
      var label = String(Math.round(ctx.zoom * 100)) + "%";
      if (pctBtn.textContent !== label) pctBtn.textContent = label;
    }

    function setZoom(next, cx, cy) {
      next = clamp(Math.round(next * 100) / 100, 0.5, 4);
      if (next === ctx.zoom) return;
      var sr = stage.getBoundingClientRect();
      var px = cx == null ? sr.left + sr.width / 2 : cx;
      var py = cy == null ? sr.top + sr.height / 2 : cy;
      var dx = px - (sr.left + sr.width / 2);
      var dy = py - (sr.top + sr.height / 2);
      var ratio = next / ctx.zoom;
      ctx.panX = dx - (dx - ctx.panX) * ratio;
      ctx.panY = dy - (dy - ctx.panY) * ratio;
      ctx.zoom = next;
      if (ctx.zoom <= 1) { ctx.panX = 0; ctx.panY = 0; }
      applyTransform();
    }

    function resetView() {
      ctx.zoom = 1;
      ctx.panX = 0;
      ctx.panY = 0;
      ctx.dragging = false;
      applyTransform();
    }

    function renderItem(i) {
      var n = items.length;
      if (!n) return;
      ctx.idx = ((i % n) + n) % n;
      var item = items[ctx.idx] || {};
      var itemArt = item.art || {};
      var path = item.path || itemArt.path || "";
      img.src = itemArt.data_url || "";
      img.onload = function () { fitImage(); updateMeta(item); applyTransform(); };
      updateMeta(item);
      saveBtn.dataset.path = path;
      saveBtn.hidden = !(path && window.bitbot && typeof window.bitbot.saveArtifact === "function");
      resetView();
      updateGallery();
      if (n > 1) {
        var prev = items[(ctx.idx - 1 + n) % n];
        var next = items[(ctx.idx + 1) % n];
        if (prev && prev.art && prev.art.data_url) { var pim = new Image(); pim.src = prev.art.data_url; }
        if (next && next.art && next.art.data_url) { var nim = new Image(); nim.src = next.art.data_url; }
      }
    }

    /* 保存 */
    saveBtn.addEventListener("click", async function () {
      var path = saveBtn.dataset.path;
      if (!path || !window.bitbot || typeof window.bitbot.saveArtifact !== "function" || saveBtn.dataset.busy) return;
      saveBtn.dataset.busy = "1";
      try {
        var r = await window.bitbot.saveArtifact(path);
        if (r && r.ok) {
          saveBtn.innerHTML = icon("check", 16);
          showToast(T("lbSaved").replace("{p}", basename(path)));
          setTimeout(function () {
            if (active === ctx) saveBtn.innerHTML = icon("download", 16);
          }, 1600);
        } else if (r && !r.canceled) {
          showToast(T("lbSaveFailed").replace("{t}", String((r && r.error) || "")));
        }
      } catch (e) {
        showToast(T("lbSaveFailed").replace("{t}", String((e && e.message) || e)));
      } finally {
        delete saveBtn.dataset.busy;
      }
    });

    /* 滚轮 / 双击 / 拖拽 */
    stage.addEventListener("wheel", function (e) {
      e.preventDefault();
      var factor = Math.exp(-Number(e.deltaY || 0) * 0.0015);
      setZoom(ctx.zoom * factor, e.clientX, e.clientY);
    }, { passive: false });

    stage.addEventListener("dblclick", function (e) {
      if (ctx.zoom > 1 || ctx.zoom < 1) resetView();
      else setZoom(2, e.clientX, e.clientY);
    });

    stage.addEventListener("pointerdown", function (e) {
      if (e.button !== 0 || ctx.zoom <= 1) return;
      e.preventDefault();
      ctx.dragging = true;
      var startX = e.clientX;
      var startY = e.clientY;
      var basePanX = ctx.panX;
      var basePanY = ctx.panY;
      try { stage.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      function onMove(ev) {
        ctx.panX = basePanX + (ev.clientX - startX);
        ctx.panY = basePanY + (ev.clientY - startY);
        applyTransform();
      }
      function onUp() {
        ctx.dragging = false;
        try { stage.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        stage.removeEventListener("pointermove", onMove);
        stage.removeEventListener("pointerup", onUp);
        stage.removeEventListener("pointercancel", onUp);
        applyTransform();
      }
      ctx.dragging = true;
      applyTransform();
      stage.addEventListener("pointermove", onMove);
      stage.addEventListener("pointerup", onUp);
      stage.addEventListener("pointercancel", onUp);
    });

    root.addEventListener("click", function (e) {
      if (e.target === root) close();
    });

    ctx.onKey = function (e) {
      if (active !== ctx) return;
      var key = e.key;
      if (key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      if (key === "ArrowLeft" && items.length > 1) {
        e.preventDefault();
        e.stopPropagation();
        renderItem(ctx.idx - 1);
        return;
      }
      if (key === "ArrowRight" && items.length > 1) {
        e.preventDefault();
        e.stopPropagation();
        renderItem(ctx.idx + 1);
        return;
      }
      if (key === "+" || key === "=") { e.preventDefault(); e.stopPropagation(); setZoom(ctx.zoom + 0.25, null, null); return; }
      if (key === "-" || key === "_") { e.preventDefault(); e.stopPropagation(); setZoom(ctx.zoom - 0.25, null, null); return; }
      if (key === "0") { e.preventDefault(); e.stopPropagation(); resetView(); return; }
      if (key === "Tab") {
        var list = panel.querySelectorAll("button:not([disabled]):not([hidden])");
        if (!list.length) return;
        var first = list[0];
        var last = list[list.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };

    if (typeof ResizeObserver === "function") {
      var ro = new ResizeObserver(function () { fitImage(); applyTransform(); });
      ro.observe(stage);
      ctx.observer = ro;
    }

    var leadFile = basename((items[startIdx] && (items[startIdx].path || (items[startIdx].art && items[startIdx].art.path))) || "");
    ctx.leadTitle = titleText && titleText !== leadFile ? titleText : "";
    ctx.el = root;
    active = ctx;
    document.addEventListener("keydown", ctx.onKey, true);
    document.body.appendChild(root);
    document.body.classList.add("img-lb-open");
    renderItem(startIdx);
    try { closeBtn.focus(); } catch (_) { /* ignore */ }
    return true;
  }

  window.__bbImageLightbox = { open: open, close: close };
})();
