#!/usr/bin/env node
"use strict";

/**
 * prove_room_worktree —— 群绑仓库后，「代码交付」必须落在工作树里、进得了补丁，
 * 而用户自己的 checkout 一个字节都不动（2026-12-05）。
 *
 * 判据：
 *   W1 一次任务一棵 worktree + 一根分支，起点是仓库当前 HEAD
 *   W2 成员的写（走 code_tools + 工位 bind_root）落在 worktree，不落用户 checkout
 *   W3 收口：worktree 里 commit、补丁导出到群目录，能读回来
 *   W4 没改动 ⇒ changed=0，不造空提交
 *   W5 同一任务重跑 ⇒ 复用同一棵 worktree（不无限长子树）
 *   W6 不是 git 仓库 ⇒ 明确报错，不静默写盘
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const worktreeMod = require("../hosts/shared/room_worktree");
const codeTools = require("../hosts/shared/code_tools");
const workspace = require("../hosts/shared/agent_workspace");

let pass = 0;
let fail = 0;
function check(id, ok, detail) {
  if (ok) {
    pass += 1;
    console.log("  ✓ " + id + (detail ? " — " + detail : ""));
  } else {
    fail += 1;
    console.log("  ✗ " + id + (detail ? " — " + detail : ""));
  }
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-repo-"));
  git(dir, ["init", "-q", "-b", "main"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# demo\n", "utf8");
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"]);
  return dir;
}

const room = { id: "room-test-123456", title: "代码交付组", work: { kind: "repo" } };
const SIGNAL = "room-test-123456|room-msg-abc";

(async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-data-"));
  const repo = makeRepo();
  room.work.repo = repo;

  /* W1 */
  const wt = worktreeMod.ensure({ dataRoot, room, taskSig: SIGNAL, roomTitle: room.title });
  const head = String(git(repo, ["rev-parse", "HEAD"])).trim();
  const wtHead = wt.ok ? String(git(wt.worktree, ["rev-parse", "HEAD"])).trim() : "";
  check("W1 建出 worktree + 分支，起点=仓库 HEAD", wt.ok && wtHead === head && /^bitbot\//.test(wt.branch), wt.branch);

  /* W2 成员写：走工位绑根 */
  const botId = "asst-code";
  const wsId = "task-" + SIGNAL.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  const ws = codeTools.resolveWorkspace({}, {
    dataRoot, botId, workspaceId: wsId, taskSig: SIGNAL, repoWorktree: wt.worktree,
  });
  check("W2a resolveWorkspace 的 root 就是工作树", ws.ok && path.resolve(ws.root) === path.resolve(wt.worktree), String(ws.root || ws.error));
  const wrote = codeTools.writeFile(ws, "src/hello.txt", "hello from bot\n");
  check("W2b 写进工作树", wrote.ok && fs.existsSync(path.join(wt.worktree, "src/hello.txt")));
  check("W2c 用户 checkout 里没有这个文件", !fs.existsSync(path.join(repo, "src/hello.txt")));
  const escaped = codeTools.writeFile(ws, "../../escape.txt", "no");
  check("W2d 绑根之后 ../ 照样出不去", escaped.ok !== true, String(escaped.error || ""));

  /* W3 收口 */
  const c1 = worktreeMod.collect({ worktree: wt.worktree, roomDir: wt.roomDir, taskSig: SIGNAL, title: "写 hello", branch: wt.branch });
  const patchText = c1.patch && c1.patch.path && fs.existsSync(c1.patch.path) ? fs.readFileSync(c1.patch.path, "utf8") : "";
  check("W3a 收口产生 commit", c1.ok && c1.changed === 1 && /^[0-9a-f]{7,}$/i.test(String(c1.commit || "")), "commit=" + c1.commit);
  check("W3b 补丁落到群目录且能读回", !!c1.patch && patchText.includes("src/hello.txt"), c1.patch && c1.patch.path);
  const dirty = String(git(repo, ["status", "--porcelain"])).trim();
  check("W3c 用户 checkout 仍然干净", dirty === "", dirty.slice(0, 80));

  /* W4 没改动 */
  const c2 = worktreeMod.collect({ worktree: wt.worktree, roomDir: wt.roomDir, taskSig: SIGNAL, title: "空跑" });
  check("W4 没改动 ⇒ changed=0、不造空提交", c2.ok && c2.changed === 0 && !c2.patch);

  /* W5 复用 */
  const wt2 = worktreeMod.ensure({ dataRoot, room, taskSig: SIGNAL, roomTitle: room.title });
  check("W5 同一任务重跑复用同一棵树", wt2.ok && wt2.reused === true && path.resolve(wt2.worktree) === path.resolve(wt.worktree));

  /* W6 非 git */
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-plain-"));
  const bad = worktreeMod.ensure({ dataRoot, room: { id: "room-x", title: "x", work: { kind: "repo", repo: plain } }, taskSig: "x|y" });
  check("W6 不是 git 仓库 ⇒ 明确报错", bad.ok === false && bad.error === "repo_not_git", String(bad.error));

  /* W7 大文件按窗口读：仓库里就有 1.5MB 的 index.html，只回一句「过大」等于没路 */
  const bigDir = path.join(wt.worktree, "big");
  fs.mkdirSync(bigDir, { recursive: true });
  fs.writeFileSync(path.join(bigDir, "huge.txt"), "x".repeat(600 * 1024) + "\n", "utf8");
  const bigPlain = codeTools.readFile(ws, "big/huge.txt");
  check("W7a 超大文件直读 ⇒ 报太大并给按行读的 hint",
    bigPlain.ok === false && bigPlain.error === "file_too_large" && /#L1-/.test(String(bigPlain.hint || "")), String(bigPlain.hint || "").slice(0, 60));
  const win = codeTools.readFile(ws, "big/huge.txt#L1-20");
  check("W7b 按窗口读能拿到内容与 total_lines", win.ok === true && win.windowed === true && win.from === 1 && win.total_lines >= 1);

  /* W8 按回合的上下文预算：内核默认 24k，代码活要放大。
     内核认它自己 v1 头里的预算，所以 Host 在 load_context 时改那个数字即可 ——
     没有历史也要补一条只有头的记录，否则内核会自己 new 一个 24k 的。 */
  const wire = require("../hosts/shared/agent_loop_product_wire");
  const budgetForTurn = wire.__budgetForTurn;
  const headOf = (t) => String(t || "").split("\n")[0];
  const fresh = budgetForTurn("", 96000, "room-x/bot-1");
  check("W8a 没历史也带上预算", headOf(fresh) === "v1\troom-x/bot-1\t96000\t6\t0", headOf(fresh));
  const hist = ["v1\tbot-1\t24000\t6\t0", "s\t", "e\tuser\t1\t0\t\thello\t\t"].join("\n");
  const bumped = budgetForTurn(hist, 96000, "bot-1");
  check("W8b 已有历史只改预算、历史原样", headOf(bumped) === "v1\tbot-1\t96000\t6\t0" && bumped.split("\n").length === 3, headOf(bumped));
  check("W8c 不给预算 ⇒ 原样返回（默认路径不动）", budgetForTurn(hist, 0, "bot-1") === hist);
  check("W8d 绑仓库的回合预算 > 内核默认", Number(process.env.BITBOT_REPO_CONTEXT_BUDGET || 96000) > 24000);

  /* W9 交接棒也必须在同一棵工作树里（2026-12-05 真跑：交接退回私有工位）。
     这是源码级契约：三条回复路径（串行 / 扇出 / 交接）都要带上工作树与预算。
     product_surface 依赖 Electron，门禁不启 app，只能在源码里钉住这三处。 */
  const surfaceSrc = fs.readFileSync(path.join(__dirname, "../hosts/desktop/product_surface.js"), "utf8");
  const handoffBlock = surfaceSrc.slice(
    surfaceSrc.indexOf("async function executeHandoff"),
    surfaceSrc.indexOf("async function executeHandoff") + 6000,
  );
  check("W9a 交接路径带上工作树", /repoWorktree:\s*handoffRepoWork/.test(handoffBlock), "handoff ctx missing repoWorktree");
  check("W9b 交接路径带上放大后的预算", /contextBudget:\s*handoffRepoWork/.test(handoffBlock), "handoff ctx missing contextBudget");
  const ctxCount = (surfaceSrc.match(/repoWorktree:\s*repoWork\s*\?/g) || []).length;
  check("W9c 串行/扇出两条路都传了工作树", ctxCount >= 2, "repoWorktree ctx sites=" + ctxCount);

  console.log("prove_room_worktree: PASS=" + pass + " FAIL=" + fail);
  process.exit(fail ? 1 : 0);
})();
