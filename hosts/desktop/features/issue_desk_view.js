/* issue_desk_view.js — 需求台侧栏视图（原 index.html 内联脚本块，第 152 轮外移）。
 * 左轨「需求台」→ #agents 切到「需求」视图；列表只读 issue.list；对外只经 window.__bitbotSetView / __bitbotIssueDeskUi。 */
/* 需求：侧栏的第二视图，不是弹层。
   点左轨「需求台」→ #agents 从「会话」切到「需求」；点「对话」切回去。
   列表只读 issue.list；点一行 = 在对话里把那张需求卡挂出来（状态/施工单都在卡上），
   真正要「建单 / 开工 / 关单」还是在对话里那张卡上点 —— 一处实现，不复制第二份。 */
(() => {
  const agents = document.getElementById("agents");
  const box = document.getElementById("sb-issues");
  const list = document.getElementById("sbi-list");
  const empty = document.getElementById("sbi-empty");
  const count = document.getElementById("sbi-count");
  const title = document.getElementById("sb-title");
  const imMain = document.getElementById("issues-main");
  const imList = document.getElementById("im-list");
  const imEmpty = document.getElementById("im-empty");
  const imLoading = document.getElementById("im-loading");
  const imErr = document.getElementById("im-err");
  const imClosed = document.getElementById("im-closed");
  const imClosedBtn = document.getElementById("im-closed-btn");
  const imCount = document.getElementById("im-count");
  const imClosedList = document.getElementById("im-closed-list");
  const imDetail = document.getElementById("im-detail");
  if (!agents || !box || !list) return;

  const CHAT_TITLE = { cn: "会话", tw: "會話", en: "Chats" };
  const ISSUE_TITLE = { cn: "需求", tw: "需求", en: "Requests" };

  function runtimeBase() {
    const rt = window.bitbot && window.bitbot.runtime;
    if (!rt || typeof rt.info !== "function") return "";
    const info = rt.info() || {};
    if (!info.enabled) return "";
    return String(info.url || "").replace(/\/+$/, "");
  }

  /* 第 120 轮（走查 W-01）：本地桌面不连 runtime 时，需求台不能是死路。
     runtime 连着就走 runtime.call（一条管线不动）；没连时落到本地 IPC 兜底
     （main.js bitbot:issueDesk:call 直接 spawn scripts/issue_loop.js）。 */
  function issueCall(method, ...args) {
    const b = window.bitbot || {};
    const rt = b.runtime;
    const local = b.issueDesk;
    let on = false;
    try { on = !!(rt && typeof rt.info === "function" && (rt.info() || {}).enabled); } catch (_) { on = false; }
    if (rt && typeof rt.call === "function") {
      if (on || !(local && typeof local.call === "function")) return rt.call(method, ...args);
    }
    if (local && typeof local.call === "function") return local.call(method, ...args);
    return Promise.resolve({ ok: false, error: "no_runtime" });
  }

  function setTitle(text) {
    if (!title) return;
    title.textContent = text;
  }

  let poll = null;
  let lastIssues = [];
  let issuesLoaded = false;

  function stateOf(issue) {
    const I = window.__bitbotIssueCard;
    if (I && typeof I.stateOf === "function") return I.stateOf(issue);
    return { key: "", text: "" };
  }

  /* 主区那一栏：同一个数据源（lastIssues）。在办直接列，已关折一行；
     点任意一行不是跳回对话，而是就地展开这张单的历程（列表 ↔ 详情同一块地）。 */
  let imDetailPack = null;
  let imClosedOpen = false;
  /* 读不到 issue.list 时记下原因码：主区说「读不到」而不是回落成「还没有在办的需求」 */
  let imLoadErr = "";
  function paintLoadErr() {
    if (!imErr) return;
    if (!imLoadErr) { imErr.hidden = true; imErr.textContent = ""; return; }
    const T = (k) => (typeof window.t === "function" ? window.t(k) : "");
    imErr.textContent = "";
    const t1 = document.createElement("div");
    t1.className = "im-err-t";
    t1.textContent = T("sbiLoadErr") || "读不到需求列表";
    const t2 = document.createElement("div");
    t2.className = "im-err-d";
    t2.textContent = T("imErrHint") || "可能是刚启动还没准备好。稍等一下再试——你的对话不会丢。";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "im-err-retry";
    retry.textContent = T("imRetry") || "重试";
    retry.addEventListener("click", () => { load(); });
    imErr.appendChild(t1);
    imErr.appendChild(t2);
    imErr.appendChild(retry);
    imErr.hidden = false;
  }
  function setLoadErr(code) {
    imLoadErr = String(code || "error");
    if (count) { count.textContent = (typeof window.t === "function" ? window.t("sbiLoadErr") : ""); count.title = imLoadErr; }
    if (imEmpty) imEmpty.hidden = true;
    if (imLoading) imLoading.hidden = true;
    paintLoadErr();
  }

  function imFmt(iso) {
    const raw = String(iso || "");
    const d = new Date(raw);
    if (!raw || isNaN(d.getTime())) return "";
    const p2 = (n) => String(n).padStart(2, "0");
    return p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes());
  }
  function imSpent(a, b) {
    const t1 = new Date(String(a || "")).getTime();
    const t2 = new Date(String(b || "")).getTime();
    if (!t1 || !t2 || t2 < t1) return "";
    const m = Math.round((t2 - t1) / 60000);
    if (m < 1) return "<1 分钟";
    if (m < 60) return m + " 分钟";
    const h = Math.floor(m / 60);
    return h + " 小时" + (m % 60 ? " " + (m % 60) + " 分" : "");
  }
  const imPackCache = {};
  let nowTick = Date.now();
  function progressOfPack(pack) {
    const P = window.__bitbotIssueProgress;
    if (P && typeof P.issueProgressOf === "function") return P.issueProgressOf(pack, nowTick);
    return { status: "queued", stale: false, last: null, next: "wait", age_hours: 0 };
  }
  function progressLineText(pr) {
    const T = (k, v) => (typeof window.t === "function" ? window.t(k, v) : "");
    return T("imProg_" + (pr && pr.status ? pr.status : "queued")) || "";
  }
  function isOpenIssue(it) { return String((it && it.state) || "").toUpperCase() !== "CLOSED"; }
  function enrichRowProgress(rowEl, it) {
    if (!rowEl || !isOpenIssue(it)) return;
    const n = Number(it.number);
    if (!n) return;
    const line = document.createElement("div");
    line.className = "im-prog";
    line.textContent = (typeof window.t === "function" ? window.t("imProgLoading") : "") || "";
    rowEl.appendChild(line);
    const paint = (pack) => {
      const pr = progressOfPack(pack);
      line.textContent = progressLineText(pr);
      line.dataset.status = String(pr.status || "");
    };
    if (imPackCache[n]) { paint(imPackCache[n]); return; }
    issueCall("issue.get", n).then((res) => {
      if (res && res.ok && res.issue) {
        imPackCache[n] = res.issue;
        paint(res.issue);
      } else {
        line.textContent = (typeof window.t === "function" ? window.t("imProgUnknown") : "") || "";
      }
    }).catch(() => {
      line.textContent = (typeof window.t === "function" ? window.t("imProgUnknown") : "") || "";
    });
  }
  function issueActionButtons(pack, rowMode) {
    const T = (k, v) => (typeof window.t === "function" ? window.t(k, v) : "");
    const num = Number(pack.number);
    const acts = document.createElement("div");
    acts.className = "im-row-acts";
    acts.addEventListener("click", (ev) => ev.stopPropagation());

    const nudge = document.createElement("button");
    nudge.type = "button";
    nudge.className = "im-act im-prog-nudge";
    nudge.textContent = T("imNudge");
    nudge.addEventListener("click", () => {
      if (nudge.disabled) return;
      nudge.disabled = true;
      issueCall("issue.nudge", num).then((res) => {
        if (res && res.ok) {
          delete imPackCache[num];
          if (typeof cmdToast === "function") cmdToast(T("imNudgeOk"), "ok");
          if (rowMode) load();
          else openIssueDetail(num);
        } else {
          if (typeof cmdToast === "function") cmdToast(T("imNudgeFail", { e: String((res && res.error) || "") }), "warn");
        }
      }).catch((err) => {
        if (typeof cmdToast === "function") cmdToast(T("imNudgeFail", { e: String((err && err.message) || err) }), "warn");
      }).finally(() => { nudge.disabled = false; });
    });
    acts.appendChild(nudge);

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "im-act im-prog-cancel";
    cancel.textContent = T("imCancel");
    let armed = false;
    let armTimer = null;
    cancel.addEventListener("click", () => {
      if (!armed) {
        armed = true;
        cancel.textContent = T("imCancelConfirm");
        armTimer = setTimeout(() => { armed = false; cancel.textContent = T("imCancel"); }, 4000);
        return;
      }
      if (armTimer) clearTimeout(armTimer);
      cancel.disabled = true;
      issueCall("issue.cancel", num).then((res) => {
        if (res && res.ok) {
          delete imPackCache[num];
          if (typeof cmdToast === "function") cmdToast(T("imCancelOk"), "ok");
          if (rowMode) load();
          else closeIssueDetail();
        } else {
          if (typeof cmdToast === "function") cmdToast(T("imCancelFail", { e: String((res && res.error) || "") }), "warn");
          cancel.disabled = false;
        }
      }).catch((err) => {
        if (typeof cmdToast === "function") cmdToast(T("imCancelFail", { e: String((err && err.message) || err) }), "warn");
        cancel.disabled = false;
      });
    });
    acts.appendChild(cancel);
    return acts;
  }

  function imRowOf(it, closed) {
    const st = closed ? stateOf({ labels: ["bot:done"] }) : stateOf(it);
    const el = document.createElement("div");
    el.className = "im-row" + (closed ? " is-closed" : "");
    el.dataset.n = String(it.number);
    el.role = "button";
    el.tabIndex = 0;
    /* 标题在上、单号在下：一屏里先读到「这条要什么」，再读到 #52 / 已关。
       反过来的话五条读下来像在读一盘编号，长标题还会把卡片撑成三种高。 */
    const ti = document.createElement("div");
    ti.className = "im-ti";
    ti.textContent = it.title || "";
    el.appendChild(ti);
    const r1 = document.createElement("div");
    r1.className = "im-r1";
    const num = document.createElement("span");
    num.textContent = "#" + it.number;
    r1.appendChild(num);
    if (st.text) {
      const chip = document.createElement("span");
      chip.className = "im-st";
      chip.textContent = st.text;
      r1.appendChild(chip);
    }
    el.appendChild(r1);
    el.addEventListener("click", () => openIssueDetailPack(it));
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        openIssueDetailPack(it);
      }
    });
    if (!closed) {
      enrichRowProgress(el, it);
      el.appendChild(issueActionButtons(it, true));
    }
    return el;
  }

  function renderMain(issues) {
    if (!imList || !imEmpty) return;
    if (imDetailPack) return; /* 详情形态时不重画列表，免得把人正在读的那页冲掉 */
    const T = (k, v) => (typeof window.t === "function" ? window.t(k, v) : "");
    const closedOf = (it) => String(it.state || "").toUpperCase() === "CLOSED";
    const all = issues || [];
    /* 第一次列表还没回来时，先显示「读取中」，不要先把空态闪一下再换成列表。 */
    if (!issuesLoaded && !all.length) {
      if (imEmpty) imEmpty.hidden = true;
      if (imLoading) imLoading.hidden = false;
      if (imClosed) imClosed.hidden = true;
      if (imClosedBtn) imClosedBtn.hidden = true;
      if (imList) imList.textContent = "";
      return;
    }
    if (imLoading) imLoading.hidden = true;
    const openList = all.filter((it) => !closedOf(it));
    const closedList = all.filter(closedOf);
    /* 空态只留给「从来没建过单」。有历史单、只是当下没在办时，说「还没有在办
       的需求」等于把这台机器说成空的 —— 那种情况下直接给最近关掉的几条。 */
    imEmpty.hidden = all.length > 0;
    if (imLoadErr) imEmpty.hidden = true;
    paintLoadErr();
    imList.textContent = "";

    const hasOpen = openList.length > 0;
    /* 在办几条：与下面列出来的行同源（openList.length），0 条时连位置都不占。 */
    if (imCount) {
      imCount.hidden = !hasOpen;
      imCount.textContent = hasOpen ? (T("imCount", { n: openList.length }) || ("在办 " + openList.length + " 条")) : "";
    }
    if (hasOpen) {
      /* 第 98 轮：开放单按四态分组渲染（待接 / 施工中 / 等你补），对标 todos.dev 看板；
         0 条的组省略不占位（不把 0 挂出来，守 D24 的思路）。归类口径在共享 groupsOf。 */
      const I = window.__bitbotIssueCard;
      const buckets = (I && typeof I.groupsOf === "function")
        ? I.groupsOf(openList)
        : { todo: openList, doing: [], blocked: [] };
      const gLabel = {};
      if (I && Array.isArray(I.GROUPS)) for (const g of I.GROUPS) gLabel[g.key] = g.text;
      for (const key of ["todo", "doing", "review", "blocked"]) {
        const bucket = buckets[key] || [];
        if (!bucket.length) continue;
        const head = document.createElement("div");
        head.className = "im-grp";
        head.dataset.grp = key;
        const nameEl = document.createElement("span");
        nameEl.className = "im-grp-t";
        nameEl.textContent = gLabel[key] || key;
        const numEl = document.createElement("span");
        numEl.className = "im-grp-n";
        numEl.textContent = String(bucket.length);
        head.appendChild(nameEl);
        head.appendChild(numEl);
        imList.appendChild(head);
        for (const it of bucket) imList.appendChild(imRowOf(it, false));
      }
      /* 兜底：没落进前三个桶的开放单（比如 OPEN 但标签写 bot:done 的脏数据）也要画出来，不吞单 */
      const placed = new Set();
      for (const key of ["todo", "doing", "review", "blocked"]) for (const it of (buckets[key] || [])) placed.add(it);
      for (const it of openList) if (!placed.has(it)) imList.appendChild(imRowOf(it, false));
    } else if (closedList.length) {
      const note = document.createElement("div");
      note.className = "im-none";
      const t1 = document.createElement("div");
      t1.className = "im-none-t";
      t1.textContent = T("imNone") || "没有在办的需求";
      const t2 = document.createElement("div");
      t2.className = "im-none-d";
      t2.textContent = T("imRecent", { n: Math.min(5, closedList.length) }) ||
        ("下面是最近关掉的 " + Math.min(5, closedList.length) + " 条");
      note.appendChild(t1);
      note.appendChild(t2);
      imList.appendChild(note);
      const shown = imClosedOpen ? closedList : closedList.slice(0, 5);
      for (const it of shown) imList.appendChild(imRowOf(it, true));
    }

    if (imClosed) imClosed.hidden = closedList.length === 0;
    if (imClosedBtn) {
      imClosedBtn.textContent = hasOpen
        ? (T("imClosedFold", { n: closedList.length }) || ("展开已关 " + closedList.length + " 条"))
        : (imClosedOpen
          ? (T("imCollapse") || "收起")
          /* 这里是按钮，不是标签：写「展开全部 15 条」才是能点的动作；
             写「已关 15 条」读起来像一处计数，没人知道能点。 */
          : (T("imExpandAll", { n: closedList.length }) || ("展开全部 " + closedList.length + " 条")));
      imClosedBtn.dataset.open = imClosedOpen ? "1" : "0";
    }
    if (imClosedList) {
      /* 没有在办时，已关行已经在主列表里（5 条或全部），这里不再重复一份 */
      const dup = !hasOpen;
      imClosedList.hidden = dup || !imClosedOpen;
      imClosedList.textContent = "";
      if (!dup && imClosedOpen) for (const it of closedList) imClosedList.appendChild(imRowOf(it, true));
    }
  }

  /* 一小块 Markdown：小标题、有序/无序列表、粗体、行内码。
     只造节点不拼 HTML —— 需求正文谁都能写，不给 innerHTML 开门。 */
  function imMdInline(el, text) {
    const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) el.appendChild(document.createTextNode(text.slice(last, m.index)));
      const seg = m[0];
      const node = document.createElement(seg[0] === "`" ? "code" : "strong");
      node.textContent = seg[0] === "`" ? seg.slice(1, -1) : seg.slice(2, -2);
      el.appendChild(node);
      last = m.index + seg.length;
    }
    if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
    return el;
  }

  function imMdInto(box, raw) {
    let list = null;
    for (const line of String(raw || "").replace(/\r/g, "").split("\n")) {
      const t = line.trim();
      if (!t) { list = null; continue; }
      const h = /^(#{1,6})\s+(.*)$/.exec(t);
      if (h) {
        list = null;
        const d = document.createElement("div");
        d.className = "im-md-h";
        imMdInline(d, h[2]);
        box.appendChild(d);
        continue;
      }
      const ul = /^[-*]\s+(.*)$/.exec(t);
      const ol = /^\d+[.)]\s+(.*)$/.exec(t);
      if (ul || ol) {
        const kind = ul ? "ul" : "ol";
        if (!list || list.tagName.toLowerCase() !== kind) {
          list = document.createElement(kind);
          box.appendChild(list);
        }
        const li = document.createElement("li");
        imMdInline(li, (ul || ol)[1]);
        list.appendChild(li);
        continue;
      }
      list = null;
      const p = document.createElement("p");
      imMdInline(p, t);
      box.appendChild(p);
    }
    return box;
  }

  function renderDetail(pack) {
    if (!imDetail) return;
    const T = (k, v) => (typeof window.t === "function" ? window.t(k, v) : "");
    imDetail.textContent = "";
    imDetail.hidden = false;
    /* 详情是这块地的第二形态：主区标题与流转说明让位，免得一屏两个标题 */
    const headBox = document.querySelector("#issues-main .im-h");
    if (headBox) headBox.hidden = true;

    const back = document.createElement("button");
    back.type = "button";
    back.className = "im-back";
    back.textContent = "‹ " + (T("imBack") || "全部需求");
    back.addEventListener("click", closeIssueDetail);
    imDetail.appendChild(back);

    const head = document.createElement("div");
    head.className = "im-dhead";
    const num = document.createElement("span");
    num.textContent = "#" + pack.number;
    head.appendChild(num);
    const stKey = String(pack.state || "").toUpperCase() === "CLOSED" ? "done" : stateOf({ labels: pack.labels || [] }).key;
    const chip = document.createElement("span");
    chip.className = "im-dst";
    chip.dataset.k = stKey || "";
    chip.textContent = (String(pack.state || "").toUpperCase() === "CLOSED" ? stateOf({ labels: ["bot:done"] }).text : stateOf({ labels: pack.labels || [] }).text) || String(pack.state || "");
    head.appendChild(chip);
    imDetail.appendChild(head);

    const title = document.createElement("div");
    title.className = "im-dt";
    title.textContent = pack.title || "";
    imDetail.appendChild(title);

    /* 一行元信息：建单 / 关闭 / 用时。时间全是本机时区，不写 UTC。 */
    const meta = document.createElement("div");
    meta.className = "im-dmeta";
    const put = (label, val) => {
      if (!val) return;
      const sp = document.createElement("span");
      /* 分隔点交给 CSS，不在文本里拼：文本里拼会在中英文混排时多出空格 */
      sp.textContent = label + " " + val;
      meta.appendChild(sp);
    };
    put(T("imCreated") || "建单", imFmt(pack.created_at));
    put(T("imClosedAt") || "关闭", imFmt(pack.closed_at));
    const spent = imSpent(pack.created_at, pack.closed_at);
    put(T("imTook") || "用时", spent);
    /* 谁来做：角色名单放在这里，不在侧栏 42% 的窄列里被截成省略号 */
    const IC = window.__bitbotIssueCard;
    let roster = (IC && typeof IC.rosterOf === "function") ? IC.rosterOf(pack.labels || []) : "";
    if (IC && typeof IC.isContentIssue === "function" && IC.isContentIssue(pack)) {
      roster = (typeof IC.contentRoster === "function" ? IC.contentRoster() : "选题 · 主笔 · 审校 · 排版");
    }
    put(T("imRoles") || "分工", roster);
    imDetail.appendChild(meta);

    /* 第 138 轮（G-10）：当前进度卡 —— 最近动作 / 下一步 / 催一下 / 取消这单。 */
    {
      const pr = progressOfPack(pack);
      const card = document.createElement("div");
      card.className = "im-progcard";
      card.dataset.status = String(pr.status || "");
      const head = document.createElement("div");
      head.className = "im-progcard-h";
      head.textContent = T("imProgressTitle");
      card.appendChild(head);
      const cur = document.createElement("div");
      cur.className = "im-progcard-cur";
      cur.textContent = progressLineText(pr);
      card.appendChild(cur);
      if (pr.last) {
        const la = document.createElement("div");
        la.className = "im-progcard-line";
        la.textContent = T("imLastAction", {
          who: String(pr.last.author || ""),
          head: String(pr.last.head || ""),
          when: imFmt(pr.last.at),
        }) || String(pr.last.head || "");
        card.appendChild(la);
      }
      const nx = document.createElement("div");
      nx.className = "im-progcard-line";
      nx.textContent = T("imNextLine", { next: T("imNext_" + String(pr.next || "wait")) });
      card.appendChild(nx);
      if (String(pack.state || "").toUpperCase() !== "CLOSED") {
        const acts = document.createElement("div");
        acts.className = "im-progcard-acts";
        acts.appendChild(issueActionButtons(pack, false));
        card.appendChild(acts);
      }
      imDetail.appendChild(card);
    }

    /* 单是「标题就是全部」的那种（很多探测单如此），正文再抄一遍只是噪声 */
    const bRaw = String(pack.body || "").trim();
    const tRaw = String(pack.title || "").trim();
    /* GitHub 的 title 就是正文开头那一小段，所以「标题是正文前缀」也算重复 */
    const bDup = !bRaw || bRaw === tRaw || bRaw.startsWith(tRaw) ||
      (bRaw.length > 40 && tRaw.startsWith(bRaw.slice(0, 40)));
    if (bRaw && !bDup) {
      const body = document.createElement("div");
      body.className = "im-dbody";
      /* 需求原文是 Markdown：不渲染就会把 `**类型**`、`## 要什么` 原样摆在纸上，
         读起来像没排版的源码。只认标题/列表/粗体/行内码，别的照原文。 */
      imMdInto(body, bRaw.slice(0, 600));
      imDetail.appendChild(body);
    }

    /* 历程与上面的元信息/正文之间要有一条线：长单读下来否则连成一片 */
    const sep = document.createElement("div");
    sep.className = "im-dsep";
    imDetail.appendChild(sep);

    /* 历程：评论区实际发生的事，按时间顺序竖排；段点按类型上色。 */
    const sec = document.createElement("div");
    sec.className = "im-sec";
    sec.textContent = T("imTimeline") || "历程";
    imDetail.appendChild(sec);

    const tl = document.createElement("div");
    tl.className = "im-tl";
    const rows = Array.isArray(pack.timeline) ? pack.timeline.slice().sort((a, b) => String(a.at).localeCompare(String(b.at))) : [];
    if (!rows.length) {
      tl.className = "im-tl is-empty";
      const none = document.createElement("div");
      none.className = "im-tl-m";
      none.textContent = T("imNoTimeline") || "还没有动作记录";
      tl.appendChild(none);
    }
    for (const r of rows) {
      const it = document.createElement("div");
      it.className = "im-tl-i";
      it.dataset.kind = r.kind || "note";
      const h = document.createElement("div");
      h.className = "im-tl-h";
      h.textContent = r.head || "";
      /* 短标签（接单 · feature）后面挂着原文，鼠标停一下能看全 */
      if (r.full && r.full !== r.head) h.title = r.full;
      it.appendChild(h);
      const m = document.createElement("div");
      m.className = "im-tl-m";
      const bits = [imFmt(r.at), r.author || "", r.commit ? r.commit.slice(0, 8) : ""].filter(Boolean);
      m.textContent = bits.join(" · ");
      it.appendChild(m);
      tl.appendChild(it);
    }
    imDetail.appendChild(tl);

    const acts = document.createElement("div");
    acts.className = "im-acts";
    const openChat = document.createElement("button");
    openChat.type = "button";
    openChat.className = "im-act";
    openChat.textContent = T("imOpenInChat") || "在对话里打开";
    openChat.addEventListener("click", () => {
      const n = Number(pack.number);
      closeIssueDetail();
      setView("chats");
      setTimeout(() => {
        const ui = window.__bitbotIssueCardUi;
        if (ui && typeof ui.openInChat === "function") ui.openInChat(n);
        else if (ui && typeof ui.focus === "function") ui.focus(n);
      }, 0);
    });
    acts.appendChild(openChat);
    if (pack.url && !(IC && typeof IC.isContentIssue === "function" && IC.isContentIssue(pack))) {
      const ghBtn = document.createElement("button");
      ghBtn.type = "button";
      ghBtn.className = "im-act";
      ghBtn.textContent = T("imOnGitHub") || "在 GitHub 看";
      /* 走归壳的 openExternal（与侧栏「浏览器」同一个入口），不直接碰 shell ——
         门禁口径：外部跳转只许从显式点击出发、且只走一条路。 */
      ghBtn.addEventListener("click", () => {
        if (window.bitbot && typeof window.bitbot.openExternal === "function") window.bitbot.openExternal(pack.url);
        else window.open(pack.url, "_blank");
      });
      acts.appendChild(ghBtn);
    }
    imDetail.appendChild(acts);
  }

  function openIssueDetailPack(pack) {
    if (!pack || !pack.number) return;
    const n = Number(pack.number);
    imPackCache[n] = pack;
    imDetailPack = pack;
    if (imList) imList.hidden = true;
    if (imClosed) imClosed.hidden = true;
    if (imEmpty) imEmpty.hidden = true;
    if (imErr) imErr.hidden = true;
    renderDetail(pack);
    /* 列表里的卡片是先读到的摘要；后台有更新时补拉一次详情，不阻塞这次打开。 */
    issueCall("issue.get", n).then((res) => {
      if (!res || !res.ok || !res.issue) return;
      imPackCache[n] = res.issue;
      if (imDetailPack && Number(imDetailPack.number) === n) renderDetail(res.issue);
    }).catch(() => { /* 读不到就保留列表摘要，不假装打开 */ });
  }

  function openIssueDetail(n) {
    issueCall("issue.get", n).then((res) => {
      if (!res || !res.ok || !res.issue) return;
      openIssueDetailPack(res.issue);
    }).catch(() => { /* 读不到就停在列表，不假装打开 */ });
  }

  function closeIssueDetail() {
    imDetailPack = null;
    if (imDetail) { imDetail.hidden = true; imDetail.textContent = ""; }
    const headBox = document.querySelector("#issues-main .im-h");
    if (headBox) headBox.hidden = false;
    if (imList) imList.hidden = false;
    if (imClosed) imClosed.hidden = false;
    renderMain(lastIssues);
  }

  function render(issues) {
    lastIssues = issues || [];
    issuesLoaded = true;
    /* 读到一次就清掉「读不到」的标记：错误态不该赖着不走 */
    if (imLoadErr) { imLoadErr = ""; if (count) count.title = ""; }
    /* 轮询刷新时主区跟着重画（只在需求视图下，避免白算一遍 DOM） */
    if (imMain && !imMain.hidden) renderMain(lastIssues);
    const T = (k, v) => (typeof window.t === "function" ? window.t(k, v) : "");
    const I = window.__bitbotIssueCard;
    const closedOf = (it) => String(it.state || "").toUpperCase() === "CLOSED";
    const openList = lastIssues.filter((it) => !closedOf(it));
    const closedList = lastIssues.filter(closedOf);
    /* 0 在办时不挂胶囊：右侧「0 未关」和下面那句「在办的需求为 0」说的是同一件事，
       再加主区那个「0 条不占位」—— 一个 0 被说三遍。0 条时这块连位置都不占，
       要看总数往下有「已关 N 条」。 */
    count.textContent = openList.length ? T("sbiCount", { n: lastIssues.length, open: openList.length }) : "";
    empty.hidden = lastIssues.length > 0;

    list.textContent = "";
    if (!openList.length && lastIssues.length) {
      /* 有单、但都关了：窄栏只说「为什么这里是空的」这一句。
         怎么开新单的操作说明在主区那边写全了，267px 里再抄一遍只会占三行。 */
      const none = document.createElement("div");
      none.className = "sbi-none";
      const t1 = document.createElement("div");
      t1.className = "sbi-empty-t";
      t1.textContent = T("sbiNoneTitle");
      none.appendChild(t1);
      list.appendChild(none);
    }

    const row = (it) => {
      const closed = closedOf(it);
      /* GitHub 那侧 CLOSED 是终局：label 可能还没统一到 bot:done（比如 #45 是
         not planned 关的，label 停在 bot:building），列表别跟着撒谎。 */
      const st = closed ? { key: "done", text: (stateOf({ labels: ["bot:done"] }).text || "") } : stateOf(it);
      const el = document.createElement("button");
      el.type = "button";
      el.className = "sbi-row";
      el.dataset.n = String(it.number);
      el.dataset.closed = closed ? "1" : "0";
      el.dataset.st = st.key || "";
      const title = document.createElement("div");
      title.className = "sbi-t";
      title.textContent = it.title || "";
      const meta = document.createElement("div");
      meta.className = "sbi-m";
      const num = document.createElement("span");
      num.className = "sbi-n";
      num.textContent = "#" + it.number;
      const chip = document.createElement("span");
      chip.className = "sbi-st " + (st.key || "");
      chip.textContent = st.text || "";
      meta.appendChild(num);
      meta.appendChild(chip);
      const roster = (I && typeof I.rosterOf === "function") ? I.rosterOf(it.labels) : "";
      /* 角色名单不再进侧栏行：273 宽的栏里放不下四个角色，只会被截成省略号。
         该看「谁来做」的地方是详情顶部那行元信息。 */
      if (roster && !closed) el.dataset.roster = roster;
      el.appendChild(title);
      el.appendChild(meta);
      el.addEventListener("click", () => focusIssue(it.number));
      return el;
    };

    for (const it of openList) list.appendChild(row(it));

    /* 已关的不占版面：一条折叠行，点开才列。默认收起 —— 打开这一栏是为了看「还要干什么」，
       不是为了读历史。 */
    if (closedList.length) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "sbi-more-row";
      more.setAttribute("aria-expanded", "false");
      more.textContent = T("sbiClosedN", { n: closedList.length });
      const box = document.createElement("div");
      box.className = "sbi-closed";
      box.hidden = true;
      for (const it of closedList) box.appendChild(row(it));
      more.addEventListener("click", () => {
        box.hidden = !box.hidden;
        more.setAttribute("aria-expanded", box.hidden ? "false" : "true");
        more.dataset.open = box.hidden ? "0" : "1";
      });
      list.appendChild(more);
      list.appendChild(box);
    }
  }

  function load() {
    /* 第一次进这一栏时先给个「在读」；别让人对着空白列表猜是不是坏了。 */
    if (!lastIssues.length) {
      issuesLoaded = false;
      if (imLoading) imLoading.hidden = false;
      if (imEmpty) imEmpty.hidden = true;
      if (imList) imList.textContent = "";
    }
    if (!lastIssues.length && !count.textContent && typeof window.t === "function") {
      count.textContent = window.t("sbiLoading");
    }
    issueCall("issue.list").then((res) => {
      if (!res || !res.ok || !Array.isArray(res.issues)) {
        /* 错误码是给日志看的（runtime_not_configured 这种一串会把这行撑爆、
           把「需求」「刷新」压成竖排），这里只说人话，原文进 title。 */
        const code = (res && res.error) ? String(res.error) : "";
        issuesLoaded = false;
        if (imLoading) imLoading.hidden = true;
        /* 第 98 轮：读不到 ≠ 没有 —— 主区同步进错误态，不再回落成「还没有在办的需求」。 */
        setLoadErr(code || "error");
        return;
      }
      render(res.issues);
    }).catch((err) => {
      issuesLoaded = false;
      if (imLoading) imLoading.hidden = true;
      setLoadErr(String((err && err.message) || err));
    });
  }

  function focusIssue(n) {
    const ui = window.__bitbotIssueCardUi;
    if (ui && typeof ui.focus === "function") ui.focus(n);
    setView("chats");
  }

  /* 第 212 轮（A26）：需求台只占主区。
     用户反馈「怎么把左侧顶部都占据了」—— 第 209 轮把侧栏整块让位给 #sb-issues，
     搜索 / 新建 / Bot / 群组 / 会话列表全被顶掉。现在左侧栏始终是会话栏，
     需求列表与详情都住在主区 #issues-main；#sb-issues 只留作隐藏兜底节点，
     不再显示，也不再隐藏侧栏里的任何块。 */
  /* 左轨选中态跟视图走：需求台是第三个「域」（data-app-domain="issues"）。
     以前只有「对话 / 指挥台」两个域，进出需求台都不碰 data-app-domain ⇒
     进了需求台，左轨还亮着「对话」。这里所有进出路径（轨道、卡片直达、
     用它开聊、返回按钮）统一把当前域同步回 #app-rail。 */
  function syncRailCurrent(want) {
    try {
      const railNow = document.getElementById("app-rail");
      if (!railNow) return;
      const d = want === "issues" ? "issues" : (document.body.classList.contains("cmd-view") ? "command" : "chat");
      if (railNow.getAttribute("data-app-domain") === d) return;
      railNow.setAttribute("data-app-domain", d);
      try { document.body.setAttribute("data-app-domain", d); } catch (_) {}
      const api = window.__bitbotCommand;
      if (api && typeof api.appRailRender === "function") api.appRailRender();
    } catch (_) { /* ignore */ }
  }

  /* 需求视图占满主区：右栏（群资料 / 对话详情 / 电脑 / 能力）如果还开着，
     会从右边挤窄需求台，而且展示的是背后那个群的资料。进需求台先收起、记住
     是哪一栏，回会话再恢复；走 setPanel 这个唯一写点，不另起状态。 */
  let panelBeforeIssues = "";
  function syncRightPanelForIssues(want) {
    const ctx = window.__appRailCtx;
    if (!ctx || typeof ctx.setPanel !== "function") return;
    if (want === "issues") {
      const cur = typeof ctx.panel === "function" ? String(ctx.panel() || "none") : (document.body.dataset.panel || "none");
      if (cur && cur !== "none") {
        panelBeforeIssues = cur;
        try { ctx.setPanel("none"); } catch (_) { /* 栏收不了也不挡切视图 */ }
      }
    } else if (panelBeforeIssues) {
      const restore = panelBeforeIssues;
      panelBeforeIssues = "";
      const canRestore = restore !== "room" || !!(ctx.room && ctx.room());
      if (canRestore) { try { ctx.setPanel(restore); } catch (_) { /* ignore */ } }
    }
  }

  function setView(view) {
    const want = view === "issues" ? "issues" : "chats";
    syncRightPanelForIssues(want);
    agents.dataset.view = "chats";
    box.hidden = true;
    /* 右侧跟着走：需求视图下 #log / #composer 让位给 #issues-main，
       否则点「需求台」只是换了左栏，右边还挂着上一个会话的空态。 */
    document.body.classList.toggle("v16-issues-view", want === "issues");
    if (imMain) imMain.hidden = want !== "issues";
    if (want === "issues" && imDetailPack) closeIssueDetail();
    /* 外层主题表里有 `body.grok-ui... #composer{display:flex!important}`，
       普通 CSS 压不住（第 69 轮同样的坑），这里一律走内联 !important。 */
    /* 工作台条挂在输入框外、群聊时一直显示；需求视图下它不属于这里，
       不一起让位会在需求台底部露出一条「看见板 · 现在没有稿件」。 */
    for (const sel of ["#v16-sub", "#log", "#composer", "#cfg-strip", "#to-bottom", "#content-workbench-strip"]) {
      for (const el of document.querySelectorAll(sel)) {
        if (want === "issues") el.style.setProperty("display", "none", "important");
        else el.style.removeProperty("display");
      }
    }
    /* 顶栏中间写的是「当前对象」：需求视图下它不是某个 Bot，是需求台本身。 */
    const pillNameEl = document.querySelector("#bot-pill .bot-pill-name");
    if (pillNameEl) {
      if (want === "issues") {
        if (!pillNameEl.dataset.origName) pillNameEl.dataset.origName = pillNameEl.textContent;
        pillNameEl.textContent = (window.t && typeof window.t === "function") ? window.t("imTitle") : "需求台";
        const av = document.querySelector("#bot-pill .bot-pill-avatar");
        if (av && !av.dataset.origGlyph) {
          av.dataset.origGlyph = av.textContent || " ";
          av.textContent = "☰";
        }
      } else if (pillNameEl.dataset.origName) {
        pillNameEl.textContent = pillNameEl.dataset.origName;
        delete pillNameEl.dataset.origName;
        const av2 = document.querySelector("#bot-pill .bot-pill-avatar");
        if (av2 && av2.dataset.origGlyph !== undefined) {
          av2.textContent = av2.dataset.origGlyph === " " ? "" : av2.dataset.origGlyph;
          delete av2.dataset.origGlyph;
        }
      }
    }
    if (want === "issues") renderMain(lastIssues);
    /* 顶栏由 v16 那侧按「有没有群」算出来：切进/切出需求台都得让它重算，
       否则进需求台后标题还挂着群名（或回来时标题是空的）。 */
    if (typeof window.__v16SyncIdentity === "function") {
      try { window.__v16SyncIdentity(); } catch (_) {}
    }
    setTitle((window.t && typeof window.t === "function")
      ? window.t("sbTitleConversations")
      : CHAT_TITLE.cn);
    if (poll) { clearInterval(poll); poll = null; }
    if (want === "issues") {
      load();
      poll = setInterval(load, 5000);
    }
    syncRailCurrent(want);
  }

  /* 进入需求台视图（统一入口）：指挥台和需求台互斥，先把指挥台收掉；
     keepDomain=true 让域由 setView 的 syncRailCurrent 统一写。 */
  function enterDesk() {
    try {
      const cmd = window.__bitbotCommand;
      if (cmd && typeof cmd.close === "function") cmd.close(true);
    } catch (_) {}
    setView("issues");
  }

  /* 第 124 轮（走查 F-08）：说明里让用户「去对话说一句」，这里就给一颗真入口。 */
  const imGoChat = document.getElementById("im-go-chat");
  if (imGoChat) imGoChat.addEventListener("click", () => {
    setView("chats");
    const ta = document.getElementById("text");
    if (ta) { try { ta.focus(); } catch (_) {} }
  });
  /* 只认轨道里的那颗「对话」按钮；#app-rail 自己也带 data-app-domain，
     宽泛的 [data-app-domain="chat"] 会先匹配到 nav / body，绑错节点。 */
  const chatRail = document.querySelector('#app-rail .app-rail-item[data-app-domain="chat"]');
  if (chatRail) chatRail.addEventListener("click", () => {
    setView("chats");
    /* 收起态点「对话」= 回到会话列表：顺手把侧栏展开，少一颗专门的按钮。 */
    if (document.body.dataset.sidebar === "collapsed" && typeof window.__bbSetSidebarHidden === "function") {
      window.__bbSetSidebarHidden(false);
    }
  });

  const back = document.getElementById("sbi-back");
  if (back) back.addEventListener("click", () => setView("chats"));

  /* 第 212 轮（A26）：需求台在的时候侧栏仍是会话栏 —— 点侧栏里的会话 / Bot / 群组 /
     搜索 / 新建，就是要离开需求台回会话，这里统一兜住（捕获阶段，先切视图再执行原动作）。 */
  if (agents) agents.addEventListener("click", (e) => {
    if (!document.body.classList.contains("v16-issues-view")) return;
    const t = e.target;
    if (!t || typeof t.closest !== "function") return;
    const hit = t.closest(".sess-row,[data-session-id],#sess-new,#sidebar-search-toggle,#sidebar-search-row,#bot-list [data-agent-id],#room-list [data-room-id],#room-list .room-row");
    if (hit) setView("chats");
  }, true);

  /* 已关折叠：同一个按钮开合，展开时按时间倒序铺满整列 */
  if (imClosedBtn) imClosedBtn.addEventListener("click", () => {
    imClosedOpen = !imClosedOpen;
    renderMain(lastIssues);
  });

  const refresh = document.getElementById("sbi-refresh");
  if (refresh) refresh.addEventListener("click", load);

  const browser = document.getElementById("sbi-browser");
  if (browser) browser.addEventListener("click", () => {
    const base = runtimeBase();
    if (!base) return;
    if (window.bitbot && typeof window.bitbot.openExternal === "function") window.bitbot.openExternal(base + "/issue-desk/");
    else window.open(base + "/issue-desk/", "_blank");
  });

  const fromDraft = document.getElementById("issue-from-draft");
  if (fromDraft) fromDraft.addEventListener("click", () => {
    const t = document.getElementById("text");
    const text = (t && t.value ? t.value : "").trim();
    const ui = window.__bitbotIssueCardUi;
    if (ui && typeof ui.fromDraft === "function") ui.fromDraft(text);
  });

  /* 「看全部」还要能从别处打开 —— 保持旧入口，但开的是侧栏视图，不是浮层。 */
  /* detail(n)：从对话里的需求卡跳进需求台的某张单详情（先切视图再取单；
     取单期间列表照常渲染，取到后 openIssueDetail 会占住主区）。 */
  /* 第 136 轮（G-03）：别的 <script> 作用域也能真正切视图（「用它开聊」从需求台回来）。 */
  window.__bitbotSetView = setView;
  window.__bitbotIssueDeskUi = {
    open: enterDesk,
    close: () => setView("chats"),
    reload: load,
    detail: (n) => {
      const num = Number(n);
      if (!num) return;
      enterDesk();
      openIssueDetail(num);
    },
  };
})();
