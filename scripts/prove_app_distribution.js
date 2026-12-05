"use strict";

/**
 * prove_app_distribution.js — 手机上那个「下载 APK」到底是不是真包。
 *
 * 钉四件事：
 *   ① /app 是 200，并且**如实**说了签名类型与「桌面托管、断线就下不了」；
 *   ② /app.apk 的字节数 = 清单里的 size，sha256 对得上（防中间层换包）；
 *   ③ /app/update.json 的 version / version_code 来自构建产物自己的 metadata；
 *   ④ 没有构建产物时，/app.apk 与清单都 404，页面不假装能下。
 *
 * 用临时 repo + 一个假 APK 跑，不依赖 Android SDK。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const { createCnInboundServer } = require(path.join(ROOT, "hosts/shared/cn_inbound_server"));
const { createPairingCodeManager } = require(path.join(ROOT, "hosts/shared/desktop_pairing"));

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass += 1;
    console.log("ok", name);
  } else {
    fail += 1;
    console.error("FAIL", name, detail == null ? "" : detail);
  }
};

function request(port, method, p) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: p }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        let body = null;
        try {
          body = JSON.parse(buf.toString("utf8"));
        } catch (_) {
          body = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, buf, body });
      });
    });
    req.on("error", (e) => resolve({ status: 0, error: String(e && e.message || e) }));
    req.end();
  });
}

const APK_BYTES = Buffer.concat([
  Buffer.from("PK\u0003\u0004 fake-apk-for-gate\n"),
  crypto.randomBytes(4096),
]);
const APK_SHA = crypto.createHash("sha256").update(APK_BYTES).digest("hex");

function makeRepo(withApk) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-appdist-"));
  if (withApk) {
    const dir = path.join(tmp, "hosts", "android", "BitBotHost", "app", "build", "outputs", "apk", "universal", "debug");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "app-universal-debug.apk"), APK_BYTES);
    fs.writeFileSync(
      path.join(dir, "output-metadata.json"),
      JSON.stringify({
        version: 3,
        artifactType: { type: "APK" },
        applicationId: "com.bitbot.host.debug",
        variantName: "universalDebug",
        elements: [{ type: "SINGLE", versionCode: 7, versionName: "0.2.2", outputFile: "app-universal-debug.apk" }],
      }),
    );
  }
  return tmp;
}

async function startServer(repo) {
  const server = createCnInboundServer({
    repoRoot: repo,
    port: 0,
    host: "127.0.0.1",
    devicesPath: path.join(repo, "devices.json"),
    pairingManager: createPairingCodeManager(),
    turnToken: "gate-token",
    onTurn: async () => ({ ok: true, messages: [], host_results: [] }),
  });
  const info = await server.start();
  const port = Number(info && info.port) || server.server.address().port;
  return { server, port };
}

(async () => {
  /* ── 有构建产物 ─────────────────────────────────────────────────── */
  {
    const repo = makeRepo(true);
    const { server, port } = await startServer(repo);
    try {
      const page = await request(port, "GET", "/app");
      const html = page.buf.toString("utf8");
      check(
        "A1 /app 200 且按钮带真实版本与体积",
        page.status === 200 && html.includes("0.2.2") && html.includes("下载 APK"),
        "status=" + page.status,
      );
      check(
        "A2 安装页的签名说法跟着真证书走（不按目录名猜）",
        /Android Debug 密钥/.test(html) || /未能核对这个包的签名/.test(html),
      );
      check(
        "A3 安装页说清「桌面托管、断线就下不了」",
        /桌面关掉/.test(html) && /隧道断开/.test(html) && /静态托管/.test(html),
      );

      const apk = await request(port, "GET", "/app.apk");
      check(
        "A4 /app.apk 字节数 = 清单 size",
        apk.status === 200 &&
          Number(apk.headers["content-length"]) === APK_BYTES.length &&
          apk.buf.length === APK_BYTES.length &&
          apk.buf.equals(APK_BYTES),
        "status=" + apk.status + " len=" + apk.buf.length,
      );
      check(
        "A5 下载文件名带版本与渠道（别再是一个无信息 apk）",
        /BitBot-0\.2\.2-debug\.apk/.test(String(apk.headers["content-disposition"] || "")),
        String(apk.headers["content-disposition"] || ""),
      );
      const head = await request(port, "HEAD", "/app.apk");
      check("A6 HEAD 只回头不回正文", head.status === 200 && head.buf.length === 0, "status=" + head.status);

      const manifest = await request(port, "GET", "/app/update.json");
      check(
        "A7 清单的版本/渠道/sha256 与真包一致，签名没核对就说 unknown",
        manifest.status === 200 &&
          manifest.body &&
          manifest.body.ok === true &&
          manifest.body.version === "0.2.2" &&
          manifest.body.version_code === 7 &&
          manifest.body.channel === "debug" &&
          manifest.body.signed === "unknown" &&
          manifest.body.size === APK_BYTES.length &&
          manifest.body.sha256 === APK_SHA,
        JSON.stringify(manifest.body).slice(0, 300),
      );
      check(
        "A8 清单自己不装成更新源：hosted_by=desktop 且给的是相对 url",
        manifest.body.hosted_by === "desktop" && manifest.body.url === "/app.apk",
      );
    } finally {
      await server.stop();
    }
  }

  /* ── 没有构建产物：不许假装 ─────────────────────────────────────── */
  {
    const repo = makeRepo(false);
    const { server, port } = await startServer(repo);
    try {
      const page = await request(port, "GET", "/app");
      const html = page.buf.toString("utf8");
      const apk = await request(port, "GET", "/app.apk");
      const manifest = await request(port, "GET", "/app/update.json");
      check(
        "A9 没构建过：页面仍 200，但按钮说「还没构建」",
        page.status === 200 && /还没构建/.test(html),
      );
      check(
        "A10 没构建过：/app.apk 与清单都 404 android_apk_not_built",
        apk.status === 404 && apk.body && apk.body.error === "android_apk_not_built" &&
          manifest.status === 404 && manifest.body && manifest.body.error === "android_apk_not_built",
        JSON.stringify({ apk: apk.status, manifest: manifest.status }),
      );
    } finally {
      await server.stop();
    }
  }

  console.log("prove_app_distribution: PASS=" + pass + " FAIL=" + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("prove_app_distribution 崩了：", e && e.stack || e);
  process.exit(1);
});
