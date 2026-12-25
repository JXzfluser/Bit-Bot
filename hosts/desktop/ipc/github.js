"use strict";

/**
 * ipc/github.js — 本机 gh 连接面：状态 / 仓库 / 提 issue（可自动建群）/ 提 PR；不读也不落 token。
 *
 * 第 156 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 */
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const surface = ctx.surface;
  const DATA_ROOT = ctx.dataRoot;
  const REPO_ROOT = ctx.repoRoot;
  const broadcastRoomsChanged = ctx.broadcastRoomsChanged;

/* ===== GitHub · 本机 gh 连接面 ==========================================
 * 账号认证交给 GitHub CLI 自己（钥匙串里已经有登录态），这里只做三件
 * 产品动作：读状态 / 列仓库 / 在选中的仓库提 issue。**不读 token、不落 token**，
 * 也不把 `gh auth token` 的输出带进渲染层。gh 找不到或没登录都如实回错。 */
const GH_CANDIDATES = [
  process.env.BITBOT_GH_BIN,
  "/opt/homebrew/bin/gh",
  "/usr/local/bin/gh",
].concat(process.platform === "win32" ? ["gh.exe"] : ["gh"]);
function resolveGhBin() {
  for (const c of GH_CANDIDATES) {
    if (!c) continue;
    try {
      if (c === "gh" || c === "gh.exe") return c;
      if (fs.existsSync(c)) return c;
    } catch (_) { /* next */ }
  }
  return "";
}
function ghExec(args, opts) {
  const bin = resolveGhBin();
  if (!bin) return Promise.resolve({ ok: false, error: "gh_not_found", hint: "安装 GitHub CLI：brew install gh" });
  return new Promise((resolve) => {
    execFile(bin, args, {
      cwd: REPO_ROOT,
      timeout: (opts && opts.timeout) || 30000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
    }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || stdout || err.message || "").trim();
        resolve({ ok: false, error: "gh_failed", detail: detail.slice(0, 1200) });
        return;
      }
      resolve({ ok: true, stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}
async function githubStatus() {
  const bin = resolveGhBin();
  if (!bin) return { ok: false, error: "gh_not_found", hint: "安装 GitHub CLI：brew install gh" };
  const r = await ghExec(["auth", "status", "--json", "hosts"], { timeout: 15000 });
  if (!r.ok) return { ok: false, error: r.error, detail: r.detail || "GitHub 未登录", hint: "在终端运行 gh auth login" };
  let hosts = {};
  try { hosts = (JSON.parse(r.stdout || "{}").hosts) || {}; } catch (_) { hosts = {}; }
  const list = hosts["github.com"] || [];
  const active = list.find((x) => x && x.active) || list[0] || null;
  return {
    ok: true,
    connected: Boolean(active),
    login: active ? String(active.login || "") : "",
    scopes: active ? String(active.scopes || "") : "",
    account_count: list.length,
    gh_bin: bin,
  };
}
async function githubRepos(payload) {
  const limit = Math.max(1, Math.min(200, Number((payload && payload.limit) || 100)));
  const r = await ghExec([
    "repo", "list", "--limit", String(limit),
    "--json", "nameWithOwner,description,visibility,updatedAt,primaryLanguage",
  ]);
  if (!r.ok) return { ok: false, error: r.error, detail: r.detail || "" };
  let repos = [];
  try { repos = JSON.parse(r.stdout || "[]"); } catch (_) { repos = []; }
  if (!Array.isArray(repos)) repos = [];
  return { ok: true, repos };
}

function devTeamMembers() {
  // 软件开发模板的默认四人组：需求 / 设计 / 开发 / 评审。
  // 先找 teammate（同一次会话里刚建的），再找同名 Bot；不再用短名猜人。
  const wanted = ["需求", "设计", "开发", "评审"];
  let teammates = [];
  try {
    const p = path.join(DATA_ROOT, "agents", "teammates.json");
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
      if (Array.isArray(parsed)) teammates = parsed;
    }
  } catch (_) { teammates = []; }
  let bots = [];
  try { bots = (surface.loadBots().bots || []); } catch (_) { bots = []; }
  const out = [];
  for (const name of wanted) {
    const t = teammates.find((x) => x && String(x.name || "") === name);
    if (t && t.id) { out.push(String(t.id)); continue; }
    const b = bots.find((x) => x && String(x.name || "") === name);
    if (b && b.id) out.push(String(b.id));
  }
  return out;
}

async function githubCreatePR(payload) {
  const repo = String((payload && payload.repo) || "").trim();
  const head = String((payload && payload.head) || "").trim();
  const base = String((payload && payload.base) || "main").trim();
  const title = String((payload && payload.title) || "").trim().slice(0, 240);
  const body = String((payload && payload.body) || "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return { ok: false, error: "bad_repo", detail: "仓库格式应为 owner/name" };
  }
  if (!head) return { ok: false, error: "head_required", detail: "请填写已推送到远端的源分支" };
  if (!title) return { ok: false, error: "title_required" };
  const r = await ghExec([
    "pr", "create", "--repo", repo,
    "--head", head, "--base", base,
    "--title", title,
    "--body", body || "（未填写描述）",
  ], { timeout: 60000 });
  if (!r.ok) return { ok: false, error: r.error, detail: r.detail || "" };
  const url = (r.stdout.match(/https:\/\/github\.com\/\S+\/pull\/\d+/) || [""])[0];
  return { ok: true, url, number: (url.match(/\/pull\/(\d+)/) || [])[1] || "", repo, head, base };
}

async function githubCreateIssue(payload) {  const repo = String((payload && payload.repo) || "").trim();
  const title = String((payload && payload.title) || "").trim().slice(0, 240);
  const body = String((payload && payload.body) || "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return { ok: false, error: "bad_repo", detail: "仓库格式应为 owner/name" };
  }
  if (!title) return { ok: false, error: "title_required" };
  const r = await ghExec([
    "issue", "create", "--repo", repo,
    "--title", title,
    "--body", body || "（未填写描述）",
  ], { timeout: 45000 });
  if (!r.ok) return { ok: false, error: r.error, detail: r.detail || "" };
  const url = (r.stdout.match(/https:\/\/github\.com\/\S+\/issues\/\d+/) || [""])[0];
  const number = (url.match(/\/issues\/(\d+)/) || [])[1] || "";
  let group = null;
  let group_error = "";
  if (payload && payload.autoGroup !== false) {
    const members = devTeamMembers();
    const groupTitle = `${repo}#${number || ""} ${title}`.trim().slice(0, 80);
    if (members.length >= 2) {
      try {
        const created = surface.roomCreate(members.join(","), groupTitle, {
          origin: { kind: "github_issue", repo, issue: number ? Number(number) : null, url },
        });
        if (created && created.ok) {
          group = created.room || null;
          broadcastRoomsChanged();
        } else {
          group_error = String((created && created.error) || "room_create_failed");
        }
      } catch (err) {
        group_error = String((err && err.message) || err);
      }
    } else {
      group_error = "dev_team_members_not_found";
    }
  }
  return { ok: true, url, number, repo, group, group_error };
}

/* GitHub 连接面：状态 / 仓库 / 提 issue + 自动建群。
 * 所有网络动作都走本机 `gh`，渲染层只拿到 login、repo 名和 issue URL。 */
ipcMain.handle("bitbot:github:status", async () => githubStatus());
ipcMain.handle("bitbot:github:repos", async (_e, opts) => githubRepos(opts));
ipcMain.handle("bitbot:github:createIssue", async (_e, payload) => githubCreateIssue(payload));
ipcMain.handle("bitbot:github:createPR", async (_e, payload) => githubCreatePR(payload));
}

module.exports = { register };
