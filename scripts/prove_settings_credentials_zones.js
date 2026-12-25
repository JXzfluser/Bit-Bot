#!/usr/bin/env node
"use strict";

/**
 * prove_settings_credentials_zones — 「设置 → 凭证与渠道」的分区与形状
 *
 * 第 268 轮：设置页不再维护第二套模型配置。原先的「本机大脑」表单
 * （服务商 / 模型 / Base URL / API Key / 温度 / 最大 token）与「备用渠道」
 * 四把 Key 和模型中心 v2 完全重复 —— 两套输入框写同一份配置，用户分不清
 * 哪份生效。现在这一屏只剩两张卡：
 *   1) #sec-zone-model      —— 只读「当前模型」状态 + 打开模型中心的主入口
 *   2) #sec-zone-capability —— 联网搜索 + 国内通信渠道（折叠）+ 敏感词过滤
 * 模型 / 供应商 / Key / 采样参数的唯一配置入口是模型中心（#model-modal）。
 *
 * 门禁钉住的形状：
 *   - 折叠外输入恰好是「联网搜索 3 栏 + 敏感词过滤 1 开关」，旧模型表单 id 一个都不在
 *   - 国内通信渠道 13 字段 + 入站地址全在 #ca-cn-box 这一个折叠里
 *   - 真机门要点的控件在明面上；保存条 sticky、状态在保存键左边
 *   - 文案三语齐全；负向对照逐条可翻红（不是恒真）
 *   - 页签条 = SETTINGS_TAB_KEYS（9 项同序），每个页签都有图标
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { readUiSource } = require("./lib_ui_source");
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log("  ✓ " + m); };
const bad = (m, d) => { fail++; console.log("  ✗ " + m + (d ? " — " + String(d).slice(0, 260) : "")); };

console.log("settings credentials zones proof（两张卡：模型指路 / 搜索与渠道）");

const html = readUiSource(REPO);
const rawHtml = fs.readFileSync(path.join(REPO, "hosts/desktop/index.html"), "utf8");
const css = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_chrome.css"), "utf8");
const compCss = fs.readFileSync(path.join(REPO, "hosts/desktop/ui_components.css"), "utf8");

/* ---------- 解析助手 ---------- */
function sliceOf(doc, fromNeedle, toNeedle) {
  const a = doc.indexOf(fromNeedle);
  const b = doc.indexOf(toNeedle);
  if (a < 0 || b < 0 || b < a) return "";
  return doc.slice(a, b);
}
function detailsRanges(text) {
  const out = [];
  let depth = 0, start = -1;
  const re = /<\/?details\b[^>]*>/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[0][1] === "/") {
      if (depth === 1) out.push([start, m.index + m[0].length]);
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      start = m.index;
      depth = 1;
    } else {
      depth += 1;
    }
  }
  return out;
}
function insideDetails(text, ranges, id) {
  const i = text.indexOf('id="' + id + '"');
  if (i < 0) return null;
  return ranges.some(([s, e]) => i > s && i < e);
}
function insideRange(text, range, id) {
  if (!range) return null;
  const i = text.indexOf('id="' + id + '"');
  if (i < 0) return null;
  return i > range[0] && i < range[1];
}
function controlsOutsideDetails(text) {
  const ranges = detailsRanges(text);
  const re = /<(?:input|select|textarea)\b[^>]*>/g;
  const ids = [];
  let m;
  while ((m = re.exec(text))) {
    const idm = /id="([^"]+)"/.exec(m[0]);
    if (!idm) continue;
    if (ranges.some(([s, e]) => m.index > s && m.index < e)) continue;
    ids.push(idm[1]);
  }
  return ids;
}
function dictSegments(doc) {
  /* 三语块的顶层键是 "zh-CN" / "zh-TW" / en —— 不能用 tabUpdates 当分界：
     词典里排在 tabUpdates 后面的键仍属于同一语言块。 */
  const a = doc.indexOf('"zh-CN": {');
  const b = doc.indexOf('"zh-TW": {');
  const c = doc.indexOf('\n      en: {');
  if (a < 0 || b < 0 || c < 0 || !(a < b && b < c)) return null;
  return [doc.slice(a, b), doc.slice(b, c), doc.slice(c)];
}

const CRED_START = 'id="secrets-panel"';
const PANEL_END = "<!-- 产物阅读面（替代 GP-92 全屏灯箱）";

