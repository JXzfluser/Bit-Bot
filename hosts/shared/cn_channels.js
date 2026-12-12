"use strict";

/**
 * 国内三渠道的「liveness 门控」—— 桌面与服务端同一份判定。
 *
 * 判的是「能不能真发」，不是「填没填东西」：POST 开关必须显式 =1，
 * 且至少有一把渠道凭证；否则就是 draft_only，并把缺什么写在 residual 里。
 * 这条口径曾经只活在桌面的 IPC 里，服务端要报同样的状态只能抄。
 */

function cnChannelGate(name, postEnv, credEnvs, env) {
  const e = env || process.env;
  const postOn = e[postEnv] === "1";
  const creds = {};
  let anyCred = false;
  for (const k of credEnvs) {
    const present = Boolean(String(e[k] || "").trim());
    creds[k] = present;
    if (present) anyCred = true;
  }
  const live_ready = postOn && anyCred;
  return {
    connector: name,
    post_env: postEnv,
    post_enabled: postOn,
    credentials: creds,
    live_ready,
    mode: live_ready ? "live_gated" : "draft_only",
    residual: live_ready
      ? null
      : !postOn
        ? `${postEnv}!=1`
        : "missing channel credential env",
  };
}


function buildCnChannels(env) {
  const e = env || process.env;
  return [
    cnChannelGate("dingtalk", "BITBOT_DINGTALK_POST", ["BITBOT_DINGTALK_WEBHOOK", "BITBOT_DINGTALK_TOKEN"], e),
    cnChannelGate("feishu", "BITBOT_FEISHU_POST", ["BITBOT_FEISHU_TOKEN", "BITBOT_FEISHU_CHAT_ID"], e),
    cnChannelGate("wecom", "BITBOT_WECOM_POST", ["BITBOT_WECOM_TOKEN", "BITBOT_WECOM_AGENT_ID", "BITBOT_WECOM_TOUSER"], e),
  ];
}

module.exports = { cnChannelGate, buildCnChannels };
