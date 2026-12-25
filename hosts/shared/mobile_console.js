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
<meta name="theme-color" content="#f5f5f5" media="(prefers-color-scheme:light)">
<meta name="theme-color" content="#0e0e0e" media="(prefers-color-scheme:dark)">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="robots" content="noindex,nofollow">
<title>Bit Bot · 手机端</title>
<style>
/* BotArk Sand · 手机端远程控制（2026-12）：三层底色 / 单强调色 / hairline / 胶囊 */
:root{
  --font:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue","Segoe UI",Roboto,"Noto Sans SC",sans-serif;
  --mono:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;
  --bg:#f5f5f5; --surface:#ffffff; --surface-2:#ffffff;
  --ink:#1c1c1c; --ink-2:rgb(28 28 28 / .68); --muted:rgb(28 28 28 / .52); --faint:rgb(28 28 28 / .34);
  --line:rgb(28 28 28 / .08); --line-2:rgb(28 28 28 / .06); --line-strong:rgb(28 28 28 / .14);
  --fill:rgb(28 28 28 / .06); --fill-2:rgb(28 28 28 / .09); --sunken:rgb(28 28 28 / .04);
  --ok:#14c16f; --ok-ink:#17784f; --warn:#f59312; --warn-ink:#95620a; --danger:#e72e3b; --danger-ink:#c32f37;
  --accent:#1680f3; --accent-hover:#126fd4; --accent-ink:#ffffff; --accent-soft:rgb(24 132 252 / .12);
  --on-danger:#ffffff; --overlay:rgb(0 0 0 / .32);
  --radius-card:16px; --radius-bubble:16px; --radius-pill:999px; --radius-input:10px;
  --shadow-1:0 1px 2px rgb(0 0 0 / .04);
  --shadow-float:0 2px 8px -1px rgb(0 0 0 / .06),0 1px 2px rgb(0 0 0 / .04);
  --shadow-pop:0 24px 80px rgb(0 0 0 / .24);
  --top-bg:rgb(245 245 245 / .88); --composer-bg:rgb(245 245 245 / .90);
  --ease-shape:cubic-bezier(.34,1.56,.64,1); --ease-tap:cubic-bezier(.2,.9,.3,1);
}
@media (prefers-color-scheme:dark){
  :root{
    --bg:#0e0e0e; --surface:#1f1f1f; --surface-2:#161616;
    --ink:#f5f5f5; --ink-2:rgb(245 245 245 / .68); --muted:rgb(245 245 245 / .50); --faint:rgb(245 245 245 / .32);
    --line:rgb(245 245 245 / .08); --line-2:rgb(245 245 245 / .06); --line-strong:rgb(245 245 245 / .14);
    --fill:rgb(245 245 245 / .06); --fill-2:rgb(245 245 245 / .10); --sunken:rgb(245 245 245 / .05);
    --ok-ink:#29cb78; --warn-ink:#fb9500; --danger-ink:#ff6463;
    --accent:#4d9bff; --accent-hover:#1e86fc; --accent-ink:#08101d; --accent-soft:rgb(24 132 252 / .22);
    --shadow-1:0 1px 2px rgb(0 0 0 / .30);
    --shadow-float:0 2px 10px -1px rgb(0 0 0 / .45),0 1px 2px rgb(0 0 0 / .30);
    --shadow-pop:0 24px 80px rgb(0 0 0 / .55);
    --top-bg:rgb(14 14 14 / .86); --composer-bg:rgb(14 14 14 / .90);
    color-scheme:dark;
  }
  .msg.err{color:#ff6463}
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{height:100%;margin:0;padding:0}
body{
  background:var(--bg);color:var(--ink);overflow:hidden;
  font:14px/1.6 var(--font);-webkit-font-smoothing:antialiased;overscroll-behavior-y:none;
}
button,input,textarea{font:inherit;color:inherit}
button{cursor:pointer}
[hidden]{display:none!important}
button:focus-visible,input:focus-visible,textarea:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.app{height:100dvh;min-height:0;max-width:620px;margin:0 auto;display:flex;flex-direction:column;background:var(--bg);position:relative;overflow:hidden}
.top{flex:none;padding:calc(env(safe-area-inset-top,0px) + 8px) 12px 8px;background:var(--top-bg);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border-bottom:1px solid var(--line);z-index:3}
.top-row{display:flex;align-items:center;gap:8px;min-height:36px}
.brand-wrap{display:flex;align-items:center;gap:9px;min-width:0}
.mark{flex:none;width:30px;height:30px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;background:var(--accent);color:var(--accent-ink);font-size:15px;font-weight:700;letter-spacing:-.02em}
.brand{display:flex;flex-direction:column;min-width:0;font-size:15px;font-weight:600;line-height:18px;letter-spacing:-.01em;white-space:nowrap}
.brand small{display:block;max-width:112px;overflow:hidden;text-overflow:ellipsis;font-size:10.5px;font-weight:400;line-height:14px;color:var(--muted)}
.spacer{flex:1;min-width:0}
.status{flex:none;display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:var(--radius-pill);background:var(--fill);font-size:11px;font-weight:500;color:var(--muted);white-space:nowrap}
.status .dot{width:6px;height:6px;border-radius:50%;background:var(--muted)}
.dot.ok{background:var(--ok)}
.dot.bad{background:var(--danger)}
.ghost{flex:none;height:34px;min-width:34px;padding:0 11px;border:0;border-radius:var(--radius-pill);background:var(--fill);color:var(--ink);font-size:12px;font-weight:500;display:inline-flex;align-items:center;justify-content:center;gap:5px;transition:background .12s,transform .16s var(--ease-tap)}
.ghost:hover{background:var(--fill-2)}
.ghost:active{transform:scale(.94)}
.ghost.icon{width:34px;padding:0}
.ghost svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.notice{flex:none;margin:10px 12px 0;padding:10px 12px;border-radius:12px;background:color-mix(in srgb,var(--warn) 11%,transparent);color:var(--warn-ink);font-size:12px;line-height:1.55}
.notice b{display:block;font-weight:600;margin-bottom:2px}
.thread{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:16px 14px 10px;display:flex;flex-direction:column;gap:16px;-webkit-overflow-scrolling:touch}
.empty{margin:auto;max-width:300px;padding:20px 12px;text-align:center;color:var(--muted);font-size:12.5px;line-height:1.7}
.empty .mark{width:48px;height:48px;border-radius:14px;font-size:23px;margin:0 auto 12px;display:flex}
.empty h1{margin:0 0 6px;font-size:20px;line-height:27px;font-weight:600;letter-spacing:-.01em;color:var(--ink)}
.empty p{margin:0}
.row{display:flex;gap:9px;max-width:100%}
.row.bot{align-items:flex-start}
.row.user{justify-content:flex-end}
.ava{flex:none;width:28px;height:28px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--c,var(--accent)) 16%,transparent);color:var(--c,var(--accent));font-size:12px;font-weight:600;margin-top:1px}
.col{min-width:0;max-width:calc(100% - 38px);display:flex;flex-direction:column;gap:4px}
.row.user .col{align-items:flex-end;max-width:88%}
.speaker{display:flex;align-items:baseline;gap:6px;padding:0 2px}
.speaker .nm{font-size:12px;font-weight:600;color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:200px}
.speaker .tm{font-size:10.5px;color:var(--faint);font-variant-numeric:tabular-nums}
.body{min-width:0;font-size:14px;line-height:1.68;word-break:break-word;overflow-wrap:anywhere}
.body p{margin:0 0 8px}
.body p:last-child{margin-bottom:0}
.body strong{font-weight:600}
.body a{color:var(--accent);text-decoration:none;border-bottom:1px solid color-mix(in srgb,var(--accent) 35%,transparent)}
.row.user .body{max-width:100%;padding:10px 13px;border-radius:18px;border-top-right-radius:6px;background:var(--ink);color:var(--bg);white-space:pre-wrap}
.row.bot .body{color:var(--ink)}
.body code{font-family:var(--mono);font-size:12px;padding:1px 5px;border-radius:6px;background:var(--fill)}
pre{position:relative;margin:8px 0;padding:12px;border-radius:12px;border:1px solid var(--line);background:var(--sunken);overflow:auto;font:12px/1.6 var(--mono);white-space:pre;-webkit-overflow-scrolling:touch;max-width:100%}
pre code{padding:0;background:transparent;font-size:12px}
.md-p{margin:0 0 8px}
.md-h{margin:12px 0 6px;font-weight:600;line-height:1.4}
.md-h1{font-size:17px}
.md-h2{font-size:15.5px}
.md-h3{font-size:14.5px}
.md-h4,.md-h5,.md-h6{font-size:14px}
.md-list{margin:6px 0 8px;padding-left:20px}
.md-list li{margin:2px 0}
.md-q{margin:8px 0;padding:4px 0 4px 11px;border-left:3px solid var(--line-strong);color:var(--ink-2)}
.md-hr{border:0;border-top:1px solid var(--line);margin:12px 0}
.md-tablewrap{overflow-x:auto;margin:8px 0;border:1px solid var(--line);border-radius:12px;-webkit-overflow-scrolling:touch}
.md-table{width:100%;border-collapse:collapse;font-size:12.5px}
.md-table th,.md-table td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
.md-table tr:last-child td{border-bottom:0}
.md-table th{font-weight:600;color:var(--ink-2);background:var(--sunken)}
.md-codewrap{position:relative}
.typing{display:flex;align-items:center;gap:4px;height:32px;padding:0 4px}
.typing i{width:5px;height:5px;border-radius:50%;background:var(--muted);animation:blink 1.2s infinite}
.typing i:nth-child(2){animation-delay:.15s}
.typing i:nth-child(3){animation-delay:.3s}
@keyframes blink{0%,60%,100%{opacity:.25;transform:translateY(0)}30%{opacity:1;transform:translateY(-2px)}}
.msg.err{max-width:92%;padding:10px 12px;border-radius:14px;border:1px solid color-mix(in srgb,var(--danger) 28%,transparent);background:color-mix(in srgb,var(--danger) 8%,var(--surface));color:var(--danger-ink);font-size:12.5px;line-height:1.6}
.msg.err .who{display:block;font-size:11px;font-weight:600;margin-bottom:2px}
.msg.err .retry{display:inline-flex;align-items:center;height:30px;margin-top:8px;padding:0 12px;border:0;border-radius:var(--radius-pill);background:var(--danger);color:var(--on-danger);font-size:12px;font-weight:600}
.approve-bar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 12px 8px;padding:8px 10px 8px 14px;border-radius:var(--radius-pill);border:1px solid color-mix(in srgb,var(--warn) 28%,transparent);background:var(--surface);box-shadow:var(--shadow-float);font-size:12px;color:var(--ink)}
.approve-bar b{font-weight:500}
.approve-bar button{height:28px;padding:0 12px;border:0;border-radius:var(--radius-pill);background:var(--ink);color:var(--bg);font-size:12px;font-weight:600}
.quick{display:flex;gap:8px;padding:2px 14px 8px;overflow-x:auto;overflow-y:hidden;min-width:0;flex:none;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.quick::-webkit-scrollbar{display:none}
.chip{flex:none;height:32px;padding:0 12px;border:1px solid var(--line);border-radius:var(--radius-pill);background:var(--surface);color:var(--ink-2);font-size:12px;font-weight:500;white-space:nowrap;box-shadow:var(--shadow-1);transition:background .12s,transform .16s var(--ease-tap)}
.chip:hover{background:var(--fill)}
.chip:active{transform:scale(.96)}
.composer{flex:none;padding:6px 12px calc(8px + env(safe-area-inset-bottom,0px));background:var(--composer-bg);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);border-top:1px solid var(--line)}
.composer-row{display:flex;align-items:flex-end;gap:8px;padding:6px 6px 6px 14px;border-radius:24px;border:1px solid var(--line-strong);background:var(--surface);box-shadow:var(--shadow-float);transition:border-color .12s,box-shadow .12s}
.composer-row:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft),var(--shadow-float)}
textarea{flex:1;min-width:0;min-height:24px;max-height:120px;padding:6px 0;border:0;outline:0;resize:none;background:transparent;color:var(--ink);font-size:14px;line-height:22px}
textarea::placeholder{color:var(--faint)}
.send{flex:none;width:36px;height:36px;border:0;border-radius:50%;background:var(--accent);color:var(--accent-ink);font-size:16px;font-weight:600;display:inline-flex;align-items:center;justify-content:center;transition:background .12s,transform .16s var(--ease-tap),opacity .12s}
.send:hover{background:var(--accent-hover)}
.send:active{transform:scale(.9)}
.send:disabled{opacity:.35;transform:none}
.foot{margin-top:6px;text-align:center;font-size:10.5px;line-height:1.4;color:var(--faint)}
.sheet{position:fixed;inset:0;z-index:20;display:flex;align-items:flex-end;justify-content:center;padding:0;background:var(--overlay)}
.sheet[hidden]{display:none}
.sheet-card{width:100%;max-width:620px;max-height:88dvh;overflow-y:auto;background:var(--surface);border:1px solid var(--line-strong);border-bottom:0;border-radius:20px 20px 0 0;box-shadow:var(--shadow-pop);padding:8px 14px calc(16px + env(safe-area-inset-bottom,0px));animation:sheetin .32s var(--ease-shape)}
@keyframes sheetin{from{transform:translateY(22px);opacity:.4}to{transform:translateY(0);opacity:1}}
.sheet-head{position:sticky;top:-8px;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0 12px;background:var(--surface);border-bottom:1px solid var(--line);margin-bottom:12px}
.sheet-head b{font-size:15px;font-weight:600;letter-spacing:-.01em}
.sheet-sec{margin-bottom:14px}
.sheet-sec-h{margin:0 2px 8px;font-size:11.5px;font-weight:500;color:var(--muted)}
.sheet-body{display:flex;flex-direction:column;gap:8px}
.sheet-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}
.sheet-hint{font-size:11.5px;line-height:1.55;color:var(--muted)}
.sheet-empty{padding:18px 12px;text-align:center;font-size:12.5px;color:var(--muted)}
.srow{padding:12px 13px;border-radius:14px;border:1px solid var(--line);background:var(--surface);box-shadow:var(--shadow-1);transition:background .12s,transform .16s var(--ease-tap)}
.srow:active{transform:scale(.985);background:var(--sunken)}
.srow.on{border-color:color-mix(in srgb,var(--accent) 35%,transparent);background:var(--accent-soft)}
.sname{font-size:13.5px;font-weight:600;line-height:19px;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ssub{margin-top:3px;font-size:12px;line-height:1.5;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.smeta{margin-top:4px;font-size:11px;color:var(--faint);font-variant-numeric:tabular-nums}
.arow,.trow{padding:12px 13px;border-radius:14px;border:1px solid var(--line);background:var(--surface);box-shadow:var(--shadow-1)}
.arow+.arow,.trow+.trow{margin-top:8px}
.arow-kind{font-size:11.5px;font-weight:600;color:var(--warn-ink)}
.arow-cmd{margin-top:4px;font-family:var(--mono);font-size:11.5px;line-height:1.55;color:var(--ink-2);word-break:break-all;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.arow-detail{margin-top:4px;font-size:12px;line-height:1.55;color:var(--ink-2)}
.arow-steps{margin-top:6px;font-size:11px;line-height:1.55;color:var(--muted);word-break:break-word}
.arow-act{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.arow-act button{height:32px;padding:0 13px;border:0;border-radius:var(--radius-pill);background:var(--fill);color:var(--ink);font-size:12px;font-weight:500;transition:background .12s,transform .16s var(--ease-tap)}
.arow-act button:active{transform:scale(.95)}
.arow-act button.primary{background:var(--accent);color:var(--accent-ink);font-weight:600}
.arow-act button.danger{background:color-mix(in srgb,var(--danger) 10%,transparent);color:var(--danger-ink)}
.trow-title{font-size:13px;font-weight:600;line-height:1.45;color:var(--ink)}
.trow-meta{margin-top:3px;font-size:11.5px;color:var(--muted)}
.viewer{position:fixed;inset:0;z-index:30;background:var(--bg);display:flex;justify-content:center}
.viewer[hidden]{display:none}
.viewer-card{width:100%;max-width:620px;height:100dvh;display:flex;flex-direction:column;background:var(--bg)}
.viewer-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:calc(env(safe-area-inset-top,0px) + 10px) 14px 10px;background:var(--top-bg);backdrop-filter:blur(18px);border-bottom:1px solid var(--line)}
.viewer-head b{font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.viewer-body{flex:1;min-height:0;overflow-y:auto;padding:16px 14px calc(24px + env(safe-area-inset-bottom,0px));font-size:14px;line-height:1.7}
.viewer-body .sheet-hint{margin-top:10px}
.gate{position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:22px 16px calc(22px + env(safe-area-inset-bottom,0px));background:var(--bg);overflow-y:auto}
.gate[hidden]{display:none}
.gate-card{width:100%;max-width:380px;padding:20px 16px;border-radius:var(--radius-card);border:1px solid var(--line);background:var(--surface);box-shadow:var(--shadow-float)}
.gate-card::before{content:"B";display:flex;align-items:center;justify-content:center;width:48px;height:48px;margin-bottom:14px;border-radius:14px;background:var(--accent);color:var(--accent-ink);font-size:23px;font-weight:700}
.gate-card h2{margin:0 0 6px;font-size:20px;line-height:27px;font-weight:600;letter-spacing:-.01em}
.gate-card p{margin:0 0 14px;font-size:12px;line-height:1.65;color:var(--muted)}
.gate-card label{display:block;margin:10px 0 5px;font-size:11.5px;color:var(--secondary);color:var(--ink-2)}
.gate-card input{display:block;width:100%;height:42px;padding:0 12px;border-radius:var(--radius-input);border:1px solid var(--line-strong);background:var(--surface);color:var(--ink);font-size:14px;outline:0;transition:border-color .12s,box-shadow .12s}
.gate-card input:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.gate-card button{width:100%;height:42px;margin-top:12px;border:0;border-radius:var(--radius-pill);background:var(--accent);color:var(--accent-ink);font-size:13.5px;font-weight:600;transition:background .12s,transform .16s var(--ease-tap)}
.gate-card button:active{transform:scale(.97)}
.gate-card .gate-alt{margin-top:10px;background:var(--fill);color:var(--ink)}
.gate-err{margin-top:10px;padding:8px 10px;border-radius:10px;background:color-mix(in srgb,var(--danger) 9%,transparent);color:var(--danger-ink);font-size:12px;line-height:1.5}
.gate-err:empty{display:none}
.gate-more{margin-top:12px;padding-top:10px;border-top:1px solid var(--line)}
.gate-more summary{font-size:12px;color:var(--muted);cursor:pointer;user-select:none}
.gate-note{margin-top:10px;font-size:11px;line-height:1.6;color:var(--faint)}
details[open] summary{margin-bottom:2px}
@media (max-width:360px){.brand small{display:none}.status{padding:0 7px}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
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
      <button class="ghost icon" id="sessionsBtn" type="button" aria-label="会话" title="会话"><svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-8 8H8l-4 3v-5.5A8 8 0 1 1 21 12z"/></svg><span class="sr">会话</span></button>
      <button class="ghost icon" id="pairOpenBtn" type="button" hidden aria-label="配对" title="配对"><svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.5-2.9 8-7 10-4.1-2-7-5.5-7-10V6z"/><path d="M9.5 12l1.8 1.8 3.5-3.6"/></svg><span class="sr">配对</span></button>
      <button class="ghost icon" id="clearBtn" type="button" aria-label="清屏" title="清屏"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/></svg><span class="sr">清屏</span></button>
    </div>
  </header>
  <div class="notice" id="notice" hidden></div>
  <main class="thread" id="thread">
    <div class="empty" id="empty">
      <div class="mark">B</div>
      <h1>这台桌面在等你开口</h1>
      <p>你走的是公网入口，指令会落到 <strong>${hostName}</strong> 上那同一个 Bit Bot。发一句试试。</p>
    </div>
  </main>
  <div class="approve-bar" id="loopBar" hidden>
    <b id="loopText">0 条流程等你决定</b>
    <button id="loopOpen" type="button">去处理</button>
  </div>
  <div class="approve-bar" id="approveBar" hidden>
    <b id="approveText">0 条操作在等批准</b>
    <button id="approveOpen" type="button">去处理</button>
  </div>
  <div class="quick" id="quick">
    <button class="chip" type="button" data-cmd="ListMachines">看设备</button>
    <button class="chip" type="button" data-cmd="device tools">设备工具</button>
    <button class="chip" type="button" data-cmd="列出当前任务">当前任务</button>
    <button class="chip" type="button" data-cmd="今天这台机器上有什么在跑？">运行概况</button>
  </div>
  <div class="composer">
    <div class="composer-row">
      <textarea id="input" rows="1" placeholder="指挥这台桌面…" enterkeyhint="send" aria-label="输入消息"></textarea>
      <button class="send" id="sendBtn" type="button" aria-label="发送" title="发送">↑</button>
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
    <div class="sheet-sec" id="loopSec" hidden>
      <div class="sheet-sec-h">流程等你决定（桌面上停着的 LOOP）</div>
      <div id="loopList"></div>
    </div>
    <div class="sheet-hint" id="loopHint" hidden style="margin:-6px 2px 12px"></div>
    <div class="sheet-sec" id="approvalSec" hidden>
      <div class="sheet-sec-h">等你批准</div>
      <div id="approvalList"></div>
    </div>
    <div class="sheet-sec" id="taskSec" hidden>
      <div class="sheet-sec-h">正在跑的团队</div>
      <div id="taskList"></div>
    </div>
    <div class="sheet-sec">
      <div class="sheet-sec-h">会话与群</div>
      <div class="sheet-body" id="sessionList"></div>
    </div>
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
    <h2>把这台手机接上桌面</h2>
    <p>在电脑端点「移动端远程控制」生成 6 位配对码，填进来。密钥只在这台手机生成，桌面只收公钥——之后这台设备按设备签名发指令。</p>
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