const ZONES = ["sec-zone-model", "sec-zone-capability"];
const EXPECT_OUTSIDE = ["sec-search-provider", "sec-search-key", "sec-search-base", "sec-moderation"];
/* 旧模型配置 / 备用渠道 Key / 旧测试按钮：整屏与整份 index.html 都不该再出现。 */
const REMOVED = [
  "sec-llm-preset", "sec-llm-model", "sec-llm-base", "sec-llm-key",
  "sec-llm-temp", "sec-llm-max-tokens", "sec-llm-provider", "sec-llm-models",
  "sec-llm-test", "sec-llm-save-profile",
  "sec-qwen-key", "sec-doubao-key", "sec-moon-key", "sec-minimax-key",
  "sec-alt-channels", "sec-probe", "sec-apply-note", "sec-deepseek-link",
];
const CN_FIELDS = [
  "sec-ding-post", "sec-ding-hook", "sec-ding-secret",
  "sec-feishu-post", "sec-feishu-token", "sec-feishu-chat",
  "sec-feishu-encrypt", "sec-feishu-verify",
  "sec-wecom-post", "sec-wecom-token", "sec-wecom-agent", "sec-wecom-to",
  "sec-wecom-callback",
  "sec-inbound-url",
];
const MUST_SEE = ["sec-save", "sec-probe-cn", "sec-model-open", "sec-moderation", "sec-search-key"];
const TABS_EXPECTED = ["general", "account", "computer", "credentials", "usage", "updates", "prompts", "activity", "keys"];
const ct02 = (cssText) => TABS_EXPECTED.every((k) => cssText.includes(`[data-stab="${k}"]`));
const ct03 = (doc) => doc.includes('class="gp-row gp-account-row"')
  && doc.includes('class="gp-select gp-account-switch"')
  && !/id="gp-account-switch"[^>]*style=/.test(doc);
const ct04 = (doc, style) => doc.includes('id="st-prompt-status" class="st-status-note"')
  && /#st-prompt-status \{[\s\S]*?margin: 8px 0 0;/.test(style);
const ct05 = (doc) => ["secretNotConfiguredYet", "teamSharedDir"].every(
  (k) => (doc.match(new RegExp(k + ":", "g")) || []).length >= 3,
);

/* ---------- 断言：纯函数，正向与反向对照共用 ---------- */
const cl01 = (p) =>
  [...p.matchAll(/<div class="st-card" id="(sec-zone-[a-z]+)"/g)].map((m) => m[1]).join(",") === ZONES.join(",");
const cl01b = (p) => ZONES.every((z) => p.indexOf('id="' + z + '"') >= 0);

/* 折叠外只剩 4 个控件：联网搜索 3 栏 + 敏感词过滤 1 开关。旧模型表单不应再有输入框。 */
const cl02 = (p) => {
  const out = controlsOutsideDetails(p);
  return out.length === EXPECT_OUTSIDE.length && EXPECT_OUTSIDE.every((id) => out.includes(id));
};
const cl02b = (p) => REMOVED.every((id) => p.indexOf('id="' + id + '"') < 0);

