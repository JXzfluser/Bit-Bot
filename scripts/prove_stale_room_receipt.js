/* 历史回执核对：只有“群真的存在”才折叠旧失败，原文进 details，不删数据。
   这是反“界面说失败、侧栏却有这个群”的信任修复。 */
const fs = require("fs");
const path = require("path");
const { readUiSource } = require("./lib_ui_source");

const root = path.resolve(__dirname, "..");
const html = /* ADR 0016 P1（第 149 轮）：三语词典外移到 i18n_dict.js，断言读 index.html + 外置词典。 */
readUiSource(root);

let pass = 0;
let fail = 0;
const check = (cond, label, extra) => {
  if (cond) {
    pass++;
    console.log("  ✓ " + label);
  } else {
    fail++;
    console.log("  ✗ " + label + (extra ? " — " + extra : ""));
  }
};

function extractFunction(name) {
  const start = html.indexOf("function " + name);
  if (start < 0) return "";
  let i = html.indexOf("{", start);
  let depth = 0;
  for (; i < html.length; i++) {
    if (html[i] === "{") depth++;
    else if (html[i] === "}") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  return "";
}

const fnSrc = extractFunction("staleRoomFailure");
check(!!fnSrc, "SR-01 找到 staleRoomFailure");
let fn = null;
try {
  fn = new Function(fnSrc + "\nreturn staleRoomFailure;")();
} catch (e) {
  check(false, "SR-02 函数可求值", String(e));
}

const longFailure = [
  "建群还是失败，情况和上次一样：",
  "- 接口返回 `names_not_found`，`老板 / 选题 / 写作 / 运营` 都解析不到",
  "建议：你在侧栏手动建群「公众号内容运营」，把这 4 个成员拉进去",
].join("\n");
const rooms = { "公众号内容运营": { title: "公众号内容运营", created_at: "2026-11-29T10:00:00Z" } };

check(!!(fn && fn(longFailure, rooms)), "SR-03 旧失败 + 群已存在 → 折叠");
check(fn && fn(longFailure, {}) === null, "SR-04 群不存在 → 保持原文，不猜");
check(fn && fn("群「公众号内容运营」已建好，4 位成员都在。", rooms) === null, "SR-05 成功回执不被改写");
check(fn && fn("没有引用群名的报错 names_not_found", rooms) === null, "SR-06 无群名不折叠");
check(fn && fn("好，那你在侧栏手动建群「公众号内容运营」。", rooms).title === "公众号内容运营", "SR-07 后续补充也识别");
check(html.includes("rv.rooms && rv.rooms.rooms") || html.includes("rv.rooms.rooms"), "SR-08 兼容 rooms.list 的嵌套返回");
check(html.includes('wavegT("staleRoomRaw")') && html.includes('className = "stale-raw"'), "SR-09 原文进详情折叠");
check((html.match(/staleRoomBody:/g) || []).length === 3, "SR-10 三语 staleRoomBody 齐全");
check((html.match(/staleRoomMore:/g) || []).length === 3, "SR-11 三语 staleRoomMore 齐全");
check((html.match(/staleRoomRaw:/g) || []).length === 3, "SR-12 三语 staleRoomRaw 齐全");

console.log(`prove_stale_room_receipt: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
