"use strict";

/**
 * Tool policy — the Host side of K-2 / C-3.
 *
 * The Host OWNS the policy; the kernel ENFORTS it (ADR 0011's sibling rule:
 * a check that only lives in the Host can be bypassed by any other caller).
 *
 * The Host knows things the kernel cannot:
 *   - which DEVICE the turn came from (desktop / mobile / remote inbound)
 *   - the user's own settings
 *   - the auto-review rules
 *
 * The kernel knows things the Host cannot:
 *   - the actual tool arguments (so it can check the filesystem scope)
 *   - that it is the one place a tool really runs
 *
 * So the Host builds a policy object and hands it over once per turn; the
 * kernel decides with it.
 *
 * Device trust:
 *   "trusted"  — the desktop, the CLI, the user's own box
 *   "limited"  — a mobile client or a remote inbound turn. Fewer tools run
 *                without asking, because the person asking is not sitting at
 *                the machine.
 */

function splitList(raw) {
  return String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

function toolDenylist() {
  return splitList(process.env.BITBOT_TOOL_DENY || "");
}

function toolApprovalList() {
  return splitList(process.env.BITBOT_TOOL_APPROVAL || "");
}

function toolPathRoots() {
  return splitList(process.env.BITBOT_TOOL_PATH_ROOTS || "");
}

/**
 * @param {object} opts
 * @param {string} opts.deviceTrust  "trusted" | "limited"
 * @param {string} opts.subject      the bot / room the turn belongs to
 */
function buildToolPolicy(opts) {
  const o = opts || {};
  const trust = o.deviceTrust === "limited" ? "limited" : "trusted";
  const limited = [];
  if (trust === "limited") {
    // A limited device may still use the read-only tools freely; anything
    // that reaches outward or changes state has to be approved by the person
    // who IS at the machine.
    limited.push(
      "Shell",
      "shell",
      "send_mail",
      "web_fetch",
      "create_teammate",
      "create_routine",
      "room_turn",
      "handoff_task",
      "send_to_agent",
      // Code tools write to a station. A person on a phone is not at the
      // machine, so the first write/run in a limited-device turn asks first.
      "fs_write",
      "apply_patch",
      "run_test",
      "git_init",
      "code_task",
    );
  }
  return {
    subject: String(o.subject || ""),
    device_trust: trust,
    deny_tools: toolDenylist(),
    need_approval: toolApprovalList(),
    limited_needs_approval: limited,
    path_roots: toolPathRoots(),
    // 这台机器的常驻授权:到点的定时任务自己执行。
    // **模型读到这个事实,如实告诉用户** —— 但模型自己没有任何路径能打开它。
    routine_auto_execute: process.env.BITBOT_ROUTINE_AUTO_EXECUTE === "1",
  };
}

module.exports = {
  buildToolPolicy,
  splitList,
};
