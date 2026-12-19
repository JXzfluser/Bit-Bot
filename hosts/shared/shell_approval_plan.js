"use strict";

/**
 * 第 140 轮（第九轮走查 H-02）：只读 Shell 审批的归类与白话摘要。
 *
 * 审批这张卡有两个读者：主进程（决定能不能给「本次会话只读都允许」，
 * 以及卡片上怎么写白话）和门禁（直接 require 断言）。所以规则放在这
 * 一个纯函数模块里，桌面端和测试读同一份，不各写一套关键词表。
 *
 * 归类必须保守：只有「整条命令由已知只读段组成、没有输出重定向、没有
 * 命令替换、没有后台运行」才算只读。拿不准 ⇒ 当可写命令，逐次确认。
 */

function splitTopLevel(command) {
  const s = String(command || "");
  const parts = [];
  let cur = "";
  let quote = "";
  let i = 0;
  const push = () => {
    const t = cur.trim();
    if (t) parts.push(t);
    cur = "";
  };
  while (i < s.length) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === '"' && i + 1 < s.length) {
        i += 1;
        cur += s[i];
      } else if (ch === quote) {
        quote = "";
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      i += 1;
      continue;
    }
    if (ch === "\\" && i + 1 < s.length) {
      cur += ch + s[i + 1];
      i += 2;
      continue;
    }
    if (ch === ";" || ch === "\n") {
      push();
      i += 1;
      continue;
    }
    if ((ch === "&" && s[i + 1] === "&") || (ch === "|" && s[i + 1] === "|")) {
      push();
      i += 2;
      continue;
    }
    if (ch === "|") {
      if (s[i + 1] === "&") return null;
      push();
      i += 1;
      continue;
    }
    cur += ch;
    i += 1;
  }
  if (quote) return null;
  push();
  return parts;
}

function splitWords(segment) {
  const s = String(segment || "");
  const out = [];
  let cur = "";
  let quote = "";
  let i = 0;
  const flush = () => {
    const t = cur.trim();
    if (t) out.push(t);
    cur = "";
  };
  while (i < s.length) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) {
        quote = "";
      } else if (ch === "\\" && quote === '"' && i + 1 < s.length) {
        i += 1;
        cur += s[i];
      } else {
        cur += ch;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      flush();
      i += 1;
      continue;
    }
    cur += ch;
    i += 1;
  }
  if (quote) return null;
  flush();
  return out;
}

const SAFE_PREFIX = new Set([
  "ls", "pwd", "cat", "head", "tail", "wc", "stat", "file", "du", "df",
  "tree", "realpath", "basename", "dirname", "echo", "which", "date",
  "whoami", "uname", "find", "grep", "rg", "sort", "cut", "tr", "sed",
]);

function isSafeRedirect(word) {
  // 只允许把输出丢给 /dev/null，或把 stderr 合到 stdout；别的重定向
  // 都可能写文件（>、>>、&>），归为可写。
  return (
    word === "2>/dev/null" ||
    word === "2>&1" ||
    word === ">/dev/null" ||
    word === "1>/dev/null"
  );
}

