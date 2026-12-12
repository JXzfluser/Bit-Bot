#!/usr/bin/env node
"use strict";

/**
 * prove_provider_hints —— 「模型服务出错」说人话的归因（2026-12-05）
 *
 * 缘起：真跑时 agnes-2.5-pro-alpha 回 403，归档里写成「密钥被拒」。
 * 同一把 key 的 agnes-3.0-flash 当天 215 次正常 —— 提示指错了方向，
 * 用户去换 key 也修不好。
 *
 * 判据：
 *   H1 403 + 「模型/权限」正文 ⇒ provider_model_forbidden（让换模型，不是换 key）
 *   H2 403 + 「invalid api key」正文 ⇒ provider_key_rejected（这才是 key 的事）
 *   H3 402 ⇒ provider_out_of_balance（余额）
 *   H4 503 ⇒ provider_unavailable
 *   H5 403 的两种归因**不能**是同一个 code
 */
const { __llmProviderHint: hint } = require("../hosts/shared/host_ffi");

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log("ok", name); }
  else { fail += 1; console.error("FAIL", name, detail || ""); }
};

const a = hint(403, "model not allowed for this key", "agnes");
check("H1 403 模型无权限 ⇒ provider_model_forbidden", a && a.code === "provider_model_forbidden", JSON.stringify(a));
check("H1b 话说的是换模型，不是换 key", /换一个模型/.test(String(a && a.message)), String(a && a.message));

const b = hint(403, "invalid api key", "agnes");
check("H2 403 密钥无效 ⇒ provider_key_rejected", b && b.code === "provider_key_rejected", JSON.stringify(b));

const c = hint(402, "insufficient balance", "deepseek");
check("H3 402 ⇒ provider_out_of_balance", c && c.code === "provider_out_of_balance", JSON.stringify(c));

const d = hint(503, "upstream unavailable", "agnes");
check("H4 503 ⇒ provider_unavailable", d && d.code === "provider_unavailable", JSON.stringify(d));

check("H5 两种 403 归因不同", a.code !== b.code, a.code + " vs " + b.code);

console.log("prove_provider_hints: PASS=" + pass + " FAIL=" + fail);
process.exit(fail ? 1 : 0);
