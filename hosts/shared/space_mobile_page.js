"use strict";

/**
 * space_mobile_page.js — 第 242 轮（ADR 0018 P2）：手机端只读会话页（控制面 GET /m 返回的自包含 HTML）。
 *
 * 设计：
 *   - 无外部资源（无 CDN/字体/图片），CSP 只放行内联样式脚本 + 同源 fetch；
 *   - 手机首次打开 → 用电脑上的同一套账号（昵称 + 口令）登录，或凭加入码加入；令牌存 localStorage（bbd_ 设备令牌）；
 *   - 会话列表 / 会话正文来自控制面 /v1/space/conversations*（控制面用空间主人的只读 GitHub 令牌现场读私有仓合成），
 *     本页不接触 GitHub 令牌；纯只读，不提供发送/删除；
 *   - 所有用户数据只用 textContent 渲染（不拼 innerHTML），防注入；
 *   - 文案中文，错误一律人话，不显示 errcode/路径/令牌。
 */

function renderMobilePage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light">
<title>BitBot 空间 · 手机只读</title>
<style>
:root{
  --bg0:#f5f5f5; --surface:#ffffff; --ink:#1c1c1c;
  --line:rgb(28 28 28 / .08); --line-strong:rgb(28 28 28 / .14);
  --fill:rgb(28 28 28 / .06); --accent:#1e86fc; --accent-ink:#ffffff;
  --ok:#14c16f; --warn:#f59312; --danger:#e72e3b; --muted:rgb(28 28 28 / .52);
  --shadow-soft:0 1px 2px rgb(0 0 0 / .04);
  --font:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue","Segoe UI",Roboto,"Noto Sans SC",sans-serif;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--bg0);color:var(--ink);font:14px/1.5 var(--font);-webkit-font-smoothing:antialiased}
button,input{font:inherit;color:inherit}
.wrap{max-width:640px;margin:0 auto;padding:0 14px 28px;min-height:100vh;display:flex;flex-direction:column}
.top{display:flex;align-items:center;gap:8px;padding:16px 2px 12px;min-height:52px}
.top h1{font-size:17px;font-weight:600;margin:0;flex:1;letter-spacing:.01em}
.who{display:flex;align-items:center;gap:8px;padding:0 2px 12px}
.who-avatar{flex:none;width:28px;height:28px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:rgb(30 134 252 / .12);color:var(--accent);font-size:12px;font-weight:600;line-height:1}
.who-name{font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.who-role{flex:none;display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 8px;border-radius:999px;background:var(--fill);font-size:11px;font-weight:500;color:var(--muted);white-space:nowrap}
.who-role.owner{background:rgb(20 193 111 / .12);color:var(--ink)}
.who-role.owner::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--ok)}
.pill{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:999px;font-size:11px;font-weight:500;background:var(--fill);color:var(--muted);white-space:nowrap}
.pill.dot::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--ok)}
.pill.readonly::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--warn)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow-soft);padding:16px}
.hint{font-size:12px;line-height:1.6;color:var(--muted);margin:8px 0 0}
.title{font-size:15px;font-weight:600;margin:0 0 10px}
.field{margin-top:10px}
.field label{display:block;font-size:12px;color:var(--muted);margin-bottom:4px}
.field input{width:100%;height:40px;padding:0 12px;border-radius:10px;border:1px solid var(--line-strong);background:var(--surface);outline:none}
.field input:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgb(30 134 252 / .12)}
.cta{width:100%;height:40px;margin-top:14px;border:0;border-radius:999px;background:var(--accent);color:var(--accent-ink);font-size:14px;font-weight:600;letter-spacing:.01em;cursor:pointer}
.cta:active{transform:scale(.98)}
.cta:disabled{opacity:.35;cursor:default;transform:none}
.link{display:block;width:100%;margin-top:10px;padding:8px;border:0;background:transparent;color:var(--muted);font-size:12px;cursor:pointer;text-align:center}
.link:active{opacity:.6}
.msg{margin-top:12px;padding:10px 12px;border-radius:12px;font-size:12.5px;line-height:1.55;background:rgb(231 46 59 / .09);color:var(--ink)}
.msg.info{background:var(--fill);color:var(--muted)}
.row{display:flex;align-items:center;gap:8px}
.row .grow{flex:1;min-width:0}
.ghost{height:30px;padding:0 12px;border-radius:999px;border:0;background:var(--fill);color:var(--ink);font-size:12px;cursor:pointer;white-space:nowrap}
.ghost:active{transform:scale(.97)}
.list{margin-top:12px;display:flex;flex-direction:column;gap:10px}
.item{display:block;width:100%;text-align:left;background:var(--surface);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow-soft);padding:13px 14px;cursor:pointer}
.item:active{background:var(--fill)}
.item .t{display:flex;align-items:center;gap:8px}
.item .name{flex:1;min-width:0;font-size:13.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.item .cnt{flex:none;font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
.item .pv{margin-top:4px;font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.item .tm{margin-top:3px;font-size:11px;color:rgb(28 28 28 / .34);font-variant-numeric:tabular-nums}
.empty{margin-top:12px;border:1px dashed var(--line-strong);border-radius:16px;padding:26px 16px;text-align:center;color:var(--muted);font-size:12.5px;line-height:1.7;background:var(--surface)}
.empty b{display:block;color:var(--ink);font-size:13.5px;font-weight:600;margin-bottom:4px}
.bubble-wrap{margin-top:12px;display:flex;flex-direction:column;gap:10px}
.bubble{max-width:92%;padding:10px 12px;border-radius:14px;font-size:13.5px;line-height:1.65;white-space:pre-wrap;word-break:break-word;background:var(--surface);border:1px solid var(--line);box-shadow:var(--shadow-soft);align-self:flex-start}
.bubble.me{align-self:flex-end;background:rgb(30 134 252 / .10);border-color:rgb(30 134 252 / .18)}
.bubble .who{display:block;font-size:11px;color:var(--muted);margin-bottom:3px}
.foot{margin-top:18px;text-align:center;font-size:11px;color:rgb(28 28 28 / .34);line-height:1.6}
.spin{margin:26px auto;color:var(--muted);font-size:12.5px;text-align:center}
.hidden{display:none !important}
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <h1 id="h-title">BitBot 空间</h1>
    <span class="pill readonly">只读</span>
    <button type="button" class="ghost hidden" id="b-logout">退出</button>
  </div>
  <div class="who hidden" id="who-bar">
    <span class="who-avatar" id="who-avatar" aria-hidden="true">?</span>
    <span class="who-name" id="who-name"></span>
    <span class="who-role" id="who-role"></span>
  </div>

  <div id="v-login" class="hidden">
    <div class="card">
      <div class="title" id="login-title">登录你的空间</div>
      <p class="hint" id="login-hint">用和电脑端相同的昵称与口令。登录后手机能看这个空间里的对话，但不会改动任何内容。</p>
      <div class="field hidden" id="f-code">
        <label for="i-code">加入码（空间主人给的 8 位码）</label>
        <input id="i-code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="例如 ABCD2345">
      </div>
      <div class="field">
        <label for="i-name">昵称</label>
        <input id="i-name" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="你在空间里的名字">
      </div>
      <div class="field">
        <label for="i-pass">口令</label>
        <input id="i-pass" type="password" autocomplete="current-password" placeholder="至少 10 位">
      </div>
      <button type="button" class="cta" id="b-submit">登录并查看对话</button>
      <button type="button" class="link" id="b-mode">还没有账号？用加入码加入</button>
      <div class="msg hidden" id="m-login"></div>
    </div>
    <p class="foot">用电脑上同一个账号登录，手机和电脑看的是同一份对话。<br>对话存在你的 GitHub 私有仓里，这里只读。</p>
  </div>

  <div id="v-list" class="hidden">
    <div class="row">
      <div class="grow hint" id="l-who" style="margin:0"></div>
      <button type="button" class="ghost" id="b-refresh">刷新</button>
    </div>
    <div id="l-msg" class="msg info hidden"></div>
    <div id="l-list" class="list"></div>
  </div>

  <div id="v-detail" class="hidden">
    <div class="row">
      <button type="button" class="ghost" id="b-back">← 返回</button>
      <div class="grow"></div>
    </div>
    <div class="title" id="d-title" style="margin:14px 2px 0"></div>
    <div class="hint" id="d-meta" style="margin:4px 2px 0"></div>
    <div id="d-msg" class="msg hidden"></div>
    <div id="d-body" class="bubble-wrap"></div>
    <p class="foot">数据来自你的 GitHub 私有仓 · 只读</p>
  </div>
</div>
<script>
(function () {
  var KEY = "bitbot.mobile.session";
  var state = { session: null, mode: "login", list: [], current: null, busy: false };
  function $(id) { return document.getElementById(id); }
  function show(id, on) { $(id).classList.toggle("hidden", !on); }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function msgOf(code) {
    var map = {
      invalid_credentials: "昵称或口令不对，再试一次",
      too_many_auth_failures: "试错太多次了，请一分钟后再试",
      invalid_invite: "加入码不对或已经过期，请让空间主人重新生成",
      name_taken: "这个昵称已经有人在用，换一个吧",
      name_required: "请先填昵称",
      weak_password: "口令至少需要 10 位",
      github_not_configured: "空间主人还没开启手机读取：请在电脑上「设置 → 账号与同步」里确认数据仓库和读取授权后再刷新",
      github_token_invalid: "仓库读取授权失效了，请空间主人在电脑上重新授权后再试",
      github_forbidden: "仓库读取权限不够，请空间主人确认授权能读这个私有仓",
      github_rate_limited: "GitHub 暂时限流，请过一会儿再刷新",
      github_unreachable: "暂时连不上 GitHub，请稍后再试",
      repo_not_found: "找不到共享仓库，请空间主人检查数据仓库设置",
      unauthorized: "登录已失效，请重新登录",
      session_not_found: "这条对话不在仓库里了，可能已被删除",
      network: "网络不稳定，请稍后再试"
    };
    return map[code] || "操作没成功，请稍后再试";
  }
  function fmtTime(iso) {
    if (!iso) return "";
    var t = Date.parse(iso);
    if (isNaN(t)) return "";
    var d = new Date(t), now = new Date();
    function p(n) { return n < 10 ? "0" + n : "" + n; }
    var hm = p(d.getHours()) + ":" + p(d.getMinutes());
    if (d.toDateString() === now.toDateString()) return "今天 " + hm;
    if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + hm;
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + hm;
  }
  function loadSession() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      return s && typeof s.token === "string" && s.token ? s : null;
    } catch (_) { return null; }
  }
  function saveSession(s) { try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch (_) {} }
  function setMsg(id, text, kind) {
    var n = $(id);
    if (!text) { n.classList.add("hidden"); n.textContent = ""; return; }
    n.textContent = text;
    n.className = "msg" + (kind === "info" ? " info" : "");
  }
  function call(method, path, body, token) {
    var headers = { "content-type": "application/json" };
    if (token) headers.authorization = "Bearer " + token;
    return fetch(path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined })
      .then(function (res) {
        return res.text().then(function (t) {
          var j = null;
          try { j = JSON.parse(t); } catch (_) { j = null; }
          if (!res.ok || !j || j.ok === false) {
            var code = (j && (j.error || j.code)) || ("http_" + res.status);
            var err = new Error(code);
            err.code = code;
            err.status = res.status;
            throw err;
          }
          return j;
        });
      }, function () { var e = new Error("network"); e.code = "network"; throw e; });
  }
  function setView(v) {
    show("v-login", v === "login");
    show("v-list", v === "list");
    show("v-detail", v === "detail");
    show("b-logout", v !== "login");
    var signedIn = v !== "login" && state.session;
    show("who-bar", Boolean(signedIn));
    if (signedIn) {
      var nm = String(state.session.name || "");
      var owner = state.session.role === "owner";
      $("who-avatar").textContent = (nm || "?").slice(0, 1).toUpperCase();
      $("who-name").textContent = nm;
      $("who-role").textContent = owner ? "空间主人" : "成员";
      $("who-role").className = "who-role" + (owner ? " owner" : "");
    }
    $("h-title").textContent = (state.session && state.session.spaceName) || "BitBot 空间";
  }
  function renderLogin() {
    var join = state.mode === "join";
    show("f-code", join);
    $("login-title").textContent = join ? "用加入码加入空间" : "登录你的空间";
    $("b-submit").textContent = join ? "加入并查看对话" : "登录并查看对话";
    $("b-mode").textContent = join ? "已有账号？直接登录" : "还没有账号？用加入码加入";
    $("i-pass").setAttribute("autocomplete", join ? "new-password" : "current-password");
    setView("login");
  }
  function submitLogin() {
    if (state.busy) return;
    var join = state.mode === "join";
    var name = $("i-name").value.trim();
    var pass = $("i-pass").value;
    var code = $("i-code").value.trim().toUpperCase();
    if (join && !code) { setMsg("m-login", "请先填加入码"); return; }
    if (!name) { setMsg("m-login", "请先填昵称"); return; }
    if (!pass) { setMsg("m-login", "请先填口令"); return; }
    state.busy = true;
    $("b-submit").disabled = true;
    setMsg("m-login", "");
    var payload = { name: name, password: pass, device_name: "手机网页" };
    if (join) payload.code = code;
    call("POST", join ? "/v1/space/redeem" : "/v1/space/login", payload)
      .then(function (j) {
        state.session = { token: j.token, name: (j.member && j.member.name) || name, role: (j.member && j.member.role) || "member", spaceName: (j.space && j.space.name) || "BitBot 空间" };
        saveSession(state.session);
        $("i-pass").value = "";
        return loadList();
      })
      .catch(function (e) { setMsg("m-login", msgOf(e.code)); })
      .then(function () { state.busy = false; $("b-submit").disabled = false; });
  }
  function logout(silent) {
    state.session = null;
    state.list = [];
    state.current = null;
    saveSession(null);
    setMsg("m-login", "");
    renderLogin();
    if (!silent) setMsg("m-login", "已退出", "info");
  }
  function renderList() {
    var box = $("l-list");
    clear(box);
    $("l-who").textContent = "你好，" + (state.session ? state.session.name : "") + " · 这个空间里的对话（只读）";
    if (!state.list.length) {
      var e = el("div", "empty");
      e.appendChild(el("b", null, "仓库里还没有对话"));
      e.appendChild(document.createTextNode("在电脑上聊几句后，对话会自动出现在这里；下拉或点「刷新」再看。"));
      box.appendChild(e);
      return;
    }
    state.list.forEach(function (c) {
      var b = el("button", "item");
      b.type = "button";
      var t = el("div", "t");
      t.appendChild(el("span", "name", c.title || "对话"));
      t.appendChild(el("span", "cnt", (c.message_count || 0) + " 条"));
      b.appendChild(t);
      if (c.preview) b.appendChild(el("div", "pv", c.preview));
      b.appendChild(el("div", "tm", fmtTime(c.updated_at || c.created_at)));
      b.addEventListener("click", function () { openConversation(c.id); });
      box.appendChild(b);
    });
  }
  function loadList() {
    if (!state.session) return Promise.resolve();
    setView("list");
    setMsg("l-msg", "正在读取…", "info");
    return call("GET", "/v1/space/conversations", null, state.session.token)
      .then(function (j) {
        state.list = Array.isArray(j.conversations) ? j.conversations : [];
        setMsg("l-msg", state.list.length ? "" : "");
        renderList();
      })
      .catch(function (e) {
        if (e.code === "unauthorized") { logout(true); setMsg("m-login", msgOf("unauthorized")); return; }
        state.list = [];
        renderList();
        setMsg("l-msg", msgOf(e.code));
      });
  }
  function openConversation(id) {
    state.current = id;
    setView("detail");
    $("d-title").textContent = "…";
    $("d-meta").textContent = "";
    clear($("d-body"));
    setMsg("d-msg", "正在读取…", "info");
    call("GET", "/v1/space/conversations/" + encodeURIComponent(id), null, state.session.token)
      .then(function (j) {
        var c = j.conversation || {};
        setMsg("d-msg", "");
        $("d-title").textContent = c.title || "对话";
        $("d-meta").textContent = (c.message_count || 0) + " 条消息 · " + fmtTime(c.updated_at || c.created_at);
        var body = $("d-body");
        clear(body);
        (c.messages || []).forEach(function (m) {
          var mine = m.role === "user";
          var b = el("div", "bubble" + (mine ? " me" : ""));
          b.appendChild(el("span", "who", mine ? "你" : (m.role === "assistant" ? "助手" : (m.role || "消息"))));
          b.appendChild(document.createTextNode(String(m.text || "")));
          body.appendChild(b);
        });
      })
      .catch(function (e) {
        if (e.code === "unauthorized") { logout(true); setMsg("m-login", msgOf("unauthorized")); return; }
        setMsg("d-msg", msgOf(e.code));
      });
  }
  $("b-submit").addEventListener("click", submitLogin);
  $("b-mode").addEventListener("click", function () { state.mode = state.mode === "join" ? "login" : "join"; setMsg("m-login", ""); renderLogin(); });
  $("b-logout").addEventListener("click", function () { logout(false); });
  $("b-refresh").addEventListener("click", function () { loadList(); });
  $("b-back").addEventListener("click", function () { state.current = null; setView("list"); renderList(); });
  $("i-pass").addEventListener("keydown", function (ev) { if (ev.key === "Enter") submitLogin(); });
  state.session = loadSession();
  if (state.session) loadList(); else renderLogin();
})();
</script>
</body>
</html>`;
}

module.exports = { renderMobilePage };