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

  function diffBlock(text) {
    var pre = node("pre", "la-diff");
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
    var row = node("li", "la-step");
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
    box.appendChild(sum);

    var inner = node("div", "la-run-body");
    if (steps.length) {
      var ol = node("ol", "la-steps");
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
    var row = node("li", "la-perm-row");
    row.appendChild(node("span", "la-perm-tool", (it && it.tool) || "tool"));
    var cmd = String((it && it.command) || "");
    if (cmd) row.appendChild(node("span", "la-perm-cmd", cmd));
    return row;
  }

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
    head.appendChild(node("span", "la-perm-kicker", T("laPermTitle")));
    var meta = [];
    if (p.engine) meta.push(String(p.engine));
    if (p.scope) meta.push(T("laPermScope", { scope: String(p.scope) }));
    if (meta.length) head.appendChild(node("span", "la-perm-meta", meta.join(" · ")));
    card.appendChild(head);

    var list = node("ul", "la-perm-list");
    for (var i = 0; i < items.length; i++) list.appendChild(permRow(items[i]));
    card.appendChild(list);
    /* 群聊里没有「重跑这一轮」这件事（群回合没有可重跑的那一条 mid）：
       不给一个点了没反应的按钮，也不说「允许后重跑」，直接说清楚该怎么办。 */
    var mid0 = String((el.dataset && el.dataset.mid) || "");
    if (!mid0) {
      var roomNote = node("div", "la-perm-note la-perm-roomnote", T("laPermRoomNote"));
      card.appendChild(roomNote);
      /* 群里能做的不是「重跑这一轮」，而是把这个成员的档位真的提上去。
         只改这一位成员的 permission（Host 改 bots.json），改完让用户再 @ 一次。 */
      var botId = String((el.dataset && el.dataset.botId) || "");
      var setPerm = window.bitbot && window.bitbot.localAgentSetPermission;
      /* 这位成员现在已经是更高的档位（历史回复里存的是当时的 plan）：
         直接说「已调到」，不再给一个点了只会返回 unchanged 的按钮。 */
      var curTier = String((el.dataset && el.dataset.botPermission) || "");
      if (curTier && curTier !== "plan") {
        roomNote.textContent = T("laPermRoomUpgraded");
        var mt = card.querySelector(".la-perm-meta");
        if (mt) mt.textContent = String(mt.textContent || "").replace(/\bplan\b/, curTier);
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
            roomNote.textContent = T("laPermRoomUpgraded");
            var m = card.querySelector(".la-perm-meta");
            if (m) m.textContent = String(m.textContent || "").replace(/\bplan\b/, "workspace");
          }).catch(function () {
            up.disabled = false;
            card.appendChild(node("div", "la-file-err", T("laFileRevertFail")));
          });
        });
        card.appendChild(up);
      }
      body.appendChild(card);
      return el;
    }
    card.appendChild(node("div", "la-perm-note", T("laPermNote")));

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
    card.appendChild(act);
    body.appendChild(card);
    return el;
  }

  window.__localAgentRun = { mount: mount, mountPermission: mountPermission };
})();
