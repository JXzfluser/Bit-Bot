/* space_sync.js — 多端数据仓库（GitHub 私有仓）连接面 + 账号/成员/绑定仓库（第 235/238/239 轮，ADR 0018 P2）。
 *
 * 只经 window.bitbot.space.sync / window.bitbot.space.control 与主进程通信；不改 app_main.js：
 *   - 在 #settings-tabs 动态加一个「数据仓库」页签，在 #settings-anchors 后加 #st-space 面板；
 *   - 在侧栏底部（#sidebar-footer 的 .bb-split 前）加同步状态条 #space-sync-strip；
 *   - 其它页签被点时自动收起本面板（capture 监听）；设置面板重新打开时复位（MutationObserver）。
 * 文案全部走 window.t() + i18n_dict.js 三语；令牌输入框只提交给主进程，不在本地保存、不回显。
 */
(function () {
  const SB = window.bitbot && window.bitbot.space && window.bitbot.space.sync;
  const CT = window.bitbot && window.bitbot.space && window.bitbot.space.control;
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
    if (code === "clone_failed" || code === "fetch_failed" || code === "git_failed" || code === "sync_failed") return "spaceSyncErrNetwork";
    if (code === "busy") return "spaceSyncBusy";
    if (code === "push_rejected" || code === "pull_conflict") return "spaceSyncConflictHint";
    return "spaceSyncErrGeneric";
  };
  const ACCT_ERR_KEY = {
    invalid_invite: "spaceSyncErrInvalidInvite",
    weak_password: "spaceSyncErrWeakPassword",
    name_taken: "spaceSyncErrNameTaken",
    name_required: "spaceSyncErrNameRequired",
    invalid_credentials: "spaceSyncErrInvalidCredentials",
    too_many_auth_failures: "spaceSyncErrTooMany",
    bad_repo: "spaceSyncErrBadRepo",
    repo_not_found: "spaceSyncErrRepoNotFound",
    github_unreachable: "spaceSyncErrControlNetwork",
    owner_only: "spaceSyncErrOwnerOnly",
    device_id_required: "spaceSyncErrDeviceMissing",
    device_not_found: "spaceSyncErrDeviceMissing",
    cannot_revoke_current_device: "spaceSyncErrRevokeCurrent",
    last_owner_device: "spaceSyncErrRevokeLastOwner",
    scope_required: "spaceSyncErrOwnerOnly",
    not_connected: "spaceSyncErrNotConnected",
    unauthorized: "spaceSyncErrSessionExpired",
    network: "spaceSyncErrControlNetwork",
  };
  const acctErrKeyOf = (code) => ACCT_ERR_KEY[code] || "spaceSyncErrGeneric";

  let st = null;        // 主进程 sync.status() 结果
  let ctl = null;       // 主进程 control.status() 结果
  let busy = "";        // "" | "load" | "connect" | "sync" | "disconnect" | "join" | "login" | "invite" | "bind"
  let errKeyNow = "";   // i18n key（数据仓库连接）
  let noticeKey = "";   // i18n key（数据仓库连接）
  let noticeParams = null; // 需要插值的提示参数（如本轮同步上传/收到条数）
  let acctErrKey = "";  // i18n key（账号）
  let acctNoticeKey = ""; // i18n key（账号）
  let acctMode = "login"; // "login" | "join"
  let inviteInfo = null;  // { code, expiresAt }
  let boundRepo = "";     // 最近一次绑定成功的仓库
  let membersList = null; // 远端成员列表（null = 尚未取到）
  let accountDevices = []; // 控制面已登录设备（与成员列表同一份只读快照，用于远程控制面板的账号条）
  let membersErrKey = ""; // 成员列表读取失败时的 i18n key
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
  /* 第 240 轮真机走查修复：grok-ui 外壳下旧 #sidebar-footer 整块 display:none，挂在里面的状态条不可见（0×0）。
     现在优先挂进真实可见的 BotArk 侧栏底栏 #ark-sb-footer（齿轮右侧、手机/引导图标左侧）；旧外壳仍回退旧位置。 */
  function mountStrip(btn) {
    const ark = document.getElementById("ark-sb-footer");
    if (ark) {
      const settings = document.getElementById("ark-sb-settings");
      if (settings && settings.parentElement === ark) ark.insertBefore(btn, settings.nextSibling);
      else ark.insertBefore(btn, ark.firstChild);
      return true;
    }
    const footer = document.getElementById("sidebar-footer");
    if (!footer) return false;
    const split = footer.querySelector(".bb-split");
    if (split && split.parentElement === footer) footer.insertBefore(btn, split);
    else footer.appendChild(btn);
    return true;
  }

  function ensureStrip() {
    const ark = document.getElementById("ark-sb-footer");
    const existing = document.getElementById("space-sync-strip");
    if (existing) {
      /* 若启动时先落进旧底栏、后来 BotArk 底栏才出现，就搬过去（同一节点，监听不丢）。 */
      if (ark && existing.parentElement !== ark) mountStrip(existing);
      return;
    }
    const btn = el("button", "space-sync-strip");
    btn.type = "button";
    btn.id = "space-sync-strip";
    btn.setAttribute("data-state", "idle");
    const dot = el("span", "space-sync-dot");
    dot.setAttribute("aria-hidden", "true");
    const av = el("span", "space-sync-avatar");
    av.id = "space-sync-avatar";
    av.setAttribute("aria-hidden", "true");
    av.hidden = true;
    const tx = el("span", "space-sync-strip-tx");
    tx.id = "space-sync-strip-tx";
    /* 第 245 轮：已登录多端账号时，底栏直接显示头像首字 + 昵称 + 角色（此前只有「多端同步 · 时间」，
       用户看不出账号是谁）。未登录时这些节点隐藏，退回同步状态文案。 */
    const role = el("span", "space-sync-strip-role");
    role.id = "space-sync-strip-role";
    role.hidden = true;
    btn.appendChild(dot);
    btn.appendChild(av);
    btn.appendChild(tx);
    btn.appendChild(role);
    btn.addEventListener("click", () => openSpaceTab());
    mountStrip(btn);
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
    if (CT) {
      try {
        const r = await CT.status();
        ctl = r && r.ok ? r : { ok: false, connected: false };
      } catch (_) {
        ctl = { ok: false, connected: false };
      }
    }
    /* 已登录控制面时顺手取远端成员列表（只读；失败不阻塞主流程，只在卡片里给一句人话）。 */
    if (ctl && ctl.connected && CT && typeof CT.members === "function") {
      try {
        const mr = await CT.members();
        if (mr && mr.ok) {
          membersList = Array.isArray(mr.members) ? mr.members : [];
          accountDevices = Array.isArray(mr.devices) ? mr.devices : [];
          membersErrKey = "";
        } else {
          membersList = null;
          accountDevices = [];
          const mc = mr && (mr.code || mr.error);
          membersErrKey = mc === "unauthorized" ? "spaceSyncErrSessionExpired" : mc === "not_connected" ? "spaceSyncErrNotConnected" : "spaceSyncMembersFail";
        }
      } catch (_) {
        membersList = null;
        membersErrKey = "spaceSyncMembersFail";
      }
    } else {
      membersList = null;
      accountDevices = [];
      membersErrKey = "";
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
    if (res && res.ok) {
      /* 第 241 轮：同步现在是双向的（本机对话 ⇄ 私有仓），完成时直说传了几条、收到几条。
         第 249 轮：0/0 时不再让人误以为「什么都没发生」，改为说明本机对话已全部在空间里。 */
      const up = Number(res.pushedMessages) || 0;
      const down = Number(res.mergedMessages) || 0;
      if (up === 0 && down === 0) {
        noticeKey = "spaceSyncSyncedUpToDate";
        noticeParams = { local: Number(res.localSessions) || 0 };
      } else {
        noticeKey = "spaceSyncSyncedCounts";
        noticeParams = { up, down };
      }
      errKeyNow = "";
    } else { errKeyNow = errKey(res && (res.error || res.code)); noticeKey = ""; noticeParams = null; }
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

  function valOf(id) {
    const n = document.getElementById(id);
    return n ? String(n.value || "").trim() : "";
  }
  function rawOf(id) {
    const n = document.getElementById(id);
    return n ? String(n.value || "") : "";
  }

  async function doAccountSubmit() {
    if (busy || !CT) return;
    const isJoin = acctMode === "join";
    const code = valOf("space-acct-code");
    const name = valOf("space-acct-name");
    const password = rawOf("space-acct-pass");
    const deviceName = valOf("space-acct-device");
    if (isJoin && !code) { acctErrKey = "spaceSyncErrCodeMissing"; acctNoticeKey = ""; render(); return; }
    if (!name) { acctErrKey = "spaceSyncErrNameRequired"; acctNoticeKey = ""; render(); return; }
    if (!password) { acctErrKey = "spaceSyncErrPasswordMissing"; acctNoticeKey = ""; render(); return; }
    busy = isJoin ? "join" : "login";
    acctErrKey = "";
    acctNoticeKey = "";
    render();
    let res = null;
    try {
      res = isJoin
        ? await CT.join({ code, name, password, deviceName: deviceName || undefined })
        : await CT.login({ name, password, deviceName: deviceName || undefined });
    } catch (_) { res = { ok: false, code: "unknown" }; }
    busy = "";
    if (res && res.ok) {
      acctNoticeKey = isJoin ? "spaceSyncJoinedOk" : "spaceSyncLoggedInOk";
      acctErrKey = "";
    } else {
      acctErrKey = acctErrKeyOf(res && (res.code || res.error));
      acctNoticeKey = "";
    }
    await refresh();
  }

  async function doInvite() {
    if (busy || !CT) return;
    busy = "invite";
    acctErrKey = "";
    acctNoticeKey = "";
    render();
    let res = null;
    try { res = await CT.invite({}); } catch (_) { res = { ok: false, code: "unknown" }; }
    busy = "";
    if (res && res.ok && res.code) {
      inviteInfo = { code: String(res.code), expiresAt: res.expires_at || null };
      acctErrKey = "";
    } else {
      acctErrKey = acctErrKeyOf(res && (res.code || res.error));
      inviteInfo = null;
    }
    render();
  }

  /* 第 252 轮：owner 移除已登记设备（吊销令牌；当前设备与最后一名 owner 的设备由服务端拒绝）。 */
  async function doRevokeDevice(deviceId) {
    if (busy || !CT || !deviceId) return;
    busy = "revokeDevice";
    acctErrKey = "";
    acctNoticeKey = "";
    render();
    let res = null;
    try {
      res = typeof CT.revokeDevice === "function"
        ? await CT.revokeDevice({ id: deviceId })
        : { ok: false, code: "unsupported" };
    } catch (_) { res = { ok: false, code: "unknown" }; }
    busy = "";
    if (res && res.ok) {
      acctNoticeKey = "spaceSyncDeviceRevokedOk";
      acctErrKey = "";
    } else {
      acctErrKey = acctErrKeyOf(res && (res.code || res.error));
      acctNoticeKey = "";
    }
    await refresh();
  }

  async function doBindRepo() {
    if (busy || !CT) return;
    const repo = valOf("space-bind-repo");
    const cb = document.getElementById("space-bind-private");
    const allowPrivate = Boolean(cb && cb.checked);
    if (!repo) { acctErrKey = "spaceSyncErrRepoMissing"; acctNoticeKey = ""; render(); return; }
    busy = "bind";
    acctErrKey = "";
    acctNoticeKey = "";
    render();
    let res = null;
    try { res = await CT.bindRepo({ repo, allowPrivate }); } catch (_) { res = { ok: false, code: "unknown" }; }
    busy = "";
    if (res && res.ok) {
      boundRepo = String(res.repo || repo);
      acctNoticeKey = res.verified === false ? "spaceSyncBoundPrivateOk" : "spaceSyncBoundOk";
      acctErrKey = "";
    } else {
      acctErrKey = acctErrKeyOf(res && (res.code || res.error));
      acctNoticeKey = "";
    }
    render();
  }

  /* 退出账号：只清这台电脑上的控制面登录，不动已连接的数据仓库（GitHub 令牌/仓库/分支保持）。 */
  async function doLogout() {
    if (busy || !CT) return;
    busy = "logout";
    acctErrKey = "";
    acctNoticeKey = "";
    render();
    let res = null;
    try {
      res = typeof CT.logout === "function" ? await CT.logout() : { ok: false, code: "unsupported" };
    } catch (_) { res = { ok: false, code: "unknown" }; }
    busy = "";
    if (res && res.ok) {
      inviteInfo = null;
      boundRepo = "";
      membersList = null;
      membersErrKey = "";
      acctNoticeKey = "spaceSyncLoggedOutOk";
      acctErrKey = "";
    } else {
      acctErrKey = acctErrKeyOf(res && (res.code || res.error));
      acctNoticeKey = "";
    }
    await refresh();
  }

  /* 设置页里几个输入框在重绘时要保住用户已填的值（密码框等）。 */
  const FORM_IDS = ["space-sync-token", "space-acct-code", "space-acct-name", "space-acct-pass", "space-acct-device", "space-bind-repo"];
  function captureForm() {
    const o = {};
    for (const id of FORM_IDS) {
      const n = document.getElementById(id);
      if (n && n.value) o[id] = n.value;
    }
    const cb = document.getElementById("space-bind-private");
    if (cb && cb.checked) o["space-bind-private"] = true;
    return o;
  }
  function restoreForm(pane, o) {
    for (const id of Object.keys(o)) {
      const n = pane.querySelector("#" + id);
      if (!n) continue;
      if (id === "space-bind-private") n.checked = true;
      else n.value = o[id];
    }
  }

  function stripInfo() {
    const cs = ctl && ctl.ok && ctl.connected ? ctl : null;
    let state = "ok";
    let syncText = "";
    if (!st || !st.ok) { state = "warn"; syncText = T("spaceSyncNeedsAttention"); }
    else if (st.conflict || st.lastError) { state = "warn"; syncText = T("spaceSyncNeedsAttention"); }
    else if (!st.connected) { state = "idle"; syncText = T("spaceSyncLocalOnly"); }
    else syncText = st.lastSyncAt ? T("spaceSyncSyncedAt", { t: timeText(st.lastSyncAt) }) : T("spaceSyncConnectedBadge");
    if (cs) {
      const name = String(cs.name || "").trim();
      const role = T(cs.role === "owner" ? "spaceSyncRoleOwner" : "spaceSyncRoleMember");
      return {
        state,
        text: name || role,
        avatar: name ? name.slice(0, 1).toUpperCase() : "",
        role,
        title: (name ? name + " · " : "") + role + " · " + syncText,
      };
    }
    return { state, text: syncText, avatar: "", role: "", title: syncText };
  }

  function renderStrip() {
    const btn = document.getElementById("space-sync-strip");
    const tx = document.getElementById("space-sync-strip-tx");
    if (!btn || !tx) return;
    const info = stripInfo();
    const av = document.getElementById("space-sync-avatar");
    const role = document.getElementById("space-sync-strip-role");
    if (av) { av.hidden = !info.avatar; av.textContent = info.avatar; }
    if (role) { role.hidden = !info.role; role.textContent = info.role; }
    btn.setAttribute("data-state", info.state);
    tx.textContent = info.text;
    btn.setAttribute("title", info.title);
    btn.setAttribute("aria-label", T("tabSpaceRepo") + " · " + info.title);
  }

  function msgNode(kind, key, params) {
    const n = el("div", "space-sync-msg");
    n.setAttribute("data-kind", kind);
    n.setAttribute("role", "status");
    n.textContent = T(key, params || undefined);
    return n;
  }

  function inputEl(id, type, phKey, disabled, autocomplete) {
    const n = el("input", "space-sync-token");
    n.type = type;
    n.id = id;
    n.autocomplete = autocomplete || "off";
    n.spellcheck = false;
    n.setAttribute("placeholder", T(phKey));
    n.disabled = Boolean(disabled);
    return n;
  }
  function labelEl(forId, key) {
    const n = el("label", "space-sync-label");
    n.setAttribute("for", forId);
    n.textContent = T(key);
    return n;
  }

  function renderAccountCard() {
    if (!CT) return null;
    const cs = ctl && ctl.ok ? ctl : null;
    const connected = Boolean(cs && cs.connected);
    const card = el("div", "space-sync-card");
    const title = el("div", "space-sync-card-title");
    title.textContent = T("spaceSyncAccountTitle");
    card.appendChild(title);

    if (!connected) {
      const hint = el("p", "space-sync-hint");
      hint.textContent = T("spaceSyncAccountHint");
      card.appendChild(hint);

      const seg = el("div", "space-sync-seg");
      seg.setAttribute("role", "tablist");
      const mkMode = (mode, id, key) => {
        const b = el("button", "space-sync-seg-btn");
        b.type = "button";
        b.id = id;
        b.setAttribute("data-active", acctMode === mode ? "1" : "0");
        b.setAttribute("aria-selected", acctMode === mode ? "true" : "false");
        b.textContent = T(key);
        b.disabled = Boolean(busy);
        b.addEventListener("click", () => {
          if (acctMode === mode || busy) return;
          acctMode = mode;
          acctErrKey = "";
          render();
        });
        return b;
      };
      seg.appendChild(mkMode("login", "space-acct-mode-login", "spaceSyncModeLogin"));
      seg.appendChild(mkMode("join", "space-acct-mode-join", "spaceSyncModeJoin"));
      card.appendChild(seg);

      if (acctMode === "join") {
        card.appendChild(labelEl("space-acct-code", "spaceSyncCodeLabel"));
        card.appendChild(inputEl("space-acct-code", "text", "spaceSyncCodePh", busy));
      }
      card.appendChild(labelEl("space-acct-name", "spaceSyncNameLabel"));
      card.appendChild(inputEl("space-acct-name", "text", "spaceSyncNamePh", busy, "username"));
      card.appendChild(labelEl("space-acct-pass", "spaceSyncPasswordLabel"));
      card.appendChild(inputEl("space-acct-pass", "password", "spaceSyncPasswordPh", busy, "current-password"));
      card.appendChild(labelEl("space-acct-device", "spaceSyncDeviceNameLabel"));
      card.appendChild(inputEl("space-acct-device", "text", "spaceSyncDevicePh", busy));
      const guard = el("div", "space-sync-guard");
      guard.textContent = T("spaceSyncAccountGuard");
      card.appendChild(guard);

      const acts = el("div", "space-sync-actions");
      const btn = el("button", "bb-btn bb-btn-sm bb-btn-primary");
      btn.type = "button";
      btn.id = "space-acct-submit";
      btn.disabled = Boolean(busy);
      const isJoin = acctMode === "join";
      btn.textContent = busy === "join" ? T("spaceSyncJoining") : busy === "login" ? T("spaceSyncLoggingIn") : (isJoin ? T("spaceSyncJoinBtn") : T("spaceSyncLoginBtn"));
      btn.addEventListener("click", doAccountSubmit);
      acts.appendChild(btn);
      card.appendChild(acts);
    } else {
      const isOwner = cs.role === "owner";
      const row = el("div", "space-sync-row");
      const badge = el("span", "space-sync-badge");
      badge.setAttribute("data-state", isOwner ? "ok" : "");
      badge.textContent = isOwner ? T("spaceSyncRoleOwner") : T("spaceSyncRoleMember");
      row.appendChild(badge);
      const who = el("span", "space-sync-who");
      who.textContent = String(cs.name || "");
      row.appendChild(who);
      card.appendChild(row);

      /* 空间成员（远端只读；哪个是自己用「你」标出，角色用徽章） */
      const mt = el("div", "space-sync-sub-title");
      mt.textContent = T("spaceSyncMembersTitle");
      card.appendChild(mt);
      if (membersList && membersList.length) {
        const list = el("div", "space-sync-members");
        list.id = "space-members-list";
        for (const m of membersList) {
          const mrow = el("div", "space-sync-member");
          const mrole = m && m.role === "owner" ? "owner" : "member";
          mrow.setAttribute("data-role", mrole);
          const nm = el("span", "space-sync-member-name");
          nm.textContent = String((m && m.name) || "");
          mrow.appendChild(nm);
          const isMe = cs.memberId ? Boolean(m && m.id === cs.memberId) : Boolean(cs.name && m && m.name === cs.name);
          if (isMe) {
            const you = el("span", "space-sync-you");
            you.textContent = T("spaceSyncYouTag");
            mrow.appendChild(you);
          }
          const rb = el("span", "space-sync-badge");
          rb.setAttribute("data-state", mrole === "owner" ? "ok" : "");
          rb.textContent = mrole === "owner" ? T("spaceSyncRoleOwner") : T("spaceSyncRoleMember");
          mrow.appendChild(rb);
          list.appendChild(mrow);
        }
        card.appendChild(list);
      } else {
        const mh = el("p", "space-sync-hint");
        mh.textContent = membersErrKey ? T(membersErrKey) : T("spaceSyncMembersLoading");
        card.appendChild(mh);
      }

      /* 已登记设备（第 252 轮）：owner 可移除其它设备；本机与已吊销设备只读。 */
      const dt = el("div", "space-sync-sub-title");
      dt.textContent = T("spaceSyncDevicesTitle");
      card.appendChild(dt);
      if (accountDevices && accountDevices.length) {
        const dlist = el("div", "space-sync-devices");
        dlist.id = "space-devices-list";
        for (const d of accountDevices) {
          if (!d || !d.id) continue;
          const drow = el("div", "space-sync-device" + (d.revoked ? " is-revoked" : ""));
          drow.setAttribute("data-device-id", String(d.id));
          const dn = el("span", "space-sync-device-name");
          dn.textContent = String(d.name || d.id);
          drow.appendChild(dn);
          if (cs.deviceId && d.id === cs.deviceId) {
            const cur = el("span", "space-sync-you");
            cur.textContent = T("spaceSyncDeviceCurrent");
            drow.appendChild(cur);
          }
          if (d.revoked) {
            const rb = el("span", "space-sync-badge is-revoked");
            rb.textContent = T("spaceSyncDeviceRevoked");
            drow.appendChild(rb);
          } else if (isOwner && d.id !== cs.deviceId) {
            const vb = el("button", "bb-btn bb-btn-sm bb-btn-danger-soft space-sync-device-act");
            vb.type = "button";
            vb.dataset.deviceId = String(d.id);
            vb.disabled = Boolean(busy);
            vb.textContent = T("spaceSyncDeviceRevokeBtn");
            let armed = false;
            vb.addEventListener("click", () => {
              if (!armed) {
                armed = true;
                vb.textContent = T("spaceSyncDeviceRevokeConfirm");
                vb.classList.add("is-armed");
                return;
              }
              doRevokeDevice(String(d.id));
            });
            drow.appendChild(vb);
          }
          dlist.appendChild(drow);
        }
        card.appendChild(dlist);
      } else {
        const dh = el("p", "space-sync-hint");
        dh.textContent = T("spaceSyncDevicesEmpty");
        card.appendChild(dh);
      }

      if (!isOwner) {
        const h = el("p", "space-sync-hint");
        h.textContent = T("spaceSyncMemberHint");
        card.appendChild(h);
      } else {
        const it = el("div", "space-sync-sub-title");
        it.textContent = T("spaceSyncInviteTitle");
        card.appendChild(it);
        const ih = el("p", "space-sync-hint");
        ih.textContent = T("spaceSyncInviteHint");
        card.appendChild(ih);
        const iacts = el("div", "space-sync-actions");
        const ib = el("button", "bb-btn bb-btn-sm");
        ib.type = "button";
        ib.id = "space-invite-btn";
        ib.disabled = Boolean(busy);
        ib.textContent = busy === "invite" ? T("spaceSyncInviting") : T("spaceSyncInviteBtn");
        ib.addEventListener("click", doInvite);
        iacts.appendChild(ib);
        card.appendChild(iacts);
        if (inviteInfo && inviteInfo.code) {
          const codeBox = el("div", "space-sync-code");
          codeBox.id = "space-invite-code";
          codeBox.textContent = inviteInfo.code;
          card.appendChild(codeBox);
          const once = el("p", "space-sync-hint");
          once.textContent = inviteInfo.expiresAt ? T("spaceSyncInviteOnce", { t: timeText(inviteInfo.expiresAt) }) : T("spaceSyncInviteOnceNoTime");
          card.appendChild(once);
        }

        const rt = el("div", "space-sync-sub-title");
        rt.textContent = T("spaceSyncBindRepoTitle");
        card.appendChild(rt);
        card.appendChild(labelEl("space-bind-repo", "spaceSyncRepoInputLabel"));
        card.appendChild(inputEl("space-bind-repo", "text", "spaceSyncRepoInputPh", busy));
        const privRow = el("label", "space-sync-check");
        const cb = el("input");
        cb.type = "checkbox";
        cb.id = "space-bind-private";
        cb.disabled = Boolean(busy);
        privRow.appendChild(cb);
        const pt = el("span");
        pt.textContent = T("spaceSyncPrivateCheck");
        privRow.appendChild(pt);
        card.appendChild(privRow);
        const bacts = el("div", "space-sync-actions");
        const bb = el("button", "bb-btn bb-btn-sm");
        bb.type = "button";
        bb.id = "space-bind-repo-btn";
        bb.disabled = Boolean(busy);
        bb.textContent = busy === "bind" ? T("spaceSyncBinding") : T("spaceSyncBindRepoBtn");
        bb.addEventListener("click", doBindRepo);
        bacts.appendChild(bb);
        card.appendChild(bacts);
        if (boundRepo) {
          const bh = el("p", "space-sync-hint");
          bh.textContent = T("spaceSyncBoundRepoLabel") + " · " + boundRepo;
          card.appendChild(bh);
        }
      }

      /* 本机登录（退出账号只清控制面登录，不动数据仓库连接） */
      const lt = el("div", "space-sync-sub-title");
      lt.textContent = T("spaceSyncSessionTitle");
      card.appendChild(lt);
      const lacts = el("div", "space-sync-actions");
      const lb = el("button", "bb-btn bb-btn-sm");
      lb.type = "button";
      lb.id = "space-acct-logout";
      lb.disabled = Boolean(busy);
      lb.textContent = busy === "logout" ? T("spaceSyncLoggingOut") : T("spaceSyncLogoutBtn");
      lb.addEventListener("click", doLogout);
      lacts.appendChild(lb);
      card.appendChild(lacts);
      const lh = el("p", "space-sync-hint");
      lh.textContent = T("spaceSyncLogoutHint");
      card.appendChild(lh);
    }
    if (acctErrKey) card.appendChild(msgNode("err", acctErrKey));
    else if (acctNoticeKey) card.appendChild(msgNode("ok", acctNoticeKey));
    return card;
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
      if (st.fullName) {
        const repoLink = el("a", "space-sync-link");
        repoLink.id = "space-sync-open-repo";
        repoLink.href = "https://github.com/" + encodeURI(String(st.fullName));
        repoLink.target = "_blank";
        repoLink.rel = "noopener noreferrer";
        repoLink.textContent = T("spaceSyncOpenRepo");
        card.appendChild(repoLink);
      }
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
    else if (noticeKey) body.appendChild(msgNode("ok", noticeKey, noticeParams));

    const acc = renderAccountCard();
    if (acc) body.appendChild(acc);

    const keep = captureForm();
    pane.replaceChildren(body);
    restoreForm(pane, keep);
  }

  /* 第 245 轮：设置 → 账户页签里的「多端账号」摘要卡。原来该页签只有「本机配置档案」，
     用户登录了空间账号也看不到自己是谁；这里给出头像/昵称/角色/仓库同步状态 + 管理入口。 */
  function ensureAccountSummary() {
    const acctPane = document.getElementById("st-account");
    if (!acctPane) return null;
    const existing = document.getElementById("space-account-summary");
    if (existing) return existing;
    const box = el("div", "space-account-summary");
    box.id = "space-account-summary";
    const title = acctPane.querySelector ? acctPane.querySelector(".st-title") : null;
    let ref = acctPane.firstChild || null;
    if (title && title.parentElement === acctPane) {
      const kids = Array.prototype.slice.call(acctPane.children || []);
      const idx = kids.indexOf(title);
      ref = idx >= 0 ? kids[idx + 1] || null : null;
    }
    acctPane.insertBefore(box, ref);
    return box;
  }

  function renderAccountSummary() {
    if (!CT) return;
    const box = ensureAccountSummary();
    if (!box) return;
    const cs = ctl && ctl.ok && ctl.connected ? ctl : null;
    const card = el("div", "space-account-card");
    const label = el("div", "space-account-title");
    label.textContent = T("spaceSyncAcctSummaryTitle");
    card.appendChild(label);
    const row = el("div", "space-account-row");
    const av = el("span", "space-account-avatar");
    av.setAttribute("aria-hidden", "true");
    const badge = el("span", "space-account-badge");
    const who = el("span", "space-account-name");
    if (cs) {
      const name = String(cs.name || "").trim();
      const isOwner = cs.role === "owner";
      av.textContent = (name || "?").slice(0, 1).toUpperCase();
      who.textContent = name || T(isOwner ? "spaceSyncRoleOwner" : "spaceSyncRoleMember");
      badge.setAttribute("data-state", isOwner ? "ok" : "");
      badge.textContent = T(isOwner ? "spaceSyncRoleOwner" : "spaceSyncRoleMember");
      row.appendChild(av);
      row.appendChild(who);
      row.appendChild(badge);
    } else {
      av.textContent = "?";
      who.textContent = T("spaceSyncAcctNotLoggedIn");
      row.appendChild(av);
      row.appendChild(who);
    }
    card.appendChild(row);
    const hint = el("p", "space-account-hint");
    if (!cs) {
      hint.textContent = T("spaceSyncAcctNoLoginHint");
    } else if (st && st.ok && st.connected) {
      const repo = String(st.fullName || "");
      hint.textContent = st.lastSyncAt
        ? T("spaceSyncAcctSyncedHint", { repo, t: timeText(st.lastSyncAt) })
        : T("spaceSyncAcctConnectedHint", { repo });
    } else {
      hint.textContent = T("spaceSyncAcctNoRepoHint");
    }
    card.appendChild(hint);
    const acts = el("div", "space-account-actions");
    const btn = el("button", "bb-btn bb-btn-sm");
    btn.type = "button";
    btn.id = "space-account-manage";
    btn.textContent = T(cs ? "spaceSyncAcctManage" : "spaceSyncAcctGoConnect");
    btn.addEventListener("click", openSpaceTab);
    acts.appendChild(btn);
    card.appendChild(acts);
    box.replaceChildren(card);
  }

  /* 第 246 轮：移动端远程控制弹窗此前只有本机配对状态与本地设备名册，完全看不出多端账号是谁，
     和「设置 → 账号与同步」像两套系统。这里在弹窗顶部插一条多端账号带：头像/昵称/角色 + 账号下
     已登录设备 + 直达「账号与同步」；未登录时诚实说明下面配对只记在本机。 */
  function ensureRemoteAccountBand() {
    const modal = document.getElementById("mobile-control-modal");
    if (!modal || !modal.querySelector) return null;
    const existing = document.getElementById("mc-account-band");
    if (existing) return existing;
    const sheet = modal.querySelector(".bb-sheet");
    if (!sheet) return null;
    const band = el("div", "mc-account-band");
    band.id = "mc-account-band";
    const grid = sheet.querySelector(".mc-grid");
    sheet.insertBefore(band, grid && grid.parentElement === sheet ? grid : null);
    return band;
  }

  function renderRemoteAccountBand() {
    const band = ensureRemoteAccountBand();
    if (!band) return;
    const cs = ctl && ctl.ok && ctl.connected ? ctl : null;
    const label = el("div", "mc-account-band-title");
    label.textContent = T("mcAccountBandTitle");
    const row = el("div", "mc-account-band-row");
    const av = el("span", "mc-account-band-avatar");
    av.setAttribute("aria-hidden", "true");
    const who = el("span", "mc-account-band-name");
    const badge = el("span", "mc-account-band-badge");
    const btn = el("button", "bb-btn bb-btn-sm mc-account-band-btn");
    btn.type = "button";
    btn.id = "mc-account-band-btn";
    if (cs) {
      const name = String(cs.name || "").trim();
      const isOwner = cs.role === "owner";
      av.textContent = (name || "?").slice(0, 1).toUpperCase();
      who.textContent = name || T(isOwner ? "spaceSyncRoleOwner" : "spaceSyncRoleMember");
      badge.setAttribute("data-state", isOwner ? "ok" : "");
      badge.textContent = T(isOwner ? "spaceSyncRoleOwner" : "spaceSyncRoleMember");
      row.appendChild(av);
      row.appendChild(who);
      row.appendChild(badge);
      btn.textContent = T("mcAccountBandManage");
    } else {
      av.textContent = "?";
      who.textContent = T("mcAccountBandNotLoggedIn");
      row.appendChild(av);
      row.appendChild(who);
      btn.textContent = T("mcAccountBandLogin");
    }
    btn.addEventListener("click", () => {
      const close = document.getElementById("mc-close");
      if (close && typeof close.click === "function") close.click();
      else {
        const m = document.getElementById("mobile-control-modal");
        if (m && m.style) m.style.display = "none";
      }
      openSpaceTab();
    });
    row.appendChild(btn);
    band.replaceChildren(label, row);
    if (cs) {
      const live = accountDevices.filter((d) => d && !d.revoked);
      const baseName = (d) => String((d && (d.name || d.id)) || "").trim();
      const counts = {};
      for (const d of live) { const nm = baseName(d); if (nm) counts[nm] = (counts[nm] || 0) + 1; }
      const seen = {};
      const names = live.map((d) => {
        let nm = baseName(d);
        if (!nm) return "";
        if (counts[nm] > 1) { seen[nm] = (seen[nm] || 0) + 1; nm = nm + " " + seen[nm]; }
        return d.id && cs.deviceId && d.id === cs.deviceId ? nm + T("mcAccountBandCurrent") : nm;
      }).filter(Boolean);
      if (names.length) {
        const shown = names.slice(0, 4);
        const extra = names.length - shown.length;
        if (extra > 0) shown.push(T("mcAccountBandMore", { n: extra }));
        const dev = el("p", "mc-account-band-devices");
        dev.id = "mc-account-band-devices";
        dev.textContent = T("mcAccountBandDevices", { list: shown.join(" / ") });
        band.appendChild(dev);
      }
    }
    const hint = el("p", "mc-account-band-hint");
    hint.textContent = T(cs ? "mcAccountBandHintIn" : "mcAccountBandHintOut");
    band.appendChild(hint);
  }

  /* 第 247 轮：本地设备名册把未吊销的排前面，已吊销的落在后面（只重排节点，不丢行、不改 app_main） */
  function sortRosterActiveFirst() {
    const list = document.getElementById("mc-roster-list");
    if (!list || !list.children) return;
    const kids = Array.prototype.slice.call(list.children);
    if (kids.length < 2) return;
    const isRevoked = (k) => Boolean(k && k.classList && k.classList.contains("is-revoked"));
    const ordered = kids.filter((k) => !isRevoked(k)).concat(kids.filter(isRevoked));
    if (ordered.every((k, i) => k === kids[i])) return;
    for (const k of ordered) list.appendChild(k);
  }

  /* 第 248 轮：已吊销设备行补「移除」按钮（移除记录，不删可用凭证；未吊销设备仍先走吊销） */
  function enhanceRosterRemove() {
    const list = document.getElementById("mc-roster-list");
    if (!list || typeof list.querySelectorAll !== "function") return;
    const rows = Array.prototype.slice.call(list.querySelectorAll(".mc-roster-row.is-revoked"));
    for (const li of rows) {
      if (!li || li.dataset.bbRemoveReady === "1") continue;
      const id = li.dataset.deviceId;
      if (!id) continue;
      li.dataset.bbRemoveReady = "1";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "bb-btn bb-btn-sm bb-btn-danger-soft mc-roster-remove";
      btn.textContent = T("mcRosterRemove");
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const api = window.bitbot && window.bitbot.devices;
          const rr = api && typeof api.remove === "function"
            ? await api.remove(id)
            : { ok: false, error: "devices_remove_unavailable" };
          if (!rr || !rr.ok) {
            btn.disabled = false;
            const err = document.getElementById("mc-roster-error");
            if (err) {
              err.textContent = T("mcRosterRemoveFail", { err: (rr && rr.error) || "unknown" });
              err.hidden = false;
            }
            return;
          }
          if (li.parentElement) li.parentElement.removeChild(li);
          const left = list.querySelectorAll(".mc-roster-row").length;
          if (!left) {
            const empty = document.getElementById("mc-roster-empty");
            if (empty) empty.hidden = false;
          }
        } catch (e) {
          btn.disabled = false;
          const err = document.getElementById("mc-roster-error");
          if (err) {
            err.textContent = T("mcRosterRemoveFail", { err: String((e && e.message) || e) });
            err.hidden = false;
          }
        }
      });
      li.appendChild(btn);
    }
  }

  function watchRosterOrder() {
    const list = document.getElementById("mc-roster-list");
    if (!list || typeof MutationObserver !== "function") return;
    new MutationObserver(() => {
      sortRosterActiveFirst();
      enhanceRosterRemove();
    }).observe(list, { childList: true });
  }

  /* 第 248 轮：设置 → 账户页签里的旧「本机配置档案」多档案表单退场；只保留
     「通知邮箱（仅本机）」（定时任务说「发我邮箱」时的收件人），并保证本机有
     一条默认资料可承载邮箱。多端账号身份已由上方「多端账号」卡承担。 */
  function applyAccountEmailOnly() {
    const pane = document.getElementById("st-account");
    if (!pane) return;
    const label = document.getElementById("gp-account-section-label");
    if (label) {
      if (typeof label.removeAttribute === "function") label.removeAttribute("data-i18n");
      label.textContent = T("spaceSyncLocalEmailTitle");
    }
    const profileRow = pane.querySelector(".gp-account-row");
    const state = document.getElementById("gp-account-state");
    for (const el of [profileRow, state]) {
      if (el && el.classList) el.classList.add("space-account-legacy-hidden");
    }
    if (!pane.querySelector(".space-account-email-hint")) {
      const emailRow = pane.querySelector(".gp-account-email-row");
      if (emailRow && emailRow.parentElement) {
        const hint = document.createElement("div");
        hint.className = "gp-hint space-account-email-hint";
        hint.textContent = T("spaceSyncLocalEmailHint");
        if (emailRow.nextSibling && emailRow.nextSibling.parentElement === emailRow.parentElement) {
          emailRow.parentElement.insertBefore(hint, emailRow.nextSibling);
        } else {
          emailRow.parentElement.appendChild(hint);
        }
      }
    } else {
      const hint = pane.querySelector(".space-account-email-hint");
      if (hint) hint.textContent = T("spaceSyncLocalEmailHint");
    }
  }

  let localEmailProfileTried = false;
  async function ensureLocalEmailProfile() {
    if (localEmailProfileTried) return;
    const api = window.bitbot && window.bitbot.account;
    if (!api || typeof api.status !== "function") return;
    localEmailProfileTried = true;
    try {
      const st = await api.status();
      const p = (st && st.payload) || {};
      if (p.signed_in && p.active) return;
      const accounts = Array.isArray(p.accounts) ? p.accounts : [];
      const label = accounts.length && accounts[0] && accounts[0].label
        ? String(accounts[0].label)
        : T("spaceSyncLocalEmailProfile");
      const r = typeof api.signIn === "function" ? await api.signIn(label) : null;
      if (r && r.ok) {
        const emailEl = document.getElementById("gp-account-email");
        if (emailEl && !emailEl.dataset.accountLabel) emailEl.dataset.accountLabel = label;
      }
    } catch (_) { /* 本机档案不可用时保持原样，不阻塞设置页 */ }
  }

  /* 弹窗打开时（style.display 由 none 变可见）刷新账号带与数据；弹层关闭不改任何状态。 */
  function watchRemoteAccountBand() {
    const modal = document.getElementById("mobile-control-modal");
    if (!modal || typeof MutationObserver !== "function") return;
    let wasOpen = Boolean(modal.style && modal.style.display && modal.style.display !== "none");
    new MutationObserver(() => {
      const open = Boolean(modal.style && modal.style.display && modal.style.display !== "none");
      if (!open || wasOpen) { wasOpen = open; return; }
      wasOpen = true;
      renderRemoteAccountBand();
      refresh();
    }).observe(modal, { attributes: true, attributeFilter: ["style"] });
  }

  function render() {
    ensureStrip();
    ensureTabAndPane();
    renderStrip();
    renderPane();
    renderAccountSummary();
    applyAccountEmailOnly();
    renderRemoteAccountBand();
  }

  function boot() {
    ensureStrip();
    ensureTabAndPane();
    watchPanel();
    watchRemoteAccountBand();
    watchRosterOrder();
    render();
    ensureLocalEmailProfile();
    refresh();
    window.addEventListener("bitbot:lang", () => {
      const tab = document.getElementById("settings-tab-space");
      if (tab) tab.textContent = T("tabSpaceRepo");
      render();
    });
    window.__spaceSyncRefresh = refresh;
    window.__bbOpenSpaceSync = openSpaceTab;
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();