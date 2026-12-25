/* features/session_recent.js — 侧栏「最近对话 / 这个 Bot 的对话」区（第 271 轮抽出并收口）。
 *
 * 为什么改：以前这块只认「标题不是 · DM 的最近 4 条」。点「公号主理人」后，
 * 它自己的会话（场景包建的「今晚一篇…」、私聊 DM）都不在它名下显示 —— 用户
 * 只能在全局会话列表里一条条找，体感就是「选中对话才看得到它的内容，而不是
 * 选中公号主理人就看到它里面的对话」。
 *
 * 现在：会话归属只有一个口径（window.__bbSessionIdentity.sessionOwnerBotId，
 * assistant.id 优先、旧「· DM」标题兜底）：
 *   · 选中的是非默认 Bot → 只列它名下的会话，标题写「「公号主理人」的对话」；
 *   · 选中的是默认 Bit Bot（或还没选）→ 沿用「最近对话」：无归属 + Bit Bot 名下。
 * 只建节点、不拼 HTML（用户/模型标题一律 textContent）。
 */
(function () {
  var DEFAULT_BOT_ID = "agent-bit";
  var MAX_DEFAULT = 4;
  var MAX_BOT = 12;

  function t(ctx, key, params) {
    try {
      if (typeof ctx.t === "function") return String(ctx.t(key, params || {}) || key);
    } catch (_) { /* ignore */ }
    return key;
  }

  function ownerId(row, ctx) {
    var api = (typeof window !== "undefined" && window.__bbSessionIdentity) || null;
    if (api && typeof api.sessionOwnerBotId === "function") {
      try { return String(api.sessionOwnerBotId(row, ctx.bots || []) || ""); } catch (_) { /* fallback */ }
    }
    return "";
  }

  function isDefaultScope(ctx) {
    var activeId = String(ctx.activeBotId || "");
    if (!activeId || activeId === DEFAULT_BOT_ID) return true;
    var bot = (ctx.bots || []).find(function (b) { return b && String(b.id) === activeId; });
    return !!(bot && /^Bit Bot$/i.test(String(bot.name || "").replace(/^★\s*/, "").trim()));
  }

  function scopeRows(rows, ctx) {
    var activeId = String(ctx.activeBotId || "");
    var isDefault = isDefaultScope(ctx);
    var list = (Array.isArray(rows) ? rows : []).filter(function (s) {
      if (!s || !s.id) return false;
      var oid = ownerId(s, ctx);
      if (oid) return isDefault ? oid === DEFAULT_BOT_ID : oid === activeId;
      /* 没有归属：普通「新建对话」算默认 Bit Bot 的；助理包会话（assistant.id 不是 Bot）不算。 */
      return isDefault && !(s.assistant && s.assistant.id);
    }).filter(function (s) {
      /* 空白测试会话不占侧栏；当前刚新建的那条（哪怕 0 条消息）留着。 */
      return String(s.id) === String(ctx.activeSessionId || "") || Number(s.message_count || 0) > 0;
    }).sort(function (a, b) {
      return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    });
    return { isDefault: isDefault, list: list.slice(0, isDefault ? MAX_DEFAULT : MAX_BOT) };
  }

  function ensureBox(doc) {
    var botList = doc.getElementById("bot-list");
    if (!botList || !botList.parentNode) return null;
    var box = doc.getElementById("sb-recent-sessions");
    if (!box) {
      box = doc.createElement("div");
      box.id = "sb-recent-sessions";
      box.className = "sb-recent";
      botList.parentNode.insertBefore(box, botList.nextSibling);
    }
    /* 第 168 轮：最近对话是「你现在能回到哪里」，比 Bot 目录更该靠前。 */
    var agentsEl = doc.getElementById("agents");
    if (agentsEl && box.parentNode !== agentsEl) {
      var groups = doc.getElementById("sb-bots-rooms");
      agentsEl.insertBefore(box, groups || null);
    }
    return box;
  }

  function render(rows, ctx) {
    if (!ctx) return;
    var doc = (typeof document !== "undefined" && document) || null;
    if (!doc) return;
    var box = ensureBox(doc);
    if (!box) return;
    var scoped = scopeRows(rows, ctx);
    var list = scoped.list;
    box.textContent = "";
    box.hidden = !list.length;
    if (!list.length) return;
    var activeBot = (ctx.bots || []).find(function (b) { return b && String(b.id) === String(ctx.activeBotId || ""); });
    var activeName = activeBot ? String(activeBot.name || "").replace(/^★\s*/, "").trim() : "";
    var head = doc.createElement("div");
    head.className = "sb-recent-head";
    head.textContent = scoped.isDefault
      ? t(ctx, "sbRecentChats")
      : t(ctx, "sbBotChats", { name: activeName || "Bot" });
    box.appendChild(head);
    list.forEach(function (s) {
      var row = doc.createElement("button");
      row.type = "button";
      row.className = "sb-recent-row" + (String(s.id) === String(ctx.activeSessionId || "") ? " active" : "");
      row.dataset.sessionId = String(s.id);
      var nm = doc.createElement("span");
      nm.className = "sb-recent-name";
      var rawTitle = String(s.title || "").trim();
      var isNew = /^(新建对话|新對話|New chat)$/i.test(rawTitle);
      var isDm = /^(.*?)\s*·\s*(?:DM|对话)\s*$/i.test(rawTitle);
      var pv = String(s.preview || "").replace(/\s+/g, " ").trim();
      if ((isNew || isDm) && pv) nm.textContent = pv.length > 20 ? pv.slice(0, 20) + "…" : pv;
      else if (isNew || isDm) nm.textContent = t(ctx, "newChat");
      else nm.textContent = rawTitle || t(ctx, "newChat");
      row.appendChild(nm);
      var tm = doc.createElement("span");
      tm.className = "sb-recent-time";
      var d = s.updated_at ? new Date(s.updated_at) : null;
      tm.textContent = d && !isNaN(d.getTime()) ? (d.getMonth() + 1) + "/" + d.getDate() : "";
      row.appendChild(tm);
      row.addEventListener("click", function () {
        if (typeof ctx.open === "function") ctx.open(String(s.id));
      });
      box.appendChild(row);
    });
  }

  window.__bbRenderRecentSessions = render;
  window.__bbSessionRecentScope = scopeRows;
})();