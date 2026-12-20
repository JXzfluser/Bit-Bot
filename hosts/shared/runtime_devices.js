"use strict";

/**
 * runtime_devices.js — 运行时上的「设备令牌」。
 *
 * 为什么不是复用 ADR 0008 的 ed25519：
 *   那一套是给 /v1/turn 的签名合同，签名要盖住方法名/参数/时间戳/nonce，整条
 *   链路都得改；而眼下的问题是「手机丢一把 token = 整机可写、还不能单独吊销」。
 *   先用**一设备一令牌 + 作用域 + 哈希落盘**把这三件事解决掉，签名留到公网
 *   可达之前再上 —— 不是忘了，是分两步走。
 *
 * 口径：
 *   - 管理令牌 = 环境变量 BITBOT_RUNTIME_TOKEN（启动时要的那把），**不进文件**；
 *   - 设备令牌 = 这里签发，`bbd_` 前缀，明文只在签发那一次返回；
 *   - 磁盘上只存 sha256：备份泄漏不等于令牌泄漏；
 *   - 作用域只有 read / write；写方法没有 write 作用域一律 403，不靠前端自觉；
 *   - 吊销 = 一行标记，只影响那一台。
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const VERSION = 1;
const SCOPES = ["read", "write"];

function nowIso() {
  return new Date().toISOString();
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

function createDeviceStore(opts) {
  const o = opts || {};
  const file = String(o.file || "");
  if (!file) throw new Error("device_store_file_required");
  /* last_seen 只在内存里更新：每来一个请求就写一次盘，等于给整台机器加了个
     写热点，而它只是「这台设备大概什么时候还活着」的展示信息。 */
  const seen = new Map();

  function read() {
    try {
      if (!fs.existsSync(file)) return { version: VERSION, devices: [] };
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const list = Array.isArray(raw && raw.devices) ? raw.devices : [];
      return { version: VERSION, devices: list.filter((d) => d && typeof d === "object") };
    } catch (_) {
      /* 读坏了不能当成「没有任何设备」——那样会静默放大权限。交给调用方报错。 */
      throw new Error("device_store_unreadable");
    }
  }

  function write(state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, devices: state.devices }, null, 2), "utf8");
    fs.renameSync(tmp, file);
  }

  function issue(payload) {
    const p = payload || {};
    const name = String(p.name || "").trim().slice(0, 60) || "未命名设备";
    const want = Array.isArray(p.scopes) && p.scopes.length ? p.scopes : ["read"];
    const scopes = [...new Set(want.map((s) => String(s || "").trim()).filter((s) => SCOPES.includes(s)))];
    if (!scopes.length) return { ok: false, error: "unknown_scope", allowed: SCOPES };
    const state = read();
    const id = "dev-" + crypto.randomBytes(5).toString("hex");
    const token = "bbd_" + crypto.randomBytes(24).toString("hex");
    const row = {
      id,
      name,
      scopes,
      token_sha256: hashToken(token),
      created_at: nowIso(),
    };
    state.devices.push(row);
    write(state);
    /* 明文只在这里出现一次：之后连宿主自己都读不回来。 */
    return { ok: true, id, name, scopes, token, note: "令牌只显示这一次，丢了就吊销重发" };
  }

  function findByToken(token) {
    const t = String(token || "");
    if (!t.startsWith("bbd_")) return null;
    let state;
    try {
      state = read();
    } catch (_) {
      return null;
    }
    const h = hashToken(t);
    for (const d of state.devices) {
      if (d.revoked_at) continue;
      if (String(d.token_sha256 || "") === h) {
        seen.set(d.id, nowIso());
        return { id: d.id, name: d.name, scopes: Array.isArray(d.scopes) ? d.scopes : [] };
      }
    }
    return null;
  }

  function list() {
    const state = read();
    return {
      ok: true,
      devices: state.devices.map((d) => ({
        id: d.id,
        name: d.name,
        scopes: d.scopes || [],
        created_at: d.created_at || "",
        last_seen_at: seen.get(d.id) || d.last_seen_at || "",
        revoked_at: d.revoked_at || "",
        revoked: Boolean(d.revoked_at),
        revoked_by: d.revoked_by || "",
        revoked_by_role: d.revoked_by_role || "",
      })),
    };
  }

  function revoke(id, meta) {
    const target = String(id || "").trim();
    if (!target) return { ok: false, error: "device_id_required" };
    const state = read();
    const hit = state.devices.find((d) => d.id === target);
    if (!hit) return { ok: false, error: "device_not_found" };
    if (!hit.revoked_at) {
      hit.revoked_at = nowIso();
      const m = meta && typeof meta === "object" ? meta : {};
      hit.revoked_by = String(m.by || "").trim().slice(0, 80);
      hit.revoked_by_role = String(m.byRole || "").trim().slice(0, 20);
      write(state);
    }
    seen.delete(target);
    return { ok: true, id: target, revoked_at: hit.revoked_at };
  }

  return { file, issue, findByToken, list, revoke, hashToken, scopes: SCOPES.slice() };
}

module.exports = { createDeviceStore, hashToken, SCOPES };
