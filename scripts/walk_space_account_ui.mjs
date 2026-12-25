// walk_space_account_ui.mjs — 第 240 轮真机走查：设置 → 数据仓库「账号与成员」卡三态（未连接 / owner / 成员）+ 退出账号。
//
// 走用户真实路径：头像 → 账户弹层「设置」→「数据仓库」页签；不手改 DOM 样式。
// 隔离：临时 user-data-dir + 隔离 repo 根（gateIsolatedDataRoot）→ 不碰用户 data/ 与真实安装目录。
// 三态：
//   01 未连接：全新隔离根，无 space-sync/ → 登录/加入码分段表单 + 侧栏「仅本机模式」
//   02 owner：隔离根 space-sync/ 预置 owner 控制面状态 + 本机 control-token.plain（令牌来自 ~/.bitbot/space-owner.json，不打印）
//            → 真实公网 https://api.ai-bot.cc/v1/space/status 拉成员 → 成员列表（自己带「你」）+ 邀请/绑定仓库/退出账号
//   03 退出账号：点 #space-acct-logout → 回到登录表单 + 提示，state.json 不再有 control（数据面字段保留），control-token 已清
//   04 成员：隔离根预置 member 状态，BITBOT_CONTROL_URL 指向本机桩控制面 → 「成员」徽章 + 成员说明 + 成员列表（自己标「你」）+ 无邀请按钮
// 用法：node scripts/walk_space_account_ui.mjs
import path from "path";
import fs from "fs";
import http from "http";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { resolveElectronBinary } from "./electron_bin.mjs";
import { electronLaunchEnv, electronUserDataDir, gateAppEnv, gateIsolatedDataRoot } from "./electron_env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..");
const DESKTOP = path.join(REPO, "hosts/desktop");
const OUT_DIR = path.join(REPO, "artifacts", "space-account-walk");
fs.mkdirSync(OUT_DIR, { recursive: true });

const require = createRequire(path.join(DESKTOP, "package.json"));
const { _electron } = require("playwright-core");

const problems = [];
const note = (s) => console.log("  · " + s);
const must = (cond, msg) => { if (cond) note("PASS " + msg); else { problems.push(msg); console.log("  ✗ " + msg); } };

function seedSpaceSync(root, state, token) {
  const dir = path.join(root, "space-sync");
  fs.mkdirSync(dir, { recursive: true });
  if (state) fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state, null, 2));
  if (token) {
    fs.writeFileSync(path.join(dir, "control-token.plain"), token, { mode: 0o600 });
    try { fs.chmodSync(path.join(dir, "control-token.plain"), 0o600); } catch {}
  }
}

/* 真实用户路径：侧栏底栏 ⚙「设置与账号」(#ark-sb-settings) → 设置面板 →「数据仓库」页签。 */
async function openSpaceTab(win) {
  await win.waitForSelector("#ark-sb-settings", { state: "visible", timeout: 30000 });
  await win.click("#ark-sb-settings");
  await win.waitForFunction(() => {
    const p = document.getElementById("settings-panel");
    return !!p && getComputedStyle(p).display !== "none";
  }, { timeout: 30000 });
  await win.waitForSelector('#settings-tabs .settings-tab-btn[data-stab="space"]', { state: "visible", timeout: 20000 });
  await win.click('#settings-tabs .settings-tab-btn[data-stab="space"]');
  await win.waitForSelector("#st-space", { state: "visible", timeout: 15000 });
  await win.waitForTimeout(500);
}

/* 另一条真实入口：点侧栏底栏的状态条 #space-sync-strip → 应直接打开设置并落到「数据仓库」页签。 */
async function openSpaceViaStrip(win) {
  await win.waitForFunction(() => {
    const b = document.getElementById("space-sync-strip");
    if (!b) return false;
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.height > 20;
  }, { timeout: 30000 });
  await win.click("#space-sync-strip");
  await win.waitForFunction(() => {
    const p = document.getElementById("settings-panel");
    const s = document.getElementById("st-space");
    return !!p && getComputedStyle(p).display !== "none" && !!s && getComputedStyle(s).display !== "none";
  }, { timeout: 20000 }).catch(() => {});
  await win.waitForTimeout(500);
}

