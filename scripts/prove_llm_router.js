#!/usr/bin/env node
"use strict";

/**
 * prove_llm_router — 模型池 + 优先规则纯数据层（第 214 轮）。
 *
 * 现场推演：用户把 WorkBuddy / 豆包 / 千问等账号下的模型汇到一个池子，
 * 想「设为当前」或「加进某档备用顺序」；回退链必须是
 *   当前主选 → 规则内已登录模型（按顺序）→ 其余已登录模型自动兜底。
 * 未登录的不能排成备用；下架/未知 key 静默跳过；规则改动落盘 routing.json。
 *
 * 契约：
 *   R-01 catalog → 统一池：provider models/model 去重进池，key = provider::model；当前模型 current=true。
 *   R-02 链顺序：主选 → 规则内已登录备用 → 其余已登录自动；未登录排除；未知 key 跳过。
 *   R-03 三档独立：default / cheap / quality 规则互不串。
 *   R-04 mutate：add 去重/去坏 key；remove 过滤；move up/down；reset 清空；不改入参。
 *   R-05 save/load 往返：归一化；缺文件/坏文件回空规则。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const router = require("../hosts/shared/llm_router");

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 320) : "")); };
const check = (cond, m, d) => { if (cond) ok(m); else bad(m, d); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "llm-router-"));
const dataRoot = path.join(tmp, "data");

const catalog = {
  active: { provider_id: "deepseek", model: "deepseek-chat", label: "DeepSeek" },
  providers: [
    { id: "deepseek", label: "DeepSeek", model: "deepseek-chat", models: ["deepseek-chat", "deepseek-reasoner"], key_configured: true },
    { id: "qwen", label: "通义千问", model: "qwen-plus", models: ["qwen-plus"], key_configured: false },
    { id: "doubao", label: "豆包", models: ["doubao-pro"], active: true },
  ],
  routes: { routes: [{ provider: "deepseek", model: "deepseek-reasoner", source: "cache", key_configured: true }] },
};

const pool = router.poolFromCatalog(catalog);
check(pool.length === 4, "R-01 目录模型去重进池", pool.map((e) => e.key).join(","));
const cur = pool.find((e) => e.current);
check(cur && cur.provider_id === "deepseek" && cur.model === "deepseek-chat", "R-01 当前模型钉为 current", JSON.stringify(cur));
const qwen = pool.find((e) => e.provider_id === "qwen");
check(qwen && !qwen.signed_in, "R-01 未绑密钥的供应商 signed_in=false", JSON.stringify(qwen));

/* 当前模型不在目录清单里时，仍必须钉进池子并标 current（平台改名/下架场景）。 */
const poolMissing = router.poolFromCatalog({
  active: { provider_id: "agnes", model: "agnes-2.5-pro" },
  providers: [{ id: "agnes", label: "Agnes", models: ["agnes-3.0-flash"], active: true }],
  routes: { routes: [] },
});
const pinned = poolMissing.find((e) => e.model === "agnes-2.5-pro");
check(pinned && pinned.current && pinned.signed_in, "R-01 清单外的当前模型钉进池子且 current", JSON.stringify(pinned));

/* 规则：deepseek-reasoner（已登录，进备用）、qwen-plus（未登录，必须排除）、ghost（未知，跳过）。 */
const routing = router.normalizeRouting({
  version: 1,
  updated_at: 1,
  profiles: {
    default: [router.modelKey("deepseek", "deepseek-reasoner"), router.modelKey("qwen", "qwen-plus"), "ghost::x"],
    cheap: [],
    quality: [],
  },
});
const chain = router.planChain(routing, pool, { profile: "default" });
check(chain[0].role === "primary" && chain[0].model === "deepseek-chat", "R-02 链首是当前主选", JSON.stringify(chain.map((c) => c.model + ":" + c.role)));
const backup = chain.find((c) => c.role === "backup");
check(backup && backup.model === "deepseek-reasoner", "R-02 规则内已登录模型按顺序进备用", JSON.stringify(backup));
check(!chain.some((c) => c.model === "qwen-plus"), "R-02 未登录模型不进链", "qwen-plus excluded");
check(!chain.some((c) => c.key === "ghost::x"), "R-02 下架/未知 key 静默跳过", "ghost skipped");
check(chain.some((c) => c.role === "auto" && c.model === "doubao-pro"), "R-02 其余已登录模型自动兜底", "doubao-pro auto");

/* 三档独立：cheap 档挂规则，default 档不受影响。 */
const routing2 = router.normalizeRouting({
  version: 1,
  updated_at: 2,
  profiles: { default: [], cheap: [router.modelKey("deepseek", "deepseek-reasoner")], quality: [] },
});
const chainCheap = router.planChain(routing2, pool, { profile: "cheap" });
check(chainCheap.some((c) => c.model === "deepseek-reasoner" && c.role === "backup"), "R-03 cheap 档规则独立生效", JSON.stringify(chainCheap.map((c) => c.model + ":" + c.role)));
const chainDef = router.planChain(routing2, pool, { profile: "default" });
check(!chainDef.some((c) => c.role === "backup"), "R-03 default 档不受 cheap 规则影响", "no backup in default");

/* mutate：不改入参；add 去重/拒坏 key；remove 过滤；reset 清空。 */
const before = JSON.stringify(routing2);
let m = router.mutateRouting(routing2, { op: "add", profile: "quality", key: router.modelKey("doubao", "doubao-pro") });
check(m.profiles.quality.includes(router.modelKey("doubao", "doubao-pro")), "R-04 add 进规则", JSON.stringify(m.profiles.quality));
check(JSON.stringify(routing2) === before, "R-04 mutate 不改入参", "input unchanged");
m = router.mutateRouting(m, { op: "add", profile: "quality", key: router.modelKey("doubao", "doubao-pro") });
check(m.profiles.quality.length === 1, "R-04 add 去重", "dedup");
m = router.mutateRouting(m, { op: "add", profile: "quality", key: "badkey" });
check(!m.profiles.quality.some((k) => k === "badkey"), "R-04 坏 key 不进规则", "bad key rejected");
m = router.mutateRouting(m, { op: "move", profile: "quality", key: router.modelKey("doubao", "doubao-pro"), dir: "up" });
check(m.profiles.quality[0] === router.modelKey("doubao", "doubao-pro"), "R-04 move up 不越界", JSON.stringify(m.profiles.quality));
m = router.mutateRouting(m, { op: "remove", profile: "quality", key: router.modelKey("doubao", "doubao-pro") });
check(m.profiles.quality.length === 0, "R-04 remove 过滤", "removed");
m = router.mutateRouting(m, { op: "reset", profile: "cheap" });
check(m.profiles.cheap.length === 0, "R-04 reset 清空档位", "reset");

/* save/load 往返：归一化；缺文件/坏文件回空规则。 */
router.saveRouting(dataRoot, m);
const loaded = router.loadRouting(dataRoot);
check(loaded.profiles.quality.length === 0 && loaded.profiles.cheap.length === 0, "R-05 落盘往返一致", JSON.stringify(loaded.profiles));
check(router.loadRouting(path.join(tmp, "nope")).profiles.default.length === 0, "R-05 缺文件回空规则", "missing file");
fs.writeFileSync(router.routingPath(dataRoot), "{broken");
check(router.loadRouting(dataRoot).profiles.default.length === 0, "R-05 坏文件回空规则", "broken file");

console.log(`prove_llm_router: PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);
