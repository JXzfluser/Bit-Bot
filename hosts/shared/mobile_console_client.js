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
  /* 群组：手机打开的是哪个群、群名。群发言走 /v1/room/send（同一个
     surface.orchestrateRoom），回话从群转录里回读——不是另开一条路径。 */
  var currentRoomId = '';
  var currentRoomTitle = '';
  var roomRowCount = 0;        // 上次读到的群转录行数：轮询只追加新增
  var roomPollToken = 0;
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
  /* 第 351 轮（手机点批准）：桌面上的 LOOP 停在 human gate 时，手机上也能看能批。 */
  var loopBar = document.getElementById('loopBar');
  var loopText = document.getElementById('loopText');
  var loopSec = document.getElementById('loopSec');
  var loopList = document.getElementById('loopList');
  var loopHint = document.getElementById('loopHint');
  var loopGates = [];
  var taskSec = document.getElementById('taskSec');
  var taskList = document.getElementById('taskList');
  var tasks = [];
  /* 插话：点「插话」先记下这是对哪条任务说的，输入框里的下一句走
     /v1/tasks/<sig>/steer，而不是又开一轮新对话。 */
  /* 对哪条任务说的下一句：steer（插话）或 replan（改向）。 */
  var cmdTarget = null;
  /* 换人两步选人：{stage:'from'|'to', task, fromId, fromName}。
     放在抽屉里就地选，不弹第二层浮层（弹层承载常用功能已被否过）。 */
  var taskPick = null;
  /* 群名 → {ids:[], names:[]}：换人第二步的候选，来自 /v1/workspace。 */
  var roomMembers = {};
  var artifactSec = document.getElementById('artifactSec');
  var artifactList = document.getElementById('artifactList');
  var viewer = document.getElementById('viewer');
  var viewerTitle = document.getElementById('viewerTitle');
  var viewerBody = document.getElementById('viewerBody');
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
    /* 群转录是桌面那一份的镜像，不在手机上落盘：存一份就会和桌面漂移。 */
    if (currentRoomId) return;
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
  /* Bot 正文的 Markdown 不再在这里实现：共用 hosts/shared/message_view.js。
     那一份只用 createElement/createTextNode 建节点（不拼 HTML 字符串），
     桌面与手机以后要改排版就改那一份，避免再出现「一边修了另一边没修」。 */
  function renderRich(container, text){
    var mv = window.BitBotMessageView;
    if (mv && typeof mv.renderInto === 'function'){
      mv.renderInto(container, text);
      return;
    }
    /* 共享模块没加载（缓存了旧页面 / 模板缺段）：退化成纯文本，不假装渲染过 */
    container.textContent = String(text == null ? '' : text);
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
    currentRoomId = '';
    currentRoomTitle = '';
    try {
      if (currentSessionId) localStorage.setItem(DESK_SESS_KEY, JSON.stringify({ id: currentSessionId, title: currentSessionTitle }));
      else localStorage.removeItem(DESK_SESS_KEY);
    } catch(_){}
    cmdTarget = null;
    setBrandSub(currentSessionId ? (currentSessionTitle || '桌面会话') : hostLabel);
    input.placeholder = '指挥这台桌面…';
  }
  function rememberRoom(id, title){
    currentRoomId = String(id || '');
    currentRoomTitle = String(title || '');
    currentSessionId = '';
    currentSessionTitle = '';
    try { localStorage.removeItem(DESK_SESS_KEY); } catch(_){}
    cmdTarget = null;
    setBrandSub(currentRoomTitle ? ('群 · ' + currentRoomTitle) : '群');
    input.placeholder = currentRoomTitle ? ('对「' + currentRoomTitle + '」说一句…') : '给这个群说一句…';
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
  /* ── 产物：桌面交出来的成稿，手机能看正文 ─────────────────────────────
     Bot 说「已写到 …md」在手机上以前是死句；现在抽屉顶部列出最近产物，
     点开整屏看。只读，且服务端只按 artifact_id 索引，手机不传路径。 */
  function artTypeLabel(t){
    var v = String(t || '');
    if (/markdown|md$/.test(v)) return 'Markdown';
    if (/json/.test(v)) return 'JSON';
    return v || '文本';
  }
  async function refreshArtifacts(){
    if (!paired()){ artifactSec.hidden = true; return; }
    var r;
    try { r = await signedFetch('/v1/artifacts'); }
    catch(_){ return; }
    if (r.status !== 200 || !r.body || r.body.ok !== true){
      artifactSec.hidden = true;
      return;
    }
    var rows = Array.isArray(r.body.artifacts) ? r.body.artifacts : [];
    /* 有的产物把「任务原话」整段当标题：列表里截一行，详情标题也截，
       不然抽屉里一条占三屏。 */
    function shortTitle(a){
      var t = String(a.title || a.id || '').replace(/\s+/g, ' ').trim();
      return t.length > 48 ? t.slice(0, 48) + '…' : t;
    }
    artifactSec.hidden = !rows.length;
    artifactList.innerHTML = '';
    var seen = {};
    var shown = 0;
    rows.forEach(function(a){
      if (shown >= 6) return;
      var key = (a.room_id || '') + '|' + shortTitle(a);
      if (seen[key]) return;
      seen[key] = 1;
      shown++;
      var row = el('div', 'srow');
      row.setAttribute('role', 'button');
      row.appendChild(el('div', 'sname', shortTitle(a)));
      var bits = [];
      if (a.room_title) bits.push(a.room_title);
      bits.push(artTypeLabel(a.type));
      if (a.chars) bits.push(a.chars + ' 字');
      if (a.at) bits.push(fmtShort(a.at));
      row.appendChild(el('div', 'smeta', bits.join(' · ')));
      row.addEventListener('click', function(){ openArtifact(a.id, shortTitle(a)); });
      artifactList.appendChild(row);
    });
    if (rows.length > shown){
      artifactList.appendChild(el('div', 'sheet-hint', '还有 ' + (rows.length - shown) + ' 份在桌面上。'));
    }
  }
  async function openArtifact(id, title){
    if (!id) return;
    viewer.hidden = false;
    viewerTitle.textContent = title || '产物';
    viewerBody.textContent = '读取中…';
    var r;
    try { r = await signedFetch('/v1/artifact?id=' + encodeURIComponent(id)); }
    catch(e){
      viewerBody.textContent = '读不到这份产物：' + (e && e.message ? e.message : '请求失败');
      return;
    }
    if (r.status !== 200 || !r.body || r.body.ok !== true){
      viewerBody.textContent = '读不到这份产物：' + ((r.body && (r.body.error || r.body.message)) || ('HTTP ' + r.status));
      return;
    }
    viewerBody.innerHTML = '';
    viewerBody.appendChild(el('div', 'body'));
    renderRich(viewerBody.firstChild, r.body.text || '（这份产物没有正文）');
    if (r.body.clipped) viewerBody.appendChild(el('div', 'sheet-hint', '正文过长，手机上只展开前 12 万字符。'));
    viewerBody.scrollTop = 0;
  }


  /* ── 正在跑的团队：手机上看得见，也能刹住 ───────────────────────────
     服务端早就有一整套（GET /v1/tasks + POST /v1/tasks/<sig>/{steer,replan,cancel,swap}），
     手机此前一条都没接：跑飞的团队只能在桌面上停。这里先接两条最要紧的：
     看见「在跑什么」、以及「刹停 / 插话」。task_sig 里带 `|`，路径段一律
     encodeURIComponent（寻址契约在 hosts/shared/task_view.js，不另抄正则）。 */
  /* bucket 比 state 更接近「用户看到的阶段」：working/needs_you/answered/done。
     state 是 Task 实体的状态词，两者都认，认不出来就原样显示（不编）。 */
  function taskStateLabel(t){
    var b = String((t && (t.bucket || t.state)) || '');
    var map = {
      working: '在跑', needs_you: '等你拍板', answered: '已回话', done: '已完成',
      closed: '已收口', blocked: '卡住', pending: '排队', cancelled: '已停', failed: '失败'
    };
    return map[b] || b;
  }
  function paintTasks(){
    if (taskPick){ paintTaskPick(); return; }
    var rows = tasks.filter(function(t){ return t && t.task_sig; });
    /* 最要紧的排前面：在跑的、等你拍板的 */
    rows.sort(function(a, b){
      var w = function(x){ return x.can && x.can.cancel ? 0 : (x.needs_you ? 1 : 2); };
      return w(a) - w(b);
    });
    taskSec.hidden = !rows.length;
    taskList.innerHTML = '';
    rows.slice(0, 3).forEach(function(t){
      var row = el('div', 'trow');
      var title = String(t.title || t.task || '(没有标题)').replace(/\s+/g, ' ').trim();
      row.appendChild(el('div', 'trow-title', title.length > 46 ? title.slice(0, 46) + '…' : title));
      var bits = [];
      if (t.room_title) bits.push(t.room_title);
      bits.push(t.needs_you ? '等你拍板' : taskStateLabel(t));
      if (t.total) bits.push('已回 ' + (t.returned || 0) + '/' + t.total);
      row.appendChild(el('div', 'trow-meta', bits.join(' · ')));
      var act = el('div', 'arow-act');
      if (t.can && t.can.steer){
        var steer = el('button', '', '插话');
        steer.addEventListener('click', function(){ beginSteer(t); });
        act.appendChild(steer);
      }
      if (t.can && t.can.replan){
        var re = el('button', '', '改向');
        re.addEventListener('click', function(){ beginReplan(t); });
        act.appendChild(re);
      }
      if (t.can && t.can.swap){
        var sw = el('button', '', '换人');
        sw.addEventListener('click', function(){ beginSwap(t); });
        act.appendChild(sw);
      }
      if (t.can && t.can.cancel){
        var stop = el('button', 'danger', '刹停');
        var armed = false;
        stop.addEventListener('click', function(){
          if (!armed){
            armed = true;
            stop.textContent = '确认停';
            setTimeout(function(){ armed = false; stop.textContent = '刹停'; }, 4000);
            return;
          }
          cancelTask(t, stop);
        });
        act.appendChild(stop);
      }
      if (act.children.length) row.appendChild(act);
      taskList.appendChild(row);
    });
    if (rows.length > 3) taskList.appendChild(el('div', 'sheet-hint', '还有 ' + (rows.length - 3) + ' 条在桌面上。'));
  }
  async function refreshTasks(){
    if (!paired()){ tasks = []; paintTasks(); return; }
    var r;
    try { r = await signedFetch('/v1/tasks'); }
    catch(_){ return; }
    if (r.status !== 200 || !r.body || r.body.ok !== true){
      /* 这台桌面没挂任务面：不编「没有任务」 */
      tasks = []; paintTasks(); return;
    }
    tasks = Array.isArray(r.body.tasks) ? r.body.tasks : [];
    paintTasks();
  }
  async function cancelTask(t, btn){
    if (!t || !t.task_sig || !btn) return;
    btn.disabled = true;
    var r;
    try {
      r = await signedFetch('/v1/tasks/' + encodeURIComponent(t.task_sig) + '/cancel', {
        method: 'POST',
        body: JSON.stringify({ room_id: t.room_id, reason: 'user_stop' })
      });
    } catch(e){
      btn.disabled = false;
      push('bot', '没停下：' + (e && e.message ? e.message : '请求失败'), { error: true, name: '连接' });
      return;
    }
    if (r.status >= 400 || !r.body || r.body.ok !== true){
      btn.disabled = false;
      push('bot', '没停下：' + ((r.body && (r.body.error || r.body.error_description)) || ('HTTP ' + r.status)), { error: true, name: '连接' });
      return;
    }
    push('bot', '已叫停「' + String(t.title || t.room_title || '这条任务').slice(0, 30) + '」：桌上写了 task_state/cancelled，正在跑的那批会停。', { name: 'BIT BOT' });
    await refreshTasks();
  }
  function beginSteer(t){
    if (!t || !t.task_sig) return;
    cmdTarget = { kind: 'steer', sig: t.task_sig, room_id: t.room_id, title: String(t.title || t.room_title || '这条任务') };
    sheet.hidden = true;
    input.placeholder = '插话到「' + cmdTarget.title.slice(0, 18) + '」…';
    try { input.focus(); } catch(_){}
  }
  /* 改向：不是「再开一轮」，而是给这张卡换目标并让团队按新目标重跑
     （服务端 replan 里会真的 orchestrateRoom({force:true})，界面必须说清）。 */
  function beginReplan(t){
    if (!t || !t.task_sig) return;
    cmdTarget = { kind: 'replan', sig: t.task_sig, room_id: t.room_id, title: String(t.title || t.room_title || '这条任务') };
    sheet.hidden = true;
    input.placeholder = '改向「' + cmdTarget.title.slice(0, 16) + '」：新的任务目标…';
    try { input.focus(); } catch(_){}
  }
  async function sendReplan(cmd){
    var target = cmdTarget;
    if (!target) return;
    input.value = ''; autoGrow();
    sending = true; sendBtn.disabled = true; render();
    try {
      var r = await signedFetch('/v1/tasks/' + encodeURIComponent(target.sig) + '/replan', {
        method: 'POST',
        body: JSON.stringify({ room_id: target.room_id, task: cmd })
      });
      if (r.status >= 400 || !r.body || r.body.ok !== true){
        push('bot', '改向没成功：' + ((r.body && (r.body.error || r.body.error_description)) || ('HTTP ' + r.status)), { error: true, name: '连接' });
        return;
      }
      push('user', cmd);
      push('bot', '已改向「' + target.title.slice(0, 24) + '」：桌上记了 replanned，' +
        (r.body.restarted ? '团队按新目标重跑这一轮。' : '但没有重跑 —— 到桌面上看一眼。'), { name: 'BIT BOT' });
      cmdTarget = null;
      if (currentRoomId) input.placeholder = '对「' + currentRoomTitle + '」说一句…';
      else input.placeholder = '指挥这台桌面…';
    } catch(e){
      push('bot', '网络断了：' + (e && e.message ? e.message : '请求失败'), { error: true, name: '连接' });
    } finally {
      sending = false; sendBtn.disabled = false; render();
    }
  }

  /* ── 换人：两步，都在抽屉里就地选 ──────────────────────────────────
     ① 谁这一棒没交（from_bot，**必须**是 id —— 服务端按 id 认，同名会换错人）；
     ② 换成谁（换成同群的另一个人）。
     为什么不一步：手机屏幕上一屏塞两个列表，用户点的第一个名字到底算
     「换掉谁」还是「换成谁」全靠猜 —— 那正是这类操作最容易出错的地方。 */
  function beginSwap(t){
    if (!t || !t.task_sig) return;
    taskPick = { stage: 'from', task: t, fromId: '', fromName: '' };
    paintTasks();
    loadRoomMembers(t).then(function(){ if (taskPick) paintTasks(); });
  }
  async function loadRoomMembers(t){
    if (!paired() && !token) return;
    var r;
    try { r = await signedFetch('/v1/workspace'); }
    catch(_){ return; }
    if (r.status !== 200 || !r.body || r.body.ok !== true) return;
    var rooms = Array.isArray(r.body.rooms) ? r.body.rooms : [];
    var bots = Array.isArray(r.body.bots) ? r.body.bots : [];
    var nameById = {};
    bots.forEach(function(b){ if (b && b.id) nameById[String(b.id)] = String(b.name || b.id); });
    rooms.forEach(function(room){
      if (!room || !room.title) return;
      var ids = Array.isArray(room.member_ids) ? room.member_ids : [];
      var names = Array.isArray(room.member_names) ? room.member_names : [];
      roomMembers[String(room.title)] = {
        ids: ids.map(String),
        names: ids.length ? ids.map(function(id){ return nameById[id] || id; }) : names.map(String)
      };
    });
  }
  function paintTaskPick(){
    var pick = taskPick;
    var t = pick.task;
    taskSec.hidden = false;
    taskList.innerHTML = '';
    var title = String(t.title || t.task || '这条任务').replace(/\s+/g, ' ').trim();
    var head = el('div', 'trow-title', pick.stage === 'from'
      ? '换人：谁这一棒没交？'
      : '换成谁？（' + pick.fromName + ' → ?）');
    taskList.appendChild(head);
    taskList.appendChild(el('div', 'trow-meta', title.length > 40 ? title.slice(0, 40) + '…' : title));

    var candidates = [];
    if (pick.stage === 'from'){
      var refs = Array.isArray(t.member_refs) ? t.member_refs : [];
      if (refs.length){
        refs.forEach(function(r){ if (r && r.id) candidates.push({ id: String(r.id), name: String(r.name || r.id) }); });
      } else {
        /* 服务端没给名片（老数据）⇒ 用成员名凑，但**如实**说这一步可能对不上人 */
        (Array.isArray(t.members) ? t.members : []).forEach(function(n){ candidates.push({ id: String(n), name: String(n) }); });
      }
    } else {
      var rm = roomMembers[String(t.room_title || '')] || { ids: [], names: [] };
      for (var i = 0; i < rm.ids.length; i++){
        var id = String(rm.ids[i]);
        if (id === pick.fromId) continue;
        candidates.push({ id: id, name: String(rm.names[i] || id) });
      }
    }
    if (!candidates.length){
      taskList.appendChild(el('div', 'sheet-hint', pick.stage === 'from'
        ? '这张卡没带成员名单，换人得在桌面上做。'
        : '没读到这个群的成员名单（桌面还没给 /v1/workspace 的成员 id）。'));
    }
    candidates.forEach(function(c){
      var row = el('div', 'trow');
      row.appendChild(el('div', 'trow-title', c.name));
      var act = el('div', 'arow-act');
      var b = el('button', '', pick.stage === 'from' ? '这一棒' : '换成他');
      b.addEventListener('click', function(){
        if (pick.stage === 'from'){
          taskPick = { stage: 'to', task: t, fromId: c.id, fromName: c.name };
          paintTasks();
        } else {
          sendSwap(t, pick.fromId, c.id, c.name);
        }
      });
      act.appendChild(b);
      row.appendChild(act);
      taskList.appendChild(row);
    });
    var foot = el('div', 'arow-act');
    var cancel = el('button', '', '算了');
    cancel.addEventListener('click', function(){ taskPick = null; paintTasks(); });
    foot.appendChild(cancel);
    taskList.appendChild(foot);
  }
  async function sendSwap(t, fromId, toId, toName){
    taskPick = null;
    paintTasks();
    var r;
    try {
      r = await signedFetch('/v1/tasks/' + encodeURIComponent(t.task_sig) + '/swap', {
        method: 'POST',
        body: JSON.stringify({ room_id: t.room_id, from_bot: fromId, to_bot: toId })
      });
    } catch(e){
      push('bot', '换人没成功：' + (e && e.message ? e.message : '请求失败'), { error: true, name: '连接' });
      return;
    }
    if (r.status >= 400 || !r.body || r.body.ok !== true){
      var err = (r.body && r.body.error) || ('HTTP ' + r.status);
      var why = err === 'ambiguous_bot' ? '（这个名字对上不止一个人，得到桌面上指认）'
        : err === 'bot_not_in_room' ? '（这个人不在这个群里）'
        : err === 'same_bot' ? '（换的人和原来是一个人）' : '';
      push('bot', '换人没成功：' + err + why, { error: true, name: '连接' });
      return;
    }
    push('bot', '已换人：' + String((r.body && r.body.to_bot_name) || toName) + ' 接手下一棒。' +
      (r.body && r.body.scope ? '（' + r.body.scope + '）' : ''), { name: 'BIT BOT' });
    await refreshTasks();
  }
  async function sendSteer(cmd){
    var target = cmdTarget;
    if (!target) return;
    input.value = ''; autoGrow();
    sending = true; sendBtn.disabled = true; render();
    try {
      var r = await signedFetch('/v1/tasks/' + encodeURIComponent(target.sig) + '/steer', {
        method: 'POST',
        body: JSON.stringify({ room_id: target.room_id, text: cmd })
      });
      if (r.status >= 400 || !r.body || r.body.ok !== true){
        push('bot', '插话没进去：' + ((r.body && (r.body.error || r.body.error_description)) || ('HTTP ' + r.status)), { error: true, name: '连接' });
        return;
      }
      push('user', cmd);
      push('bot', '已插话给「' + target.title.slice(0, 24) + '」：' + (r.body.current_turn_sees ? '这一轮就看得见。' : '下一棒才看得见（这一轮已经在跑）。'), { name: 'BIT BOT' });
      cmdTarget = null;
      if (currentRoomId) input.placeholder = '对「' + currentRoomTitle + '」说一句…';
      else input.placeholder = '指挥这台桌面…';
    } catch(e){
      push('bot', '网络断了：' + (e && e.message ? e.message : '请求失败'), { error: true, name: '连接' });
    } finally {
      sending = false; sendBtn.disabled = false; render();
    }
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
      device: '设备操作', device_control: '设备操作', mcp: '调用工具',
      mail_send: '发邮件', mail: '发邮件', calendar: '日程', schedule: '定时任务',
      publish: '发布', post: '发布', payment: '付款', purchase: '下单'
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

  /* ── 流程等你决定（第 351 轮 · 345b 手机点批准）──
     走 /v1/loop/inbox（读）与 /v1/loop/inbox/answer（批准 / 打回），与 /v1/approvals 同构：
     只认设备签名，决定落在这台桌面真跑的 LOOP 上。子流程停门口时这里出的是**子流程那张卡**，
     批完桌面会自动把上层接回来（回执里 resumed 非空）。 */
  function stepMark(status){
    if (status === 'done') return '✓';
    if (status === 'waiting') return '●';
    if (status === 'failed') return '✕';
    if (status === 'sent_back') return '↩';
    if (status === 'running') return '…';
    return '○';
  }
  function paintLoopGates(){
    var n = loopGates.length;
    loopBar.hidden = !n;
    if (n) loopText.textContent = n + ' 条流程等你决定';
    loopSec.hidden = !n;
    loopList.innerHTML = '';
    loopGates.slice(0, 3).forEach(function(g){
      var row = el('div', 'arow');
      row.appendChild(el('div', 'arow-kind', g.parentRunId ? '子流程 · 等你决定' : '流程等你决定'));
      row.appendChild(el('div', 'trow-title', g.title || g.loopId || '一条流程'));
      if (g.detail) row.appendChild(el('div', 'arow-detail', g.detail));
      var steps = (g.steps || []).map(function(s){ return stepMark(s.status) + ' ' + (s.title || s.id); }).join(' · ');
      if (steps) row.appendChild(el('div', 'arow-steps', steps));
      var act = el('div', 'arow-act');
      var yes = el('button', 'primary', '批准');
      var back = el('button', 'danger', '打回重做');
      yes.addEventListener('click', function(){ answerLoopGate(g.runId, 'approve', yes); });
      back.addEventListener('click', function(){ answerLoopGate(g.runId, 'send_back', back); });
      act.appendChild(yes); act.appendChild(back);
      row.appendChild(act);
      loopList.appendChild(row);
    });
    if (n > 3) loopList.appendChild(el('div', 'sheet-hint', '还有 ' + (n - 3) + ' 条在桌面上等你决定。'));
  }
  async function refreshLoopInbox(){
    /* 流程决定只认设备签名：没配对（只填了口令）就看不了，不假装「没有待办」。 */
    if (!paired()){ loopGates = []; paintLoopGates(); return; }
    var r;
    try { r = await signedFetch('/v1/loop/inbox'); }
    catch(_){ return; }
    if (r.status === 200 && r.body && r.body.ok === true){
      loopGates = Array.isArray(r.body.gates) ? r.body.gates : [];
      paintLoopGates();
    }
  }
  function loopResultText(r){
    var b = r && r.body ? r.body : {};
    if (r.status >= 400 || b.ok !== true){
      var code = String(b.error || ('HTTP ' + r.status));
      if (code === 'waiting_on_sub_loop') return '这条在等子流程的人批，请批子流程那张卡。';
      if (code === 'run_not_waiting') return '这条流程已经不在等人了（可能刚被别的设备批过）。';
      if (code === 'run_not_found') return '找不到这条流程了（可能被清掉了）。';
      return '桌面没收这次决定：' + code;
    }
    var m;
    if (b.status === 'done') m = '批好了，这条流程跑完了。';
    else if (b.status === 'waiting') m = '批好了，接着跑到下一道门停住了，看下面刷新出来的卡。';
    else if (b.status === 'failed') m = '批了，但下一步失败了——去桌面上看失败卡。';
    else m = '已收到：' + (b.status || 'ok');
    if (Array.isArray(b.resumed) && b.resumed.length) m += '（子流程批完，上层已经接着跑了）';
    return m;
  }
  async function answerLoopGate(runId, action, btn){
    if (!runId || !btn) return;
    btn.disabled = true;
    var r;
    try {
      r = await signedFetch('/v1/loop/inbox/answer', { method: 'POST', body: JSON.stringify({ runId: runId, action: action }) });
    } catch(e){
      btn.disabled = false;
      push('bot', '批不了：' + (e && e.message ? e.message : '请求失败'), { error: true, name: '连接' });
      return;
    }
    var okRes = r.status === 200 && r.body && r.body.ok === true;
    loopHint.hidden = false;
    loopHint.textContent = loopResultText(r);
    if (okRes && Array.isArray(r.body.gates)) loopGates = r.body.gates;
    paintLoopGates();
    if (!okRes) await refreshLoopInbox();
  }

  async function openSheet(){
    if (!paired() && !token){ gate.hidden = false; return; }
    sheet.hidden = false;
    sessionList.innerHTML = '';
    sheetHint.textContent = '读取中…';
    refreshLoopInbox();
    refreshApprovals();
    refreshArtifacts();
    refreshTasks();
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
      row.appendChild(el('div', 'smeta', '群组 · 可直接说'));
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
  function roomRows(body){
    var rows = Array.isArray(body && body.messages) ? body.messages : [];
    return rows.map(function(m){
      var isUser = String(m.role || '') === 'user';
      return {
        role: isUser ? 'user' : 'bot',
        text: String(m.text || ''),
        at: String(m.at || ''),
        name: isUser ? '我' : (m.author || 'BIT BOT')
      };
    }).slice(-200);
  }
  async function openRoom(id, title){
    sheet.hidden = true;
    rememberRoom(id, title);
    thread = [];
    render();
    var r;
    try { r = await signedFetch('/v1/room?id=' + encodeURIComponent(id)); }
    catch(e){ push('bot', '读不到这个群组：' + (e && e.message ? e.message : '请求失败'), { error: true, name: '连接' }); return; }
    if (r.status !== 200 || !r.body || r.body.ok !== true){
      push('bot', '读不到这个群组：' + ((r.body && (r.body.error || r.body.message)) || ('HTTP ' + r.status)), { error: true, name: '连接' });
      return;
    }
    if (currentRoomId !== String(id)) return;   /* 期间点了别的群 */
    thread = roomRows(r.body);
    roomRowCount = thread.length;
    /* 群发言走桌面同一个团队编排，回话落进群转录；手机只说清这两件事。 */
    push('bot', '这个群接着桌面那条线：你说的话进群转录，团队回话也落在这里。开会话更花时间——回复可能要一两分钟。', { name: 'BIT BOT' });
    render();
  }
  /* 202 只代表「已接下」，正文要回读群转录。轮询到有新回话就停；
     换群/回本地/切会话时 roomPollToken 变化，旧轮询自己退出。 */
  async function pollRoom(id, baseline, token){
    for (var i = 0; i < 45; i++){
      await new Promise(function(res){ setTimeout(res, 4000); });
      if (token !== roomPollToken || currentRoomId !== id) return;
      var r;
      try { r = await signedFetch('/v1/room?id=' + encodeURIComponent(id)); }
      catch(_){ continue; }
      if (r.status !== 200 || !r.body || r.body.ok !== true) continue;
      var rows = roomRows(r.body);
      if (rows.length <= baseline) continue;
      roomRowCount = rows.length;
      var added = rows.slice(baseline);
      var spoke = false;
      added.forEach(function(m){
        if (m.role === 'user') return;
        spoke = true;
        push('bot', tidy(m.text), { name: m.name });
      });
      if (spoke) return;
    }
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
  /* 群发言：走桌面同一个 surface.orchestrateRoom（服务端 /v1/room/send 只回
     202「已接下」），正文靠回读群转录。手机不把「已接下」说成「已回话」。 */
  async function sendRoom(cmd, opts){
    if (!paired() && !token){ gate.hidden = false; return; }
    if (opts.retry){
      thread = thread.filter(function(x){ return x !== opts.retry; });
      render();
    } else {
      push('user', cmd);
    }
    input.value = ''; autoGrow();
    sending = true; sendBtn.disabled = true; render();
    roomPollToken++;
    var myToken = roomPollToken;
    try {
      var payload = JSON.stringify({ room_id: currentRoomId, text: cmd });
      var headers = { 'Content-Type': 'application/json' };
      if (paired()){
        var signed = await signHeaders(payload);
        for (var hk in signed) if (Object.prototype.hasOwnProperty.call(signed, hk)) headers[hk] = signed[hk];
      } else {
        headers['Authorization'] = 'Bearer ' + token;
      }
      var res = await fetch('/v1/room/send', { method: 'POST', headers: headers, body: payload });
      var body = null;
      try { body = await res.json(); } catch(_){}
      if (res.status === 401 && paired()){
        var de = body && (body.device_error || body.error);
        if (de === 'unknown_device' || de === 'bad_signature' || de === 'missing_device_credential'){
          await forgetDevice();
        }
      }
      if ((res.status !== 202 && res.status !== 200) || !body || body.ok !== true){
        var reason = (body && (body.error_description || body.error || body.next_step)) || ('HTTP ' + res.status);
        push('bot', '群里没接住：' + reason, { error: true, name: '连接', retry: cmd });
        return;
      }
      push('bot', '已交给这个群，团队在跑。回话会落进群转录，可能要一两分钟。', { name: 'BIT BOT' });
      pollRoom(currentRoomId, roomRowCount, myToken);
    } catch(e){
      push('bot', '网络断了：' + (e && e.message ? e.message : '请求失败') + '。点重试。', { error: true, name: '连接', retry: cmd });
    } finally {
      sending = false; sendBtn.disabled = false; render();
    }
  }
  async function send(text, opts){
    opts = opts || {};
    var cmd = normalize(text);
    if (!cmd || sending) return;
    if (deviceOnly) return;
    if (cmdTarget){
      if (cmdTarget.kind === 'replan') await sendReplan(cmd);
      else await sendSteer(cmd);
      return;
    }
    if (currentRoomId){ await sendRoom(cmd, opts); return; }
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
      refreshLoopInbox();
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
  document.getElementById('loopOpen').addEventListener('click', function(){ openSheet(); });
  document.getElementById('viewerClose').addEventListener('click', function(){ viewer.hidden = true; });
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
          /* 浏览器 ≠ 手机：花名册里得看得出「这条是浏览器远程页」，
             否则一个人用手机浏览器配了一次、又用电脑浏览器配了一次，
             桌面上全是「手机」，分不清哪条该吊销。 */
          machine_kind: 'browser',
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
      refreshLoopInbox();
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
    if (paired()){ refreshApprovals(); refreshLoopInbox(); refreshArtifacts(); refreshTasks(); }
    if (desk && desk.id && paired()){
      openSession(desk.id, desk.title).catch(function(){});
    }
  })();
  setInterval(checkHealth, 20000);
  setInterval(function(){
    if (document.visibilityState !== 'visible') return;
    refreshApprovals();
    refreshLoopInbox();
    refreshTasks();
  }, 20000);
})();
