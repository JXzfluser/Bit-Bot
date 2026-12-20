/* botark_sidebar.js — 第 187 轮：BotArk Sidebar 布局融合（WorkspaceNavButton 直译）
 *
 * BotArk `components/sidebar/WorkspaceNavButton.tsx`：侧栏列表最上方一个「工作台」全宽
 * 导航行（网格图标 + 标签 + NeedsYou 计数徽标，激活时 bg-active），紧凑模式下是 40px
 * 圆按钮（由 botark_sidebar.css 把左轨收成 BotArk 的紧凑图标形）。
 *
 * 这里不改任何既有 id / 列表 DOM，只在侧栏顶部插入这一行；计数只读现有
 * `window.bitbot.wx.board()` 的 need_you，不新增接口、不造假。
 */
(function () {
  "use strict";

  var NAV_ID = "ark-ws-nav";
  var BADGE_ID = "ark-ws-badge";

  function svgGrid() {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/>'
      + '<rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/></svg>';
  }

  function ensureNavRow() {
    var agents = document.getElementById("agents");
    if (!agents) return null;
    var row = document.getElementById(NAV_ID);
    if (row) return row;
    row = document.createElement("button");
    row.type = "button";
    row.id = NAV_ID;
    row.className = "ark-nav-row";
    row.title = T("arkNavWorkbench");
    row.setAttribute("aria-label", T("arkNavWorkbench"));
    row.innerHTML = svgGrid()
      + '<span class="ark-nav-label">' + T("arkNavWorkbench") + '</span>'
      + '<span class="ark-nav-badge" id="' + BADGE_ID + '" hidden></span>';
    row.addEventListener("click", function (ev) {
      ev.preventDefault();
      /* 第 219 轮：先走左轨「工作台」按钮 —— 驾驶舱在捕获阶段接管它；
         以前这里直呼 __bbOpenContentStudio 会开旧工作台（cs-today），
         与左轨入口不是同一个「我的工作台」。 */
      var b = document.getElementById("app-rail-studio");
      if (b && typeof b.click === "function") { b.click(); return; }
      if (typeof window.__bbOpenContentStudio === "function") window.__bbOpenContentStudio({ tab: "today" });
    });

    var top = agents.querySelector(".v16-sb-top");
    if (top && top.parentNode === agents) top.insertAdjacentElement("afterend", row);
    else agents.insertBefore(row, agents.firstChild);
    return row;
  }

  function setBadge(n) {
    var badge = document.getElementById(BADGE_ID);
    if (!badge) return;
    var v = Number(n) || 0;
    if (v <= 0) { badge.hidden = true; badge.textContent = ""; return; }
    badge.hidden = false;
    badge.textContent = v > 99 ? "99+" : String(v);
  }

  async function refreshBadge() {
    try {
      if (!window.bitbot || !window.bitbot.wx || typeof window.bitbot.wx.board !== "function") return;
      var b = await window.bitbot.wx.board();
      if (b && b.ok !== false && Array.isArray(b.need_you)) setBadge(b.need_you.length);
    } catch (_) { /* 读不到就保持隐藏，不造假 */ }
  }

  function boot() {
    ensureNavRow();
    ensureFooter();
    updateGuideDot();
    refreshBadge();
    /* 工作台关闭 / 左轨切换后回刷一次计数，跟真实看板保持同源。 */
    document.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      if (t.closest("#app-rail, #" + NAV_ID)) setTimeout(function () {
        if (!document.body.classList.contains("ark-studio-inline")) refreshBadge();
      }, 300);
    }, true);
  }


  /* ---------- 第 189 轮：BotArk Sidebar footer（设置与账号 / 手机同步 / 新手引导） ----------
   * 直译 `/tmp/botark/src/renderer/src/components/sidebar/Sidebar.tsx` 底部：
   * 一个胶囊「Settings & accounts」行 + 手机同步圆钮 + 引导星标圆钮（未看过带 accent 点）。
   * 三个入口都接既有真实链路：__bitbotOpenSettings / #gp-remote-open / OnboardingGuide 三步。 */
  var FOOTER_ID = "ark-sb-footer";
  var GUIDE_ID = "ark-onboarding";
  var GUIDE_KEY = "bb.ark.onboarding.seen";

  function svgGear() {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.86a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 8.96 4.5h.08A1.7 1.7 0 0 0 10.07 2.94V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1.03z"/></svg>';
  }
  function svgPhone() {
    return '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<rect x="6.5" y="2.5" width="11" height="19" rx="2.4"/><path d="M10.5 18.2h3"/></svg>';
  }
  function svgSpark() {
    return '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<path d="M12 3.2l1.9 5.4 5.4 1.9-5.4 1.9L12 17.8l-1.9-5.4L4.7 10.5l5.4-1.9z"/><path d="M18.6 16.2l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z"/></svg>';
  }

  function h(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /* 第 252 轮：可见文案统一走 i18n（zh-CN / zh-TW / en），英文界面不夹中文。 */
  function T(k, params) {
    try {
      if (typeof window.t === "function") return window.t(k, params);
    } catch (_) { /* ignore */ }
    return k;
  }

  function guideSeen() {
    try { return localStorage.getItem(GUIDE_KEY) === "1"; } catch (_) { return true; }
  }
  function markGuideSeen() {
    try { localStorage.setItem(GUIDE_KEY, "1"); } catch (_) { /* ignore */ }
    updateGuideDot();
  }
  function updateGuideDot() {
    var d = document.getElementById("ark-sb-guide-dot");
    if (d) d.hidden = guideSeen();
  }

  function openSettingsFrom(btn) {
    if (typeof window.__bitbotOpenSettings === "function") window.__bitbotOpenSettings(btn || document.activeElement);
    else {
      var s = document.querySelector('#app-rail [data-app-domain="settings"]');
      if (s) s.click();
    }
  }
  function openMobileFrom(btn) {
    var r = document.getElementById("gp-remote-open");
    if (r) r.click();
    else openSettingsFrom(btn);
  }

  function ensureFooter() {
    var agents = document.getElementById("agents");
    if (!agents) return null;
    var f = document.getElementById(FOOTER_ID);
    if (f) return f;
    f = h("footer", "ark-sb-footer");
    f.id = FOOTER_ID;

    var set = h("button", "ark-foot-settings");
    set.type = "button";
    set.id = "ark-sb-settings";
    set.title = T("arkFooterSettings");
    var mark = h("span", "ark-foot-mark");
    mark.setAttribute("aria-hidden", "true");
    set.appendChild(mark);
    set.appendChild(h("span", "ark-foot-label", T("arkFooterSettings")));
    var gear = h("span", "ark-foot-ico");
    gear.innerHTML = svgGear();
    set.appendChild(gear);
    set.addEventListener("click", function () { openSettingsFrom(set); });
    f.appendChild(set);

    var mob = h("button", "ark-foot-icon");
    mob.type = "button";
    mob.id = "ark-sb-mobile";
    mob.title = T("arkFooterMobile");
    mob.setAttribute("aria-label", T("arkFooterMobile"));
    mob.innerHTML = svgPhone();
    mob.addEventListener("click", function () { openMobileFrom(mob); });
    f.appendChild(mob);

    var gw = h("span", "ark-foot-guide-wrap");
    var guide = h("button", "ark-foot-icon");
    guide.type = "button";
    guide.id = "ark-sb-guide";
    guide.title = T("arkFooterGuide");
    guide.setAttribute("aria-label", T("arkFooterGuide"));
    guide.innerHTML = svgSpark();
    guide.addEventListener("click", function () { openOnboarding(); });
    var dot = h("span", "ark-foot-dot");
    dot.id = "ark-sb-guide-dot";
    dot.setAttribute("aria-hidden", "true");
    dot.hidden = guideSeen();
    gw.appendChild(guide);
    gw.appendChild(dot);
    f.appendChild(gw);

    agents.appendChild(f);
    return f;
  }

  /* ---------- onboarding 四步（第 252 轮）：布局 / 驾驶舱 / 账号与同步 / 手机与多端 ----------
   * 状态全部读真实接口（cockpitRead / space.control.status+members / space.sync.status），
   * 读不到就如实说读不到，不假装已连接；文案全走 i18n 三语。 */
  var guideStep = 0;
  var guideLive = { loaded: false, ctrl: null, sync: null, members: null, cockpit: null };
  var guideLoading = false;

  function statusRow(ok, label, detail) {
    var row = h("div", "ark-guide-status-row" + (ok === true ? " is-ok" : ok === false ? " is-gap" : ""));
    row.appendChild(h("span", "ark-guide-status-dot"));
    row.appendChild(h("span", "ark-guide-status-label", label));
    row.appendChild(h("span", "ark-guide-status-detail", detail));
    return row;
  }

  function loadGuideLive(onDone) {
    if (guideLoading) return;
    guideLoading = true;
    var api = window.bitbot || {};
    var ct = api.space && api.space.control;
    var sp = api.space && api.space.sync;
    var jobs = [];
    var settle = function (p) {
      return Promise.resolve(p).then(function (r) { return r || null; }, function () { return null; });
    };
    if (ct && typeof ct.status === "function") {
      jobs.push(settle(ct.status()).then(function (r) {
        guideLive.ctrl = r;
        if (r && r.connected && typeof ct.members === "function") {
          return settle(ct.members()).then(function (m) { guideLive.members = m; });
        }
        guideLive.members = null;
      }));
    } else {
      guideLive.ctrl = null;
      guideLive.members = null;
    }
    if (sp && typeof sp.status === "function") {
      jobs.push(settle(sp.status()).then(function (r) { guideLive.sync = r; }));
    } else {
      guideLive.sync = null;
    }
    if (typeof api.cockpitRead === "function") {
      jobs.push(settle(api.cockpitRead()).then(function (r) { guideLive.cockpit = r; }));
    } else {
      guideLive.cockpit = null;
    }
    Promise.all(jobs).then(function () {
      guideLoading = false;
      guideLive.loaded = true;
      if (onDone) onDone();
    }, function () {
      guideLoading = false;
      guideLive.loaded = true;
      if (onDone) onDone();
    });
  }

  function guidePoints(list) {
    return (list || []).map(function (it) {
      return { t: T(it[0]), d: T(it[1]) };
    });
  }

  function guideSteps() {
    var loaded = guideLive.loaded;
    var ck = guideLive.cockpit && guideLive.cockpit.ok ? guideLive.cockpit.cockpit : null;
    var viewN = ck && Array.isArray(ck.views) ? ck.views.length : null;
    var cardN = ck && Array.isArray(ck.widgets) ? ck.widgets.filter(function (w) { return w && !w.hidden; }).length : null;
    var viewsDetail = !loaded ? T("arkGuideCockpitLoading")
      : (viewN === null ? T("arkGuideCockpitUnavailable") : T("arkGuideCockpitViewsDetail", { views: viewN, cards: cardN || 0 }));

    var cs = guideLive.ctrl && guideLive.ctrl.ok ? guideLive.ctrl : null;
    var acctOk = loaded ? (cs ? Boolean(cs.connected) : null) : null;
    var acctDetail = !loaded ? T("arkGuideAccountLoading")
      : (cs && cs.connected ? T(cs.role === "owner" ? "arkGuideAccountLoggedInOwner" : "arkGuideAccountLoggedInMember") : T("arkGuideAccountLoggedOut"));
    var syn = guideLive.sync && guideLive.sync.ok ? guideLive.sync : null;
    var repoOk = loaded ? (syn ? Boolean(syn.connected) : null) : null;
    var repoDetail = !loaded ? T("arkGuideAccountLoading")
      : (syn && syn.connected ? T("arkGuideRepoConnected", { repo: syn.fullName || syn.repo || "" }) : T("arkGuideRepoDisconnected"));
    var devs = guideLive.members && guideLive.members.ok && Array.isArray(guideLive.members.devices) ? guideLive.members.devices : null;
    var liveN = devs ? devs.filter(function (d) { return d && !d.revoked; }).length : 0;
    var devOk = loaded ? (devs ? liveN > 0 : null) : null;
    var devDetail = !loaded ? T("arkGuideDevicesLoading")
      : (devs ? T("arkGuideDevicesDetail", { live: liveN, total: devs.length }) : T("arkGuideDevicesUnavailable"));

    var s1 = {
      idx: "01", title: T("arkGuideLayoutTitle"),
      lead: T("arkGuideLayoutLead"),
      rows: [],
      points: guidePoints([
        ["arkGuideLayoutPoint1T", "arkGuideLayoutPoint1D"],
        ["arkGuideLayoutPoint2T", "arkGuideLayoutPoint2D"],
        ["arkGuideLayoutPoint3T", "arkGuideLayoutPoint3D"]
      ])
    };

    var s2 = {
      idx: "02", title: T("arkGuideCockpitTitle"),
      lead: T("arkGuideCockpitLead"),
      rows: [
        statusRow(loaded ? (viewN !== null ? viewN > 0 : null) : null, T("arkGuideCockpitViewsLabel"), viewsDetail)
      ],
      points: guidePoints([
        ["arkGuideCockpitPoint1T", "arkGuideCockpitPoint1D"],
        ["arkGuideCockpitPoint2T", "arkGuideCockpitPoint2D"],
        ["arkGuideCockpitPoint3T", "arkGuideCockpitPoint3D"]
      ]),
      action: {
        text: T("arkGuideOpenWorkbench"), run: function () {
          closeOnboarding();
          var btn = document.getElementById("app-rail-studio");
          if (btn && typeof btn.click === "function") { btn.click(); return; }
          if (typeof window.__bbOpenContentStudio === "function") window.__bbOpenContentStudio({ tab: "today" });
        }
      }
    };

    var s3 = {
      idx: "03", title: T("arkGuideAccountTitle"),
      lead: T("arkGuideAccountLead"),
      rows: [
        statusRow(acctOk, T("arkGuideAccountLabel"), acctDetail),
        statusRow(repoOk, T("arkGuideRepoLabel"), repoDetail),
        statusRow(devOk, T("arkGuideDevicesLabel"), devDetail)
      ],
      points: [],
      action: {
        text: T("arkGuideOpenAccount"), run: function (btn) {
          closeOnboarding();
          if (typeof window.__bbOpenSpaceSync === "function") window.__bbOpenSpaceSync();
          else openSettingsFrom(btn);
        }
      }
    };

    var s4 = {
      idx: "04", title: T("arkGuideMobileTitle"),
      lead: T("arkGuideMobileLead"),
      rows: [],
      points: guidePoints([
        ["arkGuideMobilePoint1T", "arkGuideMobilePoint1D"],
        ["arkGuideMobilePoint2T", "arkGuideMobilePoint2D"],
        ["arkGuideMobilePoint3T", "arkGuideMobilePoint3D"]
      ]),
      action: {
        text: T("arkGuideOpenMobile"), run: function (btn) {
          closeOnboarding();
          openMobileFrom(btn);
        }
      }
    };
    return [s1, s2, s3, s4];
  }

  function ensureGuide() {
    var root = document.getElementById(GUIDE_ID);
    if (root) return root;
    root = h("div", "ark-guide-scrim");
    root.id = GUIDE_ID;
    root.hidden = true;
    var card = h("div", "ark-guide-card");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-label", T("arkFooterGuide"));
    root.appendChild(card);
    root.addEventListener("click", function (ev) { if (ev.target === root) closeOnboarding(); });
    document.body.appendChild(root);
    return root;
  }

  function renderGuide() {
    var root = ensureGuide();
    var card = root.firstChild;
    var steps = guideSteps();
    if (guideStep < 0) guideStep = 0;
    if (guideStep >= steps.length) guideStep = steps.length - 1;
    var s = steps[guideStep];
    var last = guideStep === steps.length - 1;
    card.textContent = "";

    var head = h("header", "ark-guide-head");
    var ht = h("div", "ark-guide-headtext");
    ht.appendChild(h("div", "ark-guide-eyebrow", T("arkGuideEyebrow", { idx: s.idx, n: "0" + steps.length })));
    ht.appendChild(h("h2", "ark-guide-title", s.title));
    head.appendChild(ht);
    var close = h("button", "ark-foot-icon ark-guide-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", T("arkGuideCloseAria"));
    close.addEventListener("click", closeOnboarding);
    head.appendChild(close);
    card.appendChild(head);

    var body = h("div", "ark-guide-body");
    body.appendChild(h("p", "ark-guide-lead", s.lead));
    if (s.rows && s.rows.length) {
      var list = h("div", "ark-guide-rows");
      for (var i = 0; i < s.rows.length; i++) list.appendChild(s.rows[i]);
      body.appendChild(list);
    }
    if (s.points && s.points.length) {
      var pts = h("div", "ark-guide-points");
      for (var j = 0; j < s.points.length; j++) {
        var p = h("div", "ark-guide-point");
        p.appendChild(h("div", "ark-guide-point-t", s.points[j].t));
        p.appendChild(h("div", "ark-guide-point-d", s.points[j].d));
        pts.appendChild(p);
      }
      body.appendChild(pts);
    }
    card.appendChild(body);

    var foot = h("footer", "ark-guide-foot");
    var left = h("div", "ark-guide-foot-l");
    if (guideStep > 0) {
      var prev = h("button", "ark-guide-btn is-ghost", T("arkGuidePrev"));
      prev.type = "button";
      prev.id = "ark-guide-prev";
      prev.addEventListener("click", function () { guideStep -= 1; renderGuide(); });
      left.appendChild(prev);
    } else {
      var skip = h("button", "ark-guide-btn is-ghost", T("arkGuideSkip"));
      skip.type = "button";
      skip.id = "ark-guide-skip";
      skip.addEventListener("click", closeOnboarding);
      left.appendChild(skip);
    }
    foot.appendChild(left);

    var right = h("div", "ark-guide-foot-r");
    var dots = h("div", "ark-guide-dots");
    for (var k = 0; k < steps.length; k++) {
      var dd = h("span", "ark-guide-pip" + (k === guideStep ? " is-on" : ""));
      dots.appendChild(dd);
    }
    right.appendChild(dots);
    if (s.action && !last) {
      var act = h("button", "ark-guide-btn is-ghost", s.action.text);
      act.type = "button";
      act.id = "ark-guide-act";
      act.addEventListener("click", function () { s.action.run(act); });
      right.appendChild(act);
    }
    if (!last) {
      var next = h("button", "ark-guide-btn is-primary", T("arkGuideNext", { title: steps[guideStep + 1].title }));
      next.type = "button";
      next.id = "ark-guide-next";
      next.addEventListener("click", function () { guideStep += 1; renderGuide(); });
      right.appendChild(next);
    } else if (s.action) {
      var done = h("button", "ark-guide-btn is-primary", s.action.text);
      done.type = "button";
      done.id = "ark-guide-act";
      done.addEventListener("click", function () { s.action.run(done); });
      right.appendChild(done);
    } else {
      var fin = h("button", "ark-guide-btn is-primary", T("arkGuideDone"));
      fin.type = "button";
      fin.id = "ark-guide-done";
      fin.addEventListener("click", closeOnboarding);
      right.appendChild(fin);
    }
    foot.appendChild(right);
    card.appendChild(foot);
  }

  function openOnboarding() {
    var root = ensureGuide();
    guideStep = 0;
    guideLive = { loaded: false, ctrl: null, sync: null, members: null, cockpit: null };
    renderGuide();
    root.hidden = false;
    root.classList.add("is-open");
    document.body.classList.add("ark-guide-open");
    loadGuideLive(function () { if (!root.hidden) renderGuide(); });
  }

  function closeOnboarding() {
    var root = document.getElementById(GUIDE_ID);
    if (root) { root.hidden = true; root.classList.remove("is-open"); }
    document.body.classList.remove("ark-guide-open");
    markGuideSeen();
  }

  function onboardingOpen() {
    var root = document.getElementById(GUIDE_ID);
    return !!(root && !root.hidden);
  }

  document.addEventListener("keydown", function (ev) {
    if (!onboardingOpen()) return;
    if (ev.key === "Escape") { ev.preventDefault(); closeOnboarding(); }
    else if (ev.key === "ArrowRight") {
      var n = document.getElementById("ark-guide-next");
      if (n) { ev.preventDefault(); n.click(); }
    } else if (ev.key === "ArrowLeft") {
      var p = document.getElementById("ark-guide-prev");
      if (p) { ev.preventDefault(); p.click(); }
    }
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.__bbArkSidebar = { ensureNavRow: ensureNavRow, ensureFooter: ensureFooter, refreshBadge: refreshBadge, setBadge: setBadge, openOnboarding: openOnboarding, closeOnboarding: closeOnboarding };
})();