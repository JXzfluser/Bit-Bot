"use strict";

/**
 * ipc/cockpit.js — 自定义驾驶舱（我的工作台）IPC 域（第 215 轮 / Phase 0）。
 *
 * 通道：
 *   bitbot:cockpit:read  只读：返回当前 cockpit；首次使用（无文件 / 空舱）给默认起步舱。
 *   bitbot:cockpit:save  写：payload.action 走 cockpit_store 纯函数 mutate，原子落盘后回显整舱。
 *
 * 纪律：异步 IPC，不新增同步通道；域文件只依赖 ctx，不 require main.js。
 */

const cockpit = require("../../shared/cockpit_store");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const dataRoot = ctx.dataRoot;

  function baseFromDisk() {
    const c = cockpit.loadCockpit(dataRoot);
    /* 缺文件 / 空舱：以默认起步舱为底（与 read 回退一致），避免首改丢种子。 */
    if (!c.views.length && !c.widgets.length) return cockpit.defaultSeed();
    return c;
  }

  ipcMain.handle("bitbot:cockpit:read", async () => {
    try {
      let c = cockpit.loadCockpit(dataRoot);
      let seeded = false;
      if (!c.views.length && !c.widgets.length) {
        c = cockpit.defaultSeed();
        seeded = true;
        /* 首读即把种子落盘，后续写以磁盘种子为底，避免种子只活在客户端。 */
        cockpit.saveCockpit(dataRoot, c);
      }
      return { ok: true, cockpit: c, seeded };
    } catch (err) {
      return {
        ok: false,
        error: String(err && err.message ? err.message : err),
        cockpit: cockpit.emptyCockpit(),
        seeded: false,
      };
    }
  });

  ipcMain.handle("bitbot:cockpit:save", async (_e, payload) => {
    try {
      let c = baseFromDisk();
      const action = payload && payload.action;
      if (action && typeof action === "object") {
        const op = String(action.op || "");
        switch (op) {
          case "upsertWidget":
            c = cockpit.upsertWidget(c, action.widget);
            break;
          case "removeWidget":
            c = cockpit.removeWidget(c, action.id);
            break;
          case "setSpan":
            c = cockpit.setSpan(c, action.id, action.span);
            break;
          case "setHidden":
            c = cockpit.setHidden(c, action.id, action.hidden);
            break;
          case "appendWidgetToView":
            c = cockpit.appendWidgetToView(c, action.id, action.viewId);
            break;
          default:
            return { ok: false, error: "unknown_action", cockpit: c };
        }
      } else if (payload && payload.cockpit) {
        c = payload.cockpit;
      }
      const saved = cockpit.saveCockpit(dataRoot, c);
      return { ok: true, cockpit: saved };
    } catch (err) {
      return {
        ok: false,
        error: String(err && err.message ? err.message : err),
        cockpit: cockpit.emptyCockpit(),
      };
    }
  });
}

module.exports = { register };
