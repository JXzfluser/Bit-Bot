#!/usr/bin/env node
"use strict";

/**
 * prove_wx_card_cli — wx.js card --file 接到 wx_cards.renderCardsFromSpec
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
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

console.log("wx.js card CLI proof");

const wx = fs.readFileSync(path.join(REPO, "scripts/wx.js"), "utf8");
const cards = fs.readFileSync(path.join(REPO, "scripts/wx_cards.js"), "utf8");

{
  if (/cmd === "card"/.test(wx) && /renderCardsFromSpec/.test(wx) && /--file/.test(wx)) {
    ok("S1 wx.js 有 card --file → renderCardsFromSpec");
  } else bad("S1", "wx.js card wiring missing");
}

{
  if (/function renderCardsFromSpec/.test(cards) && /module\.exports/.test(cards)) {
    ok("S2 wx_cards 导出 renderCardsFromSpec");
  } else bad("S2", "export missing");
}

{
  const { renderCardsFromSpec } = require(path.join(REPO, "scripts/wx_cards.js"));
  const r = renderCardsFromSpec({ id: "", cards: [] });
  if (r && r.ok === false && r.code === "bad_spec") ok("U1 缺 id/cards → bad_spec");
  else bad("U1", JSON.stringify(r));
}

{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitbot-card-cli-"));
  const art = path.join(tmp, "wechat-mp", "articles", "demo-card");
  fs.mkdirSync(path.join(art, "cards"), { recursive: true });
  fs.writeFileSync(path.join(art, "meta.json"), JSON.stringify({ title: "demo" }, null, 2));
  const specFile = path.join(tmp, "spec.json");
  fs.writeFileSync(
    specFile,
    JSON.stringify({
      id: "demo-card",
      cards: [
        {
          kind: "end",
          name: "end-cli-prove",
          title: "今晚两个动作",
          body: "A. 十分钟改文末\nB. 二十分钟补摘要",
          account: "公号主理人",
          date: "2026-12-12",
        },
      ],
    }),
  );
  const r = spawnSync(
    process.execPath,
    [path.join(REPO, "scripts/wx.js"), "card", "--file", specFile],
    {
      encoding: "utf8",
      timeout: 90000,
      env: Object.assign({}, process.env, { BITBOT_DATA_ROOT: tmp }),
    },
  );
  let body = null;
  try {
    body = JSON.parse(String(r.stdout || "").trim());
  } catch (_) {
    body = null;
  }
  const png = path.join(art, "cards", "end-cli-prove.png");
  const meta = JSON.parse(fs.readFileSync(path.join(art, "meta.json"), "utf8"));
  if (
    r.status === 0 &&
    body &&
    body.ok &&
    fs.existsSync(png) &&
    Array.isArray(meta.cards) &&
    meta.cards.some((p) => String(p).includes("end-cli-prove"))
  ) {
    ok("L1 wx.js card --file 真渲 end 并写回 meta.cards");
  } else {
    bad(
      "L1",
      JSON.stringify({
        status: r.status,
        body,
        png: fs.existsSync(png),
        meta,
        err: String(r.stderr || "").slice(0, 200),
      }),
    );
  }
}

/* U2：spec 写成数组（JSON 里最自然的写法）必须认出 N 个节点。
   以前只认换行分隔的字符串，数组被 String() 成 `a,b,c` ⇒ 六步塌成一个巨大色块。
   第 42 轮真机截图抓到过，这条把它钉死。 */
{
  const { renderCard } = require(path.join(REPO, "hosts", "shared", "wx_card.js"));
  const six = ["找题|从报告捞候选", "定题|够格才往下", "成稿|先出 Brief", "审稿|有 blocker 就停", "排版|转内联样式", "贴图|进草稿箱"];
  const r = renderCard({ kind: "arch", title: "六步", lines: six, loop: ["不过|退回复写"], outputs: ["甲|一", "乙|二"], out_join: "且" });
  const nodes = (r.html.match(/class="node"/g) || []).length;
  nodes === 6 ? ok("U2 数组式 lines ⇒ 6 个节点（不再塌成一个）") : bad("U2 节点数", nodes);
  /class="or">且</.test(r.html) ? ok("U3 out_join 生效（「且」而不是默认「或」）") : bad("U3 out_join", "没生效");
  /class="or">或</.test(renderCard({ kind: "arch", title: "x", lines: ["a|b"], outputs: ["甲|一", "乙|二"] }).html)
    ? ok("U4 不填 out_join 时仍是「或」")
    : bad("U4 默认连接词", "丢了");
}

console.log(`prove_wx_card_cli pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