/* 只剩 1 个折叠：#ca-cn-box，13 个渠道字段 + 入站地址都在里面。 */
const cl03 = (p) => {
  const r = detailsRanges(p);
  if (r.length !== 1) return false;
  return CN_FIELDS.every((id) => insideRange(p, r[0], id) === true)
    && p.indexOf('id="ca-cn-box"') > r[0][0] && p.indexOf('id="ca-cn-box"') < r[0][1];
};
const cl04 = (p) => {
  const r = detailsRanges(p);
  return MUST_SEE.every((id) => insideDetails(p, r, id) === false);
};
const cl05 = (p) => {
  const start = p.indexOf('class="st-foot"');
  if (start < 0) return false;
  const s = p.indexOf('id="sec-status"', start);
  const b = p.indexOf('id="sec-save"', start);
  return s > start && b > start;
};
const cl05b = (c) => {
  const rule = /body\.grok-ui \.st-foot \{([\s\S]*?)\}/.exec(c);
  return !!rule && /position:\s*sticky/.test(rule[1]) && /bottom:\s*0/.test(rule[1]);
};
const cl06 = (p) => {
  for (const m of p.matchAll(/<(span|div|button|p|label)\b[^>]*data-i18n="([^"]+)"[^>]*>/g)) {
    const tag = m[1];
    const after = p.slice(m.index + m[0].length);
    const closeAt = after.indexOf("</" + tag + ">");
    const inner = closeAt < 0 ? "" : after.slice(0, closeAt);
    if (/<[a-z]/i.test(inner)) return false;
  }
  return true;
};
const panelKeys = (p) => [...new Set([...p.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]))];
const cl07 = (doc, p) => {
  const segs = dictSegments(doc);
  if (!segs) return false;
  const keys = panelKeys(p);
  return keys.length >= 12 && keys.every((k) => segs.every((s) => s.includes(k + ":")));
};
const cl08 = (p) =>
  [...p.matchAll(/style="([^"]*)"/g)]
    .filter((m) => /(font\s*:|font-size|#[0-9a-fA-F]{3,8}|\brgba?\(|\bhsla?\()/.test(m[1]))
    .length === 0;
const cl09 = (p) =>
  /<button[^>]*id="sec-gate"[^>]*data-lab/.test(p) && /<pre[^>]*id="sec-gate-out"[^>]*data-lab/.test(p);
const cl11 = (doc) => {
  const fn = /function showSettingsTab\(key\)[\s\S]*?\n    \}/.exec(doc);
  if (!fn) return false;
  const body = fn[0];
  const at = body.indexOf("settings-meta");
  if (at < 0) return false;
  return /devModeOn\(\)/.test(body.slice(at)) && /metaEl\.textContent = "";/.test(body);
};
const cl12 = (p, c) =>
  p.includes('class="ca-cn-chev"')
  && c.includes(".ca-cn-sum::-webkit-details-marker")
  && /\.ca-cn-box\[open\] \.ca-cn-chev \{[\s\S]*?transform:\s*rotate/.test(c);
const cl13 = (p) => {
  const modelCard = p.indexOf('id="sec-zone-model"');
  const btn = p.indexOf('id="sec-model-open"');
  const cap = p.indexOf('id="sec-zone-capability"');
  const fold = p.indexOf("<details");
  return modelCard >= 0 && btn > modelCard && btn < cap && (fold < 0 || btn < fold);
};
const cl14 = (p) => {
  const zone = p.indexOf('id="sec-zone-model"');
  const conn = p.indexOf('id="sec-conn"');
  const dot = p.indexOf('id="sec-conn-dot"');
  const title = p.indexOf('id="sec-conn-title"');
  const firstInput = p.search(/<(?:input|select)\b/);
  return zone >= 0 && conn > zone && dot > conn && title > conn && firstInput > conn;
};
const cl15 = (p) =>
  p.indexOf('id="pairing-gen-btn"') < 0 && p.indexOf('id="sec-pairing-modal-hint"') < 0;
const cl16 = (p) => {
  const n = (p.match(/国内通信渠道/g) || []).length;
  return n === 1 && p.indexOf('id="cn-card-state"') >= 0;
};
const ct01 = (doc) => {
  const keys = /const SETTINGS_TAB_KEYS = \[([^\]]*)\]/.exec(doc);
  const bar = /<div id="settings-tabs">([\s\S]*?)<\/div>/.exec(doc);
  if (!keys || !bar) return false;
  const list = keys[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
  const tabs = [...bar[1].matchAll(/data-stab="([a-z]+)"/g)].map((m) => m[1]);
  return list.join(",") === TABS_EXPECTED.join(",") && tabs.join(",") === TABS_EXPECTED.join(",");
};
const ct06 = (p) => {
  const s = p.indexOf('id="sec-status"');
  const save = p.indexOf('id="sec-save"');
  const cn = p.indexOf('id="sec-probe-cn"');
  const gate = p.indexOf('id="sec-gate"');
  return s > 0 && s < save && save < cn && cn < gate;
};

/* ---------- 正向 ---------- */
const panel = (() => {
  const raw = sliceOf(html, CRED_START, PANEL_END);
  return raw.replace(/<!--[\s\S]*?-->/g, "");
})();
if (!panel) {
  bad("取不到凭证屏（锚点 id=\"secrets-panel\" 或面板尾注释漂了）", JSON.stringify({ cred: !!panel }));
} else {
  if (cl01(panel)) ok("CL-01 恰好 " + ZONES.length + " 张分区卡，顺序 = 模型指路 → 搜索与渠道");
  else bad("CL-01 分区卡形状漂了", JSON.stringify([...panel.matchAll(/<div class="st-card" id="(sec-zone-[a-z]+)"/g)].map((m) => m[1])));

  if (cl01b(panel)) ok("CL-01b " + ZONES.length + " 个分区 id 都在（真机门与文档按 id 找）");
  else bad("CL-01b 缺分区 id", JSON.stringify(ZONES.filter((z) => panel.indexOf('id="' + z + '"') < 0)));

  if (cl02(panel)) ok("CL-02 折叠外输入恰好 " + EXPECT_OUTSIDE.length + " 个 = 联网搜索 3 栏 + 敏感词过滤 1 开关（模型表单一栏不剩）");
  else bad("CL-02 折叠外的栏位变了", JSON.stringify({ got: controlsOutsideDetails(panel), want: EXPECT_OUTSIDE }));

  if (cl02b(panel)) ok("CL-02b 旧模型配置 / 备用渠道 Key / 旧测试按钮 " + REMOVED.length + " 个 id 全部下线（单一事实来源）");
  else bad("CL-02b 旧模型表单还在凭证页里（两套入口会互相打架）", JSON.stringify(REMOVED.filter((id) => panel.indexOf('id="' + id + '"') >= 0)));

  if (cl02b(rawHtml) && cl02b(html)) ok("CL-02c 整份界面源里也不再出现旧模型表单 id（不只靠切片躲过扫描）");
  else bad("CL-02c 旧模型表单 id 还残留在界面源别处", JSON.stringify(REMOVED.filter((id) => rawHtml.includes('id="' + id + '"') || html.includes('id="' + id + '"'))));

  if (cl03(panel)) ok("CL-03 只剩 1 个折叠 #ca-cn-box，装齐 " + CN_FIELDS.length + " 个渠道字段 + 入站地址");
  else bad("CL-03 折叠数量或归属不对", JSON.stringify({ folds: detailsRanges(panel).length, cn: CN_FIELDS.map((id) => insideDetails(panel, detailsRanges(panel), id)) }));

  if (cl04(panel)) ok("CL-04 真机门按 visible 点的 " + MUST_SEE.length + " 个控件都在明面上（没被折叠吃掉）");
  else bad("CL-04 有门依赖的控件被收进折叠或消失", JSON.stringify({ gone: MUST_SEE.filter((id) => insideDetails(panel, detailsRanges(panel), id) !== false) }));

  if (cl05(panel)) ok("CL-05 状态行与保存键在同一条里（点完保存，结果就在按钮左边）");
  else bad("CL-05 #sec-status 不在 #sec-foot 里");
  if (cl05b(css)) ok("CL-05b .st-foot 是 sticky 吸底");
  else bad("CL-05b .st-foot 没有 sticky", "规则缺失或属性被删");

  if (cl06(panel)) ok("CL-06 带 data-i18n 的标签里没有元素子节点（applier 是 textContent 覆盖）");
  else bad("CL-06 data-i18n 挂在含子节点的标签上", "切语言会吃掉嵌套内容");

  if (cl07(html, panel)) ok("CL-07 这一屏 " + panelKeys(panel).length + " 条字典键在 zh-CN / zh-TW / en 三本字典里都齐");
  else bad("CL-07 有语言缺键", JSON.stringify({ keys: panelKeys(panel).filter((k) => { const segs = dictSegments(html); return !segs || !segs.every((s) => s.includes(k + ":")); }) }));

  if (cl08(panel)) ok("CL-08 这一屏 0 处行内字面字号/色/裸色值");
  else bad("CL-08 又写回行内字面量了", JSON.stringify([...panel.matchAll(/style="([^"]*)"/g)].filter((m) => /(font\s*:|font-size|#[0-9a-fA-F]{3,8})/.test(m[1])).map((m) => m[1].slice(0, 40))));

  if (cl09(panel)) ok("CL-09「跑验收门禁」与它的输出框都带 data-lab（产品态不占按钮位）");
  else bad("CL-09 开发动作在产品态露着");

  if (cl11(html)) ok("CL-11 产品态不往 #settings-meta 写字串");
  else bad("CL-11 showSettingsTab 在产品态也写诊断行");

  if (cl12(panel, css)) ok("CL-12 渠道折叠自带 chevron 指示器，展开时旋转");
  else bad("CL-12 折叠看不出可以点", "summary 里没有指示器或 CSS 缺规则");

  if (cl13(panel)) ok("CL-13「打开模型中心」在第一张卡内、任何折叠之前");
  else bad("CL-13 模型入口位置漂了");

  if (cl14(panel)) ok("CL-14 第一张卡先给「当前模型」结论区（状态 + 名称 + 指路），整屏第一个输入框在它之后");
  else bad("CL-14 结论区不见了或又被埋到表单后面");

  if (cl15(panel)) ok("CL-15 配对码只有「账户」一个入口（凭证页不再有第二颗按钮）");
  else bad("CL-15 凭证页又长出第二个配对入口");

  if (cl16(panel)) ok("CL-16「国内通信渠道」整屏只写一次");
  else bad("CL-16 渠道卡标题写了 " + (panel.match(/国内通信渠道/g) || []).length + " 遍");

  if (ct01(html)) ok("CT-01 页签条 " + TABS_EXPECTED.length + " 个按钮 = 渲染器 SETTINGS_TAB_KEYS，同序");
  else bad("CT-01 页签条与路由表不一致", JSON.stringify({
    keys: (/const SETTINGS_TAB_KEYS = \[([^\]]*)\]/.exec(html) || [])[1],
    tabs: ((/<div id="settings-tabs">([\s\S]*?)<\/div>/.exec(html) || [])[1] || "").match(/data-stab="[a-z]+"/g),
  }));
  if (ct02(css)) ok("CT-02 " + TABS_EXPECTED.length + " 个页签都有图标");
  else bad("CT-02 页签缺图标", TABS_EXPECTED.filter((k) => !css.includes(`[data-stab="${k}"]`)).join(","));
  if (ct03(html)) ok("CT-03 账户两行走 class、输入框可增宽");
  else bad("CT-03 账户行仍靠行内样式或输入框固定宽度");
  if (ct04(html, compCss)) ok("CT-04 提示词状态行与按钮保持 8px 间距");
  else bad("CT-04 提示词状态行仍复用 .st-note 的负上边距");
  if (ct05(html)) ok("CT-05 动态 t() 键三语齐全");
  else bad("CT-05 动态 t() 键缺词条", ["secretNotConfiguredYet", "teamSharedDir"].filter((k) => (html.match(new RegExp(k + ":", "g")) || []).length < 3).join(","));
  if (ct06(panel)) ok("CT-06 页脚顺序：状态 → 保存 → 试连国内渠道 → 验收门禁");
  else bad("CT-06 页脚按钮顺序漂了");

  /* ---------- 负向对照 ---------- */
  const NEG = [
    ["CL-01", "把能力卡改名成第三张区", cl01, panel.replace('id="sec-zone-capability"', 'id="sec-zone-extra"')],
    ["CL-01b", "删掉模型卡的 id", cl01b, panel.replace('id="sec-zone-model"', 'class="gone"')],
    ["CL-02", "往折叠外塞一个输入框", cl02, panel.replace('<div class="st-card" id="sec-zone-model">', '<div class="st-card" id="sec-zone-model"><input id="sec-extra" type="text">')],
    ["CL-02b", "把旧模型 Key 输入框塞回凭证页", cl02b, panel.replace('<div class="st-card" id="sec-zone-model">', '<div class="st-card" id="sec-zone-model"><input id="sec-llm-key" type="password">')],
    ["CL-02c", "把旧模型表单 id 塞回 index.html 别处", (x) => cl02b(x), rawHtml.replace('<div id="secrets-panel"', '<input id="sec-llm-model">\n<div id="secrets-panel"')],
    ["CL-03", "把入站地址搬出渠道折叠", cl03, panel.replace('<div class="st-subline"><span class="st-field-name" data-i18n="credInboundLabel">', '</details></div><div class="st-subline"><span class="st-field-name" data-i18n="credInboundLabel">')],
    ["CL-04", "把 #sec-save 塞进折叠", cl04, panel.replace('<details class="ca-cn-box" id="ca-cn-box">', '<details open class="ca-cn-box" id="ca-cn-box"><button id="sec-save">保存</button>')],
    ["CL-05", "状态行搬出保存条", cl05, panel.replace('<div id="sec-status" class="st-foot-status">…</div>', '')],
    ["CL-05b", "保存条 sticky 换成 static", cl05b, css.replace(/body\.grok-ui \.st-foot \{([\s\S]*?)\}/, (m0) => m0.replace("position: sticky", "position: static"))],
    ["CL-06", "data-i18n 挂到含子节点的标题", cl06, panel.replace('<div class="st-card-title"><span data-i18n="credZoneModel">', '<div class="st-card-title" data-i18n="credZoneModel"><span>')],
    ["CL-07", "简体字典删掉一条分区文案的键", (x) => cl07(x, panel), html.replace('credZoneModelNote: "换模型', 'credZoneModelNoteX: "换模型')],
    ["CL-08", "给入站地址写回行内字体", cl08, panel.replace('<div data-i18n="secInboundUrl" id="sec-inbound-url" class="st-readout">', '<div id="sec-inbound-url" class="st-readout" style="font:12px/1.5 ui-monospace,monospace">')],
    ["CL-09", "验收门禁按钮去掉 data-lab", cl09, panel.replace('<button data-i18n="secGate" type="button" id="sec-gate" class="bb-btn bb-btn-sm" data-lab>', '<button type="button" id="sec-gate" class="bb-btn bb-btn-sm">')],
    ["CL-11", "切页签时无条件写诊断行", cl11, html.replace('if (metaEl && typeof devModeOn === "function" && devModeOn()) {', "if (metaEl) {")],
    ["CL-12", "删掉渠道折叠的 chevron 指示器", (x) => cl12(x, css), panel.replace(/<svg class="ca-cn-chev"[\s\S]*?<\/svg>/, "")],
    ["CL-13", "把打开模型中心按钮挪到第二张卡", cl13, panel.replace('<button type="button" class="bb-btn bb-btn-sm" id="sec-model-open" data-i18n="secModelOpen">打开模型中心</button>', '').replace('<div class="st-card" id="sec-zone-capability">', '<div class="st-card" id="sec-zone-capability"><button type="button" id="sec-model-open">打开模型中心</button>')],
    ["CL-14", "摘掉结论区状态点", cl14, panel.replace('id="sec-conn-dot"', 'data-x="dot"')],
    ["CL-15", "把第二颗「生成配对码」塞回凭证卡", cl15, panel.replace('<div class="st-note" data-i18n="credCapNote">', '<div class="gp-row"><button type="button" id="pairing-gen-btn" class="bb-btn bb-btn-sm">生成配对码</button></div><div class="st-note" data-i18n="credCapNote">')],
    ["CL-16", "折叠卡里再抄一遍自己的标题", cl16, panel.replace('<span data-i18n="cnCardState" id="cn-card-state" class="ca-cn-state">', '<span class="ca-cn-title">国内通信渠道</span><span id="cn-card-state" class="ca-cn-state">')],
    ["CT-01", "页签条多一个按钮但路由表没加", ct01, html.replace('<button type="button" class="settings-tab-btn" data-stab="updates"', '<button type="button" class="settings-tab-btn" data-stab="phone">手机</button>\n        <button type="button" class="settings-tab-btn" data-stab="updates"')],
    ["CT-02", "删掉提示词页签的图标选择器", ct02, css.replace('body.grok-ui .settings-tab-btn[data-stab="prompts"] {', 'body.grok-ui .settings-tab-btn[data-stab="prompts-x"] {')],
    ["CT-03", "账户行退回行内排版", ct03, html.replace('class="gp-row gp-account-row"', 'class="gp-row"')],
    ["CT-04", "提示词状态行退回 .st-note", (x) => ct04(x, compCss), html.replace('id="st-prompt-status" class="st-status-note"', 'id="st-prompt-status" class="st-note"')],
    ["CT-05", "删掉一个动态键词条", ct05, html.replace('secretNotConfiguredYet: "尚未配置",', '')],
    ["CT-06", "把试连国内渠道挪到保存前", ct06, panel.replace('<button data-i18n="secProbeCn" type="button" id="sec-probe-cn" class="bb-btn bb-btn-sm">试连国内渠道</button>', '').replace('<div id="sec-status" class="st-foot-status">…</div>', '<div id="sec-status" class="st-foot-status">…</div><button id="sec-probe-cn" type="button">试连</button>')],
  ];
  const red = [];
  for (const [key, what, fn, mutated] of NEG) {
    if (fn(mutated)) bad("CL-10 " + key + " 打不红 = 假覆盖", what);
    else red.push(key);
  }
  if (red.length === NEG.length) {
    ok("CL-10 负向对照 " + red.length + "/" + NEG.length + " 条全部翻红（每条断言都能被真实改动打翻）");
  }
  console.log("      · 逐条：" + red.join(" ") + " ✓可翻红");
}

console.log("\nprove_settings_credentials_zones: PASS=" + pass + " FAIL=" + fail);
process.exit(fail === 0 ? 0 : 1);