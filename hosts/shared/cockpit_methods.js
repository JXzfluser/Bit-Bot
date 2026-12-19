"use strict";

/**
 * cockpit_methods.js — 驾驶舱（我的工作台）运行时方法注册（第 216 轮从 runtime_server.js 拆出）。
 *
 * 为什么拆：ADR 0016 / AH-05 规定 runtime_server.js 是巨型文件、不准再往里面堆方法；
 * 新方法按「一个域一个模块」挂在共享目录，由 runtime_server.js 一行注册。
 *
 * 通道语义见 hosts/desktop/ipc/cockpit.js；纯数据逻辑在 cockpit_store.js。
 */

function register(methods, dataRoot) {
  methods.set("cockpit.read", {
    write: false,
    run: async () => {
      const cockpit = require("./cockpit_store");
      const cockpitSources = require("./cockpit_sources");
      let c = cockpit.loadCockpit(dataRoot);
      let seeded = false;
      if (!c.views.length && !c.widgets.length) {
        c = cockpit.defaultSeed();
        seeded = true;
        /* 首读即落盘，后续写以磁盘种子为底，避免种子只活在客户端。 */
        cockpit.saveCockpit(dataRoot, c);
      }
      /* 数据源快照现采（第 218 轮）：失败只落 sources[kind].{ok:false,error}，不抛。 */
      let sources = {};
      try { sources = cockpitSources.collectAll(dataRoot); } catch (_) { sources = {}; }
      return { ok: true, cockpit: c, seeded, sources };
    },
  });

  methods.set("cockpit.save", {
    write: true,
    run: async (payload) => {
      const cockpit = require("./cockpit_store");
      let c = cockpit.loadCockpit(dataRoot);
      if (!c.views.length && !c.widgets.length) c = cockpit.defaultSeed();
      const action = payload && payload.action;
      let viewId;
      if (action && typeof action === "object") {
        /* 与桌面 IPC 共用 cockpit_store.applyAction，写语义只留一份（第 217 轮）。 */
        const r = cockpit.applyAction(c, action);
        if (!r.ok) return { ok: false, error: r.error, cockpit: r.cockpit };
        c = r.cockpit;
        viewId = r.viewId;
      } else if (payload && payload.cockpit) {
        c = payload.cockpit;
      }
      const saved = cockpit.saveCockpit(dataRoot, c);
      return viewId ? { ok: true, cockpit: saved, viewId } : { ok: true, cockpit: saved };
    },
  });
}

module.exports = { register };