function segmentIsReadOnly(seg, index) {
  const raw = String(seg || "");
  // 命令替换 / 进程替换一律不算只读。
  if (/\$\(|`|<\(|>\(/.test(raw)) return false;
  let words = splitWords(raw);
  if (!words || !words.length) return true;
  // 单个 & 是后台运行；&& 已被切段。2>&1 是已允许的重定向，不算后台。
  if (words.some((w) => w === "&" || (w !== "2>&1" && /&$/.test(w)))) return false;
  words = words.filter((w) => !isSafeRedirect(w));
  // 有残留的重定向/写标记 → 可写。
  if (words.some((w) => /^[0-9]?(>>?|<)/.test(w))) return false;
  const cmd = words[0];
  if (!SAFE_PREFIX.has(cmd)) return false;
  const args = words.slice(1);
  if (cmd === "find") {
    if (args.some((a) => /^-(delete|exec|execdir|ok|okdir|fls|fprint|fprint0|fprintf)$/.test(a))) {
      return false;
    }
  }
  if (cmd === "sed") {
    if (args.some((a) => a === "-i" || a === "--in-place" || /^-[a-zA-Z]*i/.test(a))) return false;
    // 只放行 `sed -n '1,50p' file` 这类纯打印脚本；s///e、w 写文件都不放。
    const scriptIdx = args.findIndex((a) => !a.startsWith("-"));
    if (scriptIdx >= 0) {
      const script = args[scriptIdx];
      if (!/^[0-9$,\s;p]+$/.test(script)) return false;
    }
  }
  if (cmd === "sort" && args.some((a) => a === "-o" || a.startsWith("--output") || /^-[a-zA-Z]*o/.test(a))) {
    return false;
  }
  if (cmd === "echo" && args.some((a) => /["']?`|\$\(/.test(a))) return false;
  // 管道里不是第一段的 head/tail 没写文件参数 = 读上游标准输入，不算独立动作。
  if (index > 0 && (cmd === "head" || cmd === "tail" || cmd === "cat" || cmd === "wc") &&
      !args.some((a) => !a.startsWith("-"))) {
    return true;
  }
  return true;
}

function isReadOnlyShell(command) {
  const segs = splitTopLevel(command);
  if (!segs || !segs.length) return false;
  for (let i = 0; i < segs.length; i++) {
    if (!segmentIsReadOnly(segs[i], i)) return false;
  }
  return true;
}

/** 把开发机绝对路径收成仓库内相对路径，卡片主文里不出现开发机路径。 */
function prettyPath(p) {
  let s = String(p || "").trim().replace(/^["']|["']$/g, "");
  if (!s) return "";
  // /Users/<me>/.../bitbot/<rel> 或 /Users/<me>/.../BitBot/<rel>
  const m = s.match(/\/bitbot\/(.+)$/i);
  if (m) s = m[1];
  else if (s === "/dev/null") s = "dev/null";
  return s.replace(/\/+$/, "");
}

function plainPhrases(command) {
  const segs = splitTopLevel(command) || [];
  let lsPaths = [];
  let lsCurrent = false;
  let pwdSeen = false;
  const readPaths = [];
  let findTarget = "";
  let grepTarget = "";
  let generic = false;
  for (let i = 0; i < segs.length; i++) {
    let words = splitWords(segs[i]) || [];
    words = words.filter((w) => !isSafeRedirect(w));
    if (!words.length) continue;
    const cmd = words[0];
    const args = words.slice(1).filter((a) => !a.startsWith("-"));
    if (cmd === "pwd") {
      pwdSeen = true;
    } else if (cmd === "ls") {
      if (!args.length) lsCurrent = true;
      else {
        for (const a of args) {
          const pp = prettyPath(a);
          if (pp && !/[*?]/.test(pp)) lsPaths.push(pp);
          else if (a.startsWith("-") === false) lsPaths.push(prettyPath(a));
        }
      }
    } else if (cmd === "find") {
      const target = args[0] && !args[0].startsWith("-") ? args[0] : "";
      if (target && !findTarget) findTarget = prettyPath(target);
    } else if (cmd === "grep" || cmd === "rg") {
      const target = args.length > 1 ? args[args.length - 1] : "";
      if (target && !grepTarget) grepTarget = prettyPath(target);
    } else if (cmd === "cat" || cmd === "head" || cmd === "tail" || cmd === "sed" || cmd === "wc") {
      // 管道下游（head -50 等）没有文件参数 → 读的是上游，不单独说。
      if (!(i > 0 && !args.length)) {
        const p = args.length ? prettyPath(args[args.length - 1]) : "";
        if (p && !/^dev\//.test(p)) readPaths.push(p);
      }
    } else if (cmd === "stat" || cmd === "file" || cmd === "realpath" || cmd === "tree") {
      const p = args.length ? prettyPath(args[0]) : "";
      if (p) readPaths.push(p);
    } else if (cmd === "echo") {
      // 分隔线 / 小标题：对「要干嘛」没有信息量，不写进白话。
    } else if (cmd === "which" || cmd === "whoami" || cmd === "uname" || cmd === "date") {
      generic = true;
    } else {
      generic = true;
    }
  }
  const phrases = [];
  const uniq = (arr) => Array.from(new Set(arr));
  lsPaths = uniq(lsPaths);
  if (lsPaths.length) {
    const shown = lsPaths.slice(0, 2);
    phrases.push(shown.join(" 和 ") + " 里有哪些文件");
  } else if (lsCurrent) {
    phrases.push("当前目录里有哪些文件");
  }
  if (pwdSeen && !lsCurrent && !lsPaths.length) phrases.push("当前在哪个目录");
  if (findTarget) phrases.push("在 " + findTarget + " 里找文件");
  if (grepTarget) phrases.push("在 " + grepTarget + " 里搜一下内容");
  for (const p of uniq(readPaths).slice(0, 2)) phrases.push("读一下 " + p);
  if (!phrases.length && generic) phrases.push("当前的本机环境信息");
  return uniq(phrases);
}

function plainShellSummary(command) {
  const phrases = plainPhrases(command);
  if (!phrases.length) return "本机目录和文件（只读）";
  return phrases.join("；");
}

module.exports = {
  isReadOnlyShell,
  plainShellSummary,
  prettyPath,
  splitTopLevel,
  splitWords,
};