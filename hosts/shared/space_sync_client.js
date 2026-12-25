"use strict";

/**
 * space_sync_client — GitHub 私有仓（数据面）同步客户端（ADR 0018 P2）。
 *
 * 干什么：
 *   1. 用本机 `git` CLI 对用户的私有仓做 clone / fetch / pull --rebase / commit / push；
 *   2. 读写全部走 `space_sync_layout.js` 的路径契约（单写者、不可变、全序合并）；
 *   3. 写前用 `scanForSecrets()` 拦住凭据字段（凭据不随数据同步）；
 *   4. `connectGithub()`：用 fine-grained PAT 校验 /user → /repos → contents/space.json（缺则初始化）。
 *
 * 不干什么：不依赖 Electron、不落 token 到 git remote URL（token 只进一次性的 GIT_CONFIG_* 环境变量，
 * 进程退出即失效，不进 .git/config）；不碰控制面账号、不碰本地 `data/`。
 *
 * 纯 Node 内置模块（fs / path / crypto / child_process）；git 执行器与 fetch 均可注入，便于门禁测试。
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const layout = require("./space_sync_layout");

const GITHUB_API_BASE = "https://api.github.com";
const FETCH_TIMEOUT_MS = 15000;
const GIT_TIMEOUT_MS = 60000;

/* ---- git 执行器 ---------------------------------------------------------- */

/** 默认执行器：execFile("git", args)（不经 shell，杜绝注入）；返回 { code, stdout, stderr }。 */
function defaultGitRunner(args, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    execFile(
      o.gitBin || "git",
      args,
      {
        cwd: o.cwd,
        timeout: o.timeout || GIT_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(o.env || {}) },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({ code, stdout: String(stdout || ""), stderr: String(stderr || "") });
      },
    );
  });
}

/** token 只进 GIT_CONFIG_* 环境变量（对 github.com 的 extraheader），不写进 remote URL / .git/config。 */
function authEnv(token) {
  const t = String(token || "");
  if (!t) return {};
  const basic = Buffer.from("x-access-token:" + t, "utf8").toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic " + basic,
  };
}

/** 清掉 stderr 里可能出现的 URL 凭据与长 token，回给人看的错误用。 */
function sanitizeGitError(text) {
  return String(text || "")
    .replace(/https?:\/\/[^@\s/]+@/g, "https://***@")
    .replace(/github_pat_[A-Za-z0-9_]+/g, "github_pat_***")
    .replace(/gh[pousr]_[A-Za-z0-9]{10,}/g, "gh*_***")
    .slice(0, 400);
}

/** 把 git 失败的人话归因（给 UI 直接显示；不暴露原始 stderr 里的任何凭据）。 */
function classifyGitError(text) {
  const s = String(text || "");
  if (/could not resolve host|couldn't connect|failed to connect|connection timed out|operation timed out|timed out|connection reset|early eof|ssl|tls/i.test(s)) {
    return { code: "network", message: "连不上 GitHub，请检查网络或代理" };
  }
  if (/authentication failed|could not read username|permission denied|returned error: 403|returned error: 401/i.test(s)) {
    return { code: "auth", message: "令牌无效或没有该仓库的写入权限，请重新生成后再连接" };
  }
  if (/non-fast-forward|rejected|conflict/i.test(s)) {
    return { code: "conflict", message: "远端有新的改动且与本地冲突，已保留本地改动未覆盖，请稍后重试" };
  }
  return { code: "git_failed", message: "同步失败，请稍后重试" };
}

/* ---- 同步客户端 ---------------------------------------------------------- */

/**
 * createSyncClient({ dir, deviceId, role, remoteUrl, token, branch, authorName, authorEmail,
 *                    runner, now, newId, gitBin })
 *   - dir       本地仓库目录（与 data/ 分开）
 *   - deviceId  设备 id（走 layout.isSafeId 白名单）；事件片段只写自己的
 *   - role      "owner" 才能写 @owner 路径（space.json / meta / 快照）；其它 = 普通成员
 *   - token     可选：GitHub PAT；给了就走 authEnv，不落盘到 .git/config
 *   - runner    可选：注入 git 执行器 (args, opts) => Promise<{code,stdout,stderr}>
 *   - now/newId 可选：确定性测试用
 */
