#!/usr/bin/env node
/* prove_desktop_pack_includes.js — 打包白名单必须覆盖主进程真实 require 闭包。
 * 第 250 轮真机安装发现：electron-builder 的 build.files 是白名单，
 * 漏了 event_mirror_ref.js 会让安装版启动即抛 Cannot find module 并弹模态框卡死。
 * 开发态永远发现不了这一类缺口，所以用静态 require 闭包做门禁。
 */
"use strict";

const fs = require("fs");
const path = require("path");

const repo = path.resolve(__dirname, "..");
const desktop = path.join(repo, "hosts", "desktop");
const pkg = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8"));
const filesBlocks = (pkg.build && pkg.build.files) || [];
const desktopBlock = filesBlocks.find((b) => b && typeof b === "object" && b.from === ".");
const filter = (desktopBlock && desktopBlock.filter) || [];
const excluded = new Set(filter.filter((x) => x.startsWith("!")).map((x) => x.slice(1)));
const included = new Set(filter.filter((x) => !x.startsWith("!")));

const seen = new Set();
const usedTopLevel = new Set();
const unresolved = [];

function resolveRel(from, req) {
  const base = path.resolve(path.dirname(from), req);
  for (const cand of [base, base + ".js", base + ".json", path.join(base, "index.js")]) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  }
  return null;
}

function walk(file) {
  if (seen.has(file) || !fs.existsSync(file)) return;
  seen.add(file);
  const src = fs.readFileSync(file, "utf8");
  const re = /require\(\s*["']([^"']+)["']\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    const req = m[1];
    if (!req.startsWith(".")) continue;
    const target = resolveRel(file, req);
    if (!target) {
      // 打包态双布局 fallback 在静态闭包里必然有一支解析不到；只记录不判红。
      unresolved.push(`${req} <- ${path.relative(desktop, file)}`);
      continue;
    }
    if (path.dirname(target) === desktop && target.endsWith(".js")) {
      const rel = path.relative(desktop, target);
      if (!rel.includes(path.sep)) usedTopLevel.add(rel);
    }
    walk(target);
  }
}

walk(path.join(desktop, "main.js"));

const missing = [...usedTopLevel].filter((f) => !included.has(f) && !excluded.has(f)).sort();
/* 渲染进程：index.html 里 <script src="./x.js"> / <link href="./x.css"> 的顶层文件也必须在白名单。
 * 第 250 轮真机安装发现 avatar_palette.js 漏包 → 桌面首屏抛 avatarColorFor is not defined。
 * 这些脚本不是 require，静态 require 闭包扫不到，必须单独扫 HTML 引用。 */
const html = fs.readFileSync(path.join(desktop, "index.html"), "utf8");
const htmlMissing = [];
for (const m of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
  const ref = m[1].split("?")[0];
  if (!ref.startsWith("./")) continue;
  const rel = ref.slice(2);
  const abs = path.join(desktop, rel);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
  const includeHit = included.has(rel) || [...included].some((pat) => pat.endsWith("/**/*") && rel.startsWith(pat.slice(0, -4)));
  if (!includeHit && !excluded.has(rel)) htmlMissing.push(rel);
}
const webBlock = filesBlocks.find((b) => b && typeof b === "object" && b.from === "../web");
const checks = [];
checks.push(["P1 主进程 require 闭包已扫描", usedTopLevel.size > 0]);
checks.push(["P2 缺失模块为 0（若红，把模块名补进 hosts/desktop/package.json build.files）", missing.length === 0]);
checks.push(["P3 index.html 本地脚本/样式引用全部入包", htmlMissing.length === 0]);
checks.push(["P4 ../web 资源块存在（runtime_server 读 ../web/mobile.html）", !!webBlock]);

let fails = 0;
for (const [name, ok] of checks) {
  if (!ok) fails += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
}
if (missing.length) console.log("   missing:" + " " + missing.join(", "));
if (htmlMissing.length) console.log("   html missing: " + htmlMissing.join(", "));
console.log(`\n[prove_desktop_pack_includes] ${checks.length - fails}/${checks.length} pass`);
process.exit(fails ? 1 : 0);