/* loop_inbox.js — 第 345 轮：LOOP 收件箱 / 人审审批卡（桌面端）
 *
 * 干什么：把「今天需要你决定什么」读模型（hosts/shared/loop/decisions.js）搬到界面上：
 *   - 侧栏顶那颗铃铛（#loop-inbox-btn）带角标 = 现在有几件等你决定的事；
 *   - 点开是 Sand 面板：每条一张卡 —— 停在人审的流程（批准 / 打回重做 / 从某步重跑）、
 *     跑失败的流程（从失败这步重跑）、被挡住的目标（只给提示，不放假按钮）；
 *   - 每个动作都走 window.bitbot.loopInbox.answer(...)（→ IPC → loop/inbox_service.js →
 *     runner.resumeRun → run_store 落盘 → attachRun 回需求），回来后重新读列表。
 * 空态 / 错误态 / 处理中都有；一点击就禁用按钮，不连点；文案全走三语词典，不拼中文。
 * 不直接碰 main / preload；没有 window.bitbot.loopInbox 时整颗按钮不出现（旧壳也能跑）。
 *
 * 第 349 轮：面板从「只看要决定的事」补成「LOOP 中枢」——
 *   - 头下多一条「起一条流程」：下拉选一条（内置模板 + 库里固化的，list 回的 loops）→ 开始 →
 *     window.bitbot.loopInbox.start({loopId})；停 gate 的立刻出现在下面，直接跑完的进「跑完了」区；
 *   - 列表末尾多一段「跑完了，可以固化成流程」（list 回的 promotable）：每张一个「固化为流程」→
 *     loopInbox.promote({runId})，固化后从这一段消失、进货架上（loops 里有库版本）。
 *
 * 第 353 轮：起流程能带输入、固化能改名 ——
 *   - 流程声明要选题（loop.inputs 含 {key:"topicId", kind:"topic"}，如 wechat-content）时，bar 第二行多一个
 *     选题下拉（#loop-inbox-topic，来自 list 回的 topics 选题池）；起跑时把 { topicId } 传给 start；
 *     选题池空时不给假按钮：提示先去内容工作台入一条选题，并把「开始」禁用；
 *   - doneCard 的「固化为流程」改成卡内小表单（id + 标题可改，默认带原流程 id / 标题）→ 确定才调 promote。
 */
