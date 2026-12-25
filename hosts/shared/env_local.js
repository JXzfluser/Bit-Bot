"use strict";

/**
 * 凭证落盘 —— 桌面宿主与运行时服务共用一份。
 *
 * 为什么必须共享：这里有一个已经踩过的坑（04ae49b7）。写凭证之后**不能**整份
 * 重载 .env.local 覆盖 process.env：`upsert` 只把这一批键精确写进进程 env，
 * 任何「顺手 loadEnvFiles({overwrite:true})」都会把文件里所有键重新盖一遍，
 * 把启动器/夹具显式给过的值（比如门禁里切的 provider key）改成文件里的旧值。
 * 服务端如果自己抄一份，同一个坑会以「服务会串用旧密钥」的形式再踩一次。
 *
 * 本模块不碰 Electron：文件路径由调用方决定（源码跑是 hosts/desktop/.env.local，
 * 打包后在 userData，服务端可用 BITBOT_ENV_LOCAL 指定）。
 */

const fs = require("fs");

const ALLOWED_SECRET_KEYS = new Set([
  "BITBOT_LLM_API_KEY",
  "BITBOT_LLM_BASE_URL",
  "BITBOT_LLM_MODEL",
  "BITBOT_LLM_PROVIDER",
  "BITBOT_LLM_QWEN_API_KEY",
  "BITBOT_LLM_MOONSHOT_API_KEY",
  "BITBOT_LLM_MINIMAX_API_KEY",
  /* Agnes AI（OpenAI 兼容，https://apihub.agnes-ai.com/v1）。 */
  "BITBOT_LLM_AGNES_API_KEY",
  "BITBOT_LLM_AGNES_BASE_URL",
  "BITBOT_LLM_AGNES_MODEL",
  /* 微信公众号（G-32）：草稿/发布/图文数据都走官方接口，AppID+Secret 是唯一凭据。
     没配也能跑内容链路，只是发布与取数退成「干跑 + 人工粘贴」。 */
  "BITBOT_WX_MP_APPID",
  "BITBOT_WX_MP_SECRET",
  "BITBOT_WX_MP_DRY_RUN",
  // Replica C6: real web search (Tavily / Brave). Same open-config rule —
  // the user owns the key, it lands in gitignored .env.local and hot reloads.
  "BITBOT_SEARCH_PROVIDER",
  "BITBOT_SEARCH_API_KEY",
  "BITBOT_SEARCH_API_BASE",
  "BITBOT_DINGTALK_POST",
  "BITBOT_DINGTALK_WEBHOOK",
  "BITBOT_DINGTALK_TOKEN",
  "BITBOT_DINGTALK_APP_SECRET",
  "BITBOT_TURN_TOKEN",
  "BITBOT_FEISHU_POST",
  "BITBOT_FEISHU_TOKEN",
  "BITBOT_FEISHU_ENCRYPT_KEY",
  "BITBOT_FEISHU_VERIFICATION_TOKEN",
  "BITBOT_FEISHU_CHAT_ID",
  "BITBOT_WECOM_POST",
  "BITBOT_WECOM_TOKEN",
  "BITBOT_WECOM_CALLBACK_TOKEN",
  "BITBOT_WECOM_AGENT_ID",
  "BITBOT_WECOM_TOUSER",
  "BITBOT_CONTENT_MODERATION",
  "BITBOT_ICP_FILING",
  "BITBOT_ALGORITHM_FILING",
  "BITBOT_UPDATE_FEED_URL",
]);

/* 第 220 轮：自定义 / 本机授权接入的 provider（id 如 iflow-local、ollama-local）由 host_ffi
   生成 env_key = BITBOT_LLM_<ID>_API_KEY；这里按命名空间放行，白名单仍挡住无关键。 */
const DYNAMIC_LLM_KEY_RE = /^BITBOT_LLM_[A-Z][A-Z0-9_]*_(API_KEY|BASE_URL|MODEL)$/;

function isAllowedSecretKey(k) {
  const key = String(k || "").trim();
  return ALLOWED_SECRET_KEYS.has(key) || DYNAMIC_LLM_KEY_RE.test(key);
}

function maskSecret(v) {
  const s = String(v || "");
  if (!s) return { present: false, masked: "" };
  if (s.length <= 4) return { present: true, masked: "****" };
  return { present: true, masked: "****" + s.slice(-4) };
}


/**
 * @param {{file:string, allowedKeys:Set<string>, parse:(file:string)=>Record<string,string>}} o
 */
