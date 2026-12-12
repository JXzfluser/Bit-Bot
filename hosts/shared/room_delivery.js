"use strict";

/**
 * 群交付落地 —— 把成员**真写出来的文件**从它的私有工位搬到群目录。
 *
 * 缘起（2026-12-05 真跑一单）：
 *   让「公众号内容组」交一份清单，写作答「已写入 04-review/check-2026-12-05.md（33 行）」，
 *   组长却回「文件在我这边看不到，但写作说已经写入。这是唯一需要处理的问题」。
 *   两句都是真的 —— 文件确实写了，但写进了成员自己的工位
 *   `data/workspaces/<bot>/task-<sig>/`，群里、页面上、下一棒谁都看不见。
 *
 * 结论：**成员的工位是私有的，「交付」必须有一步落到群目录**，否则
 * 「说写了」和「拿到了」之间那道缝永远靠人猜。这里就补这一步：
 *   · 只搬文件、不改内容（copy，原工位仍留档可复查）；
 *   · 跳过 meta.json / 隐藏目录 / .tmp-*（写到一半的临时件）；
 *   · 同一个文件重复搬是幂等的（后来的棒次覆盖前一次）；
 *   · 顺手把「嘴上说写了、文件里没有」的点出来（claimed_missing）——
 *     自述不算证据，这条判据和 verifyLinkReachability 是同一把尺。
 */

const fs = require("fs");
const path = require("path");

const MAX_FILES = 40;
const MAX_BYTES = 4 * 1024 * 1024;
const FILE_RE = /\.(md|markdown|txt|csv|tsv|json|html?|js|mjs|cjs|ts|tsx|py|ya?ml|toml|ini|sh)$/i;

/** 群目录里的一级目录名：群标题去掉路径分隔符。 */
function safeSeg(s) {
  return String(s || "")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/^\.+$/, "")
    .trim();
}

/** 成员的工位 id —— 与本仓现有命名一致：task-<task_sig 的 | 换成 _>。 */
function botWorkspaceId(taskSig) {
  const sig = String(taskSig || "").trim();
  if (!sig) return "";
  return "task-" + sig.replace(/\|/g, "_");
}

/** 工位根目录（存在才返回，不存在返回空串）。 */
function botWorkspaceRoot(dataRoot, botId, taskSig) {
  const wsId = botWorkspaceId(taskSig);
  if (!wsId || !botId) return "";
  const root = path.join(String(dataRoot), "workspaces", String(botId), wsId);
  try {
    return fs.statSync(root).isDirectory() ? root : "";
  } catch (_) {
    return "";
  }
}

/** 工位里「能当交付」的文件（相对路径 + 字节数）。 */
function listProduced(root) {
  const out = [];
  if (!root) return out;
  const walk = (dir, prefix) => {
    let ents = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    ents.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of ents) {
      if (out.length >= MAX_FILES) return;
      /* 工位自己的元数据、写到一半的临时件、隐藏目录都不是交付。 */
      if (e.name === "meta.json" || e.name.startsWith(".") || /\.tmp-/.test(e.name)) continue;
      const abs = path.join(dir, e.name);
      const rel = prefix ? prefix + "/" + e.name : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      if (!e.isFile()) continue;
      let st;
      try {
        st = fs.statSync(abs);
      } catch (_) {
        continue;
      }
      if (st.size > MAX_BYTES) continue;
      out.push({ path: rel, bytes: st.size, abs });
    }
  };
  walk(root, "");
  return out;
}

/**
 * 把这一棒产出的文件搬到 `data/workspace/<群名>/`。
 * 返回 { ok, destRoot, files: [{path, bytes}], error? } —— 搬不动不抛，只报。
 */
function mirrorProduced(opts) {
  const o = opts || {};
  const dataRoot = String(o.dataRoot || "");
  const roomTitle = safeSeg(o.roomTitle);
  if (!dataRoot || !roomTitle) return { ok: false, error: "data_root_and_room_required", files: [], destRoot: "" };
  const src = botWorkspaceRoot(dataRoot, o.botId, o.taskSig);
  if (!src) return { ok: true, files: [], destRoot: "", empty: "no_workspace" };
  const destRoot = path.join(dataRoot, "workspace", roomTitle);
  const produced = listProduced(src);
  const files = [];
  for (const f of produced) {
    const dest = path.join(destRoot, f.path);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(f.abs, dest);
      /* abs 一起带上：渲染层点一下就开，不必自己拼 dataRoot（各端 dataRoot 不同）。 */
      files.push({ path: f.path, bytes: f.bytes, abs: dest });
    } catch (_) {
      /* 单个文件搬不动不影响其它文件；缺失的那条会落进 claimed_missing 被点出来。 */
    }
  }
  return { ok: true, destRoot, files };
}

/** 正文里「我说我写了」的路径：反引号包起来、以文件后缀结尾，或裸写的相对路径。 */
function claimedFiles(text) {
  const s = String(text || "");
  const out = [];
  const seen = {};
  const push = (p) => {
    const rel = String(p || "").replace(/^\.?\//, "").trim();
    if (!rel || seen[rel] || !FILE_RE.test(rel)) return;
    seen[rel] = 1;
    out.push(rel);
  };
  const tick = /`([^`\n]{1,160})`/g;
  let m;
  while ((m = tick.exec(s))) {
    const inner = m[1].trim();
    if (FILE_RE.test(inner) && !/\s/.test(inner)) push(inner);
  }
  const bare = /(?:^|[\s（(：:])((?:[\w\u4e00-\u9fa5.-]+\/)+[\w\u4e00-\u9fa5.-]+\.(?:md|txt|csv|json|html?|js|ts|py|ya?ml))/g;
  while ((m = bare.exec(s))) push(m[1]);
  return out;
}

/** 自述写了、但这一棒实际没产出（也没搬成功）的文件。 */
function missingClaims(text, files) {
  const produced = {};
  for (const f of Array.isArray(files) ? files : []) produced[String(f && f.path)] = 1;
  return claimedFiles(text).filter((p) => !produced[p]);
}

module.exports = {
  FILE_RE,
  safeSeg,
  botWorkspaceId,
  botWorkspaceRoot,
  listProduced,
  mirrorProduced,
  claimedFiles,
  missingClaims,
};