(function () {
  "use strict";
  if (window.__bbLoopInbox) return;

  var TRIGGER_ID = "loop-inbox-btn";
  var OVERLAY_ID = "loop-inbox";
  var state = { report: null, loading: false, failed: false, busy: "", note: null, open: false, pickedLoop: "", pickedTopic: "", promoting: "" };

  function T(k) {
    if (typeof window.t === "function") {
      try { var v = window.t(k); if (v && v !== k) return v; } catch (_) { /* fall through */ }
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

  function hasApi() {
    return !!(window.bitbot && window.bitbot.loopInbox && typeof window.bitbot.loopInbox.list === "function");
  }

  /* ---- 入口铃铛 ---------------------------------------------------------- */

  function ensureTrigger() {
    var bar = document.getElementById("sidebar-toolbar");
    if (!bar) return null;
    var btn = document.getElementById(TRIGGER_ID);
    if (btn) return btn;
    btn = document.createElement("button");
    btn.type = "button";
    btn.id = TRIGGER_ID;
    btn.className = "loop-inbox-btn";
    btn.setAttribute("title", T("loopInboxTitle"));
    btn.setAttribute("aria-label", T("loopInboxTitle"));
    btn.setAttribute("aria-haspopup", "dialog");
    var ic = el("span", "loop-inbox-btn-ic");
    ic.setAttribute("aria-hidden", "true");
    ic.innerHTML = icon("bell", 16);
    btn.appendChild(ic);
    var badge = el("span", "loop-inbox-badge");
    badge.id = "loop-inbox-badge";
    badge.hidden = true;
    btn.appendChild(badge);
    btn.addEventListener("click", function () { open(); });
    bar.appendChild(btn);
    return btn;
  }

  function paintTrigger() {
    var btn = ensureTrigger();
    if (!btn) return;
    if (!hasApi()) { btn.hidden = true; return; }
    btn.hidden = false;
    var badge = document.getElementById("loop-inbox-badge");
    var n = (state.report && state.report.counts && Number(state.report.counts.total)) || 0;
    if (badge) {
      badge.textContent = n > 99 ? "99+" : String(n);
      badge.hidden = n <= 0;
    }
    btn.setAttribute("data-count", String(n));
  }

  function refresh() {
    if (!hasApi()) { paintTrigger(); return Promise.resolve(null); }
    return window.bitbot.loopInbox.list({ limit: 20 }).then(function (res) {
      if (res && res.ok) {
        state.report = res;
        state.failed = false;
      } else {
        state.failed = true;
      }
      paintTrigger();
      if (state.open) renderBody();
      return res;
    }).catch(function () {
      state.failed = true;
      paintTrigger();
      if (state.open) renderBody();
      return null;
    });
  }

  /* ---- 弹层 -------------------------------------------------------------- */

  function close() {
    var ov = document.getElementById(OVERLAY_ID);
    if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
    state.open = false;
    document.body.classList.remove("loop-inbox-open");
    var btn = document.getElementById(TRIGGER_ID);
    if (btn && typeof btn.focus === "function") { try { btn.focus(); } catch (_) { /* ignore */ } }
  }

  function setNote(text, kind) {
    state.note = text ? { text: text, kind: kind || "" } : null;
    var n = document.getElementById("loop-inbox-note");
    if (!n) return;
    n.textContent = text || "";
    n.className = "loop-inbox-note" + (kind === "ok" ? " is-ok" : kind === "bad" ? " is-bad" : "");
  }

  function answer(item, action, extra) {
    if (state.busy) return;
    if (!item || !item.runId) return;
    state.busy = item.id || item.runId;
    setNote(T("loopInboxWorking"), "");
    renderBody();
    var payload = Object.assign({ runId: item.runId, action: action }, extra || {});
    window.bitbot.loopInbox.answer(payload).then(function (res) {
      state.busy = "";
      if (res && res.ok) setNote(T("loopInboxDone"), "ok");
      else setNote(T("loopInboxFailed"), "bad");
      return refresh();
    }).catch(function () {
      state.busy = "";
      setNote(T("loopInboxFailed"), "bad");
      renderBody();
    });
  }

  function pill(text, kind) {
    return el("span", "loop-inbox-pill is-" + kind, text);
  }

  /* ---- 第 349 轮：起一条流程 / 固化为流程 -------------------------------- */

  function startLoop(loopId, input) {
    if (state.busy || !loopId) return;
    if (!(window.bitbot && window.bitbot.loopInbox && typeof window.bitbot.loopInbox.start === "function")) return;
    state.busy = "start";
    setNote(T("loopInboxWorking"), "");
    renderBody();
    var payload = { loopId: loopId };
    if (input && typeof input === "object") payload.input = input;
    window.bitbot.loopInbox.start(payload).then(function (res) {
      state.busy = "";
      if (res && res.ok) setNote(T("loopInboxStarted"), "ok");
      else if (res && res.error === "model_gateway_unavailable") setNote(T("loopInboxStartNeedsGateway"), "bad");
      else if (res && res.error === "model_turn_unavailable") setNote(T("loopInboxStartNeedsModel"), "bad");
      else if (res && res.error === "topic_pool_empty") setNote(T("loopInboxTopicEmpty"), "bad");
      else if (res && res.error === "topic_not_found") setNote(T("loopInboxTopicNotFound"), "bad");
      else setNote(T("loopInboxStartFailed"), "bad");
      return refresh();
    }).catch(function () {
      state.busy = "";
      setNote(T("loopInboxStartFailed"), "bad");
      renderBody();
    });
  }

  /* promoteOpts 给了 { id, title } 就按改过的名字固化（第 353 轮）。 */
  function promoteRun(item, promoteOpts) {
    if (state.busy || !item || !item.runId) return;
    if (!(window.bitbot && window.bitbot.loopInbox && typeof window.bitbot.loopInbox.promote === "function")) return;
    state.busy = "promote:" + item.runId;
    setNote(T("loopInboxWorking"), "");
    renderBody();
    var payload = { runId: item.runId };
    var o = promoteOpts || {};
    if (o.id) payload.id = String(o.id);
    if (o.title) payload.title = String(o.title);
    window.bitbot.loopInbox.promote(payload).then(function (res) {
      state.busy = "";
      if (res && res.ok) {
        state.promoting = "";
        setNote(T("loopInboxPromoted"), "ok");
      } else if (res && res.error === "bad_loop_id") {
        setNote(T("loopInboxBadId"), "bad");
      } else {
        state.promoting = "";
        setNote(T("loopInboxFailed"), "bad");
      }
      return refresh();
    }).catch(function () {
      state.busy = "";
      setNote(T("loopInboxFailed"), "bad");
      renderBody();
    });
  }

  function needsSuffix(needs) {
    if (needs === "model") return " · " + T("loopInboxNeedsModel");
    if (needs === "local_agent") return " · " + T("loopInboxNeedsAgent");
    return "";
  }

  /* 头下那条「起一条流程」：第一行 标签 + 流程下拉 + 次按钮；流程要选题时第二行多一个选题下拉（第 353 轮）。 */
  function renderStart() {
    var wrap = document.getElementById("loop-inbox-start");
    if (!wrap) return;
    while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
    var loops = state.report && Array.isArray(state.report.loops) ? state.report.loops : [];
    var canStart = hasApi() && window.bitbot.loopInbox && typeof window.bitbot.loopInbox.start === "function";
    if (!loops.length || !canStart) { wrap.hidden = true; return; }
    wrap.hidden = false;

    var row = el("div", "loop-inbox-start-row");
    row.appendChild(el("span", "loop-inbox-start-label", T("loopInboxStartLabel")));
    var pick = el("select", "loop-inbox-steps loop-inbox-pick");
    pick.id = "loop-inbox-pick";
    pick.setAttribute("aria-label", T("loopInboxStartPick"));
    pick.setAttribute("title", T("loopInboxStartPick"));
    pick.disabled = state.busy === "start";
    for (var i = 0; i < loops.length; i++) {
      var lp = loops[i] || {};
      if (!lp.id) continue;
      var opt = document.createElement("option");
      opt.value = String(lp.id);
      opt.textContent = String(lp.title || lp.id) + needsSuffix(lp.needs);
      pick.appendChild(opt);
    }
    var cur = loops[0] || {};
    for (var k = 0; k < loops.length; k++) {
      if (loops[k] && String(loops[k].id) === String(state.pickedLoop)) { cur = loops[k]; break; }
    }
    if (cur && cur.id) { pick.value = String(cur.id); state.pickedLoop = String(cur.id); }
    pick.addEventListener("change", function () {
      state.pickedLoop = String(pick.value || "");
      state.pickedTopic = "";
      renderStart();
    });
    row.appendChild(pick);

    var go = el("button", "loop-inbox-btn-secondary", T("loopInboxStartBtn"));
    go.type = "button";
    go.id = "loop-inbox-start-go";
    go.disabled = state.busy === "start";
    row.appendChild(go);
    wrap.appendChild(row);

    var wantsTopic = Array.isArray(cur && cur.inputs) && cur.inputs.some(function (x) { return x && x.kind === "topic"; });
    if (!wantsTopic) {
      go.addEventListener("click", function () { startLoop(String(pick.value || ""), null); });
      return;
    }
    var topics = state.report && Array.isArray(state.report.topics) ? state.report.topics : [];
    var trow = el("div", "loop-inbox-start-row loop-inbox-start-topic");
    if (!topics.length) {
      trow.appendChild(el("span", "loop-inbox-start-hint", T("loopInboxTopicEmpty")));
      go.disabled = true;
      wrap.appendChild(trow);
      return;
    }
    trow.appendChild(el("span", "loop-inbox-start-label", T("loopInboxTopicLabel")));
    var tsel = el("select", "loop-inbox-steps loop-inbox-topic");
    tsel.id = "loop-inbox-topic";
    tsel.setAttribute("aria-label", T("loopInboxTopicPick"));
    tsel.setAttribute("title", T("loopInboxTopicPick"));
    tsel.disabled = state.busy === "start";
    var hasPicked = false;
    for (var t = 0; t < topics.length; t++) {
      var tp = topics[t] || {};
      if (!tp.id) continue;
      var topt = document.createElement("option");
      topt.value = String(tp.id);
      topt.textContent = String(tp.title || tp.id);
      tsel.appendChild(topt);
      if (String(tp.id) === String(state.pickedTopic)) hasPicked = true;
    }
    if (!hasPicked) state.pickedTopic = String((topics[0] && topics[0].id) || "");
    tsel.value = state.pickedTopic;
    tsel.addEventListener("change", function () { state.pickedTopic = String(tsel.value || ""); });
    trow.appendChild(tsel);
    wrap.appendChild(trow);
    go.addEventListener("click", function () {
      var topicId = String((document.getElementById("loop-inbox-topic") || {}).value || state.pickedTopic || "");
      startLoop(String(pick.value || ""), topicId ? { topicId: topicId } : null);
    });
  }

  /* 「跑完了」卡：跑成功、还没固化过的 run。点一下固化成版本化流程。 */
  function doneCard(item) {
    var card = el("div", "loop-inbox-card");
    card.setAttribute("data-kind", "done");
    card.setAttribute("data-run", String(item.runId || ""));
    var top = el("div", "loop-inbox-card-top");
    var ic = el("span", "loop-inbox-card-ic");
    ic.setAttribute("aria-hidden", "true");
    ic.innerHTML = icon("circle-check", 15);
    top.appendChild(ic);
    top.appendChild(el("div", "loop-inbox-card-title", item.title || ""));
    top.appendChild(pill(T("loopInboxBadgeDone"), "done"));
    card.appendChild(top);
    card.appendChild(el("div", "loop-inbox-detail", T("loopInboxDoneDetail")
      .replace("{id}", String(item.loopId || ""))
      .replace("{s}", String(Number(item.steps) || 0))
      .replace("{a}", String(Number(item.artifacts) || 0))));
    var canPromote = hasApi() && window.bitbot.loopInbox && typeof window.bitbot.loopInbox.promote === "function";
    if (canPromote) {
      var busy = state.busy === ("promote:" + item.runId);
      var openForm = state.promoting === item.runId;
      var acts = el("div", "loop-inbox-acts");
      if (!openForm) {
        var btn = el("button", "loop-inbox-btn-secondary", T("loopInboxPromote"));
        btn.type = "button";
        btn.className = "loop-inbox-btn-secondary loop-inbox-promote-open";
        btn.disabled = busy;
        btn.addEventListener("click", function () { state.promoting = item.runId; renderBody(); });
        acts.appendChild(btn);
        card.appendChild(acts);
        return card;
      }
      /* 第 353 轮：固化前能改 id / 标题（卡内小表单，不弹第二个窗） */
      var form = el("div", "loop-inbox-promote");
      var f1 = el("label", "loop-inbox-field");
      f1.appendChild(el("span", "loop-inbox-field-label", T("loopInboxPromoteId")));
      var idIn = document.createElement("input");
      idIn.type = "text";
      idIn.className = "loop-inbox-input loop-inbox-promote-id";
      idIn.id = "loop-inbox-promote-id";
      idIn.value = String(item.loopId || "");
      idIn.spellcheck = false;
      idIn.disabled = busy;
      f1.appendChild(idIn);
      form.appendChild(f1);
      var f2 = el("label", "loop-inbox-field");
      f2.appendChild(el("span", "loop-inbox-field-label", T("loopInboxPromoteTitle")));
      var titleIn = document.createElement("input");
      titleIn.type = "text";
      titleIn.className = "loop-inbox-input loop-inbox-promote-title";
      titleIn.id = "loop-inbox-promote-title";
      titleIn.value = String(item.title || "");
      titleIn.spellcheck = false;
      titleIn.disabled = busy;
      f2.appendChild(titleIn);
      form.appendChild(f2);
      card.appendChild(form);
      var okBtn = el("button", "loop-inbox-btn-primary", T("loopInboxPromoteOk"));
      okBtn.type = "button";
      okBtn.className = "loop-inbox-btn-primary loop-inbox-promote-ok";
      okBtn.disabled = busy;
      okBtn.addEventListener("click", function () {
        promoteRun(item, { id: String(idIn.value || "").trim(), title: String(titleIn.value || "").trim() });
      });
      acts.appendChild(okBtn);
      var cancelBtn = el("button", "loop-inbox-btn-ghost", T("loopInboxCancel"));
      cancelBtn.type = "button";
      cancelBtn.className = "loop-inbox-btn-ghost loop-inbox-promote-cancel";
      cancelBtn.disabled = busy;
      cancelBtn.addEventListener("click", function () { state.promoting = ""; renderBody(); });
      acts.appendChild(cancelBtn);
      card.appendChild(acts);
    }
    return card;
  }

  function cardFor(item) {
    var card = el("div", "loop-inbox-card");
    card.setAttribute("data-kind", String(item.kind || ""));
    card.setAttribute("data-run", String(item.runId || ""));

    var top = el("div", "loop-inbox-card-top");
    var ic = el("span", "loop-inbox-card-ic");
    ic.setAttribute("aria-hidden", "true");
    ic.innerHTML = icon(item.kind === "gate" ? "shield" : item.kind === "run_failed" ? "flag" : "target", 15);
    top.appendChild(ic);
    top.appendChild(el("div", "loop-inbox-card-title", item.title || ""));
    if (item.kind === "gate") top.appendChild(pill(T("loopInboxBadgeGate"), "gate"));
    else if (item.kind === "run_failed") top.appendChild(pill(T("loopInboxBadgeFailed"), "failed"));
    else top.appendChild(pill(T("loopInboxBadgeGoal"), "goal"));
    card.appendChild(top);

    if (item.detail) card.appendChild(el("div", "loop-inbox-detail", item.detail));

    var arts = Array.isArray(item.artifacts) ? item.artifacts : [];
    if (arts.length) {
      var row = el("div", "loop-inbox-arts");
      for (var i = 0; i < arts.length && i < 6; i++) {
        var a = arts[i] || {};
        var chip = el("span", "loop-inbox-art");
        chip.innerHTML = icon("file-text", 12);
        chip.appendChild(document.createTextNode(String(a.name || "")));
        row.appendChild(chip);
      }
      card.appendChild(row);
    }

    var busy = state.busy === (item.id || item.runId);
    var acts = el("div", "loop-inbox-acts");

    if (item.kind === "gate") {
      var okBtn = el("button", "loop-inbox-btn-primary", T("loopInboxApprove"));
      okBtn.type = "button";
      okBtn.disabled = busy;
      okBtn.addEventListener("click", function () { answer(item, "approve", {}); });
      acts.appendChild(okBtn);

      var backBtn = el("button", "loop-inbox-btn-secondary", T("loopInboxSendBack"));
      backBtn.type = "button";
      backBtn.disabled = busy;
      backBtn.addEventListener("click", function () { answer(item, "send_back", {}); });
      acts.appendChild(backBtn);

      var steps = Array.isArray(item.steps) ? item.steps : [];
      if (steps.length) {
        var sel = el("select", "loop-inbox-steps");
        sel.setAttribute("aria-label", T("loopInboxPickStep"));
        sel.setAttribute("title", T("loopInboxPickStep"));
        var gateIdx = -1;
        for (var s = 0; s < steps.length; s++) {
          if (steps[s].id === item.node) gateIdx = s;
          var opt = document.createElement("option");
          opt.value = String(steps[s].id || "");
          opt.textContent = String(steps[s].title || steps[s].id || "");
          sel.appendChild(opt);
        }
        var defIdx = gateIdx > 0 ? gateIdx - 1 : 0;
        if (steps[defIdx]) sel.value = String(steps[defIdx].id || "");
        sel.disabled = busy;
        acts.appendChild(sel);
        var rerunBtn = el("button", "loop-inbox-btn-ghost", T("loopInboxRerun"));
        rerunBtn.type = "button";
        rerunBtn.disabled = busy;
        rerunBtn.addEventListener("click", function () { answer(item, "rerun_from", { node: String(sel.value || "") }); });
        acts.appendChild(rerunBtn);
      }
    } else if (item.kind === "run_failed") {
      var retryBtn = el("button", "loop-inbox-btn-primary", T("loopInboxRerunFailed"));
      retryBtn.type = "button";
      retryBtn.disabled = busy;
      retryBtn.addEventListener("click", function () { answer(item, "rerun_from", { node: String(item.node || "") }); });
      acts.appendChild(retryBtn);
    } else {
      acts.appendChild(el("span", "loop-inbox-goal-hint", T("loopInboxGoalHint")));
    }
    if (acts.childNodes.length) card.appendChild(acts);
    return card;
  }

  function emptyCard(kind) {
    var box = el("div", "loop-inbox-empty");
    var ic = el("span", "loop-inbox-empty-ic");
    ic.setAttribute("aria-hidden", "true");
    ic.innerHTML = icon(kind === "error" ? "flag" : "circle-check", 18);
    box.appendChild(ic);
    if (kind === "error") {
      box.appendChild(el("div", "loop-inbox-empty-title", T("loopInboxLoadFail")));
      var retry = el("button", "loop-inbox-btn-secondary", T("loopInboxRetry"));
      retry.type = "button";
      retry.addEventListener("click", function () { state.failed = false; renderBody(); refresh(); });
      box.appendChild(retry);
    } else {
      box.appendChild(el("div", "loop-inbox-empty-title", T("loopInboxEmptyTitle")));
      box.appendChild(el("div", "loop-inbox-empty-desc", T("loopInboxEmptyDesc")));
    }
    return box;
  }

  function renderBody() {
    renderStart();
    var body = document.getElementById("loop-inbox-body");
    if (!body) return;
    while (body.firstChild) body.removeChild(body.firstChild);
    if (state.failed && !state.report) { body.appendChild(emptyCard("error")); return; }
    if (!state.report) { body.appendChild(el("div", "loop-inbox-note", T("loopInboxLoading"))); return; }
    var items = Array.isArray(state.report.items) ? state.report.items : [];
    var promotable = Array.isArray(state.report.promotable) ? state.report.promotable : [];
    if (!items.length && !promotable.length) { body.appendChild(emptyCard("empty")); return; }
    for (var i = 0; i < items.length; i++) body.appendChild(cardFor(items[i]));
    if (promotable.length) {
      body.appendChild(el("div", "loop-inbox-sec", T("loopInboxSecDone")));
      for (var j = 0; j < promotable.length; j++) body.appendChild(doneCard(promotable[j]));
    }
  }

  function open() {
    if (state.open) return;
    state.open = true;
    state.note = null;
    document.body.classList.add("loop-inbox-open");
    var ov = el("div", "loop-inbox");
    ov.id = OVERLAY_ID;
    ov.setAttribute("role", "dialog");
    ov.setAttribute("aria-modal", "true");
    ov.setAttribute("aria-label", T("loopInboxTitle"));
    ov.addEventListener("click", function (ev) { if (ev.target === ov) close(); });

    var panel = el("div", "loop-inbox-panel");
    var head = el("div", "loop-inbox-head");
    var hic = el("span", "loop-inbox-head-ic");
    hic.setAttribute("aria-hidden", "true");
    hic.innerHTML = icon("bell", 16);
    head.appendChild(hic);
    var titles = el("div", "loop-inbox-titles");
    titles.appendChild(el("div", "loop-inbox-title", T("loopInboxTitle")));
    titles.appendChild(el("div", "loop-inbox-sub", T("loopInboxSub")));
    head.appendChild(titles);
    var closeBtn = el("button", "loop-inbox-close");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", T("loopInboxClose"));
    closeBtn.setAttribute("title", T("loopInboxClose"));
    closeBtn.innerHTML = icon("close", 16);
    closeBtn.addEventListener("click", close);
    head.appendChild(closeBtn);
    panel.appendChild(head);

    /* 第 349 轮：「起一条流程」bar（数据到了才显出内容，没有可起的流程时 hidden） */
    var startWrap = el("div", "loop-inbox-start");
    startWrap.id = "loop-inbox-start";
    startWrap.hidden = true;
    panel.appendChild(startWrap);

    var body = el("div", "loop-inbox-body");
    body.id = "loop-inbox-body";
    panel.appendChild(body);

    var foot = el("div", "loop-inbox-foot");
    var note = el("div", "loop-inbox-note");
    note.id = "loop-inbox-note";
    if (state.note) { note.textContent = state.note.text; note.className = "loop-inbox-note" + (state.note.kind === "ok" ? " is-ok" : state.note.kind === "bad" ? " is-bad" : ""); }
    foot.appendChild(note);
    foot.appendChild(el("div", "", T("loopInboxHint")));
    panel.appendChild(foot);

    ov.appendChild(panel);
    document.body.appendChild(ov);
    if (state.report) renderBody(); else { renderBody(); refresh(); }
    try { closeBtn.focus(); } catch (_) { /* ignore */ }
    if (!state.report) refresh();
  }

  /* ---- 键盘 / 生命周期 --------------------------------------------------- */

  document.addEventListener("keydown", function (ev) {
    if (!state.open) return;
    if (ev.key === "Escape") { ev.preventDefault(); close(); }
  });

  window.addEventListener("focus", function () { refresh(); });

  function boot() {
    if (!ensureTrigger()) { setTimeout(boot, 400); return; }
    paintTrigger();
    refresh();
  }

  window.__bbLoopInbox = { open: open, close: close, refresh: refresh, state: state };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();