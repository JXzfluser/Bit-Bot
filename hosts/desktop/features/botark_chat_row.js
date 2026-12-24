/* botark_chat_row.js — 第 310 轮：单聊消息行唯一 presenter（chat_row module）
 *
 * seam：present(rowEl, message, ctx) → rowEl
 *   - 一个 module 决定 row kind（user / prose / article / media / failure / notice / debug）；
 *   - 行级 DOM contract：头像 / meta / 技术详情 / 依据注脚 / 失败卡 / 重试行；
 *   - app_main 在 restore 与 realtime 只调一次；旧 800ms 轮询与重复拼装收进本 module。
 * 不改正文 markdown 渲染 / reactions / actions 的既有监听；只做渲染后的行级整理。
 */
(function () {
  "use strict";
  if (window.__bitbotChatRow) return;

  var KIND = {
    USER: "user",
    PROSE: "prose",
    ARTICLE: "article",
    MEDIA: "media",
    FAILURE: "failure",
    NOTICE: "notice",
    DEBUG: "debug",
  };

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

  function turnStepPlain(category) {
    var c = String(category || "");
    if (c === "model_reply") return T("turnStepModel");
    if (c === "tool_activity") return T("turnStepTool");
    if (c === "approval_request") return T("turnStepApproval");
    return T("turnStepOther");
  }

  function isRoomScope(el) {
    var main = (el && el.closest && el.closest("#main")) || document.getElementById("main");
    return !!(main && main.classList && main.classList.contains("v16-rooms-scope"));
  }

  function classify(el, m) {
    if (!el || !el.classList || !el.classList.contains("msg")) return "";
    if (el.classList.contains("user")) return KIND.USER;
    if (el.classList.contains("debug-only")) return KIND.DEBUG;
    if (el.classList.contains("media")) return KIND.MEDIA;
    if (el.classList.contains("host-notice-card")) return KIND.NOTICE;
    if (el.classList.contains("ark-row--article")) return KIND.ARTICLE;
    if (el.classList.contains("turn-failed")) return KIND.FAILURE;
    if (m && m.role === "user") return KIND.USER;
    if (m && (m.error_code || m.technical_detail || m.host_notice)) return KIND.FAILURE;
    if (el.classList.contains("turn-failed")) return KIND.FAILURE;
    return KIND.PROSE;
  }

  function markKind(el, kind) {
    if (!el || !el.dataset) return;
    el.dataset.chatRow = "1";
    el.dataset.rowKind = kind;
    if (el.classList) {
      for (var i = el.classList.length - 1; i >= 0; i--) {
        var c = el.classList[i];
        if (c.indexOf("chat-row--") === 0 && c !== "chat-row--" + kind) el.classList.remove(c);
      }
      el.classList.add("chat-row", "chat-row--" + kind);
    }
  }

  function refreshKinds(log) {
    var rows = log.querySelectorAll(".msg");
    for (var i = 0; i < rows.length; i++) {
      var el = rows[i];
      if (el.dataset.chatRow !== "1") continue;
      var k = classify(el, null);
      if (k && el.dataset.rowKind !== k) markKind(el, k);
    }
  }

  function transformHead(el) {
    if (el.classList.contains("ark-row")) return;
    var head = el.querySelector(":scope > .msg-grok-head");
    if (!head) return;
    el.classList.add("ark-row");
    var av = head.querySelector(".msg-grok-avatar");
    var avWrap = document.createElement("div");
    avWrap.className = "ark-row-av";
    if (av) avWrap.appendChild(av);
    el.insertBefore(avWrap, el.firstChild);
    var bar = el.querySelector(":scope > .msg-actions");
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "msg-actions";
      el.appendChild(bar);
    }
    bar.classList.add("ark-row-meta");
    var lead = document.createElement("span");
    lead.className = "ark-row-meta-lead";
    var moved = [];
    for (var i = 0; i < head.children.length; i++) {
      var c = head.children[i];
      if (c !== av) moved.push(c);
    }
    for (var j = 0; j < moved.length; j++) lead.appendChild(moved[j]);
    if (lead.childNodes.length) bar.insertBefore(lead, bar.firstChild);
    head.remove();
  }

  function appendTech(el, m) {
    if (!el || !m || el.dataset.chatTech === "1") return;
    var raw = String(m.technical_detail || "");
    var code = String(m.error_code || "");
    var steps = Array.isArray(m.progress_steps) ? m.progress_steps : [];
    if (!raw && !code && !steps.length) return;
    el.dataset.chatTech = "1";
    if (steps.length) {
      var note = document.createElement("div");
      note.className = "msg-tech-note";
      var failedTurn = !!(raw || code);
      note.textContent = T(failedTurn ? "turnPartialSteps" : "turnDoneSteps", { n: String(steps.length) });
      el.appendChild(note);
    }
    var det = document.createElement("details");
    det.className = "msg-tech";
    var sm = document.createElement("summary");
    sm.textContent = T("techDetails");
    det.appendChild(sm);
    if (steps.length) {
      var box = document.createElement("div");
      box.className = "msg-tech-steps";
      for (var i = 0; i < steps.length; i++) {
        var st = steps[i];
        var row = document.createElement("div");
        row.className = "msg-tech-step";
        var done = st && st.ok !== false;
        row.textContent = turnStepPlain(st && st.category) + " · " +
          (st && st.awaiting === "approval"
            ? T("turnStepAwaiting")
            : done ? T("turnStepDone") : T("turnStepFailed")) +
          (st && st.error ? "（" + String(st.error).slice(0, 80) + "）" : "");
        box.appendChild(row);
      }
      det.appendChild(box);
    }
    if (raw || code) {
      var pre = document.createElement("pre");
      pre.className = "msg-tech-raw";
      pre.textContent = (code ? code + "\n" : "") + raw;
      det.appendChild(pre);
    }
    el.appendChild(det);
  }

  function moveEvidence(el) {
    var body = el.querySelector(":scope > .body");
    if (!body) return;
    var ev = el.querySelector(":scope > .body > .msg-evidence");
    if (!ev) return;
    el.insertBefore(ev, body.nextSibling);
    ev.dataset.arkEv = "1";
  }

  function attachRecovery(row, opts) {
    if (!row || !row.parentNode) return null;
    var onRetry = opts && opts.onRetry;
    if (typeof onRetry !== "function") return null;
    var next = row.nextElementSibling;
    if (next && next.classList && next.classList.contains("turn-recovery") && !next.classList.contains("turn-superseded")) {
      return next;
    }
    var rr = document.createElement("div");
    rr.className = "turn-recovery";
    rr.dataset.chatRecovery = "1";
    var line = document.createElement("span");
    line.className = "tr-line";
    line.textContent = T("turnRetryTitle");
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tr-btn";
    btn.textContent = T("turnRetryAction");
    btn.addEventListener("click", async function () {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = T("turnRetrying");
      try { await onRetry(); }
      finally { btn.disabled = false; btn.textContent = T("turnRetryAction"); }
    });
    rr.appendChild(line);
    rr.appendChild(btn);
    row.parentNode.insertBefore(rr, row.nextSibling);
    var log = row.parentNode;
    if (log && log.id === "log") log.scrollTop = log.scrollHeight;
    return rr;
  }

  function present(el, m, ctx) {
    if (!el || el.nodeType !== 1) return el;
    if (isRoomScope(el)) return el;
    if (!el.classList.contains("msg")) return el;
    var kind = classify(el, m);
    if (m && m.role === "user") kind = KIND.USER;
    markKind(el, kind);
    if (kind === KIND.USER || kind === KIND.MEDIA || kind === KIND.NOTICE || kind === KIND.DEBUG) {
      moveEvidence(el);
      return el;
    }
    if (kind === KIND.PROSE || kind === KIND.ARTICLE) transformHead(el);
    if (kind === KIND.FAILURE) el.classList.add("turn-failed");
    if (m) appendTech(el, m);
    if (m && window.__localAgentRun) {
      window.__localAgentRun.mount(el, m);
      if (typeof window.__localAgentRun.mountPermission === "function") window.__localAgentRun.mountPermission(el, m);
    }
    moveEvidence(el);
    if (kind === KIND.FAILURE && el.dataset.chatTech !== "1") {
      // failure row without message detail still gets the row kind; tech is optional
    }
    if (ctx && ctx.retry && typeof ctx.retry.onRetry === "function") attachRecovery(el, ctx.retry);
    return el;
  }

  function markRuns(log) {
    var prev = null;
    var kids = log.children;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (!k.classList) continue;
      if (k.classList.contains("msg") && k.classList.contains("assistant") && k.classList.contains("ark-row")) {
        var cont = !!(prev && prev.classList.contains("assistant") && prev.classList.contains("ark-row"));
        k.classList.toggle("ark-row--cont", cont);
        prev = k;
      } else if (k.classList.contains("msg") && k.classList.contains("user")) {
        prev = null;
      } else if (k.classList.contains("msg-day-sep") || k.classList.contains("room-thread-head")) {
        prev = null;
      }
    }
  }

  function presentAll(root) {
    var sc = root || document.getElementById("log");
    if (!sc || !sc.querySelectorAll) return 0;
    var list = sc.querySelectorAll(".msg");
    var n = 0;
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.dataset.chatRow === "1") continue;
      present(el, null, null);
      n++;
    }
    if (sc.id === "log") markRuns(sc);
    return n;
  }

  function scan() {
    try { return presentAll(document.getElementById("log")); } catch (_) { return 0; }
  }

  function drainQueue() {
    var q = window.__bitbotChatRowQueue;
    if (!q || !q.length) return;
    window.__bitbotChatRowQueue = [];
    for (var i = 0; i < q.length; i++) {
      var it = q[i];
      if (!it) continue;
      present(it[0], it[1], it[2]);
    }
    scan();
  }

  function boot() {
    drainQueue();
    scan();
    var log = document.getElementById("log");
    if (log) {
      try {
        new MutationObserver(function (muts) {
          for (var i = 0; i < muts.length; i++) {
            var added = muts[i].addedNodes || [];
            for (var j = 0; j < added.length; j++) {
              var n = added[j];
              if (n.nodeType !== 1) continue;
              if (n.classList && n.classList.contains("msg")) {
                if (n.dataset.chatRow !== "1") present(n, null, null);
              } else if (n.querySelectorAll) {
                var rows = n.querySelectorAll(".msg");
                for (var k = 0; k < rows.length; k++) {
                  if (rows[k].dataset.chatRow !== "1") present(rows[k], null, null);
                }
              }
            }
          }
          refreshKinds(log);
          markRuns(log);
        }).observe(log, { childList: true, subtree: true });
      } catch (_) { /* 无 MutationObserver 时首屏 scan 与 app_main 调用仍生效 */ }
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.__bitbotChatRow = {
    KIND: KIND,
    kindOf: classify,
    present: present,
    scan: scan,
    presentAll: presentAll,
    attachRecovery: attachRecovery,
    appendTech: appendTech,
  };
})();