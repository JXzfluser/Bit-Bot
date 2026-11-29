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
<meta name="theme-color" content="#fcfcfc">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="robots" content="noindex,nofollow">
<title>Bit Bot · 远程指挥</title>
<style>
:root{
  --bg:#fcfcfc;--panel:#ffffff;--panel-2:#f2f2f2;--line:rgba(28,28,28,.10);
  --fg:#1c1c1c;--dim:rgba(28,28,28,.68);--faint:rgba(28,28,28,.45);
  --accent:#1c1c1c;--accent-ink:#fcfcfc;--danger:#b3403a;
  --radius:16px;
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{height:100%}
body{
  margin:0;background:var(--bg);color:var(--fg);overflow-x:hidden;
  font:15px/1.55 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Helvetica Neue",sans-serif;
  overscroll-behavior:none;
}
button,input,textarea{font:inherit;color:inherit}
.app{
  min-height:100%;display:flex;flex-direction:column;
  padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom);
}
.top{
  position:sticky;top:0;z-index:10;background:rgba(252,252,252,.88);
  backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  border-bottom:1px solid var(--line);
  padding:12px 16px 10px;
}
.top-row{display:flex;align-items:center;gap:10px}
.brand{font-weight:650;letter-spacing:-.02em;font-size:17px}
.brand small{display:block;font-weight:400;font-size:11px;color:var(--faint);letter-spacing:.08em}
.spacer{flex:1}
.status{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dim);
  border:1px solid var(--line);border-radius:999px;padding:5px 9px;background:var(--panel)}
.dot{width:7px;height:7px;border-radius:50%;background:var(--faint)}
.dot.ok{background:var(--accent);box-shadow:0 0 0 3px rgba(28,28,28,.10)}
.dot.bad{background:var(--danger)}
.ghost{
  border:1px solid var(--line);background:var(--panel);border-radius:10px;
  padding:6px 10px;font-size:12px;color:var(--dim);
}
.thread{flex:1;display:flex;flex-direction:column;gap:12px;padding:16px 16px 8px}
.empty{
  margin:auto;text-align:center;color:var(--faint);padding:28px 18px;max-width:320px;
}
.empty .mark{
  width:52px;height:52px;margin:0 auto 14px;border-radius:15px;
  display:grid;place-items:center;background:var(--panel);border:1px solid var(--line);
  color:var(--accent);font-weight:700;font-size:22px;
}
.empty h1{font-size:16px;color:var(--fg);margin:0 0 6px;font-weight:600}
.empty p{margin:0;font-size:13px;line-height:1.6}
.msg{max-width:88%;white-space:pre-wrap;word-break:break-word}
.msg.user{align-self:flex-end;background:#f2f3f5;color:var(--fg);
  border-radius:14px 14px 4px 14px;padding:10px 13px;font-weight:520}
.msg.bot{align-self:flex-start;background:var(--panel);border:1px solid var(--line);
  border-radius:14px 14px 14px 4px;padding:10px 13px;color:var(--fg)}
.msg.bot .role{display:block;font-size:10px;letter-spacing:.1em;color:var(--faint);
  margin-bottom:5px;text-transform:uppercase}
.msg.err{align-self:stretch;max-width:100%;border:1px solid rgba(179,64,58,.35);
  background:rgba(179,64,58,.06);color:#8f332d;border-radius:12px;padding:10px 12px;font-size:13px}
.typing{align-self:flex-start;display:flex;gap:5px;padding:10px 13px;background:var(--panel);
  border:1px solid var(--line);border-radius:14px}
.typing i{width:6px;height:6px;border-radius:50%;background:var(--faint);animation:b 1.1s infinite}
.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}
@keyframes b{0%,80%,100%{opacity:.35;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}
.quick{display:flex;gap:8px;overflow-x:auto;padding:2px 16px 10px;scrollbar-width:none}
.quick::-webkit-scrollbar{display:none}
.chip{
  flex:0 0 auto;border:1px solid var(--line);background:var(--panel);color:var(--dim);
  border-radius:999px;padding:7px 12px;font-size:12.5px;
}
.composer{
  position:sticky;bottom:0;z-index:10;background:rgba(252,252,252,.94);
  backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  border-top:1px solid var(--line);padding:10px 12px calc(10px + env(safe-area-inset-bottom));
}
.composer-row{display:flex;align-items:flex-end;gap:8px;background:var(--panel);
  border:1px solid var(--line);border-radius:18px;padding:7px 7px 7px 14px}
textarea{
  flex:1;background:transparent;border:0;outline:0;resize:none;
  min-height:24px;max-height:120px;padding:5px 0;line-height:1.5;
}
textarea::placeholder{color:var(--faint)}
.send{
  flex:0 0 auto;width:36px;height:36px;border:0;border-radius:50%;
  background:var(--accent);color:var(--accent-ink);font-weight:700;font-size:17px;
  display:grid;place-items:center;
}
.send:disabled{opacity:.35}
.foot{text-align:center;font-size:10.5px;color:var(--faint);padding:7px 0 0}
.gate{position:fixed;inset:0;z-index:30;background:rgba(252,252,252,.96);
  display:flex;align-items:center;justify-content:center;padding:16px}
.gate[hidden]{display:none}
.gate-card{width:100%;max-width:360px;min-width:0;background:var(--panel);border:1px solid var(--line);
  border-radius:20px;padding:22px;box-shadow:0 12px 40px rgba(0,0,0,.08)}
.gate-card h2{margin:0 0 6px;font-size:18px;letter-spacing:-.02em}
.gate-card p{margin:0 0 16px;color:var(--dim);font-size:13px;line-height:1.6}
.gate-card label{display:block;font-size:11px;letter-spacing:.08em;color:var(--faint);margin-bottom:6px}
.gate-card input{width:100%;background:var(--panel-2);border:1px solid var(--line);border-radius:12px;
  padding:12px 13px;outline:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.gate-card button{margin-top:12px;width:100%;border:0;border-radius:12px;padding:12px;
  background:var(--accent);color:var(--accent-ink);font-weight:650}
.gate-note{font-size:11px;color:var(--faint);margin-top:12px;line-height:1.6}
@media (prefers-reduced-motion:reduce){.typing i{animation:none}}
</style>
</head>
<body>
<div class="app">
  <header class="top">
    <div class="top-row">
      <div class="brand">Bit Bot<small>REMOTE COMMAND</small></div>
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
  function render(){
    threadEl.querySelectorAll('.msg,.typing').forEach(function(n){ n.remove(); });
    emptyEl.hidden = thread.length > 0;
    thread.forEach(function(m){
      var el = document.createElement('div');
      el.className = 'msg ' + (m.role === 'user' ? 'user' : 'bot') + (m.error ? ' err' : '');
      if (m.role !== 'user' && !m.error){
        var r = document.createElement('span'); r.className = 'role'; r.textContent = m.name || 'BIT BOT';
        el.appendChild(r);
      }
      el.appendChild(document.createTextNode(m.text || ''));
      threadEl.appendChild(el);
    });
    if (sending){
      var typing = document.createElement('div');
      typing.className = 'typing'; typing.innerHTML = '<i></i><i></i><i></i>';
      threadEl.appendChild(typing);
    }
    scrollBottom();
  }
  function push(role, text, extra){
    var m = { role: role, text: String(text == null ? '' : text) };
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