function createSyncClient(opts) {
  const o = opts || {};
  if (!layout.isSafeId(o.deviceId)) throw new Error("unsafe_device_id");
  const dir = path.resolve(String(o.dir || ""));
  if (!dir || dir === path.sep) throw new Error("bad_dir");
  const deviceId = o.deviceId;
  const role = o.role === "owner" ? "owner" : "member";
  const remoteUrl = String(o.remoteUrl || "");
  const token = String(o.token || "");
  const branch = String(o.branch || "main");
  const gitBin = o.gitBin || "git";
  const runner = typeof o.runner === "function" ? o.runner : defaultGitRunner;
  const now = typeof o.now === "function" ? o.now : () => new Date().toISOString();
  const newId = typeof o.newId === "function" ? o.newId : () => crypto.randomUUID();
  const authorName = o.authorName || "BitBot Sync";
  const authorEmail = o.authorEmail || "bitbot-sync@users.noreply.github.com";
  const state = { connected: false, lastSyncAt: null, lastError: null, conflict: false };

  async function git(args, extra) {
    const e = extra || {};
    const res = await runner(args, {
      cwd: e.cwd || dir,
      gitBin,
      timeout: e.timeout || GIT_TIMEOUT_MS,
      env: { ...authEnv(token), ...(e.env || {}) },
    });
    return {
      ok: res && res.code === 0,
      code: res && typeof res.code === "number" ? res.code : 1,
      stdout: String((res && res.stdout) || "").trim(),
      stderr: sanitizeGitError((res && res.stderr) || ""),
    };
  }

  const HUMAN = {
    no_remote: "还没有配置仓库地址",
    forbidden_writer: "当前设备无权写这个文件",
    pull_conflict: "远端有新的改动且与本地冲突，已保留本地改动未覆盖，请稍后重试",
    push_rejected: "远端有新的改动且与本地冲突，已保留本地改动未覆盖，请稍后重试",
    secret_blocked: "内容里像是包含密钥或令牌，已拦截，没有写入仓库",
    immutable_exists: "这个文件已存在且不可覆盖",
    unsafe_session_id: "会话标识不合法",
    unsafe_device_id: "设备标识不合法",
    empty_events: "没有要写入的内容",
    bad_epoch: "快照序号不合法",
    bad_inbox_args: "收件箱参数不合法",
    bad_event_type: "事件类型不合法",
    bad_event_payload: "事件内容不合法",
  };

  function fail(error, extra) {
    state.lastError = error;
    let message = HUMAN[error] || "同步操作失败，请稍后重试";
    if (extra && extra.detail) {
      const g = classifyGitError(extra.detail);
      if (g.code !== "git_failed") message = g.message;
    }
    return Object.assign({ ok: false, error, message }, extra || {});
  }

  function abs(rel) {
    return path.join(dir, rel);
  }

  function readJson(rel) {
    try {
      return JSON.parse(fs.readFileSync(abs(rel), "utf8"));
    } catch (_) {
      return null;
    }
  }

  function writeText(rel, text) {
    const p = abs(rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, "utf8");
  }

  function isCloned() {
    return fs.existsSync(path.join(dir, ".git"));
  }

  const api = {
    dir,
    deviceId,
    role,

    status() {
      return { ...state, dir, deviceId, role, cloned: isCloned() };
    },

    /** 没克隆就 clone；已有仓库就什么都不做（拉取走 pull）。 */
    async ensureRepo() {
      if (!isCloned()) {
        if (!remoteUrl) return fail("no_remote");
        fs.mkdirSync(path.dirname(dir), { recursive: true });
        const r = await git(["clone", "--branch", branch, remoteUrl, dir], { cwd: path.dirname(dir) });
        if (!r.ok) return fail("clone_failed", { detail: r.stderr });
      }
      state.connected = true;
      return { ok: true };
    },

    /** 拉取：fetch → 有新提交则 pull --rebase；失败记 conflict，不 force。 */
    async pull() {
      const ens = await api.ensureRepo();
      if (!ens.ok) return ens;
      const f = await git(["fetch", "origin", branch]);
      if (!f.ok) return fail("fetch_failed", { detail: f.stderr });
      const cnt = await git(["rev-list", "--count", "HEAD..origin/" + branch]);
      const behind = Number(cnt.ok ? cnt.stdout : "0") || 0;
      if (behind > 0) {
        const pl = await git(["pull", "--rebase", "--autostash", "origin", branch]);
        if (!pl.ok) {
          await git(["rebase", "--abort"]);
          state.conflict = true;
          return fail("pull_conflict", { detail: pl.stderr });
        }
      }
      state.conflict = false;
      state.lastError = null;
      state.lastSyncAt = now();
      return { ok: true, updated: behind > 0, behind };
    },

    /** 把工作区改动 commit + push；push 被拒 → pull --rebase 重试一次；再失败记 conflict。 */
    async commitPush(message) {
      const add = await git(["add", "-A"]);
      if (!add.ok) return fail("add_failed", { detail: add.stderr });
      const st = await git(["status", "--porcelain"]);
      if (!st.ok) return fail("status_failed", { detail: st.stderr });
      if (!st.stdout) return { ok: true, nothing: true };
      const cm = await git([
        "-c", "user.name=" + authorName,
        "-c", "user.email=" + authorEmail,
        "commit", "-m", String(message || "bitbot: sync"),
      ]);
      if (!cm.ok) return fail("commit_failed", { detail: cm.stderr });
      let ps = await git(["push", "origin", "HEAD:" + branch]);
      if (!ps.ok) {
        const pl = await git(["pull", "--rebase", "--autostash", "origin", branch]);
        if (!pl.ok) {
          await git(["rebase", "--abort"]);
          state.conflict = true;
          return fail("push_rejected", { detail: pl.stderr });
        }
        ps = await git(["push", "origin", "HEAD:" + branch]);
        if (!ps.ok) {
          state.conflict = true;
          return fail("push_rejected", { detail: ps.stderr });
        }
      }
      state.conflict = false;
      state.lastError = null;
      state.lastSyncAt = now();
      return { ok: true };
    },

    /** 第 244 轮：REST 兜底已把本地待推事件送进远端后，把本地镜像仓回退到最近一次已知的
        origin/<branch>（丢掉没推成的本地提交），避免下次 git 恢复 pull --rebase 时同路径冲突。 */
    async resetLocalToOrigin() {
      const ref = "origin/" + branch;
      const has = await git(["rev-parse", "--verify", "--quiet", ref]);
      if (!has.ok) return { ok: false, error: "no_origin_ref" };
      const rs = await git(["reset", "--hard", ref]);
      if (!rs.ok) return fail("reset_failed", { detail: rs.stderr });
      state.conflict = false;
      return { ok: true, reset: true };
    },

    listSessions() {
      const base = abs("sessions");
      try {
        return fs
          .readdirSync(base, { withFileTypes: true })
          .filter((d) => d.isDirectory() && layout.isSafeId(d.name))
          .map((d) => d.name)
          .sort();
      } catch (_) {
        return [];
      }
    },

    /** 读一个会话：meta + 最新快照 + 所有设备事件片段 → mergeEvents 全序。 */
    readSession(sessionId) {
      if (!layout.isSafeId(sessionId)) return fail("unsafe_session_id");
      const meta = readJson(layout.sessionMeta(sessionId));
      let snapshot = null;
      const snapDir = abs("sessions/" + sessionId + "/snapshots");
      try {
        const epochs = fs
          .readdirSync(snapDir)
          .map((f) => /^(\d{6})\.json$/.exec(f))
          .filter(Boolean)
          .map((m) => Number(m[1]))
          .sort((a, b) => a - b);
        if (epochs.length) snapshot = readJson(layout.snapshot(sessionId, epochs[epochs.length - 1]));
      } catch (_) { /* 没快照目录 */ }
      const evDir = abs("sessions/" + sessionId + "/events");
      let raw = [];
      let badLines = 0;
      try {
        for (const f of fs.readdirSync(evDir).filter((x) => x.endsWith(".ndjson"))) {
          const text = fs.readFileSync(path.join(evDir, f), "utf8");
          for (const line of text.split("\n")) {
            if (!line.trim()) continue;
            try {
              raw.push(JSON.parse(line));
            } catch (_) {
              badLines++;
            }
          }
        }
      } catch (_) { /* 没事件目录 */ }
      const merged = layout.mergeEvents(raw);
      let events = merged.events;
      if (snapshot && typeof snapshot.upto_lamport === "number") {
        events = events.filter((e) => e.lamport > snapshot.upto_lamport);
      }
      return {
        ok: true,
        sessionId,
        meta,
        snapshot,
        events,
        dropped: merged.dropped,
        duplicates: merged.duplicates,
        badLines,
      };
    },

    /** 追加本设备事件：写前 scanForSecrets；lamport/seq 在自己片段上自增；随后 commit+push。 */
    async appendEvents(sessionId, drafts, extra) {
      if (!layout.isSafeId(sessionId)) return fail("unsafe_session_id");
      if (!Array.isArray(drafts) || !drafts.length) return fail("empty_events");
      for (const d of drafts) {
        if (!d || typeof d !== "object" || typeof d.type !== "string" || !d.type) return fail("bad_event_type");
        if (d.payload !== undefined && (typeof d.payload !== "object" || d.payload === null)) return fail("bad_event_payload");
      }
      const hits = layout.scanForSecrets(drafts);
      if (hits.length) return fail("secret_blocked", { hits });
      const rel = layout.eventsSegment(sessionId, deviceId);
      let maxLamport = 0;
      let maxSeq = 0;
      try {
        const text = fs.readFileSync(abs(rel), "utf8");
        for (const line of text.split("\n")) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line);
            if (typeof ev.lamport === "number" && ev.lamport > maxLamport) maxLamport = ev.lamport;
            if (typeof ev.seq === "number" && ev.seq > maxSeq) maxSeq = ev.seq;
          } catch (_) { /* 坏行忽略，不放大 */ }
        }
      } catch (_) { /* 首次写这个会话 */ }
      const events = drafts.map((d) => ({
        event_id: newId(),
        device_id: deviceId,
        lamport: ++maxLamport,
        seq: ++maxSeq,
        type: d.type,
        at: now(),
        payload: d.payload === undefined ? {} : d.payload,
      }));
      const p = abs(rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.appendFileSync(p, events.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
      const push = await api.commitPush((extra && extra.message) || "events: " + sessionId + " +" + events.length);
      if (!push.ok) return { ok: false, error: push.error, events, pending: true, detail: push.detail, message: push.message };
      return { ok: true, events };
    },

    /** 写会话 meta（只有 owner 设备）。 */
    async writeSessionMeta(sessionId, meta, extra) {
      if (role !== "owner") return fail("forbidden_writer");
      if (!layout.isSafeId(sessionId)) return fail("unsafe_session_id");
      const hits = layout.scanForSecrets(meta);
      if (hits.length) return fail("secret_blocked", { hits });
      const rel = layout.sessionMeta(sessionId);
      writeText(rel, JSON.stringify(meta || {}, null, 2) + "\n");
      const push = await api.commitPush((extra && extra.message) || "meta: " + sessionId);
      return push.ok ? { ok: true } : { ok: false, error: push.error, pending: true };
    },

    /** 写快照（不可变：同 epoch 已存在就拒绝；owner 设备即 @compactor）。 */
    async writeSnapshot(sessionId, epoch, snap, extra) {
      if (role !== "owner") return fail("forbidden_writer");
      let rel;
      try {
        rel = layout.snapshot(sessionId, epoch);
      } catch (_) {
        return fail("bad_epoch");
      }
      if (fs.existsSync(abs(rel))) return fail("immutable_exists");
      if (!layout.canWrite(layout.COMPACTOR, rel, { exists: false })) return fail("forbidden_writer");
      const hits = layout.scanForSecrets(snap);
      if (hits.length) return fail("secret_blocked", { hits });
      writeText(rel, JSON.stringify(snap || {}, null, 2) + "\n");
      const push = await api.commitPush((extra && extra.message) || "snapshot: " + sessionId + " #" + epoch);
      return push.ok ? { ok: true, path: rel } : { ok: false, error: push.error, pending: true };
    },

    /** 写一条收件箱命令（一次性、不可变；写者 = 发起设备自己）。 */
    async enqueueInbox(targetDeviceId, seq, cmd, extra) {
      let rel;
      try {
        rel = layout.inboxCommand(targetDeviceId, deviceId, seq);
      } catch (_) {
        return fail("bad_inbox_args");
      }
      if (fs.existsSync(abs(rel))) return fail("immutable_exists");
      if (!layout.canWrite(layout.deviceWriter(deviceId), rel, { exists: false })) return fail("forbidden_writer");
      const hits = layout.scanForSecrets(cmd);
      if (hits.length) return fail("secret_blocked", { hits });
      writeText(rel, JSON.stringify(cmd || {}, null, 2) + "\n");
      const push = await api.commitPush((extra && extra.message) || "inbox: " + targetDeviceId + " #" + seq);
      return push.ok ? { ok: true, path: rel } : { ok: false, error: push.error, pending: true };
    },
  };

  return api;
}

