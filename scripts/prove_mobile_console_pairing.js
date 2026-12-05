#!/usr/bin/env node
"use strict";

/**
 * 手机浏览器（/m）按「设备」配对的线。
 *
 * 背景：桌面登记过设备之后，/v1/turn 只认设备签名（ADR 0008 + B-4a）。
 * 浏览器手里只有口令，于是「健康检查通过、一发言就 401」。修法不是给浏览器
 * 开一条口令后门，而是让它和手机 App 一样：自己生成 ed25519，只把公钥交给
 * 桌面（6 位配对码换登记），之后每个回合带 x-bitbot-* 签名。
 *
 * 这条门直接起真服务、用 node 的 ed25519 走同一条路：
 *   P1 配对码 + 公钥 → 登记成功，id 由公钥派生（dev-mobile-*）
 *   P2 登记表里只有公钥（私钥永远不出设备）
 *   P3 带签名的回合被接受，机器类型来自凭证
 *   P4 只带口令（浏览器没配对时的老路）→ 401 missing_device_credential
 *   P5 签名被篡改 → 401 bad_signature
 *   P6 同一个 nonce 重放 → 401 nonce_reused
 *   P7 配对码是一次性的，第二次换 → invalid_code
 */

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const { createCnInboundServer } = require(path.join(ROOT, "hosts/shared/cn_inbound_server"));
const { createPairingCodeManager } = require(path.join(ROOT, "hosts/shared/desktop_pairing"));
const deviceKeys = require(path.join(ROOT, "hosts/shared/device_keys"));

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass += 1; console.log("ok", name); }
  else { fail += 1; console.error("FAIL", name, detail || ""); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-webpair-"));
const DEVICES_PATH = path.join(TMP, "devices.json");

function request(port, method, p, body, headers) {
  return new Promise((resolve) => {
    const payload = body == null ? null : Buffer.from(body, "utf8");
    const h = Object.assign({}, headers || {});
    if (payload) h["Content-Length"] = payload.length;
    const req = http.request(
      { host: "127.0.0.1", port, path: p, method, headers: h },
      (res) => {
        let raw = "";
        res.on("data", (c) => { raw += c; });
        res.on("end", () => {
          let parsed = {};
          try { parsed = JSON.parse(raw || "{}"); } catch (_) { parsed = {}; }
          resolve({ status: res.statusCode, body: parsed, raw });
        });
      },
    );
    req.on("error", (e) => resolve({ status: 0, body: { error: String(e) }, raw: "" }));
    if (payload) req.write(payload);
    req.end();
  });
}

/** 浏览器侧：生成 ed25519，导出公钥 PEM（私钥只在内存里，模拟 IndexedDB 里的不可导出 Key）。 */
function browserKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  return { privateKey, pem };
}

