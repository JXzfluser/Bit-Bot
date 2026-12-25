/* ADR 0016 P1（第 149 轮）：三语词典 WAVEG_I18N（374KB 纯数据）从 index.html
 * 内联脚本外移到 hosts/desktop/i18n_dict.js（window.__bitbotI18nDict）。
 *
 * 静态门禁按「界面源文本」断言文案 / i18n 键 / 页面标记时，读 index.html 再拼上
 * 外移的纯数据脚本（index.html 在前，按行号/偏移取代码的断言不受影响）；
 * 只量结构、行数、体积预算的门禁（prove_architecture_health 等）仍直接读 index.html。
 *
 * P0-1（2026-12-18 起）：界面资产（样式表）的**唯一声明处**是 index.html 的
 * <link rel="stylesheet">。以前门禁各自硬编码 `ui_chrome.css + ui_components.css`
 * 的拼接，规则从一处搬到另一处就得逐个改门禁（上一轮搬 <style> 时改了 14 个脚本）。
 * 新门禁要读"全部界面样式"时用 `readUiCss(repo)`，别再审文件名清单；
 * 搬样式只改 index.html 的引用即可。
 */
const fs = require("fs");
const path = require("path");

const DESKTOP_REL = "hosts/desktop";

/* 第 151 轮：index.html 里约 25,900 行主脚本外移到 app_main.js（经典脚本，同位置同步加载）。
 * 界面源文本仍然 = 这些文件按加载顺序拼接，按文本断言的门禁不用改。 */
function readUiSource(repo) {
  const root = repo || path.resolve(__dirname, "..");
  const files = [
    path.join(root, "hosts/desktop/index.html"),
    path.join(root, "hosts/desktop/i18n_dict.js"),
    path.join(root, "hosts/desktop/app_main.js"),
  ];
  /* 第 152 轮：index.html 里最后三个内联功能块拆到 features/ 下的模块。
   * 目录内所有 .js 按文件名排序拼上 —— 以后新增 feature 文件，门禁自动覆盖到。 */
  const featDir = path.join(root, "hosts/desktop/features");
  if (fs.existsSync(featDir)) {
    for (const name of fs.readdirSync(featDir).filter((f) => f.endsWith(".js")).sort()) {
      files.push(path.join(featDir, name));
    }
  }
  return files.filter((p) => fs.existsSync(p)).map((p) => fs.readFileSync(p, "utf8")).join("\n");
}

/** index.html 里 <link rel="stylesheet"> 的 href 列表（按出现顺序，去掉 query/hash）。 */
function stylesheetHrefs(html) {
  const out = [];
  const re = /<link\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?stylesheet\b/i.test(tag)) continue;
    const hm = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!hm) continue;
    const href = hm[1].split(/[?#]/)[0].trim();
    if (!href || /^(https?:|data:|blob:|about:)/i.test(href)) continue;
    /* vendor/（marked/dompurify 等第三方）与 fonts/（@font-face）不是界面样式，
       混进来只会误伤按文本做的断言。 */
    if (/^(\.\/)?(vendor|fonts)\//.test(href)) continue;
    out.push(href);
  }
  return out;
}

/** 界面样式文件（绝对路径，按 index.html 的加载顺序）。 */
function uiStylesheetFiles(repo) {
  const root = repo || path.resolve(__dirname, "..");
  const htmlPath = path.join(root, DESKTOP_REL, "index.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  const out = [];
  for (const href of stylesheetHrefs(html)) {
    const full = path.resolve(path.join(root, DESKTOP_REL), href);
    if (fs.existsSync(full)) out.push(full);
  }
  return out;
}

/** 全部界面样式拼成一份文本（按加载顺序 —— 后面的覆盖前面的）。 */
function readUiCss(repo) {
  return uiStylesheetFiles(repo).map((p) => fs.readFileSync(p, "utf8")).join("\n");
}

module.exports = { readUiSource, stylesheetHrefs, uiStylesheetFiles, readUiCss };
