#!/usr/bin/env node
"use strict";

/**
 * prove_mobile_console —— 手机远程指挥页（/m）的质量线
 *
 * 缘起（2026-12-05）：手机端是另一个页面（浏览器打不开 Electron 的 index.html），
 * 之前和桌面不像同一个产品：用户气泡是浅灰、Bot 消息套一圈描边、消息没有头像和
 * 时间；而且 390pt 下页面被横向撑宽，右边一截被裁掉。
 *
 * 判据：
 *   M1 无外链资源（一张自带样式的单页）
 *   M2 口令只从 fragment / localStorage 来，不拼进 URL
 *   M3 没口令不假装已连
 *   M4 横向溢出护栏（撑宽页面是上一次的真 bug）
 *   M5 消息结构与 PC 同款（用户墨色气泡、Bot 头像+名字+时间、正文无边框）
 *   M6 深色 token 与 PC 一致
 *   M7 主机名转义
 *   M8 客户端脚本可解析（脚本已抽成独立文件，不再被模板字符串吞掉反斜杠）
 *   M9 Bot 正文按 Markdown 渲染（标题/列表/引用/表格/代码块/行内代码）
 *   M10 长文清洗不再吞掉代码块（以前 tidy() 会把 ``` 整段删掉）
 *   M11 送不到时错误卡带「重试」，深色下也有配色（别在暗底上留一行深红）
 *   M12 一屏壳：滚动只发生在阅读列里（粘底输入区以前会盖住最后一段）
 *   M13 桌面只收设备签名时，页面如实说、并把输入关掉（不再「已连桌面」然后一发言就 401）
 *   M14 浏览器能按设备配对：本地 ed25519、只交公钥、每回合带签名（真链路见 prove_mobile_console_pairing）
 */
const fs = require("fs");
const path = require("path");
const { renderMobileConsole } = require("../hosts/shared/mobile_console");
const { readUiSource } = require("./lib_ui_source");
const { readMainSource } = require("./lib_main_source");

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log("ok", name); }
  else { fail += 1; console.error("FAIL", name, detail || ""); }
};

const html = renderMobileConsole({ hostName: "X 的 MacBook Air" });
const evil = renderMobileConsole({ hostName: '<img src=x onerror=alert(1)>' });
const clientPath = path.join(__dirname, "..", "hosts", "shared", "mobile_console_client.js");
const client = fs.readFileSync(clientPath, "utf8");