(async function main() {
  const pairing = createPairingCodeManager({ ttlMs: 10 * 60 * 1000 });
  const server = createCnInboundServer({
    repoRoot: TMP,
    port: 0,
    host: "0.0.0.0",
    devicesPath: DEVICES_PATH,
    pairingManager: pairing,
    turnToken: "legacy-browser-token",
    onTurn: async (prompt, meta) => ({
      ok: true,
      messages: [{ role: "assistant", text: "收到:" + String(prompt || "") }],
      host_results: [],
      stdout: "",
      machine_kind: meta && meta.machine_kind,
    }),
  });
  const info = await server.start();
  const port = Number(info && info.port) || server.server.address().port;

  try {
    const browser = browserKey();
    const code = pairing.issue().code;

    // ---- P1 配对码 + 公钥 → 登记 --------------------------------------
    const redeem = await request(
      port,
      "POST",
      "/v1/pair/redeem",
      JSON.stringify({
        code,
        machine_kind: "mobile",
        device_name: "浏览器控制台",
        device_public_key: browser.pem,
        omit_turn_token: true,
      }),
      { "Content-Type": "application/json" },
    );
    const devId = redeem.body && redeem.body.device && redeem.body.device.id;
    check("P1 配对码 + 公钥登记成功", redeem.status === 200 && !!devId && /^dev-mobile-/.test(devId), JSON.stringify(redeem.body).slice(0, 200));
    check(
      "P1b 浏览器拿不到共享 bearer",
      redeem.body && redeem.body.turn_token === "",
      String(redeem.body && redeem.body.turn_token).slice(0, 24),
    );

    // ---- P2 登记表只有公钥 -------------------------------------------
    const regRaw = fs.readFileSync(DEVICES_PATH, "utf8");
    const reg = JSON.parse(regRaw);
    const rec = (reg.devices || []).find((d) => d && d.id === devId);
    check(
      "P2 登记表只存公钥",
      !!rec && /BEGIN PUBLIC KEY/.test(rec.public_key_pem || "") && !/PRIVATE KEY/.test(regRaw),
      regRaw.slice(0, 160),
    );

    // ---- P3 带签名的回合被接受 ----------------------------------------
    const body = JSON.stringify({ text: "从浏览器发一条", machine_kind: "desktop", session_id: "web-test" });
    const ts = String(Date.now());
    const nonce = "web-test-" + crypto.randomBytes(6).toString("hex");
    const sig = deviceKeys.signTurn(browser.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), devId, ts, nonce, body);
    const signed = await request(port, "POST", "/v1/turn", body, {
      "Content-Type": "application/json",
      "x-bitbot-device": devId,
      "x-bitbot-timestamp": ts,
      "x-bitbot-nonce": nonce,
      "x-bitbot-signature": sig,
    });
    check(
      "P3 浏览器签名能过 /v1/turn",
      signed.status === 200 && signed.body.ok === true && signed.body.device_id === devId,
      JSON.stringify(signed.body).slice(0, 200),
    );
    check(
      "P3b 机器类型来自凭证（payload 说 desktop 也不算）",
      signed.body.machine_kind === "mobile",
      String(signed.body.machine_kind),
    );

    // ---- P4 只有口令 → 401 -------------------------------------------
    const bearerOnly = await request(port, "POST", "/v1/turn", body, {
      "Content-Type": "application/json",
      Authorization: "Bearer legacy-browser-token",
    });
    check(
      "P4 登记过设备后，浏览器口令不再够",
      bearerOnly.status === 401 &&
        (bearerOnly.body.device_error === "missing_device_credential" ||
          bearerOnly.body.error === "missing_device_credential" ||
          bearerOnly.body.error === "unauthorized"),
      JSON.stringify(bearerOnly.body).slice(0, 200),
    );

    // ---- P5 篡改签名 → 401 ------------------------------------------
    const tampered = await request(port, "POST", "/v1/turn", body, {
      "Content-Type": "application/json",
      "x-bitbot-device": devId,
      "x-bitbot-timestamp": ts,
      "x-bitbot-nonce": "tampered-nonce",
      "x-bitbot-signature": sig,
    });
    check(
      "P5 签名被篡改就拒",
      tampered.status === 401 &&
        (tampered.body.device_error === "bad_signature" || tampered.body.error === "bad_signature"),
      JSON.stringify(tampered.body).slice(0, 160),
    );

    // ---- P6 重放 nonce → 401 ----------------------------------------
    const replay = await request(port, "POST", "/v1/turn", body, {
      "Content-Type": "application/json",
      "x-bitbot-device": devId,
      "x-bitbot-timestamp": ts,
      "x-bitbot-nonce": nonce,
      "x-bitbot-signature": sig,
    });
    check(
      "P6 同一个 nonce 重放就拒",
      replay.status === 401 &&
        (replay.body.device_error === "nonce_reused" || replay.body.error === "nonce_reused"),
      JSON.stringify(replay.body).slice(0, 160),
    );

    // ---- P7 配对码一次性 ---------------------------------------------
    const again = await request(
      port,
      "POST",
      "/v1/pair/redeem",
      JSON.stringify({ code, machine_kind: "mobile", device_public_key: browser.pem }),
      { "Content-Type": "application/json" },
    );
    check("P7 配对码只能用一次", again.status === 400 && again.body.error === "invalid_code", JSON.stringify(again.body).slice(0, 160));
  } finally {
    await server.stop();
  }

  console.log("prove_mobile_console_pairing: PASS=" + pass + " FAIL=" + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("prove_mobile_console_pairing crashed:", e);
  process.exit(1);
});
