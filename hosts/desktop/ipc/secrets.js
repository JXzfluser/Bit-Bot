"use strict";

/**
 * ipc/secrets.js — 凭证 / Host 密钥库（vault）/ 渠道试连 IPC 域。
 *
 * 第 158 轮从 hosts/desktop/main.js 抽出的 IPC 域；由 ipc/index.js 的 registerAll(ctx) 自动装配。
 * 约定见 ipc/index.js：只依赖 ctx 传进来的东西，不 require main.js，也不碰 main.js 的局部状态。
 * 依赖 ctx：ipcMain、ffi、upsertEnvLocal、desktopEnvLocal、repoRoot、dataRoot、getCnInbound()。
 *
 * 钥匙串保护器 resolveVaultProtector() 也在这里导出：桌面自己的 vault 与中转 vault
 * （main.js relayVaultNow）共用同一个惰性入口。
 */

const path = require("path");
const { spawn } = require("child_process");
const { createSecretVault, createSafeStorageProtector, inspectKeyStorage } = require("../secret_vault");
const { ALLOWED_SECRET_KEYS, isAllowedSecretKey, SECRET_STATUS_KEYS, maskSecret } = require("../../shared/env_local");
const secretProtocol = require("../secret_protocol");

let repoRoot = null;
let dataRoot = null;

/**
 * GP-99/100/101/102 — Host-owned secret vault (§8.3).
 *
 * R-A3-6h（关掉「vault 密钥明文躺在磁盘上」这条残留）：密钥改由 OS 钥匙串保护
 * （Electron `safeStorage`，底层 macOS Keychain / Windows DPAPI / Linux libsecret），
 * 磁盘上只留 `vault.key.protected`；旧的明文 `vault.key` 在首次加载时被迁移并删除。
 *
 * 为什么是**惰性**创建而不是在这里直接构造：`safeStorage.isEncryptionAvailable()`
 * 在 app ready 之前一律回 false（Electron 文档写明）。模块顶层构造会拿到一个
 * 「永远不可用」的 protector —— 那不只是接了个摆设，更坏的是首启会在 ready 之前
 * 先生成明文 `vault.key`，之后再也走不到迁移分支，等于把这笔债永久钉死。
 *
 * 三个调用点（submit / vault / remove）全都在 IPC handler 里，而 handler 只可能在
 * app ready 之后被调用，所以惰性初始化不会漏掉任何一次真实使用；纯 Node 环境
 * （门禁、CLI）拿不到 electron，protector 为 null，行为与历史完全一致。
 */
