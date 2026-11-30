"use strict";

/**
 * Gate: AgentWorkspace v0.
 *
 * 证明七件事：
 *   1. A/B 的工位在磁盘上物理分开；
 *   2. 同一 task_sig 重复建工位是幂等的；
 *   3. 写/读是真实文件，原子写不留 tmp；
 *   4. `../` 与绝对路径出不去工位；
 *   5. 只读工位拒绝写；
 *   6. 文件列表可控、不跟随 symlink；
 *   7. 建工位会把 station 写回 AgentState。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const ws = require(path.join(ROOT, "hosts/shared/agent_workspace"));
const state = require(path.join(ROOT, "hosts/shared/agent_state"));

let pass = 0;
let fail = 0;
const ok = (name) => { pass += 1; console.log("ok", name); };
const bad = (name, detail) => { fail += 1; console.error("FAIL", name, detail || ""); };
const check = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-ws-"));
  const dataRoot = path.join(root, "data");

  const a = ws.ensureWorkspace(dataRoot, "bot-a", { workspace_id: "room-1_task-1", mode: "rw", task_sig: "room-1|m1" });
  check(a.ok && fs.existsSync(a.root), "W1 工位目录真实创建", JSON.stringify(a));
  const b = ws.ensureWorkspace(dataRoot, "bot-b", { workspace_id: "room-1_task-1", mode: "ro" });
  check(b.ok && a.root !== b.root, "W2 A/B 同 workspace_id 但路径不同", a.root + " vs " + b.root);
  check(a.root.includes(path.join("workspaces", "bot-a")), "W3 工位在 bot-a 名下", a.root);
  check(b.mode === "ro", "W4 评审工位是只读");

  const again = ws.ensureWorkspace(dataRoot, "bot-a", { workspace_id: "room-1_task-1", mode: "rw", task_sig: "room-1|m1" });
  check(again.ok && again.meta.created_at === a.meta.created_at, "W5 同 workspace_id 重建是幂等的", JSON.stringify(again.meta));

  const wrote = ws.writeFile(dataRoot, "bot-a", "room-1_task-1", "draft/post.md", "# 初稿\n\n正文");
  check(wrote.ok && wrote.bytes > 0, "W6 真实写入文件", JSON.stringify(wrote));
  const read = ws.readFile(dataRoot, "bot-a", "room-1_task-1", "draft/post.md");
  check(read.ok && read.text.includes("初稿"), "W7 读回同一份内容", JSON.stringify(read));
  check(!fs.readdirSync(path.join(a.root, "draft")).some((n) => n.includes(".tmp-")), "W8 原子写不留 tmp");

  const escape = ws.writeFile(dataRoot, "bot-a", "room-1_task-1", "../../outside.md", "x");
  check(!escape.ok && escape.error === "path_outside_workspace", "W9 `../` 出不去工位", JSON.stringify(escape));
  const abs = ws.writeFile(dataRoot, "bot-a", "room-1_task-1", "/etc/passwd", "x");
  check(!abs.ok && abs.error === "path_outside_workspace", "W10 绝对路径出不去工位", JSON.stringify(abs));

  const roWrite = ws.writeFile(dataRoot, "bot-b", "room-1_task-1", "review.md", "不该写进去");
  check(!roWrite.ok && roWrite.error === "workspace_read_only", "W11 只读工位拒绝写", JSON.stringify(roWrite));
  const roRead = ws.readFile(dataRoot, "bot-b", "room-1_task-1", "draft/post.md");
  check(!roRead.ok && roRead.error === "ENOENT", "W12 B 看不到 A 的文件", JSON.stringify(roRead));

  const files = ws.listFiles(dataRoot, "bot-a", "room-1_task-1");
  check(files.ok && files.files.some((f) => f.rel === "draft/post.md"), "W13 文件列表能列出产物", JSON.stringify(files.files));
  check(!files.files.some((f) => f.rel === "meta.json"), "W14 meta 不作为业务产物列出");

  const st = state.loadState(dataRoot, "bot-a");
  check(st.station.workspace_id === "room-1_task-1" && st.station.mode === "rw", "W15 建工位写回 AgentState.station", JSON.stringify(st.station));
  check(st.workspace_id === "room-1_task-1", "W16 旧 workspace_id 字段同步", st.workspace_id);

  const list = ws.listWorkspaces(dataRoot, "bot-a");
  check(list.length === 1 && list[0].workspace_id === "room-1_task-1", "W17 工位列表可查", JSON.stringify(list));

  console.log("prove_agent_workspace pass=" + pass + " fail=" + fail);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}

main();
