/* probe_surface_shot.mjs — 把「真实界面」拍下来，用于打磨
 *
 * 不是门禁，是一把卡尺：启动 Electron（默认或 BITBOT_SURFACE=1），
 * 等首屏稳定，抓 console 错误、启动失败文案，落一张 1440×940 的截图。
 *
 * 用法：
 *   node scripts/probe_surface_shot.mjs                 # 默认界面
 *   node scripts/probe_surface_shot.mjs --surface       # v17 设计壳
 *   node scripts/probe_surface_shot.mjs --surface --out /tmp/a.png
 *   node scripts/probe_surface_shot.mjs --surface --data ./data   # 用真数据拍照（只读）
 *
 * 纪律：独立 dataRoot（tmp）+ 独立 user-data-dir，跑完关进程，绝不碰仓库 data/。
 */
import path from "path";
import fs from "fs";
import os from "os";
import { fileURLToPath } from "url";
import { createRequire } from "module";

import { resolveElectronBinary } from "./electron_bin.mjs";
import { electronLaunchEnv, electronUserDataDir, gateAppEnv } from "./electron_env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..");
const DESKTOP = path.join(REPO, "hosts/desktop");
const ELECTRON = resolveElectronBinary(DESKTOP);
const require = createRequire(path.join(DESKTOP, "package.json"));
const { _electron } = require("playwright-core");

const argv = process.argv.slice(2);
const useSurface = argv.includes("--surface");
const outArg = argv.indexOf("--out");
const dataArg = argv.indexOf("--data");
const REAL_DATA = dataArg >= 0 && argv[dataArg + 1] ? path.resolve(argv[dataArg + 1]) : "";
const OUT = outArg >= 0 && argv[outArg + 1] ? argv[outArg + 1] : "/tmp/bitbot-surface-shot.png";

const DATA = REAL_DATA || path.join(os.tmpdir(), "bitbot-probe-surface-data");
if (!REAL_DATA) {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(path.join(DATA, "desktop"), { recursive: true });
}

const env = electronLaunchEnv(
  gateAppEnv(REPO, {
    BITBOT_DATA_ROOT: DATA,
    BITBOT_NO_SECRET_SYNC: "1",
    BITBOT_DESKTOP_AUTOSTART: "0",
    ...(useSurface ? { BITBOT_SURFACE: "1" } : {}),
  }),
);

const errors = [];
const app = await _electron.launch({
  executablePath: ELECTRON,
  args: [path.join(DESKTOP, "main.js"), "--no-sandbox", "--disable-gpu",
    "--user-data-dir=" + electronUserDataDir("bb-probe-surface")],
  cwd: REPO,
  env,
  timeout: 60000,
});
const win = await app.firstWindow({ timeout: 60000 });
win.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
win.on("pageerror", (e) => errors.push("pageerror: " + e.message));

const root = await win.evaluate(() => {
  const s = document.querySelector("[data-screen]") || document.body;
  return (s.getAttribute && s.getAttribute("data-screen")) || document.body.className || "";
});
const boot = await win.evaluate(() => {
  const txt = document.body.innerText || "";
  const m = txt.match(/启动失败[：:][^\n]*/);
  return m ? m[0] : "";
});
await win.waitForTimeout(1200);
await win.setViewportSize({ width: 1440, height: 940 }).catch(() => {});
await win.screenshot({ path: OUT });

console.log(JSON.stringify({
  surface: useSurface,
  root,
  boot_failed: boot || null,
  console_errors: errors.slice(0, 8),
  shot: OUT,
}, null, 2));

await app.close();