/* ---- GitHub PAT 校验与建仓/初始化（connectGithub） ------------------------ */

function ghHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    Authorization: "Bearer " + token,
    "User-Agent": "bitbot-desktop-space-sync",
  };
}

function b64(text) {
  return Buffer.from(String(text), "utf8").toString("base64");
}

function validRepoPart(s) {
  return typeof s === "string" && /^[A-Za-z0-9_.-]{1,100}$/.test(s);
}

/**
 * connectGithub({ token, owner?, repo?, spaceName?, create?, fetchImpl?, apiBase?, now? })
 * → { ok:true, code:"connected", login, owner, repo, fullName, defaultBranch, manifest, initialized }
 * → { ok:false, code, message, errors? }
 * 错误一律翻成人话；不回显 GitHub 原始错误体。
 */
async function connectGithub(opts) {
  const o = opts || {};
  const token = String(o.token || "").trim();
  const fetchImpl = o.fetchImpl || (typeof fetch === "function" ? fetch : null);
  const base = String(o.apiBase || GITHUB_API_BASE).replace(/\/+$/, "");
  const now = typeof o.now === "function" ? o.now : () => new Date().toISOString();
  if (!token) return { ok: false, code: "token_missing", message: "请粘贴 GitHub 访问令牌" };
  if (!fetchImpl) return { ok: false, code: "no_fetch", message: "当前环境不支持联网校验" };

  async function req(method, apiPath, body) {
    try {
      const timeout = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
      const res = await fetchImpl(base + apiPath, {
        method,
        headers: ghHeaders(token),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: timeout,
      });
      let json = null;
      try {
        json = await res.json();
      } catch (_) {
        json = null;
      }
      return { status: res.status, json };
    } catch (_) {
      return { network: true };
    }
  }

  function fail(code, message, extra) {
    return Object.assign({ ok: false, code, message }, extra || {});
  }

  const me = await req("GET", "/user");
  if (me.network) return fail("network", "连不上 GitHub，请检查网络或代理");
  if (me.status === 401) return fail("token_invalid", "令牌无效或已过期，请重新生成");
  if (me.status === 403) return fail("forbidden", "令牌权限不足（需要能读取账号信息）");
  if (me.status !== 200 || !me.json || !me.json.login) return fail("unknown", "GitHub 返回了预期之外的结果，请稍后重试");
  const login = String(me.json.login);
  const owner = o.owner ? String(o.owner) : login;
  const repo = o.repo ? String(o.repo) : layout.GITHUB_REPO_DEFAULT_NAME;
  if (!validRepoPart(owner) || !validRepoPart(repo)) return fail("bad_repo_name", "仓库名不合法（只允许字母、数字、- _ .）");

  let info = await req("GET", "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo));
  if (info.network) return fail("network", "连不上 GitHub，请检查网络或代理");
  let repoCreated = false;
  if (info.status === 404) {
    if (o.create === false) return fail("repo_not_found", "找不到仓库或没有权限");
    if (owner !== login) return fail("repo_not_found", "找不到仓库或没有权限（不能替别的账号建仓）");
    const created = await req("POST", "/user/repos", {
      name: repo,
      private: true,
      auto_init: false,
      description: "BitBot 数据仓库（会话/事件/快照；请勿手动改 events/）",
    });
    if (created.network) return fail("network", "连不上 GitHub，请检查网络或代理");
    if (created.status === 403 || created.status === 401) return fail("forbidden", "令牌没有创建仓库的权限（fine-grained 令牌需要 Administration 或改用「Only select repositories」）");
    if (created.status !== 201) return fail("repo_create_failed", "创建私有仓库失败，请先在 GitHub 手动建好 bitbot-space（私有）再连接");
    info = { status: 200, json: created.json };
    repoCreated = true;
  } else if (info.status === 403) {
    return fail("forbidden", "令牌没有 Contents 读写权限");
  } else if (info.status !== 200 || !info.json) {
    return fail("unknown", "GitHub 返回了预期之外的结果，请稍后重试");
  }
  const fullName = String((info.json && info.json.full_name) || owner + "/" + repo);
  if (info.json && info.json.permissions && info.json.permissions.push === false) {
    return fail("no_write", "令牌对该仓库没有写入权限（Contents 需要 Read and write）");
  }
  const defaultBranch = String((info.json && info.json.default_branch) || "main");

  let initialized = repoCreated;
  let manifest = null;
  const cont = await req("GET", "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) + "/contents/space.json");
  if (cont.network) return fail("network", "连不上 GitHub，请检查网络或代理");
  if (cont.status === 200 && cont.json && typeof cont.json.content === "string") {
    let parsed = null;
    try {
      parsed = JSON.parse(Buffer.from(cont.json.content.replace(/\s+/g, ""), "base64").toString("utf8"));
    } catch (_) {
      parsed = null;
    }
    const v = layout.validateSpaceManifest(parsed);
    if (!v.ok) return fail("manifest_invalid", "仓库里的 space.json 不合法，请检查或删除后重新连接", { errors: v.errors });
    manifest = v.manifest;
  } else if (cont.status === 404) {
    const spaceId = "space-" + login.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 50);
    const draft = {
      schema: layout.SPACE_SCHEMA,
      name: String(o.spaceName || login + " 的空间").slice(0, 64),
      space_id: spaceId,
      repo: fullName,
      created_at: now(),
    };
    const v = layout.validateSpaceManifest(draft);
    if (!v.ok) return fail("manifest_invalid", "初始化 space.json 失败（清单字段不合法）", { errors: v.errors });
    const putBody = {
      message: "chore: init space.json",
      content: b64(JSON.stringify(v.manifest, null, 2) + "\n"),
    };
    if (info.json && Number(info.json.size) > 0) putBody.branch = defaultBranch;
    const put = await req("PUT", "/repos/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) + "/contents/space.json", putBody);
    if (put.network) return fail("network", "连不上 GitHub，请检查网络或代理");
    if (put.status === 403 || put.status === 404) return fail("no_write", "令牌对该仓库没有写入权限（Contents 需要 Read and write）");
    if (put.status !== 201 && put.status !== 200) return fail("init_failed", "初始化 space.json 失败，请稍后重试");
    manifest = v.manifest;
    initialized = true;
  } else if (cont.status === 403) {
    return fail("forbidden", "令牌没有 Contents 读写权限");
  } else {
    return fail("unknown", "GitHub 返回了预期之外的结果，请稍后重试");
  }

  return { ok: true, code: "connected", login, owner, repo, fullName, defaultBranch, manifest, initialized };
}

module.exports = {
  GITHUB_API_BASE,
  defaultGitRunner,
  authEnv,
  sanitizeGitError,
  classifyGitError,
  createSyncClient,
  connectGithub,
};