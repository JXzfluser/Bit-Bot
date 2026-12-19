/* 机器列表渲染 + 本地缓存（ARCH-02 / P0-3）
 *
 * 背景：boot() 里的 ListMachines 回合排在整条启动链末尾，机器列表要等内核回话才
 * 第一次画出来；窗口明明已经显示，机器区却一直空着。
 * 现在：render() 每次画完把最近一次结果写进 localStorage；下次启动 boot() 先用
 * 缓存立即画一版（毫秒级），等 ListMachines 真回来再由同一个 render() 覆盖。
 * e2e 仍按原顺序等 ListMachines 完成，这里只提前「看得见」，不改数据来源。
 *
 * 独立成文件而不是继续塞进 index.html：ADR 0016 AH-03/AH-04 给内联 script
 * 设了只降不涨的字节基线，新逻辑外移。
 */
(function () {
  "use strict";
  const CACHE_KEY = "bitbot:machines:v1";

  function save(machines) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(machines));
    } catch (_) {
      /* 隐私模式 / 配额满：缓存是加速手段，丢了也要能正常画 */
    }
  }

  function load() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      const arr = raw ? JSON.parse(raw) : null;
      return Array.isArray(arr) ? arr : null;
    } catch (_) {
      return null;
    }
  }

  function render(machines, t) {
    const machineList = document.getElementById("machine-list");
    if (!machineList) return false;
    if (!Array.isArray(machines) || machines.length === 0) return false;
    const tt = typeof t === "function" ? t : (k) => k;
    machineList.innerHTML = "";
    for (const m of machines) {
      const el = document.createElement("div");
      el.className = "machine-item";
      el.innerHTML = '<div class="name"></div><div class="meta"></div>';
      el.querySelector(".name").textContent = m.label || m.id || "?";
      el.querySelector(".meta").innerHTML =
        '<span class="kind-pill"></span><span class="st"></span><span class="seen"></span>';
      el.querySelector(".kind-pill").textContent = m.kind || "?";
      // 在线不是内核 seed 的固定答案：Host 只在「这台机器真的带着鉴权说过话」
      // 时才给 last_seen/presence_evidence。有证据就报在线并说清证据是什么时候的；
      // 没证据就明说没配对过，不借用内核的 disconnected 蒙一下。
      const st = String(m.status || "").toLowerCase();
      el.querySelector(".st").textContent =
        st === "connected" ? tt("machineOnline") : tt("machineOffline");
      const seen = el.querySelector(".seen");
      if (m.last_seen) {
        const at = Date.parse(String(m.last_seen));
        const ago = Number.isFinite(at) ? Math.max(0, Math.round((Date.now() - at) / 1000)) : null;
        if (st === "connected" && ago != null) seen.textContent = " · " + tt("machineSeenAgo", { n: ago });
        else if (ago != null) seen.textContent = " · " + tt("machineSeenStale", { n: ago });
        else seen.textContent = "";
      } else {
        seen.textContent = st === "connected" ? "" : " · " + tt("machineNeverPaired");
      }
      machineList.appendChild(el);
    }
    save(machines);
    return true;
  }

  window.bitbotMachineList = { render, load, save };
})();