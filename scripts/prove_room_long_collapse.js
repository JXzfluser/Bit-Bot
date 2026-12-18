// 成员长报告折叠门禁：默认只留结论摘录，全文进 DOM，展开可见。
const fs = require("fs");
const { readUiSource } = require("./lib_ui_source"); /* 第 151 轮：主脚本外移到 app_main.js 后，按界面源文本断言统一读合并源 */
const path = require("path");
const root = path.resolve(__dirname, "..");
const html = readUiSource(root);
const css = fs.readFileSync(path.join(root, "hosts/desktop/ui_v16.css"), "utf8");

const checks = [];
function check(name, fn) { checks.push({ name, fn }); }
const has = (s, needle) => s.includes(needle);

check("L-01 短回复不折叠，避免统一包裹改变排版", () => has(html, "if (body.scrollHeight <= 520 && body.textContent.length <= 1800) return;"));
check("L-02 结论摘录从正文纯文本生成", () => has(html, 'const leadText = roomPlainSummary(body.textContent || "", 132);'));
check("L-03 全文包进 room-body-inner，不删 DOM", () => has(html, 'inner.className = "room-body-inner";') && has(html, "while (body.firstChild) inner.appendChild(body.firstChild);"));
check("L-04 结论摘录在全文之上", () => has(html, 'lead.className = "room-long-lead";') && has(html, "body.appendChild(lead);\n      body.appendChild(inner);"));
check("L-05 默认只露结论，全文收起", () => /\.room-long:not\(\.room-expanded\)\s+\.room-body-inner\s*\{[^}]*max-height:\s*0/.test(css));
check("L-06 结论最多两行", () => /\.room-long\s+\.room-long-lead\s*\{[^}]*-webkit-line-clamp:\s*2/.test(css));
check("L-07 展开后隐藏结论、显示全文", () => has(css, ".room-long.room-expanded .room-long-lead { display: none; }"));
check("L-08 展开按钮同步 aria-expanded", () => has(html, 'btn.setAttribute("aria-expanded", on ? "true" : "false");'));
check("L-09 复制仍用完整原文，不用摘录", () => has(html, "attachRoomCopyAction(el, full);"));
check("L-10 箭头只由 CSS 提供，文本里不重复", () => !has(html, 'moreLabel() + " ↓"') && has(css, 'content: "↓"'));

let pass = 0;
for (const c of checks) {
  try { c.fn(); console.log("  ✓ " + c.name); pass++; }
  catch (e) { console.log("  ✗ " + c.name); }
}
console.log("prove_room_long_collapse: PASS=" + pass + " FAIL=" + (checks.length - pass));
process.exit(pass === checks.length ? 0 : 1);
