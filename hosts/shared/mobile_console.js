"use strict";

/**
 * mobile_console.js — 手机浏览器里的「远程指挥」面。
 *
 * 为什么单独一页：
 *   Desktop 的 index.html 依赖 Electron 的 window.bitbot，浏览器打不开；
 *   手机在外面最需要的又不是整张桌面，而是「发一句、看它干到哪、随时改向」。
 *   这一页只做这件事，走的是产品已有的 POST /v1/turn（同一颗 MoonBit 大脑），
 *   不是第二个执行器。
 *
 * 视觉口径（2026-12-05）：和 PC 对话面同一套 token / 同一套消息结构。
 *   - 用户：墨色气泡 18px + 极轻投影，名字/时间在气泡上方右侧（PC 同款）
 *   - Bot：不加气泡边框，头像方块 22 + 名字 13/600 + 时间 11 等宽（PC 同款）
 *   - 圆角/分隔线/灰阶全部取 hosts/desktop/surface_base.css 的语义变量
 *   ⇒ 同一句话在两端看起来是同一个产品，而不是「另一个网页」。
 *
 * 安全边界：
 *   - 页面本身不含任何凭证；token 只从 URL fragment（#t=…）读一次，然后放
 *     localStorage。fragment 不会进服务端访问日志。
 *   - 没有 token 就只显示连接卡，不假装已连上。
 *   - /v1/turn 的鉴权、设备登记、429/401 全部沿用服务端原有口径；
 *     这一页不绕过、不降级。
 */