function createEnvLocalStore(o) {
  const envFile = o.file;
  const ALLOWED_SECRET_KEYS = o.allowedKeys;
  const parseEnvFile = o.parse;

  /** Upsert keys into hosts/desktop/.env.local and process.env (hot reload). */
    function upsert(patch) {
    const incoming = patch && typeof patch === "object" ? patch : {};
    const applied = [];
    // 先只把这一批**操作**攒下来，落盘前再读一次文件。
    // 为什么：以前是「进函数读一次 → 改内存 map → 整文件写回」。两次保存挨得很近
    // （比如刚清掉一把密钥、界面又顺手写了 BITBOT_LLM_PROVIDER）时，后写的那次拿
    // 的是旧快照，会把刚删掉的密钥整行写回去——用户看到「清除了它还自己回来」。
    const ops = [];
    for (const [rawK, rawV] of Object.entries(incoming)) {
      const k = String(rawK || "").trim();
      if (!isAllowedSecretKey(k)) {
        return {
          ok: false,
          error: `key not allowed: ${k}`,
          pretend_saved: false,
        };
      }
      const v = rawV === null || rawV === undefined ? "" : String(rawV).trim();
      ops.push([k, v]);
      applied.push(k);
    }
    const current = parseEnvFile(envFile);
    for (const [k, v] of ops) {
      if (v === "") {
        delete current[k];
        delete process.env[k];
      } else {
        current[k] = v;
        process.env[k] = v;
      }
    }
    const header =
      "# Bit Bot Desktop secrets — gitignored; never commit.\n" +
      "# Written by Desktop Settings (product path).\n";
    const body = Object.keys(current)
      .sort()
      .map((k) => `${k}=${current[k]}`)
      .join("\n");
    try {
      fs.writeFileSync(
        envFile,
        header + (body ? body + "\n" : ""),
        { mode: 0o600 },
      );
    } catch (err) {
      /* 写不进去必须回一句人话，而不是把主进程炸掉。装机后只读/权限异常时
         Settings 会拿到 ok:false + env_local_unwritable，用户知道该去哪儿看；
         热加载部分（process.env）仍已生效，本次会话可用。 */
      return {
        ok: false,
        error: "env_local_unwritable",
        path: envFile,
        applied,
        pretend_saved: false,
        detail: err && err.message ? err.message : String(err),
      };
    }
    return {
      ok: true,
      path: envFile,
      applied,
      pretend_saved: false,
    };
  }


  return { path: envFile, upsert };
}

const SECRET_STATUS_KEYS = [
    "BITBOT_LLM_API_KEY",
    "BITBOT_LLM_BASE_URL",
    "BITBOT_LLM_MODEL",
    // 凭证页的「接入方式」用 provider_id + base 反推下拉框，
    // 所以这个键要在 status 里回读（写路径本来就在 ALLOWED_SECRET_KEYS 里）。
    "BITBOT_LLM_PROVIDER",
    "BITBOT_LLM_QWEN_API_KEY",
    "BITBOT_LLM_MOONSHOT_API_KEY",
    "BITBOT_SEARCH_PROVIDER",
    "BITBOT_SEARCH_API_KEY",
    "BITBOT_SEARCH_API_BASE",
    "BITBOT_DINGTALK_POST",
    "BITBOT_DINGTALK_WEBHOOK",
    "BITBOT_DINGTALK_TOKEN",
    // 群机器人「加签」密钥：写路径早就在白名单里，但 status 不回读，
    // 于是卡里永远显示「未配置」，用户只能去终端手改 .env.local。
    "BITBOT_DINGTALK_APP_SECRET",
    "BITBOT_FEISHU_POST",
    "BITBOT_FEISHU_TOKEN",
    "BITBOT_FEISHU_CHAT_ID",
    // 飞书事件订阅的两把回调密钥（Encrypt Key / Verification Token）同上：
    // 内网穿透 / 事件订阅要用，写路径可用，读路径漏了。
    "BITBOT_FEISHU_ENCRYPT_KEY",
    "BITBOT_FEISHU_VERIFICATION_TOKEN",
    "BITBOT_WECOM_POST",
    "BITBOT_WECOM_TOKEN",
    // 企微「接收事件服务器」的回调 Token，同上。
    "BITBOT_WECOM_CALLBACK_TOKEN",
    "BITBOT_WECOM_AGENT_ID",
    "BITBOT_WECOM_TOUSER",
    "BITBOT_ICP_FILING",
    "BITBOT_ALGORITHM_FILING",
    "BITBOT_CONTENT_MODERATION",
    "BITBOT_UPDATE_FEED_URL",
  ];

module.exports = { ALLOWED_SECRET_KEYS, isAllowedSecretKey, SECRET_STATUS_KEYS, maskSecret, createEnvLocalStore };
