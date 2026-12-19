/* B-8 团队指挥台 (原 index.html 尾部 <script>).
 * 从 28657 行的单文件里搬出来：它是自包含 IIFE，只通过 window.BitBotCmd
 * 与主脚本通信，所以换成经典 <script src> 后作用域与加载顺序都不变。
 * 改这里请同步跑 scripts/e2e_grok_desktop_boot.mjs（GP-128/129 指挥台）。 */
  (function () {
    "use strict";

    /* ── 任务是从转录**重建**出来的,不是另一份数据 ──
       群转录里已经落着三类事实行:
         · bot_reply / bot_reply_error —— 某个成员真的跑了一轮
         · confirm_request              —— 停下来了,等人回答
         · final_report                 —— 这一批收口了(含产物与分段)
       ⇒ 指挥台 = 这些行的聚合视图。**不新增数据源** ⇒ 不会与真相分叉。
     * 诚实的边界:批 3 之后 bot_reply 也带 task_sig ⇒ 分组精确到批次;
       批次边界由 final_report / confirm_request 划定。界面里如实标注。 */
    var CMD_BUCKETS = [
      { key: "needs_you", i18n: "cmdNeedsYou", sec: "cmdNeedsYou" },
      { key: "working", i18n: "cmdWorking", sec: "cmdRunningTitle" },
      { key: "waiting", i18n: "cmdWaiting", sec: "cmdWaiting" },
      { key: "closed", i18n: "cmdClosed", sec: "cmdClosed" },
    ];

    /* P1 批 1:桶从「只计数」变成**可点的 tab** ⇒ 渲染层多一个状态:当前选中哪个桶。
       默认落在「在跑」—— 一级信息(要你拍板)由 #cmd-active 单独占首屏,
       二级信息(正在跑的事)才轮到 tab。 */
    var CMD_STATE = { tasks: [], selected: null, note: "", duty: {}, records: [], rooms: [],
      /* 默认桶：**「在跑」**（批次 11 想过改成 needs_you ⇒ 又撤回）。
         像素门 TA-06 结尾「回到默认桶(在跑)」就钉住了这个默认。
         「在跑常常是空的」是真的 —— 但那是**数据状态**，不是 UI 该替用户决定的；
         解决办法是空态说人话（见 cmdEmptyFor），不是偷偷换默认视图。 */
      tab: "working", tabTouched: false, openedAt: 0, activeExpanded: false,
      /* 在指挥台里点左侧群 = **换团队**，不是跳去聊天。
         存一个 pin：刷新时优先用它，否则 cmdRefresh 会按 composerRoom 又弹回
         原来的群（进指挥台时 composerRoom 已被清空）。关掉指挥台就解除。 */
      pinScopeId: "",
      /* 【批次 12】指挥台的作用域 = **你当前所在的那个会话**。
         kind: "room"（在群里）/ "dm"（在跟某个 Bot 单聊）/ "none"（没有会话）。
         ⇒ 换群就换一套成员、换一批任务 —— 这是「不同群指挥台成员不一样」的落点。 */
      scope: { kind: "none", id: "", title: "", memberIds: [] },
      /* 当前作用域里的团队成员（含职责与当前状态）。 */
      members: [],
      /* 其它群的「要你拍板」计数 —— 只做提醒，不做第二套仪表盘。 */
      otherRooms: [], otherExpanded: false, orphanNeeds: 0 };

    function cmdEsc(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }
    function cmdT(key) {
      try {
        if (typeof wavegT === "function") return wavegT(key);
      } catch (e) { /* 字典还没就绪 */ }
      return key;
    }
    /* 带参数的取词(如「还有 {n} 件」)。cmdT 不带参数,带参数的是全局 t(key, params)。
       **不在顶层调用** —— 顶层求值期调 t() 会撞 TDZ(字典在文件后半段才初始化),
       这里只在**渲染时**调,天然安全。 */
    function cmdTp(key, params) {
      try {
        if (typeof t === "function") return t(key, params);
      } catch (e) { /* 字典还没就绪 */ }
      return key;
    }

    /* P1 批 3：聚合逻辑**搬走了** —— 唯一一份在 hosts/shared/task_view.js。
       桌面指挥台与手机的 GET /v1/tasks 必须算出**同一批**任务
       （方案 docs/design/p1-task-axis-and-mobile-command.md §3.2.2「聚合逻辑只留一份」）。
       这里**只做委派，不保留第二份实现** ——
       门禁 scripts/prove_task_view_http.mjs 盯着「index.html 里不再出现
       aggregateCommandTasks / cmdMergeTaskRecords 的**本地函数定义**」。
       依赖清单（搬之前逐个查过）：原来这两个函数在渲染层里只依赖**彼此**
       与 JS 内建（Array/String/Number/localeCompare）——
       不碰 t() / cmdT() / CMD_STATE / DOM / window.bitbot ⇒ 搬走不丢任何东西。 */
    var aggregateCommandTasks = function (rooms, taskRecords) {
      if (!window.__bitbotTaskView || typeof window.__bitbotTaskView.aggregate !== "function") {
        // 聚合只有那一份。加载不上就是**装坏了** —— 不许悄悄回一份空清单
        // （空清单 = 界面显示「还没有任务」= 骗用户）。
        throw new Error("task_view_unavailable: hosts/shared/task_view.js 没加载上");
      }
      return window.__bitbotTaskView.aggregate(rooms, taskRecords);
    };

    /** 每个成员的步骤明细:谁跑了、成没成、说了什么、错在哪。 */
    function cmdRenderSteps(steps, taskSig, roomId) {
      if (!Array.isArray(steps) || !steps.length) return "";
      /* 【批次 15】步骤上的名字也走统一标签（同一个人在哪都是同一个名字）。 */
      var labels = CMD_STATE.memberLabels || {};
      var html = '<div class="cmd-steps">';
      for (var i = 0; i < steps.length; i++) {
        var st = steps[i] || {};
        var mark = st.ok ? "✓" : "✗";
        var body = st.ok
          ? String(st.text || "").replace(/\s+/g, " ").trim().slice(0, 120)
          : String(st.error || "").slice(0, 120);
        var stepLabel = String(st.bot_id || "") ? String(labels[st.bot_id] || st.name || "") : String(st.name || "");
        html += '<div class="cmd-step' + (st.ok ? "" : " cmd-step-bad") + '" data-cmd-step="' + cmdEsc(st.name || "") + '">' +
          '<span class="cmd-step-mark">' + mark + "</span>" +
          '<span class="cmd-step-name">' + cmdEsc(stepLabel) + "</span>" +
          '<span class="cmd-step-text">' + cmdEsc(body) + "</span>" +
          // 「换人」:读**同一张任务卡的输入框**当新人选 ⇒ 一步到位,不用中间弹窗。
          (taskSig && st.bot_id
            ? '<button type="button" class="bb-btn bb-btn-xs" data-cmd-swap="' + cmdEsc(st.bot_id) +
              '" data-cmd-swap-task="' + cmdEsc(taskSig) + '" data-cmd-swap-room="' + cmdEsc(roomId || "") +
                            '" data-i18n="cmdSwap">' + cmdEsc(cmdT("cmdSwap")) + "</button>"
            : "") +
          "</div>";
      }
      return html + "</div>";
    }

    /**
     * 值班区(B-8 批 H):今天该跑什么、上次跑没跑。
     * 数据来自各群的 routines(routines.list)—— **不另造一份排班**。
     * P1 批 1:值班是「未来的事」⇒ 降级成面板末尾的**折叠区**(D-6),
     * 行仍然写进 #cmd-duty-list;折叠区标题与计数在 <summary> 上。
     */
    function cmdRoutineName(r) {
      try {
        var api = window.__bitbotRoutineName;
        if (api && typeof api.routinePlainName === "function") return api.routinePlainName(r || {});
      } catch (_) {}
      var row = r || {};
      var raw = String(row.name || row.title || row.prompt || row.id || cmdT("cmdDutyUntitled")).replace(/\s+/g, " ").trim();
      return raw.length > 22 ? raw.slice(0, 22) + "…" : raw;
    }

    function cmdRenderDuty(byRoom) {
      var host = document.getElementById("cmd-duty-list");
      if (!host) return;
      var rooms = CMD_STATE.rooms || [];
      var byId = {};
      for (var ri = 0; ri < rooms.length; ri++) {
        if (rooms[ri] && rooms[ri].id) byId[String(rooms[ri].id)] = rooms[ri];
      }
      /* 2026-11-29：自动化已经并进指挥台，**不能再只看当前群**。
         用户要的是「一屏看到所有定时任务，再选一个群去配置」。
         这里按群分组；一行都不藏，别的群的任务也照实列出来。 */
      var groups = [];
      var groupById = {};
      var total = 0;
      function ensureGroup(roomId) {
        var rid = String(roomId || "");
        if (!groupById[rid]) {
          var rm = byId[rid] || {};
          /* 第 106 轮（走查 P0-5）：host 级（未归属任何群）的任务单独成组，
             名字说人话；不挂「管理」按钮（它不属于某个群）。 */
          /* 第 120 轮（走查 W-07）：群里只剩 group id（room-xxx）时不再把内部 id 甩给用户。 */
          var title = rid === "__host__"
            ? cmdT("cmdDutyHostGroup")
            : String(rm.title || (rid ? cmdT("cmdHistoryRoom") : "—"));
          groupById[rid] = {
            id: rid === "__host__" ? "" : rid,
            title: title,
            rows: [],
          };
          groups.push(groupById[rid]);
        }
        return groupById[rid];
      }
      for (var rj = 0; rj < rooms.length; rj++) {
        var rid2 = String((rooms[rj] && rooms[rj].id) || "");
        if (!rid2) continue;
        var list2 = byRoom[rid2] || [];
        for (var i2 = 0; i2 < list2.length; i2++) {
          var rr = list2[i2] || {};
          if (rr.archived === true) continue;
          ensureGroup(rid2).rows.push(rr);
          total += 1;
        }
      }
      /* byRoom 里可能有 rooms.list 没读到的房（例如刚删/刚建）；也照实画出来。 */
      for (var roomId in byRoom) {
        if (!Object.prototype.hasOwnProperty.call(byRoom, roomId)) continue;
        if (groupById[String(roomId)]) continue;
        var list3 = byRoom[roomId] || [];
        for (var i3 = 0; i3 < list3.length; i3++) {
          var rr3 = list3[i3] || {};
          if (rr3.archived === true) continue;
          ensureGroup(roomId).rows.push(rr3);
          total += 1;
        }
      }
      var cnt = document.getElementById("cmd-duty-count");
      if (cnt) cnt.textContent = String(total);

      /* 当前团队有几条，和「全部」分开说。
         以前总览卡的「自动化 1」其实是全局数，用户在当前团队点「去配置」
         却进了一个空排程页 —— 数字和落点对不上。 */
      var sc = CMD_STATE.scope || {};
      var scId = String(sc.id || "");
      var scopeRows = total;
      if (sc.kind === "room" && scId) {
        scopeRows = 0;
        var scList = byRoom[scId] || [];
        for (var si = 0; si < scList.length; si++) {
          if (!scList[si] || scList[si].archived === true) continue;
          scopeRows += 1;
        }
      }
      CMD_STATE.dutyScopeCount = scopeRows;
      CMD_STATE.dutyTotal = total;

      /* 当前团队排最前；归档群排最后。其余保持 rooms 的顺序。 */
      groups.sort(function (a, b) {
        var aScope = a.id === scId ? 0 : 1;
        var bScope = b.id === scId ? 0 : 1;
        if (aScope !== bScope) return aScope - bScope;
        var aArch = /^\s*归档/.test(String(a.title || "")) ? 1 : 0;
        var bArch = /^\s*归档/.test(String(b.title || "")) ? 1 : 0;
        if (aArch !== bArch) return aArch - bArch;
        return 0;
      });

      var scopeLine = scId
        ? cmdTp("cmdDutyScope", { s: String(scopeRows), t: String(total) })
        : cmdTp("cmdDutyTotal", { t: String(total) });
      var html = '<div class="cmd-duty-scope">' + cmdEsc(scopeLine) + "</div>";
      if (!total) {
        html += '<div class="frame-box cmd-duty-empty">' + cmdEsc(cmdT("cmdDutyEmpty")) + "</div>";
      }
      for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi];
        if (!g.rows.length) continue;
        var arch = /^\s*归档/.test(String(g.title || ""));
        html += '<div class="cmd-duty-group' + (arch ? " is-archived" : "") + '">' +
          '<div class="cmd-duty-group-head">' +
          '<span class="cmd-duty-group-name">' + cmdEsc(g.title) + '</span>' +
          (arch ? '<span class="cmd-duty-arch-badge">' + cmdEsc(cmdT("cmdArchivedBadge")) + "</span>" : "") +
          (g.id ? '<button type="button" class="cmd-duty-config-btn" data-cmd-room-routines="' + cmdEsc(g.id) + '">' + cmdEsc(cmdT("cmdDutyConfig")) + '</button>' : '') +
          '</div>';
        for (var j = 0; j < g.rows.length; j++) {
          var r2 = g.rows[j];
          var meta = "";
          if (r2.next_due_label) meta = cmdT("cmdDutyNext") + " " + r2.next_due_label;
          else if (r2.once_done && r2.last_fired_label) meta = cmdT("cmdDutyDone") + " " + r2.last_fired_label;
          else if (r2.once_done) meta = cmdT("cmdDutyDone") + " " + cmdT("cmdDutyUnknownTime");
          else meta = cmdT("cmdDutyNever");
          /* 第 120 轮（走查 W-07）：定时任务行原来把提示词原文 + `@daily` 直接摆出来。
             现在标题优先用任务名，没有就只取提示词开头一小段；全文放 title（悬停可看）；
             排程转人话（每天 / 每小时 / 每周 / 每月）。 */
          var promptRaw = String(r2.prompt || "").replace(/\s+/g, " ").trim();
          /* 第 137 轮（G-07）：标题说白话任务名，不再把提示词原文（含「id 是 2026…」）
             当标题摆出来；原文仍在 title 悬停里可核对。 */
          var dutyName = cmdRoutineName(r2);
          var cronRaw = String(r2.cron || "").trim();
          var cronHuman = cronRaw === "@daily" ? cmdT("cronDaily")
            : cronRaw === "@hourly" ? cmdT("cronHourly")
            : cronRaw === "@weekly" ? cmdT("cronWeekly")
            : cronRaw === "@monthly" ? cmdT("cronMonthly")
            : cronRaw;
          html += '<div class="frame-box cmd-duty-row"' + (promptRaw ? ' title="' + cmdEsc(promptRaw) + '"' : '') + '>' +
            '<div class="cmd-line">' + cmdEsc(dutyName) + "</div>" +
            '<div class="cmd-sub">' + cmdEsc(meta) +
            (r2.enabled === false ? " · " + cmdT("cmdDutyOff") : "") +
            (cronHuman ? " · " + cmdEsc(cronHuman) : "") + "</div></div>";
        }
        html += "</div>";
      }

      /* 第 137 轮（G-07）：「查看全部定时任务」打开真实清单页（所有群 + host 级），
         不再落回某个群聊；单个群仍由分组头的「管理」进入。 */
      html += '<div class="cmd-duty-config">' +
        '<button type="button" class="cmd-duty-config-go" data-cmd-all-routines="1">' +
        cmdEsc(cmdT("cmdDutyGoConfig")) + "</button></div>";
      host.innerHTML = html;
      try {
        if (typeof window.__bbRenderDaemonWarn === "function") {
          window.__bbRenderDaemonWarn(document.getElementById("cmd-daemon-warn"));
        }
      } catch (_) { /* 守护状态读不到就不画黄条 */ }
    }

    /**
     * 已完区(P1 批 1,原「复盘区」):做完了什么。
     * 数据来自 Task 实体(state=done)—— 不编,只列真的收过口的批次。
     * 复盘 = 已完 = **同一份 Task 实体** ⇒ 原 #cmd-review 容器与 cmdRenderReview
     * 已删(D-7),行仍然叫 .cmd-review-row(门禁按 class 找,不改名)。
     */
    /** 毫秒 → 人话（复盘用）。1.2s / 850ms / 2m05s。 */
    function cmdFmtDur(ms) {
      var v = Number(ms || 0);
      if (!(v > 0)) return "";
      if (v < 1000) return Math.round(v) + "ms";
      if (v < 60000) return (v / 1000).toFixed(1) + "s";
      var m = Math.floor(v / 60000);
      var sec = Math.floor((v % 60000) / 1000);
      return m + "m" + (sec < 10 ? "0" : "") + sec + "s";
    }

    function cmdRenderDone(records) {
      var host = document.getElementById("cmd-done-list");
      if (!host) return;
      var sc = CMD_STATE.scope || { kind: "none" };
      var list = (Array.isArray(records) ? records : []).filter(function (x) {
        if (!x || x.state !== "done") return false;
        /* 第 134 轮（第七轮走查 P0-2）：「已完」只算真产出可用产物的 ——
           0/1 份的失败批次不再混进「已完成」列表（它们在任务卡的「没跑通」里）。 */
        var tv = (typeof window !== "undefined" && window.__bitbotTaskView) || null;
        if (tv && typeof tv.outcomeOf === "function" && tv.outcomeOf(x) !== "success") return false;
        /* 【批次 12】只显示**当前作用域**的已完任务。
           以前是全量（真数据上「已完 54」全挤在这个折叠区里）⇒ 又是跨群混排。 */
        if (sc.kind !== "room") return true;
        return String(x.room_id || "") === sc.id;
      });
      var cnt = document.getElementById("cmd-done-count");
      if (cnt) cnt.textContent = String(list.length);
      var fold = host.closest ? host.closest("details") : null;
      if (fold) {
        fold.hidden = !list.length;
        /* 已完少于 4 条就直接展开当「最近交付」看；多了先折叠，别把首屏撑长。 */
        fold.open = list.length > 0 && list.length <= 3;
      }
      if (!list.length) {
        host.innerHTML = '<div class="frame-box" data-i18n="cmdReviewEmpty">' + cmdEsc(cmdT("cmdReviewEmpty")) + "</div>";
        return;
      }
      list.sort(function (a, b) {
        return String(b.closed_at || b.updated_at || "").localeCompare(String(a.closed_at || a.updated_at || ""));
      });
      var html = "";
      for (var i = 0; i < list.length; i++) {
        var rec = list[i] || {};
        var when = String(rec.closed_at || rec.updated_at || "");
        /* 复盘三件套（批次 2）：整轮用时 / 返工次数 / 验收通过数 ——
           数据来自 Task 实体里那几份字段（唯一真源），没有就**不显示**，
           绝不编一个「0 次返工」出来。 */
        var sub = cmdEsc(when) +
          (rec.total ? " · " + cmdEsc(cmdT("cmdReturnedLine").replace("{r}", String(rec.returned || 0)).replace("{t}", String(rec.total))) : "") +
          (rec.partial ? " · " + cmdT("cmdPartial") : "");
        if (rec.duration_ms) {
          sub += " · " + cmdT("cmdDuration") + " " + cmdEsc(cmdFmtDur(rec.duration_ms));
        }
        if (Number(rec.rework_count || 0) > 0) {
          sub += " · " + cmdT("cmdRework") + " " + cmdEsc(String(rec.rework_count)) + " " + cmdT("cmdTimes");
        }
        var stg = Array.isArray(rec.stages) ? rec.stages : [];
        if (stg.length) {
          var passed = 0;
          for (var si = 0; si < stg.length; si++) if (stg[si] && stg[si].pass) passed++;
          sub += " · " + cmdT("cmdStagePass") + " " + cmdEsc(String(passed) + "/" + String(stg.length));
        }
        /* 每棒一行：谁做的、多久、过没过（不过的带原因）。
           数据来自实体里的 stages[] —— 看不到的那一段就**不画**，不编。 */
        var stageLine = "";
        if (stg.length) {
          var bits = [];
          for (var k = 0; k < stg.length; k++) {
            var x = stg[k] || {};
            var nm = String(x.name || x.bot_id || "").slice(0, 20);
            if (!nm) continue;
            var mark = x.pass === true ? "✓" : "✗";
            var dur = x.duration_ms ? " " + cmdFmtDur(x.duration_ms) : "";
            var why = x.pass === true ? "" : "（" + String(x.reason || "").slice(0, 60) + "）";
            bits.push(nm + " " + mark + dur + why);
          }
          if (bits.length) stageLine = '<div class="cmd-sub">' + cmdEsc(bits.join(" · ")) + "</div>";
        }
        html += '<div class="frame-box cmd-review-row">' +
          '<div class="cmd-line">' + cmdEsc(String(rec.title || rec.task || rec.id || "").slice(0, 120)) + "</div>" +
          '<div class="cmd-sub">' + sub + "</div>" + stageLine + "</div>";
      }
      host.innerHTML = html;
    }

    /** 桶的中文/英文标签(状态徽标用)。取不到就返回空串,不编。 */
    function cmdBucketLabel(bucket) {
      for (var i = 0; i < CMD_BUCKETS.length; i++) {
        if (CMD_BUCKETS[i].key === bucket) return cmdT(CMD_BUCKETS[i].i18n);
      }
      return "";
    }

    /**
     * 一张任务卡(P1 批 1 D-8..D-13)。
     * 数据仍然来自同一份聚合结果 —— **不新增数据源**。
     * 四个动作(插话/改向/刹停/换人)的属性与语义一个字没动(D-11/D-12);
     * 变的只是外壳:卡片根从 div.frame-box 变成 article.cmd-card,
     * 标题走类型阶 class(去掉行内 font-weight),多一个状态徽标。
     */
    /* 【批次 13】指挥动作的线性图标（和全局图标同一套语言：
       24 视窗、stroke 1.8、无填充）。 */
    var CMD_ICON_STEER =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9.9 9.9 0 0 1-3.9-.9L3 21l1.9-4.6A8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4z"/></svg>';
    var CMD_ICON_REPLAN =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';

    /** 【批次 15】能换给谁：当前群里的成员（去掉自己），显示名用统一标签。
     *  用户点「换人」却不知道该填什么名字 —— 这份名单就是答案。 */
    function cmdSwapCandidates(excludeId) {
      var ms = Array.isArray(CMD_STATE.members) ? CMD_STATE.members : [];
      var out = [];
      for (var i = 0; i < ms.length; i++) {
        var m = ms[i] || {};
        if (String(m.id || "") === String(excludeId || "")) continue;
        out.push(String(m.label || m.name || m.id || ""));
      }
      return out;
    }

    /** 任务卡的「谁」：用**带 id 的引用**查统一标签表。
     *  【批次 15】原来只 join 名字 ⇒ 两个同名 bot 会印成「助手、助手」，
     *  用户根本看不出是两个人。⇒ 现在按 id 查标签 ⇒ 「助手 · 销售、助手 · 支持」。 */
    function cmdTaskWho(t) {
      var labels = CMD_STATE.memberLabels || {};
      var refs = Array.isArray(t.member_refs) ? t.member_refs : [];
      if (refs.length) {
        var names = [];
        for (var i = 0; i < refs.length; i++) {
          var r = refs[i] || {};
          var id = String(r.id || "");
          var lb = id ? String(labels[id] || "") : "";
          names.push(lb || String(r.name || id));
        }
        return names.join("、");
      }
      var ms = Array.isArray(t.members) ? t.members : [];
      return ms.join("、");
    }

    function cmdCardHtml(task) {
      var t = task;
      var title = t.task_title || t.task || (t.steps[0] && t.steps[0].text) || t.room_title || "";
      var question = String((t.needs_you && t.needs_you.question) || "").trim();
      var titleIsQuestion = false;
      /* confirm 的 task_title 经常只是「A」「官方素材裁切」这种上一轮的短标签；
         卡片标题必须换成真正的问题，否则用户点开前根本不知道在问什么。 */
      if (t.bucket === "needs_you" && question) {
        var titleRaw = String(title || "").trim();
        if (titleRaw.length <= 18 || /^[A-Za-z0-9 _-]+$/.test(titleRaw)) {
          title = question;
          titleIsQuestion = true;
        }
      }
      var who = cmdTaskWho(t);
      /* 第 134 轮（第七轮走查 P0-2）：终态统一为 成功 / 没跑通（在跑 / 等你 由桶给）——
         口径只读 task_view 算好的 t.outcome，不再在本文件里另判一遍。 */
      var outcome = String(t.outcome || "");
      if (!outcome) {
        if (t.bucket === "closed") outcome = "failed";
        else if (t.bucket === "working") outcome = "running";
        else if (t.bucket === "needs_you") outcome = "waiting_for_you";
        else outcome = "queued";
      }
      var badgeText = outcome === "success"
        ? cmdT("cmdSuccessState")
        : (outcome === "failed" ? cmdT("cmdFailedState") : cmdBucketLabel(t.bucket));
      /* 【批次 11 修 bug】line 原来先看 t.needs_you，没有就无条件写「在跑」。
         但 bucket=needs_you 有**两条来源**：state=waiting（显式等用户）或 needs_you 非空。
         前一种 needs_you 是 null ⇒ 卡片顶上贴着「需要你拍板」，下面却写着「在跑」——
         自相矛盾，用户会以为这活儿还轮不到自己 ⇒ **按 bucket 判**，不再按字段猜。 */
      var line = "";
      var showLine = true;
      if (t.bucket === "needs_you") {
        if (question && !titleIsQuestion) {
          line = cmdT("cmdNeedsYou") + "：" + question;
        } else {
          /* 顶上已经有「需要你拍板」的状态徽标了 ⇒ 这里再写一遍就是重复。
             没有具体问题时**不写这一行**（留着空白更糟）。 */
          line = "";
          showLine = false;
        }
      } else if (t.bucket === "closed") {
        if (outcome === "success") {
          line = cmdT("cmdReturnedLine").replace("{r}", String(t.returned || 0)).replace("{t}", String(t.total || 0));
        } else {
          /* 失败单列：一句话原因（谁 + 卡在哪），不再只写「已交回 0/1」。 */
          var why = String(t.outcome_reason || "").trim();
          line = why || cmdT("cmdReturnedLine").replace("{r}", String(t.returned || 0)).replace("{t}", String(t.total || 0));
        }
      } else if (t.bucket === "waiting") {
        /* 状态徽标已经在标题行写着「等待」⇒ 卡片里再写一遍就是同一句话说两次，
           卡片白长一行、一屏少放半件事。状态只由徽标承担。 */
        line = "";
        showLine = false;
      } else {
        line = "";
        showLine = false;
      }
      /* 批次 11：卡片重排 —— 标题一行，meta 一行（状态 · 群 · 成员），
         下面才是「要你拍板的问题 / 进度」。
         以前标题、状态标签、成员、群名各占一行 ⇒ 一张卡五行才说完事，
         一屏放不下几件 ⇒ 跟整个界面的密度对不上。 */
      var when = "";
      try {
        var at = Date.parse(t.at || "");
        if (isFinite(at)) when = mcRelTime(new Date(at).toISOString());
      } catch (e) { when = ""; }
      return '<article class="cmd-card" data-cmd-task="' + cmdEsc(t.task_sig || t.at) +
        '" data-bucket="' + cmdEsc(t.bucket || "") +
        '" data-outcome="' + cmdEsc(outcome) +
        '" data-task-sig="' + cmdEsc(t.task_sig || "") + '">' +
        '<div class="cmd-card-head">' +
        '<h4 class="cmd-card-title">' + cmdEsc(String(title).slice(0, 120)) + "</h4>" +
        '<span class="cmd-state" data-cmd-state="' + cmdEsc(t.bucket || "") + '">' +
        cmdEsc(badgeText) + "</span>" +
        /* 「打开群」放在标题行右端：跟状态徽标并排 ⇒ 不占额外行高，
           也不会把 meta 行挤到换行（meta 行本来要放群 · 成员 · 时间）。 */
        /* 等待卡已经有「回答并继续」这条主路径 ⇒ 不再并排一个「去回答」：
           同一张卡两个入口，用户还得先猜哪个是「答」。 */
        (t.bucket === "needs_you"
          ? ""
          : '<button type="button" class="bb-btn bb-btn-sm cmd-card-open" data-cmd-open-room="' + cmdEsc(t.room_id) +
            '" data-i18n="cmdOpenRoom">' + cmdEsc(cmdT("cmdOpenRoom")) + "</button>") +
        "</div>" +
        '<div class="cmd-card-meta">' +
        '<span class="cmd-card-room">' + cmdEsc(t.room_exists === false ? cmdT("cmdHistoryRoom") : (t.room_title || (t.room_id && !/^room-/.test(String(t.room_id)) ? t.room_id : cmdT("cmdUnnamedRoom")))) + "</span>" +
        '<span class="cmd-card-who">' + cmdEsc(who ? who : cmdT("cmdMembers")) + "</span>" +
        (t.archived ? ' <span class="cmd-tag" data-i18n="cmdArchived">' + cmdEsc(cmdT("cmdArchived")) + "</span>" : "") +
        (when ? '<span class="cmd-card-when">' + cmdEsc(when) + "</span>" : "") +
        "</div>" +
        (showLine ? '<div class="cmd-line">' + cmdEsc(line) + "</div>" : "") +
        // 批 1 让成员真并行 ⇒ 用户必须看得见**谁干了什么**,
        // 否则并行只会变成"一堆 bot 同时动但说不清"。
        cmdRenderSteps(t.steps, t.task_sig, t.room_id) +
        // 指挥区:一句输入,两个动作 —— 插话(下一棒看见) / 改向(立刻重跑)。
        //
        // 【口径(2026-11-22)】**按钮只在点了能成的时候才渲染**。
        // 这不是新规矩,是把「刹停」的先例补齐到插话/改向上:
        //   · 刹停早就这么做了 —— `t.bucket === "working" && t.task_sig` 才给按钮
        //     (下面那段),理由写在注释里:「没有在跑的,按下去只会得到一句 no_running_task」。
        //   · 服务端同一把尺:can.steer / can.replan = !!task_sig
        //     (scripts/prove_task_view_http.mjs TV-15);没有 sig 时命令接口回 task_sig_required。
        //   · 而输入框只被插话/改向用(它取的是 [data-cmd-steer]/[data-cmd-replan] 上的 sig),
        //     所以没有 sig 时,连输入框一起不渲染 —— 留一个填了也发不出去的口子更糟。
        // ⇒ 桌面与服务端从此是同一把尺,不再出现「按钮在、点了必失败」。
        (t.task_sig && t.bucket === "needs_you"
          ? /* 「等你拍板」的卡：输入框右边给**一个写明白的按钮**。
               以前只有两个图标（插话 / 改向）⇒ 用户不知道「答一句」该按哪个，
               答完数字也不动（R-12 状态没写回）⇒ 看起来像这一步没意义。
               ⇒ 一张等待卡只留一条主路径：写答复 → 回答并继续（立刻重跑同一件事）。 */
            '<div class="cmd-command cmd-command-answer">' +
              '<input class="cmd-input" type="text" data-i18n-placeholder="cmdAnswerPlaceholder" placeholder="' +
                cmdEsc(cmdT("cmdAnswerPlaceholder")) + '">' +
              '<button type="button" class="bb-btn bb-btn-sm bb-btn-primary cmd-answer-btn" data-cmd-replan="' + cmdEsc(t.task_sig) +
                '" data-cmd-room="' + cmdEsc(t.room_id) + '" data-i18n="cmdAnswerSend">' + cmdEsc(cmdT("cmdAnswerSend")) + "</button>" +
              '<span class="cmd-note" data-i18n="cmdAnswerHint">' + cmdEsc(cmdT("cmdAnswerHint")) + "</span>" +
            "</div>"
          : "") +
        (t.task_sig && t.bucket !== "needs_you"
          ? '<div class="cmd-command">' +
              '<input class="cmd-input" type="text" data-i18n-placeholder="cmdCmdPlaceholder" placeholder="' +
                cmdEsc(cmdT("cmdCmdPlaceholder")) + '">' +
              /* 【批次 13】动作按钮改成**框内图标**（参考图那个输入区：
                 左边输入、右边图标动作）。
                 文字不能删 —— 无障碍与 copy contract 都要它 ⇒
                 可见文字换成 SVG，可见性靠 sr-only 保留在 DOM 里。 */
              '<button type="button" class="bb-btn bb-btn-sm cmd-act" data-cmd-steer="' + cmdEsc(t.task_sig) +
                '" data-cmd-room="' + cmdEsc(t.room_id) + '" data-i18n-title="cmdSteer" data-i18n-aria="cmdSteer" ' +
                'aria-label="' + cmdEsc(cmdT("cmdSteer")) + '">' + CMD_ICON_STEER +
                '<span class="cmd-sr" data-i18n="cmdSteer">' + cmdEsc(cmdT("cmdSteer")) + "</span></button>" +
              '<button type="button" class="bb-btn bb-btn-sm cmd-act" data-cmd-replan="' + cmdEsc(t.task_sig) +
                '" data-cmd-room="' + cmdEsc(t.room_id) + '" data-i18n-title="cmdReplan" data-i18n-aria="cmdReplan" ' +
                'aria-label="' + cmdEsc(cmdT("cmdReplan")) + '">' + CMD_ICON_REPLAN +
                '<span class="cmd-sr" data-i18n="cmdReplan">' + cmdEsc(cmdT("cmdReplan")) + "</span></button>" +
              // 插话的诚实边界常驻小字(product_surface.js:2756 scope:"next_hop"):
              // 下一棒看得见,**当前这一轮看不见** —— 不许让用户以为插话能打断这一轮。
              '<span class="cmd-note cmd-steer-hint" data-i18n="cmdSteerScopeHint">' + cmdEsc(cmdT("cmdSteerScopeHint")) + "</span>" +
            "</div>"
          : "") +
        /* 「刹停」只在**真在跑**且有 task_sig 时才给 —— 没有在跑的,
           按下去只会得到一句 "no_running_task",不如不给。
           （「打开群」已并进 meta 行 ⇒ 这里没有其它按钮时不留空行。） */
        (t.bucket === "working" && t.task_sig
          ? '<div class="cmd-actions">' +
            '<button type="button" class="bb-btn bb-btn-sm bb-btn-danger-soft" data-cmd-cancel="' +
                        cmdEsc(t.task_sig) + '" data-cmd-room="' + cmdEsc(t.room_id) + '" data-i18n="cmdCancel">' + cmdEsc(cmdT("cmdCancel")) + "</button>" +
            "</div>"
          : "") +
        "</article>";
    }

    /**
     * tab 标签的 data-i18n 属性 —— **写字面量,不拼**。
     * copy contract CC-05 扫的是源码里 data-i18n 属性的取值;拼出来的键名它看不见
     * ⇒ 拼 = 哪天漏了词条也不会有人发现(界面直接显示键名)。
     */
    /* 第 134 轮（第七轮走查 P0-2）：终态统计只认 task_view 这一把尺子。
       顶部口径、任务行、群胶囊三处都走它（或同一份 outcome 字段），不再各算各的。 */
    function cmdOutcomeStats(tasks) {
      var tv = (typeof window !== "undefined" && window.__bitbotTaskView) || null;
      if (tv && typeof tv.outcomeStats === "function") return tv.outcomeStats(tasks || []);
      var out = { total: 0, success: 0, failed: 0, running: 0, waiting_for_you: 0, queued: 0 };
      var list = tasks || [];
      out.total = list.length;
      for (var i = 0; i < list.length; i++) {
        var t = list[i] || {};
        var o = String(t.outcome || "");
        if (!o) {
          if (t.bucket === "closed") o = "failed";
          else if (t.bucket === "working") o = "running";
          else if (t.bucket === "needs_you") o = "waiting_for_you";
          else o = "queued";
        }
        if (Object.prototype.hasOwnProperty.call(out, o)) out[o] += 1;
      }
      return out;
    }

    function cmdTabAttr(bucket) {
      if (bucket === "needs_you") return 'data-i18n="cmdNeedsYou"';
      if (bucket === "working") return 'data-i18n="cmdWorking"';
      if (bucket === "waiting") return 'data-i18n="cmdWaiting"';
      if (bucket === "closed") return 'data-i18n="cmdClosed"';
      return "";
    }

    /**
     * 四个状态桶 → **可点的 tab**(P1 批 1 D-2)。
     * 以前这里只画四个数字,用户点不动、数字与列表之间没有映射;
     * 现在每个桶一个 button,点一下就只看那个桶的卡。
     */
    function cmdRenderBuckets() {
      var host = document.getElementById("cmd-buckets");
      if (!host) return;
      var html = "";
      for (var i = 0; i < CMD_BUCKETS.length; i++) {
        var b = CMD_BUCKETS[i];
        var n = 0;
        for (var j = 0; j < CMD_STATE.tasks.length; j++) {
          if (CMD_STATE.tasks[j].bucket === b.key) n += 1;
        }
        var on = CMD_STATE.tab === b.key;
        html += '<button type="button" class="cmd-tab' + (on ? " cmd-tab-on" : "") + '" data-cmd-tab="' +
          b.key + '" role="tab" aria-selected="' + (on ? "true" : "false") + '">' +
          // 标签文本渲染时取词(cmdT),同时挂 data-i18n ⇒ 换语言时扫描也覆盖得到。
          '<span class="cmd-tab-label" ' + cmdTabAttr(b.key) + '>' + cmdEsc(cmdT(b.i18n)) + "</span>" +
          '<span class="cmd-tab-count">' + n + "</span></button>";
      }
      host.innerHTML = html;
    }

    /**
     * 按桶分栏的列表(P1 批 1 D-4):每个桶一个 section,
     * 只有 tab 选中的那个可见(其余 hidden,但**仍在 DOM 里** ——
     * 门禁读 #cmd-detail 的 textContent,读的是真实内容而不是"当前这一屏")。
     */
    function cmdRenderList() {
      var host = document.getElementById("cmd-detail");
      if (!host) return;
      /* 【批次 12】整会话空态：这个团队**一件任务都没有**。
         分桶空态是「这个桶没东西」，整会话空态是「这个团队还没开工」——
         两件事对用户意义不同 ⇒ 分开说。
         （CP-5 门禁钉的就是整会话空态的那句「还没有任务」。） */
      var scopeEmpty = document.getElementById("cmd-scope-empty");
      if (scopeEmpty) {
        var noTasks = !CMD_STATE.tasks.length;
        scopeEmpty.hidden = !noTasks;
      }
      var workCount = document.getElementById("cmd-work-count");
      if (workCount) workCount.textContent = cmdTp("cmdTaskCount", { n: String(CMD_STATE.tasks.length) });
      var workSec = document.querySelector("#command-panel .cmd-work");
      if (workSec) {
        workSec.setAttribute("data-tab", String(CMD_STATE.tab || "working"));
        var needOnly = 0;
        for (var wn = 0; wn < CMD_STATE.tasks.length; wn++) {
          if (CMD_STATE.tasks[wn] && CMD_STATE.tasks[wn].bucket === "needs_you") needOnly += 1;
        }
        workSec.setAttribute("data-needs", String(needOnly));
      }
      /* 一个任务都没有时，`#cmd-detail` 里那条「还没有任务」和上面的整会话空态
         是同一句话的两份渲染，屏幕上看像重复报错。把它们合成一条：有 note 时
         仍保留 detail（note 本身有信息），纯空态只留 #cmd-scope-empty。
         DOM 不删，门禁读 textContent 仍读得到。 */
      var noTasksDetail = !CMD_STATE.tasks.length && !CMD_STATE.note;
      host.hidden = Boolean(noTasksDetail);
      // 提示**不替换**列表 —— 以前 note 一有值就整个 return,
      // 用户看到的是"我的任务全没了",只留一句报错。列表必须在。
      var html = "";
      if (CMD_STATE.note) {
        html += '<div class="frame-box cmd-note-box">' + cmdEsc(CMD_STATE.note) + "</div>";
      }
      if (!CMD_STATE.tasks.length) {
        host.innerHTML = html + '<div class="frame-box" data-i18n="cmdEmpty">' + cmdEsc(cmdT("cmdEmpty")) + "</div>";
        return;
      }
      var byBucket = {};
      for (var i = 0; i < CMD_BUCKETS.length; i++) byBucket[CMD_BUCKETS[i].key] = [];
      for (var j = 0; j < CMD_STATE.tasks.length; j++) {
        var task = CMD_STATE.tasks[j];
        var key = task.bucket || "waiting";
        if (!byBucket[key]) byBucket[key] = [];
        byBucket[key].push(task);
      }
      for (var k = 0; k < CMD_BUCKETS.length; k++) {
        var b = CMD_BUCKETS[k];
        var list = byBucket[b.key] || [];
        var on = b.key === CMD_STATE.tab;
        /* 【撤回】批次 11 曾经把 needs_you 桶分区藏掉（说"一级区已经渲染过了"）——
           那**破坏了桶 tab 的语义**：点「需要你拍板」时对应分区必须亮着
           （像素门 TA-06 就是钉这一条）。一级区和桶分区**都留着**，
           同一张卡出现两处是已知残留（TA-16 如实记着，不假装它是设计）。 */
        html += '<section class="cmd-section" data-bucket="' + b.key + '"' + (on ? "" : " hidden") + ">" +
          '<h4 class="cmd-sec-title">' + cmdEsc(cmdT(b.sec)) + "</h4>" +
          '<div class="cmd-list">';
        if (!list.length) {
          /* 空态**按桶说人话**：「没有在跑的任务」≠「你没有任务」。
             以前所有空桶都写同一句「还没有任务」⇒ 在「在跑」桶看到这句，
             用户会以为整个团队没干活（其实有 18 件在等他拍板）。 */
          /* data-i18n 必须写**字面量**（copy contract CC-05 扫源码里的字面量，
             拼出来的键名它看不见 ⇒ 哪天漏了词条也没人发现）。
             ⇒ 四个桶各写各的字面量，不拼。 */
          if (b.key === "working") {
            html += '<div class="frame-box cmd-empty" data-i18n="cmdEmptyWorking">' + cmdEsc(cmdT("cmdEmptyWorking")) + "</div>";
          } else if (b.key === "waiting") {
            html += '<div class="frame-box cmd-empty" data-i18n="cmdEmptyWaiting">' + cmdEsc(cmdT("cmdEmptyWaiting")) + "</div>";
          } else if (b.key === "needs_you") {
            html += '<div class="frame-box cmd-empty" data-i18n="cmdEmptyNeedsYou">' + cmdEsc(cmdT("cmdEmptyNeedsYou")) + "</div>";
          } else {
            html += '<div class="frame-box cmd-empty" data-i18n="cmdEmptyClosed">' + cmdEsc(cmdT("cmdEmptyClosed")) + "</div>";
          }
        } else {
          for (var m = 0; m < list.length; m++) html += cmdCardHtml(list[m]);
        }
        html += "</div></section>";
      }
      host.innerHTML = html;
    }

    /**
     * 一级信息(P1 批 1 D-3):**要你拍板**的那件事。
     * 面板打开后的第一屏就是它;没有待办时整块隐藏(不占屏),
     * 首屏直接是四个 tab。最多 3 条 + 「还有 N 件」。
     */
    function cmdRenderActive() {
      var sec = document.getElementById("cmd-active");
      var list = document.getElementById("cmd-active-list");
      if (!sec || !list) return;
      var more = document.getElementById("cmd-active-more");
      var ctx = document.getElementById("cmd-active-context");
      var needs = [];
      var answered = 0;
      for (var i = 0; i < CMD_STATE.tasks.length; i++) {
        if (CMD_STATE.tasks[i].bucket === "needs_you") needs.push(CMD_STATE.tasks[i]);
        if (CMD_STATE.tasks[i].user_answered_at) answered += 1;
      }
      if (ctx) {
        ctx.hidden = !needs.length;
        ctx.textContent = needs.length
          ? ((answered ? cmdTp("cmdAnsweredBefore", { n: String(answered) }) + " " : "") + cmdT("cmdAfterAnswer"))
          : "";
      }
      var activeCount = document.getElementById("cmd-active-count");
      if (activeCount) activeCount.textContent = needs.length ? String(needs.length) : "";
      var standby = document.getElementById("cmd-standby");
      if (standby) {
        standby.hidden = needs.length > 0;
        standby.textContent = needs.length ? "" : cmdT("cmdNoPending");
      }
      if (!needs.length) {
        sec.hidden = true;
        list.innerHTML = "";
        if (more) { more.hidden = true; more.textContent = ""; }
        return;
      }
      sec.hidden = false;
      /* 批次 11：「还有 N 件」以前是**纯文本** ⇒ 用户只能看到前 3 条，
         要看全量得去按桶分栏那边找（还要先选中对应的桶）。
         ⇒ 现在它是一个按钮：点了就在这儿展开全量。
         （不新增数据源 —— 还是同一份 CMD_STATE.tasks，只是多渲染几张卡。） */
      var expanded = !!CMD_STATE.activeExpanded;
      /* 首屏只放**一件**：指挥台不是任务列表，它要回答「现在到底卡在哪」。
         其余收进「还有 N 件」，点开才铺全量。 */
      var shown = (!expanded && needs.length > 1) ? needs.slice(0, 1) : needs;
      var html = "";
      for (var j = 0; j < shown.length; j++) html += cmdCardHtml(shown[j]);
      list.innerHTML = html;
      if (more) {
        var rest = needs.length - shown.length;
        if (rest > 0) {
          more.hidden = false;
          more.innerHTML = '<button type="button" class="cmd-link-btn" data-cmd-expand="1" data-i18n="cmdMoreCount">' +
            cmdEsc(cmdTp("cmdMoreCount", { n: String(rest) })) + "</button>";
        } else if (expanded && needs.length > 3) {
          /* 展开后变成「收起」—— 否则点开就回不去。 */
          more.hidden = false;
          more.innerHTML = '<button type="button" class="cmd-link-btn" data-cmd-collapse="1" data-i18n="cmdCollapse">' +
            cmdEsc(cmdT("cmdCollapse")) + "</button>";
        } else {
          more.hidden = true;
          more.textContent = "";
        }
      }
    }

    /** 默认桶：优先落在**真的有内容**的那一桶。
        「要你拍板」已经在首屏红卡里单独展示，不拿桶再重复一遍；
        在跑为空时自动落到等待/已完，避免打开指挥台只看到一张空表。 */
    function cmdPickDefaultTab() {
      if (CMD_STATE.tabTouched) return;
      var n = { needs_you: 0, working: 0, waiting: 0, closed: 0 };
      for (var i = 0; i < CMD_STATE.tasks.length; i++) {
        var b = String((CMD_STATE.tasks[i] && CMD_STATE.tasks[i].bucket) || "waiting");
        if (Object.prototype.hasOwnProperty.call(n, b)) n[b] += 1;
      }
      CMD_STATE.tab = n.working ? "working" : n.waiting ? "waiting" : n.closed ? "closed" : n.needs_you ? "needs_you" : "working";
    }

    function cmdRender() {
      cmdPickDefaultTab();
      /* 【批次 12】渲染顺序改了：
           跨群提醒 → 团队成员（人）→ 桶 tab → 一级「要你拍板」→ 按桶分栏 →
           「已完成」折叠 → 「值班」折叠。
         为什么成员排在任务前面：指挥台的**用途**是「看清这个团队谁在干什么、
         哪些卡在等我，然后指挥他们」⇒ 人是主语，任务是宾语。
         以前只有任务没有成员 ⇒ 用户根本不知道该指挥谁。 */
      cmdRenderScopeTitle();
      cmdRenderOtherRooms();
      cmdRenderMembers();
      cmdRenderSettled();
      cmdRenderBuckets();
      cmdRenderActive();
      cmdRenderList();
      cmdRenderDone(CMD_STATE.records || []);
      cmdRenderDuty(CMD_STATE.duty || {});
      cmdRenderOverview();
      cmdMarkScopeMarker();
      /* 侧栏三张卡（成员 / 自动化 / 刚答过）都空时，右栏那 300px 会留一整条白：
         网格照样按两栏切，主列被挤窄、右边空着。给网格一个 is-solo，
         CSS 直接收成单栏并让主列吃满。 */
      try {
        var grid = document.querySelector("#command-panel .cmd-grid");
        var side = document.querySelector("#command-panel .cmd-side-col");
        if (grid && side) {
          var any = false;
          for (var si = 0; si < side.children.length; si++) {
            var ch = side.children[si];
            if (ch.hidden) continue;
            if (getComputedStyle(ch).display === "none") continue;
            any = true;
            break;
          }
          grid.classList.toggle("is-solo", !any);
        }
      } catch (_) { /* 布局兜底，失败不影响数据 */ }
    }

    /** 顶部总览：这是谁的团队 / 四张可点的状态卡。
        原来首屏直接铺成员列表和一段空提醒，用户要读完整页才知道重点；
        现在先给「待你拍板 / 进行中 / 定时任务 / 团队」四个入口，再往下推进任务。 */
    function cmdRenderOverview() {
      var host = document.getElementById("cmd-overview");
      if (!host) return;
      var sc = CMD_STATE.scope || { kind: "none" };
      var tasks = CMD_STATE.tasks || [];
      /* 第 134 轮（第七轮走查 P0-2）：顶部口径只读 task_view 的终态统计：
         成功 = 真交回可用产物；没跑通单列；待你 = needs_you。 */
      var oc = cmdOutcomeStats(tasks);
      var memberCount = (CMD_STATE.members || []).length;
      /* 第 120 轮（走查 W-07）：全局概览时 CMD_STATE.members 恒为空（成员只按当前群算），
         顶部就出现「全部团队 0 位成员」，旁边侧栏却写着团队成员 5 —— 两个数打架。
         全局时改成数「所有群里出现过的成员并集」，口径与侧栏一致。 */
      if (sc.kind !== "room") {
        try {
          var seenMem = {};
          var allRooms = CMD_STATE.rooms || [];
          for (var mr = 0; mr < allRooms.length; mr++) {
            var mids = Array.isArray(allRooms[mr] && allRooms[mr].members) ? allRooms[mr].members : [];
            for (var mj = 0; mj < mids.length; mj++) {
              var midKey = String(mids[mj] || "");
              if (midKey) seenMem[midKey] = 1;
            }
          }
          var unionN = Object.keys(seenMem).length;
          if (unionN) memberCount = unionN;
        } catch (_) { /* 数不出并集就沿用原值 */ }
      }
      /* 总览卡是**当前团队**的状态：自动化数也必须按当前团队算。
         侧栏定时任务卡仍列全部团队，并单独写「当前团队 x / 全部 y」，
         否则会出现「当前团队 0 条，指标却写 1」的错位。 */
      var dutyCount = Number(
        (sc.kind === "room" ? CMD_STATE.dutyScopeCount : CMD_STATE.dutyTotal) || 0
      );
      var title = sc.kind === "room" ? String(sc.title || sc.id || "") : cmdT("cmdAllTeams");
      var kicker = sc.kind === "room" ? cmdT("cmdOverviewRoom") : cmdT("cmdTitle");
      var summary;
      if (sc.kind === "room") {
        summary = cmdTp("cmdScope", {
          r: String(memberCount), t: String(tasks.length),
          a: String(oc.success), f: String(oc.failed), n: String(oc.waiting_for_you),
        });
      } else {
        /* 第 120 轮（走查 W-07）：全局概览说「几个群」，不说「0 位成员」。 */
        var seenSumRoom = {};
        var sumRoomN = 0;
        for (var sr = 0; sr < tasks.length; sr++) {
          var srid = String((tasks[sr] && tasks[sr].room_id) || "");
          if (srid && !seenSumRoom[srid]) { seenSumRoom[srid] = 1; sumRoomN += 1; }
        }
        summary = cmdTp("cmdScopeAll", {
          r: String(sumRoomN), t: String(tasks.length),
          a: String(oc.success), f: String(oc.failed), n: String(oc.waiting_for_you),
        });
        /* 顺带补一句成员并集，别让指标卡写着 5、副标题里完全没提。 */
        if (memberCount) summary = cmdTp("cmdScopeAllWithMembers", { g: String(sumRoomN), r: String(memberCount), t: String(tasks.length), a: String(oc.success), f: String(oc.failed), n: String(oc.waiting_for_you) });
      }
      /* 顶栏副标题和总览卡必须说同一个团队、同一组数字。
         左边的群可以切 team，顶部若还写实际聊天群，就会出现「顶栏一个群、
         卡片另一个群」的分裂。 */
      try {
        var topSub = document.getElementById("v16-sub");
        if (topSub && document.body.classList.contains("cmd-view")) topSub.textContent = summary;
      } catch (_) { /* 顶栏不在就算了 */ }
      function metric(key, label, n, tone, jump) {
        var on = !jump && CMD_STATE.tab === key;
        /* 0 不染红/蓝：空指标是「没有」，不是「报警」。 */
        var zero = Number(n) === 0;
        return '<button type="button" class="cmd-ov-metric' + (on ? " is-on" : "") + (zero ? " is-zero" : "") +
          '" data-tone="' + tone + '" ' +
          (jump ? 'data-cmd-jump="' + jump + '"' : 'data-cmd-tab="' + key + '"') +
          ' aria-label="' + cmdEsc(label) + '：' + n + '"' +
          ' aria-pressed="' + (on ? "true" : "false") + '">' +
          '<span class="cmd-ov-label">' + cmdEsc(label) + '</span>' +
          '<strong class="cmd-ov-value">' + n + '</strong></button>';
      }
      /* 团队是谁：一排重叠头像比「6 位成员」四个字更快认人。
         取前 8 个，多的折成「+N」；颜色沿用侧栏同一套 avatarColorFor。 */
      var avaHtml = "";
      try {
        var mems = CMD_STATE.members || [];
        if (mems.length) {
          avaHtml = '<div class="cmd-ov-avatars" aria-hidden="true">';
          for (var ai = 0; ai < Math.min(mems.length, 8); ai++) {
            var nm = String((mems[ai] && (mems[ai].label || mems[ai].name)) || "?");
            var col = "";
            try {
              if (typeof window.avatarColorFor === "function") col = window.avatarColorFor(mems[ai].id || nm);
            } catch (_) { col = ""; }
            avaHtml += '<span class="cmd-ov-av"' + (col ? ' style="--av:' + cmdEsc(col) + '"' : "") +
              ' title="' + cmdEsc(nm) + '">' + cmdEsc(nm.slice(0, 1)) + "</span>";
          }
          if (mems.length > 8) avaHtml += '<span class="cmd-ov-av cmd-ov-av-more">+' + (mems.length - 8) + "</span>";
          avaHtml += "</div>";
        }
      } catch (_) { avaHtml = ""; }
      var html = '<div class="cmd-ov-head">' +
        '<div class="cmd-ov-id"><div class="cmd-ov-kicker">' + cmdEsc(kicker) + '</div>' +
        '<div class="cmd-ov-title">' + cmdEsc(title) + '</div>' +
        '<div class="cmd-ov-sub">' + cmdEsc(summary) + '</div>' + avaHtml + '</div>' +
        '<div class="cmd-ov-actions">' +
        '<button type="button" class="cmd-ov-icon" data-cmd-refresh aria-label="' + cmdEsc(cmdT("cmdRefresh")) + '" title="' + cmdEsc(cmdT("cmdRefresh")) + '">↻</button>' +
        (sc.kind === "room" ? '<button type="button" class="cmd-ov-ghost" data-cmd-open-room-info data-i18n="roomInfo">' + cmdEsc(cmdT("roomInfo")) + '</button>' : '') +
        '<button type="button" class="cmd-ov-chat" data-cmd-goto-chat data-i18n="cmdGoChat">' + cmdEsc(cmdT("cmdGoChat")) + '</button>' +
        '</div></div>' +
        '<div class="cmd-ov-metrics">' +
        /* 第 113 轮（走查 R-6）：任务桶计数只由下面一排 tab 报一次，
           总览卡不再重复「需要你拍板 / 在跑」，只留定时任务与成员两个入口。 */
        metric("duty", cmdT("cmdDuty"), dutyCount, "muted", "duty") +
        metric("members", cmdT("cmdMembers"), memberCount, "muted", "members") +
        '</div>';
      host.innerHTML = html;
    }

    /** 顶栏标题：**谁的指挥台**（批次 12）。 */
    function cmdRenderScopeTitle() {
      try {
        var titleEl = document.getElementById("cmd-top-title");
        if (!titleEl) return;
        var sc = CMD_STATE.scope || { kind: "none" };
        if (sc.kind === "none") {
          titleEl.textContent = cmdT("cmdTitle");
          return;
        }
        titleEl.textContent = cmdTp("cmdTitleOf", { r: String(sc.title || sc.id) });
      } catch (e) { /* 标题拿不到就不改 */ }
    }

    /** 跨群提醒条（批次 12）：别的群有要你拍板的事 ⇒ 顶上一条细条。
        只提醒，不做第二套仪表盘 ⇒ 点了直接切到那个群。 */
    function cmdRenderOtherRooms() {
      var host = document.getElementById("cmd-other-rooms");
      if (!host) return;
      var others = CMD_STATE.otherRooms || [];
      if (!others.length) { host.hidden = true; host.innerHTML = ""; return; }
      var total = 0;
      for (var i = 0; i < others.length; i++) total += Number(others[i].n || 0);

      /* 【批次 12 修】以前这一条把**所有**别的群一个不漏地列出来（真数据上就是 10 个）⇒
         一条提醒吃掉半屏，把成员区和任务区全挤下去。
         而且很多列出来的是 room-xxx 这种**已删群的历史残留**（任务还在、群没了）⇒
         根本没有群名可显示。
         ⇒ 现在：默认只说**总数**（「另有 N 件事在别的群等你拍板」），
           展开后最多列 3 个；群名取不到就写「未命名群」，不把内部 id 甩给用户。 */
      var expanded = !!CMD_STATE.otherExpanded;
      var html = '<div class="cmd-other-row">';
      html += '<span class="cmd-other-text">' + cmdEsc(cmdTp("cmdOtherRooms", { n: String(total) })) + "</span>";
      var shown = expanded ? others.slice(0, 3) : [];
      for (var j = 0; j < shown.length; j++) {
        var nm = String(shown[j].title || "").trim();
        if (!nm || nm === shown[j].id) nm = cmdT("cmdUnnamedRoom");
        html += '<button type="button" class="cmd-other-chip" data-cmd-goto-room="' + cmdEsc(shown[j].id) + '" ' +
          'data-i18n-title="cmdGoToRoom">' + cmdEsc(nm) + " · " + Number(shown[j].n || 0) + "</button>";
      }
      /* 收起态别写「+ 1」：上面已经说「另有 1 件」，再 +1 像是第二遍计数。
         只有展开后确实被截断（最多列 3 个群）才提示还剩几个群。 */
      if (shown.length && others.length > shown.length) {
        html += '<span class="cmd-other-more">+ ' + (others.length - shown.length) + "</span>";
      }
      /* data-i18n 必须写**字面量**（copy contract CC-05 扫源码里的字面量，
         拼出来的键名它看不见 ⇒ 哪天漏了词条也没人发现）。
         ⇒ 展开/收起两个分支各写各的字面量。 */
      html += expanded
        ? '<button type="button" class="cmd-link-btn" data-cmd-toggle-other="1" data-i18n="cmdCollapse">' + cmdEsc(cmdT("cmdCollapse")) + "</button>"
        : '<button type="button" class="cmd-link-btn" data-cmd-toggle-other="1" data-i18n="cmdExpand">' + cmdEsc(cmdT("cmdExpand")) + "</button>";
      html += "</div>";
      host.innerHTML = html;
      host.hidden = false;
    }

    /** 成员区：这个团队的**人**（批次 12）。
        每人：名字 + 职责 + 当前状态（在跑 / 等你拍板 / 空闲）。 */
    function cmdRenderMembers() {
      var sec = document.getElementById("cmd-members");
      var list = document.getElementById("cmd-members-list");
      var count = document.getElementById("cmd-members-count");
      if (!sec || !list) return;
      var ms = CMD_STATE.members || [];
      if (!ms.length) {
        sec.hidden = true;
        list.innerHTML = "";
        if (count) count.textContent = "";
        return;
      }
      sec.hidden = false;
      if (count) count.textContent = String(ms.length);
      var html = "";
      for (var i = 0; i < ms.length; i++) {
        var m = ms[i];
        var st = m.status || "idle";
        html += '<div class="cmd-member" data-cmd-member="' + cmdEsc(m.id) + '" data-cmd-member-status="' + cmdEsc(st) + '" data-order="' + cmdEsc(String(m.order || "")) + '">';
        if (m.order) html += '<span class="cmd-member-step" aria-hidden="true">' + cmdEsc(String(m.order)) + "</span>";
        var mavCol = "";
        try { if (typeof window.avatarColorFor === "function") mavCol = window.avatarColorFor(m.id || m.name || "?"); } catch (_) { mavCol = ""; }
        html += '<span class="cmd-member-av"' + (mavCol ? ' style="--av:' + cmdEsc(mavCol) + '"' : "") + ' aria-hidden="true">' + cmdEsc(String(m.name || "?").slice(0, 1)) + "</span>";
        html += '<span class="cmd-member-main">';
        /* 【批次 15】显示名用统一标签（同名 ⇒ 带消歧后缀），不是裸名字。 */
        html += '<span class="cmd-member-name">' + cmdEsc(m.label || m.name) + "</span>";
        /* 岗位和名字一样时（这批 Bot 就是「情报侦察员」这种名字），
           两行重复同一个词等于白占一行 —— 只在真有区别时显示岗位。 */
        var mjob = String(m.job || "").trim();
        var mname = String(m.label || m.name || "").trim();
        if (mjob && mjob !== mname) html += '<span class="cmd-member-job">' + cmdEsc(mjob) + "</span>";
        html += "</span>";
        html += '<span class="cmd-member-state" data-cmd-state="' + cmdEsc(st) + '">' +
          cmdEsc(cmdT(st === "working" ? "cmdMemberWorking" : st === "needs_you" ? "cmdMemberNeedsYou" : "cmdMemberIdle")) +
          "</span>";
        html += "</div>";
      }
      list.innerHTML = html;
    }


    /** 刚答过：只读 CMD_STATE 里已被 cmdSettleAnsweredNeeds 标记的条目，
        不额外请求后端。显示「时间 · 问的是哪件事 · 用户答了什么」。 */
    function cmdRenderSettled() {
      var sec = document.getElementById("cmd-settled");
      var list = document.getElementById("cmd-settled-list");
      var count = document.getElementById("cmd-settled-count");
      if (!sec || !list) return;
      var tasks = CMD_STATE.tasks || [];
      var scopeId = String((CMD_STATE.scope && CMD_STATE.scope.id) || "");
      var rows = [];
      for (var i = 0; i < tasks.length; i++) {
        var t = tasks[i] || {};
        /* 聚合层的字段名（2026-12-05 收口）：answered_at / answer。旧的 user_* 保留兼容。 */
        if (!t.user_answered_at && !t.answered_at) continue;
        /* 只显示当前群：指挥台顶部写的是这个团队，历史里混进别的群
           会让人以为那些决定也是在这个群做的。 */
        if (scopeId && String(t.room_id || "") !== scopeId) continue;
        /* 历史行必须显示**问题**。t.task 是「产生这一问的那条用户消息」，
           不是问题本身：07:09 的那问会显示成「官方素材裁切」，跟答案 A 对不上。
           这里统一取 needs_you.question，CSS 单行省略。 */
        var label = String((t.needs_you && t.needs_you.question) || t.question || t.task || "").trim()
          .replace(/\*\*/g, "");
        rows.push({
          at: String(t.user_answered_at || t.answered_at),
          label: label,
          answer: String(t.user_answer || t.answer || ""),
        });
      }
      rows.sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at); });
      if (!rows.length) {
        sec.hidden = true;
        list.innerHTML = "";
        if (count) count.textContent = "";
        return;
      }
      sec.hidden = false;
      if (count) count.textContent = String(rows.length);
      var html = "";
      for (var k = 0; k < rows.length; k++) {
        var r = rows[k];
        var hhmm = "";
        try {
          var dt = new Date(r.at);
          hhmm = String(dt.getHours()).padStart(2, "0") + ":" + String(dt.getMinutes()).padStart(2, "0");
        } catch (e) { hhmm = ""; }
        html += '<div class="cmd-answered-row">' +
          '<span class="cmd-answered-time">' + cmdEsc(hhmm) + "</span>" +
          '<span class="cmd-answered-q" title="' + cmdEsc(r.label) + '">' + cmdEsc(r.label) + "</span>" +
          '<span class="cmd-answered-a" title="' + cmdEsc(r.answer) + '">' + cmdEsc(r.answer || "—") + "</span>" +
          "</div>";
      }
      list.innerHTML = html;
    }

    async function cmdRefresh() {
      var api = window.bitbot && window.bitbot.rooms && window.bitbot.rooms.list;
      if (typeof api !== "function") {
        CMD_STATE.tasks = [];
        CMD_STATE.note = cmdT("cmdUnavailable");
        cmdRender();
        return;
      }
      try {
        var res = await api();
        var rooms = (res && res.rooms && res.rooms.rooms) || res.rooms || [];
        CMD_STATE.rooms = rooms;
        // Task 实体(批 4):跨会话的任务状态。拿不到就照旧只用转录,
        // **不因此报错** —— 老数据没有 tasks.json 是正常的。
        var records = [];
        try {
          var tApi = window.bitbot && window.bitbot.tasks && window.bitbot.tasks.list;
          if (typeof tApi === "function") {
            var tres = await tApi();
            records = (tres && tres.tasks) || [];
          }
        } catch (_) { records = []; }
        /* 答复判定已经收进 task_view.aggregate（唯一一份）；这里再判一次就是两份清单。 */
        var allTasks = aggregateCommandTasks(rooms, records);
        CMD_STATE.note = "";

        /* 【批次 12】定作用域：**你当前所在的那个会话**。
           群 ⇒ composerRoom（跟聊天输入框瞄准的是同一个群）；
           单聊 ⇒ activeBotId（你正在跟哪个 Bot 说话）。
           ⇒ 指挥台服务于这个团队，而不是所有群混在一起。 */
        var scope = { kind: "none", id: "", title: "", memberIds: [] };
        try {
          /* 在指挥台里点左侧群 ⇒ 这里优先用它。
             否则下面会按 composerRoom / 最后打开的群回弹，点了跟没点一样。 */
          var pinId = String(CMD_STATE.pinScopeId || "");
          var pinRm = null;
          if (pinId) {
            for (var rp = 0; rp < rooms.length; rp++) {
              if (rooms[rp] && String(rooms[rp].id || "") === pinId) { pinRm = rooms[rp]; break; }
            }
            if (!pinRm) { CMD_STATE.pinScopeId = ""; pinId = ""; }
          }
          if (pinRm) {
            scope = {
              kind: "room",
              id: String(pinRm.id),
              title: String(pinRm.title || pinRm.id),
              memberIds: Array.isArray(pinRm.members) ? pinRm.members.slice() : [],
            };
          } else if (composerRoom && composerRoom.id) {
            var rm = null;
            for (var ri2 = 0; ri2 < rooms.length; ri2++) {
              if (rooms[ri2] && rooms[ri2].id === composerRoom.id) { rm = rooms[ri2]; break; }
            }
            scope = {
              kind: "room",
              id: composerRoom.id,
              title: String((rm && rm.title) || composerRoom.title || composerRoom.id),
              memberIds: Array.isArray(rm && rm.members) ? rm.members.slice() : [],
            };
          } else {
            /* 【2026-11-29 真 bug】进指挥台会把 composerRoom 清空，于是 scope
               变成 none ⇒ 指挥台顶部写着「公众号内容工厂」，任务和历史却混进
               所有群（实测 11 条「刚答过」里 9 条是归档群的）。
               这里退到「最后打开的群」：它和用户点「指挥」时所处的群一致。 */
            var inRoomView = false;
            try {
              var bc = document.body.classList;
              inRoomView = bc.contains("v16-room-active") || bc.contains("v16-view-rooms");
            } catch (e) { inRoomView = false; }
            var lastRoom = "";
            try { lastRoom = localStorage.getItem("bitbot.lastRoom") || ""; } catch (e) { lastRoom = ""; }
            var rmLast = null;
            if (inRoomView) {
              for (var rl = 0; rl < rooms.length; rl++) {
                if (rooms[rl] && rooms[rl].id === lastRoom) { rmLast = rooms[rl]; break; }
              }
            }
            if (rmLast) {
              scope = {
                kind: "room",
                id: String(rmLast.id),
                title: String(rmLast.title || rmLast.id),
                memberIds: Array.isArray(rmLast.members) ? rmLast.members.slice() : [],
              };
            }
          }
          /* 【批次 12】**没有在群里**（还在单聊、或还没进任何群）⇒ **不收窄**。
             为什么不在单聊里收窄到那个 Bot：指挥台是**团队**的指挥台 ——
             单聊里没有「被指挥的团队」⇒ 硬收窄只会得到一个空面板（实测：
             门禁环境没进群，面板直接空了 ⇒ 「还没有任务」）。
             ⇒ 没进群时它退回「全局概览」，并照常提醒别处的待办。 */
        } catch (_) { scope = { kind: "none", id: "", title: "", memberIds: [] }; }
        CMD_STATE.scope = scope;

        /* 只保留**这个作用域**的任务。别的群的事不混进来。
           （没进群 ⇒ 保留全部，此时它就是全局概览。） */
        CMD_STATE.tasks = scope.kind === "room"
          ? allTasks.filter(function (t) {
              return t && String(t.room_id || "") === scope.id;
            })
          : allTasks;

        /* 真实存在的群 id 集合（批次 12）。
           **必须定义在使用它之前** —— 上一版定义在后面 ⇒ var 提升但值为 undefined
           ⇒ 取属性抛错 ⇒ 被外层 catch 吞掉 ⇒ 整个刷新静默失败
           （症状：成员区空、作用域没设对，而页面不报任何错）。 */
        var liveRoomIds = {};
        /* 归档群仍然存在（可以点进去看历史），但它不该出现在「别的群在等你」
           的实时提醒里，也不该把侧栏角标顶到 13。判断用群名：改名归档是产品
           当前唯一可用的「收起来」动作。 */
        var activeRoomIds = {};
        for (var lri = 0; lri < rooms.length; lri++) {
          if (!rooms[lri] || !rooms[lri].id) continue;
          var lrid = String(rooms[lri].id);
          liveRoomIds[lrid] = 1;
          if (!/^\s*归档\s*[·|\-]/.test(String(rooms[lri].title || ""))) activeRoomIds[lrid] = 1;
        }

        /* 侧栏角标：**全局**提醒（所有群要你拍板的总和）——
           它是「别忘了那边也在等你」，所以必须是全局的；
           而面板内部是当前作用域 ⇒ 两者语义不同、位置不同。 */
        cmdUpdateBadge(allTasks.filter(function (t) {
          /* 角标是「点了就能处理」的数字 ⇒ 已删群的不算（那个群根本进不去）。 */
          var rid = String((t && t.room_id) || "");
          return !rid || activeRoomIds[rid];
        }));

        /* 其它群的要你拍板（只提醒，不做第二套仪表盘）。
         *
         * 【批次 12 修】只提醒**真实存在**的群。
         * 为什么：tasks.json 里留着**已删群**的历史任务（真数据上 72 条里有 60+ 条
         * 属于 room-xxx 这种已经不存在的群）⇒ 之前这一条把它们一个个列出来，
         * 而用户**点不过去**（群没了）⇒ 纯误导，还吃掉半屏。
         * ⇒ 只统计 rooms 里还在的群。 */
        var other = [];
        var seenOther = {};
        var orphanNeeds = 0;
        for (var oi = 0; oi < allTasks.length; oi++) {
          var ot = allTasks[oi];
          if (!ot || ot.bucket !== "needs_you") continue;
          var oid = String(ot.room_id || "");
          if (!oid || oid === scope.id) continue;
          if (!activeRoomIds[oid]) continue;
          if (!seenOther[oid]) {
            seenOther[oid] = { id: oid, title: String(ot.room_title || ""), n: 0 };
            other.push(seenOther[oid]);
          }
          seenOther[oid].n += 1;
        }
        CMD_STATE.otherRooms = other;
        CMD_STATE.orphanNeeds = orphanNeeds;

        /* 成员区：这个团队的**人** + 职责 + 当前状态。
           状态从**已有的任务数据**推（不新增数据源）：
             在跑     = 出现在 working 桶任务里的成员
             等你拍板 = 出现在 needs_you 桶任务里的成员
             空闲     = 群成员里其余的 */
        var memberIds = scope.kind === "room" ? scope.memberIds.slice() : [];
        var byId = {};
        for (var mi = 0; mi < memberIds.length; mi++) byId[memberIds[mi]] = null;
        try {
          var bApi2 = window.bitbot && window.bitbot.bots && window.bitbot.bots.list;
          if (typeof bApi2 === "function") {
            var bv2 = await bApi2();
            var bl2 = (bv2 && (bv2.bots || bv2.views || bv2)) || [];
            if (Array.isArray(bl2)) {
              for (var bj = 0; bj < bl2.length; bj++) {
                if (bl2[bj] && byId[bl2[bj].id] !== undefined) byId[bl2[bj].id] = bl2[bj];
              }
            }
          }
        } catch (_) { /* 读不到成员资料就只显示 id，不编造 */ }
        /* 【批次 15 · 真 bug】原来这里拿 **名字**做键（workingNames[名字]），
           下面查的却是 **id**（workingNames[mid]）⇒ 名字≠id 时永远查不到
           ⇒ **「在跑」状态从来算不出来**（截图里只有「等你拍板」是因为
           那条走的是 confirm_request.candidates，用的是 id）。
           ⇒ 现在统一用 **id** 作键：优先 member_refs（批次 15 给 task 补的
           带 id 引用），老数据没有就退到 steps[].bot_id（步骤层一直带着 id）。 */
        var workingIds = {};
        var needIds = {};
        for (var ti = 0; ti < CMD_STATE.tasks.length; ti++) {
          var tt = CMD_STATE.tasks[ti];
          if (!tt) continue;
          var msIds = [];
          try {
            var refs = Array.isArray(tt.member_refs) ? tt.member_refs : [];
            for (var ri = 0; ri < refs.length; ri++) {
              var rid = String((refs[ri] || {}).id || "");
              if (rid) msIds.push(rid);
            }
            if (!msIds.length) {
              var stp = Array.isArray(tt.steps) ? tt.steps : [];
              for (var si = 0; si < stp.length; si++) {
                var sid = String((stp[si] || {}).bot_id || "");
                if (sid) msIds.push(sid);
              }
            }
          } catch (_) { /* 取不到就当没人参与 */ }
          if (tt.bucket === "working") {
            for (var wi = 0; wi < msIds.length; wi++) workingIds[msIds[wi]] = 1;
          } else if (tt.bucket === "needs_you") {
            /* 只标真正停下来问人的那一位。因为一张任务会带整组 member_refs，
               以前把 6 个人全标成「等你拍板」⇒ 成员区看起来像全员罢工。 */
            var ownerId = String((tt.needs_you && tt.needs_you.bot_id) || "");
            if (ownerId) needIds[ownerId] = 1;
            else if (msIds.length) needIds[msIds[0]] = 1;
            /* 等你拍板的人**不一定在 members 里** ——
               confirm_request 把候选人放在 needs_you.candidates（要用户点名谁来做），
               那个人才是真正卡住的人 ⇒ 也要算成「等你拍板」。 */
            try {
              var cands = (tt.needs_you && tt.needs_you.candidates) || [];
              if (Array.isArray(cands)) {
                for (var ci = 0; ci < cands.length; ci++) {
                  var cd = cands[ci] || {};
                  var cid = String(cd.id || cd.name || "");
                  if (cid) needIds[cid] = 1;
                }
              }
            } catch (_) { /* 没有候选就按成员算 */ }
          }
        }
        /* 成员区的显示名：作用域 = **当前群的成员**（同一群里同名 ⇒ 消歧）。 */
        var ident15 = window.__botIdentity || {};
        var peerBots15 = [];
        for (var pi = 0; pi < memberIds.length; pi++) {
          var pid = String(memberIds[pi] || "");
          if (!pid) continue;
          var pinfo = byId[pid] || {};
          peerBots15.push({
            id: pid,
            name: String(pinfo.name || pid),
            job: String(pinfo.job || ""),
            group: String(pinfo.group || ""),
          });
        }
        var labelMap15 = (typeof ident15.labelMap === "function") ? ident15.labelMap(peerBots15) : {};
        var members = [];
        for (var mk = 0; mk < memberIds.length; mk++) {
          var mid = String(memberIds[mk] || "");
          if (!mid) continue;
          var info = byId[mid] || {};
          var status = workingIds[mid] ? "working" : (needIds[mid] ? "needs_you" : "idle");
          members.push({
            id: mid,
            name: String(info.name || mid),
            /* 显示名：统一标签算出来的（含消歧后缀）。 */
            label: labelMap15[mid] || String(info.name || mid),
            job: String(info.job || info.description || ""),
            status: status,
            /* 交付顺序来自 bot.deliverable.order（1..6）。成员区用编号把
             「谁先谁后」画出来，避免六张一样的卡看起来像一排摆设。 */
            order: Number(info.deliverable && info.deliverable.order) || 0,
          });
        }
        members.sort(function (a, b) {
          var ao = a.order || 99, bo = b.order || 99;
          return ao - bo;
        });
        CMD_STATE.members = members;
        /* 任务卡与步骤行也查**同一张表** ⇒ 同一个 bot 在任何地方都是同一个名字。 */
        CMD_STATE.memberLabels = labelMap15;

        /* 顶栏副标题：**说清楚这是谁的指挥台**（批次 12）。
           以前写「10 个群 · 72 件事」⇒ 跨群混排，用户不知道在看谁；
           现在写当前团队的范围（成员数 · 任务数 · 等你拍板数）。 */
        try {
          var sub = document.getElementById("cmd-top-sub");
          if (sub) {
            /* 第 134 轮：这里以前用 answeredN 当「已完」，与总览卡（counts.closed）打架。
               现在统一走 cmdOutcomeStats —— 顶部只有一组数字。 */
            var ocSub = cmdOutcomeStats(CMD_STATE.tasks);
            var needN = ocSub.waiting_for_you;
            if (scope.kind === "room") {
              sub.textContent = cmdTp("cmdScope", {
                r: members.length,
                t: CMD_STATE.tasks.length,
                a: ocSub.success,
                f: ocSub.failed,
                n: needN,
              });
            } else {
              /* 全局概览：群数只按真实存在的群算；历史任务里的旧群 id 不算新群。 */
              var roomN2 = (CMD_STATE.rooms || []).length;
              sub.textContent = cmdTp("cmdScopeAll", {
                r: roomN2,
                t: CMD_STATE.tasks.length,
                a: ocSub.success,
                f: ocSub.failed,
                n: needN,
              });
            }
          }
        } catch (e) { /* 副标题拿不到就不写 */ }

        // 值班(批 H):逐房读排班。读不到就当没有 —— **不编排班**。
        var dutyByRoom = {};
        var byIdRoom = function (list, id) {
          for (var bi = 0; bi < (list || []).length; bi++) {
            if (String((list[bi] && list[bi].id) || "") === String(id || "")) return true;
          }
          return false;
        };
        try {
          var rApi = window.bitbot && window.bitbot.routines && window.bitbot.routines.list;
          if (typeof rApi === "function") {
            for (var ri = 0; ri < rooms.length; ri++) {
              var rid2 = String((rooms[ri] && rooms[ri].id) || "");
              if (!rid2) continue;
              try {
                var rres = await rApi({ roomId: rid2 });
                if (rres && rres.ok !== false && Array.isArray(rres.routines)) {
                  dutyByRoom[rid2] = rres.routines;
                }
              } catch (_) { /* 这个房读不到就跳过,别的房照常 */ }
            }
          }
          /* 第 106 轮（走查 P0-5）：再读一次「全部」，把 room_id 为空 / 指向 Bot 的
             host 级任务（例如 routine-cn-342950）也归进来看得见 —— 它们在盘上
             enabled:true，界面以前却报「全部 0 条」。 */
          if (typeof rApi === "function") {
            try {
              var rAll = await rApi({ all: true });
              if (rAll && rAll.ok !== false && Array.isArray(rAll.routines)) {
                for (var ai = 0; ai < rAll.routines.length; ai++) {
                  var ar = rAll.routines[ai] || {};
                  var arid = String(ar.room_id || "");
                  if (arid && byIdRoom(rooms, arid)) continue; /* 已有群分组的，走上面那条 */
                  var key = arid || "__host__";
                  if (!dutyByRoom[key]) dutyByRoom[key] = [];
                  dutyByRoom[key].push(ar);
                }
              }
            } catch (_) { /* 读不到全部就只显示按群读到的 */ }
          }
        } catch (_) { dutyByRoom = {}; }
        CMD_STATE.duty = dutyByRoom;
        CMD_STATE.records = records;
      } catch (e) {
        CMD_STATE.tasks = [];
        CMD_STATE.note = String((e && e.message) || e);
      }
      /* 每次真正拉完数据，重新按「哪一桶有内容」选默认；用户手动点 tab 后
         只在本次停留期间生效，刷新/重开再回到有内容的那一桶。 */
      CMD_STATE.tabTouched = false;
      cmdRender();
      try { await renderCmdArtifacts(); } catch (_) { /* 成稿列表是侧卡，读不到不挡指挥台 */ }
    }

    /* 第 137 轮（第八轮走查 G-06）：右侧卡改成全站同一份「待发清单」——
       数字和欢迎主按钮、待发清单、今日卡共用 pendingInventory(board)；
       标题条数就是那个 N，点底部按钮打开同一份待发清单。 */
    async function renderCmdArtifacts() {
      var host = document.getElementById("cmd-artifacts-list");
      var cnt = document.getElementById("cmd-artifacts-count");
      var fold = document.getElementById("cmd-artifacts");
      if (!host) return;
      var wx = window.bitbot && window.bitbot.wx;
      var boardApi = wx && wx.board;
      var listApi = wx && wx.list;
      host.textContent = "";
      if (typeof boardApi !== "function" && typeof listApi !== "function") { if (fold) fold.hidden = true; return; }
      var inv = null;
      try {
        var board = typeof boardApi === "function" ? await boardApi() : null;
        if (board && board.ok !== false) {
          var hb = window.__bitbotHumanBoard;
          if (hb && typeof hb.pendingInventory === "function") inv = hb.pendingInventory(board);
        }
      } catch (_) { inv = null; }
      if (!inv && typeof listApi === "function") {
        try {
          var res = await listApi();
          var hb2 = window.__bitbotHumanBoard;
          if (res && res.ok !== false && Array.isArray(res.articles) && hb2 && typeof hb2.pendingInventory === "function") {
            inv = hb2.pendingInventory({ articles: res.articles });
          }
        } catch (_) { inv = null; }
      }
      if (!inv) { if (fold) fold.hidden = true; if (cnt) cnt.textContent = ""; return; }
      if (!inv.total && !inv.broken && !inv.writing && !inv.published) {
        if (fold) fold.hidden = true; if (cnt) cnt.textContent = ""; return;
      }
      if (fold) fold.hidden = false;
      if (cnt) cnt.textContent = String(inv.total);
      var rows = (inv.pending || []).slice(0, 6);
      for (var i = 0; i < rows.length; i++) {
        (function (a) {
          var id = String((a && a.id) || "");
          var title = String((a && a.title) || id || "");
          var row = document.createElement("div");
          row.className = "cmd-art-row";
          var main = document.createElement("div");
          main.className = "cmd-art-main";
          var t = document.createElement("div");
          t.className = "cmd-art-title";
          t.textContent = title;
          main.appendChild(t);
          var m = document.createElement("div");
          m.className = "cmd-art-meta";
          m.textContent = [String((a && a.label) || ""), String((a && a.you_do) || "")].filter(Boolean).join(" · ");
          main.appendChild(m);
          row.appendChild(main);
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "bb-btn bb-btn-sm bb-btn-primary";
          btn.textContent = cmdT("roomArtPreview");
          btn.addEventListener("click", function () {
            if (typeof window.__bbOpenWxArticlePreview === "function") { window.__bbOpenWxArticlePreview(id, title).catch(function () {}); return; }
            var root = "";
            try { root = decodeURIComponent(String((window.location && window.location.pathname) || "")).replace(/\/hosts\/desktop\/index\.html$/, ""); } catch (e) { root = ""; }
            var p = root ? root + "/data/wechat-mp/articles/" + id + "/article.html" : "";
            if (p && typeof window.openArtifactLightboxByPath === "function") window.openArtifactLightboxByPath(p, title);
          });
          row.appendChild(btn);
          host.appendChild(row);
        })(rows[i]);
      }
      var foot = document.createElement("div");
      foot.className = "cmd-art-foot";
      var sum = document.createElement("div");
      sum.className = "cmd-art-sum";
      var bits = ["可发但未发 " + inv.total + " 篇"];
      if (inv.draft_box || inv.local_ready) bits.push("已进微信草稿箱 " + inv.draft_box + " · 本机已排版 " + inv.local_ready);
      if (inv.broken) bits.push("缺件 " + inv.broken);
      if (inv.writing) bits.push("还在写 " + inv.writing);
      if (inv.published) bits.push("已发布 " + inv.published);
      sum.textContent = bits.join(" · ");
      foot.appendChild(sum);
      var all = document.createElement("button");
      all.type = "button";
      all.className = "bb-btn bb-btn-sm cmd-art-all";
      all.textContent = "查看全部待发（" + inv.total + "）";
      all.addEventListener("click", function () {
        if (typeof window.__bbOpenPendingSheet === "function") window.__bbOpenPendingSheet();
      });
      foot.appendChild(all);
      host.appendChild(foot);
    }

    /* ===== 批次 14：域导航栏 ==============================================
     * 这一栏只回答「我在哪 / 我要去哪」。四个域都有**真实去处** ——
     * 没有去处的不放进来（不加「不知道干嘛」的功能）。
     *
     *   对话   → 回到聊天（默认视图）
     *   指挥   → 团队指挥台
     *   自动化 → 当前群的定时任务（没有群 ⇒ 禁用并说清原因）
     *   设置   → 设置面板
     *
     * 注意：这三个函数必须和 cmdOpen/cmdClose **在同一个作用域** ——
     * index.html 里有嵌套的 IIFE，函数声明只在**本作用域**提升。
     * （第一版把它放在 openRoomChat 附近 ⇒ cmdOpen is not defined ⇒
     *   而且那个大 try/catch 把异常吞了 ⇒ 点「指挥」毫无反应却看不出错。）
     * ⇒ 指挥台一律走 window.__bitbotCommand（那边是公开入口）。 */
    var APP_RAIL_DOMAINS = ["chat", "command", "issues", "settings"];

    /** 自动化域能不能去：定时任务是**逐群**的（群资料面板那一段）⇒ 没群就没得看。 */
    function appRailAutomationReady() {
      var ctx = window.__appRailCtx;
      var rm = ctx && typeof ctx.room === "function" ? ctx.room() : null;
      return !!(rm && rm.id);
    }

    function appRailRender() {
      var rail = document.getElementById("app-rail");
      if (!rail) return;
      if (!rail.getAttribute("data-app-domain")) rail.setAttribute("data-app-domain", "chat");
      var cur = String(rail.getAttribute("data-app-domain") || "chat");
      var autoReady = appRailAutomationReady();
      var items = rail.querySelectorAll(".app-rail-item");
      for (var i = 0; i < items.length; i++) {
        var b = items[i];
        var d = String(b.getAttribute("data-app-domain") || "");
        if (d === cur) b.setAttribute("aria-current", "page");
        else b.removeAttribute("aria-current");
        if (d === "automation") {
          /* Disabled buttons swallow clicks without any feedback. Keep the
             muted look, but leave it clickable so appRailGo can explain the
             prerequisite. */
          b.disabled = false;
          b.setAttribute("aria-disabled", autoReady ? "false" : "true");
          var k = autoReady ? "appAutoTitle" : "appAutoNeedRoom";
          b.setAttribute("data-i18n-title", k);
          try { b.setAttribute("title", wavegT(k)); } catch (e) { b.setAttribute("title", ""); }
        } else {
          b.removeAttribute("aria-disabled");
        }
      }
    }

    var appRailHintTimer = 0;
    function appRailHint(message) {
      var el = document.getElementById("cmd-toast");
      if (!el) return;
      el.textContent = String(message || "");
      el.classList.add("warn");
      el.hidden = false;
      clearTimeout(appRailHintTimer);
      appRailHintTimer = setTimeout(function () { el.hidden = true; }, 3600);
    }

    /** 切域。每个域各自处理 —— **不共用一个大 try/catch**：
     *  一个域打不开不该把其它域也拖下水，更不该把错误吞成「点了没反应」。 */
    function appRailGo(domain) {
      var rail = document.getElementById("app-rail");
      if (!rail) return;
      var d = String(domain || "chat");
      if (d === "automation" && !appRailAutomationReady()) return;
      /* 域之间互斥：聊天 / 指挥台 / 需求台是同一块主区的三张脸，不能叠着显示。
         需求台是第三个「域」（data-app-domain="issues"），它的选中态与视图由
         issue_desk_view 的 setView 同步；这里负责在切域时先把另一张脸收掉。 */
      var iss = window.__bitbotIssueDeskUi;
      var wasIssues = document.body.classList.contains("v16-issues-view");
      if (d === "command") {
        /* 先退出需求视图，再开指挥台；否则 body 同时挂 v16-issues-view + cmd-view，
           需求主区和指挥面板叠在一起。 */
        if (wasIssues && iss && typeof iss.close === "function") iss.close();
        var cmd = window.__bitbotCommand;
        if (cmd && typeof cmd.open === "function") cmd.open();
      } else if (d === "issues") {
        /* 收掉指挥台（keepDomain：域由下面统一写与 setView 同步）；
           收起侧栏时点需求台顺手展开，否则需求列表藏在收起的 #agents 里看不见。 */
        var cmdIssues = window.__bitbotCommand;
        if (cmdIssues && typeof cmdIssues.close === "function") cmdIssues.close(true);
        if (document.body.dataset.sidebar === "collapsed" && typeof window.__bbSetSidebarHidden === "function") {
          try { window.__bbSetSidebarHidden(false); } catch (_) { /* ignore */ }
        }
        if (iss && typeof iss.open === "function") iss.open();
      } else if (d === "automation") {
        /* 【批次 15】切去别的域 ⇒ **先把指挥台收起来**。
           指挥台是聊天区上的一个视图，和「群资料/排程」同时开着 = 两个视图叠着。
           keepDomain=true：面板收掉，但当前域留在用户点的这一个上。 */
        var wasCmd = document.body.classList.contains("cmd-view");
        var cmdScope = CMD_STATE.scope || {};
        var cmdOff = window.__bitbotCommand;
        if (cmdOff && typeof cmdOff.close === "function") cmdOff.close(true);
        /* 在指挥台里点「自动化」，落点必须是**当前选中的团队**，
           不是背后可能还停着的那个群。cmdOpenRoomById 会真正进群、
           再开抽屉、再切到「定时任务」；从普通群视图进来仍走当前群。 */
        if (wasCmd && cmdScope.kind === "room" && cmdScope.id) {
          Promise.resolve(cmdOpenRoomById(String(cmdScope.id), "routines")).catch(function () {
            /* 进群失败就保持原样，不假装成功 */
          });
          rail.setAttribute("data-app-domain", d);
          try { document.body.setAttribute("data-app-domain", d); } catch (e) { /* ignore */ }
          appRailRender();
          return;
        }
        var ctx = window.__appRailCtx;
        if (ctx && typeof ctx.openRoomRail === "function") {
          /* 同上：openRoomRail 会先重置到「成员」，切换页签必须等它落定。 */
          Promise.resolve(ctx.openRoomRail()).then(function () {
            if (ctx && typeof ctx.setRoomRailTab === "function") ctx.setRoomRailTab("routines");
          }).catch(function () { /* 打开失败就保持成员页，不假装成功 */ });
        } else if (ctx && typeof ctx.setRoomRailTab === "function") {
          ctx.setRoomRailTab("routines");
        }
      } else if (d === "settings") {
        var cmdOff2 = window.__bitbotCommand;
        if (cmdOff2 && typeof cmdOff2.close === "function") cmdOff2.close(true);
        var ctx2 = window.__appRailCtx;
        if (ctx2 && typeof ctx2.runUserTurn === "function") {
          ctx2.runUserTurn("open settings", { skipSession: true, silentUser: true });
        }
      } else {
        /* chat：退出需求视图 + 收掉指挥台，回到对话。 */
        if (wasIssues && iss && typeof iss.close === "function") iss.close();
        var cmd2 = window.__bitbotCommand;
        if (cmd2 && typeof cmd2.close === "function") cmd2.close(true);
      }
      /* 统一落域：分支里的 open/close 可能已经改过域（如 setView 同步），最后写用户点的那个。 */
      rail.setAttribute("data-app-domain", d);
      try { document.body.setAttribute("data-app-domain", d); } catch (e) { /* ignore */ }
      appRailRender();
    }

    /** 域导航栏的点击绑定（批次 14）。 */
    function appRailBind() {
      var rail = document.getElementById("app-rail");
      if (!rail) return;
      rail.addEventListener("click", function (ev) {
        var t = ev.target;
        if (!t || !t.closest) return;
        var btn = t.closest(".app-rail-item");
        if (!btn || btn.disabled) return;
        var d = btn.getAttribute("data-app-domain") || "";
        /* 工具入口（连接应用等）不带 data-app-domain：只做自己的事（开弹层），
           不切域。以前这里 || "chat" 会把需求台/指挥台的选中态冲回「对话」。 */
        if (!d) return;
        if (btn.getAttribute("aria-disabled") === "true") {
          if (d === "automation") appRailHint("先进一个群，才能看它的定时任务");
          return;
        }
        appRailGo(d);
      });
      appRailRender();
    }

    /* 指挥台视图的开关（批次 11）。
     *
     * 缘起：指挥台以前是 #main 里的一个 flex 项 ⇒ 开着的时候，聊天流被挤到
     * 零高度、而**聊天输入框还挂在底下** ⇒ 一个任务视图长在聊天区里，
     * 顶栏还写着聊天对象「Bit Bot」⇒ 跟整体完全不搭。
     *
     * ⇒ 现在指挥台**和聊天互斥**：开它 ⇒ 顶栏换成指挥台自己的标识、
     *   聊天输入框让位；关它 ⇒ 一切回到聊天。
     *   （body.cmd-view 是这两个状态的唯一开关，不另起数据源、不另写状态机。）
     */
    function cmdSetView(on) {
      try { document.body.classList.toggle("cmd-view", !!on); } catch (e) { /* 老浏览器没有 classList 就当没这层 */ }
    }

    /** 侧栏入口的角标：现在有多少件**要你拍板**（用户不用点进去才知道有事）。 */
    function cmdUpdateBadge(tasks) {
      var badge = document.getElementById("cmd-nav-badge");
      if (!badge) return;
      var n = 0;
      try {
        /* 按 bucket 判，不按 t.needs_you 判 ——
           bucket 才是聚合算好的四桶（needs_you/working/waiting/closed），
           和卡片上的标签、统计数字必须是**同一把尺**。 */
        n = (tasks || []).filter(function (t) { return t && t.bucket === "needs_you"; }).length;
      } catch (e) { n = 0; }
      badge.textContent = n > 99 ? "99+" : String(n);
      badge.hidden = n <= 0;
    }

    /* 【批次 15】指挥台的显隐 ↔ 域导航栏的当前域，**必须同步**。
       两件事：
         1) 指挥台开着 ⇒ 域导航栏要指向「指挥」—— 否则用户停在「对话」域里
            看到一个属于「指挥」域的面板（而且两个域同时标着选中态）。
         2) 关掉指挥台 ⇒ 回到「对话」域（指挥台是聊天区上的**另一个视图**）。
       keepDomain = true 时不抢域（切去别的域时用：先把指挥台收起来，
       但当前域要留在用户点的那一个上）。 */
    function cmdSyncRailDomain(domain) {
      try {
        var rail = document.getElementById("app-rail");
        if (!rail) return;
        rail.setAttribute("data-app-domain", domain);
        document.body.setAttribute("data-app-domain", domain);
        var api = window.__bitbotCommand;
        if (api && typeof api.appRailRender === "function") api.appRailRender();
      } catch (_) { /* ignore */ }
    }

    /** 回到当前指挥台对应的那个群（不是回到默认私聊）。
        指挥台打开时 composerRoom 会被清掉，直接 cmdClose 会落到 Bit Bot 私聊；
        所以这里按 scope.id 重新取群、走 openRoomChat，再继续打开群资料/聚焦输入。 */
    /** 按 roomId 真正进群；railTab 非空时顺手打开群资料的对应页签。
        用于「群资料 / 去对话」以及定时任务的「选群配置」。
        注意：openRoomChat 自己会收起指挥台，这里不要再 close 一次。 */
    async function cmdOpenRoomById(roomId, railTab) {
      var rid = String(roomId || "").trim();
      if (!rid) return false;
      try {
        var api = window.bitbot && window.bitbot.rooms && window.bitbot.rooms.list;
        if (typeof api !== "function") return false;
        var res = await api();
        var payload = (res && res.rooms) || {};
        var rooms = Array.isArray(payload) ? payload : (payload.rooms || []);
        for (var i = 0; i < rooms.length; i++) {
          if (rooms[i] && String(rooms[i].id || "") === rid) {
            /* 进群会先关指挥台；如果进指挥台前停在 Bot 列表，ui_v16 的
               「还原上次 tab」会顺手点 Bit Bot，把群顶掉。给这次进群留一个
               1.2s 的窗口，让视图还原落到「群组」。 */
            window.__bbKeepRoomViewUntil = Date.now() + 1200;
            if (typeof window.__bitbotOpenRoom === "function") await window.__bitbotOpenRoom(rooms[i]);
            /* openRoomChat 只负责会话内容；把「群视图」这一步显式补上。
               之前从这里进群，body 仍是对话视图，群 banner / 群资料都是
               display:none，用户看到的是 Bit Bot 私聊 ——「去配置」像没生效。 */
            try {
              if (typeof window.__v16SyncIdentity === "function") window.__v16SyncIdentity();
            } catch (_) { /* 视图同步失败也别拦页签切换 */ }
            var ctx = window.__appRailCtx;
            /* 2026-11-29 真 bug：先 setRoomRailTab 再 openRoomRail，
               openRoomRail 发现换了群会强制回到「成员」⇒ 定时任务的
               「去配置」永远落在成员页。顺序必须是：先开抽屉（它会重置），
               等刷新完再切到目标页签。 */
            if (railTab && ctx && typeof ctx.openRoomRail === "function") {
              try { await Promise.resolve(ctx.openRoomRail()); } catch (_) { /* 抽屉失败也不改页签 */ }
            }
            if (railTab && ctx && typeof ctx.setRoomRailTab === "function") {
              ctx.setRoomRailTab(String(railTab));
            }
            return true;
          }
        }
      } catch (_) { /* 进群失败就保持原样，不把用户扔到别的会话 */ }
      return false;
    }

    /** 回到当前指挥台对应的那个群（不是回到默认私聊）。
        指挥台打开时 composerRoom 会被清掉，直接 cmdClose 会落到 Bit Bot 私聊；
        所以这里按 scope.id 重新取群、走 openRoomChat。 */
    async function cmdOpenScopeRoom() {
      var sc = CMD_STATE.scope || {};
      if (sc.kind !== "room" || !sc.id) return false;
      return cmdOpenRoomById(sc.id, "");
    }

    /** 在指挥台里，左侧群列表 = **团队切换器**。
        点一行只换 scope，不离开指挥台；否则用户想换团队看任务，
        一点就被扔进聊天，指挥台直接消失。 */
    async function cmdPickScope(roomOrId, title, memberIds) {
      var id = "";
      var t = "";
      var mids = [];
      if (roomOrId && typeof roomOrId === "object") {
        id = String(roomOrId.id || "");
        t = String(roomOrId.title || id);
        mids = Array.isArray(roomOrId.members) ? roomOrId.members.slice() : [];
      } else {
        id = String(roomOrId || "");
        t = String(title || id);
        mids = Array.isArray(memberIds) ? memberIds.slice() : [];
      }
      if (!id) return false;
      CMD_STATE.pinScopeId = id;
      CMD_STATE.scope = { kind: "room", id: id, title: t, memberIds: mids };
      CMD_STATE.tabTouched = false;
      CMD_STATE.activeExpanded = false;
      cmdMarkScopeMarker();
      await cmdRefresh();
      return true;
    }

    /** 让左侧群列表显示「指挥台当前在看的团队」。
        只在 body.cmd-view 下可见；聊天态不抢任何选中样式。 */
    function cmdMarkScopeMarker() {
      try {
        var box = document.getElementById("room-list");
        if (!box) return;
        var scId = String((CMD_STATE.scope && CMD_STATE.scope.id) || "");
        var rows = box.querySelectorAll(".sess-row");
        for (var i = 0; i < rows.length; i++) {
          var rid = String(rows[i].getAttribute("data-room-id") || rows[i].dataset.roomId || "");
          var on = !!scId && rid === scId;
          rows[i].classList.toggle("is-cmd-scope", on);
          if (on) rows[i].setAttribute("aria-current", "true");
          else rows[i].removeAttribute("aria-current");
        }
      } catch (_) { /* 侧栏还没渲染好就下次再标 */ }
    }

    async function cmdOpen() {
      // P1 批 1 D-1:面板的显隐走 **hidden 属性**(不再写行内 style.display)
      // —— ui_chrome.css 里 [hidden]{display:none!important} 是既有兜底(T-1b)。
      var el = document.getElementById("command-panel");
      if (el) el.hidden = false;
      /* 【批次 15】展开态记在**域导航栏的「指挥」**上（侧栏那个入口已删）。 */
      var btn = document.getElementById("app-rail-command");
      if (btn) btn.setAttribute("aria-expanded", "true");
      cmdSetView(true);
      CMD_STATE.pinScopeId = "";
      CMD_STATE.openedAt = Date.now();
      cmdSyncRailDomain("command");
      await cmdRefresh();
    }

    function cmdClose(keepDomain) {
      var el = document.getElementById("command-panel");
      if (el) el.hidden = true;
      var btn = document.getElementById("app-rail-command");
      if (btn) btn.setAttribute("aria-expanded", "false");
      cmdSetView(false);
      CMD_STATE.pinScopeId = "";
      /* 面板关了 ⇒ 回到「对话」域；除非是「切去别的域」顺手收面板（keepDomain）。 */
      if (!keepDomain) cmdSyncRailDomain("chat");
    }

    document.addEventListener("DOMContentLoaded", function () {
      /* 批次 14：域导航栏先绑上（它决定当前在哪个域）。
         走 window.__bitbotCommand —— appRailBind 与本 handler 虽在同一作用域，
         但用公开入口更稳；catch 里**留一句说明**，别再静默吞错。 */
      try {
        var railApi = window.__bitbotCommand;
        if (railApi && typeof railApi.appRailBind === "function") railApi.appRailBind();
      } catch (e) {
        console.error("[app-rail] 绑定失败", e);
      }
      /* 【批次 15】侧栏那颗「指挥台」按钮已删 ⇒ 它的点击绑定也删。
         进指挥台的入口只剩**域导航栏的「指挥」**（appRailBind 里那一条）。 */
      var close = document.getElementById("cmd-panel-close");
      if (close) close.addEventListener("click", function () { cmdClose(); });
      var refresh = document.getElementById("cmd-refresh-btn");
      if (refresh) refresh.addEventListener("click", function () { cmdRefresh(); });
      /* 批次 12：这里变成 async —— 「点其它群 ⇒ 切过去」要 await 房间列表。 */
      document.addEventListener("click", async function (ev) {
        var t = ev.target;
        if (!t || !t.getAttribute) return;
        // P1 批 1 D-2:桶 tab —— 点一下就切到那个桶,只看那个桶的卡。
        // P1 批 2 修:tab 按钮里包着两个 span(.cmd-tab-label / .cmd-tab-count),
        // **点文字时 ev.target 是那个 span**,不是按钮 ⇒ 以前只认
        // t.getAttribute("data-cmd-tab") ⇒ 点「在跑」两个字没反应、
        // 点按钮的空白处才切(批 2 的像素门真点 tab 时当场抓到)。
        // ⇒ 改成 closest() 往上找那个带 data-cmd-tab 的按钮。
        /* 2026-11-29：刷新不再挂在顶部，收进总览卡；关闭也删了 ——
           顶部那颗「关闭」和侧栏「对话」是同一个动作，留两个入口只会重复。 */
        if (t.closest && t.closest("[data-cmd-refresh]")) {
          await cmdRefresh();
          return;
        }
        /* 第 137 轮（G-07）：「查看全部定时任务」→ 真实清单页。 */
        var allRoutinesBtn = t.closest ? t.closest("[data-cmd-all-routines]") : null;
        if (allRoutinesBtn) {
          if (typeof window.__bbOpenRoutineSheet === "function") window.__bbOpenRoutineSheet();
          return;
        }
        /* 定时任务：分组头的「管理」仍走 data-cmd-room-routines，
           落点是**那个群**的「定时任务」页签，不再经过一个无关的选群框。 */
        var routinesBtn = t.closest ? t.closest("[data-cmd-room-routines]") : null;
        if (routinesBtn) {
          var routinesRoom = routinesBtn.getAttribute("data-cmd-room-routines") || "";
          if (routinesRoom) await cmdOpenRoomById(routinesRoom, "routines");
          return;
        }
        /* 批次 11：「还有 N 件」/「收起」。
           以前「还有 N 件」是纯文本 ⇒ 看不到全量只能去下面按桶分栏找。
           ⇒ 现在点了就展开/收起（全量仍来自同一份 CMD_STATE.tasks）。 */
        /* 批次 12：点「其它群」⇒ 切到那个群。指挥台随即跟着换内容
           （因为它的作用域就是当前会话）。 */
        if (t.closest && t.closest("[data-cmd-open-room-info]")) {
          cmdClose();
          await cmdOpenScopeRoom();
          var ctxInfo = window.__appRailCtx;
          if (ctxInfo && typeof ctxInfo.setRoomRailTab === "function") ctxInfo.setRoomRailTab("members");
          if (ctxInfo && typeof ctxInfo.openRoomRail === "function") ctxInfo.openRoomRail();
          return;
        }
        if (t.closest && t.closest("[data-cmd-goto-chat]")) {
          cmdClose();
          await cmdOpenScopeRoom();
          var input = document.getElementById("text");
          if (input && typeof input.focus === "function") input.focus();
          return;
        }
        var jumpEl = t.closest ? t.closest("[data-cmd-jump]") : null;
        if (jumpEl) {
          var jumpTo = jumpEl.getAttribute("data-cmd-jump");
          var target = jumpTo === "duty" ? document.getElementById("cmd-duty") : document.getElementById("cmd-members");
          if (target) {
            if (jumpTo === "duty") target.open = true;
            try { target.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (_) {}
          }
          return;
        }
        var gotoEl = t.closest ? t.closest("[data-cmd-goto-room]") : null;
        if (gotoEl) {
          var gotoId = gotoEl.getAttribute("data-cmd-goto-room");
          if (gotoId && typeof openRoomChat === "function") {
            var roomsNow = [];
            try {
              var lres = await window.bitbot.rooms.list();
              var lp = (lres && lres.rooms) || {};
              roomsNow = Array.isArray(lp) ? lp : lp.rooms || [];
            } catch (_) { roomsNow = []; }
            for (var gi = 0; gi < roomsNow.length; gi++) {
              if (roomsNow[gi] && roomsNow[gi].id === gotoId) {
                openRoomChat(roomsNow[gi]);
                break;
              }
            }
            await cmdRefresh();
          }
          return;
        }
        if (t.closest && t.closest("[data-cmd-toggle-other]")) {
          CMD_STATE.otherExpanded = !CMD_STATE.otherExpanded;
          cmdRender();
          return;
        }
        if (t.closest && t.closest("[data-cmd-expand]")) {
          CMD_STATE.activeExpanded = true;
          cmdRender();
          return;
        }
        if (t.closest && t.closest("[data-cmd-collapse]")) {
          CMD_STATE.activeExpanded = false;
          cmdRender();
          return;
        }
        var tabEl = t.closest ? t.closest("[data-cmd-tab]") : null;
        var tabKey = tabEl ? tabEl.getAttribute("data-cmd-tab") : (t.getAttribute("data-cmd-tab") || null);
        if (tabKey) {
          /* 打开指挥台的那一次点击会穿透到刚渲染出来的 tab 上（真机指针与
             自动化点击都复现过）⇒ 400ms 内的切换忽略，避免「点指挥」变成
             「点了需要你拍板」。用户手点 tab 不会在 400ms 内完成整个打开动作。 */
          if (Date.now() - Number(CMD_STATE.openedAt || 0) < 400) return;
          CMD_STATE.tab = tabKey;
          CMD_STATE.tabTouched = true;
          if (tabKey === "needs_you") CMD_STATE.activeExpanded = true;
          cmdRender();
          return;
        }
        var swapBot = t.getAttribute("data-cmd-swap");
        if (swapBot) {
          var swapCard = t.closest ? t.closest("[data-cmd-task]") : null;
          var swapInp = swapCard ? swapCard.querySelector(".cmd-input") : null;
          var swapVal = swapInp ? String(swapInp.value || "").trim() : "";
          /* 【批次 15】空输入点「换人」⇒ 如实告诉用户**能换给谁**。
             以前只说一句「先说点什么」，用户根本不知道该填什么名字。
             候选用**统一标签**（同名的人带消歧后缀）。 */
          if (!swapVal) {
            var cands = cmdSwapCandidates(swapBot);
            CMD_STATE.note = cands.length
              ? cmdT("cmdSwapWho") + "：" + cands.join("、")
              : cmdT("cmdCmdEmpty");
            cmdRender();
            return;
          }
          var apiW = window.bitbot && window.bitbot.rooms && window.bitbot.rooms.reassignTask;
          if (typeof apiW !== "function") return;
          apiW({
            task_sig: t.getAttribute("data-cmd-swap-task") || "",
            room_id: t.getAttribute("data-cmd-swap-room") || "",
            from_bot: swapBot,
            to_bot: swapVal,
          }).then(function (r) {
            /* 【批次 15】同名歧义：Host 现在**不替用户猜**了 ⇒ 前端要把
               「有几个、叫什么、可以用哪些 id」讲清楚，不是一句 error code。 */
            if (r && r.ok) {
              CMD_STATE.note = cmdT("cmdSwapped");
            } else if (r && r.error === "ambiguous_bot") {
              var ids = ((r.candidates || []).map(function (c) { return String((c || {}).id || ""); })).filter(Boolean).join("、");
              CMD_STATE.note = cmdTp("cmdSwapAmbiguous", { n: String(r.count || (r.candidates || []).length || 2), name: String(r.bot || swapVal), ids: ids });
            } else {
              CMD_STATE.note = cmdT("cmdSwapFailed") + ":" + String((r && r.error) || "unknown");
            }
            cmdRender();
          }).catch(function (e) {
            CMD_STATE.note = cmdT("cmdSwapFailed") + ":" + String((e && e.message) || e);
            cmdRender();
          });
          return;
        }
        var steerSig = t.getAttribute("data-cmd-steer");
        var replanSig = t.getAttribute("data-cmd-replan");
        if (steerSig || replanSig) {
          var card = t.closest ? t.closest("[data-cmd-task]") : null;
          var inp = card ? card.querySelector(".cmd-input") : null;
          var val = inp ? String(inp.value || "").trim() : "";
          if (!val) { CMD_STATE.note = cmdT("cmdCmdEmpty"); cmdRender(); return; }
          var sig = steerSig || replanSig;
          var roomId2 = t.getAttribute("data-cmd-room") || "";
          if (steerSig) {
            var apiS = window.bitbot && window.bitbot.rooms && window.bitbot.rooms.steerTask;
            if (typeof apiS !== "function") return;
            apiS({ task_sig: sig, room_id: roomId2, text: val }).then(function (r) {
              CMD_STATE.note = r && r.ok ? cmdT("cmdSteered") : cmdT("cmdCmdFailed") + ":" + String((r && r.error) || "unknown");
              /* 答完 Task 的状态变了（waiting → running）⇒ 必须**重读**再画。
                 只 cmdRender 会拿旧快照：卡片还挂在「要你拍板」里，
                 用户会以为刚那一下没生效（实拍确认过）。 */
              if (r && r.ok) cmdRefresh(); else cmdRender();
            }).catch(function (e) {
              CMD_STATE.note = cmdT("cmdCmdFailed") + ":" + String((e && e.message) || e);
              cmdRender();
            });
            return;
          }
          var apiR = window.bitbot && window.bitbot.rooms && window.bitbot.rooms.replanTask;
          if (typeof apiR !== "function") return;
          apiR({ task_sig: sig, room_id: roomId2, task: val }).then(function (r) {
            CMD_STATE.note = r && r.ok ? cmdT("cmdReplanned") : cmdT("cmdCmdFailed") + ":" + String((r && r.error) || "unknown");
            /* 同上：重跑已经让 Task 离开 waiting，界面要跟着重读。 */
            if (r && r.ok) cmdRefresh(); else cmdRender();
          }).catch(function (e) {
            CMD_STATE.note = cmdT("cmdCmdFailed") + ":" + String((e && e.message) || e);
            cmdRender();
          });
          return;
        }
        var cancelSig = t.getAttribute("data-cmd-cancel");
        if (cancelSig) {
          var api = window.bitbot && window.bitbot.rooms && window.bitbot.rooms.cancelTask;
          if (typeof api !== "function") return;
          api({
            task_sig: cancelSig,
            room_id: t.getAttribute("data-cmd-room") || "",
            reason: "user_stop",
          }).then(function (r) {
            CMD_STATE.note = r && r.ok
              ? cmdT("cmdStopped")
              : cmdT("cmdStopFailed") + ":" + String((r && r.error) || "unknown");
            cmdRender();
          }).catch(function (e) {
            CMD_STATE.note = cmdT("cmdStopFailed") + ":" + String((e && e.message) || e);
            cmdRender();
          });
          return;
        }
        var rid = t.getAttribute("data-cmd-open-room");
        if (!rid) return;
        if (typeof openRoomChat === "function") {
          /* 【2026-11-29 体验修】「打开群」以前只是把聊天内容画到指挥台底下：
             面板还盖在上面，用户点完看到的还是同一屏 ⇒ 按钮像摆设。
             ⇒ 现在先退出指挥视图、再切群，落位到最后一个未答 confirm 并聚焦输入框。
             这是「去回答」真正该做的事。 */
          var rooms = [];
          try {
            var api = window.bitbot && window.bitbot.rooms && window.bitbot.rooms.list;
            if (typeof api === "function") {
              var res = await api();
              var rs = (res && res.rooms && res.rooms.rooms) || res.rooms || [];
              for (var i = 0; i < rs.length; i++) if (rs[i] && rs[i].id === rid) {
                var targetRoom = rs[i];
                /* 不再先 cmdClose 再 open：openRoomChat 自己会收起指挥台，
                   两次 close 会各自触发一次域导航，第二次可能把刚打开的群
                   又换回别的会话（“有时回不到对应群”就是这条竞态）。
                   打开后再校验一次当前群，没落对就补一次。 */
                /* 「去回答」要落在最后一个未答问题，而不是本轮的人类指令。
                   但 openRoomChat 内部还有 0/120/420ms 的 landAtRunStart，
                   它会在 420ms 把滚动位置重新拉回本轮开头 —— 这正是「群对了
                   却看不到问题」的原因。用一次性旗标让这一轮由下面的 landTick
                   独占落位，1.6s 后自动失效。 */
                window.__bbJumpConfirm = true;
                await openRoomChat(targetRoom);
                /* 旗标要活过 openRoomChat 自己排的 0/120/420ms 落位 ——
                   渲染慢时 await 可能已超过 1.6s，提前清旗就会被拉回本轮开头。 */
                setTimeout(function () { window.__bbJumpConfirm = false; }, 1800);
                /* 【2026-11-29 三次修】原来只在 260/520ms 各滚一次：换群后
                   transcript 是异步渲染的，两个定时器可能都跑在卡片出现之前，
                   于是群对了但停在历史最顶端，看起来像「回错了群」。改成
                   轮询等 confirm 出现，滚到位后再校准一次才停。 */
                var landTries = 0;
                var landDone = false;
                var landTick = function () {
                  landTries += 1;
                  try {
                    var log = document.getElementById("log");
                    var cards = log ? log.querySelectorAll(".room-confirm") : [];
                    var last = cards && cards.length ? cards[cards.length - 1] : null;
                    if (last && log) {
                      var lr = log.getBoundingClientRect();
                      var cr = last.getBoundingClientRect();
                      var top = log.scrollTop + (cr.top - lr.top) - 72;
                      log.scrollTo({ top: Math.max(0, top), behavior: "auto" });
                      last.classList.add("room-confirm-focus");
                      setTimeout(function () { last.classList.remove("room-confirm-focus"); }, 1600);
                      if (!landDone) {
                        landDone = true;
                        var input = document.getElementById("text");
                        if (input) input.focus();
                        /* 校准一次：换群渲染的第二帧可能把卡片高度顶掉。 */
                        setTimeout(function () {
                          try {
                            var lr2 = log.getBoundingClientRect();
                            var cr2 = last.getBoundingClientRect();
                            log.scrollTo({ top: Math.max(0, log.scrollTop + (cr2.top - lr2.top) - 72), behavior: "auto" });
                          } catch (_) {}
                        }, 180);
                      }
                    }
                  } catch (_) { /* 落位失败不影响已经打开的群 */ }
                  if (!landDone && landTries < 30) setTimeout(landTick, 150);
                };
                landTick();
                /* 兜底：某些布局回流会让 openRoomChat 的落位/域切换晚一步。
                   500ms 后如果当前群还不是目标群（或指挥台又浮起来），
                   就明确补一次，不让用户停在一个不对的群。 */
                setTimeout(function () {
                  try {
                    var cur = window.__appRailCtx && window.__appRailCtx.room
                      ? window.__appRailCtx.room() : null;
                    if (document.body.classList.contains("cmd-view")) {
                      if (window.__bitbotCommand && typeof window.__bitbotCommand.close === "function") {
                        window.__bitbotCommand.close();
                      }
                    }
                    if ((!cur || String(cur.id) !== String(rid)) && typeof openRoomChat === "function") {
                      openRoomChat(targetRoom);
                    }
                  } catch (_) { /* 校验失败就保持已打开页面，不弹错 */ }
                }, 700);
                return;
              }
            }
          } catch (e) { /* 拿不到就如实不跳 */ }
          return;
        }
      });
    });

    window.__bitbotCommand = {
      aggregate: aggregateCommandTasks,
      open: cmdOpen, close: cmdClose, refresh: cmdRefresh,
      pickScope: cmdPickScope,
      /* 指挥台里点左侧某个 Bot：它不该把你带去单聊（单聊没有团队，
         面板会空），应该在「团队成员」里把它点出来。
         不在本团队就如实说「不在本团队」，不假装成功。 */
      focusMember: function (botId) {
        var id = String(botId || "").trim();
        if (!id) return false;
        var el = document.querySelector('#cmd-members-list .cmd-member[data-cmd-member="' + id.replace(/"/g, "") + '"]');
        if (el) {
          try { el.scrollIntoView({ block: "nearest" }); } catch (_) {}
          el.classList.add("is-focus");
          setTimeout(function () { el.classList.remove("is-focus"); }, 1400);
          return true;
        }
        var cnt = document.getElementById("cmd-members-count");
        if (cnt) {
          var old = cnt.textContent;
          cnt.textContent = "不在本团队";
          cnt.classList.add("is-warn");
          setTimeout(function () { cnt.textContent = old; cnt.classList.remove("is-warn"); }, 1600);
        }
        return false;
      },
      syncScopeMarker: cmdMarkScopeMarker,
      /* 【批次 12】指挥台绑定**当前会话** ⇒ 它需要一个「切到这个群」的入口。
         面板里的跨群提醒条会调它；门禁也靠它模拟「用户切了群」。
         （它做的是真事：openRoomChat + 刷新面板 ⇒ 不是为测试开后门。） */
      enterRoom: async function (roomId) {
        var rid = String(roomId || "").trim();
        if (!rid) return { ok: false, error: "empty_room_id" };
        var list = [];
        try {
          var lres = await window.bitbot.rooms.list();
          var lp = (lres && lres.rooms) || {};
          list = Array.isArray(lp) ? lp : lp.rooms || [];
        } catch (_) { list = []; }
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].id === rid) {
            /* 【批次 15】**await** openRoomChat —— 以前不 await ⇒ 它还在跑，
               下面那次刷新就先开始了（竞态），而且刷的是**旧作用域**。
               现在切群由 openRoomChat 自己负责刷新指挥台（作用域就是当前会话），
               这里**不再**额外刷一次 —— 免得把「切群不刷新」这个 bug 盖住
               （盖住了，门禁就永远抓不到它）。 */
            if (typeof openRoomChat === "function") await openRoomChat(list[i]);
            return { ok: true, room_id: rid, title: String(list[i].title || rid) };
          }
        }
        return { ok: false, error: "room_not_found", room_id: rid };
      },
      scope: function () { return CMD_STATE.scope; },
      /* 批次 14：域导航栏的入口（跨作用域 ⇒ 挂 window）。 */
      appRailGo: appRailGo,
      appRailRender: appRailRender,
      appRailBind: appRailBind,
      // P1 批 1 D-15:暴露 render —— 换语言时要把已渲染的面板重画,
      // 否则屏幕上会留着上一种语言(wavegLangApply 里那条注释记过这个病)。
      render: cmdRender,
      state: CMD_STATE, buckets: CMD_BUCKETS,
    };
  })();