function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderMobileConsole(opts) {
  const o = opts || {};
  const hostName = escapeHtml(o.hostName || "Desktop");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,maximum-scale=1">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme:light)">
<meta name="theme-color" content="#0f0f10" media="(prefers-color-scheme:dark)">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="robots" content="noindex,nofollow">
<title>Bit Bot · 远程指挥</title>
<style>
/* ── 与 hosts/desktop/surface_base.css 同一套语义 token ───────────────── */
:root{
  --bg:#ffffff;--surface:#ffffff;--surface-2:#f5f5f5;
  --ink:#1c1c1c;--ink-2:rgba(28,28,28,.76);--muted:rgba(28,28,28,.64);--faint:rgba(28,28,28,.44);
  --line:rgba(28,28,28,.08);--line-2:rgba(28,28,28,.05);
  --ok:#1f7a45;--danger:#b3403a;
  --radius-card:14px;--radius-bubble:18px;--radius-pill:22px;
  --shadow-1:0 1px 2px rgba(0,0,0,.10);
  --shadow-pop:0 12px 32px rgba(0,0,0,.10);
  --top-bg:rgba(255,255,255,.88);
  --composer-bg:rgba(255,255,255,.94);
}
/* 深色：与 PC 的 html[data-theme="dark"] 同一组值，跟随系统 */
@media (prefers-color-scheme:dark){
  :root{
    --bg:#0f0f10;--surface:#171719;--surface-2:#1d1d20;
    --ink:#f2f2f3;--ink-2:rgba(242,242,243,.74);--muted:rgba(242,242,243,.52);--faint:rgba(242,242,243,.34);
    --line:rgba(255,255,255,.10);--line-2:rgba(255,255,255,.06);
    --ok:#57c07d;--danger:#d9766d;
    --shadow-1:0 1px 2px rgba(0,0,0,.45);
    --shadow-pop:0 12px 32px rgba(0,0,0,.55);
    --top-bg:rgba(15,15,16,.86);
    --composer-bg:rgba(15,15,16,.92);
  }
  html{-webkit-color-scheme:dark}
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{height:100%}
body{
  margin:0;background:var(--bg);color:var(--ink);overflow-x:hidden;
  font:15px/1.62 -apple-system,"system-ui","Segoe UI","Source Han Sans SC","Noto Sans SC","PingFang SC",sans-serif;
  overscroll-behavior-y:none;
  -webkit-font-smoothing:antialiased;
}
button,input,textarea{font:inherit;color:inherit}
.app{
  min-height:100dvh;display:flex;flex-direction:column;
  padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom);
}

/* ── 顶栏：品牌块 + 状态胶囊 + 清屏（28px 胶囊，和 PC 的按钮同一档）──── */
.top{
  position:sticky;top:0;z-index:10;
  background:var(--top-bg);
  backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  border-bottom:1px solid var(--line);padding:9px 16px;
}
.top-row{display:flex;align-items:center;gap:10px;min-width:0}
.brand-wrap{display:flex;align-items:center;gap:9px;min-width:0}
.mark{
  width:26px;height:26px;border-radius:8px;flex:0 0 auto;
  background:var(--ink);color:var(--bg);display:grid;place-items:center;
  font-weight:700;font-size:13px;letter-spacing:-.02em;
}
.brand{font-weight:650;letter-spacing:-.02em;font-size:16.5px;line-height:1.15;min-width:0}
.brand small{
  display:block;font-weight:400;font-size:10.5px;color:var(--faint);
  letter-spacing:.02em;margin-top:1px;
  max-width:40vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}
.spacer{flex:1;min-width:8px}
.status{
  display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;
  border:1px solid var(--line);border-radius:999px;background:var(--surface);
  font-size:11.5px;color:var(--muted);white-space:nowrap;
}
.dot{width:6px;height:6px;border-radius:50%;background:var(--faint);flex:0 0 auto}
.dot.ok{background:var(--ok);box-shadow:0 0 0 3px rgba(31,122,69,.12)}
.dot.bad{background:var(--danger)}
.ghost{
  height:28px;padding:0 11px;border:1px solid var(--line);border-radius:999px;
  background:var(--surface);color:var(--muted);font-size:12px;white-space:nowrap;
}
.ghost:active{background:var(--surface-2)}

/* ── 阅读列：一个列、18px 节奏，和 PC #log 同宽感 ───────────────────── */
.thread{
  flex:1;display:flex;flex-direction:column;gap:18px;
  width:100%;max-width:720px;margin:0 auto;
  padding:18px 16px 10px;min-width:0;
}
.empty{margin:auto;text-align:center;color:var(--faint);padding:28px 18px;max-width:320px}
.empty .mark{width:52px;height:52px;margin:0 auto 14px;border-radius:15px;font-size:21px}
.empty h1{font-size:16px;color:var(--ink);margin:0 0 6px;font-weight:600;letter-spacing:-.01em}
.empty p{margin:0;font-size:13px;line-height:1.62}
.empty strong{color:var(--ink-2);font-weight:600}

.row{display:flex;gap:10px;min-width:0;max-width:100%}
.row.bot{align-items:flex-start}
.row.user{justify-content:flex-end}
.col{min-width:0;max-width:100%;display:flex;flex-direction:column}
.ava{
  width:22px;height:22px;border-radius:7px;flex:0 0 auto;margin-top:2px;
  display:grid;place-items:center;color:#fff;font-size:11px;font-weight:650;
  background:var(--c,#6b7280);letter-spacing:0;
}
.speaker{display:flex;align-items:baseline;gap:8px;margin-bottom:5px;min-width:0}
.speaker .nm{
  font-size:13px;font-weight:600;color:var(--ink);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:58vw;
}
.speaker .tm{font-size:11px;color:var(--faint);font-variant-numeric:tabular-nums;flex:0 0 auto}
.row.user .speaker{justify-content:flex-end}
.body{font-size:15px;line-height:1.62;color:var(--ink);white-space:pre-wrap;word-break:break-word}
.row.user .body{
  background:var(--ink);color:var(--bg);
  border-radius:var(--radius-bubble);
  padding:9px 13px;box-shadow:var(--shadow-1);
  max-width:84vw;
}
.msg.err{
  align-self:stretch;border:1px solid rgba(179,64,58,.30);background:rgba(179,64,58,.05);
  color:#8f332d;border-radius:var(--radius-card);padding:10px 12px;font-size:13px;line-height:1.55;
}
.msg.err .who{display:block;font-size:11px;letter-spacing:.04em;opacity:.75;margin-bottom:3px}

/* 打字态：三个点，Bot 侧、不套边框（PC 里 Bot 消息也没有边框） */
.typing{display:flex;align-items:center;gap:5px;padding:6px 2px}
.typing i{width:6px;height:6px;border-radius:50%;background:var(--faint);animation:b 1.1s infinite}
.typing i:nth-child(2){animation-delay:.15s}
.typing i:nth-child(3){animation-delay:.3s}
@keyframes b{0%,80%,100%{opacity:.35;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}

/* ── 快捷指令：30px 胶囊，横向滚动但不撑宽页面 ─────────────────────── */
.quick{
  display:flex;gap:8px;overflow-x:auto;padding:2px 16px 10px;
  scrollbar-width:none;min-width:0;width:100%;max-width:100%;
  -webkit-overflow-scrolling:touch;
}
.quick::-webkit-scrollbar{display:none}
.chip{
  flex:0 0 auto;height:30px;padding:0 12px;border:1px solid var(--line);
  border-radius:999px;background:var(--surface);color:var(--ink-2);font-size:12.5px;
  transition:background .12s ease;
}
.chip:active{background:var(--surface-2)}

/* ── 输入区：18px 卡片 + 30px 圆形发送（PC 同款）────────────────────── */
.composer{
  position:sticky;bottom:0;z-index:10;
  background:var(--composer-bg);
  backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  border-top:1px solid var(--line);
  padding:10px 12px calc(10px + env(safe-area-inset-bottom));
}
.composer-row{
  display:flex;align-items:flex-end;gap:8px;background:var(--surface);
  border:1px solid var(--line);border-radius:var(--radius-bubble);
  padding:6px 6px 6px 14px;box-shadow:0 1px 2px rgba(0,0,0,.03);
  max-width:720px;margin:0 auto;
}
textarea{
  flex:1;min-width:0;background:transparent;border:0;outline:0;resize:none;
  min-height:24px;max-height:120px;padding:6px 0;line-height:1.5;font-size:15px;
}
textarea::placeholder{color:var(--faint)}
.send{
  flex:0 0 auto;width:30px;height:30px;border:0;border-radius:50%;
  background:var(--ink);color:var(--bg);font-weight:700;font-size:15px;
  display:grid;place-items:center;transition:opacity .12s ease;
}
.send:disabled{opacity:.30}
.send:active{transform:scale(.97)}
.foot{text-align:center;font-size:10.5px;color:var(--faint);padding:7px 0 0;max-width:720px;margin:0 auto}

/* ── 口令闸：一张 20px 圆角卡，按钮 40 高 ───────────────────────────── */
.gate{position:fixed;inset:0;z-index:30;background:var(--bg);
  display:flex;align-items:center;justify-content:center;padding:16px}
.gate[hidden]{display:none}
.gate-card{
  width:100%;max-width:360px;min-width:0;background:var(--surface);
  border:1px solid var(--line);border-radius:20px;padding:22px;box-shadow:var(--shadow-pop);
}
.gate-card h2{margin:0 0 6px;font-size:17px;letter-spacing:-.01em;font-weight:650}
.gate-card p{margin:0 0 16px;color:var(--muted);font-size:13px;line-height:1.62}
.gate-card label{display:block;font-size:11px;letter-spacing:.06em;color:var(--faint);margin-bottom:6px}
.gate-card input{
  width:100%;background:var(--surface-2);border:1px solid var(--line);border-radius:12px;
  padding:12px 13px;outline:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;
}
.gate-card button{
  margin-top:12px;width:100%;height:40px;border:0;border-radius:12px;
  background:var(--ink);color:var(--bg);font-weight:650;font-size:14px;
}
.gate-note{font-size:11px;color:var(--faint);margin-top:12px;line-height:1.6}
@media (prefers-reduced-motion:reduce){.typing i{animation:none}.send{transition:none}}
</style>
</head>
<body>
<div class="app">
  <header class="top">
    <div class="top-row">
      <div class="brand-wrap">
        <div class="mark">B</div>
        <div class="brand">Bit Bot<small>${hostName}</small></div>
      </div>
      <div class="spacer"></div>
      <div class="status" id="status"><span class="dot" id="dot"></span><span id="statusText">检查中</span></div>
      <button class="ghost" id="clearBtn" type="button">清屏</button>
    </div>
  </header>
  <main class="thread" id="thread">
    <div class="empty" id="empty">
      <div class="mark">B</div>
      <h1>这台桌面在等你开口</h1>
      <p>你现在走的是公网入口，指令会落到 <strong>${hostName}</strong> 上那同一个 Bit Bot。发一句试试。</p>
    </div>
  </main>
  <div class="quick" id="quick">
    <button class="chip" data-cmd="ListMachines">看设备</button>
    <button class="chip" data-cmd="device tools">设备工具</button>
    <button class="chip" data-cmd="列出当前任务">当前任务</button>
    <button class="chip" data-cmd="今天这台机器上有什么在跑？">运行概况</button>
  </div>
  <div class="composer">
    <div class="composer-row">
      <textarea id="input" rows="1" placeholder="指挥这台桌面…" enterkeyhint="send"></textarea>
      <button class="send" id="sendBtn" type="button" aria-label="发送">↑</button>
    </div>
    <div class="foot">同一颗 MoonBit 内核 · 公网入口 · 不是第二个执行器</div>
  </div>
</div>

<div class="gate" id="gate" hidden>
  <div class="gate-card">
    <h2>先接上这台桌面</h2>
    <p>把桌面「移动端远程控制」里给你的访问口令粘进来。它只存在这台手机的浏览器里。</p>
    <label for="tokenInput">访问口令</label>
    <input id="tokenInput" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="粘贴 token">
    <button id="gateBtn" type="button">连接</button>
    <div class="gate-note">没带口令的请求会被桌面直接拒绝（401），这一页不会假装连上了。</div>
  </div>
</div>

<script>
(function(){
  var TOKEN_KEY = 'bitbot_remote_token';
  var SESSION_KEY = 'bitbot_remote_session';
  var THREAD_KEY = 'bitbot_remote_thread';
  var AVATAR_COLORS = ['#6b7280','#7c6b8a','#8a7560','#5f7d6b','#8a6b6b','#5f6b8a'];
  var token = '';
  var sending = false;
  var thread = [];
  var input = document.getElementById('input');
  var sendBtn = document.getElementById('sendBtn');
  var threadEl = document.getElementById('thread');
  var emptyEl = document.getElementById('empty');
  var gate = document.getElementById('gate');
  var dot = document.getElementById('dot');
  var statusText = document.getElementById('statusText');

  function readHashToken(){
    var raw = location.hash ? location.hash.slice(1) : '';
    if (!raw) return '';
    var params = new URLSearchParams(raw);
    var t = params.get('t') || params.get('token') || '';
    if (t){
      try { localStorage.setItem(TOKEN_KEY, t); } catch(_){}
      try { history.replaceState(null, '', location.pathname + location.search); } catch(_){}
    }
    return t;
  }
  function savedToken(){
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch(_){ return ''; }
  }
  function sessionId(){
    try {
      var s = localStorage.getItem(SESSION_KEY);
      if (!s){ s = 'remote-web-' + Math.random().toString(36).slice(2, 8); localStorage.setItem(SESSION_KEY, s); }
      return s;
    } catch(_){ return 'remote-web'; }
  }
  function loadThread(){
    try {
      var raw = localStorage.getItem(THREAD_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) thread = arr.slice(-60);
    } catch(_){ thread = []; }
  }
  function saveThread(){
    try { localStorage.setItem(THREAD_KEY, JSON.stringify(thread.slice(-60))); } catch(_){}
  }
  function scrollBottom(){
    requestAnimationFrame(function(){ window.scrollTo(0, document.body.scrollHeight); });
  }
  function fmtTime(at){
    if (!at) return '';
    var d = new Date(at);
    if (isNaN(d.getTime())) return '';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function initialOf(name){
    var s = String(name || 'B').trim();
    if (!s) return 'B';
    return /[a-zA-Z0-9]/.test(s.charAt(0)) ? s.charAt(0).toUpperCase() : s.charAt(0);
  }
  function colorOf(name){
    var s = String(name || 'B');
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 997;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  }
  function el(tag, cls, text){
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  /* 消息结构与 PC 对齐：
     Bot  = [头像方块] + 名字 13/600 + 时间 11 等宽 + 正文（无边框）
     用户 = （右对齐）名字「我」+ 时间 + 墨色气泡
     错误 = 通栏窄卡（危险色），不当成一句正常回复 */
  function buildRow(m){
    if (m.error){
      var e = el('div', 'msg err');
      e.appendChild(el('span', 'who', m.name || '连接'));
      e.appendChild(document.createTextNode(m.text || ''));
      return e;
    }
    var at = m.at || '';
    if (m.role === 'user'){
      var ru = el('div', 'row user');
      var cu = el('div', 'col');
      var su = el('div', 'speaker');
      su.appendChild(el('span', 'nm', m.name || '我'));
      if (at) su.appendChild(el('span', 'tm', fmtTime(at)));
      cu.appendChild(su);
      cu.appendChild(el('div', 'body', m.text || ''));
      ru.appendChild(cu);
      return ru;
    }
    var rb = el('div', 'row bot');
    var ava = el('div', 'ava', initialOf(m.name));
    ava.style.setProperty('--c', colorOf(m.name));
    rb.appendChild(ava);
    var cb = el('div', 'col');
    var sb = el('div', 'speaker');
    sb.appendChild(el('span', 'nm', m.name || 'BIT BOT'));
    if (at) sb.appendChild(el('span', 'tm', fmtTime(at)));
    cb.appendChild(sb);
    cb.appendChild(el('div', 'body', m.text || ''));
    rb.appendChild(cb);
    return rb;
  }
  function render(){
    threadEl.querySelectorAll('.row,.msg,.typing').forEach(function(n){ n.remove(); });
    emptyEl.hidden = thread.length > 0;
    thread.forEach(function(m){ threadEl.appendChild(buildRow(m)); });
    if (sending){
      var typing = el('div', 'row bot');
      var ava = el('div', 'ava', 'B');
      ava.style.setProperty('--c', '#6b7280');
      typing.appendChild(ava);
      var t = el('div', 'typing');
      t.innerHTML = '<i></i><i></i><i></i>';
      typing.appendChild(t);
      threadEl.appendChild(typing);
    }
    scrollBottom();
  }
  function push(role, text, extra){
    var m = { role: role, text: String(text == null ? '' : text), at: new Date().toISOString() };
    if (extra){ for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) m[k] = extra[k]; }
    thread.push(m); saveThread(); render();
  }
  function setStatus(ok, text){
    dot.className = 'dot ' + (ok ? 'ok' : 'bad');
    statusText.textContent = text;
  }
  function authHeaders(){
    return { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' };
  }
  async function checkHealth(){
    if (!token){ setStatus(false, '未连接'); gate.hidden = false; return; }
    try {
      var r = await fetch('/health', { cache: 'no-store' });
      if (r.ok){ setStatus(true, '已连桌面'); gate.hidden = true; }
      else { setStatus(false, '入口异常 ' + r.status); }
    } catch(e){ setStatus(false, '网络不通'); }
  }
  function normalize(text){
    return String(text || '').trim();
  }
  /* 手机上不该直接吐一整段 Host FFI JSON：
   *   - 「收到，正在用 MoonBit 内核处理。」是过程话，不是结果；
   *   - 「Host FFI results applied…」 后面那坨是给桌面排障看的，屏幕只有 390pt。
   * 这里只把「人要看的那一句」留下；原始结果仍在桌面 /data 里，没有被删。
   * 不认识的长文截到 640 字，宁可让用户点桌面看全文，也不把手机变成日志窗口。 */
  function tidy(text){
    var t = normalize(text);
    if (!t) return '';
    if (t === '收到，正在用 MoonBit 内核处理。') return '';
    if (t.indexOf('Host FFI results applied') === 0 || t.indexOf('Host FFI results applied') > -1) {
      var kind = (t.match(/kind=([a-z0-9_]+)/i) || [])[1] || '指令';
      return '已在桌面执行 ' + kind + '。原始结果留在桌面，手机不展开整段 JSON。';
    }
    t = t.replace(/\`\`\`[\s\S]*?\`\`\`/g, '').trim();
    if (t.length > 640) t = t.slice(0, 640).replace(/\s+$/, '') + '…';
    return t;
  }
  async function send(text){
    var cmd = normalize(text);
    if (!cmd || sending) return;
    if (!token){ gate.hidden = false; return; }
    push('user', cmd);
    input.value = ''; autoGrow();
    sending = true; sendBtn.disabled = true; render();
    try {
      var res = await fetch('/v1/turn', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ text: cmd, machine_kind: 'android', session_id: sessionId() })
      });
      var body = null;
      try { body = await res.json(); } catch(_){}
      if (!res.ok || !body || body.ok !== true){
        var reason = (body && (body.error_description || body.error || body.next_step)) || ('HTTP ' + res.status);
        push('bot', '没送到：' + reason, { error: true, name: '连接' });
      } else {
        var msgs = Array.isArray(body.messages) ? body.messages : [];
        var spoken = false;
        msgs.forEach(function(m){
          if (!m || m.role === 'user') return;
          var t = tidy(m.text);
          if (!t) return;
          spoken = true;
          push('bot', t, { name: m.name || (m.role === 'assistant' ? 'BIT BOT' : m.role) });
        });
        if (!spoken) push('bot', '已收到，桌面没有回文字。', { name: 'BIT BOT' });
      }
    } catch(e){
      push('bot', '网络断了：' + (e && e.message ? e.message : '请求失败') + '。口令还在，重试即可。', { error: true, name: '连接' });
    } finally {
      sending = false; sendBtn.disabled = false; render();
      checkHealth();
    }
  }
  function autoGrow(){
    input.style.height = '24px';
    input.style.height = Math.min(120, input.scrollHeight) + 'px';
  }
  input.addEventListener('input', autoGrow);
  input.addEventListener('keydown', function(e){
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing){ e.preventDefault(); send(input.value); }
  });
  sendBtn.addEventListener('click', function(){ send(input.value); });
  document.getElementById('quick').addEventListener('click', function(e){
    var b = e.target.closest('[data-cmd]'); if (!b) return; send(b.getAttribute('data-cmd'));
  });
  document.getElementById('clearBtn').addEventListener('click', function(){
    thread = []; saveThread(); render();
  });
  document.getElementById('gateBtn').addEventListener('click', function(){
    var v = document.getElementById('tokenInput').value.trim();
    if (!v) return;
    token = v;
    try { localStorage.setItem(TOKEN_KEY, v); } catch(_){}
    gate.hidden = true; checkHealth();
  });

  token = readHashToken() || savedToken();
  loadThread();
  render();
  if (!token) gate.hidden = false; else checkHealth();
  setInterval(checkHealth, 20000);
})();
</script>
</body>
</html>`;
}

module.exports = { renderMobileConsole };
