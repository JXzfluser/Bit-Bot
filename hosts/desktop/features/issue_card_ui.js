/* issue_card_ui.js — 对话里的需求卡（原 index.html 内联脚本块，第 152 轮外移）。
 * 只负责「长什么样」与「建单后状态跟着走」；口径/识别在 ../shared/issue_card.js。 */
/* 第 58 轮：对话里的需求卡。
   口径（识别 / 草稿 / 状态摘要）在 ../shared/issue_card.js；
   这里只负责「长什么样」和「建单后状态跟着走」。
   一条硬规矩：卡片不是页面的缩略图 —— 建单是点卡片上的按钮，读完状态就把人放走。 */
(function () {
  const I = window.__bitbotIssueCard;
  if (!I) return;

  const style = document.createElement("style");
  style.textContent = [
    /* 第 94 轮：卡和消息列、输入卡同一条 704px 中轴（原来 margin 左右 0 ⇒ 贴左：
       1126 的主区里卡在 334、消息在 522、输入卡在 525 —— 同一个对话三种左边）。 */
    ".bb-icard{width:100%;max-width:var(--content-max,720px);margin:10px auto 14px;border:1px solid var(--line);border-radius: var(--radius-md,12px);background:var(--surface);padding:10px 12px;display:flex;flex-direction:column;gap:6px}",
    ".bb-icard[data-open='0'] .bic-input{display:none}",
    ".bb-icard[data-open='0'] .bic-label{display:none}",
    /* 第 116 轮（新用户走查 NU-03）：默认收成一行，但「建单 / 忽略」留在原地可点；
       「修改」才展开表单。表单不再每轮抢在回复前面盖住对话。 */
    ".bb-icard:not([data-open='0']) .bic-edit{display:none}",
    ".bic-edit{margin-left:2px;border:0;background:transparent;color:var(--accent);cursor:pointer;font-size:var(--fs-13);padding:2px 4px;border-radius:6px}",
    ".bic-edit:hover{background:var(--hover,var(--input-bg))}",
    /* 挂上单之后草稿表单就死了：标题/正文输入框与标签不许再露（即便 open 被翻开）。 */
    ".bb-icard[data-has-issue]:not([data-has-issue='0']) .bic-input{display:none}",
    ".bb-icard[data-has-issue]:not([data-has-issue='0']) .bic-label{display:none}",
    ".bic-head{display:flex;align-items:center;gap:8px;font-size:var(--text-sm,13px);color:var(--muted)}",
    ".bic-title-tag{flex:0 0 auto;white-space:nowrap;font-weight: var(--fw-600);color:var(--ink);background:var(--hover,var(--input-bg));border-radius:var(--radius-pill,999px);padding:2px 8px;font-size:var(--fs-12);line-height:var(--lh-16)}",
    ".bic-head .bic-head-info{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}",
    ".bic-x{margin-left:0;border:0;background:transparent;color:var(--muted);cursor:pointer;font-size: var(--fs-13);line-height: 1}",
    ".bic-label{font-size:var(--text-sm,13px);color:var(--muted)}",
    ".bb-icard input.bic-title{width:100%;border:1px solid var(--line);border-radius: var(--radius-md);background:var(--input-bg);color:var(--ink);padding:7px 9px;font-size:var(--text-sm,13px)}",
    ".bb-icard textarea.bic-body{width:100%;min-height:74px;resize:vertical;border:1px solid var(--line);border-radius: var(--radius-md);background:var(--input-bg);color:var(--ink);padding:7px 9px;font-size:var(--text-sm,13px);font-family:inherit}",
    ".bic-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
    ".bic-btn{border:1px solid var(--line);background:var(--bg0);color:var(--ink);border-radius:var(--radius-pill,999px);padding:4px 12px;font-size:var(--text-sm,13px);cursor:pointer}",
    ".bic-btn.bic-primary{background:var(--accent);color:var(--accent-ink);border-color:var(--accent)}",
    ".bic-state{font-size:var(--text-sm,13px);color:var(--muted)}",
    ".bic-hint{flex-basis:100%;font-size:var(--fs-12);color:var(--muted);line-height:var(--lh-16)}",
    /* 第 302 轮：折叠态只留一行信息 + 两个动作，说明收进「需求卡」标签的 title；
       点「修改」展开表单后才显示这行解释，减少对话里的卡片占位。 */
    ".bb-icard[data-open='0'] .bic-hint{display:none}",
    ".bic-state.is-bad{color:var(--danger)}",
    ".bic-detail{font-size:var(--text-sm,13px);color:var(--ink);display:flex;flex-direction:column;gap:3px}",
    ".bic-detail code{background:var(--code-bg);border-radius: var(--radius-md);padding:0 4px;font-size: var(--fs-12)}",
    /* 「在 GitHub 打开」是自己一行的小链接：.bic-detail 是 flex 列，按钮默认 stretch
       成 674px 通栏、字居中 —— 像一枚被拉宽的按钮。靠左、按字宽站住。 */
    ".bic-more{align-self:flex-start;border:0;background:transparent;color:var(--accent);cursor:pointer;font-size:var(--text-sm,13px);padding:0}",
    ".bic-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px}",
    ".bic-out{margin:6px 0 0;padding:6px 8px;border-radius: var(--radius-md);background:var(--input-bg);color:var(--muted);font-size: var(--fs-12);line-height: var(--lh-20);white-space:pre-wrap}",
    ".bic-act{border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius: var(--radius-md);padding:4px 10px;font-size:var(--text-sm,13px);cursor:pointer}",
    ".bic-act.is-primary{border-color:var(--accent);color:var(--accent)}",
    ".bic-act[disabled]{opacity:.55;cursor:progress}",
    ".bic-chip{flex:0 0 auto;white-space:nowrap;border-radius: var(--radius-pill);padding:1px 8px;font-size: var(--fs-12);line-height: var(--lh-20);border:1px solid var(--line);color:var(--muted)}",
    ".bic-chip[hidden]{display:none}",
    ".bic-chip[data-st='building']{border-color:color-mix(in srgb,var(--warn,#a06a00) 45%,var(--line));color:var(--warn,#a06a00)}",
    ".bic-chip[data-st='done']{color:var(--muted)}",
    ".bic-chip[data-st='review']{border-color:color-mix(in srgb,#7a5bd6 45%,var(--line));color:#6a4bc4}",
    /* 第 100 轮：最近一条进展（类型点 + 一句话 + 时间/耗时），配色与需求台历程同一套 */
    ".bic-last{display:flex;align-items:center;gap:6px;font-size: var(--fs-13);color:var(--muted);min-width:0}",
    ".bic-last .bic-last-t{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".bic-last .bic-last-m{flex:0 0 auto;font-variant-numeric:tabular-nums;opacity:.8}",
    ".bic-last .bic-last-m::before{content:\"·\";margin-right:6px;opacity:.6}",
    ".bic-dot{flex:0 0 auto;width:6px;height:6px;border-radius: 50%;background:var(--muted);opacity:.5}",
    ".bic-dot[data-k='planned']{background:#95a3cc;opacity:1}",
    ".bic-dot[data-k='claimed']{background:#d9a441;opacity:1}",
    ".bic-dot[data-k='closed']{background:#3f7a52;opacity:1}",
  ].join("");
  document.head.appendChild(style);

  /* 卡片文案走全局字典：这里必须用别名 tr —— IIFE 内 `t` 会被输入框变量遮蔽，
     58 轮写 t(...) 时按钮一点就 Uncaught TypeError: t is not a function（卡没反应）。 */
  function tr(key, params) { return (typeof window.t === "function") ? window.t(key, params) : key; }

  /* 第 100 轮：卡片上的时间与耗时，口径与需求台详情一致（本机时区 MM-DD HH:mm / 分钟·小时）。 */
  function bicFmt(iso) {
    const raw = String(iso || "");
    const d = new Date(raw);
    if (!raw || isNaN(d.getTime())) return "";
    const p2 = (n) => String(n).padStart(2, "0");
    return p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes());
  }
  function bicSpent(a, b) {
    const t1 = new Date(String(a || "")).getTime();
    const t2 = new Date(String(b || "")).getTime();
    if (!t1 || !t2 || t2 < t1) return "";
    const m = Math.round((t2 - t1) / 60000);
    if (m < 1) return "<1 分钟";
    if (m < 60) return m + " 分钟";
    const h = Math.floor(m / 60);
    return h + " 小时" + (m % 60 ? " " + (m % 60) + " 分" : "");
  }

  function rt() {
    const b = window.bitbot || {};
    const r = b.runtime || null;
    const local = b.issueDesk || null;
    let on = false;
    try { on = !!(r && typeof r.info === "function" && (r.info() || {}).enabled); } catch (_) { on = false; }
    if (on && r && typeof r.call === "function") return r;
    if (local && typeof local.call === "function") return local;
    return r;
  }
  function connected() {
    const b = window.bitbot || {};
    const r = b.runtime;
    try { if (r && typeof r.info === "function" && r.info().enabled) return true; } catch (_) {}
    return !!(b.issueDesk && typeof b.issueDesk.call === "function");
  }
  function logEl() { return document.getElementById("log"); }

  /* 第 101 轮：挂过的需求卡按「哪个对话」记在本地（bitbot.issueCards.v1）。
     reload / 切回这个对话时挂回来；「从对话里收起」（dismissCard）会把它从记录里删掉，
     收起过的不再回来。只存单号与时间，不存标题正文 —— 真相永远从 issue.get 读。 */
  const CARD_STORE = "bitbot.issueCards.v1";
  function cardKey() {
    try { return (typeof window.__bitbotChatKey === "function" && window.__bitbotChatKey()) || "default"; }
    catch (_) { return "default"; }
  }
  function readCardStore() {
    try {
      const raw = localStorage.getItem(CARD_STORE);
      const o = raw ? JSON.parse(raw) : {};
      return (o && typeof o === "object" && !Array.isArray(o)) ? o : {};
    } catch (_) { return {}; }
  }
  function writeCardStore(o) {
    try { localStorage.setItem(CARD_STORE, JSON.stringify(o)); } catch (_) { /* 隐私模式忽略 */ }
  }
  function rememberCard(num) {
    const n = Number(num); if (!n) return;
    const all = readCardStore();
    const key = cardKey();
    const list = Array.isArray(all[key]) ? all[key].filter((e) => Number(e && e.num) !== n) : [];
    list.push({ num: n, at: new Date().toISOString() });
    all[key] = list.slice(-30);
    writeCardStore(all);
  }
  function forgetCard(num) {
    const n = Number(num); if (!n) return;
    const all = readCardStore();
    const key = cardKey();
    if (!Array.isArray(all[key])) return;
    const next = all[key].filter((e) => Number(e && e.num) !== n);
    if (next.length) all[key] = next; else delete all[key];
    writeCardStore(all);
  }
  function node(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  /* 一张卡：head（谁说的）+ 可改的标题/正文 + 建单/忽略 + 状态详情。 */
  function buildCard(draft) {
    const wrap = node("div", "bb-icard");
    wrap.dataset.open = "0";
    wrap.dataset.hasIssue = "0";

    const head = node("div", "bic-head");
    const tag = node("span", "bic-title-tag", "需求卡");
    tag.title = tr("issueCardChoiceHint");
    head.appendChild(tag);
    const draftTitle = String((draft && draft.title) || "").trim();
    const headInfo = node("span", "bic-head-info", draftTitle ? "需求：" + draftTitle : "识别到一条需求 · 确认后建单（不代你点）");
    if (draft && draft.body) headInfo.title = String(draft.body);
    head.appendChild(headInfo);
    /* 第 94 轮：状态只写一处。挂上单之后它是头里的一颗胶囊（已关 / 开发中 / 待接），
       原来脚上一行「#56 · 已关」+ 详情再一行「状态：已关」，同一件事说两遍。 */
    const chip = node("span", "bic-chip");
    chip.hidden = true;
    head.appendChild(chip);
    const x = node("button", "bic-x", "×");
    x.type = "button";
    x.title = "收起这张卡";
    head.appendChild(x);
    const edit = node("button", "bic-edit", "修改");
    edit.type = "button";
    edit.title = "展开修改标题和正文";
    edit.addEventListener("click", () => {
      wrap.dataset.open = wrap.dataset.open === "0" ? "1" : "0";
      if (wrap.dataset.open === "1") { try { t.focus(); } catch (_) {} }
    });
    head.appendChild(edit);
    wrap.appendChild(head);

    const tLabel = node("div", "bic-label", "标题（一句话说清要什么）");
    const t = node("input", "bic-title bic-input");
    t.type = "text";
    t.maxLength = 120;
    t.value = (draft && draft.title) || "";
    const bLabel = node("div", "bic-label", "正文（现在的样子 → 想要的样子，越具体越少来回）");
    const b = node("textarea", "bic-body bic-input");
    b.rows = 3;
    b.maxLength = 4000;
    b.value = (draft && draft.body) || "";
    wrap.appendChild(tLabel);
    wrap.appendChild(t);
    wrap.appendChild(bLabel);
    wrap.appendChild(b);

    const foot = node("div", "bic-foot");
    const create = node("button", "bic-btn bic-primary", "建单");
    create.type = "button";
    const drop = node("button", "bic-btn", "忽略");
    drop.type = "button";
    const state = node("span", "bic-state", "");
    foot.appendChild(create);
    foot.appendChild(drop);
    foot.appendChild(state);
    /* 第 139 轮（第七轮小文案）：两个按钮各是什么意思，写在同一行，不用猜。 */
    const choiceHint = node("span", "bic-hint", tr("issueCardChoiceHint"));
    foot.appendChild(choiceHint);
    wrap.appendChild(foot);

    /* 建单之后的操作面：界面里就能开工、关单，不用回终端。 */
    const actions = node("div", "bic-actions");
    actions.hidden = true;
    const actClaim = node("button", "bic-act is-primary", "开工（认领 + 施工单）");
    actClaim.type = "button";
    const actClose = node("button", "bic-act", "关单（现跑门禁取证）");
    actClose.type = "button";
    const actNote = node("span", "bic-state", "");
    actions.appendChild(actClaim);
    actions.appendChild(actClose);
    actions.appendChild(actNote);
    wrap.appendChild(actions);

    const detail = node("div", "bic-detail");
    detail.hidden = true;
    wrap.appendChild(detail);

    /* 关单失败的原因要留在卡上：detail 每次 tick 都会重建，
       所以失败输出单独存一份，由 renderDetail 负责贴回去。 */
    let lastIssue = null;
    let lastOut = "";
    let curSt = "";

    let poll = null;
    let num = 0;
    function stop() { if (poll) { clearInterval(poll); poll = null; } }
    function say(text, bad) {
      state.textContent = text || "";
      state.classList.toggle("is-bad", !!bad);
    }
    /* 挂上单之后：状态进头的胶囊（data-st 只管颜色），草稿那一脚（建单/忽略）收起。 */
    function showState(st) {
      chip.textContent = (st && st.text) || "";
      chip.dataset.st = (st && st.key) || "";
      chip.hidden = !chip.textContent;
      foot.hidden = true;
      foot.querySelectorAll(".bic-btn").forEach((b) => { b.hidden = true; });
      curSt = (st && st.key) || "";
      /* 第 99 轮：已关的卡，× 是「从对话里收起」（本地摘掉，不回写、不动需求台）；
         在办/草稿仍是折叠或丢弃。title 跟着说人话，免得以为 × 会关单。 */
      x.title = curSt === "done" ? tr("issueCardDismiss") : "收起这张卡";
    }

    /* 从对话流里摘掉这张卡：只动当前 DOM，不关单、不删数据、不回写 GitHub。
       单子仍在需求台「已关」里，点得回来。 */
    function dismissCard() { if (num) forgetCard(num); stop(); wrap.remove(); }

    function renderDetail(issue) {
      detail.hidden = false;
      while (detail.firstChild) detail.removeChild(detail.firstChild);
      for (const line of I.summary(issue)) {
        /* 「状态：已关」在头里胶囊上；详情只留出处行（分工 / 施工单 / 证据）。 */
        if (/^状态：/.test(line)) continue;
        const row = node("div", "");
        row.textContent = line;
        detail.appendChild(row);
      }
      /* 第 100 轮：最近一条进展（类型点 + 一句话 + 时间 · 全程耗时）—— 在对话里知道这单刚发生了什么；
         完整「历程」留在需求台详情（下面那颗「在需求台查看」直达）。只取 head，原文（full）放 title。 */
      const tl = Array.isArray(issue && issue.timeline) ? issue.timeline.slice().sort((a, b) => String(a.at).localeCompare(String(b.at))) : [];
      const last = tl.length ? tl[tl.length - 1] : null;
      if (last) {
        const row = node("div", "bic-last");
        const dot = node("span", "bic-dot");
        dot.dataset.k = last.kind || "note";
        row.appendChild(dot);
        const t = node("span", "bic-last-t", tr("issueCardLatest") + " · " + (last.head || "") + (last.commit ? " " + String(last.commit).slice(0, 8) : ""));
        row.appendChild(t);
        if (last.full && last.full !== last.head) row.title = last.full;
        const tail = [];
        const when = bicFmt(last.at);
        if (when) tail.push(when);
        const spent = bicSpent(issue.created_at, issue.closed_at);
        if (spent) tail.push("全程 " + spent);
        if (tail.length) row.appendChild(node("span", "bic-last-m", tail.join(" · ")));
        detail.appendChild(row);
      }
      if (issue && issue.number) {
        /* 第 99 轮：卡里能直达需求台那张单的详情 —— 收起卡之后，人知道去哪儿找它。 */
        const inDesk = node("button", "bic-more", tr("issueCardInDesk"));
        inDesk.type = "button";
        inDesk.addEventListener("click", () => {
          const desk = window.__bitbotIssueDeskUi;
          if (desk && typeof desk.detail === "function") desk.detail(Number(issue.number));
        });
        detail.appendChild(inDesk);
      }
      if (issue && issue.url && !(I && typeof I.isContentIssue === "function" && I.isContentIssue(issue))) {
        const open = node("button", "bic-more", "在 GitHub 打开");
        open.type = "button";
        open.addEventListener("click", () => {
          if (window.bitbot && typeof window.bitbot.openExternal === "function") window.bitbot.openExternal(issue.url);
        });
        detail.appendChild(open);
      }
      if (lastOut) detail.appendChild(node("pre", "bic-out", lastOut));
      /* 只剩空壳就不占位（flex gap 会把空 div 也算出一格）。 */
      detail.hidden = !detail.childElementCount;
    }

    function tick() {
      const r = rt();
      if (!r || typeof r.call !== "function" || !num) return;
      r.call("issue.get", num).then((res) => {
        if (!res || !res.ok || !res.issue) return;
        lastIssue = res.issue;
        renderDetail(res.issue);
        if (res.issue.title) headInfo.textContent = "#" + num + " · " + res.issue.title;
        const st = I.stateOf(res.issue);
        showState(st);
        renderActions(st);
        if (st.key === "done") stop();
      }).catch(() => {});
    }

    create.addEventListener("click", () => {
      const title = String(t.value || "").trim();
      const body = String(b.value || "").trim();
      if (!title) { say("标题还空着", true); t.focus(); return; }
      if (body.length < 12) { say("正文太薄：写清「从什么样变成什么样」再建单", true); b.focus(); return; }
      if (!connected()) {
        /* 没连上就直说，不假装建了：卡还在，字没丢。 */
        say("现在还没连上，稍等一下再试（字还在，不会丢）", true);
        return;
      }
      create.disabled = true;
      say("在建单…");
      /* 慢网时 GitHub 那一趟可能十几秒。别让人以为没点着去连点 —— 15s 后换成一句话说明，
         建完仍然自动补成 #号。 */
      let slowTimer = setTimeout(() => { say(tr("issueCardSlow")); }, 15000);
      const clearSlow = () => { if (slowTimer) { clearTimeout(slowTimer); slowTimer = null; } };
      rt().call("issue.open", title, body).then((res) => {
        clearSlow();
        create.disabled = false;
        if (!res || !res.ok || !res.number) {
          say("没建成：" + ((res && res.error) || "unknown") + "（字还在，可以再试）", true);
          return;
        }
        num = res.number;
        wrap.dataset.open = "0";
        wrap.dataset.hasIssue = String(num);
        rememberCard(num);
        showState({ key: "queued", text: "已建，等巡检接" });
        renderActions({ key: "queued" });
        tick();
        poll = setInterval(tick, 5000);
      }).catch((err) => {
        clearSlow();
        create.disabled = false;
        say("没建成：" + String((err && err.message) || err), true);
      });
    });

    /* 状态决定「现在能做什么」：待接/已分工 → 开工；开发中 → 关单；已关 → 不给按钮。 */
    function renderActions(st) {
      const key = st && st.key;
      actions.hidden = key === "done" || !key;
      actClaim.hidden = !(key === "queued" || key === "planned");
      actClose.hidden = key !== "building";
      if (key === "done") actNote.textContent = tr("issueCardClosed");
    }

    actClaim.addEventListener("click", () => {
      if (!num) return;
      if (!connected()) { actNote.textContent = tr("issueCardNoRuntime"); return; }
      actClaim.disabled = true;
      actNote.textContent = tr("issueCardClaiming");
      rt().call("issue.claim", num, "ui").then((res) => {
        actClaim.disabled = false;
        if (!res || !res.ok) { actNote.textContent = tr("issueCardClaimFailed", { err: (res && res.error) || "unknown" }); return; }
        actNote.textContent = tr("issueCardClaimed");
        tick();
      }).catch((err) => { actClaim.disabled = false; actNote.textContent = tr("issueCardClaimFailed", { err: String((err && err.message) || err) }); });
    });

    actClose.addEventListener("click", () => {
      if (!num) return;
      if (!connected()) { actNote.textContent = tr("issueCardNoRuntime"); return; }
      actClose.disabled = true;
      /* 关单要现跑全量门禁：先把人话说明白，别让人以为卡死了。 */
      actNote.textContent = tr("issueCardClosing");
      rt().call("issue.close", num).then((res) => {
        actClose.disabled = false;
        if (!res || !res.ok) {
          /* 失败要能自证：把「哪条证据没过」最后一行直接摆在卡上，全文放进详情，
             否则界面只会说「没过」，人还得回终端重跑一遍才知道为什么。 */
          const lines = String((res && res.out) || "").split("\n").map((x) => x.trim()).filter(Boolean);
          /* 服务端把「哪条没过」结构化带回来了（gate_red:prove_x / eval_missing:x）。
             优先点名那几条；拿不到 codes 才退回输出的末行。 */
          const codes = (res && Array.isArray(res.codes)) ? res.codes : [];
          const named = codes.map((c) => String(c).replace(/^gate_red:/, "").replace(/^eval_missing:/, ""));
          const why = named.length ? named.join(", ") : (lines.length ? lines[lines.length - 1] : ((res && res.error) || "unknown"));
          actNote.textContent = (res && res.error === "evidence_rejected")
            ? tr("issueCardCloseRejected", { why })
            : tr("issueCardCloseFailed", { err: why });
          if (lines.length) {
            lastOut = lines.slice(-8).join("\n");
            detail.hidden = false;
            renderDetail(lastIssue || {});
          }
          tick();
          return;
        }
        actNote.textContent = tr("issueCardClosedOk");
        tick();
      }).catch((err) => { actClose.disabled = false; actNote.textContent = tr("issueCardCloseFailed", { err: String((err && err.message) || err) }); });
    });

    drop.addEventListener("click", () => dismissCard());
    x.addEventListener("click", () => {
      if (wrap.dataset.hasIssue === "0") { dismissCard(); return; }
      /* 已关：× = 从对话里收起（摘掉这张卡，单还在需求台）；在办：× 仍然只是折叠。 */
      if (curSt === "done") { dismissCard(); return; }
      wrap.dataset.open = wrap.dataset.open === "0" ? "1" : "0";
    });

    /* 跟进一张已经存在的单：不新建、不填字，直接把状态挂上来。
       为的是「先在别处提过，再回到对话里看/推进」这条路不断。 */
    wrap.__attach = (n) => {
      const num0 = Number(n);
      if (!num0) return;
      num = num0;
      wrap.dataset.open = "0";
      wrap.dataset.hasIssue = String(num0);
      rememberCard(num0);
      headInfo.textContent = "#" + num0;
      showState({ key: "", text: "#" + num0 });
      renderActions({ key: "queued" });
      tick();
      stop();
      poll = setInterval(tick, 5000);
    };

    return wrap;
  }

  function appendCard(draft, opts) {
    const log = logEl();
    if (!log) return null;
    const card = buildCard(draft);
    /* 第 302 轮：自动挂出的需求卡跟着用户这句话走（贴在其后），不再落到助手
       「思考中」下面，看起来像另一个 Bot 插进回复链路；restore/focus 仍挂末尾。 */
    const users = opts && opts.afterUser && log.querySelectorAll ? log.querySelectorAll(":scope > .msg.user") : [];
    const lastUser = users.length ? users[users.length - 1] : null;
    if (lastUser && lastUser.parentNode === log) log.insertBefore(card, lastUser.nextSibling);
    else log.appendChild(card);
    log.scrollTop = log.scrollHeight;
    return card;
  }

  function fromDraft(text) {
    const raw = String(text || "").trim();
    if (!raw) {
      appendCard({ title: "", body: "" });
      return;
    }
    appendCard(I.draftFromText(raw));
  }

  /* 从侧栏点一条需求：已经挂过就展开它，没挂过就建一张空卡再挂上。
     不新建单、不改状态 —— 只是把人送到那张卡上。 */
  function focus(n) {
    const num = Number(n);
    if (!num) return;
    const exist = document.querySelector('.bb-icard[data-has-issue="' + num + '"]');
    if (exist) {
      /* 已挂单的卡不翻草稿表单：只滚到它跟前，保持折叠。 */
      if (exist.dataset.hasIssue === "0") exist.dataset.open = "1";
      exist.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    const card = appendCard({ title: "", body: "" });
    if (card && typeof card.__attach === "function") card.__attach(num);
    card.dataset.open = "0";
  }

  /* 把当前对话记着的卡挂回来（reload / 切回该对话时由 restoreIssueCards 调）：
     已有同号的跳过（不堆第二张）；只挂单号，状态由 tick 从 issue.get 现读。 */
  function restore() {
    const log = logEl();
    if (!log) return 0;
    const all = readCardStore();
    const list = Array.isArray(all[cardKey()]) ? all[cardKey()] : [];
    let n = 0;
    for (const e of list) {
      const num = Number(e && e.num);
      if (!num) continue;
      if (document.querySelector('.bb-icard[data-has-issue="' + num + '"]')) continue;
      const card = appendCard({ title: "", body: "" });
      if (card && typeof card.__attach === "function") { card.__attach(num); n += 1; }
    }
    return n;
  }

  window.__bitbotIssueCardUi = { appendCard, fromDraft, focus, restore };

  /* 第 116 轮（走查 NU-09）：需求详情点「在对话里打开」要回到建单时那个会话，
     不是当前碰巧打开的那个（比如需求台是在群里打开的）。卡记录按对话键存了
     `s:<sessionId>`，这里按单号反查出源会话并切过去。 */
  async function openInChat(n) {
    const num = Number(n);
    if (!num) return;
    let sid = "";
    try {
      const all = readCardStore();
      for (const key of Object.keys(all)) {
        const list = Array.isArray(all[key]) ? all[key] : [];
        if (list.some((e) => Number(e && e.num) === num) && /^s:/.test(key)) {
          sid = key.slice(2);
          break;
        }
      }
    } catch (_) { sid = ""; }
    if (sid && sid !== "none") {
      try {
        if (typeof window.activateSessionById === "function") await window.activateSessionById(sid);
      } catch (_) { /* 切不过去时留在当前对话，卡仍会挂出来 */ }
    }
    focus(num);
  }
  window.__bitbotIssueCardUi.openInChat = openInChat;

  /* 识别：发送那一刻读一遍输入框（捕获阶段，赶在发送逻辑清空之前）。
     只做「多给一张卡」，不改发送行为 —— 卡可以忽略。 */
  function maybeFromComposer() {
    const t = document.getElementById("text");
    const raw = t ? String(t.value || "").trim() : "";
    if (!raw) return;
    /* 跟进一张已有的单：`#48` 或 `跟进 #48` —— 不新建，直接把状态挂到卡上。 */
    const ref = /^#(\d+)$/.exec(raw) || /^(?:跟进|打开|看看)\s*#?(\d+)$/.exec(raw);
    if (ref) {
      const n = Number(ref[1]);
      /* 同一张单只挂一张卡：已经挂过就把它折起亮一下，不再堆第二张。 */
      const exist = document.querySelector('.bb-icard[data-has-issue="' + n + '"]');
      if (exist) {
        exist.dataset.open = "0";
        exist.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return;
      }
      setTimeout(() => {
        const card = appendCard({ title: "", body: "" });
        if (card && typeof card.__attach === "function") card.__attach(n);
      }, 80);
      return;
    }
    if (!I.looksLikeRequest(raw)) return;
    /* 第 302 轮：普通 Bot 任务（如「帮我制作一个公众号贴图」「帮我写篇稿」）不自动弹需求卡；
       只有明确指向 BitBot 自身页面/功能/体验或显式提需求时才自动挂卡。 */
    if (typeof I.looksLikeProductRequest === "function" && !I.looksLikeProductRequest(raw)) return;
    /* 第 116 轮（走查 NU-03）：一次对话里已经有未处理的草稿卡 ⇒ 只更新它，不再叠第二张；
       已经有建好的卡（上一轮刚建单）而这句只是继续追问/要全文 ⇒ 不再自动弹新卡。 */
    const pending = document.querySelector('.bb-icard[data-has-issue="0"]');
    const issued = document.querySelector('.bb-icard:not([data-has-issue="0"])');
    if (issued && /^(请|继续|把|再|然后|另外|还有|给|直接|就按|好的|嗯)/.test(raw)) return;
    if (pending) {
      const d = I.draftFromText(raw);
      const ti = pending.querySelector("input.bic-title");
      const bo = pending.querySelector("textarea.bic-body");
      const hi = pending.querySelector(".bic-head-info");
      if (ti) ti.value = d.title;
      if (bo) bo.value = d.body;
      if (hi) { hi.textContent = d.title ? "需求：" + d.title : "识别到一条需求 · 确认后建单（不代你点）"; hi.title = d.body || ""; }
      pending.scrollIntoView({ block: "nearest", behavior: "smooth" });
      return;
    }
    setTimeout(() => appendCard(I.draftFromText(raw), { afterUser: true }), 80);
  }
  document.addEventListener("click", (e) => {
    const hit = e.target && e.target.closest ? e.target.closest("#send") : null;
    if (hit) maybeFromComposer();
  }, true);
  document.addEventListener("keydown", (e) => {
    const t = document.getElementById("text");
    if (!t || e.target !== t) return;
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    maybeFromComposer();
  }, true);
})();