async function stripBox(win) {
  return win.evaluate(() => {
    const b = document.getElementById("space-sync-strip");
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const cs = getComputedStyle(b);
    return {
      parent: b.parentElement ? b.parentElement.id : null,
      w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y),
      display: cs.display, text: (document.getElementById("space-sync-strip-tx")?.textContent || "").trim(),
      state: b.getAttribute("data-state"),
      prevSib: b.previousElementSibling ? b.previousElementSibling.id : null,
      nextSib: b.nextElementSibling ? b.nextElementSibling.id : null,
    };
  });
}

async function grab(win, tag) {
  const facts = await win.evaluate(() => {
    const pane = document.getElementById("st-space");
    const q = (s) => !!document.querySelector(s);
    const t = (s) => (document.querySelector(s)?.textContent || "").trim();
    const strip = document.getElementById("space-sync-strip");
    const members = [...document.querySelectorAll(".space-sync-member")].map((n) => ({
      role: n.getAttribute("data-role"),
      text: (n.textContent || "").replace(/\s+/g, " ").trim(),
      you: !!n.querySelector(".space-sync-you"),
    }));
    const overflowX = [];
    pane?.querySelectorAll("*").forEach((el) => {
      const r = el.getBoundingClientRect();
      const pr = el.parentElement ? el.parentElement.getBoundingClientRect() : null;
      if (pr && r.width > 0 && r.right > pr.right + 1.5) overflowX.push(el.id || el.className || el.tagName);
    });
    return {
      paneVisible: !!pane && getComputedStyle(pane).display !== "none",
      stripText: document.getElementById("space-sync-strip-tx")?.textContent || "",
      stripState: strip ? strip.getAttribute("data-state") : null,
      modeLogin: q("#space-acct-mode-login"),
      modeJoin: q("#space-acct-mode-join"),
      submit: t("#space-acct-submit"),
      hasCode: q("#space-acct-code"),
      hasName: q("#space-acct-name"),
      hasPass: q("#space-acct-pass"),
      passType: document.getElementById("space-acct-pass")?.type || "",
      members,
      inviteBtn: q("#space-invite-btn"),
      bindBtn: q("#space-bind-repo-btn"),
      logoutBtn: q("#space-acct-logout"),
      msg: t(".space-sync-msg"),
      cardText: (pane?.textContent || "").replace(/\s+/g, " ").slice(0, 6000),
      overflowX: overflowX.slice(0, 5),
    };
  });
  fs.writeFileSync(path.join(OUT_DIR, tag + ".json"), JSON.stringify(facts, null, 2));
  await win.screenshot({ path: path.join(OUT_DIR, tag + ".png") });
  const pane = win.locator("#st-space");
  if (await pane.count()) await pane.screenshot({ path: path.join(OUT_DIR, tag + "-pane.png") });
  return facts;
}

async function launch(rootTag, envExtra, seed) {
  const iso = gateIsolatedDataRoot(REPO, rootTag, {});
  const ud = electronUserDataDir(rootTag);
  if (seed) seedSpaceSync(iso.root, seed.state, seed.token);
  const app = await _electron.launch({
    executablePath: resolveElectronBinary(DESKTOP),
    args: [path.join(DESKTOP, "main.js"), "--no-sandbox", "--disable-gpu", "--user-data-dir=" + ud],
    cwd: REPO,
    env: electronLaunchEnv(gateAppEnv(iso.root, envExtra || {})),
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1440, height: 900 });
  return { app, win, iso, ud };
}

async function close(h) {
  try { await h.app.close(); } catch {}
  try { fs.rmSync(h.ud, { recursive: true, force: true }); } catch {}
  try { h.iso.cleanup(); } catch {}
}

