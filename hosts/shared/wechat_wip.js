"use strict";

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.__bitbotWechatWip = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
/**
 * 在制品上限（WIP cap）：积压到阈值、本周又一篇没发时，停手。
 *
 * 为什么要这条规则（第 87 轮）：
 *   第 79 轮把「待发」推到 1 篇之后，第 80–86 轮每一轮都在加「让人愿意点发表」的东西——
 *   交接包、首图、门面闸、排序、粘贴页自检、通道口径。七轮下来队列从 1 涨到 8，
 *   发表数一直是 0。继续产新稿就是拿产出冒充进展：稿子越多，人要挑的越多，
 *   那一下点击反而更远。
 *
 * 判据（只有两个数，都能从板上直接数出来）：
 *   need_you >= WIP_CAP 且 published_this_week === 0  ⇒ 冻结新稿。
 *   本周真发出去一篇就自动解冻，不需要谁去改配置。
 *
 * 冻结的边界：
 *   - 只拦「建新稿」。改存量（落稿 / 审稿 / design / 出包 / 重推）一律不拦，
 *     积压期的产能就是该花在这些上面。
 *   - 人明确要写新稿时 `--force` 就过。规则是让「我知道队列已经满了」变成显式动作，
 *     不是把路堵死。
 *
 * 界面也要这份口径（`index.html` 先加载本文件、挂 `__bitbotWechatWip`）：
 * 渲染层不 require，拿不到模块时 `feltLoopView` 会退回「没冻结」——
 * 那是一个会说假话的字段（实际冻结、界面报 false）。所以按 `wechat_pick.js`
 * 同样的 UMD 写，两处同一份判据。
 */

const WIP_CAP = 5;

/**
 * @param {{needYou?:number, publishedThisWeek?:number}} o
 * @returns {{frozen:boolean, cap:number, need_you:number, published_this_week:number,
 *            code:string, reason:string, exits:string[]}}
 */
function gateOf(o) {
  const src = o && typeof o === "object" ? o : {};
  const needYou = Math.max(0, Number(src.needYou) || 0);
  const published = Math.max(0, Number(src.publishedThisWeek) || 0);
  const frozen = published === 0 && needYou >= WIP_CAP;
  return {
    frozen,
    cap: WIP_CAP,
    need_you: needYou,
    published_this_week: published,
    code: frozen ? "wip_frozen" : "",
    reason: frozen
      ? "箱里 " + needYou + " 篇一件没发（本周已发 " + published + " 篇）：产线冻结，先发一篇再写新的"
      : "",
    exits: frozen
      ? ["先发一篇（箱里任选其一，板上那篇是主推）", "确实要写新稿：node scripts/wx.js new … --force"]
      : [],
  };
}

/**
 * 板上一行。没有主推标题时只报事实，不点谁 —— 点名要点对，
 * 否则人搜不到那篇（第 82 轮「箱里另有 1 篇缺件」就是这么踩的）。
 */
function lineOf(gate, opt) {
  const g = gate && typeof gate === "object" ? gate : gateOf({});
  if (!g.frozen) return "";
  const title = String((opt && opt.title) || "").trim();
  const head = "产线已冻结：箱里 " + g.need_you + " 篇一件没发（本周已发 " + g.published_this_week + " 篇）。";
  const mid = title ? "先把《" + title + "》发出去，再写新的。" : "先发一篇，再写新的。";
  return head + mid + "确实要写新稿：加 --force。";
}

/** 从 `statusBoard()` 的返回里数出这两个数，别让调用方自己数（两处数法会漂）。 */
function gateFromBoard(board) {
  const b = board && typeof board === "object" ? board : {};
  const needYou = Array.isArray(b.need_you) ? b.need_you.length : 0;
  const north = b.north && typeof b.north === "object" ? b.north : {};
  return gateOf({ needYou, publishedThisWeek: Number(north.published_this_week) || 0 });
}

return { WIP_CAP, gateOf, lineOf, gateFromBoard };
});