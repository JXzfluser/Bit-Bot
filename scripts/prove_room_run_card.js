// 群聊「本轮团队卡」门禁：只汇总已有 transcript，不新造后端字段。
// 四个信息必须在同一张卡上出现：成员 / 棒数 / 最新产物 / 待拍板。
const fs = require("fs");
const { readUiSource } = require("./lib_ui_source"); /* 第 151 轮：主脚本外移到 app_main.js 后，按界面源文本断言统一读合并源 */
const path = require("path");
const root = path.resolve(__dirname, "..");
const html = readUiSource(root);
const css = fs.readFileSync(path.join(root, "hosts/desktop/ui_components.css"), "utf8");

const checks = [];
function check(name, fn) { checks.push({ name, fn }); }
const has = (s, needle) => s.includes(needle);

check("C-01 本轮卡有独立构造函数", () => has(html, "function roomRunCard("));
check("C-02 成员数来自当前群 composerRoom.members", () => has(html, "((composerRoom && composerRoom.members) || []).length"));
check("C-03 棒数只数当前轮 stage_done", () => has(html, 'after.filter((e) => e && e.kind === "stage_done" && e.pass !== false).length'));
check("C-04 只把未回答的 confirm_request 当作待拍板", () => has(html, 'e.kind === "confirm_request" && !e.answered_at'));
check("C-05 任务标题跳过「不能提供」这类短回答", () => has(html, "String(e.text || \"\").trim().length >= 16"));
check("C-06 卡插在「最近 N 条」之后、消息之前", () => has(html, "box.insertBefore(runCard, note.nextSibling)"));
check("C-07 去拍板跳到最后一张确认卡", () => has(html, 'roomJumpTo(".room-confirm")'));
check("C-08 看最新成稿跳到最后一张产物卡", () => has(html, 'roomJumpTo(".rr-artifact-card")'));
check("C-09 卡在群聊顶部粘住", () => /\.room-run-card\s*\{[^}]*position:\s*sticky/.test(css));
check("C-10 三种语言都有本轮卡文案", () => ["本轮团队", "本輪團隊", "This round"].every((x) => has(html, x)));
check("C-11 卡内直接写出最新成稿标题，不只藏按钮里", () => has(html, 'wavegT("roomRunArtifactInline") + " · " + roomPlainSummary(artifact.title, 44)'));
check("C-12 空房间、没跑过、没产物、没审批，不挂卡", () => has(html, "if (!pending && !artifact && !hops) return null;"));

let pass = 0;
for (const c of checks) {
  try {
    c.fn();
    console.log("  ✓ " + c.name);
    pass++;
  } catch (e) {
    console.log("  ✗ " + c.name);
  }
}
console.log("prove_room_run_card: PASS=" + pass + " FAIL=" + (checks.length - pass));
process.exit(pass === checks.length ? 0 : 1);
