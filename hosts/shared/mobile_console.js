"use strict";

const fs = require("fs");
const path = require("path");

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
 *   - 圆角/分隔线/灰阶全部取与桌面端同一套语义 token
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

function messageViewJs() {
  /* 一段真 JS，直接读共享文件：不复制一份到模板里，避免又长出第二套。
     桌面侧未来走 <script src="../shared/message_view.js">，同一份实现。 */
  return fs.readFileSync(path.join(__dirname, "message_view.js"), "utf8");
}

function clientJs() {
  /* 客户端脚本单独放一个文件：它是一段真正的 JS，不必为了塞进模板字符串
     把每个 \s / \d 都写成 \\s / \\d（上一版就是这么把正则写坏的：
     模板字符串会把不认识的转义里的反斜杠吃掉，正则到浏览器里就失效）。 */
  try {
    return fs.readFileSync(path.join(__dirname, "mobile_console_client.js"), "utf8");
  } catch (_) {
    return "console.warn('mobile_console_client.js missing');";
  }
}

function prettyHost(raw) {
  /* macOS 的 os.hostname() 是 "XdeMacBook-Air.local" 这种机器名，直接铺在标题上像日志。
     这里只做展示层的还原：去掉 .local，把 "<名字>deMacBook-Air/Pro" 说回
     "<名字> 的 MacBook Air/Pro"；认不出来的照原样显示，不改事实。 */
  const s = String(raw || "").replace(/\.local$/i, "").trim();
  if (!s) return "Desktop";
  const m = s.match(/^(.+?)deMacBook-(Air|Pro)$/i);
  if (m) return m[1] + " 的 MacBook " + (m[2][0].toUpperCase() + m[2].slice(1).toLowerCase());
  return s;
}

function renderMobileConsole(opts) {
  const o = opts || {};
  const hostName = escapeHtml(prettyHost(o.hostName));
  const MESSAGE_VIEW_JS = messageViewJs();
  const CLIENT_JS = clientJs();
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,maximum-scale=1">
<meta name="theme-color" content="#FAF8F5" media="(prefers-color-scheme:light)">
<meta name="theme-color" content="#0D0E12" media="(prefers-color-scheme:dark)">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="robots" content="noindex,nofollow">
<title>Bit Bot · 远程指挥</title>
<style>
/* ── 与桌面端同一套语义 token ───────────────── */
:root{
  --bg:#ffffff;--surface:#ffffff;--surface-2:#f5f5f5;
  --ink:#1c1c1c;--ink-2:rgba(28,28,28,.76);--muted:rgba(28,28,28,.64);--faint:rgba(28,28,28,.44);
  --line:rgba(28,28,28,.08);--line-2:rgba(28,28,28,.05);
  --ok:#1f7a45;--danger:#b3403a;
  --radius-card:14px;--radius-bubble:18px;--radius-pill:22px;
  --shadow-1:0 1px 2px rgba(0,0,0,.10);
  --shadow-pop:0 12px 32px rgba(0,0,0,.10);
  --top-bg:#ffffff;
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
    --top-bg:#0f0f10;
    --composer-bg:rgba(15,15,16,.92);
  }
  html{-webkit-color-scheme:dark}
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{height:100%}
body{
  margin:0;background:var(--bg);color:var(--ink);overflow:hidden;
  font:15px/1.62 -apple-system,"system-ui","Segoe UI","Source Han Sans SC","Noto Sans SC","PingFang SC",sans-serif;
  overscroll-behavior-y:none;
  -webkit-font-smoothing:antialiased;
}
button,input,textarea{font:inherit;color:inherit}
.app{
  /* 一屏高的壳：滚动只发生在 .thread 里。以前整页滚 + 粘底输入区，
     输入区会盖住最后一段（表格底行、代码块都看不见）。 */
  height:100dvh;min-height:0;display:flex;flex-direction:column;
  padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom);
}