check("M1 单页、无外链资源",
  !/<script[^>]+src=/i.test(html) && !/<link[^>]+rel=["']?stylesheet/i.test(html) && !/@import/i.test(html));

check("M2 口令只从 fragment/localStorage 来",
  /location\.hash/.test(html) && /localStorage\.getItem\(TOKEN_KEY\)/.test(html) &&
  /history\.replaceState/.test(html) && !/[?&]t=/.test(html));

check("M3 没凭证不假装已连",
  /id="gate" hidden/.test(html) &&
  /if \(!paired\(\) && !token\)\{ gate\.hidden = false; return; \}/.test(client) &&
  /setStatus\(false, '未连接'\)/.test(client));

check("M4 横向溢出护栏",
  /overflow-x:hidden/.test(html) && /\.quick\{[\s\S]{0,200}min-width:0/.test(html) &&
  /textarea\{[\s\S]{0,160}min-width:0/.test(html));

check("M5 消息结构与 PC 同款",
  /\.row\.user\{justify-content:flex-end\}/.test(html) &&
  /\.row\.user \.body\{[\s\S]{0,120}background:var\(--ink\)/.test(html) &&
  /\.ava\{/.test(html) && /\.speaker \.nm\{/.test(html) && /\.speaker \.tm\{/.test(html) &&
  /\.row\.bot\{align-items:flex-start\}/.test(html));

const botBody = (html.match(/\.body\{[^}]*\}/) || [""])[0];
check("M5b Bot 正文不套气泡边框", !/border:/.test(botBody) && !/background:/.test(botBody), botBody);

check("M6 深色 token 与 BotArk Sand 一致",
  /prefers-color-scheme:dark/.test(html) && /--bg:#0e0e0e/.test(html) &&
  /--surface:#1f1f1f/.test(html) && /--ink:#f5f5f5/.test(html));

check("M7 主机名转义", !/<img src=x/.test(evil) && /&lt;img/.test(evil));

let clientParses = true;
try { new Function(client); } catch (e) { clientParses = false; }

check("M8 客户端脚本可解析且原样进页面",
  clientParses &&
  /renderRich/.test(client) &&
  // 客户端不再自带解析：正则都搬进共享渲染器，模板里先内联它、再放客户端
  html.indexOf(client.trim()) >= 0 &&
  html.indexOf("BitBotMessageView") >= 0 &&
  html.indexOf("BitBotMessageView") < html.indexOf(client.trim()));

check("M9 Bot 正文按 Markdown 渲染（走共享渲染器）",
  /\.md-h1\{/.test(html) && /\.md-q\{/.test(html) && /\.md-table\{/.test(html) &&
  /pre\{/.test(html) && /\.md-list\{/.test(html) &&
  /BitBotMessageView/.test(client) && /renderRich\(body, m\.text/.test(client));

let tidyKeepsCode = false;
try {
  const src = client.slice(client.indexOf("function normalize"), client.indexOf("async function send(text, opts)"));
  const tidy = new Function(src + "; return tidy;")();
  tidyKeepsCode = tidy("先跑：\n\n```bash\nls\n```\n\n贴回来。").indexOf("```bash") >= 0;
} catch (e) { tidyKeepsCode = false; }
check("M10 长文清洗不吞代码块", tidyKeepsCode);

check("M11 错误卡可重试、深色有配色",
  /\.msg\.err \.retry\{/.test(html) &&
  /prefers-color-scheme:dark[\s\S]{0,600}--danger-ink:#ff6463/.test(html) &&
  /\.msg\.err\{[^}]*color:var\(--danger-ink\)/.test(html) &&
  /retry: cmd/.test(client) && /send\(m\.retry, \{ retry: m \}\)/.test(client));

check("M12 一屏壳、滚动只在阅读列",
  /\.app\{[\s\S]{0,200}height:100dvh/.test(html) &&
  /\.thread\{[\s\S]{0,260}overflow-y:auto/.test(html) &&
  !/\.composer\{[\s\S]{0,60}position:sticky/.test(html) &&
  /threadEl\.scrollTop = threadEl\.scrollHeight/.test(client));

const serverSrc = fs.readFileSync(path.join(__dirname, "..", "hosts", "shared", "cn_inbound_server.js"), "utf8");
check("M13 设备凭证模式下不装已连",
  /id="notice"/.test(html) && /\.notice\{/.test(html) &&
  /function applyAuthMode\(needsDevice\)/.test(client) &&
  /requires_device_credential/.test(client) &&
  /if \(deviceOnly\) return;/.test(client) &&
  /requires_device_credential: deviceCount > 0/.test(serverSrc));

check("M14 浏览器按设备配对、签名发回合",
  /function ensureKey\(\)/.test(client) &&
  /x-bitbot-signature/.test(client) &&
  /\/v1\/pair\/redeem/.test(client) &&
  /device_public_key/.test(client) &&
  /machine_kind: 'mobile'/.test(client) &&
  /omit_turn_token: true/.test(client) &&
  /indexedDB\.open/.test(client) &&
  /machineKind !== "mobile"/.test(serverSrc));

/* M15 桌面弹窗给得出「浏览器远程页」地址：只改 /m 而不给入口，等于手机端没有门。
   地址必须同源于 pairing.state（console_url），不能在页面里手拼 127.0.0.1。 */
/* 第 151/154 轮起界面主脚本搬到 app_main.js + features/，主进程 handler 拆到 ipc/*.js
   ⇒ 按「界面源合并文本 / 主进程合并文本」断言（第 161 轮跟锚点，不读单个文件）。 */
const deskHtml = readUiSource(path.join(__dirname, ".."));
const deskMain = readMainSource(path.join(__dirname, ".."));
check("M15 桌面弹窗给出浏览器远程页地址",
  /console_url:\s*\(publicBase \|\| base\)/.test(deskMain) &&
  /id="mc-console-copy"/.test(deskHtml) &&
  /st\.console_url/.test(deskHtml) &&
  /mcConsoleLabel/.test(deskHtml));

/* M16 手机看得到桌面上那条对话：读 /v1/workspace、/v1/session 都走设备签名，
   发回合时用选中的桌面会话 id（而不是又开一条 remote-web-* 孤岛）。 */
check("M16 手机接上桌面会话（读历史 + 发回原会话）",
  /\/v1\/workspace/.test(client) &&
  /\/v1\/session\?id=/.test(client) &&
  /signedFetch/.test(client) &&
  /session_id: currentSessionId \|\| sessionId\(\)/.test(client) &&
  /id="sessionsBtn"/.test(html) &&
  /id="sessionList"/.test(html));

/* M20 产物：桌面说「已写到 …」在手机上是死句。页面要能列最近的成稿、
   点开整屏读正文（按 artifact_id，不传路径）。 */
check("M20 手机能列产物并打开正文",
  /\/v1\/artifacts/.test(client) &&
  /\/v1\/artifact\?id=/.test(client) &&
  /id="artifactSec"/.test(html) &&
  /id="artifactList"/.test(html) &&
  /id="viewer"/.test(html) &&
  /id="viewerBody"/.test(html));

/* M17 待批准不是装饰：手机回合是 limited 信任，出网/改状态会停在桌面审批队里。
   页面要能说清「几条、是什么」，并且真的能批（GET 清单 + POST decide）。 */
check("M17 手机能看见并批掉桌面待批准",
  /\/v1\/approvals/.test(client) &&
  /decision: decision/.test(client) &&
  /id="approveBar"/.test(html) &&
  /id="approvalSec"/.test(html) &&
  /id="approveOpen"/.test(html));

/* M21 群发言：以前 /m 的群是只读的（「去桌面指挥台」）。现在手机打开一个群
   就能接着说，走的是桌面同一个 /v1/room/send（202 接下），回话靠回读转录。 */
check("M21 手机能在群里接着说（走 /v1/room/send，回话回读转录）",
  /\/v1\/room\/send/.test(client) &&
  /room_id: currentRoomId, text: cmd/.test(client) &&
  /pollRoom\(/.test(client) &&
  /rememberRoom\(/.test(client) &&
  !/这里先只看转录/.test(client));

/* M23 任务面：服务端早就有 /v1/tasks 与四条指令路由，手机一条都没接 ——
   跑飞的团队只能在桌面上停。现在抽屉里能看见「正在跑的团队」，
   并且真的能刹停 / 插话（路径段 encodeURIComponent）。 */
check("M23 手机能看见并刹停/插话正在跑的任务",
  /\/v1\/tasks'/.test(client) &&
  /\/cancel'/.test(client) &&
  /\/steer'/.test(client) &&
  /encodeURIComponent\(t\.task_sig\)/.test(client) &&
  /id="taskSec"/.test(html) &&
  /id="taskList"/.test(html) &&
  /开始|正在跑的团队/.test(html));

/* M24 改向 / 换人：服务端四条路由里剩下两条。改向必须说清「真的重跑」，
   换人必须先认人（from 按 id），不能在同名两个人里替用户猜。 */
check("M24 手机能改向、能换人（并且认人按 id）",
  /\/replan'/.test(client) &&
  /\/swap'/.test(client) &&
  /restarted/.test(client) &&
  /member_refs/.test(client) &&
  /function paintTaskPick\(/.test(client) &&
  /member_ids/.test(client) &&
  /from_bot: fromId/.test(client) &&
  /to_bot: toId/.test(client));

console.log("prove_mobile_console: PASS=" + pass + " FAIL=" + fail);
process.exit(fail ? 1 : 0);
