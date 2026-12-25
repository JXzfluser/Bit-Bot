"use strict";

/**
 * ipc/llm_session.js — 个人实验模式 · 会话凭据导入 IPC 域（第 228 轮）。
 *
 * 通道：bitbot:llm:experimental
 *   无 action                         → { ok, enabled, risk_accepted_at, imports:[...] }
 *   action { op:"enable", accept_risk:true } → 打开风险闸门（未确认风险直接拒绝）
 *   action { op:"disable" }           → 关闭实验模式（已导入的 provider 保留，可逐条移除）
 *   action { op:"import", label, base_url, model, token, models? }
 *                                     → 组装普通 provider + 写 .env.local + 记导入记录
 *   action { op:"remove", id }        → 移出 provider、清 .env.local 里的 key、删记录
 *
 * 红线：不破解加密信封、不读应用沙箱 Cookie、不内置平台私有接口；token 只进
 * .env.local 与本次回包校验，data/ 里的导入记录只有掩码尾 4 位。
 */

const fs = require("fs");
const path = require("path");
const llmSessionImport = require("../../shared/llm_session_import");

function providersPath(dataRoot) {
  return path.join(String(dataRoot || ""), "llm", "providers.json");
}

function readProviderIds(dataRoot) {
  try {
    const raw = JSON.parse(fs.readFileSync(providersPath(dataRoot), "utf8"));
    const list = raw && Array.isArray(raw.providers) ? raw.providers : [];
    return list.map((p) => String((p && p.id) || "")).filter(Boolean);
  } catch (_) {
    return [];
  }
}

function removeProviderRow(dataRoot, providerId) {
  const want = String(providerId || "").toLowerCase();
  const file = providersPath(dataRoot);
  try {
    if (!fs.existsSync(file)) return false;
    const cat = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!cat || !Array.isArray(cat.providers)) return false;
    const next = cat.providers.filter((x) => String((x && x.id) || "").toLowerCase() !== want);
    if (next.length === cat.providers.length) return false;
    const tmp = file + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(Object.assign({}, cat, { providers: next }), null, 2));
    fs.renameSync(tmp, file);
    return true;
  } catch (_) {
    return false;
  }
}

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const dataRoot = ctx.dataRoot || "";

  const view = () => {
    const exp = llmSessionImport.loadExperimental(dataRoot);
    return {
      ok: true,
      enabled: exp.enabled,
      risk_accepted_at: exp.risk_accepted_at,
      imports: llmSessionImport.listImports(dataRoot),
      pretend_ready: false,
    };
  };

  ipcMain.handle("bitbot:llm:experimental", async (_e, payload) => {
    try {
      const p = payload && typeof payload === "object" ? payload : {};
      const action = p.action || null;
      if (!action) return view();

      if (action.op === "enable") {
        const r = llmSessionImport.enableExperimental(dataRoot, { acceptRisk: action.accept_risk === true });
        if (!r.ok) return Object.assign({}, r, view(), { ok: false });
        return view();
      }

      if (action.op === "disable") {
        llmSessionImport.disableExperimental(dataRoot);
        return view();
      }

      if (action.op === "import") {
        const existing = readProviderIds(dataRoot);
        const prepared = llmSessionImport.prepareImport(dataRoot, action, { existingProviderIds: existing });
        if (!prepared.ok) return Object.assign({}, prepared, view(), { ok: false });

        const prov = prepared.provider;
        if (!ctx.ffi || typeof ctx.ffi.upsertLlmProvider !== "function") {
          return Object.assign({ ok: false, error: "host_too_old", error_code: "host_too_old" }, view());
        }
        const upserted = ctx.ffi.upsertLlmProvider({
          id: prov.id,
          label: prov.label,
          base_url: prov.base_url,
          model: prov.model,
          models: prov.models,
        });
        if (!upserted || upserted.ok === false) {
          return Object.assign(
            { ok: false, error: (upserted && upserted.error) || "upsert_failed", error_code: "upsert_failed" },
            view()
          );
        }
        try {
          if (typeof ctx.upsertEnvLocal !== "function") throw new Error("env_local_unavailable");
          const saved = ctx.upsertEnvLocal({ [prov.env_key]: prov.api_key });
          if (saved && saved.ok === false) throw new Error(saved.error || "env_local_unwritable");
        } catch (err) {
          removeProviderRow(dataRoot, prov.id);
          return Object.assign(
            { ok: false, error: String((err && err.message) || err), error_code: "env_local_unwritable" },
            view()
          );
        }
        const rec = llmSessionImport.recordImport(dataRoot, prepared.record);
        if (!rec.ok) {
          removeProviderRow(dataRoot, prov.id);
          try { ctx.upsertEnvLocal({ [prov.env_key]: "" }); } catch (_) { /* ignore */ }
          return Object.assign({ ok: false, error_code: "record_failed", error: "record failed" }, view());
        }
        return Object.assign({ ok: true, import: rec.record, provider_id: prov.id }, view());
      }

      if (action.op === "remove") {
        const id = String(action.id || "").trim().toLowerCase();
        const rec = llmSessionImport.listImports(dataRoot).find((x) => x.id === id);
        const removed = llmSessionImport.removeImport(dataRoot, id);
        if (!removed.ok) return Object.assign({}, removed, view(), { ok: false });
        removeProviderRow(dataRoot, removed.record.provider_id);
        try {
          if (typeof ctx.upsertEnvLocal === "function") ctx.upsertEnvLocal({ [removed.record.env_key]: "" });
        } catch (_) { /* ignore */ }
        return Object.assign({ ok: true, id, provider_id: rec ? rec.provider_id : removed.record.provider_id }, view());
      }

      return Object.assign({ ok: false, error_code: "unknown_action", error: "unknown action" }, view());
    } catch (err) {
      return Object.assign({ ok: false, error: String((err && err.message) || err) }, view());
    }
  });
}

module.exports = { register };
