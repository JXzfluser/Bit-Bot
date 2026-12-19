/* botark_chat_rows.js — 第 203 轮：A16 单聊消息行对齐 BotArk MessageList / MessageBubble
 *
 * BotArk 一行消息（src/renderer/src/components/chat/MessageBubble.tsx）：
 *   [28px 圆头像在左列] [气泡 max-w 78% / 18px 圆角 / 14·24] [气泡下 11px meta 行：时间 + 操作，hover 显形]
 * BitBot 的 app_main 把「头像 + 名字 + 角色 + 时间」塞成气泡上方一行 .msg-grok-head，
 * 操作条 .msg-actions 又绝对定位在右上角 —— 所以对话区看起来还是旧的三段式。
 *
 * 本模块在渲染后做一次轻量重排（不重建按钮、不碰业务监听）：
 *   1) 新 .ark-row-av 左列承载头像（从 .msg-grok-head 里搬出来）；
 *   2) 头部剩下的名字 / 角色 / 时间并入 .msg-actions 作 meta 行前导（.msg-actions 仍是
 *      .msg 直接子节点 —— renderReactions 里的 el.insertBefore(row, bar) 不失效）；
 *   3) 连续同一 Bot 的后续消息标 .ark-row--cont（头像位留空，对齐 BotArk run 头像只露一次）；
 *   4) 群聊（#main.v16-rooms-scope）、宿主回执卡、媒体卡、调试消息一律不动。
 * 不新增可见文案（名字/角色/时间都来自既有节点），不加同步 IPC，不改 app_main.js。
 */
(function () {
  "use strict";
  if (window.__bitbotArkChatRows) return;

  var SKIP_RE = /(?:^|\s)(?:room-reply|room-report|room-confirm|room-user|room-working|room-deduped|room-error|room-partial|host-notice-card|debug-only|media|room-run-card|room-system)(?:\s|$)/;

  function eligible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (!el.classList.contains("msg") || !el.classList.contains("assistant")) return false;
    if (SKIP_RE.test(String(el.className || ""))) return false;
    return !!el.querySelector(":scope > .msg-grok-head");
  }

  function decorate(el) {
    if (el.classList.contains("ark-row")) return false;
    var head = el.querySelector(":scope > .msg-grok-head");
    if (!head) return false;
    el.classList.add("ark-row");

    /* 1) 头像搬进左列槽 */
    var av = head.querySelector(".msg-grok-avatar");
    var avWrap = document.createElement("div");
    avWrap.className = "ark-row-av";
    if (av) avWrap.appendChild(av);
    el.insertBefore(avWrap, el.firstChild);

    /* 2) 名字 / 角色 / 时间 + 操作条合成一条 meta 行（操作条保持 .msg 直接子节点） */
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
    return true;
  }

  /* 连续同一 Bot 的消息：后一条不重复头像（BotArk run 只在第一条露头像） */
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

  function scan() {
    try {
      var main = document.getElementById("main");
      if (!main || main.classList.contains("v16-rooms-scope")) return 0;
      var log = document.getElementById("log");
      if (!log) return 0;
      var n = 0;
      var list = log.querySelectorAll(":scope > .msg.assistant:not(.ark-row)");
      for (var i = 0; i < list.length; i++) {
        if (eligible(list[i]) && decorate(list[i])) n++;
      }
      markRuns(log);
      return n;
    } catch (_) {
      return 0;
    }
  }

  setInterval(scan, 800);
  /* 首屏与切换会话后尽快重排一次（不等下一轮轮询） */
  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", scan);
    document.addEventListener("click", function (ev) {
      var t = ev.target;
      if (t && t.closest && t.closest(".agent-item, .sb-recent-row, #app-rail .app-rail-item")) {
        setTimeout(scan, 120);
        setTimeout(scan, 600);
      }
    }, true);
  }
  window.__bitbotArkChatRows = { scan: scan, decorate: decorate };
})();