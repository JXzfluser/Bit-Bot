(function(){
  var TOKEN_KEY = 'bitbot_remote_token';
  var SESSION_KEY = 'bitbot_remote_session';
  var THREAD_KEY = 'bitbot_remote_thread';
  /* 桌面会话：手机选中的那条真实会话（id + 标题）与它的本地缓存。
     有它，手机发出去的回合进的是桌面上同一条对话，而不是又一个孤岛。 */
  var DESK_SESS_KEY = 'bitbot_remote_desk_session';
  var DESK_THREAD_KEY = 'bitbot_remote_desk_thread';
  var currentSessionId = '';
  var currentSessionTitle = '';
  var AVATAR_COLORS = ['#6b7280','#7c6b8a','#8a7560','#5f7d6b','#8a6b6b','#5f6b8a'];
  var token = '';
  var sending = false;
  var deviceOnly = false;     // 桌面要设备签名、这台浏览器还没配对（只能看）
  var deviceId = '';
  var deviceKey = null;       // 不可导出的 CryptoKey，只存在这台设备的 IndexedDB 里
  var devicePem = '';
  var thread = [];
  var input = document.getElementById('input');
  var sendBtn = document.getElementById('sendBtn');
  var threadEl = document.getElementById('thread');
  var emptyEl = document.getElementById('empty');
  var gate = document.getElementById('gate');
  var dot = document.getElementById('dot');
  var statusText = document.getElementById('statusText');
  var sheet = document.getElementById('sheet');
  var sessionList = document.getElementById('sessionList');
  var sheetHint = document.getElementById('sheetHint');
  var approveBar = document.getElementById('approveBar');
  var approveText = document.getElementById('approveText');
  var approvalSec = document.getElementById('approvalSec');
  var approvalList = document.getElementById('approvalList');
  var approvals = [];
  var brandSub = document.querySelector('.brand small');
  var hostLabel = brandSub ? brandSub.textContent : 'Desktop';

  /* ── 设备身份：浏览器自己生成 Ed25519，只把公钥交给桌面 ─────────────
     桌面一旦登记过设备，/v1/turn 只认设备签名（ADR 0008），浏览器光有口令
     就只能看不能发。所以这一页把「配对」做成一等公民：6 位码换登记，
     私钥用 WebCrypto 生成，落库时是不可导出的 CryptoKey —— 页面脚本读完
     存不到明文，别处也用不了。 */
  function idbOpen(){
    return new Promise(function(res, rej){
      var req = indexedDB.open('bitbot_console', 1);
      req.onupgradeneeded = function(){ try { req.result.createObjectStore('cred'); } catch(_){} };
      req.onsuccess = function(){ res(req.result); };
      req.onerror = function(){ rej(req.error); };
    });
  }
  function idbGet(key){
    return idbOpen().then(function(db){
      return new Promise(function(res){
        var tx = db.transaction('cred', 'readonly');
        var rq = tx.objectStore('cred').get(key);
        rq.onsuccess = function(){ res(rq.result || null); };
        rq.onerror = function(){ res(null); };
      });
    }).catch(function(){ return null; });
  }
  function idbSet(key, val){
    return idbOpen().then(function(db){
      return new Promise(function(res, rej){
        var tx = db.transaction('cred', 'readwrite');
        tx.objectStore('cred').put(val, key);
        tx.oncomplete = function(){ res(true); };
        tx.onerror = function(){ rej(tx.error); };
      });
    }).catch(function(){ return false; });
  }
  function b64(buf){
    var a = new Uint8Array(buf), out = '';
    for (var i = 0; i < a.length; i++) out += String.fromCharCode(a[i]);
    return btoa(out);
  }
  function pemOfSpki(spki){
    var body = b64(spki).replace(/(.{64})/g, '$1\n').replace(/\n$/, '');
    return '-----BEGIN PUBLIC KEY-----\n' + body + '\n-----END PUBLIC KEY-----';
  }
  async function ensureKey(){
    if (deviceKey && devicePem) return;
    if (!(window.crypto && crypto.subtle && crypto.subtle.generateKey)){
      throw new Error('这个浏览器没有 WebCrypto，换 Safari/Chrome 新版本再试');
    }
    var kp;
    try {
      kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    } catch(e1){
      throw new Error('这个浏览器不支持 Ed25519 设备密钥（iOS 17.4+ / Chrome 137+ 才有）');
    }
    var spki = await crypto.subtle.exportKey('spki', kp.publicKey);
    var pkcs8 = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
    deviceKey = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']);
    devicePem = pemOfSpki(spki);
    await idbSet('device', { id: '', pem: devicePem, key: deviceKey });
  }
  function paired(){ return !!(deviceId && deviceKey); }
  /* 与 device_keys.js 的 signingPayload 逐字一致：id\nts\nnonce\n + body 字节 */
  async function signHeaders(bodyStr){
    var ts = String(Date.now());
    var nonce = 'web-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    var payload = deviceId + '\n' + ts + '\n' + nonce + '\n' + bodyStr;
    var sig = await crypto.subtle.sign({ name: 'Ed25519' }, deviceKey, new TextEncoder().encode(payload));
    return {
      'x-bitbot-device': deviceId,
      'x-bitbot-timestamp': ts,
      'x-bitbot-nonce': nonce,
      'x-bitbot-signature': b64(sig)
    };
  }
  async function forgetDevice(){
    deviceId = '';
    await idbSet('device', { id: '', pem: devicePem, key: deviceKey });
  }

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
    /* 桌面会话与本地临时对话分开存：否则手机本地那 60 条会覆盖掉正在看的历史。 */
    if (currentSessionId){ saveDeskThread(); return; }
    try { localStorage.setItem(THREAD_KEY, JSON.stringify(thread.slice(-60))); } catch(_){}
  }
  function scrollBottom(){
    /* 滚动发生在阅读列里（.thread），不再滚整页。
       同步先滚一次（append 完读 scrollHeight 会强制布局），rAF 再补一次：
       只在 rAF 里滚时，首屏那次有时赶在布局前，页面会停在最上面。 */
    threadEl.scrollTop = threadEl.scrollHeight;
    requestAnimationFrame(function(){ threadEl.scrollTop = threadEl.scrollHeight; });
    /* 首屏渲染完高度还会变（表格/代码块换行、字体替换），补两次让它真正停在底 */
    setTimeout(function(){ threadEl.scrollTop = threadEl.scrollHeight; }, 120);
    setTimeout(function(){ threadEl.scrollTop = threadEl.scrollHeight; }, 400);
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
  /* Bot 正文按 Markdown 排：标题、粗体、行内代码、列表、引用、代码块。
     先按纯文本建节点（textContent），不拼 HTML 字符串 ⇒ 不会把模型输出当标签执行。 */
  function inlineFmt(parent, text){
    var parts = String(text == null ? '' : text).split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    parts.forEach(function(p){
      if (!p) return;
      if (p.slice(0, 2) === '**' && p.slice(-2) === '**' && p.length > 4){
        var b = document.createElement('strong'); b.textContent = p.slice(2, -2); parent.appendChild(b);
      } else if (p.charAt(0) === '`' && p.slice(-1) === '`' && p.length > 2){
        var c = document.createElement('code'); c.textContent = p.slice(1, -1); parent.appendChild(c);
      } else {
        parent.appendChild(document.createTextNode(p));
      }
    });
  }
  function renderRich(container, text){
    var lines = String(text == null ? '' : text).split(/\r?\n/);
    var list = null, listTag = '', inCode = false, codeBuf = [];
    function flushList(){ if (list){ container.appendChild(list); list = null; listTag = ''; } }
    for (var i = 0; i < lines.length; i++){
      var line = lines[i];
      if (/^\s*```/.test(line)){
        if (inCode){
          var pre = document.createElement('pre'); pre.textContent = codeBuf.join('\n');
          container.appendChild(pre); inCode = false; codeBuf = [];
        } else { flushList(); inCode = true; }
        continue;
      }
      if (inCode){ codeBuf.push(line); continue; }
      if (!line.trim()){ flushList(); continue; }
      var h = line.match(/^(#{1,3})\s+(.*)$/);
      if (h){
        flushList();
        var hd = document.createElement('div'); hd.className = 'md-h md-h' + h[1].length;
        inlineFmt(hd, h[2]); container.appendChild(hd); continue;
      }
      if (/^(-{3,}|\*{3,})$/.test(line.trim())){
        flushList(); var hr = document.createElement('div'); hr.className = 'md-hr'; container.appendChild(hr); continue;
      }
      if (/^>\s?/.test(line)){
        flushList(); var q = document.createElement('div'); q.className = 'md-q';
        inlineFmt(q, line.replace(/^>\s?/, '')); container.appendChild(q); continue;
      }
      /* 表格：本行有 | 且下一行是 |---| 分隔 ⇒ 收表头 + 数据行，横向可滚 */
      if (line.indexOf('|') >= 0 && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])){
        flushList();
        var wrap = document.createElement('div'); wrap.className = 'md-tablewrap';
        var table = document.createElement('table'); table.className = 'md-table';
        var cells = line.replace(/^\s*\||\|\s*$/g, '').split('|');
        var thead = document.createElement('thead'); var trh = document.createElement('tr');
        cells.forEach(function(cell){
          var th = document.createElement('th'); inlineFmt(th, cell.trim()); trh.appendChild(th);
        });
        thead.appendChild(trh); table.appendChild(thead);
        var tbody = document.createElement('tbody');
        var j = i + 2;
        while (j < lines.length && lines[j].indexOf('|') >= 0 && lines[j].trim()){
          var row = lines[j].replace(/^\s*\||\|\s*$/g, '').split('|');
          var tr = document.createElement('tr');
          row.forEach(function(cell){
            var td = document.createElement('td'); inlineFmt(td, cell.trim()); tr.appendChild(td);
          });
          tbody.appendChild(tr); j++;
        }
        table.appendChild(tbody); wrap.appendChild(table); container.appendChild(wrap);
        i = j - 1; continue;
      }
      var ul = line.match(/^\s*[-*·]\s+(.*)$/);
      var ol = line.match(/^\s*(\d+)[.)、]\s+(.*)$/);
      if (ul || ol){
        var tag = ul ? 'ul' : 'ol';
        if (!list || listTag !== tag){ flushList(); list = document.createElement(tag); list.className = 'md-list'; listTag = tag; }
        var li = document.createElement('li'); inlineFmt(li, ul ? ul[1] : ol[2]); list.appendChild(li); continue;
      }
      flushList();
      var pe = document.createElement('div'); pe.className = 'md-p';
      inlineFmt(pe, line); container.appendChild(pe);
    }
    flushList();
    if (inCode && codeBuf.length){ var pre2 = document.createElement('pre'); pre2.textContent = codeBuf.join('\n'); container.appendChild(pre2); }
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
      if (m.retry){
        var again = el('button', 'retry', '重试');
        again.type = 'button';
        again.addEventListener('click', function(){ send(m.retry, { retry: m }); });
        e.appendChild(again);
      }
      return e;
    }
    var at = m.at || '';
    if (m.role === 'user'){
      var ru = el('div', 'row user');
      var cu = el('div', 'col');
      var su = el('div', 'speaker');
      su.appendChild(el('span', 'nm', m.name || '我'));
      if (at) su.appendChild(el('span', 'tm', fmtShort(at)));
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
    if (at) sb.appendChild(el('span', 'tm', fmtShort(at)));
    cb.appendChild(sb);
    var body = el('div', 'body');
    renderRich(body, m.text || '');
    cb.appendChild(body);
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
  /* 三种状态：
     · 桌面一台设备都没登记 → 口令就能发（老部署，不动）；
     · 登记了设备 + 这台浏览器已配对 → 每次回合带设备签名；
     · 登记了设备 + 没配对 → 只能看：输入锁住、顶上说明、点「配对」接上。 */
  function applyAuthMode(needsDevice){
    var locked = !!needsDevice && !paired();
    deviceOnly = locked;
    var n = document.getElementById('notice');
    if (locked){
      n.hidden = false;
      n.textContent = '';
      var b = document.createElement('b');
      b.textContent = '这台桌面只收已配对设备的指令。';
      n.appendChild(b);
      n.appendChild(document.createTextNode(
        '点右上角「配对」，用桌面给的 6 位码把这台浏览器接上。私钥留在这台设备，桌面只收公钥。'
      ));
      input.disabled = true;
      sendBtn.disabled = true;
      input.placeholder = '先配对，再指挥这台桌面';
    } else {
      n.hidden = true;
      input.disabled = false;
      sendBtn.disabled = false;
      input.placeholder = '指挥这台桌面…';
    }
  }
  async function checkHealth(){
    var r;
    try { r = await fetch('/health', { cache: 'no-store' }); }
    catch(e){ setStatus(false, '网络不通'); return; }
    if (!r.ok){ setStatus(false, '入口异常 ' + r.status); return; }
    var info = null;
    try { info = await r.json(); } catch(_){}
    var needsDevice = !!(info && info.requires_device_credential);
    applyAuthMode(needsDevice);
    var openBtn = document.getElementById('pairOpenBtn');
    if (needsDevice && !paired()){
      setStatus(false, '待配对');
      if (openBtn) openBtn.hidden = false;
      gate.hidden = false;
    } else if (paired() || token || !needsDevice){
      if (paired()) setStatus(true, '已连桌面');
      else if (token) setStatus(true, '已连桌面');
      else { setStatus(false, '未连接'); gate.hidden = false; return; }
      if (openBtn) openBtn.hidden = true;
      gate.hidden = true;
    } else {
      setStatus(false, '未连接');
      if (openBtn) openBtn.hidden = true;
      gate.hidden = false;
    }
  }
  /* ── 读桌面：workspace / session 都是只读、都要设备签名（服务端同一套门）──
     浏览器拿不到共享 bearer，所以这里也必须走 x-bitbot-* 四个头。 */
  async function signedFetch(path, opts){
    opts = opts || {};
    var headers = {};
    if (paired()){
      var signed = await signHeaders(opts.body || '');
      for (var k in signed) if (Object.prototype.hasOwnProperty.call(signed, k)) headers[k] = signed[k];
    } else if (token){
      headers['Authorization'] = 'Bearer ' + token;
    } else {
      throw new Error('还没有凭证');
    }
    if (opts.body) headers['Content-Type'] = 'application/json';
    var res = await fetch(path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body,
      cache: 'no-store'
    });
    var body = null;
    try { body = await res.json(); } catch(_){}
    if (res.status === 401 && paired()){
      var de = body && (body.device_error || body.error);
      if (de === 'unknown_device' || de === 'bad_signature' || de === 'missing_device_credential'){
        await forgetDevice();
        setStatus(false, '待配对');
        gate.hidden = false;
      }
    }
    return { status: res.status, body: body };
  }
  function setBrandSub(text){
    if (brandSub) brandSub.textContent = text || hostLabel;
  }
  function saveDeskThread(){
    try { localStorage.setItem(DESK_THREAD_KEY, JSON.stringify(thread.slice(-200))); } catch(_){}
  }
  function rememberSession(id, title){
    currentSessionId = String(id || '');
    currentSessionTitle = String(title || '');
    try {
      if (currentSessionId) localStorage.setItem(DESK_SESS_KEY, JSON.stringify({ id: currentSessionId, title: currentSessionTitle }));
      else localStorage.removeItem(DESK_SESS_KEY);
    } catch(_){}
    setBrandSub(currentSessionId ? (currentSessionTitle || '桌面会话') : hostLabel);
  }
  function fmtShort(at){
    if (!at) return '';
    var d = new Date(at);
    if (isNaN(d.getTime())) return '';
    var now = new Date();
    var same = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (same) return fmtTime(at);
    return String(d.getMonth() + 1) + '-' + String(d.getDate());
  }
  /* ── 待批准：手机回合是 limited 信任，出网/改状态会挂进桌面审批队列 ──
     这一条不是「装饰性通知」：不批，那一轮就停在那儿。所以手机至少要说清
     「有几条、是什么、批还是拒」，别让用户看着输入框转圈猜。 */
  async function refreshApprovals(){
    if (!paired() && !token){ approvals = []; paintApprovals(); return; }
    var r;
    try { r = await signedFetch('/v1/approvals'); }
    catch(_){ return; }
    if (r.status === 200 && r.body && r.body.ok === true){
      approvals = Array.isArray(r.body.pending) ? r.body.pending : [];
    } else if (r.status === 503){
      approvals = [];  /* 这台桌面没挂审批面，不是「没有待批」 */
    }
    paintApprovals();
  }
  /* 审批 kind 是内部枚举；手机上给人看的是「这条操作要动什么」。 */
  function kindLabel(k){
    var map = {
      network: '联网请求', http: '联网请求', web: '联网请求',
      write_file: '改文件', fs_write: '改文件', fs_delete: '删文件', file: '改文件',
      run_shell: '执行命令', shell: '执行命令', exec: '执行命令',
      device: '设备操作', device_control: '设备操作', mcp: '调用工具'
    };
    return map[String(k || '')] || String(k || '操作');
  }
  function paintApprovals(){
    var n = approvals.length;
    approveBar.hidden = !n;
    if (n) approveText.textContent = n + ' 条操作在等批准';
    approvalSec.hidden = !n;
    approvalList.innerHTML = '';
    approvals.slice(0, 3).forEach(function(a){
      var row = el('div', 'arow');
      row.appendChild(el('div', 'arow-kind', kindLabel(a.kind)));
      var cmd = String(a.command || '').trim();
      if (cmd) row.appendChild(el('div', 'arow-cmd', cmd));
      var act = el('div', 'arow-act');
      var yes = el('button', 'primary', '批准这一次');
      var no = el('button', '', '拒绝');
      yes.addEventListener('click', function(){ decideApproval(a.id, 'allow_once', yes); });
      no.addEventListener('click', function(){ decideApproval(a.id, 'deny', no); });
      act.appendChild(yes); act.appendChild(no);
      row.appendChild(act);
      approvalList.appendChild(row);
    });
    if (n > 3) approvalList.appendChild(el('div', 'sheet-hint', '还有 ' + (n - 3) + ' 条在桌面上等你批。'));
  }
  async function decideApproval(id, decision, btn){
    if (!id || !btn) return;
    btn.disabled = true;
    var r;
    try {
      r = await signedFetch('/v1/approvals/' + encodeURIComponent(id) + '/decide', {
        method: 'POST',
        body: JSON.stringify({ decision: decision })
      });
    } catch(e){
      btn.disabled = false;
      push('bot', '批不了：' + (e && e.message ? e.message : '请求失败'), { error: true, name: '连接' });
      return;
    }
    if (r.status >= 400 || !r.body || r.body.ok !== true){
      btn.disabled = false;
      var code = (r.body && r.body.error) || ('HTTP ' + r.status);
      push('bot', '桌面没收这次决定：' + code, { error: true, name: '连接' });
      await refreshApprovals();
      return;
    }
    await refreshApprovals();
  }

  async function openSheet(){
    if (!paired() && !token){ gate.hidden = false; return; }
    sheet.hidden = false;
    sessionList.innerHTML = '';
    sheetHint.textContent = '读取中…';
    refreshApprovals();
    if (!paired()){
      sheetHint.textContent = '用口令连接时读不到桌面会话；配对之后才能接着桌面的对话。';
      return;
    }
    var r;
    try { r = await signedFetch('/v1/workspace'); }
    catch(e){ sheetHint.textContent = '连不上桌面：' + (e && e.message ? e.message : '请求失败'); return; }
    if (r.status !== 200 || !r.body || r.body.ok !== true){
      sheetHint.textContent = '桌面没给出会话：' + ((r.body && (r.body.error || r.body.message)) || ('HTTP ' + r.status));
      return;
    }
    var bots = Array.isArray(r.body.bots) ? r.body.bots : [];
    var rooms = Array.isArray(r.body.rooms) ? r.body.rooms : [];
    var shown = 0;
    bots.forEach(function(b){
      if (!b || !b.session_id) return;
      shown++;
      var row = el('div', 'srow' + (b.session_id === currentSessionId ? ' on' : ''));
      row.setAttribute('role', 'button');
      row.appendChild(el('div', 'sname', b.name || b.session_id));
      row.appendChild(el('div', 'ssub', b.last_text || '还没有说过话'));
      var meta = (b.message_count || 0) + ' 条' + (b.last_at ? ' · ' + fmtShort(b.last_at) : '');
      row.appendChild(el('div', 'smeta', meta));
      row.addEventListener('click', function(){ openSession(b.session_id, b.session_title || b.name); });
      sessionList.appendChild(row);
    });
    rooms.forEach(function(rm){
      if (!rm || !rm.id) return;
      var row = el('div', 'srow');
      row.setAttribute('role', 'button');
      row.appendChild(el('div', 'sname', rm.title || '群组'));
      row.appendChild(el('div', 'ssub', rm.last_text || (rm.member_count || 0) + ' 位成员'));
      row.appendChild(el('div', 'smeta', '群组 · 只看'));
      row.addEventListener('click', function(){ openRoom(rm.id, rm.title); });
      sessionList.appendChild(row);
    });
    if (!shown && !rooms.length){
      sessionList.appendChild(el('div', 'sheet-empty', '桌面上还没有对话。发一句就会新建一条。'));
    }
    sheetHint.textContent = currentSessionId ? '当前：' + (currentSessionTitle || currentSessionId) : '选一条，接着桌面上的对话说。';
  }
  async function openSession(id, title){
    rememberSession(id, title);
    sheet.hidden = true;
    thread = [];
    render();
    var r;
    try { r = await signedFetch('/v1/session?id=' + encodeURIComponent(id)); }
    catch(e){ push('bot', '读不到这条会话：' + (e && e.message ? e.message : '请求失败'), { error: true, name: '连接' }); return; }
    if (r.status !== 200 || !r.body || r.body.ok !== true){
      push('bot', '读不到这条会话：' + ((r.body && (r.body.error || r.body.message)) || ('HTTP ' + r.status)), { error: true, name: '连接' });
      return;
    }
    var msgs = Array.isArray(r.body.messages) ? r.body.messages : [];
    thread = msgs.map(function(m){
      var role = String(m.role || '');
      var isUser = role === 'user';
      return {
        role: isUser ? 'user' : 'bot',
        text: String(m.text || ''),
        at: String(m.at || ''),
        name: isUser ? '我' : 'BIT BOT'
      };
    }).slice(-200);
    saveDeskThread();
    render();
  }
  async function openRoom(id, title){
    sheet.hidden = true;
    thread = [];
    render();
    var r;
    try { r = await signedFetch('/v1/room?id=' + encodeURIComponent(id)); }
    catch(e){ push('bot', '读不到这个群组：' + (e && e.message ? e.message : '请求失败'), { error: true, name: '连接' }); return; }
    if (r.status !== 200 || !r.body || r.body.ok !== true){
      push('bot', '读不到这个群组：' + ((r.body && (r.body.error || r.body.message)) || ('HTTP ' + r.status)), { error: true, name: '连接' });
      return;
    }
    /* /v1/room 的正文键叫 messages（有 author 字段），不是 transcript。 */
    var rows = Array.isArray(r.body.messages) ? r.body.messages : [];
    thread = rows.map(function(m){
      var isUser = String(m.role || '') === 'user';
      return {
        role: isUser ? 'user' : 'bot',
        text: String(m.text || ''),
        at: String(m.at || ''),
        name: isUser ? '我' : (m.author || 'BIT BOT')
      };
    }).slice(-200);
    /* 这一版群聊只看转录；群发言仍走桌面指挥台（要团队预算/扇出）。 */
    push('bot', '「' + (title || '群组') + '」这里先只看转录。要往群里发话，去桌面指挥台。', { name: 'BIT BOT' });
    render();
  }
  function backToLocal(){
    rememberSession('', '');
    thread = loadLocalThread();
    render();
    sheet.hidden = true;
  }
  function loadLocalThread(){
    try {
      var raw = localStorage.getItem(THREAD_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.slice(-60) : [];
    } catch(_){ return []; }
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
    /* 以前这里会把 ``` 代码块整段删掉：那时手机不认 Markdown，代码块只是噪音。
       现在 Bot 正文按 Markdown 排，代码块要原样留下，只在切长文时补一个收尾。 */
    var LIMIT = 1200;
    if (t.length > LIMIT){
      var cut = t.slice(0, LIMIT);
      if ((cut.match(/```/g) || []).length % 2 === 1) cut += '\n```';
      t = cut.replace(/\s+$/, '') + '…';
    }
    return t;
  }
  async function send(text, opts){
    opts = opts || {};
    var cmd = normalize(text);
    if (!cmd || sending) return;
    if (deviceOnly) return;
    if (!paired() && !token){ gate.hidden = false; return; }
    if (opts.retry){
      /* 重试：拿掉那张错误卡，用户气泡保留（本来就在上面），不重复刷一句 */
      thread = thread.filter(function(x){ return x !== opts.retry; });
      saveThread(); render();
    } else {
      push('user', cmd);
    }
    input.value = ''; autoGrow();
    sending = true; sendBtn.disabled = true; render();
    try {
      /* 选了桌面会话就用它的 id：这一轮真的接在那条对话后面，
         桌面侧栏和手机看的是同一份历史（服务端落库见 appendTurnToDesktopSession）。 */
      var payload = JSON.stringify({ text: cmd, machine_kind: 'mobile', session_id: currentSessionId || sessionId() });
      var headers = { 'Content-Type': 'application/json' };
      if (paired()){
        var signed = await signHeaders(payload);
        for (var hk in signed) if (Object.prototype.hasOwnProperty.call(signed, hk)) headers[hk] = signed[hk];
      } else {
        headers['Authorization'] = 'Bearer ' + token;
      }
      var res = await fetch('/v1/turn', { method: 'POST', headers: headers, body: payload });
      var body = null;
      try { body = await res.json(); } catch(_){}
      if (!res.ok || !body || body.ok !== true){
        var devErr = body && (body.device_error || body.error);
        if (res.status === 401 && paired()){
          if (devErr === 'unknown_device' || devErr === 'bad_signature' || devErr === 'missing_device_credential'){
            /* 桌面把这台设备吊销了/换了登记表：签名再对也没用，回到配对那一步 */
            await forgetDevice();
          }
        }
        var reason = (body && (body.error_description || body.error || body.next_step)) || ('HTTP ' + res.status);
        push('bot', '没送到：' + reason, { error: true, name: '连接', retry: cmd });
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
      push('bot', '网络断了：' + (e && e.message ? e.message : '请求失败') + '。点重试。', { error: true, name: '连接', retry: cmd });
    } finally {
      sending = false; sendBtn.disabled = false; render();
      checkHealth();
      refreshApprovals();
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
    if (currentSessionId){
      /* 桌面会话的「清屏」只清手机这一屏：历史还在桌面上，下次点会话又回来。 */
      try { localStorage.removeItem(DESK_THREAD_KEY); } catch(_){}
    }
  });
  document.getElementById('sessionsBtn').addEventListener('click', function(){ openSheet(); });
  document.getElementById('approveOpen').addEventListener('click', function(){ openSheet(); });
  document.getElementById('sheetClose').addEventListener('click', function(){ sheet.hidden = true; });
  document.getElementById('newLocalBtn').addEventListener('click', backToLocal);
  function pairErr(text){
    var e = document.getElementById('pairErr');
    if (e) e.textContent = text || '';
  }
  function pairErrorText(status, body){
    var code = body && (body.error || body.device_error);
    if (status === 409) return '桌面没开配对：先在桌面打开「允许手机连接」，再生成配对码。';
    if (code === 'invalid_code') return '配对码不对，或已过期（5 分钟内有效、只能换一次）。';
    if (code === 'attempts_exceeded') return '这个码试错次数用完了，回桌面重新生成一个。';
    if (code === 'pairing_not_open') return '桌面没开配对：先在桌面打开「允许手机连接」。';
    if (code === 'device_key_not_ed25519' || code === 'bad_device_public_key') return '桌面没认出浏览器生成的公钥，换个浏览器再试。';
    return '配对没成：' + ((body && (body.error_description || body.error)) || ('HTTP ' + status));
  }
  var pairBtn = document.getElementById('pairBtn');
  var codeInput = document.getElementById('codeInput');
  if (codeInput) codeInput.addEventListener('input', function(){ pairErr(''); });
  if (pairBtn) pairBtn.addEventListener('click', async function(){
    var code = String(codeInput.value || '').replace(/\D/g, '');
    if (code.length !== 6){ pairErr('配对码是 6 位数字'); return; }
    pairBtn.disabled = true; pairErr('');
    try {
      await ensureKey();
      var res = await fetch('/v1/pair/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: code,
          machine_kind: 'mobile',
          device_name: '浏览器控制台',
          device_public_key: devicePem,
          /* 只换「登记」，不要共享 bearer：浏览器只该用设备签名说话 */
          omit_turn_token: true
        })
      });
      var body = null;
      try { body = await res.json(); } catch(_){}
      if (!res.ok || !body || !body.ok){ pairErr(pairErrorText(res.status, body)); return; }
      if (!body.device || !body.device.registered){
        pairErr('桌面没登记这台浏览器，回桌面重新生成配对码再试');
        return;
      }
      deviceId = body.device.id;
      await idbSet('device', { id: deviceId, pem: devicePem, key: deviceKey });
      codeInput.value = '';
      /* 登记已经在本地了：先把「锁」解开再关闸，别让用户看到「闸关了、输入还锁着」
         那一两秒 —— /health 只是复核，不该是解禁的前置条件。 */
      applyAuthMode(true);
      setStatus(true, '已连桌面');
      var openBtnNow = document.getElementById('pairOpenBtn');
      if (openBtnNow) openBtnNow.hidden = true;
      gate.hidden = true;
      await checkHealth();
      /* 配对完立刻问一次待批：刚接上的机器可能正卡着一条等批的操作 */
      refreshApprovals();
    } catch(e){
      pairErr(e && e.message ? e.message : '配对失败，请重试');
    } finally {
      pairBtn.disabled = false;
    }
  });
  document.getElementById('pairOpenBtn').addEventListener('click', function(){
    pairErr('');
    gate.hidden = false;
  });
  document.getElementById('gateBtn').addEventListener('click', function(){
    var v = document.getElementById('tokenInput').value.trim();
    if (!v) return;
    token = v;
    try { localStorage.setItem(TOKEN_KEY, v); } catch(_){}
    gate.hidden = true;
    checkHealth();
  });

  token = readHashToken() || savedToken();
  loadThread();
  render();
  /* 启动顺序：先把这台设备上存过的密钥读出来，再问桌面要什么凭证。
     读 Key 和 IndexedDB 都是异步的，不能在 IIFE 顶层同步拿。 */
  (async function boot(){
    var saved = await idbGet('device');
    if (saved && saved.key && saved.pem){
      deviceKey = saved.key;
      devicePem = saved.pem;
      deviceId = saved.id || '';
    }
    /* 上次停在桌面某条会话上：先用本地缓存画出来（不必等网络），再向桌面要最新的。 */
    var desk = null;
    try { desk = JSON.parse(localStorage.getItem(DESK_SESS_KEY) || 'null'); } catch(_){ desk = null; }
    if (desk && desk.id){
      rememberSession(desk.id, desk.title);
      try {
        var cached = JSON.parse(localStorage.getItem(DESK_THREAD_KEY) || '[]');
        if (Array.isArray(cached)) thread = cached.slice(-200);
      } catch(_){}
    }
    render();
    await checkHealth();
    if (paired()) refreshApprovals();
    if (desk && desk.id && paired()){
      openSession(desk.id, desk.title).catch(function(){});
    }
  })();
  setInterval(checkHealth, 20000);
  setInterval(function(){ if (document.visibilityState === 'visible') refreshApprovals(); }, 20000);
})();
