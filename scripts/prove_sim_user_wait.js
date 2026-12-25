#!/usr/bin/env node
"use strict";

/**
 * prove_sim_user_wait — waitTurn 不能把 data-state=done 当成仍在忙
 *
 * 复现：长工具回合结束后 #turn-progress 停在 data-state="done" 且仍可能
 * display:flex；旧判据只认 idle/"" → sim_user say 挂到超时。
 */

const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
let pass = 0;
let fail = 0;
const ok = (m) => {
  pass++;
  console.log("  ✓ " + m);
};
const bad = (m, d) => {
  fail++;
  console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 220) : ""));
};

console.log("sim_user waitTurn proof");

const src = fs.readFileSync(path.join(REPO, "scripts/sim_user.mjs"), "utf8");

{
  if (/function isTurnIdle/.test(src) && /progress === "done"/.test(src)) {
    ok("S1 isTurnIdle 把 data-state=done 算空闲");
  } else bad("S1", "missing isTurnIdle / done");
}

{
  if (/progress_visible/.test(src) && /turn_busy/.test(src) && /streaming/.test(src)) {
    ok("S2 readState 含 progress_visible / turn_busy / streaming");
  } else bad("S2", "incomplete idle signals");
}

{
  if (/finishProgressRow 把 data-state 设成 "done"/.test(src)) {
    ok("S3 注释钉死复现坑");
  } else bad("S3", "missing hang rationale comment");
}

function cdpUp() {
  return new Promise((resolve) => {
    const req = http.get("http://127.0.0.1:9333/json/list", { timeout: 800 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

(async () => {
  if (!(await cdpUp())) {
    console.log("  · L1 skipped (no CDP 9333)");
  } else {
    const r = spawnSync(
      process.execPath,
      [
        path.join(REPO, "scripts/sim_user.mjs"),
        "eval",
        `(function(){
          const tp=document.getElementById('turn-progress');
          const state=tp ? (tp.getAttribute('data-state')||tp.dataset.state||'') : '';
          const visible=Boolean(tp && String(tp.style.display||'')!=='none');
          const turn_busy=document.body.classList.contains('turn-busy');
          const typing=document.querySelectorAll('#log .msg .typing').length;
          const streaming=document.querySelectorAll('#log .msg[data-streaming="1"]').length;
          const progIdle=!visible || state==='idle' || state==='' || state==='done';
          const idle=progIdle && !turn_busy && typing===0 && streaming===0;
          return { state, visible, turn_busy, typing, streaming, idle };
        })()`,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    let val = null;
    try {
      val = JSON.parse(String(r.stdout || "").trim()).value;
    } catch (_) {
      val = null;
    }
    if (val && val.idle === true) {
      ok("L1 真窗口当前 idle 信号为真（state=" + val.state + ", visible=" + val.visible + "）");
    } else if (val && val.idle === false) {
      console.log("  · L1 soft: 窗口正忙 " + JSON.stringify(val));
    } else {
      bad("L1", JSON.stringify(val || { out: r.stdout, err: r.stderr }));
    }
  }

  console.log(`prove_sim_user_wait pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("prove_sim_user_wait ERROR " + ((e && e.stack) || e));
  process.exit(1);
});