const ownerFile = "/Users/zfl/.bitbot/space-owner.json";
const owner = fs.existsSync(ownerFile) ? JSON.parse(fs.readFileSync(ownerFile, "utf8")) : null;

/* ---------- 01 未连接（全新隔离根） ---------- */
{
  const h = await launch("space-walk-01", {}, null);
  try {
    await h.win.waitForSelector("#ark-sb-footer", { timeout: 30000 });
    const sb = await stripBox(h.win);
    console.log("  01 strip:", JSON.stringify(sb));
    must(Boolean(sb) && sb.parent === "ark-sb-footer" && sb.w > 40 && sb.h >= 24, "01 状态条挂在可见的 BotArk 侧栏底栏（#ark-sb-footer，有尺寸）");
    must(Boolean(sb) && sb.prevSib === "ark-sb-settings" && sb.nextSib === "ark-sb-mobile", "01 状态条位置：⚙ 设置与账号 之后、📱 手机同步 之前");
    await openSpaceViaStrip(h.win);
    const f = await grab(h.win, "01-not-connected");
    must(f.paneVisible, "01 点侧栏状态条直接打开设置 →「数据仓库」页签可见");
    must(f.modeLogin && f.modeJoin && f.submit === "登录", "01 未连接显示 登录/加入码 分段控件 + 登录主按钮");
    must(f.hasName && f.hasPass && f.passType === "password" && !f.hasCode, "01 登录模式有昵称/密码框、无加入码框");
    must(!f.members || f.members.length === 0, "01 未登录不显示成员列表");
    must(f.stripState === "idle" && /仅本机模式/.test(f.stripText), "01 侧栏状态条：仅本机模式（idle）");
    must(f.overflowX.length === 0, "01 面板无横向溢出 " + JSON.stringify(f.overflowX));
    console.log("  01 facts:", JSON.stringify({ strip: f.stripText, submit: f.submit }));
  } finally { await close(h); }
}

/* ---------- 02 owner（真实公网控制面） + 03 退出账号 ---------- */
if (!owner) {
  console.log("  ⚠ 缺 " + ownerFile + "，跳过 owner / 退出账号走查");
  problems.push("owner 走查被跳过：缺少本机 owner 凭据文件");
} else {
  const seed = {
    state: {
      version: 1,
      control: {
        role: owner.member.role || "owner",
        memberId: owner.member.id || null,
        deviceId: owner.device.id || null,
        spaceId: owner.space.space_id || null,
        name: owner.member.name || null,
        connectedAt: new Date().toISOString(),
        encrypted: false,
      },
    },
    token: owner.token,
  };
  const h = await launch("space-walk-02", {}, seed);
  try {
    await openSpaceTab(h.win);
    await h.win.waitForSelector("#space-members-list", { timeout: 25000 }).catch(() => {});
    await h.win.waitForTimeout(400);
    const f = await grab(h.win, "02-owner");
    must(f.paneVisible && f.members.length >= 1, "02 owner 已连接并拉到真实成员列表（" + f.members.length + " 人）");
    must(f.members.some((m) => m.role === "owner" && m.you && m.text.includes("空间主人")), "02 自己那行带「你」+ 空间主人徽章");
    must(f.inviteBtn && f.bindBtn, "02 owner 有「生成加入码」「绑定仓库」");
    must(f.logoutBtn && f.msg === "", "02 owner 有「退出账号」，无报错条");
    must(f.overflowX.length === 0, "02 面板无横向溢出 " + JSON.stringify(f.overflowX));
    console.log("  02 facts:", JSON.stringify({ strip: f.stripText, stripState: f.stripState, members: f.members }));

    /* 03 退出账号：只清控制面登录，数据仓库连接不受影响 */
    await h.win.click("#space-acct-logout");
    await h.win.waitForSelector("#space-acct-submit", { timeout: 15000 });
    await h.win.waitForTimeout(600);
    const g = await grab(h.win, "03-logged-out");
    must(g.modeLogin && g.modeJoin && !g.logoutBtn && g.members.length === 0, "03 退出账号后回到登录表单，成员列表/退出按钮消失");
    must(/已退出账号/.test(g.msg), "03 显示「已退出账号」提示（实测：" + g.msg + "）");
    const stPath = path.join(h.iso.root, "space-sync", "state.json");
    const afterState = fs.existsSync(stPath) ? JSON.parse(fs.readFileSync(stPath, "utf8")) : {};
    must(!afterState.control, "03 state.json 已删 control");
    must(!fs.existsSync(path.join(h.iso.root, "space-sync", "control-token.plain")), "03 control-token.plain 已清掉");
    console.log("  03 facts:", JSON.stringify({ msg: g.msg, submit: g.submit }));
  } finally { await close(h); }
}

