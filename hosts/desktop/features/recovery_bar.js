/* recovery_bar.js — 崩溃/强制退出后的恢复提示条（原 index.html 内联脚本块，第 152 轮外移）。
 * 只经 window.bitbot.recovery 与人交互。 */
/* 第 138 轮（G-08）：崩溃/强制退出后的恢复提示条。
   不打断当前页面：顶部一条轻提示「已恢复，刚才那轮中断，可以接着跑」，可去上次群聊/会话，
   也可点「知道了」收起来。 */
(function () {
  const R = window.bitbot && window.bitbot.recovery;
  if (!R) return;
  let cur = null;
  let bar = null;
  const T = (k) => { try { return typeof window.t === "function" ? window.t(k) : k; } catch (_) { return k; } };
  function ensureBar() {
    if (bar && document.body.contains(bar)) return bar;
    bar = document.createElement("div");
    bar.id = "recovery-bar";
    bar.className = "recovery-bar";
    bar.hidden = true;
    const txt = document.createElement("div");
    txt.className = "recovery-text";
    txt.id = "recovery-text";
    const acts = document.createElement("div");
    acts.className = "recovery-acts";
    const go = document.createElement("button");
    go.type = "button";
    go.className = "bb-btn bb-btn-sm bb-btn-primary";
    go.id = "recovery-go";
    go.textContent = T("recoveryResume");
    go.addEventListener("click", () => resume());
    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = "bb-btn bb-btn-sm";
    ok.id = "recovery-ok";
    ok.textContent = T("recoveryLater");
    ok.addEventListener("click", () => hide());
    acts.appendChild(go);
    acts.appendChild(ok);
    bar.appendChild(txt);
    bar.appendChild(acts);
    // 第 167 轮：横幅从 fixed 顶中浮层改成正文列流内一条（排在聊天头下面），
    // 不再盖住聊天头身份块。找不到 #main/#v16-chat-head 时退回 body 兜底。
    const mainEl = document.getElementById("main");
    const headEl = document.getElementById("v16-chat-head");
    if (mainEl && headEl && headEl.parentElement === mainEl) {
      mainEl.insertBefore(bar, headEl.nextSibling);
    } else if (mainEl) {
      mainEl.insertBefore(bar, mainEl.firstChild);
    } else {
      document.body.appendChild(bar);
    }
    return bar;
  }
  function hide() {
    cur = null;
    if (bar) bar.hidden = true;
    try { R.dismiss && R.dismiss(); } catch (_) {}
  }
  function show(info, live) {
    cur = info || {};
    const b = ensureBar();
    const txt = b.querySelector("#recovery-text");
    if (txt) txt.textContent = T(live ? "recoveryChildTitle" : "recoveryTitle");
    const go = b.querySelector("#recovery-go");
    if (go) go.style.display = (cur.active_room || cur.active_session) ? "" : "none";
    b.hidden = false;
  }
  async function resume() {
    const info = cur;
    if (!info) return;
    hide();
    try {
      if (info.active_room && typeof window.__bitbotOpenRoom === "function" && window.bitbot.rooms && typeof window.bitbot.rooms.list === "function") {
        const rv = await window.bitbot.rooms.list();
        const list = rv && rv.ok ? ((rv.rooms && rv.rooms.rooms) || rv.rooms) : null;
        const rm = Array.isArray(list) ? list.find((r) => r && String(r.id) === String(info.active_room)) : null;
        if (rm) { window.__bitbotOpenRoom(rm); return; }
      }
      if (info.active_session && window.bitbot.sessions && typeof window.bitbot.sessions.setActive === "function") {
        await window.bitbot.sessions.setActive(info.active_session);
        /* 侧栏会话行带着 data-session-id：直接点回它，比 reload 更稳（reload 会按
           localStorage 里 lastRoom 又落回群聊）。找不到这一行才退回 reload。 */
        try {
          const sid = String(info.active_session).replace(/"/g, '\\"');
          const row = document.querySelector('.sess-row[data-session-id="' + sid + '"]');
          if (row) { row.click(); return; }
        } catch (_) {}
        try { location.reload(); return; } catch (_) {}
      }
    } catch (_) { /* 回不去就留在当前页，不报错弹窗 */ }
  }
  try {
    if (R.onNotice) R.onNotice((payload) => { if (payload && payload.kind === "child_recovered") show(cur || {}, true); });
  } catch (_) {}
  const boot = () => {
    if (typeof R.take !== "function") return;
    R.take().then((info) => { if (info && info.crashed) show(info, false); }).catch(() => {});
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
