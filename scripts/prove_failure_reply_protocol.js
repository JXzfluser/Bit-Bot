/* 失败回合协议：不是再加一层错误处理，而是把“没做成时怎么说”写进基线系统提示。
   用户看到的是一句结果 + 一个下一步；不是接口名、字段名、索引实现，也不是
   “你去侧栏手动补一下系统动作”。 */
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const hostFfi = fs.readFileSync(path.join(root, "hosts/shared/host_ffi.js"), "utf8");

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

const base = hostFfi.match(/const defaultBase =\s*([\s\S]*?);\s*\n\s*\/\/ R4 prompt registry/);
const text = base ? base[1] : "";
check(!!base, "FR-01 找到默认系统提示");
check(/失败回合协议/.test(text), "FR-02 基线带失败回合协议");
check(/先说人话结果/.test(text), "FR-03 先给结果，不是先解释实现");
check(/一个可执行的下一步/.test(text), "FR-04 必须给下一步");
check(/内部错误码/.test(text), "FR-05 禁止把内部错误码丢给用户");
check(/不要.*系统动作推回给用户手动补/.test(text), "FR-06 禁止把系统动作推回用户");
check(/以当前真实状态为准/.test(text), "FR-07 过期失败不得复述");
check(/不要冒充已执行 Host 工具/.test(text), "FR-08 仍保留不冒充执行");

console.log(`prove_failure_reply_protocol: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
