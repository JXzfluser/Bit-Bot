/* local_agent_run.js — 第 330 轮：外援 Bot 的「工作过程」面板。
 *
 * 为什么要有它：外援（Claude Code / Codex / Pi / OpenCode）在单聊里以前只回一段正文 +
 * 一行「依据：写文件 ×1」。用户看不到它跑过哪些工具、改了哪几行，只能自己开终端复现。
 * 主流 Agent 的做法是把这一轮的工具调用与改动放在回答下方，默认收起、点开逐条看。
 *
 * 数据只认 m.local_agent_run（Host 已按 steps/files 归一并封顶），这里不做业务判断：
 * 没有就不挂，空数组不画空壳；diff 只做逐行着色，不重新计算差异。
 * 与其它 feature 一致：只经 window.__localAgentRun 对外，文案走 i18n 词典三语。
 */
(function () {
  "use strict";
  if (window.__localAgentRun) return;

  var MAX_DIFF_LINES = 400;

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

  function icon(name, size) {
    return typeof window.__arkIcon === "function" ? String(window.__arkIcon(name, size || 14)) : "";
  }

  function node(tag, cls, text) {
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

  function statusLabel(status) {
    var s = String(status || "");
    if (s === "ok") return T("laRunStepDone");
    if (s === "pending") return T("laRunStepPending");
    return T("laRunStepFailed");
  }

  function kindLabel(kind) {
    var k = String(kind || "edit");
    if (k === "add") return T("laRunFileAdd");
    if (k === "delete") return T("laRunFileDelete");
    return T("laRunFileEdit");
  }

  /* 第 340 轮：清单与 diff 一律用 div（role 补语义）。面板挂在 .body.bb-md 里，
     正文排版对 ul/ol/li/pre 的 !important 规则以前会把这些组件压变形。 */
  function diffBlock(text) {
    var pre = node("div", "la-diff");
    var lines = String(text || "").split("\n");
    if (lines.length > MAX_DIFF_LINES) lines = lines.slice(0, MAX_DIFF_LINES);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var row = node("span", "la-diff-line");
      var c = line.charAt(0);
      if (c === "+" && line.slice(0, 3) !== "+++") row.classList.add("la-diff-add");
      else if (c === "-" && line.slice(0, 3) !== "---") row.classList.add("la-diff-del");
      else if (c === "@") row.classList.add("la-diff-hunk");
      else if (c === "d" || c === "i" || c === "n") row.classList.add("la-diff-meta");
      row.textContent = line || " ";
      pre.appendChild(row);
    }
    return pre;
  }

  function stepRow(st) {
    var row = node("div", "la-step");
    row.setAttribute("role", "listitem");
    var stt = String((st && st.status) || "ok");
    row.classList.add(stt === "ok" ? "is-ok" : stt === "pending" ? "is-pending" : "is-fail");
    var dot = node("span", "la-step-dot");
    var name = node("span", "la-step-name", (st && st.name) || "");
    row.appendChild(dot);
    row.appendChild(name);
    if (st && st.summary) row.appendChild(node("span", "la-step-sum", st.summary));
    var tail = node("span", "la-step-status", statusLabel(stt));
    row.appendChild(tail);
    return row;
  }

  /* 撤销一个文件（第 333 轮）：看完 diff 能退回去，是主流 Agent 的基本动作。
     两段式确认（先点「撤销」变「确认撤销」），撤完把这一行标成已撤销、diff 收起。
     真正动手的是 Host（revert.js 先备份再回退到 HEAD），这里不碰文件系统。 */
  function revertAction(wrap, f, cwd) {
    var bar = node("div", "la-file-acts");
    var btn = node("button", "la-file-revert", T("laFileRevert"));
    btn.type = "button";
    var armed = false;
    var reset = function () { armed = false; btn.textContent = T("laFileRevert"); btn.classList.remove("is-armed"); };
    btn.addEventListener("click", function (ev) {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      if (btn.disabled) return;
      if (!armed) {
        armed = true;
        btn.textContent = T("laFileRevertConfirm");
        btn.classList.add("is-armed");
        setTimeout(function () { if (armed) reset(); }, 4000);
        return;
      }
      reset();
      btn.disabled = true;
      var api = window.bitbot && window.bitbot.localAgentRevertFile;
      if (typeof api !== "function") { btn.disabled = false; return; }
      api({ cwd: cwd, path: String((f && f.path) || ""), kind: String((f && f.kind) || "edit") }).then(function (r) {
        if (r && r.ok) {
          wrap.classList.add("is-reverted");
          var badge = node("span", "la-file-reverted", T("laFileReverted"));
          var sum = wrap.querySelector(".la-file-sum") || wrap;
          sum.appendChild(badge);
          btn.remove();
          var diff = wrap.querySelector(".la-diff");
          if (diff) diff.remove();
          var more = wrap.querySelector(".la-file-more");
          if (more) more.remove();
          return;
        }
        btn.disabled = false;
        var tip = node("span", "la-file-err", String((r && r.message) || T("laFileRevertFail")));
        bar.appendChild(tip);
      }).catch(function () {
        btn.disabled = false;
        bar.appendChild(node("span", "la-file-err", T("laFileRevertFail")));
      });
    });
    bar.appendChild(btn);
    return bar;
  }

  function fileRow(f, cwd) {
    var wrap = node("details", "la-file");
    var sum = node("summary", "la-file-sum");
    var kind = node("span", "la-file-kind", kindLabel(f && f.kind));
    kind.classList.add("is-" + String((f && f.kind) || "edit"));
    sum.appendChild(kind);
    var p = String((f && f.path) || "");
    var name = node("span", "la-file-path", basename(p));
    name.title = p;
    sum.appendChild(name);
    if (f && f.diff) sum.appendChild(node("span", "la-file-more", T("laRunDiffOpen")));
    wrap.appendChild(sum);
    if (f && f.diff) wrap.appendChild(diffBlock(f.diff));
    if (cwd) wrap.appendChild(revertAction(wrap, f, cwd));
    return wrap;
  }

  function mount(el, m) {
    if (!el || el.nodeType !== 1 || !m) return el;
    if (el.dataset && el.dataset.laRun === "1") return el;
    var run = m.local_agent_run;
    if (!run || typeof run !== "object") return el;
    var steps = Array.isArray(run.steps) ? run.steps : [];
    var files = Array.isArray(run.files) ? run.files : [];
    if (!steps.length && !files.length) return el;
    var body = el.querySelector(":scope > .body");
    if (!body) return el;
    if (el.dataset) el.dataset.laRun = "1";
    dropLive(); /* 第 339 轮：正式面板出现了，实时块就该退场（同一轮不要两份步骤） */

    var box = node("details", "la-run");
    var sum = node("summary", "la-run-sum");
    var ic = node("span", "la-run-ic");
    ic.innerHTML = icon("code", 14);
    sum.appendChild(ic);
    sum.appendChild(node("span", "la-run-kicker", T("laRunTitle")));
    var bits = [];
    if (run.engine) bits.push(String(run.engine));
    if (steps.length) bits.push(T("laRunSteps", { n: String(steps.length) }));
    if (files.length) bits.push(T("laRunFiles", { n: String(files.length) }));
    sum.appendChild(node("span", "la-run-meta", bits.join(" · ")));
    /* 第 337 轮：用户自己按的停止，面板上要有一枚「已停止」，别让人以为是跑完了。 */
    if (String((m && m.error_code) || "") === "cancelled") {
      sum.appendChild(node("span", "la-run-stopped", T("laRunStopped")));
    }
    /* 第 340 轮：卡头右端给一枚 chevron，展开时旋转 90°（纯装饰，不进 textContent）。 */
    var chev = node("span", "la-run-chev");
    chev.innerHTML = icon("chevron-right", 14);
    sum.appendChild(chev);
    box.appendChild(sum);

    var inner = node("div", "la-run-body");
    if (steps.length) {
      var ol = node("div", "la-steps");
      ol.setAttribute("role", "list");
      for (var i = 0; i < steps.length; i++) ol.appendChild(stepRow(steps[i]));
      inner.appendChild(ol);
    }
    if (files.length) {
      var fl = node("div", "la-files");
      var runCwd = String(run.cwd || "");
      for (var j = 0; j < files.length; j++) fl.appendChild(fileRow(files[j], runCwd));
      inner.appendChild(fl);
    }
    box.appendChild(inner);

    /* 挂在正文容器末尾，而不是作为行的第 N 个 grid item：
       行内网格已按「正文 / 依据 / 操作条」固定了行号，再加一层会把操作条挤到错误位置。 */
    body.appendChild(box);
    return el;
  }

  /* 被权限挡住的操作（第 332 轮）。
     引擎在 headless 下不会停下来问，只把没执行成的操作报回来。这里如实列出来，
     并且只提供一个真实可执行的动作：用「可改文件」档重跑这一轮。
     不画「已批准 / 已拒绝」的假状态 —— 这一轮已经结束了，改不了它的结果。 */
  function permRow(it) {
    var row = node("div", "la-perm-row");
    row.setAttribute("role", "listitem");
    row.appendChild(node("span", "la-perm-tool", (it && it.tool) || "tool"));
    var cmd = String((it && it.command) || "");
    if (cmd) row.appendChild(node("span", "la-perm-cmd", cmd));
    return row;
  }

  /* 第 340 轮：卡头按 botark-design「审批卡」配方重排——28px 圆圈图标 + 标题列
     （标题 / 元信息），清单与说明对齐标题文字列，动作单独一条脚注行（右对齐主 CTA）。 */
  function mountPermission(el, m) {
    if (!el || el.nodeType !== 1 || !m) return el;
    if (el.dataset && el.dataset.laPerm === "1") return el;
    var p = m.local_agent_permission;
    if (!p || typeof p !== "object") return el;
    var items = Array.isArray(p.items) ? p.items : [];
    if (!items.length) return el;
    var body = el.querySelector(":scope > .body");
    if (!body) return el;
    if (el.dataset) el.dataset.laPerm = "1";

    var card = node("div", "la-perm");
    var head = node("div", "la-perm-head");
    var ic = node("span", "la-perm-ic");
    ic.innerHTML = icon("shield", 15);
    head.appendChild(ic);
    var titles = node("div", "la-perm-titles");
    titles.appendChild(node("span", "la-perm-kicker", T("laPermTitle")));
    var meta = [];
    if (p.engine) meta.push(String(p.engine));
    if (p.scope) meta.push(T("laPermScope", { scope: String(p.scope) }));
    if (meta.length) titles.appendChild(node("span", "la-perm-meta", meta.join(" · ")));
    head.appendChild(titles);
    card.appendChild(head);

    var list = node("div", "la-perm-list");
    list.setAttribute("role", "list");
    for (var i = 0; i < items.length; i++) list.appendChild(permRow(items[i]));
    card.appendChild(list);

    var foot = node("div", "la-perm-foot");
    var note = node("div", "la-perm-note", T("laPermNote"));
    foot.appendChild(note);
    card.appendChild(foot);

    /* 群聊里没有「重跑这一轮」这件事（群回合没有可重跑的那一条 mid）：
       不给一个点了没反应的按钮，也不说「允许后重跑」，直接说清楚该怎么办。 */
    var mid0 = String((el.dataset && el.dataset.mid) || "");
    if (!mid0) {
      note.classList.add("la-perm-roomnote");
      note.textContent = T("laPermRoomNote");
      /* 群里能做的不是「重跑这一轮」，而是把这个成员的档位真的提上去。
         只改这一位成员的 permission（Host 改 bots.json），改完让用户再 @ 一次。 */
      var botId = String((el.dataset && el.dataset.botId) || "");
      var setPerm = window.bitbot && window.bitbot.localAgentSetPermission;
      /* 这位成员现在已经是更高的档位（历史回复里存的是当时的 plan）：
         直接说「已调到」，不再给一个点了只会返回 unchanged 的按钮。 */
      var curTier = String((el.dataset && el.dataset.botPermission) || "");
      if (curTier && curTier !== "plan") {
        note.textContent = T("laPermRoomUpgraded");
        var mt0 = card.querySelector(".la-perm-meta");
        if (mt0) mt0.textContent = String(mt0.textContent || "").replace(/\bplan\b/, curTier);
        body.appendChild(card);
        return el;
      }
      if (botId && typeof setPerm === "function") {
        var up = node("button", "la-perm-act la-perm-upgrade", T("laPermRoomUpgrade"));
        up.type = "button";
        up.addEventListener("click", function (ev) {
          if (ev) { ev.preventDefault(); ev.stopPropagation(); }
          if (up.disabled) return;
          up.disabled = true;
          setPerm({ botId: botId, permission: "workspace" }).then(function (r) {
            if (!r || !r.ok) {
              up.disabled = false;
              card.appendChild(node("div", "la-file-err", String((r && r.message) || T("laFileRevertFail"))));
              return;
            }
            up.remove();
            note.textContent = T("laPermRoomUpgraded");
            var m = card.querySelector(".la-perm-meta");
            if (m) m.textContent = String(m.textContent || "").replace(/\bplan\b/, "workspace");
          }).catch(function () {
            up.disabled = false;
            card.appendChild(node("div", "la-file-err", T("laFileRevertFail")));
          });
        });
        foot.appendChild(up);
      }
      body.appendChild(card);
      return el;
    }

    var act = node("button", "la-perm-act", T("laPermAllow"));
    act.type = "button";
    act.addEventListener("click", function () {
      /* 只发事件：真正的重跑在 app_main 里（那里才拿得到当前会话 id）。 */
      var mid = String((el.dataset && el.dataset.mid) || "");
      if (!mid) return;
      act.disabled = true;
      document.dispatchEvent(new CustomEvent("bitbot:regen-permission", {
        bubbles: true,
        detail: { mid: mid, permission: "workspace", engine: String(p.engine || "") },
      }));
    });
    foot.appendChild(act);
    body.appendChild(card);
    return el;
  }

  /* ---------- 第 339 轮：跑着的时候就看得见步骤 ---------- */

  /* 实时块只在「回合还在跑」时存在：Host 每次推一条步骤就刷新它，
     正式结果一落库（mount 被调用）或回合结束（turn-busy=false）就撤掉。
     它刻意不是一条对话行：这一轮还没有正文，先造一行假的会污染 transcript。 */
  var live = { el: null, n: 0, sid: "", steps: [], capped: false };

  function logHost() {
    return document.getElementById("log") || document.querySelector(".chat-scroll") || null;
  }

  function dropLive() {
    if (live.el && live.el.parentNode) live.el.parentNode.removeChild(live.el);
    live.el = null; live.n = 0; live.sid = ""; live.steps = []; live.capped = false;
  }

  function renderLive(payload) {
    var p = payload || {};
    var sid = String(p.sessionId || "");
    if (sid && live.sid && sid !== live.sid) dropLive(); /* 换会话了，旧的不能留在新会话里 */
    if (sid) live.sid = sid;
    var step = p.step || null;
    if (!step) return;
    var n = Number(p.n || 0) || (live.steps.length + 1);
    live.n = n;
    step.summary = humanSummary(step.summary);
    /* 同一个工具「先 pending 后 ok」是**一步**的两端，收在同一行里 ——
       否则一次 write 会显示成两行，看着像它写了两遍。 */
    var tail = live.steps[live.steps.length - 1];
    if (tail && tail.name === step.name && tail.status === step.status && tail.summary === step.summary) return;
    if (tail && tail.name === step.name && tail.status === "pending" && step.status !== "pending") {
      tail.status = step.status;
      if (step.summary) tail.summary = step.summary;
      renderLiveSteps();
      return;
    }
    live.steps.push(step);
    if (live.steps.length > 24) live.steps = live.steps.slice(-24);

    live.capped = !!(live.capped || p.capped);
    renderLiveSteps();
  }

  /* 摘要给的是「用户看得懂的一句」，不是引擎的原始参数 JSON：
     write 的 {"path":"a.txt"} 直接摆出来，等于让用户自己解析。 */
  function humanSummary(raw) {
    var s = String(raw || "").trim();
    if (!s || s.charAt(0) !== "{") return s.slice(0, 120);
    try {
      var o = JSON.parse(s);
      var pick = o.path || o.file_path || o.filePath || o.command || o.pattern || o.query || o.url || "";
      if (pick) return String(pick).slice(0, 120);
      var keys = Object.keys(o);
      return keys.length ? String(keys[0]) + "…" : "";
    } catch (_) {
      return s.slice(0, 120);
    }
  }

  function renderLiveSteps() {
    var host = logHost();
    if (!host) return;
    if (!live.el || !live.el.parentNode) {
      live.el = node("div", "la-live");
      host.appendChild(live.el);
    }
    var el = live.el;
    el.textContent = "";
    var head = node("div", "la-live-head");
    var ic = node("span", "la-live-ic");
    ic.innerHTML = icon("code", 14);
    head.appendChild(ic);
    head.appendChild(node("span", "la-live-kicker", T("laLiveKicker")));
    head.appendChild(node("span", "la-live-meta", T("laRunSteps", { n: String(live.steps.length) })));
    if (live.capped) head.appendChild(node("span", "la-live-more", T("laLiveCapped")));
    el.appendChild(head);
    var ol = node("div", "la-steps");
    ol.setAttribute("role", "list");
    for (var i = 0; i < live.steps.length; i++) ol.appendChild(stepRow(live.steps[i]));
    el.appendChild(ol);
    try { el.scrollIntoView({ block: "nearest" }); } catch (_) { /* 老内核不支持就算了 */ }
  }

  /* 回合结束（含失败/被停）就把实时块撤掉：正式面板或失败卡已经接手说明发生了什么。 */
  function watchTurnBusy() {
    if (!window.bitbot || typeof window.bitbot.onTurnBusy !== "function") return;
    window.bitbot.onTurnBusy(function (p) { if (!(p && p.busy)) dropLive(); });
  }

  function startLive() {
    if (!window.bitbot || typeof window.bitbot.onLocalAgentStep !== "function") return;
    window.bitbot.onLocalAgentStep(renderLive);
    watchTurnBusy();
  }
  startLive();

  window.__localAgentRun = { mount: mount, mountPermission: mountPermission, dropLive: dropLive };
})();