let secretVaultInstance = null;
let secretVaultProtector = null;
function resolveVaultProtector() {
  // **只缓存「可用」的那一个**。`createSafeStorageProtector` 在构造时就把
  // `available` 定死了，而 `isEncryptionAvailable()` 在 app ready 之前恒 false ——
  // 如果这里把「不可用」也缓存下来，之后即使 ready 了也永远拿不回钥匙串，
  // 整台机器就永久退化成明文 `vault.key`（正是本注释上一段警告的那笔债）。
  // 所以：不可用就下次再问。
  if (secretVaultProtector && secretVaultProtector.available === true) return secretVaultProtector;
  try {
    // 放进 try：打包漏带 electron、或被 ELECTRON_RUN_AS_NODE 拉到纯 Node 模式时，
    // require 会抛 —— 那时必须干净地回落明文路径，而不是让整个 app 起不来。
    const electron = require("electron");
    secretVaultProtector =
      electron && electron.safeStorage ? createSafeStorageProtector(electron.safeStorage) : null;
  } catch (_e) {
    secretVaultProtector = null;
  }
  return secretVaultProtector;
}
function secretVault() {
  if (!secretVaultInstance) {
    secretVaultInstance = createSecretVault(repoRoot, {
      dataRoot,
      protector: resolveVaultProtector(),
    });
  }
  return secretVaultInstance;
}

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const ffi = ctx.ffi;
  repoRoot = ctx.repoRoot;
  dataRoot = ctx.dataRoot;

  ipcMain.handle("bitbot:secrets:status", async () => {
    const keys = SECRET_STATUS_KEYS;

    const fields = {};
    for (const k of keys) {
      const m = maskSecret(process.env[k]);
      fields[k] = {
        present: m.present,
        masked: m.masked,
        // Non-secret toggles / urls may show value when short and non-key-like.
        // `_MODERATION` 必须回读：凭证页的复选框靠它回填；漏了就会从「未勾选」
        // 开始，用户只是填个 key 保存，就会把默认开启的审核门写成 0（GP-173）。
        value:
          /_POST$|_MODEL$|_BASE_URL$|_CHAT_ID$|_AGENT_ID$|_TOUSER$|_FILING$|_FEED_URL$|_PROVIDER$|_API_BASE$|_MODERATION$/.test(
            k,
          ) && !/_TOKEN$|_KEY$|_WEBHOOK$/.test(k)
            ? String(process.env[k] || "")
            : undefined,
      };
    }
    let llm = null;
    try {
      llm = ffi.resolveLlmConfig();
    } catch (_) {
      /* ignore */
    }
    return {
      ok: true,
      /* 装机后 .env.local 在 userData 下（GP-172）；这里曾经硬编码 dev 相对路径，
         导致界面上「配置文件位置」指向一个用户机器上根本不存在的路径（GP-173）。 */
      path: ctx.desktopEnvLocal,
      fields,
      llm: llm
        ? {
            provider_id: llm.provider_id,
            model: llm.model,
            key_configured: Boolean(llm.key_configured),
          }
        : null,
      pretend_ready: false,
    };
  });

  ipcMain.handle("bitbot:secrets:set", async (_e, patch) => {
    try {
      const saved = ctx.upsertEnvLocal(patch || {});
      if (!saved.ok) return saved;
      /* 【2026-12-06】不要在这里整份重载 .env.local 覆盖 process.env。
         upsertDesktopEnvLocal 已经把**这一批键**精确写进 process.env 了；
         再 loadEnvLocalFiles({overwrite:true}) 等于把文件里**所有**键重新盖一遍 ——
         包括进程启动时被夹具/启动器显式给过的那些。实测后果：
         门禁把 provider 切到 qwen（自己的 key 在进程 env 里），一次 secrets.set
         之后进程 env 里的 QWEN key 被文件里用户那把真 key 盖掉 ⇒
         「/v1/models 用的是 qwen 的 key，/v1/chat/completions 用的是别人的 key」，
         切回 deepseek 时同理 ⇒ 设置页看着切了，请求还在用旧密钥。
         只应用这一批（下面 resolveLlmConfig 立刻就能看到）。 */
      let llm = null;
      try {
        llm = ffi.resolveLlmConfig();
      } catch (_) {
        /* ignore */
      }
      return {
        ...saved,
        llm: llm
          ? {
              provider_id: llm.provider_id,
              model: llm.model,
              key_configured: Boolean(llm.key_configured),
              key_source: llm.key_source,
            }
          : null,
      };
    } catch (err) {
      return {
        ok: false,
        error: String(err && err.message ? err.message : err),
        pretend_saved: false,
      };
    }
  });

  /**
   * GP-99/100/101/102 — §8.3 secure secret input.
   *
   * The renderer's secret card posts here; the value never travels through
   * `bitbot:turn`, is never added to a session, and never comes back. The reply
   * carries a handle + a `****last4` mask only.
   */
  ipcMain.handle("bitbot:secrets:submit", async (_e, payload) => {
    const p = payload && typeof payload === "object" ? payload : {};
    try {
      const res = secretVault().submit(p);
      if (!res.ok) return res;
      // Optional env-key mirror: only for keys the Settings form already owns,
      // so a secret card can't smuggle an arbitrary env name into .env.local.
      if (p.env_key && isAllowedSecretKey(p.env_key)) {
        const saved = ctx.upsertEnvLocal({ [String(p.env_key)]: String(p.value || "") });
        /* 不再整份重载 .env.local 覆盖 process.env（见 bitbot:secrets:set 的说明）：
         upsertDesktopEnvLocal 已经把这一批键精确写进 process.env 了。 */
        res.env_local = saved && saved.ok ? saved.path : null;
        res.env_local_applied = Boolean(saved && saved.ok);
      } else if (p.env_key) {
        res.env_local = null;
        res.env_local_applied = false;
        res.env_local_note = "key not in the Settings allow-list; stored in the Host vault only";
      }
      // The transcript bubble renders `[REDACTED]`; the handle is what the kernel
      // and credential-fill path would receive.
      res.display = secretProtocol.REDACTED;
      res.value_echoed = false;
      res.message =
        "密钥已存入 Host vault（" +
        (res.masked || "****") +
        "）。对话与模型只会看到 " +
        secretProtocol.REDACTED +
        "。";
      return res;
    } catch (err) {
      return {
        ok: false,
        error: String(err && err.message ? err.message : err),
        value_echoed: false,
        pretend_saved: false,
      };
    }
  });
  ipcMain.handle("bitbot:secrets:vault", async () => {
    try {
      // R-A3-6h：把「密钥到底有没有离开磁盘」一并如实带出去。
      // 渲染端据此显示「已由系统钥匙串保护」或「仍以明文存放在本机」，
      // 不许在 Linux 无 keyring 的情况下假装安全。
      const st = secretVault().status();
      let storage = null;
      try {
        // 必须把同一个 protector 传进去，否则探针永远报 mode:"file" ——
        // 「界面说密钥还在磁盘上」而实际已经进了钥匙串，同样是撒谎，方向相反而已。
        storage = inspectKeyStorage({ root: repoRoot, dataRoot, protector: resolveVaultProtector() });
      } catch (_e) {
        storage = null;
      }
      return Object.assign({}, st, { key_storage: storage });
    } catch (err) {
      return { ok: false, entries: {}, error: String(err && err.message ? err.message : err) };
    }
  });
  ipcMain.handle("bitbot:secrets:remove", async (_e, name) => {
    try {
      return secretVault().remove(name);
    } catch (err) {
      return { ok: false, removed: false, error: String(err && err.message ? err.message : err) };
    }
  });

  /** Run honest acceptance gate script; never invents PASS. */
  ipcMain.handle("bitbot:secrets:runGate", async () => {
    const script = path.join(repoRoot, "scripts/prove_cn_product_acceptance.sh");
    return await new Promise((resolve) => {
      const child = spawn("bash", [script], {
        cwd: repoRoot,
        env: process.env,
        timeout: 120000,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += String(d);
      });
      child.stderr.on("data", (d) => {
        stderr += String(d);
      });
      child.on("error", (err) => {
        resolve({
          ok: false,
          exit_code: -1,
          error: String(err && err.message ? err.message : err),
          pretend_pass: false,
        });
      });
      child.on("close", (code) => {
        resolve({
          ok: code === 0,
          exit_code: code,
          stdout: stdout.slice(0, 8000),
          stderr: stderr.slice(0, 2000),
          pretend_pass: false,
          script: "scripts/prove_cn_product_acceptance.sh",
        });
      });
    });
  });

  /** Probe current LLM config with a tiny completion (real HTTP; no pretend). */
  ipcMain.handle("bitbot:secrets:probeLlm", async () => {
    try {
      const results = await ffi.executeHostEffects(
        [{ kind: "llm_chat", command: "ping" }],
        { sessionId: "secrets-probe" },
      );
      const hit = (results || []).find((r) => r && r.kind === "llm_chat") || null;
      return {
        ok: Boolean(hit && hit.ok),
        pretend_probe: false,
        result: hit
          ? {
              ok: hit.ok,
              error: hit.error || "",
              stdout_prefix: String(hit.stdout || "").slice(0, 160),
              provider_id: hit.provider_id,
              model: hit.model,
            }
          : { ok: false, error: "no llm_chat result" },
      };
    } catch (err) {
      return {
        ok: false,
        pretend_probe: false,
        error: String(err && err.message ? err.message : err),
      };
    }
  });

  /**
   * Probe 钉钉/飞书/企微 live gates with real Host channel_send (no pretend).
   * Unarmed channels return honest residual — never invents live success.
   */
  ipcMain.handle("bitbot:secrets:probeCnChannels", async () => {
    const probes = [
      {
        id: "dingtalk",
        post: "BITBOT_DINGTALK_POST",
        addr: "dingtalk:cid-probe",
        body: "Bit Bot 渠道试连 · 钉钉",
      },
      {
        id: "feishu",
        post: "BITBOT_FEISHU_POST",
        addr: `feishu:${String(process.env.BITBOT_FEISHU_CHAT_ID || "oc_probe").trim()}`,
        body: "Bit Bot 渠道试连 · 飞书",
      },
      {
        id: "wecom",
        post: "BITBOT_WECOM_POST",
        addr: `wecom:${String(process.env.BITBOT_WECOM_TOUSER || "BitBotProbe").trim()}`,
        body: "Bit Bot 渠道试连 · 企微",
      },
    ];
    const channels = [];
    for (const p of probes) {
      if (process.env[p.post] !== "1") {
        channels.push({
          connector: p.id,
          armed: false,
          live_ok: false,
          residual: `${p.post}!=1 — Settings→凭证 勾选 live`,
          pretend_live: false,
        });
        continue;
      }
      try {
        const results = await ffi.executeHostEffects(
          [{ kind: "channel_send", command: `${p.addr} :: ${p.body}` }],
          { sessionId: "cn-probe", approved: true },
        );
        const hit =
          (results || []).find((r) => r && r.kind === "channel_send") || null;
        const live =
          Boolean(hit && hit.ok) &&
          (hit.live_post === true ||
            (hit.mode && String(hit.mode).startsWith("live")));
        channels.push({
          connector: p.id,
          armed: true,
          live_ok: live,
          mode: hit && hit.mode,
          error: (hit && hit.error) || (!hit ? "no channel_send result" : ""),
          pretend_live: false,
        });
      } catch (err) {
        channels.push({
          connector: p.id,
          armed: true,
          live_ok: false,
          error: String(err && err.message ? err.message : err),
          pretend_live: false,
        });
      }
    }
    const anyLive = channels.some((c) => c.live_ok);
    const cb = ctx.getCnInbound();
    return {
      ok: anyLive,
      pretend_probe: false,
      any_live: anyLive,
      channels,
      inbound: cb ? cb.status() : { listening: false },
    };
  });
}

module.exports = { register, resolveVaultProtector };