/* ---------- 04 成员（本机桩控制面） ---------- */
{
  const stub = http.createServer((req, res) => {
    const auth = String((req.headers && req.headers.authorization) || "");
    if (req.method === "GET" && req.url === "/v1/space/status" && auth === "Bearer bbd_walk_member") {
      const body = JSON.stringify({
        ok: true,
        role: "device",
        space: { space_id: "space-walk", name: "zfl 的空间", repo: "JXzfluser/bitbot-space" },
        members: [
          { id: "mem-0", name: "zfl", role: "owner", created_at: "2026-12-20T01:00:00.000Z" },
          { id: "mem-1", name: "李四", role: "member", created_at: "2026-12-20T02:00:00.000Z" },
        ],
        devices: [
          { id: "dev-walk", name: "桌面 · 走查机", scopes: ["read", "write"], revoked: false, last_seen_at: "2026-12-20T03:00:00.000Z" },
        ],
      });
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(body);
      return;
    }
    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "not_found" }));
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const port = stub.address().port;
  const seed = {
    state: {
      version: 1,
      control: {
        role: "member",
        memberId: "mem-1",
        deviceId: "dev-walk",
        spaceId: "space-walk",
        name: "李四",
        connectedAt: new Date().toISOString(),
        encrypted: false,
      },
    },
    token: "bbd_walk_member",
  };
  const h = await launch("space-walk-04", { BITBOT_CONTROL_URL: "http://127.0.0.1:" + port }, seed);
  try {
    await openSpaceTab(h.win);
    await h.win.waitForSelector("#space-members-list", { timeout: 20000 }).catch(() => {});
    await h.win.waitForTimeout(400);
    const f = await grab(h.win, "04-member");
    must(f.members.length === 2, "04 成员视图拉到 2 位成员（桩控制面）");
    const me = f.members.find((m) => m.text.includes("李四"));
    const other = f.members.find((m) => m.text.includes("zfl"));
    must(Boolean(me) && me.you && me.role === "member" && me.text.includes("成员"), "04 自己（李四）行带「你」+ 成员徽章");
    must(Boolean(other) && !other.you && other.role === "owner" && other.text.includes("空间主人"), "04 其他人（zfl）行不带「你」、显示空间主人");
    must(!f.inviteBtn && !f.bindBtn && Boolean(f.logoutBtn), "04 成员无邀请/绑定入口、仍有退出账号");
    must(/邀请成员与绑定仓库由空间主人操作/.test(f.cardText), "04 成员视图显示成员说明");
    must(f.overflowX.length === 0, "04 面板无横向溢出 " + JSON.stringify(f.overflowX));
    console.log("  04 facts:", JSON.stringify({ strip: f.stripText, members: f.members }));
  } finally {
    await close(h);
    await new Promise((resolve) => stub.close(resolve));
  }
}

console.log("\nshots: " + OUT_DIR);
if (problems.length) {
  console.log("WALK FAIL (" + problems.length + "): " + problems.join(" ; "));
  process.exit(1);
}
console.log("WALK PASS: 账号与成员卡三态 + 退出账号 真机走查全过");
process.exit(0);