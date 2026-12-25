"use strict";

/**
 * ipc/cockpit.js — 自定义驾驶舱（我的工作台）IPC 域（第 215 轮 / Phase 0）。
 *
 * 通道：
 *   bitbot:cockpit:read  只读：返回当前 cockpit + 数据源快照 sources；首次使用（无文件 / 空舱）给默认起步舱。
 *   bitbot:cockpit:save  写：payload.action 走 cockpit_store 纯函数 mutate，原子落盘后回显整舱。
 *
 * 数据源（第 218 轮）：sources 由 cockpit_sources.collectAll(dataRoot) 现采（studio = 公众号只读快照），
 * 每次 read 都重新采集 —— 顶栏「刷新」= 重新 read，不需要单独的刷新通道。
 *
 * 纪律：异步 IPC，不新增同步通道；域文件只依赖 ctx，不 require main.js。
 */

const cockpit = require("../../shared/cockpit_store");
const cockpitSources = require("../../shared/cockpit_sources");

function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const dataRoot = ctx.dataRoot;

  function baseFromDisk() {
    /* 缺文件 / 空舱 → 默认起步舱；旧版默认种子 → 第 251 轮场景种子（与 read 一致），避免首改丢种子。 */
    return cockpit.loadOrSeed(dataRoot).cockpit;
  }

  ipcMain.handle("bitbot:cockpit:read", async () => {
    try {
      const r0 = cockpit.loadOrSeed(dataRoot);
      const c = r0.cockpit;
      const seeded = Boolean(r0.seeded);
      const upgraded = Boolean(r0.upgraded);
      if (seeded || upgraded) {
        /* 首读 / 旧种子升级：立即落盘，后续写以磁盘为底，避免种子只活在客户端。 */
        cockpit.saveCockpit(dataRoot, c);
      }
      /* 数据源读数永远现采：读失败也只落到 sources[kind].{ok:false,error}，不让整页读挂。 */
      const sources = cockpitSources.collectAll(dataRoot);
      return { ok: true, cockpit: c, seeded, upgraded, sources };
    } catch (err) {
      return {
        ok: false,
        error: String(err && err.message ? err.message : err),
        cockpit: cockpit.emptyCockpit(),
        seeded: false,
        sources: {},
      };
    }
  });

  /* 第 261 轮：抓一轮热点源（RSS/JSON → events.json）。async 通道；结果形状同 cockpit_methods 的 hotCollect。 */
  ipcMain.handle("bitbot:cockpit:hotCollect", async (_e, payload) => {
    try {
      const hotCollect = require("../../shared/hot_collect");
      const o = payload && typeof payload === "object" ? payload : {};
      return await hotCollect.collectHot({
        dataRoot,
        dryRun: o.dryRun === true,
        timeoutMs: Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : 8000,
      });
    } catch (err) {
      return { ok: false, state: "fail", code: "all_failed", error: "热点抓取失败", sources: [], events: 0, incoming: 0, qualified: 0, written: false };
    }
  });

  ipcMain.handle("bitbot:cockpit:save", async (_e, payload) => {
    try {
      let c = baseFromDisk();
      const action = payload && payload.action;
      let viewId;
      if (action && typeof action === "object") {
        /* 单一 reducer：写操作语义只在 cockpit_store.applyAction 定义一份（第 217 轮去重）。 */
        const r = cockpit.applyAction(c, action);
        if (!r.ok) return { ok: false, error: r.error, cockpit: r.cockpit };
        c = r.cockpit;
        viewId = r.viewId;
      } else if (payload && payload.cockpit) {
        c = payload.cockpit;
      }
      const saved = cockpit.saveCockpit(dataRoot, c);
      return viewId ? { ok: true, cockpit: saved, viewId } : { ok: true, cockpit: saved };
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
