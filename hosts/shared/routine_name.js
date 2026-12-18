"use strict";

/**
 * 第 137 轮（第八轮走查 G-07）：定时任务的「白话任务名」。
 * 真机里定时任务行直接把提示词原文（「接着改已有稿子，不要新建：id 是 2026…」）
 * 当标题摆出来，又长又是写给机器看的。这里按提示词里真正要做的事收成一句人话；
 * 有显式 name/title 就优先用它。全文仍留在 title 悬停里可核对。
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.__bitbotRoutineName = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function routinePlainName(r) {
    const row = r && typeof r === "object" ? r : {};
    const named = String(row.name || row.title || "").replace(/\s+/g, " ").trim();
    if (named) return named.length > 16 ? named.slice(0, 15) + "…" : named;
    const raw = String(row.prompt || "").replace(/\s+/g, " ").trim();
    if (!raw) return String(row.id || "定时任务");
    /* 去掉写给机器看的 id / 括号备注，避免「id 是 2026…」混进标题。 */
    const p = raw
      .replace(/id\s*[是为:：]\s*[0-9A-Za-z_-]{4,}/gi, " ")
      .replace(/[（(][^）)]{0,48}[）)]/g, " ")
      .trim();
    if (/接着改|改已有|不要新建|修改|润色|重写|按审稿意见改/.test(p)) return "改旧稿进草稿箱";
    if (/复盘|总结|日报|周报/.test(p)) return /每日|每天/.test(p) ? "每日复盘" : (/周/.test(p) ? "每周复盘" : "内容复盘");
    if (/选题|找题|今日料|信源|热点/.test(p)) return "找今天的选题";
    if (/审稿|校对|审一遍|核对/.test(p)) return "审一遍稿子";
    if (/推草稿|草稿箱|发表|发布/.test(p)) return "推进草稿箱";
    if (/排版/.test(p)) return "排版";
    if (/写|撰|起稿|出稿/.test(p)) return "写一篇新稿";
    const first = p.split(/[，,。；;\n]/)[0].replace(/[0-9a-f]{8,}/gi, "").trim();
    if (!first) return "定时任务";
    return first.length > 14 ? first.slice(0, 13) + "…" : first;
  }
  return { routinePlainName: routinePlainName };
});
