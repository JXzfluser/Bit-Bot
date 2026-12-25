// 需求台 Sand 装饰器（第 209 轮 A23）：只读 DOM，不改需求台的数据/交互逻辑。
// 需求卡的 `.im-st` 只有文本没有状态键，样式无法按状态上色；这里按 hosts/shared/issue_card.js
// 的 BOT_STATE 文本口径补上 `data-k`，供 botark_issue_desk.css 用 badge token 上色。
(() => {
  "use strict";
  const TEXT_TO_K = {
    "待接": "queued",
    "已分工": "planned",
    "施工中": "building",
    "待验收": "review",
    "等你补": "needs-info",
    "已关": "done",
  };

  function tagChips(root) {
    if (!root || !root.querySelectorAll) return;
    const chips = root.querySelectorAll(".im-st:not([data-k])");
    for (const chip of chips) {
      const t = (chip.textContent || "").trim();
      const k = TEXT_TO_K[t];
      if (k) chip.dataset.k = k;
      else chip.dataset.k = "other";
    }
  }

  function scan() {
    const main = document.getElementById("issues-main");
    if (main) {
      tagChips(main);
      const detail = document.getElementById("im-detail");
      if (detail && !detail.hidden) tagChips(detail);
    }
  }

  function boot() {
    scan();
    const main = document.getElementById("issues-main");
    if (main && typeof MutationObserver !== "undefined") {
      let queued = false;
      const obs = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => {
          queued = false;
          scan();
        });
      });
      obs.observe(main, { childList: true, subtree: true });
    }
    setInterval(scan, 800);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();