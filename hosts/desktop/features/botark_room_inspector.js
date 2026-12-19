/* botark_room_inspector.js — 第 197 轮：BotArk RoomInspectorPanel 复刻（群聊右侧 300px 详情）
 *
 * 对照源码（/tmp/botark/src/renderer/src/）：
 *   rooms/RoomInspectorPanel.tsx → PaneHeader（仅右侧 × 圆钮，无标题文字）+ Quiet Room Hero
 *                                  （成员头像簇 / 群名 15·600 / 「N 位成员」12 muted）+ 分段 Tabs
 *   components/info/Section.tsx  → 折叠 Section 标题行（chevron 旋转 + 计数胶囊）
 *   components/chat/ChatHeader.tsx → 居中胶囊是 aside 的开合入口（点击 toggle）
 *
 * 边界：既有 #room-rail 的四块功能（产物 / 成员 / 定时任务 / 资料库）、id、按钮事件全部不动；
 * 这里只做「外观对齐 + 点对话头胶囊开合」的增强，不改 app_main.js（AH-05 基线）。
 * 数据全部来自既有真实 DOM（#v16-room-title / #ri-member-list / 各面板列表），不编造。
 */
(function () {
  "use strict";

  var COLLAPSE_KEY = "bb.ark.ri.sections";
  var state = { bound: false, sig: "", collapsed: readCollapsed() };

  var svgChevron =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  var svgGroup =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.1"/><path d="M3.6 18.6c0-3 2.4-5.3 5.4-5.3s5.4 2.3 5.4 5.3"/><path d="M15.3 5.1a3.1 3.1 0 0 1 0 6.1"/><path d="M16.7 13.3c2.1.4 3.7 2.3 3.7 4.8"/></svg>';

  var SECTIONS = [
    { panel: "artifacts", key: "riArtifacts", count: "#ri-artifact-list .ri-item" },
    { panel: "routines", key: "riRoutines", count: "#ri-routine-list .ri-item" },
    { panel: "library", key: "riLibrary", count: "#ri-lib-list > *" },
  ];

  /* ---------- 小工具 ---------- */
  function T(key, params) {
    var dict = (window.__bitbotI18nDict) || {};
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
  function rail() { return document.getElementById("room-rail"); }
  function readCollapsed() {
    try { return JSON.parse(localStorage.getItem(COLLAPSE_KEY) || "{}") || {}; } catch (_) { return {}; }
  }
  function writeCollapsed() {
    try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(state.collapsed)); } catch (_) { /* 会话内生效 */ }
  }

  /* ---------- 模式判定 ---------- */
  function roomMode() {
    var rt = document.getElementById("v16-room-title");
    var comp = document.getElementById("composer");
    if (comp && comp.classList.contains("has-room")) return true;
    return !!(rt && !rt.hidden && document.body.classList.contains("v16-room-active"));
  }
  function railOpen() {
    var r = rail();
    if (!r || !document.body.classList.contains("room-open")) return false;
    /* #room-rail 是 position:fixed：offsetParent 恒为 null，不能用它判可见 */
    var rect = r.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  /* ---------- 装饰：Hero / Section 头 / 滑块 ---------- */
  function ensureHero() {
    var r = rail();
    if (!r) return;
    if (document.getElementById("ark-ri-hero")) return;
    var tabs = r.querySelector(".ri-tabs");
    if (!tabs) return;
    var hero = el("div", "ark-ri-hero");
    hero.id = "ark-ri-hero";
    var cluster = el("div", "ark-ri-cluster");
    cluster.id = "ark-ri-cluster";
    cluster.setAttribute("aria-hidden", "true");
    var meta = el("div", "ark-ri-meta");
    var name = el("p", "ark-ri-name");
    name.id = "ark-ri-name";
    var sub = el("p", "ark-ri-sub");
    sub.id = "ark-ri-sub";
    meta.appendChild(name);
    meta.appendChild(sub);
    hero.appendChild(cluster);
    hero.appendChild(meta);
    tabs.parentNode.insertBefore(hero, tabs);
    state.sig = "";
  }

  function memberAvatars() {
    var list = document.getElementById("ri-member-list");
    if (!list) return [];
    var avs = list.querySelectorAll(".ri-member .ri-av");
    var out = [];
    for (var i = 0; i < avs.length; i++) {
      var a = avs[i];
      out.push({
        text: String(a.textContent || "").trim().slice(0, 1),
        img: (a.querySelector("img") || {}).src || "",
        av: String(a.style.getPropertyValue("--av") || "").trim(),
      });
    }
    return out;
  }
  function refreshHero() {
    var hero = document.getElementById("ark-ri-hero");
    if (!hero) return;
    var rt = document.getElementById("v16-room-title");
    var title = (rt && !rt.hidden ? String(rt.textContent || "") : "").trim();
    var avs = memberAvatars();
    var count = avs.length;
    var sig = title + "|" + count + "|" + avs.slice(0, 3).map(function (a) { return a.text + a.av + a.img; }).join(",");
    if (sig === state.sig) return;
    state.sig = sig;

    var nameEl = document.getElementById("ark-ri-name");
    var subEl = document.getElementById("ark-ri-sub");
    if (nameEl) nameEl.textContent = title || T("roomInfo");
    if (subEl) subEl.textContent = count ? T("arkRiMembers", { n: count }) : "";

    var cluster = document.getElementById("ark-ri-cluster");
    if (!cluster) return;
    cluster.textContent = "";
    if (!avs.length) {
      var fallback = el("span", "ark-ri-av is-icon");
      fallback.innerHTML = svgGroup;
      cluster.appendChild(fallback);
      return;
    }
    avs.slice(0, 3).forEach(function (a) {
      var n = el("span", "ark-ri-av");
      if (a.av) n.style.setProperty("--av", a.av);
      if (a.img) {
        var img = document.createElement("img");
        img.src = a.img;
        img.alt = "";
        n.appendChild(img);
      } else {
        n.textContent = a.text || "·";
      }
      cluster.appendChild(n);
    });
    if (avs.length > 3) cluster.appendChild(el("span", "ark-ri-av is-more", "+" + (avs.length - 3)));
  }

  function ensureSectionHeads() {
    SECTIONS.forEach(function (s) {
      var p = document.getElementById("ri-panel-" + s.panel);
      if (!p) return;
      if (p.querySelector(":scope > .ark-ri-sec")) return;
      var head = el("button", "ark-ri-sec");
      head.type = "button";
      head.dataset.sec = s.panel;
      head.innerHTML = svgChevron + '<span class="ark-ri-sec-t" data-i18n="' + s.key + '"></span><span class="ark-ri-sec-n"></span>';
      var label = head.querySelector(".ark-ri-sec-t");
      if (label) label.textContent = T(s.key);
      head.addEventListener("click", function () {
        var collapsed = p.classList.toggle("ark-ri-collapsed");
        state.collapsed[s.panel] = collapsed;
        writeCollapsed();
        head.setAttribute("aria-expanded", collapsed ? "false" : "true");
      });
      p.insertBefore(head, p.firstChild);
    });
  }
  function refreshSections() {
    SECTIONS.forEach(function (s) {
      var p = document.getElementById("ri-panel-" + s.panel);
      if (!p) return;
      var head = p.querySelector(":scope > .ark-ri-sec");
      if (!head) return;
      var n = p.querySelectorAll(s.count).length;
      var badge = head.querySelector(".ark-ri-sec-n");
      if (badge && badge.textContent !== String(n)) badge.textContent = String(n);
      var collapsed = !!state.collapsed[s.panel];
      if (p.classList.contains("ark-ri-collapsed") !== collapsed) p.classList.toggle("ark-ri-collapsed", collapsed);
      var exp = collapsed ? "false" : "true";
      if (head.getAttribute("aria-expanded") !== exp) head.setAttribute("aria-expanded", exp);
      var label = head.querySelector(".ark-ri-sec-t");
      var want = T(s.key);
      if (label && label.textContent !== want) label.textContent = want;
    });
  }

  function ensureThumb() {
    var r = rail();
    var tabs = r && r.querySelector(".ri-tabs");
    if (!tabs) return;
    if (tabs.querySelector(".ark-ri-thumb")) return;
    var th = el("span", "ark-ri-thumb");
    th.setAttribute("aria-hidden", "true");
    tabs.insertBefore(th, tabs.firstChild);
  }
  function positionThumb() {
    var r = rail();
    var tabs = r && r.querySelector(".ri-tabs");
    if (!tabs) return;
    var th = tabs.querySelector(".ark-ri-thumb");
    var act = tabs.querySelector('.ri-tab[aria-selected="true"]');
    if (!th || !act || !tabs.offsetWidth) return;
    th.style.width = act.offsetWidth + "px";
    th.style.transform = "translateX(" + act.offsetLeft + "px)";
  }

  /* ---------- 胶囊 aria（对齐 BotArk ChatHeader aria-expanded={infoOpen}） ---------- */
  function syncCapsule() {
    if (!roomMode()) return;
    var cap = document.querySelector("#main #v16-chat-head .v16-id-block");
    if (!cap) return;
    if (!cap.getAttribute("role")) cap.setAttribute("role", "button");
    if (!cap.getAttribute("tabindex")) cap.setAttribute("tabindex", "0");
    var on = railOpen();
    var want = on ? "true" : "false";
    if (cap.getAttribute("aria-expanded") !== want) cap.setAttribute("aria-expanded", want);
    if (cap.getAttribute("aria-controls") !== "room-rail") cap.setAttribute("aria-controls", "room-rail");
  }

  function decorate() {
    var r = rail();
    if (!r) return;
    /* 图标化的关闭钮：可见文字被 font-size:0 收起，无障碍名仍要跟着三语走 */
    var cb = document.getElementById("ri-close");
    if (cb) {
      var cname = String(cb.textContent || "").trim() || T("roomInfo");
      if (cb.getAttribute("aria-label") !== cname) cb.setAttribute("aria-label", cname);
      if (cb.title !== cname) cb.title = cname;
    }
    ensureHero();
    ensureSectionHeads();
    ensureThumb();
    refreshHero();
    refreshSections();
    positionThumb();
    syncCapsule();
  }

  /* ---------- 开合 ---------- */
  function isOpenNow() {
    try {
      if (window.__bitbotRoomRail && typeof window.__bitbotRoomRail.isOpen === "function") return !!window.__bitbotRoomRail.isOpen();
    } catch (_) { /* 退到 data-panel */ }
    return document.body.dataset.panel === "room";
  }
  function openRail() {
    try {
      if (window.__bitbotRoomRail && typeof window.__bitbotRoomRail.open === "function") { window.__bitbotRoomRail.open(); return; }
      if (window.__appRailCtx && typeof window.__appRailCtx.openRoomRail === "function") { window.__appRailCtx.openRoomRail(); return; }
    } catch (_) { /* 打不开就保持现状 */ }
  }
  function closeRail() {
    var c = document.getElementById("ri-close");
    if (c) { c.click(); return; }
    try { if (window.__bitbotRoomRail && typeof window.__bitbotRoomRail.close === "function") window.__bitbotRoomRail.close(); } catch (_) {}
  }
  function toggle() {
    if (isOpenNow() || railOpen()) { closeRail(); return; }
    openRail();
  }

  /* ---------- 绑定 ---------- */
  function wire() {
    if (state.bound) return;
    state.bound = true;

    /* 点对话头居中胶囊开合群资料（BotArk ChatHeader capsule → toggle aside） */
    document.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      var cap = t.closest("#main #v16-chat-head .v16-id-block");
      if (!cap) return;
      if (t.closest("button, a, .v16-room-btn")) return;
      if (!roomMode()) return;
      ev.preventDefault();
      toggle();
    });
    var cap = document.querySelector("#main #v16-chat-head .v16-id-block");
    if (cap) {
      cap.addEventListener("keydown", function (ev) {
        if (!roomMode()) return;
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(); }
      });
    }

    /* 点 tab：等 app_main 改完 aria-selected 再摆滑块 */
    document.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      if (t.closest("#room-rail .ri-tab")) {
        setTimeout(positionThumb, 0);
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(positionThumb);
      }
    });

    /* 语言切换 / 成员刷新 / tab 切换：轻量观察 */
    try {
      var r = rail();
      if (r && typeof MutationObserver === "function") {
        var pend = false;
        var mo = new MutationObserver(function () {
          if (pend) return;
          pend = true;
          requestAnimationFrame(function () { pend = false; if (railOpen()) decorate(); });
        });
        mo.observe(r, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-selected", "hidden"] });
      }
    } catch (_) { /* 没有 MutationObserver 时还有下面的轮询兜底 */ }
    window.addEventListener("resize", function () { if (railOpen()) positionThumb(); });

    /* 兜底轮询：rail 打开时维持装饰与计数（老面板是命令式重绘，没有统一事件） */
    setInterval(function () {
      if (railOpen()) decorate();
      else syncCapsuleQuiet();
    }, 800);

    if (railOpen()) decorate();
  }
  function syncCapsuleQuiet() {
    var cap = document.querySelector("#main #v16-chat-head .v16-id-block");
    if (!cap || !roomMode()) return;
    if (cap.getAttribute("aria-expanded") !== "false") cap.setAttribute("aria-expanded", "false");
  }

  window.__bitbotArkRoomInspector = {
    decorate: decorate,
    refresh: decorate,
    state: state,
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();
})();