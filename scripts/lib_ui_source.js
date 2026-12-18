/* ADR 0016 P1（第 149 轮）：三语词典 WAVEG_I18N（374KB 纯数据）从 index.html
 * 内联脚本外移到 hosts/desktop/i18n_dict.js（window.__bitbotI18nDict）。
 *
 * 静态门禁按「界面源文本」断言文案 / i18n 键 / 页面标记时，读 index.html 再拼上
 * 外移的纯数据脚本（index.html 在前，按行号/偏移取代码的断言不受影响）；
 * 只量结构、行数、体积预算的门禁（prove_architecture_health 等）仍直接读 index.html。
 */
const fs = require("fs");
const path = require("path");

function readUiSource(repo) {
  const root = repo || path.resolve(__dirname, "..");
  const files = [
    path.join(root, "hosts/desktop/index.html"),
    path.join(root, "hosts/desktop/i18n_dict.js"),
  ];
  return files.filter((p) => fs.existsSync(p)).map((p) => fs.readFileSync(p, "utf8")).join("\n");
}

module.exports = { readUiSource };