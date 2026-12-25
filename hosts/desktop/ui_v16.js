/* ui_v16.js — v16 chat surface, first implementation pass.
 *
 * Surface-only DOM adaptation:
 *   · one window-level top bar (reuses the real collapse / new-chat / search /
 *     bot identity / group-info / more controls, with their existing handlers);
 *   · Bot / 群组 tabs over the two real lists;
 *   · the real attachment strip and composer row grouped into one card.
 *
 * No data is invented and no control loses its original listener: nodes are
 * moved, not cloned, so every `getElementById` and event binding stays valid.
 */
/* 注入节点的文案：优先读三语词条，读不到才用中文兜底。
   为什么不能只靠 wavegT()：ui_v16 先跑、词条表后到，typeof 判不到就写死中文，
   之后 sweep 也改不回来（它只认 data-i18n，不认“已经写进去的中文”）。 */
const tt = (key, zh) => {
  try {
    if (typeof window.wavegT === "function") {
      const v = window.wavegT(key);
      /* wavegT 缺键时返回键名本身 —— 以前直接 return 会把
         「v16MenuGroupSession」这种内部键当标题显示给用户。 */
      if (v && v !== key) return v;
    }
  } catch (_) {}
  return zh;
};
(function v16Surface() {
  if (!document.body.classList.contains("grok-ui")) return;
  if (document.getElementById("v16-topbar")) return;

  /* 2026-12-02：参考 OpenMaus/OpenMausBot 的窗口骨架重构。
     这个类只打开一版「参考壳」的 CSS 作用域，不改变任何数据路径：
     36px 窗口栏 + 46px 常驻地点栏 + 268px 会话栏 + 12px 圆角应用卡。 */
  document.body.classList.add("ref-surface");

  const $ = (id) => document.getElementById(id);
  const toolbar = $("sidebar-toolbar");
  const botPill = $("bot-pill");
  const cmdTitle = $("cmd-top-title");

  /* 参考工程的树只有两层：36px 窗口栏（品牌 / 地点 / 模型），下面是
     「46 地点栏 + 圆角应用卡」。卡片里再分三块：268 会话栏、正文列
     （54 聊天头 → 滚动区 → 输入条）、可选 320 右抽屉。
     这里按同一棵树搭壳，而不是往旧的两行窗口栏上叠样式。 */
  /* 2026-12-03：那条 36px 窗口栏整条去掉 —— 它一辈子只写三段不变的字
     （Bit Bot / 会话 / 当前上下文），却把正文压下去 36px。品牌在地点栏的
     B 块里，模型挪进聊天头，面包屑没有任何真实来源（从来没人更新过）。
     节点本身留着：`#sidebar-reopen-tab` 挂在它下面，样式层整条 display:none。 */
  const top = document.createElement("div");
  top.id = "v16-topbar";
  document.body.appendChild(top);

  // The collapsed-sidebar opener used to sit directly on <body>, over the
  // top bar's draggable strip. Its no-drag rule cannot carve a hole out of a
  // non-ancestor drag region, so a real mouse press started a window drag
  // (while CDP/synthetic clicks still fired). Keep it inside the bar instead.
  const reopenTab = $("sidebar-reopen-tab");
  if (reopenTab) top.appendChild(reopenTab);

  /* 聊天头是正文列自己的 54px 行（参考的 ChatThreadView header），在应用卡
     里面、正文上方；放到 #main 首位，抽屉才能真正从头下沿开始。 */
  const head = document.createElement("header");
  head.id = "v16-chat-head";
  head.innerHTML = `
    <div class="v16-id-block">
      <div class="v16-id-top"></div>
      <div class="v16-sub" id="v16-sub">通用助手</div>
    </div>
    <div class="v16-actions"></div>`;
  const mainEl = $("main");
  if (mainEl) mainEl.insertBefore(head, mainEl.firstChild);
  const idTop = head.querySelector(".v16-id-top");
  const actions = head.querySelector(".v16-actions");
  /* 开发模式徽标原本挂在旧 <header> 里，而 v16 把那条顶栏整条 display:none ⇒
     开着开发模式却没有任何可见提示（L3 的 D-D-03 量到的就是这个：badge=false）。
     把同一颗节点搬进聊天头右侧，applyDevMode 的 hidden 开关照旧生效。 */
  const devBadge = $("devmode-badge");
  if (devBadge) actions.insertBefore(devBadge, actions.firstChild);

  /* 输入条在流内：参考的 composer 是正文列底部的一行，不是压住正文的
     浮层。把它挪进 #main（54 头 → 滚动区 → 输入条），抽屉展开时也不会
     从输入条上盖过去，而且宽度天然等于正文列。 */
  const composerEl = $("composer");
  if (mainEl && composerEl && composerEl.parentElement !== mainEl) {
    mainEl.appendChild(composerEl);
  }
  /* 参考没有拖拽把手；它只是给旧浮层用的，留着会顶出一行空白。
     输入条每次重渲染都会把它加回来，所以用 observer 持续按住。 */
  const killGrip = () => {
    document.querySelectorAll("#composer .composer-grip").forEach((n) => n.remove());
  };
  killGrip();
  if (composerEl) new MutationObserver(killGrip).observe(composerEl, { childList: true, subtree: true });

  // 1) 搜索是会话栏自己的顶行（参考 ConversationSidebar 顶部 pill），不占窗口栏。
  const refSearchRow = $("sb-search-row");
  if (toolbar) {
    const collapse = $("sidebar-toggle-btn");
    const plus = $("sess-new");
    if (collapse) {
      collapse.classList.add("v16-tb-collapse");
      actions.appendChild(collapse);
    }
    const agentsEl = $("agents");
    if (agentsEl && (refSearchRow || plus)) {
      const sbTop = document.createElement("div");
      sbTop.className = "v16-sb-top";
      if (refSearchRow) sbTop.appendChild(refSearchRow);
      if (plus) {
        /* 第 168 轮：主流 Agent 侧栏顶部是一枚带字的「新建对话」，不是让新用户
           猜的裸「+」。节点仍是 #sess-new，菜单/热键/埋点全部照旧。 */
        const newLabel = document.createElement("span");
        newLabel.className = "sess-new-label";
        newLabel.dataset.i18n = "newChat";
        newLabel.textContent = typeof window.bitbotT === "function" ? window.bitbotT("newChat") : "新建对话";
        plus.appendChild(newLabel);
        sbTop.appendChild(plus);
      }
      agentsEl.insertBefore(sbTop, agentsEl.firstChild);
      /* 第 167 轮：搜索空态原来挂在 #sb-search-row 里，被 flex 挤成输入框右侧的
         三行窄条。挪到顶行下面，成为列表区自己的一块空态提示。 */
      const sbEmpty = $("sb-search-empty");
      if (sbEmpty && sbTop.parentNode) sbTop.parentNode.insertBefore(sbEmpty, sbTop.nextSibling);
    }
  }
  if (botPill) idTop.appendChild(botPill);
  const roomAvatarEl = document.createElement("span");
  roomAvatarEl.id = "v16-room-avatar";
  roomAvatarEl.className = "v16-room-avatar";
  roomAvatarEl.setAttribute("aria-hidden", "true");
  roomAvatarEl.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.1"/><path d="M3.6 18.6c0-3 2.4-5.3 5.4-5.3s5.4 2.3 5.4 5.3"/><path d="M15.3 5.1a3.1 3.1 0 0 1 0 6.1"/><path d="M16.7 13.3c2.1.4 3.7 2.3 3.7 4.8"/></svg>';
  idTop.appendChild(roomAvatarEl);
  const roomTitleEl = document.createElement("span");
  roomTitleEl.id = "v16-room-title";
  roomTitleEl.className = "v16-room-title";
  roomTitleEl.hidden = true;
  idTop.appendChild(roomTitleEl);
  if (cmdTitle) idTop.appendChild(cmdTitle);

  // The command view's real title block and actions move into the top bar.
  const cmdBlock = document.createElement("div");
  cmdBlock.id = "v16-cmd-block";
  cmdBlock.hidden = true;
  const cmdAvatar = document.createElement("span");
  cmdAvatar.className = "v16-cmd-avatar";
  cmdAvatar.setAttribute("aria-hidden", "true");
  cmdAvatar.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="7" height="7" rx="1.4"/><rect x="13" y="4" width="7" height="7" rx="1.4"/><rect x="4" y="13" width="7" height="7" rx="1.4"/><rect x="13" y="13" width="7" height="7" rx="1.4"/></svg>';
  cmdBlock.appendChild(cmdAvatar);
  const cmdGreetingEl = document.getElementById("cmd-greeting");
  const cmdOverviewEl = document.getElementById("cmd-overview");
  const syncCmdGreeting = () => {
    if (!cmdGreetingEl || !cmdOverviewEl) return;
    const title = cmdOverviewEl.querySelector(".cmd-ov-title");
    const team = title && title.textContent.trim();
    if (!team) return;
    /* 带群名的这句归字典（cmdGreetingRoom），t 由 index.html 露到 window.bitbotT。
       没有它时退回中文原句 —— 但绝不显示一个键名。 */
    const say = typeof window.bitbotT === "function" ? window.bitbotT : null;
    const want = say ? say("cmdGreetingRoom", { team }) : ("这是「" + team + "」的团队指挥台。");
    if (cmdGreetingEl.textContent !== want) cmdGreetingEl.textContent = want;
  };
  if (cmdOverviewEl) {
    new MutationObserver(syncCmdGreeting).observe(cmdOverviewEl, { childList: true, subtree: true, characterData: true });
  }
  /* 切语言时 index.html 会广播 bitbot:lang：这句带变量，全局扫描翻不了它。 */
  window.addEventListener("bitbot:lang", syncCmdGreeting);
  syncCmdGreeting();
  const cmdTop = document.querySelector("#command-panel .cmd-top");
  const cmdRealTitle = cmdTop && cmdTop.querySelector(".cmd-top-title");
  const cmdSub = document.getElementById("cmd-top-sub");
  const cmdActions = cmdTop && cmdTop.querySelector(".cmd-top-actions");
  if (cmdRealTitle) cmdBlock.appendChild(cmdRealTitle);
  if (cmdSub) cmdBlock.appendChild(cmdSub);
  idTop.appendChild(cmdBlock);
  const wsName = ($("sb-ws-name") && $("sb-ws-name").textContent.trim()) || "BitBot";
  const ws = $("v16-ws");
  if (ws) ws.textContent = wsName;

  /* 参考侧栏先「群聊协作」、再「专职 Bot」；真实列表原本 Bot 在前、群组在后。
     这里只调顺序与分组标题，行本身、点击处理和渲染都复用原节点。 */
  const groups = $("sb-bots-rooms");
  const botList = $("bot-list");
  const roomList = $("room-list");
  /* 群列表搬走后，原来那条「群组」小标题和空态提示会孤零零落在 Bot 组下面，
     看起来像第二个分组。楼层里只留「群聊协作 / Bot」两个标题。 */
  if (roomList && roomList.previousElementSibling) {
    const t = roomList.previousElementSibling;
    if (t.classList.contains("panel-title") || t.classList.contains("panel-head")) t.remove();
  }
  const emptyGroups = document.querySelectorAll("#room-list .sess-empty, #room-list .empty-hint");
  emptyGroups.forEach((n) => { n.hidden = true; });
  if (groups && botList) {
    const wsLabel = $("sb-ws-name");
    if (wsLabel) {
      /* 这行标题是这一屏最靠上的分组名，跟着语言走（以前写死中文，
         EN 界面上第一眼就是「群聊协作」）。 */
      wsLabel.setAttribute("data-i18n", "v16WorkspaceRooms");
      const say = typeof window.bitbotT === "function" ? window.bitbotT : null;
      wsLabel.textContent = say ? say("v16WorkspaceRooms") : "群聊协作";
    }
    /* <details> 在 Chromium 里会把内容包进内部 wrapper，CSS order 不作用于
       真实列表；这里直接换 DOM 顺序：群聊 → 专职 Bot。节点是搬移不是克隆，
       原有的点击、过滤、MutationObserver 全部保持。 */
    if (roomList) groups.insertBefore(roomList, botList);
    const botGroupTitle = document.createElement("div");
    botGroupTitle.id = "v16-bot-group-title";
    botGroupTitle.className = "v16-group-title";
    botGroupTitle.textContent = "Bot";
    groups.insertBefore(botGroupTitle, botList);
    groups.classList.add("v16-grouped-lists");
  }

  // 2) 参考壳里搜索常驻在会话栏顶行，不再往聊天头右端放第二颗放大镜。
  //    真实按钮保留，只隐藏；键盘/旧入口仍可触发同一个节点。
  let searchBtn = $("sidebar-search-toggle");
  if (searchBtn) {
    searchBtn.classList.add("v16-icbtn");
    searchBtn.hidden = true;
    searchBtn.setAttribute("aria-hidden", "true");
  }

  // 3) Group info: visible only when the real #fn-room control says this chat
  //    is a group. Clicking delegates to that control, so the panel logic is
  //    untouched.
  // Settings belongs at the bottom of the permanent rail. The real settings
  // entry still lives inside "more"; this button delegates to it.
  const rail = $("app-rail");
  const scroll = rail && rail.querySelector(".rail-scroll");
  if (scroll) {
    const set = document.createElement("button");
    set.type = "button";
    set.id = "v16-rail-settings";
    set.className = "app-rail-item";
    set.dataset.appDomain = "settings";
    /* 这颗齿轮是 JS 造出来的：写死中文的话，切英文后它一直是「设置」
       （i18n 渲染门 IR-01 就是在它身上抓到残留汉字的）。挂上 sweep 认的
       data-i18n / -title / -aria，词条在 index.html 的三语字典里。 */
    set.title = "设置";
    set.setAttribute("data-i18n-title", "settings");
    set.setAttribute("aria-label", "设置");
    set.setAttribute("data-i18n-aria", "settings");
    set.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg><span data-i18n="settings">设置</span>';
    set.addEventListener("click", () => {
      const real = document.querySelector('#rail-more-popup .app-rail-item[data-app-domain="settings"]');
      if (real) real.click();
    });
    /* 参考底部只有一颗齿轮。真实账户胶囊仍在它上面，设置放在整条 rail
       的最后一个子节点，才不会被 .rail-scroll 的滚动区吃掉。 */
    rail.appendChild(set);
  }

  /* 2026-12-03：底部「我」不再单独占一颗。账户（配置名 / 登录 / 登出 /
     邮箱）在设置面板的「账户（本地 profile）」里已经有一份完整入口，
     地点栏再留一个人像，同一件事有两个门。这里只把真实节点藏起来，
     账户弹层本身、登录态、账号文案全部原样留在 DOM 上，设置里的按钮
     仍然点得到它们。 */
  const accountBar = $("account-bar");
  if (accountBar) {
    accountBar.hidden = true;
    accountBar.setAttribute("aria-hidden", "true");
  }
  const accountLabel = $("account-name-label");
  if (accountLabel) {
    /* 这一行在 labelFor 定义之前就跑（TDZ：Cannot access 'labelFor'），所以
       初值写死中文，语言交给 sweep —— 挂上 data-i18n 后 en 加载/切换时会被改成 You/Me。 */
    accountLabel.textContent = "我";
    accountLabel.setAttribute("data-i18n", "roomMe");
  }
  const accountCircle = $("account-avatar-circle");
  if (accountCircle) {
    accountCircle.textContent = "我";
    accountCircle.setAttribute("data-i18n", "roomMe");
  }

  // The real rail title is the room name; the mockup's context header is the
  // section name and the room is already in the top bar. Keep the title from
  // being painted back by the room store.
  const riTitleEl = $("ri-title");
  if (riTitleEl) {
    const keepRiTitle = () => {
      if (!document.body.classList.contains("v16-room-active")) return;
      const want = labelFor("群资料", "群資料", "Group info");
      if (riTitleEl.textContent !== want) riTitleEl.textContent = want;
    };
    new MutationObserver(keepRiTitle).observe(riTitleEl, { childList: true, characterData: true, subtree: true });
  }

  const roomBtn = document.createElement("button");
  roomBtn.type = "button";
  roomBtn.className = "v16-room-btn";
  roomBtn.textContent = tt("v16CollabArtifacts", "协作与产物");
  roomBtn.setAttribute("aria-label", roomBtn.textContent);
  roomBtn.setAttribute("data-i18n", "v16CollabArtifacts");
  roomBtn.setAttribute("data-i18n-aria", "v16CollabArtifacts");
  roomBtn.hidden = true;
  roomBtn.addEventListener("click", () => {
    const real = $("fn-room");
    if (real && !real.hidden) real.click();
  });
  actions.appendChild(roomBtn);
  /* 2026-11-29：群聊内容要能分享。入口跟「群资料」同级，只在群视图出现；
     点击走 index.html 里唯一的 __bbOpenRoomShare（读当前 transcript）。 */
  const shareBtn = document.createElement("button");
  shareBtn.type = "button";
  shareBtn.className = "v16-room-btn v16-share-btn";
  shareBtn.textContent = tt("roomShare", "分享");
  shareBtn.setAttribute("data-i18n", "roomShare");
  shareBtn.hidden = true;
  shareBtn.addEventListener("click", () => {
    if (typeof window.__bbOpenRoomShare === "function") window.__bbOpenRoomShare();
  });
  actions.appendChild(shareBtn);
  const syncRoom = () => {
    const real = $("fn-room");
    roomBtn.hidden = !real || real.hidden || document.body.classList.contains("cmd-view")
      || document.body.classList.contains("v16-issues-view");
    shareBtn.hidden = roomBtn.hidden;
  };
  const roomObserver = new MutationObserver(syncRoom);
  const fnRoom = $("fn-room");
  if (fnRoom) roomObserver.observe(fnRoom, { attributes: true, attributeFilter: ["hidden", "style", "class"] });
  new MutationObserver(syncRoom).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  syncRoom();

  // 4) More: the real popover lives in the rail. Keep its button (hidden) as
  //    the state owner, put a top-bar ellipsis trigger in front of the user,
  //    and move the popover visually under the bar.
  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.id = "v16-more-btn";
  moreBtn.className = "v16-icbtn";
  moreBtn.title = tt("railMoreTitle", "更多");
  moreBtn.setAttribute("aria-label", moreBtn.title);
  moreBtn.setAttribute("data-i18n-title", "railMoreTitle");
  moreBtn.setAttribute("data-i18n-aria", "railMoreTitle");
  moreBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>';

  /* ── ⋯ 系统菜单：模板市场 / 连接应用 / 管理 Bot / 设置 ──────────────────
     每一项都转发到产品里**已有的**那颗真实按钮，不新开第二条打开逻辑。 */
  let sysMenu = null;
  function closeV16SystemMenu(ev) {
    if (!sysMenu) return;
    /* 再点一次 ⋯ 是「收起」：这颗按钮自己的 click 会 toggle，
       捕获阶段先关掉一次就够了，别把它算成「点外面」。 */
    /* 点 ⋯ 自己的收起由 moreBtn 的处理器负责；捕获阶段别抢，
       否则会「关掉又被 toggle 打开」，看起来像按了不收起。 */
    if (ev && ev.target && moreBtn.contains(ev.target)) return;
    sysMenu.remove();
    sysMenu = null;
    document.removeEventListener("click", closeV16SystemMenu, true);
    document.removeEventListener("keydown", onSysMenuKey, true);
  }
  function onSysMenuKey(ev) {
    if (ev.key === "Escape") { ev.stopPropagation(); closeV16SystemMenu(); }
  }
  function openV16SystemMenu() {
    if (sysMenu) { closeV16SystemMenu(); return; }
    const r = moreBtn.getBoundingClientRect();
    const box = document.createElement("div");
    box.id = "v16-sys-menu";
    box.className = "v16-sys-menu";
    box.setAttribute("role", "menu");
    const item = (id, label, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.id = id;
      b.setAttribute("role", "menuitem");
      b.textContent = label;
      b.addEventListener("click", () => { closeV16SystemMenu(); fn(); });
      box.appendChild(b);
    };
    item("v16-sys-templates", tt("marketplace", "模板市场"), () => $("marketplace-btn") && $("marketplace-btn").click());
    item("v16-sys-connect", tt("connectApps", "连接应用"), () => $("connect-apps-btn") && $("connect-apps-btn").click());
    item("v16-sys-manage", tt("v16ManageBots", "管理 Bot"), () => openV16BotManager(moreBtn));
    item("v16-sys-canvas", tt("canvasLabel", "画布"), () => $("canvas-open-btn") && $("canvas-open-btn").click());
    item("v16-sys-pair", tt("apRemote", "移动端远程控制"), () => {
      if (typeof window.openMobileControl === "function") window.openMobileControl(moreBtn);
    });
    item("v16-sys-settings", tt("settings", "设置"), () => {
      const gear = $("v16-rail-settings");
      if (gear) gear.click();
    });
    document.body.appendChild(box);
    const w = box.getBoundingClientRect().width || 168;
    box.style.left = Math.max(12, Math.min(r.right - w, window.innerWidth - w - 12)) + "px";
    box.style.top = Math.round(r.bottom + 8) + "px";
    sysMenu = box;
    document.addEventListener("click", closeV16SystemMenu, true);
    document.addEventListener("keydown", onSysMenuKey, true);
    const first = box.querySelector("button");
    if (first) first.focus();
  }

  /* 群聊的 ⋯ 菜单：「当前对象」是群，不是隐藏会话列表里那条旧会话。
     以前无条件把 ⋯ 转给 #session-list .agent-item.active ⇒ 在群里点重命名 /
     删除，改的是另一个 Bot 会话；没有旧会话时更糟，直接弹出系统菜单。
     这里给群单独开一份只含群真动作的菜单（重命名 / 群资料 / 画布 / 分享 /
     管理 Bot），与群行双击改名、顶栏按钮走同一条路。 */
  let v16RoomMenu = null;
  let v16RoomMenuCleanup = null;
  function closeV16RoomMenu() {
    if (v16RoomMenu) { try { v16RoomMenu.remove(); } catch (_) {} }
    v16RoomMenu = null;
    if (typeof v16RoomMenuCleanup === "function") {
      try { v16RoomMenuCleanup(); } catch (_) {}
    }
    v16RoomMenuCleanup = null;
  }
  function openV16RoomMenu(roomRow) {
    closeV16RoomMenu();
    const r = moreBtn.getBoundingClientRect();
    const menu = document.createElement("div");
    menu.className = "composer-menu";
    menu.dataset.sessionMenu = "room:" + (roomRow.dataset.roomId || "");
    menu.style.position = "fixed";
    menu.style.width = "248px";
    menu.style.left = Math.max(12, Math.min(r.right - 248, window.innerWidth - 248 - 12)) + "px";
    menu.style.top = Math.round(r.bottom + 8) + "px";
    menu.style.transform = "none";
    const group = (title) => {
      const g = document.createElement("div");
      g.className = "v16-menu-group";
      g.textContent = title;
      menu.appendChild(g);
    };
    const item = (id, label, sub, fn, cls) => {
      const b = document.createElement("button");
      b.type = "button";
      b.id = id || "";
      if (cls) b.className = cls;
      b.setAttribute("role", "menuitem");
      const main = document.createElement("span");
      main.className = "v16-menu-label";
      main.textContent = label;
      b.appendChild(main);
      if (sub) {
        const sm = document.createElement("span");
        sm.className = "v16-menu-sub";
        sm.textContent = sub;
        b.appendChild(sm);
      }
      b.addEventListener("click", () => { close(); fn(); });
      menu.appendChild(b);
      return b;
    };
    group(tt("v16MenuGroupSession", "会话"));
    item("v16-menu-room-rename", tt("sessRename", "重命名"), "", () => {
      const nameEl = roomRow.querySelector(".name");
      if (nameEl) nameEl.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    });
    item("v16-menu-room-info", tt("roomInfo", "群资料"), "", () => {
      const real = $("fn-room");
      if (real && !real.hidden) real.click();
      else {
        const btn = document.querySelector(".v16-room-btn");
        if (btn) btn.click();
      }
    });
    group(tt("v16MenuGroupBot", "更多"));
    item("v16-sys-canvas-inline", tt("canvasLabel", "画布"), "把本对话的成稿和附件铺成一面墙（只读）", () => {
      const real = $("canvas-open-btn");
      if (real) real.click();
    });
    const shareReal = document.querySelector(".v16-share-btn");
    if (shareReal && !shareReal.hidden) item("v16-menu-share", tt("roomShare", "分享"), "", () => shareReal.click());
    item("v16-sys-manage-inline", tt("v16ManageBots", "管理 Bot"), "改名 / 头像 / 新建与隐藏", () => openV16BotManager(moreBtn));
    document.body.appendChild(menu);
    v16RoomMenu = menu;
    function close() { closeV16RoomMenu(); }
    function onDocDown(e) {
      if (!menu.contains(e.target) && !moreBtn.contains(e.target)) close();
    }
    function onKey(e) {
      if (e.key === "Escape") { e.stopPropagation(); close(); }
    }
    v16RoomMenuCleanup = function () {
      document.removeEventListener("mousedown", onDocDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
    document.addEventListener("mousedown", onDocDown, true);
    document.addEventListener("keydown", onKey, true);
    const first = menu.querySelector("button");
    if (first) { try { first.focus(); } catch (_) {} }
  }

  moreBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeV16RoomMenu();
    if (sysMenu) { closeV16SystemMenu(); return; }
    /* 菜单互斥：⋯ 打开时把「＋ 新建」菜单收掉，别让两个浮层叠在同一屏。 */
    const newMenu = document.getElementById("sess-new-menu");
    if (newMenu && !newMenu.hidden) newMenu.hidden = true;
    const activeRoomRow = document.querySelector("#room-list .sess-row.v16-active");
    if (activeRoomRow && document.body.classList.contains("v16-room-active")) {
      openV16RoomMenu(activeRoomRow);
      return;
    }
    const activeRow = document.querySelector('#session-list .agent-item.active');
    if (!activeRow) {
      /* 没有会话上下文时，这里开「系统」菜单。
         为什么需要它：参考壳把 #v16-object-filters（管理 Bot）、#v16-listfoot
         （新建 Bot）、#v16-object-tabs 整条 display:none 了，账户胶囊也被藏 ——
         于是「模板市场 / 连接应用 / 管理 Bot」在界面上一个可见的门都没有，
         用户按了 ⋯ 也没反应（转发去点 0×0 的账户按钮）。把这三样收进这颗
         一直可见的 ⋯ 里，才叫「入口还在」。 */
      openV16SystemMenu();
      return;
    }
    const r = moreBtn.getBoundingClientRect();
    activeRow.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: Math.max(16, r.right - 220), clientY: r.bottom + 6
    }));
    const menu = document.querySelector('.composer-menu[data-session-menu]');
    if (!menu) return;
    const menuW = 248;
    menu.style.width = menuW + "px";
    menu.style.left = Math.max(12, Math.min(r.right - menuW, window.innerWidth - menuW - 12)) + "px";
    const barBottom = (top.getBoundingClientRect().bottom || 56);
    menu.style.top = Math.max(r.bottom + 8, barBottom + 8) + "px";
    menu.style.transform = "none";
    /* 第 113 轮（走查 R-7）：⋯ 菜单从 12 项平铺减到 6 项，按「会话 / 更多 / 危险」分组。
       删除与其它入口重复的项：模板市场（侧栏/账户弹层）、连接应用（左轨/账户）、
       设置（左轨齿轮）、快捷键（设置→高级）、移动端远程控制（设置→电脑与权限）、
       新建任务（左轨指挥台），以及顶栏已有入口的「电脑」。 */
    const baseBtns = Array.from(menu.querySelectorAll(":scope > button"));
    const pickBase = (label) => baseBtns.find((b) => b.textContent.trim() === label) || null;
    const renameBtn = pickBase(tt("sessRename", "重命名"));
    const deleteBtn = pickBase(tt("sessDelete", "删除"));
    const convBtn = pickBase(tt("cvTitle", "对话详情"));
    menu.innerHTML = "";
    const group = (title) => {
      const g = document.createElement("div");
      g.className = "v16-menu-group";
      g.textContent = title;
      menu.appendChild(g);
    };
    const item = (id, label, sub, fn, cls) => {
      const b = document.createElement("button");
      b.type = "button";
      b.id = id || "";
      if (cls) b.className = cls;
      b.setAttribute("role", "menuitem");
      const main = document.createElement("span");
      main.className = "v16-menu-label";
      main.textContent = label;
      b.appendChild(main);
      if (sub) {
        const sm = document.createElement("span");
        sm.className = "v16-menu-sub";
        sm.textContent = sub;
        b.appendChild(sm);
      }
      b.addEventListener("click", () => { menu.remove(); fn(); });
      menu.appendChild(b);
      return b;
    };
    group(tt("v16MenuGroupSession", "会话"));
    if (renameBtn) item("v16-menu-rename", tt("sessRename", "重命名"), "", () => renameBtn.click());
    if (convBtn) item("v16-menu-detail", tt("cvTitle", "对话详情"), "", () => convBtn.click());
    item("v16-sys-canvas-inline", tt("canvasLabel", "画布"), "把本对话的成稿和附件铺成一面墙（只读）", () => {
      const real = $("canvas-open-btn");
      if (real) real.click();
    });
    const shareReal = document.querySelector('.v16-share-btn');
    if (shareReal && !shareReal.hidden) item("v16-menu-share", tt("roomShare", "分享"), "", () => shareReal.click());
    group(tt("v16MenuGroupBot", "Bot"));
    item("v16-sys-manage-inline", tt("v16ManageBots", "管理 Bot"), "改名 / 头像 / 新建与隐藏", () => openV16BotManager(moreBtn));
    if (deleteBtn) {
      const sep = document.createElement("div");
      sep.className = "v16-menu-sep";
      menu.appendChild(sep);
      item("v16-menu-delete", tt("sessDelete", "删除"), "", () => deleteBtn.click(), "is-danger");
    }
  });
  // Settings nav footer: the real product version + the only workspace this
  // build opens. No invented account or sync state.
  const settingsTabsEl = $("settings-tabs");
  if (settingsTabsEl && !$("v16-settings-foot")) {
    const f = document.createElement("div");
    f.id = "v16-settings-foot";
    f.className = "v16-settings-foot";
    f.textContent = "v0.1.0";
    f.dataset.v16Foot = "1";
    window.addEventListener("bitbot:lang", () => {
      try { f.textContent = "v0.1.0"; } catch (_) {}
    });
    settingsTabsEl.appendChild(f);
  }
  actions.appendChild(moreBtn);
  /* OpenMausBot's ChatView.tsx advanced header puts the primary action at the
     left of the control cluster and the machine/app controls at the right.
     These are real Bit Bot controls, not new state: Task opens the command
     domain, Monitor is the existing computer panel, Settings is the settings
     domain. The model pill is already supplied by syncModelPicker. */
  /* 2026-12-03：聊天头的「+ 任务」撤掉。参考壳的头部只有内容相关动作，
     它本身又是「去指挥台」的替身 —— 地点栏第一格和「更多 → 新建任务」
     都是同一个去处，留着只是重复入口。 */

  const headIcon = (title, path, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "v16-head-icon";
    b.title = title;
    b.setAttribute("aria-label", title);
    b.innerHTML = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
    b.addEventListener("click", onClick);
    return b;
  };
  const monitorBtn = headIcon("电脑", '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8.5 20.5h7"/>', () => {
    const real = $("gp-panel-btn");
    if (real) real.click();
  });
  const settingsBtn = headIcon("设置", '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15 4.6a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.14.36.36.7.6 1 .24.3.6.5 1.1.5H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z"/>', () => {
    if (typeof window.__bitbotOpenSettings === "function") {
      window.__bitbotOpenSettings(settingsBtn);
      return;
    }
    const real = document.querySelector('#app-rail .app-rail-item[data-app-domain="settings"]');
    if (real) real.click();
  });
  monitorBtn.setAttribute("data-i18n-title", "gpComputer");
  monitorBtn.setAttribute("data-i18n-aria", "gpComputer");
  actions.appendChild(monitorBtn);
  /* 聊天里设置走「更多」菜单；指挥台没有会话菜单，顶栏保留这一颗，否则设置
     在指挥台就没有可见入口。 */
  settingsBtn.id = "v16-settings-head";
  settingsBtn.setAttribute("data-i18n-title", "settings");
  settingsBtn.setAttribute("data-i18n-aria", "settings");
  actions.appendChild(settingsBtn);
  const syncSettingsEntry = () => { settingsBtn.hidden = !document.body.classList.contains("cmd-view"); };
  new MutationObserver(syncSettingsEntry).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  syncSettingsEntry();
  actions.appendChild(moreBtn);

  /* SidebarFooterNav's rows in the source are Automations / Connected apps /
     ... / You. Bit Bot's equivalents are command (task + automation), apps and
     account. 这几颗的措辞写在 index.html 的静态标记 + 三语词条里
     （appDomainAutomation / appDomainApps），**不在这里用 JS 改 DOM 文本**：
     旧版 relabelRail 会 removeAttribute("data-i18n") + textContent = "自动化"，
     等于把中文钉死——切英文后这两颗又变回中文，sweep 也再改不回来。
     静态标记 + 词条 = 一处真源，语言切换天然跟着走。 */

  const railPopup = $("rail-more-popup");
  if (railPopup) railPopup.classList.add("v16-rail-pop");

  // 6) Bot / 群组 tabs over the existing lists.
  const tabs = document.createElement("div");
  tabs.id = "v16-object-tabs";
  tabs.innerHTML = `
    <button type="button" data-view="bots" class="on">Bot</button>
    <button type="button" data-view="rooms" data-i18n="v16TabRooms">群组</button>`;
  const agents = $("agents");
  const searchRow = $("sb-search-row");
  if (agents && searchRow) searchRow.insertAdjacentElement("afterend", tabs);

  // 6b) A second row, so the tab strip is only objects: the real filters,
  //     and one real management entry (no invented commands).
  const filters = document.createElement("div");
  filters.id = "v16-object-filters";
  filters.innerHTML = `
    <div class="v16-filter-seg">
      <button type="button" data-filter="bots-common" class="on" data-i18n="v16FilterCommon">常用</button>
      <button type="button" data-filter="bots-all" data-i18n="v16FilterAll">全部</button>
      <button type="button" data-filter="bots-content" data-i18n="v16FilterContent">内容</button>
      <button type="button" data-filter="rooms-recent" data-i18n="v16FilterRecent">最近</button>
      <button type="button" data-filter="rooms-all" data-i18n="v16FilterAll">全部</button>
    </div>
    <button type="button" class="v16-manage" id="v16-manage" title="管理 Bot" aria-label="管理 Bot" data-i18n-title="v16ManageBots" data-i18n-aria="v16ManageBots">···</button>
    <button type="button" class="v16-room-new" id="v16-room-new" hidden title="新建群组" aria-label="新建群组" data-i18n-title="v16NewRoom" data-i18n-aria="v16NewRoom">+</button>`;
  /* 参考壳用「群聊协作 / 专职 Bot」两个分组标题取代了 Bot/群组 分段，
     所以 tabs 与筛选条不再占位；节点仍保留，事件照旧绑定。 */
  if (agents && tabs.isConnected) tabs.insertAdjacentElement("afterend", filters);
  /* OpenMausBot keeps object switching in the sidebar head, not as a second
     full-width row. Move the real tabs beside collapse / new; filters stay
     above the list. */
  /* tabs 不插入 DOM：分组标题已经承担同等作用（见上）。 */

  const botListEl = $("bot-list");
  const roomListEl = $("room-list");
  /* 默认「全部」：侧栏按组给一列可折叠的名字。
     以前默认「常用」，而常用里一个都没置顶 ⇒ 只剩主 Bot；同时隐藏规则又被
     ref-surface 的 `display:flex !important` 盖回去 ⇒ 屏幕上反而铺开二十多行，
     既不是常用、也不是分组 —— 这就是「没几个功能却显得乱」的来源。 */
  let botFilter = "all";
  let roomFilter = "recent";

  const langCode = () => String(document.documentElement.lang || "zh-CN").toLowerCase();
  const labelFor = (zh, tw, en) => {
    const l = langCode();
    return l.startsWith("zh-tw") || l.startsWith("zh-hant") ? tw : l.startsWith("en") ? en : zh;
  };
  const oneLine = (s, max) => {
    const text = String(s || "").replace(/\s+/g, " ").trim();
    return text.length > max ? text.slice(0, max).replace(/[，。,.!?；;：:]+$/, "") + "…" : text;
  };
  /* 第 116 轮（走查 NU-07）：成员简介里的内部文件名说人话（展示层映射，不改 store）。 */
  const plainBotCopy = (s) => String(s || "")
    .replace(/按\s*voice\.md\s*的语气/gi, "按语气规范")
    .replace(/\s*voice\.md\s*/gi, "语气规范")
    .replace(/\s*\bbriefs?\b\s*/gi, "选题单");
  window.__bbPlainBotCopy = plainBotCopy;
  const rowTime = (iso) => {
    const d = iso ? new Date(iso) : null;
    if (!d || Number.isNaN(d.getTime())) return "";
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (d >= yesterday && d < new Date(now.getFullYear(), now.getMonth(), now.getDate())) return labelFor("昨天", "昨天", "Yesterday");
    if (d.getFullYear() === now.getFullYear()) return String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
  };
  const isContentBot = (b) => /内容|排版|选题|标题|编辑|写作|文案|情报|复盘|设计/.test(String((b && (b.job || b.description)) || ""));
  const ensureTime = (row, iso) => {
    let el = row.querySelector(".v16-row-time");
    const text = rowTime(iso);
    if (!text) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = document.createElement("span");
      el.className = "v16-row-time";
      row.appendChild(el);
    }
    if (el.textContent !== text) el.textContent = text;
  };

  const decorateBotRows = () => {
    if (!botListEl) return;
    const rows = [...botListEl.querySelectorAll(".sess-row")];
    rows.forEach((row) => {
      const b = row.__bot;
      if (!b) return;
      // 真实 job 常是一整段职责说明。能力行只留第一分句，避免把整段话塞进 52 高的行。
      // 第 69 轮：部分角色卡的 job 被填成了名字本身（「情报侦察员」），
      // 于是第二行和第一行一模一样 —— 这种 job 不算职责，回退到 description。
      const nameTxt = String(b.name || "").replace(/^★\s*/, "").trim();
      const pickRole = () => {
        for (const c of [b.job, b.description]) {
          const t = String(c || "").trim();
          if (t && t !== nameTxt) return t;
        }
        return "";
      };
      const rawRole = plainBotCopy((pickRole() || labelFor("助手", "助手", "Assistant")))
        .replace(/^你现在是|^你是|^你负责|^负责|^我负责/, "")
        .split(/[，,。；;\n（(]/)[0]
        .trim();
      const role = oneLine(rawRole, 18) + (b.id === "agent-bit" ? " · " + labelFor("本机运行", "本機執行", "local") : "");
      // 能力行是独立节点：应用会不停把 `.meta` 重画成最近一句，直接覆盖
      // 会形成两个 MutationObserver 对打的死循环。这里只写自己的那条。
      let roleEl = row.querySelector(".v16-row-role");
      if (!roleEl) {
        roleEl = document.createElement("div");
        roleEl.className = "v16-row-role";
        const main = row.querySelector(".sess-main");
        if (main) main.appendChild(roleEl);
      }
      if (roleEl && roleEl.textContent !== role) roleEl.textContent = role;
      const nameEl = row.querySelector(".name");
      if (nameEl) {
        const cleanName = String(nameEl.textContent || "").replace(/^★\s*/, "");
        if (nameEl.textContent !== cleanName) nameEl.textContent = cleanName;
      }
      row.dataset.v16Content = isContentBot(b) ? "1" : "";
      row.dataset.v16Pinned = b.pinned ? "1" : "";
      ensureTime(row, b.updated_at);
    });
    applyBotFilter();
  };

  const applyBotFilter = () => {
    if (!botListEl) return;
    botListEl.classList.toggle("v16-bots-all", botFilter === "all");
    botListEl.classList.toggle("v16-bots-common", botFilter === "common");
    botListEl.classList.toggle("v16-bots-content", botFilter === "content");
    botListEl.querySelectorAll(".sess-row").forEach((row) => {
      const b = row.__bot;
      // “常用”是筛选，不是“常用 + 全部”的合称。以前这里只处理内容筛选，
      // 于是 23 个 Bot 全压在首屏 —— 侧栏看起来像通讯录，不像一个对话入口。
      // 置顶行留在常用，其余去“全部”里找。
      const hidden = botFilter === "content"
        ? !(b && isContentBot(b))
        : botFilter === "common"
          ? !(b && b.pinned)
          : false;
      row.dataset.v16Hidden = hidden ? "1" : "";
    });
    /* 分组头跟着孩子走：常用只剩置顶 Bot 时，不能再留四个
       「公众号内容工厂 6」这种没有成员的裸标题。 */
    botListEl.querySelectorAll(".bot-group-head").forEach((head) => {
      let visible = false;
      for (let n = head.nextElementSibling; n && !n.classList.contains("bot-group-head"); n = n.nextElementSibling) {
        if (n.classList.contains("sess-row") && n.dataset.v16Hidden !== "1") { visible = true; break; }
      }
      head.dataset.v16Hidden = visible ? "" : "1";
    });
  };

  const applyRoomFilter = () => {
    if (!roomListEl) return;
    const now = Date.now();
    roomListEl.querySelectorAll(".sess-row").forEach((row) => {
      const at = Number(row.dataset.v16LastAt || 0);
      const hidden = roomFilter === "recent" ? !(at && now - at <= 30 * 864e5) : false;
      row.dataset.v16Hidden = hidden ? "1" : "";
    });
  };

  const syncFilterActive = (view) => {
    filters.querySelectorAll("button[data-filter]").forEach((b) => {
      const kind = b.dataset.filter || "";
      b.classList.toggle("on", view === "rooms" ? kind === `rooms-${roomFilter}` : kind === `bots-${botFilter}`);
      b.hidden = view === "rooms" ? !kind.startsWith("rooms-") : !kind.startsWith("bots-");
    });
    filters.hidden = false;
    const roomNew = $("v16-room-new");
    if (roomNew) roomNew.hidden = view !== "rooms";
  };

  filters.querySelectorAll("button[data-filter]").forEach((b) => {
    b.addEventListener("click", () => {
      const kind = String(b.dataset.filter || "");
      if (kind.startsWith("bots-")) {
        botFilter = kind.slice(5);
        applyBotFilter();
      } else {
        roomFilter = kind.slice(6);
        applyRoomFilter();
      }
      syncFilterActive(document.body.classList.contains("v16-view-rooms") ? "rooms" : "bots");
    });
  });

  // Room rows carry only member count from the list. The durable transcript
  // has the real last line and time, so read it once and paint those facts.
  let roomPreviewById = {};
  const applyRoomPreviews = () => {
    if (!roomListEl) return;
    roomListEl.querySelectorAll(".sess-row").forEach((row) => {
      const id = row.dataset.roomId;
      const p = roomPreviewById[id];
      if (!p) return;
      const main = row.querySelector(".sess-main");
      if (main && p.text) {
        let prev = main.querySelector(".v16-room-preview");
        if (!prev) {
          prev = document.createElement("div");
          prev.className = "v16-room-preview";
          const name = main.querySelector(".name");
          if (name && name.nextSibling) main.insertBefore(prev, name.nextSibling);
          else main.appendChild(prev);
        }
        if (prev.textContent !== p.text) prev.textContent = p.text;
        row.dataset.v16Preview = p.text;
        row.classList.add("v16-has-preview");
      }
      ensureTime(row, p.at);
      row.dataset.v16LastAt = p.at ? String(new Date(p.at).getTime()) : "";
      if (p.members) row.dataset.v16Members = String(p.members);
      row.dataset.v16Done = String(p.done || 0);
      row.dataset.v16Failed = String(p.failed || 0);
      row.dataset.v16Total = String(p.total || 0);
      row.dataset.v16Waiting = String(p.waiting || 0);
    });
    applyRoomFilter();
  };
  /* 一个 waiting 任务只要在它 `waiting_since` 之后已经有用户发言，就说明
     这一问已经被回答过了。Task 实体仍保留（可审计），但侧栏/群资料的
     「待拍板」计数不能再把它算进去 —— 否则同一屏会出现「角标 1、侧栏 3」。 */
  const roomTaskAnswered = (task, room) => {
    if (!task || String(task.state || "") !== "waiting") return false;
    const since = Date.parse(String(task.waiting_since || task.updated_at || task.created_at || ""));
    if (!Number.isFinite(since)) return false;
    const tr = Array.isArray(room && room.transcript) ? room.transcript : [];
    return tr.some((x) => {
      if (!x || x.kind !== "user") return false;
      const at = Date.parse(String(x.at || ""));
      return Number.isFinite(at) && at > since;
    });
  };
  const hydrateRoomPreviews = async () => {
    if (!window.bitbot || !window.bitbot.rooms || !roomListEl) return;
    try {
      const res = await window.bitbot.rooms.list();
      const taskRes = await window.bitbot.tasks.list().catch(() => null);
      const allTasks = (taskRes && taskRes.tasks) || [];
      const payload = (res && res.rooms) || [];
      const rows = Array.isArray(payload) ? payload : payload.rooms || [];
      for (const rm of rows) {
        const transcript = Array.isArray(rm.transcript) ? rm.transcript : [];
        const last = [...transcript].reverse().find((it) => it && ["user", "bot_reply", "final_report"].includes(it.kind));
        const at = (last && last.at) || rm.created_at || "";
        const text = last ? (last.text || last.task_title || "") : "";
        const clean = String(text).replace(/[#*_>`]+/g, "").replace(/\s+/g, " ").trim();
        const ts = allTasks.filter((t) => t && t.room_id === rm.id);
        /* 第 134 轮（第七轮走查 P0-2）：群胶囊/侧栏预览与指挥台顶部读**同一把尺子** ——
           task_view.outcomeOf：成功 = 真交回可用产物；0/1 份的失败批次算「没跑通」，
           不再顶着「已完成」。 */
        const tv = (typeof window !== "undefined" && window.__bitbotTaskView) || null;
        const oc = (t) => {
          if (tv && typeof tv.outcomeOf === "function") return tv.outcomeOf(t);
          if (String(t.state || "") === "done") return Number(t.total || 0) > 0 && Number(t.returned || 0) < Number(t.total || 0) ? "failed" : "success";
          if (String(t.state || "") === "waiting") return "waiting_for_you";
          return "queued";
        };
        const success = ts.filter((t) => oc(t) === "success").length;
        const failed = ts.filter((t) => oc(t) === "failed").length;
        const answered = ts.filter((t) => roomTaskAnswered(t, rm)).length;
        const waiting = Math.max(0, ts.filter((t) => t.state === "waiting").length - answered);
        const total = ts.length;
        let preview = "";
        if (waiting) preview = labelFor(`群协作 · ${waiting} 件等你拍板`, `群協作 · ${waiting} 件等你拍板`, `Group · ${waiting} awaiting you`);
        else if (failed && success) preview = labelFor(`群协作 · ${success} 件成功 · ${failed} 件没跑通`, `群協作 · ${success} 件成功 · ${failed} 件沒跑通`, `Group · ${success} succeeded · ${failed} failed`);
        else if (failed) preview = labelFor(`群协作 · ${failed} 件没跑通`, `群協作 · ${failed} 件沒跑通`, `Group · ${failed} failed`);
        else if (total && success === total) preview = labelFor(`群协作已收齐 · ${success} 件成功`, `群協作已收齊 · ${success} 件成功`, `Group · ${success} succeeded`);
        else if (total && answered) preview = labelFor(`群协作 · ${answered}/${total} 已答 · ${total - success - answered} 件在跑`, `群協作 · ${answered}/${total} 已答 · ${total - success - answered} 件在跑`, `Group · ${answered}/${total} answered · ${total - success - answered} running`);
        else if (total) preview = labelFor(`群协作 · ${success}/${total} 成功`, `群協作 · ${success}/${total} 成功`, `Group · ${success}/${total} succeeded`);
        roomPreviewById[rm.id] = {
          at,
          text: oneLine(preview || clean, 34),
          members: (rm.members || []).length,
          done: success,
          failed,
          waiting,
          total,
        };
      }
      applyRoomPreviews();
    } catch (_) {
      /* The sidebar still works without a preview. */
    }
  };
  hydrateRoomPreviews();
  /* 预览行是渲染时按当前语言算好写进 DOM 的：切语言后不重算，EN 界面上左边
     一列就成了「群协作已收齐 · 29 件完成」。数据没变，只是文案要重算。 */
  window.addEventListener("bitbot:lang", () => {
    try { hydrateRoomPreviews(); } catch (_) {}
  });
  if (roomListEl) {
    let previewRaf = 0;
    new MutationObserver(() => {
      if (previewRaf) return;
      previewRaf = window.requestAnimationFrame(() => {
        previewRaf = 0;
        applyRoomPreviews();
      });
    }).observe(roomListEl, { childList: true, subtree: true });
  }

  const count = (sel) => document.querySelectorAll(sel).length;
  const setView = (view) => {
    document.body.classList.toggle("v16-view-rooms", view === "rooms");
    /* 侧栏底部这个动作跟着当前 tab 走：群组页写「新建 Bot」是错的。 */
    const nb = document.querySelector("#v16-listfoot .v16-newbot-label");
    if (nb) {
      nb.textContent = view === "rooms" ? tt("v16NewRoom", "新建群组") : tt("newBot", "新建 Bot");
      nb.setAttribute("data-i18n", view === "rooms" ? "v16NewRoom" : "newBot");
    }
    tabs.querySelectorAll("button[data-view]").forEach((b) => {
      b.classList.toggle("on", b.dataset.view === view);
    });
    syncFilterActive(view);
    if (view === "rooms") applyRoomFilter(); else applyBotFilter();
    // The design's 群组 tab is a room surface, not a filtered inbox above a
    // private chat. If no room is open yet, open the first real recent room.
    if (view === "rooms" && !document.body.classList.contains("cmd-view")) {
      const active = window.__appRailCtx && typeof window.__appRailCtx.room === "function"
        ? window.__appRailCtx.room() : null;
      if (!active) {
        const visible = [...document.querySelectorAll("#room-list .sess-row")]
          .filter((row) => row.getClientRects().length > 0);
        /* 先回「最后打开过的群」；没有记录才回今日头条，最后才回第一行。
           以前永远回今日头条 ⇒ 用户明明在用公众号群，点「群组」却被拽走。 */
        let lastId = "";
        try { lastId = localStorage.getItem("bitbot.lastRoom") || ""; } catch (_) { lastId = ""; }
        const remembered = lastId
          ? visible.find((row) => row.dataset.roomId === lastId)
          : null;
        const preferred = visible.find((row) => {
          const n = row.querySelector(".name");
          return n && n.textContent.trim() === "今日头条自媒体团队";
        });
        const first = remembered || preferred || visible[0];
        if (first) first.click();
      }
    }
    if (view === "bots" && !document.body.classList.contains("cmd-view")) {
      /* 从指挥台「进群」时，cmdClose 会先把视图还原成进入指挥台之前的
         那个 tab。如果之前恰好在 Bot 列表，这里会去点 Bit Bot，把刚打开的
         群直接顶掉（实测：banner/群资料全 display:none，用户看到私聊）。
         「正在进群」的短暂窗口内，把这次还原拦成「群组」视图。 */
      if (window.__bbKeepRoomViewUntil && Date.now() < Number(window.__bbKeepRoomViewUntil)) {
        setView("rooms");
        return;
      }
      const active = window.__appRailCtx && typeof window.__appRailCtx.room === "function"
        ? window.__appRailCtx.room() : null;
      if (active) {
        const rows = [...document.querySelectorAll("#bot-list .sess-row")];
        const target = rows.find((row) => {
          const n = row.querySelector(".name");
          return n && n.textContent.replace(/^★\s*/, "").trim() === "Bit Bot";
        }) || rows.find((row) => row.offsetParent !== null);
        if (target) target.click();
      }
    }
  };
  tabs.querySelectorAll("button[data-view]").forEach((b) => {
    b.addEventListener("click", () => setView(b.dataset.view));
  });
  const manage = $("v16-manage");
  if (manage) manage.addEventListener("click", () => openV16BotManager(manage));

  // 7) Footer: one real "新建 Bot" action, pinned under the object list.
  const foot = document.createElement("div");
  foot.id = "v16-listfoot";
  foot.innerHTML = `
    <button type="button" class="v16-newbot">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
      <span class="v16-newbot-label" data-i18n="newBot">新建 Bot</span>
    </button>`;
  const details = $("sb-bots-rooms");
  if (details && details.parentElement) details.insertAdjacentElement("afterend", foot);
  foot.querySelector(".v16-newbot").addEventListener("click", () => {
    /* 群组页的「＋」应该建群，而不是建 Bot。 */
    if (document.body.classList.contains("v16-view-rooms")) {
      openGroupCreate();
      return;
    }
    if (typeof window.openBotCreateForm === "function") window.openBotCreateForm();
  });

  // 8) Composer: one card around the real attachment strip + the real row.
  const composer = $("composer");
  const row = composer && composer.querySelector(".row");
  const strip = $("attachment-strip");
  if (composer && row && strip && strip.parentElement === composer && row.parentElement === composer) {
    const card = document.createElement("div");
    card.className = "v16-composer-card";
    composer.insertBefore(card, strip);
    card.appendChild(strip);
    card.appendChild(row);
    /* 「＋」菜单原本是 #composer 的绝对定位子项，量出来会落在聊天正文左侧
       （偏离输入卡 90px）。把它搬进输入卡，菜单就贴着「＋」展开。 */
    const composerMore = $("composer-more");
    if (composerMore && composerMore.parentElement === composer) card.appendChild(composerMore);

    const modelChip = document.createElement("button");
    modelChip.type = "button";
    /* 模型选择的位置：输入卡工具条的最左端。它是「这一轮用哪个模型」的上下文，
       贴着要发出去的那句话，比挂在聊天头右端更近；头右端留给聊天级动作。
       真入口仍是 #model-switch-chip，这里只做一枚回显 + 转发。 */
    modelChip.className = "v16-model-chip cm-model";
    modelChip.title = "切换模型";
    const label = $("active-model-label");
    const caret =
      '<svg class="cm-model-caret" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    modelChip.innerHTML = '<span class="cm-model-name"></span>' + caret;
    const nameEl = modelChip.querySelector(".cm-model-name");
    const syncModelName = () => {
      const name = ((label && label.textContent) || "").trim() || "默认";
      nameEl.textContent = name;
      modelChip.title = tt("modelPickerTitle", "当前模型：" + name + "（点击切换）")
        .split("{{name}}").join(name);
      modelChip.setAttribute("aria-label",
        tt("modelSwitchLabel", "切换模型，当前 {{name}}").split("{{name}}").join(name));
    };
    syncModelName();
    modelChip.setAttribute("aria-haspopup", "dialog");
    modelChip.setAttribute("aria-expanded", "false");
    /* 点芯片 = 立刻能换模型（平铺清单），不是再开一层「管理面板」。
       管理面板在菜单底部，留给改密钥/加供应商这种低频事。 */
    modelChip.addEventListener("click", () => {
      if (window.bbModelMenu) {
        window.bbModelMenu.toggle();
        return;
      }
      const real = $("model-switch-chip");
      if (real) real.click();
    });
    const modelSlot = $("cm-model-slot");
    if (modelSlot) modelSlot.appendChild(modelChip);
    else actions.insertBefore(modelChip, actions.firstChild);
    if (label) {
      new MutationObserver(syncModelName).observe(label, {
        childList: true, subtree: true, characterData: true,
      });
    }
  }

  // 8a) 第 117 轮：内容工作条不再塞进输入卡。输入框回到「一行字 + 一排工具」
  //     的简洁胶囊；工作条挪到输入框上方，作为一张独立的轻卡（折叠时一行）。
  //     节点与事件一个不改，只换父节点 —— 页面里所有 getElementById("content-workbench-strip")
  //     的读写仍然命中同一份 DOM。
  {
    const wbStrip = $("content-workbench-strip");
    if (wbStrip && composer && composer.parentElement && wbStrip.parentElement === composer) {
      composer.parentElement.insertBefore(wbStrip, composer);
      wbStrip.classList.add("wb-outside-composer");
    }
  }

  // 8b) The current object is the row matching the real header identity.
  //     No new state: the ring follows the same name the header already shows.
  const groupGlyph = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.1"/><path d="M3.6 18.6c0-3 2.4-5.3 5.4-5.3s5.4 2.3 5.4 5.3"/><path d="M15.3 5.1a3.1 3.1 0 0 1 0 6.1"/><path d="M16.7 13.3c2.1.4 3.7 2.3 3.7 4.8"/></svg>`;
  const decorateRoomRows = () => {
    document.querySelectorAll("#room-list .sess-row").forEach((row) => {
      const av = row.querySelector(".sess-avatar");
      if (!av || av.querySelector("img")) return;
      /* 参考的群头像是 2×2 成员色块（RoomAvatar），不是一枚通用人群图标。
         成员 id 就在行自己的 title 里（点击改名提示的前半段），颜色沿用
         avatarColorFor —— 同一个 Bot 在侧栏和消息头永远是同一色。 */
      const ids = String(row.title || "")
        .split("·")[0]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const sig = ids.join(",");
      if (av.dataset.v16Mosaic === sig && av.firstElementChild) return;
      av.dataset.v16Mosaic = sig;
      av.classList.add("v16-room-mosaic");
      av.innerHTML = "";
      if (!ids.length) {
        av.classList.remove("v16-room-mosaic");
        av.innerHTML = groupGlyph;
        av.classList.add("v16-group-avatar");
        return;
      }
      ids.slice(0, 4).forEach((id) => {
        const cell = document.createElement("span");
        cell.className = "v16-mosaic-cell";
        try {
          if (typeof window.avatarColorFor === "function") {
            /* 颜色走自定义属性而不是直接写 background：门禁（token_parity TP-03）
               把「运行时刻直接贴字面色」记成硬欠债，基线是 0。 */
            cell.style.setProperty("--av", window.avatarColorFor(id));
          }
        } catch (_) { /* 颜色只是装饰，取不到就留中性底 */ }
        av.appendChild(cell);
      });
    });
  };
  /* 聊天头的群头像跟侧栏同一张 2×2：直接复制当前群行四格的颜色，
     不重新算色，保证同一群在两处的色块顺序一致。 */
  const syncHeadAvatar = () => {
    if (!roomAvatarEl) return;
    const active = document.querySelector("#room-list .sess-row.v16-active .sess-avatar");
    const cells = active ? [...active.querySelectorAll(".v16-mosaic-cell")] : [];
    if (!cells.length) return;
    const sig = cells.map((c) => c.style.backgroundColor || getComputedStyle(c).backgroundColor).join("|");
    if (roomAvatarEl.dataset.v16Sig === sig) return;
    roomAvatarEl.dataset.v16Sig = sig;
    roomAvatarEl.innerHTML = "";
    cells.forEach((c) => {
      const cell = document.createElement("span");
      cell.className = "v16-mosaic-cell";
      cell.style.setProperty("--av", c.style.backgroundColor || getComputedStyle(c).backgroundColor);
      roomAvatarEl.appendChild(cell);
    });
  };
  const syncActiveRow = () => {
    const name = (botPill && botPill.querySelector(".bot-pill-name") || {}).textContent || "";
    const match = (row) => {
      const rowName = row.querySelector(".name");
      row.classList.toggle("v16-active", !!name && rowName && rowName.textContent.replace(/^★\s*/, "").trim() === name.trim());
    };
    document.querySelectorAll("#bot-list .sess-row").forEach(match);
    document.querySelectorAll("#room-list .sess-row").forEach(match);
    /* 每一块装饰都要独立兜底：任何一块抛错都不该把群头像、预览一起带走。 */
    try { decorateBotRows(); } catch (_) {}
    try { decorateRoomRows(); } catch (_) {}
    try { syncHeadAvatar(); } catch (_) {}
    try { applyRoomPreviews(); } catch (_) {}
  };
  syncActiveRow();
  if (botPill) new MutationObserver(syncActiveRow).observe(botPill, { childList: true, subtree: true, characterData: true });
  if (botListEl) new MutationObserver(syncActiveRow).observe(botListEl, { childList: true, subtree: true });
  if (roomListEl) new MutationObserver(syncActiveRow).observe(roomListEl, { childList: true, subtree: true });

  // 8c) Group info gets the design's read-only "任务" block. It is fed by
  //     tasks.json through the real IPC; no counts or states are fabricated.
  //     The global "定时任务" tab stays the editable routine surface.
  let roomTasksKey = "";
  let roomTasksTimer = 0;
  async function hydrateRoomTasks(roomId) {
    const panel = $("ri-panel-members");
    const list = $("ri-member-list");
    if (!panel || !list || !roomId) return;
    let head = panel.querySelector(".v16-ri-members-head");
    if (!head) {
      head = document.createElement("div");
      head.className = "v16-ri-members-head";
      const h = document.createElement("span");
      h.textContent = labelFor("成员", "成員", "Members");
      const n = document.createElement("span");
      n.className = "v16-ri-members-count";
      head.appendChild(h);
      head.appendChild(n);
      panel.insertBefore(head, list);
    }
    const setCount = () => {
      const n = head.querySelector(".v16-ri-members-count");
      if (n) n.textContent = String(document.querySelectorAll("#ri-member-list .ri-member").length);
    };
    setCount();
    window.setTimeout(setCount, 320);
    /* 成员行是异步渲染的：只在 0ms/320ms 数一次，会长期停在「成员 0」而下面
       明明列着 6 个人。只盯 #ri-member-list 的子节点，并且值变了才写回去——
       盯 body 全树 / 无条件赋值都会自己触发自己，把渲染主线程转死。 */
    const syncCount = () => {
      const n = head.querySelector(".v16-ri-members-count");
      const l = document.getElementById("ri-member-list");
      if (!n || !l) return;
      const v = String(l.querySelectorAll(".ri-member").length);
      if (n.textContent !== v) n.textContent = v;
    };
    if (!window.__bbMembersCountObs) {
      window.__bbMembersCountObs = new MutationObserver(syncCount);
    }
    window.__bbMembersCountObs.disconnect();
    window.__bbMembersCountObs.observe(list, { childList: true });

    let taskRes = null;
    let roomRes = null;
    try {
      taskRes = await window.bitbot.tasks.list();
      roomRes = await window.bitbot.rooms.list().catch(() => null);
    } catch (_) { return; }
    const all = (taskRes && taskRes.tasks) || [];
    const payload = (roomRes && roomRes.rooms) || {};
    const room = (Array.isArray(payload) ? payload : payload.rooms || []).find((r) => r && r.id === roomId);
    const tasks = all.filter((t) => t && t.room_id === roomId && String(t.title || t.task || "").trim());
    const openTasks = tasks.filter((t) => !roomTaskAnswered(t, room));
    const artifacts = [];
    for (const e of ((room && room.transcript) || [])) {
      if (!e) continue;
      /* 成员真写出来的文件（已搬进群目录）也是产物：写进转录的那一刻，
         群里就该看得见 —— 以前只有 final_report 的交付件会被列出来，
         成员交的清单明明存在，页面上一片空白。 */
      if (e.kind === "bot_reply" && Array.isArray(e.files)) {
        for (const f of e.files) {
          if (f && (f.abs || f.path)) artifacts.push({ name: String(f.path || "").split("/").pop(), path: f.abs || f.path, bytes: f.bytes || 0 });
        }
      }
      if (e.kind !== "final_report") continue;
      if (e.deliverable && e.deliverable.path) artifacts.push(e.deliverable);
      for (const a of (e.artifacts || [])) if (a && a.path) artifacts.push(a);
    }
    const uniqArtifacts = [];
    const seenPath = new Set();
    for (const a of artifacts) {
      const path = String(a.path || "");
      if (!path || seenPath.has(path)) continue;
      seenPath.add(path);
      uniqArtifacts.push(a);
    }

    const anchor = list.parentElement === panel ? list.nextSibling : panel.firstChild;
    const key = roomId + "|" + openTasks.length + "|" + openTasks.map((t) => t.id + ":" + t.state).join(",") +
      "|" + uniqArtifacts.map((a) => a.path).join(",");
    const oldTasks = panel.querySelector(".v16-ri-tasks");
    const oldArts = panel.querySelector(".v16-ri-artifacts");
    if (!openTasks.length && !uniqArtifacts.length) {
      if (oldTasks) oldTasks.remove();
      if (oldArts) oldArts.remove();
      roomTasksKey = key;
      return;
    }
    if ((oldTasks || oldArts) && roomTasksKey === key) return;
    if (oldTasks) oldTasks.remove();
    if (oldArts) oldArts.remove();

    const fmtDay = (iso) => {
      const d = new Date(iso);
      if (!Number.isFinite(d.getTime())) return "";
      return String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    };
    if (openTasks.length) {
      const sec = document.createElement("div");
      sec.className = "v16-ri-tasks";
      const taskHead = document.createElement("div");
      taskHead.className = "v16-ri-tasks-head";
      const th = document.createElement("span");
      th.textContent = labelFor("任务", "任務", "Tasks");
      const tn = document.createElement("span");
      tn.className = "v16-ri-tasks-count";
      tn.textContent = String(openTasks.length);
      taskHead.appendChild(th);
      taskHead.appendChild(tn);
      sec.appendChild(taskHead);
      const ordered = openTasks.slice().sort((a, b) =>
        String(b.created_at || "").localeCompare(String(a.created_at || "")));
      for (const t of ordered.slice(0, 4)) {
        const row = document.createElement("div");
        row.className = "v16-ri-task";
        const pill = document.createElement("span");
        const state = String(t.state || "");
        pill.className = "v16-ri-task-state " + (state === "done" ? "done" : "waiting");
        pill.textContent = state === "done" ? labelFor("完成", "完成", "Done") : labelFor("待拍板", "待拍板", "Waiting");
        const main = document.createElement("div");
        main.className = "v16-ri-task-main";
        const nm = document.createElement("div");
        nm.className = "v16-ri-task-name";
        nm.textContent = oneLine(String(t.question || t.title || t.task || "").replace(/[\r\n]+/g, " "), 30);
        const dt = document.createElement("div");
        dt.className = "v16-ri-task-date";
        dt.textContent = fmtDay(t.created_at || t.updated_at);
        main.appendChild(nm);
        main.appendChild(dt);
        row.appendChild(pill);
        row.appendChild(main);
        sec.appendChild(row);
      }
      panel.insertBefore(sec, anchor);
    }
    if (uniqArtifacts.length) {
      const sec = document.createElement("div");
      sec.className = "v16-ri-artifacts";
      const artHead = document.createElement("div");
      artHead.className = "v16-ri-tasks-head";
      const ah = document.createElement("span");
      ah.textContent = labelFor("产物", "產出", "Deliverables");
      const an = document.createElement("span");
      an.className = "v16-ri-tasks-count";
      an.textContent = String(uniqArtifacts.length);
      artHead.appendChild(ah);
      artHead.appendChild(an);
      sec.appendChild(artHead);
      for (const a of uniqArtifacts.slice(0, 4)) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "v16-ri-artifact";
        const icon = document.createElement("span");
        icon.className = "v16-ri-artifact-icon";
        icon.textContent = "▤";
        const main = document.createElement("div");
        main.className = "v16-ri-artifact-main";
        const nm = document.createElement("div");
        nm.className = "v16-ri-artifact-name";
        nm.textContent = oneLine(String(a.name || a.path || "").split("/").pop(), 22);
        const meta = document.createElement("div");
        meta.className = "v16-ri-task-date";
        meta.textContent = a.bytes ? String(a.bytes) + " B" : "";
        main.appendChild(nm);
        if (meta.textContent) main.appendChild(meta);
        row.appendChild(icon);
        row.appendChild(main);
        row.addEventListener("click", async () => {
          try {
            if (window.bitbot && window.bitbot.openArtifact) await window.bitbot.openArtifact(String(a.path));
          } catch (_) { /* keep the rail read-only when the OS refuses */ }
        });
        sec.appendChild(row);
      }
      panel.insertBefore(sec, anchor);
    }
    roomTasksKey = key;
  }
  const scheduleRoomTasks = (roomId) => {
    if (roomTasksTimer) window.clearTimeout(roomTasksTimer);
    roomTasksTimer = window.setTimeout(() => { roomTasksTimer = 0; hydrateRoomTasks(roomId).catch(() => {}); }, 80);
  };

  // 9) Keep the top bar's identity in sync with the real header state.
  let autoRoomId = null;
  const syncIdentity = () => {
    /* 需求视图占的是同一块正文地：顶栏此刻该说「需求台」，
       而不是背后那个被隐藏的群。判断放在最外层，下面的分支都看它。 */
    const inIssues = document.body.classList.contains("v16-issues-view");
    const syncRoomRail = (roomRow, activeRoom, inCmd) => {
      const rail = $("room-rail");
      if (!rail) return;
      /* 指挥台页不叠群资料抽屉：那一栏会把 860 的指挥列挤窄，而且成员/任务
         会在右侧重复一遍。离开指挥台后再按原来的规则自动打开。 */
      if (inCmd) {
        autoRoomId = null;
        if (getComputedStyle(rail).display !== "none") {
          const railApi = window.__bitbotRoomRail;
          if (railApi && typeof railApi.close === "function") railApi.close();
        }
        return;
      }
      if (!roomRow) {
        autoRoomId = null;
        if (getComputedStyle(rail).display !== "none") {
          const railApi = window.__bitbotRoomRail;
          if (railApi && typeof railApi.close === "function") railApi.close();
        }
        return;
      }
      /* 群资料改成按需：进群默认只留「人 + 对话」一条中轴。成员名单和
         产物列表都在标题栏的「群资料」按钮后面；要用时再开，不让 400px
         的抽屉一进来就把阅读列挤偏。 */
      const id = (activeRoom && activeRoom.id) || roomRow.dataset.roomId || roomRow.dataset.botId || "";
      if (autoRoomId && autoRoomId !== id) autoRoomId = null;
    };
    const name = botPill && botPill.querySelector(".bot-pill-name");
    const sub = $("v16-sub");
    if (!sub) return;
    const job = name && name.textContent.trim() ? name.textContent.trim() : "Bit Bot";
    const activeRoom = window.__appRailCtx && typeof window.__appRailCtx.room === "function"
      ? window.__appRailCtx.room() : null;
    /* 第 136 轮（G-03）：没有正在聊的群（composerRoom 为空）时，绝不能拿顶部
       胶囊的名字去反查群行 —— 开助理会话前胶囊还留着上一个群名，按名字
       反查会把旧群「认」回来，syncIdentity 顺手点回群组页，旧群重新
       openRoomChat，刚创建的新会话立刻被顶掉。群行只在真的有 activeRoom
       时按 id 找（找不到再按名字兜底）。 */
    const roomRow = activeRoom
      ? ([...document.querySelectorAll("#room-list .sess-row")].find((row) => row.dataset.roomId === activeRoom.id)
        || [...document.querySelectorAll("#room-list .sess-row")].find((row) => {
          const n = row.querySelector(".name");
          return n && n.textContent.trim() === String(activeRoom.title || job || "");
        }) || null)
      : null;
    const roomMeta = roomRow && roomRow.querySelector(".meta");
    const inCmd = document.body.classList.contains("cmd-view");
    /* 存储读不到 ≠ 群不存在。rooms.json 读失败时侧栏会渲染 .room-list-readfail，
       此时 #room-list 里一条 .sess-row 都没有；如果照旧走「没有 roomRow 就切回
       bots 并点 Bit Bot」，正在看的群会被顶成私聊欢迎页（用户的对话凭空消失，
       门禁里的 read-failure honesty / rebuild 就是这么红的）。读不到就保持原视图，
       把「读不到」留给侧栏和群横幅去说。 */
    const roomsUnreadable = !!document.querySelector("#room-list .room-list-readfail");
    syncRoomRail(roomRow, activeRoom, inCmd);
    if (!inCmd && !roomsUnreadable) {
      if (roomRow) { if (!document.body.classList.contains("v16-view-rooms")) setView("rooms"); }
      else if (document.body.classList.contains("v16-view-rooms")) setView("bots");
    }
    if (roomRow) {
      document.body.classList.add("v16-room-active");
      scheduleRoomTasks((activeRoom && activeRoom.id) || roomRow.dataset.roomId || "");
      const riTitle = $("ri-title");
      const riLabel = labelFor("群资料", "群資料", "Group info");
      if (riTitle && riTitle.textContent !== riLabel) riTitle.textContent = riLabel;
      const roomName = roomRow.querySelector(".name")?.textContent?.trim() || "";
      /* 标题藏起来，胶囊（已被 setView 写成「需求台」）就会露出来；
         两条规则都还在，只是同一时刻只该有一条成立。 */
      if (roomTitleEl) { roomTitleEl.textContent = roomName; roomTitleEl.hidden = inIssues; }
      const members = (roomRow.dataset.v16Members || "").trim();
      const done = Number(roomRow.dataset.v16Done || 0);
      const failed = Number(roomRow.dataset.v16Failed || 0);
      const total = Number(roomRow.dataset.v16Total || 0);
      const waiting = Number(roomRow.dataset.v16Waiting || 0);
      let roomSub = labelFor("群聊", "群組", "Group") + " · " +
        (members ? members + labelFor(" 位成员", " 位成員", " members") : (roomMeta && roomMeta.textContent.trim()) || "");
      if (waiting) roomSub = (members || "0") + labelFor(" 位成员", " 位成員", " members") + " · " +
        waiting + labelFor(" 件待拍板", " 件待拍板", " awaiting");
      else if (total && (done || failed)) roomSub = (members || "0") + labelFor(" 位成员", " 位成員", " members") + " · " +
        done + labelFor(" 件成功", " 件成功", " succeeded") +
        (failed ? " · " + failed + labelFor(" 件没跑通", " 件沒跑通", " failed") : "");
      sub.textContent = roomSub;
    } else {
      document.body.classList.remove("v16-room-active");
      if (roomTitleEl) { roomTitleEl.hidden = true; roomTitleEl.textContent = ""; }
      const botRow = [...document.querySelectorAll("#bot-list .sess-row")].find((row) => {
        const n = row.querySelector(".name");
        return n && n.textContent.replace(/^★\s*/, "").trim() === job;
      });
      /* job 有时被填成名字本身（情报侦察员.job === "情报侦察员"），照抄会让
         头部第二行写成「情报侦察员 · 本机运行」，跟上面的名字重复一遍。
         job 等于名字时退到 description（真职责）。 */
      const b0 = botRow && botRow.__bot;
      /* 第 128 轮：助理包会话（无对应 Bot 行）用助理自己的角色，不退成「当前对话」。 */
      const act = window.__activeAssistant && window.__activeAssistant.name === job ? window.__activeAssistant : null;
      const role = plainBotCopy(act
        ? String(act.job || "")
        : (b0 ? ((b0.job && b0.job.trim() !== String(b0.name || "").trim() ? b0.job : "") || b0.description || b0.job) : ""));
      /* The model now has its own pill in the header; repeating it here made
         the title line a second status area. Role + where it runs is enough. */
      sub.textContent = oneLine(role || (job === "Bit Bot" ? labelFor("通用助手", "通用助手", "General assistant") : labelFor("当前对话", "目前對話", "Current chat")), 18) +
        " · " + labelFor("本机运行", "本機執行", "local");
    }
  };
  syncIdentity();
  /* 跨作用域桥：从指挥台「进群」走的是 openRoomChat（index.html 里另一个
     IIFE）。它关掉指挥台、设好 composerRoom 之后，这里必须再跑一次身份
     同步，否则 body 还停在对话视图，群 banner/群资料抽屉都 display:none。 */
  window.__v16SyncIdentity = syncIdentity;
  window.__bbOpenGroupCreate = () => { try { openGroupCreate(); } catch (_) {} };
  /* 身份行是渲染时按当前语言拼好的字符串（角色 + · + 本机运行），
     sweep 翻不了带变量的句子 ⇒ 切语言时重算一次。 */
  window.addEventListener("bitbot:lang", () => {
    try { syncIdentity(); } catch (_) {}
  });
  if (botPill) new MutationObserver(syncIdentity).observe(botPill, { childList: true, subtree: true, characterData: true });
  if (botListEl) new MutationObserver(syncIdentity).observe(botListEl, { childList: true, subtree: false });
  if (roomListEl) new MutationObserver(syncIdentity).observe(roomListEl, { childList: true, subtree: false });

  // 10) Command view: the bar and the object pane follow the task axis.
  let cmdApplied = false;
  let panelWasOpenOnCmd = "none";
  let priorView = "bots";
  const setPlaceholder = (text) => {
    const f = $("sb-search");
    if (f && f.placeholder !== text) f.placeholder = text;
  };
  const syncCommand = () => {
    const cmd = document.body.classList.contains("cmd-view");
    if (roomBtn) roomBtn.hidden = cmd || !fnRoom || fnRoom.hidden;
    if (cmdBlock) cmdBlock.hidden = !cmd;
    const actionBox = top.querySelector(".v16-actions");
    if (cmd && cmdActions && actionBox && cmdActions.parentElement !== actionBox) {
      actionBox.insertBefore(cmdActions, actionBox.firstChild);
    } else if (!cmd && cmdActions && actionBox && cmdActions.parentElement === actionBox) {
      cmdActions.remove();
    }
    if (cmd && !cmdApplied) {
      cmdApplied = true;
      priorView = document.body.classList.contains("v16-view-rooms") ? "rooms" : "bots";
      /* 指挥台是独立视图：任何右栏（群资料 / 对话详情 / 电脑 / 能力）在这里
         都不该叠着——群资料重复成员与任务，对话详情讲的是另一个对象。
         以前只收「群资料」，开着「对话详情」进指挥台就会把指挥列挤窄。
         统一走 __appRailCtx.setPanel 这个唯一写点，并记住原栏位以便回来恢复。 */
      const ctxPanel = window.__appRailCtx;
      panelWasOpenOnCmd = ctxPanel && typeof ctxPanel.panel === "function"
        ? String(ctxPanel.panel() || "none")
        : (window.__bitbotRoomRail && window.__bitbotRoomRail.isOpen && window.__bitbotRoomRail.isOpen() ? "room" : "none");
      if (panelWasOpenOnCmd !== "none") {
        if (ctxPanel && typeof ctxPanel.setPanel === "function") {
          try { ctxPanel.setPanel("none"); } catch (_) { /* ignore */ }
        } else {
          const railApi = window.__bitbotRoomRail;
          if (railApi && typeof railApi.close === "function") railApi.close();
        }
      }
      autoRoomId = null;
      setView("rooms");
      setPlaceholder("搜索团队 / 成员");
      // The design's first screen is "要你拍板"; use the real bucket, not a copy.
      window.setTimeout(() => {
        const b = document.querySelector('#cmd-buckets [data-cmd-tab="needs_you"]');
        if (b) b.click();
      }, 60);
    } else if (!cmd && cmdApplied) {
      cmdApplied = false;
      setView(priorView);
      setPlaceholder("搜索 Bot / 群组");
      if (panelWasOpenOnCmd && panelWasOpenOnCmd !== "none") {
        const restore = panelWasOpenOnCmd;
        const ctxBack = window.__appRailCtx;
        const canRestore = restore !== "room" || !!(ctxBack && typeof ctxBack.room === "function" && ctxBack.room());
        if (canRestore && restore === "room" && window.__bitbotRoomRail && typeof window.__bitbotRoomRail.open === "function") {
          window.__bitbotRoomRail.open().catch(() => {});
        } else if (canRestore && ctxBack && typeof ctxBack.setPanel === "function") {
          try { ctxBack.setPanel(restore); } catch (_) { /* ignore */ }
        }
      }
      panelWasOpenOnCmd = "none";
    }
  };
  new MutationObserver(syncCommand).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  syncCommand();


  // 11) Bot 管理：760×640 表格，只用真实 bots.json 字段。
  //     点一行就是打开那个 Bot；启用/停用按隐藏状态如实显示。
  let bmModal = null;
  let bmQuery = "";
  let bmStatus = "all";
  function openV16BotManager(trigger) {
    if (!bmModal) {
      bmModal = document.createElement("div");
      bmModal.id = "v16-bm-modal";
      bmModal.className = "v16-bm-modal";
      bmModal.hidden = true;
      bmModal.innerHTML = `
        <div class="v16-bm-sheet" role="dialog" aria-modal="true" aria-labelledby="v16-bm-title">
          <div class="v16-bm-head">
            <div>
              <div class="v16-bm-title" id="v16-bm-title">Bot 管理</div>
              <div class="v16-bm-sub" id="v16-bm-sub"></div>
            </div>
            <button type="button" class="v16-bm-x" aria-label="关闭">×</button>
          </div>
          <div class="v16-bm-tools">
            <input type="search" id="v16-bm-q" placeholder="搜索名字或能力" autocomplete="off" />
            <div class="v16-bm-seg">
              <button type="button" data-bm-status="all" class="on">全部</button>
              <button type="button" data-bm-status="on">启用</button>
              <button type="button" data-bm-status="off">停用</button>
            </div>
          </div>
          <div class="v16-bm-tablewrap">
            <table class="v16-bm-table">
              <thead><tr><th>Bot</th><th>能力</th><th>状态</th><th>最近</th><th>启用</th></tr></thead>
              <tbody id="v16-bm-body"></tbody>
            </table>
          </div>
          <div class="v16-bm-foot">
            <span id="v16-bm-stat"></span>
            <div class="v16-bm-actions">
              <button type="button" data-bm-action="newgroup">新建群组</button>
              <button type="button" data-bm-action="templates">模板市场</button>
              <button type="button" data-bm-action="connect">连接应用</button>
              <button type="button" data-bm-action="newbot" class="primary">新建 Bot</button>
            </div>
          </div>
        </div>`;
      document.body.appendChild(bmModal);

      bmModal.addEventListener("click", (ev) => {
        if (ev.target === bmModal) closeV16BotManager();
      });
      bmModal.querySelector(".v16-bm-x").addEventListener("click", closeV16BotManager);
      const q = bmModal.querySelector("#v16-bm-q");
      q.addEventListener("input", () => { bmQuery = q.value; renderV16BotManager(); });
      bmModal.querySelectorAll("[data-bm-status]").forEach((b) => {
        b.addEventListener("click", () => { bmStatus = b.dataset.bmStatus; renderV16BotManager(); });
      });
      bmModal.querySelector('[data-bm-action="newgroup"]').addEventListener("click", () => {
        closeV16BotManager();
        openGroupCreate();
      });
      bmModal.querySelector('[data-bm-action="templates"]').addEventListener("click", () => {
        closeV16BotManager();
        const real = $("marketplace-btn");
        if (real) real.click();
      });
      /* v16 把「连接应用」唯一那颗入口留在了被藏起来的 rail-more 弹层里
         （#connect-apps-btn），界面上没有任何可见的门 —— 用户找不到「连接应用」
         这件事就是它。管理面板本来就是 v16 的「模板/Bot/群」中枢，连接应用放在这里，
         跟模板市场并排，才和「管理」这个词对得上。 */
      bmModal.querySelector('[data-bm-action="connect"]').addEventListener("click", () => {
        closeV16BotManager();
        const real = $("connect-apps-btn");
        if (real) real.click();
      });
      bmModal.querySelector('[data-bm-action="newbot"]').addEventListener("click", () => {
        closeV16BotManager();
        if (typeof window.openBotCreateForm === "function") window.openBotCreateForm();
      });
    }
    bmQuery = "";
    bmStatus = "all";
    const q = bmModal.querySelector("#v16-bm-q");
    if (q) q.value = "";
    renderV16BotManager();
    bmModal.hidden = false;
    document.body.classList.add("v16-bm-open");
    window.setTimeout(() => q && q.focus(), 30);
    if (trigger) bmModal.dataset.trigger = "v16-manage";
  }

  function closeV16BotManager() {
    if (!bmModal) return;
    bmModal.hidden = true;
    document.body.classList.remove("v16-bm-open");
  }

  function currentBots() {
    return [...document.querySelectorAll("#bot-list .sess-row, #hidden-bot-list .sess-row")]
      .map((r) => r.__bot).filter(Boolean);
  }
  function capabilityTags(b) {
    const raw = Array.isArray(b && b.tags) && b.tags.length
      ? b.tags
      : String((b && b.job) || "").split(/[·、,，/]+/);
    return raw.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 3);
  }

  function renderV16BotManager() {
    if (!bmModal) return;
    const bots = currentBots();
    const enabled = bots.filter((b) => !b.hidden).length;
    const pinned = bots.filter((b) => b.pinned).length;
    const sub = bmModal.querySelector("#v16-bm-sub");
    if (sub) sub.textContent = `${bots.length} 个 Bot · ${enabled} 启用 · ${bots.length - enabled} 停用 · ${pinned} 置顶`;
    const stat = bmModal.querySelector("#v16-bm-stat");
    if (stat) stat.textContent = `已启用 ${enabled} · 停用 ${bots.length - enabled} · 改动即时生效`;
    const allBtn = bmModal.querySelector('[data-bm-status="all"]');
    const onBtn = bmModal.querySelector('[data-bm-status="on"]');
    const offBtn = bmModal.querySelector('[data-bm-status="off"]');
    if (allBtn) allBtn.textContent = `全部 ${bots.length}`;
    if (onBtn) onBtn.textContent = `启用 ${enabled}`;
    if (offBtn) offBtn.textContent = `停用 ${bots.length - enabled}`;
    bmModal.querySelectorAll("[data-bm-status]").forEach((b) => {
      b.classList.toggle("on", b.dataset.bmStatus === bmStatus);
    });
    const body = bmModal.querySelector("#v16-bm-body");
    if (!body) return;
    body.textContent = "";
    const query = bmQuery.trim().toLowerCase();
    const rows = bots.filter((b) => {
      if (bmStatus === "on" && b.hidden) return false;
      if (bmStatus === "off" && !b.hidden) return false;
      if (!query) return true;
      return ((b.name || "") + " " + (b.job || "") + " " + (b.description || "")).toLowerCase().includes(query);
    });
    if (!rows.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.className = "v16-bm-empty";
      td.textContent = "没有匹配的 Bot";
      tr.appendChild(td);
      body.appendChild(tr);
      return;
    }
    rows.forEach((b) => {
      const tr = document.createElement("tr");
      tr.dataset.agentId = b.id;
      tr.tabIndex = 0;
      const botTd = document.createElement("td");
      const av = document.createElement("span");
      av.className = "v16-bm-avatar";
      av.textContent = String(b.name || "B").trim().slice(0, 1);
      const nameWrap = document.createElement("span");
      nameWrap.className = "v16-bm-namewrap";
      const nm = document.createElement("span");
      nm.className = "v16-bm-name";
      nm.textContent = b.name || b.id;
      if (b.pinned) {
        const pin = document.createElement("span");
        pin.className = "v16-bm-pin";
        pin.textContent = "置顶";
        nm.appendChild(pin);
      }
      const role = document.createElement("span");
      role.className = "v16-bm-role";
      role.textContent = oneLine(plainBotCopy(b.job || b.description || ""), 24) || "—";
      nameWrap.append(nm, role);
      botTd.append(av, nameWrap);
      const jobTd = document.createElement("td");
      jobTd.className = "v16-bm-caps";
      const tags = capabilityTags(b);
      if (!tags.length) jobTd.textContent = "—";
      else tags.forEach((tag) => {
        const pill = document.createElement("span");
        pill.className = "v16-bm-tag";
        pill.textContent = tag;
        jobTd.appendChild(pill);
      });
      const stateTd = document.createElement("td");
      stateTd.className = "v16-bm-state";
      const dot = document.createElement("span");
      dot.className = "v16-bm-dot" + (b.hidden ? " off" : "");
      const stateText = document.createElement("span");
      stateText.textContent = b.hidden ? "已停用" : "空闲";
      const stateWrap = document.createElement("span");
      stateWrap.className = "v16-bm-statewrap";
      stateWrap.append(dot, stateText);
      stateTd.appendChild(stateWrap);
      const timeTd = document.createElement("td");
      timeTd.className = "v16-bm-time";
      timeTd.textContent = rowTime(b.updated_at) || "—";
      const enabledTd = document.createElement("td");
      enabledTd.className = "v16-bm-enablecell";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "v16-bm-toggle" + (b.hidden ? "" : " on");
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", b.hidden ? "false" : "true");
      toggle.setAttribute("aria-label", (b.hidden ? "启用 " : "停用 ") + (b.name || b.id));
      const knob = document.createElement("span");
      toggle.appendChild(knob);
      toggle.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        if (toggle.disabled) return;
        toggle.disabled = true;
        try {
          const res = await window.bitbot.bots.op({ phrase: (b.hidden ? "unhide bot " : "hide bot ") + b.id });
          if (!res || !res.ok) {
            const statEl = bmModal.querySelector("#v16-bm-stat");
            if (statEl) statEl.textContent = "改动失败 · " + ((res && res.error) || "内核未返回原因");
            toggle.disabled = false;
            return;
          }
          b.hidden = !b.hidden;
          window.setTimeout(renderV16BotManager, 250);
        } catch (err) {
          toggle.disabled = false;
        }
      });
      enabledTd.appendChild(toggle);
      tr.append(botTd, jobTd, stateTd, timeTd, enabledTd);
      const open = () => {
        closeV16BotManager();
        const row = document.querySelector(`#bot-list .sess-row[data-agent-id="${b.id}"]`);
        if (row) row.click();
      };
      tr.addEventListener("click", open);
      tr.addEventListener("keydown", (ev) => { if (ev.key === "Enter") open(); });
      body.appendChild(tr);
    });
  }

  // Real group creation: the kernel already owns "create group chat"; this
  // sheet only collects a title and 2–6 real bots, then calls the same op.
  let gcModal = null;
  const gcSelected = new Set();
  function ensureGroupCreate() {
    if (gcModal) return gcModal;
    gcModal = document.createElement("div");
    gcModal.id = "v16-gc-modal";
    gcModal.className = "v16-bm-modal v16-gc-modal";
    gcModal.hidden = true;
    gcModal.innerHTML = `
      <div class="v16-bm-sheet v16-gc-sheet" role="dialog" aria-modal="true" aria-labelledby="v16-gc-title">
        <div class="v16-bm-head">
          <div>
            <div class="v16-bm-title" id="v16-gc-title">新建群组</div>
            <div class="v16-bm-sub" id="v16-gc-sub">从已建 Bot 里选 2–6 个；群名可留空，创建后出现在「群组」里。</div>
          </div>
          <button type="button" class="v16-bm-x" aria-label="关闭">×</button>
        </div>
        <div class="v16-gc-body">
          <div class="v16-gc-field">
            <span>群名</span>
            <input id="v16-gc-name" type="text" maxlength="40" placeholder="例如：品牌内容小组" autocomplete="off" />
            <small>留空按成员自动命名，例如「Group · 情报侦察员 + 内容主笔」。</small>
          </div>
          <div class="v16-gc-members-head"><span>成员</span><b id="v16-gc-count">0 / 6</b></div>
          <div class="v16-gc-chips" id="v16-gc-chips"><span class="v16-gc-empty">还没有成员</span></div>
          <div class="v16-gc-search"><input id="v16-gc-search" type="search" placeholder="搜索 37 个 Bot" autocomplete="off" /></div>
          <div class="v16-gc-list" id="v16-gc-list"></div>
          <div class="v16-gc-status" id="v16-gc-status"></div>
        </div>
        <div class="v16-bm-foot">
          <span>⌘↵ 创建 · Esc 取消</span>
          <div class="v16-bm-actions">
            <button type="button" class="v16-gc-cancel">取消</button>
            <button type="button" class="v16-gc-create" disabled>创建群组</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(gcModal);
    const close = () => { gcModal.hidden = true; document.body.classList.remove("v16-bm-open"); };
    gcModal.querySelector(".v16-bm-x").addEventListener("click", close);
    gcModal.querySelector(".v16-gc-cancel").addEventListener("click", close);
    gcModal.addEventListener("click", (ev) => { if (ev.target === gcModal) close(); });
    gcModal._close = close;
    gcModal.querySelector("#v16-gc-list").addEventListener("click", (ev) => {
      const add = ev.target.closest("[data-gc-add]");
      if (!add) return;
      const id = add.dataset.gcAdd;
      if (!id) return;
      if (gcSelected.size >= 6) { setGroupCreateStatus("最多选 6 个"); return; }
      gcSelected.add(id);
      setGroupCreateStatus("");
      renderGroupCreateBots();
      syncGroupCreate();
    });
    gcModal.querySelector("#v16-gc-chips").addEventListener("click", (ev) => {
      const rm = ev.target.closest("[data-gc-remove]");
      if (!rm) return;
      gcSelected.delete(rm.dataset.gcRemove);
      setGroupCreateStatus("");
      renderGroupCreateBots();
      syncGroupCreate();
    });
    gcModal.querySelector("#v16-gc-search").addEventListener("input", (ev) => {
      gcQuery = String(ev.target.value || "").trim().toLowerCase();
      renderGroupCreateBots();
    });
    gcModal.querySelector(".v16-gc-create").addEventListener("click", createGroupFromSheet);
    document.addEventListener("keydown", (ev) => {
      if (gcModal && !gcModal.hidden && ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
        ev.preventDefault();
        if (gcSelected.size >= 2 && gcSelected.size <= 6) createGroupFromSheet();
      }
    });
    return gcModal;
  }
  function setGroupCreateStatus(text) {
    if (!gcModal) return;
    const status = gcModal.querySelector("#v16-gc-status");
    if (!status) return;
    status.textContent = text || "";
    status.dataset.locked = "";
  }
  function syncGroupCreate() {
    if (!gcModal) return;
    const n = gcSelected.size;
    const countEl = gcModal.querySelector("#v16-gc-count");
    const btn = gcModal.querySelector(".v16-gc-create");
    if (countEl) countEl.textContent = `${n} / 6`;
    if (btn) btn.disabled = n < 2 || n > 6;
    const chips = gcModal.querySelector("#v16-gc-chips");
    if (chips) {
      const bots = currentBots();
      chips.textContent = "";
      if (!n) {
        const empty = document.createElement("span");
        empty.className = "v16-gc-empty";
        empty.textContent = "还没有成员";
        chips.appendChild(empty);
      } else {
        for (const id of gcSelected) {
          const b = bots.find((x) => x.id === id);
          if (!b) continue;
          const chip = document.createElement("span");
          chip.className = "v16-gc-chip";
          chip.textContent = b.name || b.id;
          const x = document.createElement("button");
          x.type = "button";
          x.dataset.gcRemove = id;
          x.setAttribute("aria-label", "移除 " + (b.name || b.id));
          x.textContent = "×";
          chip.appendChild(x);
          chips.appendChild(chip);
        }
      }
    }
    const status = gcModal.querySelector("#v16-gc-status");
    if (status && !status.dataset.locked) status.textContent = n < 2 ? "至少选 2 个" : n > 6 ? "最多选 6 个" : "";
  }
  function renderGroupCreateBots() {
    const list = gcModal && gcModal.querySelector("#v16-gc-list");
    if (!list) return;
    const all = currentBots().filter((b) => !b.hidden);
    const total = all.length;
    const search = gcModal.querySelector("#v16-gc-search");
    if (search) search.placeholder = `搜索 ${total} 个 Bot`;
    list.textContent = "";
    const rows = all.filter((b) => {
      if (gcSelected.has(b.id)) return false;
      if (!gcQuery) return true;
      return ((b.name || "") + " " + (b.job || "") + " " + (b.description || "")).toLowerCase().includes(gcQuery);
    });
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "v16-gc-noresult";
      empty.textContent = gcQuery ? "没有匹配的 Bot" : "已选满 6 个，或没有可用 Bot";
      list.appendChild(empty);
      return;
    }
    rows.forEach((b) => {
      const row = document.createElement("div");
      row.className = "v16-gc-row";
      const av = document.createElement("span");
      av.className = "v16-bm-avatar";
      av.textContent = String(b.name || "B").trim().slice(0, 1);
      const main = document.createElement("span");
      main.className = "v16-gc-main";
      const nm = document.createElement("span");
      nm.className = "v16-gc-name";
      nm.textContent = b.name || b.id;
      const job = document.createElement("span");
      job.className = "v16-gc-job";
      job.textContent = oneLine(plainBotCopy(b.job || b.description || ""), 40);
      main.append(nm, job);
      const add = document.createElement("button");
      add.type = "button";
      add.className = "v16-gc-add";
      add.dataset.gcAdd = b.id;
      add.textContent = "+ 加入";
      add.disabled = gcSelected.size >= 6;
      row.append(av, main, add);
      list.appendChild(row);
    });
  }
  function openGroupCreate() {
    ensureGroupCreate();
    gcSelected.clear();
    gcQuery = "";
    const name = gcModal.querySelector("#v16-gc-name");
    const search = gcModal.querySelector("#v16-gc-search");
    if (name) name.value = "";
    if (search) search.value = "";
    setGroupCreateStatus("");
    const status = gcModal.querySelector("#v16-gc-status");
    if (status) status.dataset.locked = "";
    renderGroupCreateBots();
    syncGroupCreate();
    gcModal.hidden = false;
    document.body.classList.add("v16-bm-open");
    gcModal.querySelector("#v16-gc-name")?.focus();
  }
  async function createGroupFromSheet() {
    if (!gcModal || gcSelected.size < 2 || gcSelected.size > 6) return;
    const btn = gcModal.querySelector(".v16-gc-create");
    const status = gcModal.querySelector("#v16-gc-status");
    const nameEl = gcModal.querySelector("#v16-gc-name");
    const title = (nameEl && nameEl.value.trim()) || "";
    btn.disabled = true;
    btn.textContent = "创建中…";
    status.dataset.locked = "1";
    status.textContent = "";
    try {
      const csv = [...gcSelected].join(",");
      const res = await window.bitbot.bots.op({ phrase: "create group chat bots=" + csv + " title=" + encodeURIComponent(title) });
      if (!res || !res.ok) {
        status.textContent = "创建失败 · " + ((res && res.error) || "内核未返回原因");
        btn.disabled = false;
        return;
      }
      status.textContent = "已创建";
      gcModal._close();
      hydrateRoomPreviews();
      const roomId = res.room_id || (res.room && res.room.id) || (res.result && res.result.room_id);
      window.setTimeout(() => {
        hydrateRoomPreviews();
        if (!roomId) return;
        const row = roomListEl && roomListEl.querySelector(`.sess-row[data-room-id="${roomId}"]`);
        if (row) row.click();
      }, 900);
    } catch (err) {
      status.textContent = "创建失败 · " + String((err && err.message) || err);
    } finally {
      if (btn) { btn.textContent = "创建群组"; btn.disabled = gcSelected.size < 2 || gcSelected.size > 6; }
    }
  }
  let gcQuery = "";
  const roomNewBtn = $("v16-room-new");
  if (roomNewBtn) roomNewBtn.addEventListener("click", openGroupCreate);

  // Group identity rows: keep the real speaker/time the app rendered, add the
  // real Bot role and a small avatar so a room reads like the design, not an
  // anonymous wall of text. Nothing here invents a speaker.
  const rsPalette = ["#7a5af8", "#0f9b8e", "#b1456b", "#2f7d95", "#9b6b2f", "#5d6b82"];
  function rsColor(name) {
    const s = String(name || "");
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return rsPalette[h % rsPalette.length];
  }
  function decorateRoomSpeakers() {
    const bots = currentBots();
    document.querySelectorAll("#log .room-speaker").forEach((head) => {
      if (head.classList.contains("v16-rs-done")) return;
      head.classList.add("v16-rs-done");
      const nameEl = head.querySelector(".rs-name");
      const name = String((nameEl && nameEl.textContent) || "").trim();
      if (!name) return;
      const bot = bots.find((b) => b && String(b.name || b.id) === name);
      const av = document.createElement("span");
      av.className = "v16-rs-avatar";
      av.textContent = name === "系统" ? "系" : name.slice(0, 1);
      av.style.setProperty("--rs-avatar", rsColor(name));
      /* 「我」本来就有名字，再挂一个圆角「我」头像会读成「我 我」。 */
      if (name !== "我") head.insertBefore(av, head.firstChild);
      if (!bot) return;
      const roleText = oneLine(plainBotCopy(bot.job || bot.description || ""), 18);
      if (!roleText) return;
      /* 「公众号数据复盘」+「公众号数据复盘师」是同一件事，两段名字并排只会让
         每一行消息头多一块粗体噪音。角色只在真的能补充身份时显示（如 kkk 的头条主编）。 */
      if (roleText.includes(name) || name.includes(roleText)) return;
      const role = document.createElement("span");
      role.className = "v16-rs-role";
      role.textContent = roleText;
      if (nameEl && nameEl.nextSibling) head.insertBefore(role, nameEl.nextSibling);
      else head.appendChild(role);
    });
  }
  function decorateDmHeads() {
    const bots = currentBots();
    document.querySelectorAll("#log .msg.assistant .msg-grok-head").forEach((head) => {
      const nameEl = head.querySelector(".msg-grok-name");
      if (!nameEl) return;
      const name = String(nameEl.textContent || "").trim();
      const bot = bots.find((b) => b && String(b.name || b.id) === name);
      // The message builder in the app still paints the brand mark directly
      // (no is-brand class). The design's message face is the initial, so swap
      // only this real brand glyph; other Bot faces are untouched.
      if (name === "Bit Bot") {
        const av = head.querySelector(".msg-grok-avatar");
        if (av && av.querySelector("svg")) {
          av.textContent = "B";
          av.classList.add("v16-letter-avatar");
        }
      }
      const roleText = oneLine(plainBotCopy((bot && (bot.job || bot.description)) || (name === "Bit Bot" ? labelFor("通用助手", "通用助手", "General assistant") : "")), 16);
      /* 第 168 轮： Bot 的 job 常常就等于名字（「数据复盘师 · 数据复盘师」），
         标识行里再写一遍只会变成噪音；和群消息走同一条去重口径。 */
      if (roleText && (roleText === name || roleText.includes(name) || name.includes(roleText))) {
        const dup = head.querySelector(".v16-msg-role");
        if (dup) dup.remove();
        return;
      }
      let role = head.querySelector(".v16-msg-role");
      if (!roleText) { if (role) role.remove(); return; }
      if (!role) {
        role = document.createElement("span");
        role.className = "v16-msg-role";
        nameEl.insertAdjacentElement("afterend", role);
      }
      if (role.textContent !== roleText) role.textContent = roleText;
    });
  }
  // Real timestamps from sessions.json (never synthesized): the design puts
  // the clock beside the sender role, and under the black user bubble.
  const clockOf = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return "";
    const hm = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    /* 第 108 轮（走查 P2-5）：凌晨 00:00 的旧消息只写「00:00」看着像没取到时间的占位符。
       不是今天的消息带上月-日（MM-DD HH:MM），今天仍只写时刻。 */
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return hm;
    return String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0") + " " + hm;
  };
  const decorateDmTimes = () => {
    document.querySelectorAll("#log .msg.assistant .msg-grok-head").forEach((head) => {
      const msg = head.closest(".msg");
      const at = msg && msg.dataset.v16At;
      const clock = clockOf(at);
      let el = head.querySelector(".v16-msg-time");
      if (!clock) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement("span");
        el.className = "v16-msg-time";
        const role = head.querySelector(".v16-msg-role");
        const name = head.querySelector(".msg-grok-name");
        (role || name || head.lastElementChild).insertAdjacentElement("afterend", el);
      }
      if (el.textContent !== clock) el.textContent = clock;
    });
    document.querySelectorAll("#log .msg.user:not(.room-user)").forEach((msg) => {
      const clock = clockOf(msg.dataset.v16At);
      let el = msg.querySelector(".v16-user-time");
      if (!clock) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement("span");
        el.className = "v16-msg-time v16-user-time";
        msg.appendChild(el);
      }
      if (el.textContent !== clock) el.textContent = clock;
    });
  };
  const rsLog = $("log");
  if (rsLog) {
    decorateRoomSpeakers();
    decorateDmHeads();
    decorateDmTimes();
    new MutationObserver(() => { decorateRoomSpeakers(); decorateDmHeads(); decorateDmTimes(); }).observe(rsLog, { childList: true, subtree: true });
  }

  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    if (gcModal && !gcModal.hidden) { gcModal._close(); return; }
    if (bmModal && !bmModal.hidden) closeV16BotManager();
  });
  document.documentElement.classList.add("v16-ready");
})();

/* Command dock: the command view otherwise has no bottom input, which breaks
   the ChatView silhouette. Typing here goes through the real "去对话安排"
   path, then hands the text to the real composer and sends it. */
(() => {
  if (document.getElementById("cmd-dock")) return;
  const dock = document.createElement("div");
  dock.id = "cmd-dock";
  dock.innerHTML =
    '<div class="cmd-dock-card">' +
    '<input id="cmd-dock-input" type="text" autocomplete="off" aria-label="给团队安排任务" placeholder="给团队安排任务…" data-i18n-ph="cmdDockPlaceholder" data-i18n-aria="cmdDockPlaceholder" />' +
    '<button type="button" id="cmd-dock-send" aria-label="发送" data-i18n-aria="cmdDockSend">' +
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m6 11 6-6 6 6"/></svg>' +
    '</button></div>';
  document.body.appendChild(dock);
  const input = dock.querySelector("#cmd-dock-input");
  const send = dock.querySelector("#cmd-dock-send");
  const fireComposer = (text) => {
    const real = document.getElementById("text");
    const go = document.getElementById("send");
    if (!real) return false;
    real.value = text;
    real.dispatchEvent(new Event("input", { bubbles: true }));
    if (typeof window.autoGrow === "function") window.autoGrow();
    real.focus();
    if (go && !go.disabled) go.click();
    return true;
  };
  const submit = () => {
    const text = String(input.value || "").trim();
    if (!text) return;
    const enterChat = document.querySelector("[data-cmd-goto-chat]");
    if (document.body.classList.contains("cmd-view") && enterChat) {
      enterChat.click();
      let tries = 0;
      const timer = window.setInterval(() => {
        if (!document.body.classList.contains("cmd-view") || tries++ > 20) {
          window.clearInterval(timer);
          fireComposer(text);
        }
      }, 50);
      return;
    }
    fireComposer(text);
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  });
  send.addEventListener("click", submit);
})();

/* H-07：欢迎卡不再有独立回答框（底部输入框是唯一起点），旧回车桥接一并移除。 */
document.addEventListener("click", (event) => {
  const x = event.target && event.target.closest ? event.target.closest("#welcome-x") : null;
  if (!x) return;
  const card = document.getElementById("welcome-card");
  if (card) card.style.display = "none";
});

/* While the command centre is open, any real conversation row is an intent to
   leave it. Without this, clicking the Bit Bot row switched the selected
   session but left the command surface on screen, which read as "the click did
   nothing". Close first, then let the row's own handler open the chat. */
document.addEventListener("click", (event) => {
  const row = event.target && event.target.closest
    ? event.target.closest("#room-list .sess-row, #bot-list .sess-row")
    : null;
  if (!row || !document.body.classList.contains("cmd-view")) return;
  /* 群行不算「要离开」：指挥台本来就是按群切换的，点一个群应该换作用域、
     继续留在指挥台看这个团队的概况。以前这里无条件 close()，把
     index.html 里 pickScope 那条判断整个抵消掉 —— 于是「换群」变成了
     「被扔回群聊」，这就是用户说的那条逻辑不对。 */
  if (row.closest("#room-list")) return;
  /* Bot 行同理但更细：单聊没有「团队」，切过去只会得到一张空面板，所以
     不切作用域、也不跳走 —— 在右栏「团队成员」里把这个 Bot 点出来。
     事件在这里截住，行自己的 openRoomChat 就不会再跑。 */
  const botRow = row.closest("#bot-list");
  if (botRow) {
    const bid = botRow.dataset.agentId || "";
    const ok = window.__bitbotCommand && typeof window.__bitbotCommand.focusMember === "function"
      ? window.__bitbotCommand.focusMember(bid)
      : false;
    /* 必须 stopImmediatePropagation：document 上还有一条同阶段的兜底监听，
       stopPropagation 拦不住它 —— 它会把面板关掉，「点 Bot 不跳走」就白做。 */
    event.stopImmediatePropagation();
    event.preventDefault();
    if (!ok) return;
  }
  try {
    if (window.__bitbotCommand && typeof window.__bitbotCommand.close === "function") {
      window.__bitbotCommand.close();
    }
  } catch (_) { /* keep the row's own navigation as the fallback */ }
}, true);

/* Settings is an overlay everywhere. The rail item and the overflow menu still
   go through appRailGo("settings"), which closes the command surface and leaves
   a 56px rail. Intercept those entries before the rail handler. */
document.addEventListener("click", function (ev) {
  var el = ev.target && ev.target.closest
    ? ev.target.closest('#app-rail .app-rail-item[data-app-domain="settings"], #rail-more-popup .app-rail-item[data-app-domain="settings"]')
    : null;
  if (!el || typeof window.__bitbotOpenSettings !== "function") return;
  ev.preventDefault();
  ev.stopPropagation();
  window.__bitbotOpenSettings(el);
}, true);

/* ── 首屏回到上次的会话 ────────────────────────────────────────────────
   参考工程的 ChatView 一进来就落在最近那条会话上；真实 app 之前每次都是
   DM 欢迎页，等于把「上次聊到哪」丢了。这里只记「用户最后一次点开的那个
   群 / Bot」，下次启动把它点开；没有记录（新装）或那条会话已经不在了，
   仍旧回到欢迎页 —— 不造默认会话，也不改欢迎页本身。 */
(function restoreLastConversation() {
  var KEY = "bb.lastConv";
  var readSaved = function () {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return null;
      var v = JSON.parse(raw);
      return v && v.id ? v : null;
    } catch (_) { return null; }
  };
  var writeSaved = function (kind, id) {
    if (!id) return;
    try { localStorage.setItem(KEY, JSON.stringify({ kind: kind, id: id })); } catch (_) {}
  };
  document.addEventListener("click", function (ev) {
    var row = ev.target && ev.target.closest ? ev.target.closest("#agents .sess-row") : null;
    if (!row) return;
    if (row.dataset.roomId) writeSaved("room", row.dataset.roomId);
    else if (row.dataset.agentId) writeSaved("bot", row.dataset.agentId);
  }, true);

  var saved = readSaved();
  if (!saved) return;
  var tries = 0;
  var timer = setInterval(function () {
    tries += 1;
    var sel = saved.kind === "room"
      ? '#room-list .sess-row[data-room-id="' + saved.id + '"]'
      : '#bot-list .sess-row[data-agent-id="' + saved.id + '"]';
    var row = document.querySelector(sel);
    /* 等列表渲染：最多 6 秒。找不到就放弃，留在欢迎页。 */
    if (!row) {
      if (tries > 30) clearInterval(timer);
      return;
    }
    clearInterval(timer);
    if (document.body.classList.contains("cmd-view")) return;
    if (row.classList.contains("v16-active")) return;
    try { row.click(); } catch (_) {}
  }, 200);
})();

/* ── 地点栏的「当前」跟着眼睛走 ────────────────────────────────────────
   #app-rail 上的 data-app-domain 是唯一的当前域。以前只有点地点栏才会改它，
   所以从指挥台 / 设置点进一个群之后，地点栏还亮着上一颗（自动化或设置），
   群已经在眼前了，栏上却说你在别处。这里补一条单向同步：进了会话就是
   「对话」，开了设置就是「设置」，关掉再回到「对话」。只改高亮和域属性，
   不调 appRailGo，避免为了同步再跑一遍真正的导航。 */
(function syncRailCurrent() {
  var rail = document.getElementById("app-rail");
  if (!rail) return;
  function mark(domain) {
    if (rail.getAttribute("data-app-domain") === domain) return;
    rail.setAttribute("data-app-domain", domain);
    try { document.body.setAttribute("data-app-domain", domain); } catch (_) {}
    var items = rail.querySelectorAll(".app-rail-item");
    for (var i = 0; i < items.length; i++) {
      if (items[i].getAttribute("data-app-domain") === domain) items[i].setAttribute("aria-current", "page");
      else items[i].removeAttribute("aria-current");
    }
  }
  document.addEventListener("click", function (ev) {
    var row = ev.target && ev.target.closest ? ev.target.closest("#agents .sess-row") : null;
    if (!row) return;
    /* 群行在指挥台里是**换作用域**，不是离开：这条兜底会把上面
       pickScope 的结果连同面板一起收掉，用户点一个群就被扔回群聊。
       ⇒ 群行不管，交给行自己的 pickScope。 */
    if (row.closest("#room-list")) return;
    /* 行自己的导航先跑，再补高亮；指挥台若还挂着也一并收掉。 */
    setTimeout(function () {
      mark("chat");
      if (document.body.classList.contains("cmd-view")) {
        var cmd = window.__bitbotCommand;
        if (cmd && typeof cmd.close === "function") { try { cmd.close(); } catch (_) {} }
      }
    }, 0);
  }, true);

  /* 设置不是一个「域」：它盖在当前的对话上，关掉还回原来那一段。所以齿轮
     不抢 data-app-domain（抢了会被关指挥台时的 cmdSyncRailDomain("chat")
     顶回去），只用自己的一枚 is-active 表示「面板开着」。 */
  var gear = document.getElementById("v16-rail-settings");
  var panel = document.getElementById("settings-panel");
  if (gear && panel) {
    var sync = function () {
      /* .bb-modal 是 position:fixed，offsetParent 恒为 null —— 用它判可见会
         永远得到「关着」。改用有没有布局盒。 */
      var open = panel.getClientRects().length > 0 && getComputedStyle(panel).display !== "none";
      gear.classList.toggle("is-active", !!open);
      gear.setAttribute("aria-expanded", open ? "true" : "false");
    };
    new MutationObserver(sync).observe(panel, { attributes: true, attributeFilter: ["style", "hidden", "class"] });
    sync();
  }
})();

