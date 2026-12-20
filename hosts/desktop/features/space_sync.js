/* space_sync.js — 多端数据仓库（GitHub 私有仓）连接面：侧栏状态条 + 设置 → 数据仓库（第 235 轮，ADR 0018 P2）。
 *
 * 只经 window.bitbot.space.sync 与主进程通信（第 234 轮 IPC 域）；不改 app_main.js：
 *   - 在 #settings-tabs 动态加一个「数据仓库」页签，在 #settings-anchors 后加 #st-space 面板；
 *   - 在侧栏底部（#sidebar-footer 的 .bb-split 前）加同步状态条 #space-sync-strip；
 *   - 其它页签被点时自动收起本面板（capture 监听）；设置面板重新打开时复位（MutationObserver）。
 * 文案全部走 window.t() + i18n_dict.js 三语；令牌输入框只提交给主进程，不在本地保存、不回显。
 */
(function () {
  const SB = window.bitbot && window.bitbot.space && window.bitbot.space.sync;
  if (!SB) return;

  const T = (k, p) => {
    try {
      if (typeof window.t === "function") return window.t(k, p);
    } catch (_) { /* ignore */ }
    return k;
  };
  const ERR_KEY = {
    token_missing: "spaceSyncErrTokenMissing",
    token_invalid: "spaceSyncErrTokenInvalid",
    forbidden: "spaceSyncErrForbidden",
    no_write: "spaceSyncErrNoWrite",
    network: "spaceSyncErrNetwork",
    manifest_invalid: "spaceSyncErrManifest",
    not_connected: "spaceSyncErrNotConnected",
  };
  const errKey = (code) => {
    if (ERR_KEY[code]) return ERR_KEY[code];
    if (code === "clone_failed" || code === "fetch_failed" || code === "git_failed") return "spaceSyncErrNetwork";
    if (code === "push_rejected" || code === "pull_conflict") return "spaceSyncConflictHint";
    return "spaceSyncErrGeneric";
  };

  let st = null;        // 主进程 status() 结果
  let busy = "";        // "" | "load" | "connect" | "sync" | "disconnect"
  let errKeyNow = "";   // i18n key
  let noticeKey = "";   // i18n key
  let wantSpace = false;

  function el(tag, cls) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    return n;
  }
  function text(node, s) {
    if (s !== undefined && s !== null) node.textContent = String(s);
    return node;
  }
  function timeText(iso) {
    if (!iso) return "";
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return String(iso);
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      return hh + ":" + mm;
    } catch (_) { return String(iso); }
  }

  /* ---------- 挂载 ---------- */
  function ensureStrip() {
    if (document.getElementById("space-sync-strip")) return;
    const footer = document.getElementById("sidebar-footer");
    if (!footer) return;
    const btn = el("button", "space-sync-strip");
    btn.type = "button";
    btn.id = "space-sync-strip";
    btn.setAttribute("data-state", "idle");
    const dot = el("span", "space-sync-dot");
    dot.setAttribute("aria-hidden", "true");
    const tx = el("span", "space-sync-strip-tx");
    tx.id = "space-sync-strip-tx";
    btn.appendChild(dot);
    btn.appendChild(tx);
    btn.addEventListener("click", () => openSpaceTab());
    const split = footer.querySelector(".bb-split");
    if (split && split.parentElement === footer) footer.insertBefore(btn, split);
    else footer.appendChild(btn);
  }

  function ensureTabAndPane() {
    if (document.getElementById("st-space")) return;
    const tabs = document.getElementById("settings-tabs");
    const panel = document.getElementById("settings-panel");
    if (!tabs || !panel) return;
    const tab = el("button", "settings-tab-btn");
    tab.type = "button";
    tab.setAttribute("data-stab", "space");
    tab.id = "settings-tab-space";
    tab.textContent = T("tabSpaceRepo");
    tab.addEventListener("click", () => activateSpaceTab());
    const adv = document.getElementById("settings-adv-toggle");
    tabs.insertBefore(tab, adv && adv.parentElement === tabs ? adv : null);
    const pane = el("div", "settings-tab settings-tab-pane");
    pane.id = "st-space";
    pane.style.display = "none";
    const anchors = document.getElementById("settings-anchors");
    if (anchors && anchors.parentElement) anchors.parentElement.insertBefore(pane, anchors.nextSibling);
    else panel.appendChild(pane);
    tabs.addEventListener("click", (ev) => {
      const b = ev.target && ev.target.closest ? ev.target.closest(".settings-tab-btn") : null;
      if (b && b.dataset && b.dataset.stab !== "space") {
        pane.style.display = "none";
        tab.classList.remove("active");
      }
    }, true);
  }

  function setTabActive(on) {
    const tab = document.getElementById("settings-tab-space");
    if (tab) tab.classList.toggle("active", Boolean(on));
    if (!on) {
      const pane = document.getElementById("st-space");
      if (pane) pane.style.display = "none";
    }
  }

  function activateSpaceTab() {
    const pane = document.getElementById("st-space");
    if (!pane) return;
    const panel = document.getElementById("settings-panel");
    if (panel) panel.querySelectorAll(".settings-tab, .settings-tab-pane").forEach((n) => { n.style.display = "none"; });
    pane.style.display = "block";
    document.querySelectorAll("#settings-tabs .settings-tab-btn").forEach((b) => b.classList.toggle("active", b.dataset && b.dataset.stab === "space"));
    render();
    refresh();
  }

  function openSpaceTab() {
    wantSpace = true;
    try {
      if (typeof window.__bitbotOpenSettings === "function") window.__bitbotOpenSettings(document.getElementById("space-sync-strip"));
      else {
        const p = document.getElementById("settings-panel");
        if (p) p.style.display = "flex";
      }
    } catch (_) { /* ignore */ }
    activateSpaceTab();
  }

  function watchPanel() {
    const panel = document.getElementById("settings-panel");
    if (!panel || typeof MutationObserver !== "function") return;
    new MutationObserver(() => {
      const open = panel.style.display && panel.style.display !== "none";
      if (!open) return;
      if (wantSpace) { wantSpace = false; return; }
      setTabActive(false);
      render();
      refresh();
    }).observe(panel, { attributes: true, attributeFilter: ["style"] });
  }

  /* ---------- 数据 ---------- */
  async function refresh() {
    if (!st) { busy = busy || "load"; render(); }
    try {
      const res = await SB.status();
      st = res && res.ok ? res : { ok: false, connected: false, mode: "local-only" };
      if (!res || !res.ok) errKeyNow = "spaceSyncErrStatus";
    } catch (_) {
      st = { ok: false, connected: false, mode: "local-only" };
      errKeyNow = "spaceSyncErrStatus";
    }
    busy = busy === "load" ? "" : busy;
    render();
  }

  async function doConnect() {
    if (busy) return;
    const input = document.getElementById("space-sync-token");
    const token = input ? String(input.value || "").trim() : "";
    if (!token) { errKeyNow = "spaceSyncErrTokenMissing"; noticeKey = ""; render(); return; }
    busy = "connect"; errKeyNow = ""; noticeKey = ""; render();
    let res = null;
    try { res = await SB.connect({ token }); } catch (_) { res = { ok: false, code: "unknown" }; }
    busy = "";
    if (res && res.ok) {
      if (input) input.value = "";
      noticeKey = res.pull && res.pull.ok === false ? "spaceSyncPullWarn" : "spaceSyncConnectedOk";
      errKeyNow = "";
    } else {
      errKeyNow = errKey(res && res.code);
      noticeKey = "";
    }
    await refresh();
  }

  async function doSync() {
    if (busy) return;
    busy = "sync"; errKeyNow = ""; noticeKey = ""; render();
    let res = null;
    try { res = await SB.now(); } catch (_) { res = { ok: false, error: "unknown" }; }
    busy = "";
    if (res && res.ok) { noticeKey = "spaceSyncSyncedAt"; errKeyNow = ""; }
    else { errKeyNow = errKey(res && (res.error || res.code)); noticeKey = ""; }
    await refresh();
  }

  async function doDisconnect() {
    if (busy) return;
    busy = "disconnect"; errKeyNow = ""; noticeKey = ""; render();
    try { await SB.disconnect(); } catch (_) { /* 即使 IPC 失败也重读真实状态 */ }
    busy = "";
    st = null;
    await refresh();
  }

  function stripInfo() {
    if (!st || !st.ok) return { state: "warn", text: T("spaceSyncNeedsAttention") };
    if (!st.connected) return { state: "idle", text: T("spaceSyncLocalOnly") };
    if (st.conflict || st.lastError) return { state: "warn", text: T("spaceSyncNeedsAttention") };
    return { state: "ok", text: st.lastSyncAt ? T("spaceSyncSyncedAt", { t: timeText(st.lastSyncAt) }) : T("spaceSyncConnectedBadge") };
  }

  function renderStrip() {
    const btn = document.getElementById("space-sync-strip");
    const tx = document.getElementById("space-sync-strip-tx");
    if (!btn || !tx) return;
    const info = stripInfo();
    btn.setAttribute("data-state", info.state);
    tx.textContent = info.text;
    btn.setAttribute("title", info.text);
    btn.setAttribute("aria-label", T("tabSpaceRepo") + " · " + info.text);
  }

  function msgNode(kind, key) {
    const n = el("div", "space-sync-msg");
    n.setAttribute("data-kind", kind);
    n.setAttribute("role", "status");
    n.textContent = T(key);
    return n;
  }

  function renderPane() {
    const pane = document.getElementById("st-space");
    if (!pane) return;
    const body = el("div", "space-sync-body");
    const title = el("div", "st-title");
    title.textContent = T("spaceSyncTitle");
    body.appendChild(title);
    const lead = el("p", "space-sync-lead");
    lead.textContent = T("spaceSyncLead");
    body.appendChild(lead);

    const okStatus = st && st.ok;
    const connected = Boolean(okStatus && st.connected);
    const info = stripInfo();

    /* 状态卡 */
    const card = el("div", "space-sync-card");
    const row = el("div", "space-sync-row");
    const badge = el("span", "space-sync-badge");
    badge.setAttribute("data-state", info.state);
    badge.textContent = connected ? T("spaceSyncConnectedBadge") : T("spaceSyncLocalOnly");
    row.appendChild(badge);
    card.appendChild(row);

    if (!okStatus) {
      const h = el("p", "space-sync-hint");
      h.textContent = T("spaceSyncErrStatus");
      card.appendChild(h);
    } else if (!connected) {
      const h = el("p", "space-sync-hint");
      h.textContent = T("spaceSyncLocalHint");
      card.appendChild(h);
    } else {
      const dl = el("dl", "space-sync-meta");
      const add = (k, v) => { const dt = el("dt"); dt.textContent = T(k); const dd = el("dd"); dd.textContent = v; dl.appendChild(dt); dl.appendChild(dd); };
      add("spaceSyncRepoLabel", String(st.fullName || ""));
      add("spaceSyncDeviceLabel", String(st.deviceId || ""));
      add("spaceSyncLastSyncLabel", st.lastSyncAt ? timeText(st.lastSyncAt) : T("spaceSyncNever"));
      card.appendChild(dl);
      if (st.conflict || st.lastError) {
        const ch = el("p", "space-sync-hint");
        ch.textContent = T(st.conflict ? "spaceSyncConflictHint" : "spaceSyncErrNetwork");
        card.appendChild(ch);
      }
      const acts = el("div", "space-sync-actions");
      const nowBtn = el("button", "bb-btn bb-btn-sm bb-btn-primary");
      nowBtn.type = "button";
      nowBtn.id = "space-sync-now";
      nowBtn.disabled = Boolean(busy);
      nowBtn.textContent = busy === "sync" ? T("spaceSyncSyncing") : T("spaceSyncSyncNow");
      nowBtn.addEventListener("click", doSync);
      const offBtn = el("button", "bb-btn bb-btn-sm");
      offBtn.type = "button";
      offBtn.id = "space-sync-disconnect";
      offBtn.disabled = Boolean(busy);
      offBtn.textContent = busy === "disconnect" ? T("spaceSyncDisconnecting") : T("spaceSyncDisconnect");
      offBtn.addEventListener("click", doDisconnect);
      acts.appendChild(nowBtn);
      acts.appendChild(offBtn);
      card.appendChild(acts);
      const dh = el("p", "space-sync-hint");
      dh.textContent = T("spaceSyncDisconnectHint");
      card.appendChild(dh);
    }
    body.appendChild(card);

    /* 引导卡（未连接时） */
    if (okStatus && !connected) {
      const guide = el("div", "space-sync-card space-sync-card-guide");
      const gt = el("div", "space-sync-card-title");
      gt.textContent = T("spaceSyncGuideTitle");
      guide.appendChild(gt);
      const ol = el("ol", "space-sync-steps");
      for (const k of ["spaceSyncStep1", "spaceSyncStep2", "spaceSyncStep3", "spaceSyncStep4", "spaceSyncStep5"]) {
        const li = el("li");
        li.textContent = T(k);
        ol.appendChild(li);
      }
      guide.appendChild(ol);
      const link = el("a", "space-sync-link");
      link.href = "https://github.com/settings/personal-access-tokens/new";
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = T("spaceSyncLinkGithub");
      guide.appendChild(link);
      const label = el("label", "space-sync-label");
      label.setAttribute("for", "space-sync-token");
      label.textContent = T("spaceSyncTokenLabel");
      guide.appendChild(label);
      const input = el("input", "space-sync-token");
      input.type = "password";
      input.id = "space-sync-token";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.setAttribute("placeholder", T("spaceSyncTokenPh"));
      input.disabled = Boolean(busy);
      guide.appendChild(input);
      const guard = el("div", "space-sync-guard");
      guard.textContent = T("spaceSyncTokenGuard");
      guide.appendChild(guard);
      const acts = el("div", "space-sync-actions");
      const connBtn = el("button", "bb-btn bb-btn-sm bb-btn-primary");
      connBtn.type = "button";
      connBtn.id = "space-sync-connect";
      connBtn.disabled = Boolean(busy);
      connBtn.textContent = busy === "connect" ? T("spaceSyncConnecting") : T("spaceSyncConnectBtn");
      connBtn.addEventListener("click", doConnect);
      acts.appendChild(connBtn);
      guide.appendChild(acts);
      body.appendChild(guide);
    }

    if (errKeyNow) body.appendChild(msgNode("err", errKeyNow));
    else if (noticeKey) body.appendChild(msgNode("ok", noticeKey));

    const oldInput = pane.querySelector("#space-sync-token");
    const keepToken = oldInput && !connected ? oldInput.value : "";
    pane.replaceChildren(body);
    if (keepToken) {
      const ni = pane.querySelector("#space-sync-token");
      if (ni) ni.value = keepToken;
    }
  }

  function render() {
    ensureStrip();
    ensureTabAndPane();
    renderStrip();
    renderPane();
  }

  function boot() {
    ensureStrip();
    ensureTabAndPane();
    watchPanel();
    render();
    refresh();
    window.addEventListener("bitbot:lang", () => {
      const tab = document.getElementById("settings-tab-space");
      if (tab) tab.textContent = T("tabSpaceRepo");
      render();
    });
    window.__spaceSyncRefresh = refresh;
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();