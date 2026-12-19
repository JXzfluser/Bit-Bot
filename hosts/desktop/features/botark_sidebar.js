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
    row.title = "工作台";
    row.setAttribute("aria-label", "工作台");
    row.innerHTML = svgGrid()
      + '<span class="ark-nav-label">工作台</span>'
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
    set.title = "设置与账号";
    var mark = h("span", "ark-foot-mark");
    mark.setAttribute("aria-hidden", "true");
    set.appendChild(mark);
    set.appendChild(h("span", "ark-foot-label", "设置与账号"));
    var gear = h("span", "ark-foot-ico");
    gear.innerHTML = svgGear();
    set.appendChild(gear);
    set.addEventListener("click", function () { openSettingsFrom(set); });
    f.appendChild(set);

    var mob = h("button", "ark-foot-icon");
    mob.type = "button";
    mob.id = "ark-sb-mobile";
    mob.title = "手机同步";
    mob.setAttribute("aria-label", "手机同步");
    mob.innerHTML = svgPhone();
    mob.addEventListener("click", function () { openMobileFrom(mob); });
    f.appendChild(mob);

    var gw = h("span", "ark-foot-guide-wrap");
    var guide = h("button", "ark-foot-icon");
    guide.type = "button";
    guide.id = "ark-sb-guide";
    guide.title = "新手引导";
    guide.setAttribute("aria-label", "新手引导");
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

  /* ---------- OnboardingGuide：三步（布局 / 账号 / 工作台），状态读真实接口 ---------- */
  var guideStep = 0;

  function guideData() {
    var st = (window.__bitbotContentStudio && typeof window.__bitbotContentStudio.state === "function")
      ? window.__bitbotContentStudio.state() : null;
    var raw = (st && st.readiness && st.readiness.raw) || null;
    var inv = (st && st.inv && Array.isArray(st.inv.items)) ? st.inv.items.filter(function (x) { return x.state !== "removed"; }) : null;
    return { st: st, raw: raw, inv: inv };
  }

  function statusRow(ok, label, detail) {
    var row = h("div", "ark-guide-status-row" + (ok === true ? " is-ok" : ok === false ? " is-gap" : ""));
    row.appendChild(h("span", "ark-guide-status-dot"));
    row.appendChild(h("span", "ark-guide-status-label", label));
    row.appendChild(h("span", "ark-guide-status-detail", detail));
    return row;
  }

  function guideSteps() {
    var d = guideData();
    var raw = d.raw || {};
    var llm = raw.llm || null;
    var wx = raw.wx || null;
    var b = guideBoard || {};
    var needN = Array.isArray(b.need_you) ? b.need_you.length : null;
    var doingN = Array.isArray(b.bot_doing) ? b.bot_doing.length : null;
    var invN = d.inv ? d.inv.length : null;

    var s1 = {
      idx: "01", title: "工作区布局",
      lead: "左边是导航和会话，右边是主区。今天要做的事交给 Bot，你只做判断。",
      rows: [],
      points: [
        ["工作台", "侧栏最上的「工作台」进今天屏：需要你拍板、Bot 正在做、产物。"],
        ["⌘K", "随时搜会话、命令和对话消息。"],
        ["底部一行", "设置与账号、手机同步，以及这份引导。"]
      ]
    };

    var llmDetail = !llm ? "还没读到模型状态" : (llm.ok ? (llm.provider_id || "已配置") + (llm.model ? " · " + llm.model : "") : "还没配好，去设置里接一个模型");
    var wxDetail = !wx ? "还没读到公众号状态" : (wx.ok ? "已配置，可推进到草稿箱" : "还没配好，去设置里填 AppID / Secret");
    var s2 = {
      idx: "02", title: "接入账号",
      lead: "模型和公众号两项就绪，Bot 才能真正写稿并推进到草稿箱。",
      rows: [
        statusRow(llm ? !!llm.ok : null, "模型", llmDetail),
        statusRow(wx ? !!wx.ok : null, "公众号", wxDetail)
      ],
      points: [],
      action: { text: "打开设置与账号", run: function (btn) { closeOnboarding(); openSettingsFrom(btn); } }
    };

    var s3 = {
      idx: "03", title: "工作台",
      lead: "今天屏回答三件事：哪些等你拍板、Bot 现在在做什么、已经产出了什么。",
      rows: [
        statusRow(needN === null ? null : needN > 0, "需要你拍板", needN === null ? "正在读看板…" : needN + " 件"),
        statusRow(doingN === null ? null : doingN > 0, "Bot 正在做", doingN === null ? "正在读看板…" : doingN + " 件"),
        statusRow(invN === null ? null : invN > 0, "产物", invN === null ? "正在读看板…" : invN + " 篇")
      ],
      points: [],
      action: {
        text: "打开工作台", run: function () {
          closeOnboarding();
          var btn = document.getElementById("app-rail-studio");
          if (btn && typeof btn.click === "function") { btn.click(); return; }
          if (typeof window.__bbOpenContentStudio === "function") window.__bbOpenContentStudio({ tab: "today" });
        }
      }
    };
    return [s1, s2, s3];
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
    card.setAttribute("aria-label", "新手引导");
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
    card.textContent = "";

    var head = h("header", "ark-guide-head");
    var ht = h("div", "ark-guide-headtext");
    ht.appendChild(h("div", "ark-guide-eyebrow", "新手引导 · " + s.idx + " / 0" + steps.length));
    ht.appendChild(h("h2", "ark-guide-title", s.title));
    head.appendChild(ht);
    var close = h("button", "ark-foot-icon ark-guide-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "关闭引导");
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
        p.appendChild(h("div", "ark-guide-point-t", s.points[j][0]));
        p.appendChild(h("div", "ark-guide-point-d", s.points[j][1]));
        pts.appendChild(p);
      }
      body.appendChild(pts);
    }
    card.appendChild(body);

    var foot = h("footer", "ark-guide-foot");
    var left = h("div", "ark-guide-foot-l");
    if (guideStep > 0) {
      var prev = h("button", "ark-guide-btn is-ghost", "← 上一步");
      prev.type = "button";
      prev.id = "ark-guide-prev";
      prev.addEventListener("click", function () { guideStep -= 1; renderGuide(); });
      left.appendChild(prev);
    } else {
      var skip = h("button", "ark-guide-btn is-ghost", "跳过引导");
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
    if (s.action) {
      if (guideStep > 0) {
        var act = h("button", "ark-guide-btn is-ghost", s.action.text);
        act.type = "button";
        act.id = "ark-guide-act";
        act.addEventListener("click", function () { s.action.run(act); });
        right.appendChild(act);
      }
    }
    if (guideStep < steps.length - 1) {
      var next = h("button", "ark-guide-btn is-primary", "下一步：" + steps[guideStep + 1].title + " →");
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
      var fin = h("button", "ark-guide-btn is-primary", "完成");
      fin.type = "button";
      fin.addEventListener("click", closeOnboarding);
      right.appendChild(fin);
    }
    foot.appendChild(right);
    card.appendChild(foot);
  }

  var guideBoard = null;
  var guideLoading = false;

  function openOnboarding() {
    var root = ensureGuide();
    guideStep = 0;
    guideBoard = null;
    renderGuide();
    root.hidden = false;
    root.classList.add("is-open");
    document.body.classList.add("ark-guide-open");
    if (!guideLoading && window.bitbot && window.bitbot.wx && typeof window.bitbot.wx.board === "function") {
      guideLoading = true;
      Promise.resolve(window.bitbot.wx.board()).then(function (b) {
        guideLoading = false;
        if (b && b.ok !== false) guideBoard = b;
        if (!root.hidden) renderGuide();
      }).catch(function () { guideLoading = false; });
    }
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