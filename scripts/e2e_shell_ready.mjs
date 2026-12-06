/* e2e_shell_ready.mjs — 真壳「可以开始点」的统一前置。
 *
 * 两件会被每个 e2e 门禁各踩一遍的事：
 *
 * ① 侧栏是收着的。这是**用户自己的偏好**（data/desktop/settings.json 里
 *    sidebar_collapsed:true），门禁跑在 data/ 的快照上 ⇒ 一起被带进来。
 *    v16 收起后 #agents 整块 display:none，侧栏里的「+ 新对话」和群行宽度都是 0：
 *    Playwright 会卡在 actionability 上 20 秒，看起来像「按钮点不动」，
 *    其实是门禁继承了用户态，不是产品缺陷。回退走产品自己的入口
 *    #sidebar-reopen-tab（左边缘那条细长重开条）。
 *
 * ② settings.get() 比首帧晚到，boot 里会回放 sidebar_collapsed。判「现在展开了」
 *    必须等这次回放落地（dataset.sidebar 被写过），否则会在
 *    「默认展开 → 设置到达 → 收回」这条时间线中间误判。
 */

/** 等壳稳定（设置回放落地 + 侧栏展开），返回是否替用户展开过。 */
export async function ensureShellReady(win, opts = {}) {
  const settleMs = Number(opts.settleMs || 8000);
  await win.evaluate(async (ms) => {
    const t0 = performance.now();
    while (performance.now() - t0 < ms && !document.body.dataset.sidebar) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }, settleMs);
  const collapsed = await win.evaluate(() => document.body.classList.contains("sidebar-collapsed"));
  if (!collapsed) return false;
  await win.evaluate(() => {
    const t = document.getElementById("sidebar-reopen-tab");
    if (t) t.click();
  });
  await win.waitForFunction(() => !document.body.classList.contains("sidebar-collapsed"), null, { timeout: 15000 });
  /* 展开后要能站住：实测过「展开 268 → 半秒后被收回 0」，所以再看一眼。 */
  await win.waitForTimeout(500);
  const again = await win.evaluate(() => document.body.classList.contains("sidebar-collapsed"));
  if (again) throw new Error("侧栏展开后被自己收回去了（settings 回放覆盖了用户动作）");
  return true;
}

/** 按 id 点一个「有面积、在最上层」的入口：证明它在，再走同一条事件处理器。 */
export async function tapId(win, id, label) {
  const st = await win.evaluate((target) => {
    const el = document.getElementById(target);
    if (!el) return { found: false };
    const r = el.getBoundingClientRect();
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const top = r.width > 0 && r.height > 0 ? document.elementFromPoint(cx, cy) : null;
    return {
      found: true,
      rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
      onTop: Boolean(top && (top === el || el.contains(top))),
    };
  }, id);
  if (!st.found) throw new Error("入口不存在：" + id);
  if (!(st.rect[2] > 0 && st.rect[3] > 0)) throw new Error("入口没有面积（" + label + "）：" + id + " " + JSON.stringify(st.rect));
  await win.evaluate((target) => document.getElementById(target).click(), id);
  return st;
}