/* ── 顶栏：品牌块 + 状态胶囊 + 清屏（28px 胶囊，和 PC 的按钮同一档）──── */
.top{
  position:relative;z-index:10;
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
  flex:1;min-height:0;display:flex;flex-direction:column;gap:18px;
  width:100%;max-width:720px;margin:0 auto;
  padding:18px 16px 18px;min-width:0;
  overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;
}
/* 桌面已登记设备 ⇒ 浏览器口令发不出指令：在消息流顶上如实说清楚，别装成「已连桌面」 */
.notice{
  flex:0 0 auto;width:calc(100% - 32px);max-width:688px;margin:10px auto 0;
  border:1px solid var(--line);background:var(--surface-2);
  border-radius:var(--radius-card);padding:10px 12px;
  font-size:12.5px;line-height:1.62;color:var(--ink-2);
}
.notice b{color:var(--ink);font-weight:600}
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
/* Bot 正文里的 Markdown：和 PC 一样按标题/列表/代码块排，不把 # 和 ** 原样吐给用户 */
.md-h1{font-size:17px;font-weight:650;letter-spacing:-.01em;margin:2px 0 7px}
.md-h4,.md-h5,.md-h6{font-size:14px;font-weight:650;margin:2px 0 6px;color:var(--ink-2)}
.md-h2{font-size:16px;font-weight:650;letter-spacing:-.01em;margin:6px 0 6px}
.md-h3{font-size:15px;font-weight:600;margin:6px 0 4px}
.md-p{margin:0 0 6px}
.md-p:last-child{margin-bottom:0}
.md-list{margin:0 0 6px;padding-left:20px}
.md-list li{margin:2px 0}
.md-q{border-left:2px solid var(--line);padding-left:10px;color:var(--muted);margin:0 0 6px}
.md-hr{height:1px;background:var(--line);margin:10px 0;border:0}
pre{
  margin:0 0 8px;padding:10px 12px;background:var(--surface-2);border-radius:10px;
  font:12.5px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;
  /* 390pt 上一行命令必然放不下：以前 white-space:pre 会把尾巴裁掉且看不出能滚，
     现在折行显示，宁可多一行也不让人对着半截命令猜。 */
  white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;
}
code{
  font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;
  background:var(--surface-2);border-radius:5px;padding:1px 4px;
}
.md-tablewrap{overflow-x:auto;margin:0 0 8px;-webkit-overflow-scrolling:touch}
.md-table{border-collapse:collapse;width:100%;font-size:13px;line-height:1.5}
.md-table th,.md-table td{
  border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;
  vertical-align:top;white-space:nowrap;
}
.md-table th{font-weight:600;color:var(--ink)}
.md-table td{color:var(--ink-2)}
.md-table tr:first-child th{border-top:1px solid var(--line)}
@media (max-width:360px){.brand small{display:none}}
.msg.err{
  align-self:stretch;border:1px solid rgba(179,64,58,.30);background:rgba(179,64,58,.05);
  color:#8f332d;border-radius:var(--radius-card);padding:10px 12px;font-size:13px;line-height:1.55;
}
.msg.err .who{display:block;font-size:11px;letter-spacing:.04em;opacity:.75;margin-bottom:3px}
/* 送不到的时候别让人把整句再手打一遍：错误卡带一个「重试」，点它重发原文 */
.msg.err .retry{
  display:inline-flex;align-items:center;margin-left:8px;padding:2px 10px;
  border:1px solid rgba(179,64,58,.38);border-radius:var(--radius-pill);
  background:transparent;color:inherit;font:inherit;font-size:12px;line-height:20px;
}
.msg.err .retry:active{background:rgba(179,64,58,.10)}
@media (prefers-color-scheme:dark){
  .msg.err{color:#e0918a;border-color:rgba(217,118,109,.34);background:rgba(217,118,109,.10)}
  .msg.err .retry{border-color:rgba(217,118,109,.42)}
}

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
  position:relative;z-index:10;flex:0 0 auto;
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

/* ── 会话抽屉：从底部升起的一列，只读桌面上的对话 ───────────────────── */
.sheet{position:fixed;inset:0;z-index:25;background:rgba(15,15,16,.28);
  display:flex;align-items:flex-end;justify-content:center}
.sheet[hidden]{display:none}
.sheet-card{
  width:100%;max-width:720px;max-height:74dvh;min-height:0;
  display:flex;flex-direction:column;
  background:var(--surface);border-radius:20px 20px 0 0;
  border-top:1px solid var(--line);
  padding:14px 14px calc(12px + env(safe-area-inset-bottom));
  box-shadow:var(--shadow-pop);
  /* 抽屉里现在有三段（产物/待批准/在跑的任务）+ 会话列表。
     以前只有 sheet-body 自己滚，上面几段被 max-height 裁在卡片外，
     任务段根本滚不到；改成整张卡滚，标题与底部固定。 */
  overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;
}
.sheet-head{display:flex;align-items:center;gap:10px;padding:2px 2px 10px;position:sticky;top:0;background:var(--surface);z-index:2}
.sheet-head b{font-size:15px;font-weight:650;flex:1;min-width:0}
.sheet-body{flex:0 0 auto;min-height:0;overflow:visible}
.srow{
  display:flex;flex-direction:column;gap:2px;
  padding:10px 10px;border-radius:12px;border:1px solid transparent;
}
.srow:active{background:var(--surface-2)}
.srow + .srow{margin-top:2px}
.srow .sname{font-size:14px;font-weight:600;line-height:1.4;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.srow .ssub{font-size:12.5px;color:var(--muted);line-height:1.5;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.srow .smeta{font-size:11px;color:var(--faint);font-variant-numeric:tabular-nums}
.srow.on{border-color:var(--line);background:var(--surface-2)}
.sheet-foot{display:flex;align-items:center;gap:10px;padding-top:10px;border-top:1px solid var(--line);position:sticky;bottom:0;background:var(--surface);z-index:2}
.sheet-hint{font-size:11px;color:var(--faint);line-height:1.5;flex:1;min-width:0}
.sheet-empty{padding:24px 8px;text-align:center;color:var(--faint);font-size:12.5px;line-height:1.6}
.sheet-sec{padding:0 0 10px;margin-bottom:8px;border-bottom:1px solid var(--line)}
.sheet-sec[hidden]{display:none}
.sheet-sec-h{font-size:11px;letter-spacing:.06em;color:var(--faint);padding:2px 0 8px}
.arow{border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-bottom:8px;background:var(--surface)}
.arow-kind{font-size:12px;font-weight:600;color:var(--ink)}
.arow-cmd{font-size:12px;color:var(--muted);margin-top:4px;line-height:1.55;white-space:pre-wrap;word-break:break-all;max-height:66px;overflow:hidden}
.arow-act{display:flex;gap:8px;margin-top:9px}
.arow-act button{flex:1;height:30px;border-radius:999px;border:1px solid var(--line);background:var(--surface-2);color:var(--ink);font-size:12px}
.arow-act button.primary{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.arow-act button:disabled{opacity:.5}
.arow-act button.danger{color:#b3261e;border-color:#b3261e}
.arow-act button.danger:disabled{opacity:.5}
.trow{border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-bottom:8px;background:var(--surface)}
.trow-title{font-size:13px;font-weight:600;color:var(--ink);line-height:1.45}
.trow-meta{font-size:11.5px;color:var(--muted);margin-top:3px;line-height:1.5}

/* ── 产物查看：整屏一张卡，正文自己滚（手机上读长稿不跟输入框抢位置）── */
.viewer{position:fixed;inset:0;z-index:28;background:var(--bg);display:flex;flex-direction:column}
.viewer[hidden]{display:none}
.viewer-card{flex:1;min-height:0;display:flex;flex-direction:column;background:var(--surface)}
.viewer-head{
  display:flex;align-items:center;gap:10px;padding:10px 16px;
  border-bottom:1px solid var(--line);background:var(--top-bg);flex:0 0 auto;
}
.viewer-head b{flex:1;min-width:0;font-size:14px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.viewer-head .ghost{flex:0 0 auto}
.viewer-body{flex:1;min-height:0;overflow-y:auto;padding:14px 16px 28px;font-size:14px;line-height:1.68}
.viewer-body pre{font-size:12px}

/* ── 待批准：一条窄条贴在输入框上方，不抢正文 ───────────────────────── */
.approve-bar{
  display:flex;align-items:center;gap:10px;margin:0 16px 8px;padding:9px 12px;
  border:1px solid rgba(179,64,58,.28);background:var(--surface);
  border-radius:12px;font-size:12.5px;color:var(--ink-2);
}
.approve-bar[hidden]{display:none}
.approve-bar b{color:var(--ink);font-weight:600;flex:1;min-width:0}
.approve-bar button{
  height:28px;padding:0 12px;border-radius:999px;border:1px solid var(--line);
  background:var(--surface-2);color:var(--ink);font-size:12px;
}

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
.gate-err{color:var(--danger);font-size:12px;line-height:1.55;margin-top:8px}
.gate-more{margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}
.gate-more summary{
  font-size:12px;color:var(--muted);cursor:pointer;list-style:none;
  padding:2px 0 8px;user-select:none;
}
.gate-more summary::-webkit-details-marker{display:none}
.gate-more summary::before{content:"＋ ";color:var(--faint)}
.gate-more[open] summary::before{content:"− "}
.gate-card .gate-alt{background:var(--surface-2);color:var(--ink);border:1px solid var(--line)}
@media (prefers-reduced-motion:reduce){.typing i{animation:none}.send{transition:none}}
</style>
<style id="bb-ark-mobile">
/* 第 170 轮：远程指挥页对齐 BotArk 移动端（ArkTheme Light/Dark + Sand）。
   规范：harness/skills/botark-design/。只覆盖视觉，不改 id / JS 行为。 */
:root{
  --bg:#FAF8F5;--surface:#FFFFFF;--surface-2:#F4F1EC;
  --ink:#14151A;--ink-2:#3A3D45;--muted:#6B7280;--faint:#9CA3AF;
  --line:rgba(28,25,23,.075);--line-2:rgba(28,25,23,.045);
  --ok:#10B981;--danger:#EF4444;
  --radius-card:16px;--radius-bubble:18px;--radius-pill:999px;
  --shadow-1:0 1px 2px rgba(20,21,26,.06);
  --shadow-pop:0 18px 40px -24px rgba(20,21,26,.28);
  --top-bg:rgba(250,248,245,.86);
  --composer-bg:rgba(250,248,245,.92);
  --ark-prism-a:#4085FF;--ark-prism-b:#8F52FA;--ark-accent:#1680F3;
  --ark-obsidian:#16171D;--ark-porcelain:#FBF9F6;
  --ark-user-bubble:var(--ark-obsidian);--ark-user-ink:var(--ark-porcelain);
  --ark-on-accent:#FFFFFF;--ark-ring:rgba(59,91,255,.45);
  --ark-glow:rgba(64,133,255,.06);--ark-glow-2:rgba(143,82,250,.03);
  --ark-scrim:rgba(20,21,26,.4);--ark-sheet-shadow:0 -18px 40px -24px rgba(0,0,0,.35);
  --ark-card-shadow:0 1px 2px rgba(20,21,26,.04), 0 10px 28px -18px rgba(20,21,26,.2);
}
@media (prefers-color-scheme:dark){
  :root{
    --bg:#0D0E12;--surface:#161820;--surface-2:#1D2029;
    --ink:#F8F7F4;--ink-2:#C9CCD6;--muted:#9CA3AF;--faint:#6B7280;
    --line:rgba(255,255,255,.09);--line-2:rgba(255,255,255,.05);
    --ok:#10B981;--danger:#F87171;
    --shadow-1:0 1px 2px rgba(0,0,0,.3);
    --shadow-pop:0 18px 40px -24px rgba(0,0,0,.7);
    --top-bg:rgba(13,14,18,.86);
    --composer-bg:rgba(13,14,18,.92);
    --ark-accent:#5B7BFF;--ark-ring:rgba(91,123,255,.5);
    --ark-user-bubble:#2A2E3D;--ark-user-ink:#F8F7F4;
    --ark-scrim:rgba(0,0,0,.6);
    --ark-card-shadow:0 1px 2px rgba(0,0,0,.3), 0 10px 28px -18px rgba(0,0,0,.6);
  }
}
body{
  font-family:"Plus Jakarta Sans","PingFang SC",-apple-system,"system-ui","Segoe UI",sans-serif;
  background:radial-gradient(120% 56% at 50% -16%, var(--ark-glow), var(--ark-glow-2) 42%, transparent 70%), var(--bg);
}
.top{padding:10px 16px}
.mark{width:32px;height:32px;border-radius:9px;background:linear-gradient(135deg,var(--ark-prism-a),var(--ark-prism-b));color:var(--ark-on-accent);font-size:15px;box-shadow:0 6px 16px -8px var(--ark-ring)}
.brand{font-size:19px;font-weight:700;letter-spacing:-.2px}
.brand small{color:var(--faint)}
.status{height:30px;padding:0 10px;border-radius:999px;background:var(--surface-2);border:1px solid var(--line);font-size:11.5px;font-weight:500}
.dot.ok{background:var(--ok);box-shadow:0 0 0 3px color-mix(in srgb, var(--ok) 18%, transparent)}
.dot.bad{background:var(--danger);box-shadow:0 0 0 3px color-mix(in srgb, var(--danger) 18%, transparent)}
.ghost{height:34px;border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--ink);padding:0 12px;font-size:12.5px;font-weight:550;box-shadow:var(--shadow-1)}
.ghost:active{background:var(--surface-2)}
.row.user .body{background:var(--ark-user-bubble);color:var(--ark-user-ink);border-radius:18px;border-bottom-right-radius:6px;box-shadow:var(--shadow-1)}
.ava{border-radius:10px}
pre{border-radius:14px;border:1px solid var(--line)}
.quick{gap:8px;padding:8px 16px 6px}
.chip{height:34px;padding:0 13px;border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--ink-2);font-size:12.5px;box-shadow:var(--shadow-1)}
.chip:active{background:var(--surface-2)}
.composer{background:var(--composer-bg);border-top:1px solid var(--line);backdrop-filter:blur(18px) saturate(150%);-webkit-backdrop-filter:blur(18px) saturate(150%);padding:10px 14px calc(10px + env(safe-area-inset-bottom))}
.composer-row{border-radius:22px;border:1px solid var(--line);background:var(--surface);box-shadow:var(--ark-card-shadow);padding:6px 6px 6px 16px}
.composer-row:focus-within{border-color:var(--ark-ring)}
.send{width:36px;height:36px;border-radius:50%;background:var(--ark-accent);color:var(--ark-on-accent);font-size:16px}
.sheet{background:var(--ark-scrim)}
.sheet-card{border-radius:24px 24px 0 0;border-top:1px solid var(--line);box-shadow:var(--ark-sheet-shadow)}
.srow{border-radius:12px}
.srow:active{background:var(--surface-2)}
.srow.on{background:var(--surface-2);border-color:var(--line)}
.arow,.trow{border-radius:14px;border:1px solid var(--line);background:var(--surface);box-shadow:var(--shadow-1)}
.arow-act button{border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font-weight:550}
.arow-act button.primary{background:var(--ark-accent);border-color:var(--ark-accent);color:var(--ark-on-accent)}
.approve-bar{border-radius:999px;border:1px solid color-mix(in srgb, var(--danger) 28%, transparent);background:var(--surface);box-shadow:var(--shadow-1)}
.approve-bar button{border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--ink)}
.gate{background:radial-gradient(120% 56% at 50% -16%, var(--ark-glow), var(--ark-glow-2) 42%, transparent 70%), var(--bg)}
.gate-card{border-radius:24px;border:1px solid var(--line);box-shadow:var(--shadow-pop)}
.gate-card input{border-radius:12px;border:1px solid var(--line);background:var(--surface-2);color:var(--ink)}
.gate-card input:focus{border-color:var(--ark-ring)}
.gate-card button{border-radius:999px;background:var(--ark-accent);color:var(--ark-on-accent)}
.gate-card .gate-alt{background:var(--surface-2);color:var(--ink);border:1px solid var(--line)}
.viewer{background:var(--bg)}
.viewer-head{background:var(--top-bg);border-bottom:1px solid var(--line)}
.viewer-card{background:var(--surface)}
@media (prefers-reduced-motion: reduce){
  *,*::before,*::after{animation-duration:.001ms !important;transition-duration:.001ms !important}
}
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
      <button class="ghost" id="sessionsBtn" type="button">会话</button>
      <button class="ghost" id="pairOpenBtn" type="button" hidden>配对</button>
      <button class="ghost" id="clearBtn" type="button">清屏</button>
    </div>
  </header>
  <div class="notice" id="notice" hidden></div>
  <main class="thread" id="thread">
    <div class="empty" id="empty">
      <div class="mark">B</div>
      <h1>这台桌面在等你开口</h1>
      <p>你现在走的是公网入口，指令会落到 <strong>${hostName}</strong> 上那同一个 Bit Bot。发一句试试。</p>
    </div>
  </main>
  <div class="approve-bar" id="approveBar" hidden>
    <b id="approveText">0 条操作在等批准</b>
    <button id="approveOpen" type="button">看</button>
  </div>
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

<div class="sheet" id="sheet" hidden>
  <div class="sheet-card">
    <div class="sheet-head">
      <b>桌面上的对话</b>
      <button class="ghost" id="sheetClose" type="button">关闭</button>
    </div>
    <div class="sheet-sec" id="artifactSec" hidden>
      <div class="sheet-sec-h">最近产物</div>
      <div id="artifactList"></div>
    </div>
    <div class="sheet-sec" id="approvalSec" hidden>
      <div class="sheet-sec-h">等你批准</div>
      <div id="approvalList"></div>
    </div>
    <div class="sheet-sec" id="taskSec" hidden>
      <div class="sheet-sec-h">正在跑的团队</div>
      <div id="taskList"></div>
    </div>
    <div class="sheet-body" id="sessionList"></div>
    <div class="sheet-foot">
      <button class="ghost" id="newLocalBtn" type="button">手机本地新对话</button>
      <span class="sheet-hint" id="sheetHint"></span>
    </div>
  </div>
</div>

<div class="viewer" id="viewer" hidden>
  <div class="viewer-card">
    <div class="viewer-head">
      <b id="viewerTitle">产物</b>
      <button class="ghost" id="viewerClose" type="button">关闭</button>
    </div>
    <div class="viewer-body" id="viewerBody"></div>
  </div>
</div>

<div class="gate" id="gate" hidden>
  <div class="gate-card">
    <h2>把这台浏览器接上桌面</h2>
    <p>桌面点「配对」拿到 6 位数字，填进来。密钥只在这台设备里生成，交给桌面的只有公钥——之后这台浏览器是按「设备」发指令，不是靠一条谁都能复制的口令。</p>
    <label for="codeInput">配对码</label>
    <input id="codeInput" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 位数字">
    <button id="pairBtn" type="button">配对这台设备</button>
    <div class="gate-err" id="pairErr"></div>
    <details class="gate-more">
      <summary>桌面还没登记过设备？用口令</summary>
      <label for="tokenInput">访问口令</label>
      <input id="tokenInput" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="粘贴 token">
      <button id="gateBtn" class="gate-alt" type="button">用口令连接</button>
      <div class="gate-note">口令只在「一台设备都没登记」的机器上有效；登记过之后桌面只认设备签名。</div>
    </details>
    <div class="gate-note">配对码 5 分钟内有效、只能换一次；失败最多试 5 次。</div>
  </div>
</div>

<script>
${MESSAGE_VIEW_JS}
</script>
<script>
${CLIENT_JS}
</script>
</body>
</html>`;
}

module.exports = { renderMobileConsole };
