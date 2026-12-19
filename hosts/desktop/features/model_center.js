/* features/model_center.js — 模型中心（核心服务内置路由）。
 *
 * 第 208 轮：不再依赖外部 Magpie 网关进程。MoonBit 内核只发 llm_chat
 * effect（带 provider/model），账号、密钥、协议转换、流式解析与回退都在
 * Host FFI（核心服务）里；界面展示的是核心服务回显的 routes 路由表。
 *
 * 页面四段：内置模型路由 / 可用模型 / 当前路由与回退 / 直连供应商备选。
 * 只经 window.__bbModelCenter 与 app_main.js 通信，不直接碰内部闭包。
 * 注：mcGateway* 是上一轮留下的字典键名，语义现为「内置路由」，未改键名
 * 是为了不动三语键集；界面上不会出现「网关未连接」这类状态。
 */
(function () {
  "use strict";

  let C = null;
  let renderSeq = 0;

  function T(key, vars) {
    if (C && typeof C.t === "function") return C.t(key, vars);
    if (typeof window.bitbotT === "function") return window.bitbotT(key, vars);
    return key;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }

  function btn(text, cls, fn) {
    const b = el("button", "mc-btn " + (cls || ""), text);
    b.type = "button";
    if (typeof fn === "function") b.addEventListener("click", fn);
    return b;
  }

  function pill(text, kind) {
    const p = el("span", "mc-pill", text);
    if (kind) p.dataset.kind = kind;
    return p;
  }

  function secHead(title, sub, right) {
    const h = el("div", "mc-sec-head");
    const box = el("div", "mc-sec-titles");
    box.appendChild(el("div", "mc-sec-title", title));
    if (sub) box.appendChild(el("div", "mc-sec-sub", sub));
    h.appendChild(box);
    if (right) h.appendChild(right);
    return h;
  }

  function activePrimary(cat) {
    const a = (cat && cat.active) || {};
    if (!a.provider_id) return T("modelNone");
    const model = String(a.model || "").trim();
    return String(a.label || a.provider_id) + (model ? " · " + model : "");
  }

  /** 核心服务回显 routes 优先；老版本 Host 没回显时就用目录就地汇总。 */
  function routerData(cat) {
    const raw = cat && cat.routes;
    if (raw && Array.isArray(raw.routes)) return raw;
    const a = (cat && cat.active) || {};
    const out = [];
    for (const p of (cat && cat.providers) || []) {
      if (!p || (p.gateway && !(p.models || []).length)) continue;
      const ids = (Array.isArray(p.models) && p.models.length ? p.models : [p.model]).filter(Boolean);
      for (const m of ids) out.push({
        provider: p.id, label: p.label || p.id, model: String(m), source: "catalog",
        key_configured: Boolean(p.key_configured), active: Boolean(p.active),
        gateway: Boolean(p.gateway),
        current: p.id === a.provider_id && String(m) === String(a.model || ""),
      });
    }
    out.sort((x, y) => (y.current ? 1 : 0) - (x.current ? 1 : 0));
    return { ok: true, routes: out, sources: { catalog: out.length } };
  }

  function render(ctx) {
    C = ctx || C;
    const body = document.getElementById("model-body");
    if (!body) return;
    const seq = ++renderSeq;
    body.innerHTML = "";
    body.classList.add("mc-root");

    const cat = (C && C.catalog) || {};
    const data = routerData(cat);

    const router = buildRouter(cat, data, seq);
    body.appendChild(router.root);
    const models = buildModels(cat);
    body.appendChild(models.root);
    body.appendChild(buildRoute(cat));
    body.appendChild(buildProviders(cat));
    body.appendChild(buildFooter());

    /* 同步汇总：核心服务本来就在跑，没有「网关没启动」这种中间态。 */
    paintModels(models.list, data.routes, cat);
  }

  function buildRouter(cat, data, seq) {
    const root = el("section", "mc-card mc-gateway");
    const top = el("div", "mc-gw-top");

    const mark = el("span", "mc-gw-mark", "R");
    mark.setAttribute("aria-hidden", "true");

    const id = el("div", "mc-gw-id");
    id.appendChild(el("div", "mc-eyebrow", T("mcGatewayTitle")));
    id.appendChild(el("div", "mc-gw-desc", T("mcGatewayDesc")));
    top.appendChild(mark);
    top.appendChild(id);

    const state = el("span", "mc-state", stateText(data.routes.length));
    state.dataset.state = data.routes.length ? "online" : "offline";
    top.appendChild(state);
    root.appendChild(top);

    const endpoint = el("div", "mc-endpoint");
    endpoint.appendChild(el("span", "mc-endpoint-label", T("mcGatewayEndpoint")));
    endpoint.appendChild(el("code", "mc-endpoint-value", T("mcRouterEntryValue")));
    root.appendChild(endpoint);

    const actions = el("div", "mc-actions");
    actions.appendChild(btn(T("mcGatewayCheck"), "mc-btn-quiet", function () {
      if (C && typeof C.refresh === "function") C.refresh();
    }));
    actions.appendChild(btn(T("mcGatewayRefresh"), "mc-btn-quiet", function () {
      const list = document.querySelector("#model-body .mc-model-list");
      refreshLiveModels(cat, data, list, state, seq);
    }));
    root.appendChild(actions);

    const details = document.createElement("details");
    details.className = "mc-details";
    details.appendChild(el("summary", "mc-summary", T("mcGatewaySetup")));
    const info = el("div", "mc-details-body");
    const field = el("div", "mc-field");
    field.appendChild(el("span", "mc-field-label", T("mcGatewayAppId")));
    field.appendChild(el("span", "mc-field-hint", T("mcGatewayAppIdHint")));
    info.appendChild(field);
    const optional = data.routes.filter((r) => r.gateway).length;
    if (optional) info.appendChild(pill(T("mcRouterOptional", { n: optional }), "count"));
    details.appendChild(info);
    root.appendChild(details);

    root.appendChild(el("div", "mc-note", T("mcGatewayWorkbuddy")));
    return { root: root, state: state };
  }

  function stateText(n) {
    return n ? T("mcGatewayConnected", { n: n }) : T("mcGatewayOffline");
  }

  function buildModels(cat) {
    const root = el("section", "mc-card mc-models");
    root.appendChild(secHead(T("mcModelsTitle"), T("mcModelsSubtitle"), null));
    const list = el("div", "mc-model-list");
    root.appendChild(list);
    return { root: root, list: list };
  }

  function sourceLabel(source) {
    if (source === "live") return T("modelSourceLive");
    if (source === "cache_stale") return T("modelSourceStale");
    if (source === "cache") return T("modelSourceCache");
    return T("modelSourceCatalog");
  }

  function paintModels(list, routes, cat) {
    if (!list) return;
    list.innerHTML = "";
    const rows = (routes || []).filter((r) => r && r.provider && r.model);
    if (!rows.length) {
      list.appendChild(el("div", "mc-empty", T("mcModelsEmpty")));
      return;
    }
    for (const r of rows) {
      const full = r.provider + "/" + r.model;
      const row = el("div", "mc-model-row" + (r.current ? " is-current" : ""));
      const mark = el("span", "mc-model-mark", String(r.model).split(/[/.:-]/).pop().charAt(0).toUpperCase() || "M");
      mark.setAttribute("aria-hidden", "true");
      const meta = el("div", "mc-model-meta");
      meta.appendChild(el("div", "mc-model-name", r.model));
      meta.appendChild(el("code", "mc-model-id", full));
      row.appendChild(mark);
      row.appendChild(meta);

      const tags = el("div", "mc-tags");
      tags.appendChild(pill(sourceLabel(r.source), r.source === "live" ? "live" : ""));
      if (r.current) tags.appendChild(pill(T("modelCurrentBadge"), "current"));
      row.appendChild(tags);

      if (r.current) {
        row.appendChild(pill(T("modelCurrentBadge"), "current-lg"));
      } else {
        row.appendChild(btn(T("modelSetCurrent"), "mc-btn-primary", async function () {
          if (C && typeof C.status === "function") C.status(r.provider, T("modelSwitchModelOk") + "：" + r.model, "ok");
          if (C && typeof C.switchTo === "function") await C.switchTo({ id: r.provider }, r.model);
        }));
      }
      list.appendChild(row);
    }
  }

  /** 已配密钥的供应商才去拉实时清单；目录/缓存清单始终留着，不因断网清空。 */
  async function refreshLiveModels(cat, data, listEl, stateEl, seq) {
    const usable = ((cat && cat.providers) || []).filter((p) => p && !p.gateway && (p.key_configured || p.active)).slice(0, 6);
    if (!usable.length || !C || typeof C.loadModels !== "function") {
      if (C && typeof C.status === "function") C.status("router", T("mcGatewaySaved"), "ok");
      return;
    }
    if (stateEl) { stateEl.textContent = T("mcGatewayChecking"); stateEl.dataset.state = "checking"; }
    const jobs = usable.map((p) => Promise.resolve(C.loadModels(p, true)).catch(() => null));
    const results = await Promise.all(jobs);
    if (seq !== renderSeq) return;

    const live = new Map();
    usable.forEach((p, i) => {
      const r = results[i];
      if (r && Array.isArray(r.models) && r.models.length) live.set(p.id, { ids: r.models, source: r.source || "live" });
    });
    const seen = new Set();
    const next = [];
    for (const r of data.routes || []) {
      const hit = live.get(r.provider);
      if (hit) {
        for (const m of hit.ids) {
          const k = r.provider + "/" + m;
          if (seen.has(k)) continue;
          seen.add(k);
          next.push(Object.assign({}, r, { model: m, source: hit.source }));
        }
      } else {
        const k = r.provider + "/" + r.model;
        if (!seen.has(k)) { seen.add(k); next.push(r); }
      }
    }
    const a = (cat && cat.active) || {};
    if (a.provider_id && a.model && !next.some((r) => r.provider === a.provider_id && r.model === String(a.model))) {
      const base = (data.routes || []).find((r) => r.provider === a.provider_id)
        || { provider: a.provider_id, label: a.label || a.provider_id, source: "catalog" };
      next.unshift(Object.assign({}, base, { model: String(a.model), source: "catalog" }));
    }
    next.forEach((r) => { r.current = r.provider === a.provider_id && r.model === String(a.model || ""); });
    next.sort((x, y) => (y.current ? 1 : 0) - (x.current ? 1 : 0));
    data.routes = next;
    if (stateEl) { stateEl.textContent = stateText(next.length); stateEl.dataset.state = next.length ? "online" : "offline"; }
    paintModels(listEl, next, cat);
    if (C && typeof C.status === "function") C.status("router", T("mcGatewaySaved"), "ok");
  }

  function buildRoute(cat) {
    const root = el("section", "mc-card mc-route");
    const test = btn(T("mcTestCurrent"), "mc-btn-quiet", async function () {
      test.disabled = true;
      if (C && typeof C.status === "function") C.status("route", T("mcTesting"), "info");
      try {
        const r = (window.bitbot && window.bitbot.secrets) ? await window.bitbot.secrets.probeLlm() : null;
        if (C && typeof C.status === "function") {
          C.status("route", r && r.ok ? T("mcTestOk") : T("mcTestFail") + "：" + String((r && (r.error || (r.result && r.result.error))) || "").slice(0, 80), r && r.ok ? "ok" : "err");
        }
      } catch (_) {
        if (C && typeof C.status === "function") C.status("route", T("mcTestFail"), "err");
      } finally {
        test.disabled = false;
      }
    });
    root.appendChild(secHead(T("mcRouteTitle"), "", test));

    const rows = [
      [T("mcRoutePrimary"), activePrimary(cat)],
      [T("mcRouteFallback"), T("mcRouteFallbackValue")],
      [T("mcRouteCross"), T("mcRouteCrossValue")],
    ];
    for (const [k, v] of rows) {
      const row = el("div", "mc-route-row");
      row.appendChild(el("span", "mc-route-key", k));
      row.appendChild(el("span", "mc-route-val", v));
      root.appendChild(row);
    }
    return root;
  }

  function buildProviders(cat) {
    const root = el("section", "mc-card mc-providers");
    /* 外部网关只是可选补充，不占直连列表；直连列表才是密钥落点。 */
    const providers = ((cat && cat.providers) || []).filter((p) => p && !p.gateway);
    const count = pill(T("mcProviderCount", { n: providers.length }), "count");
    root.appendChild(secHead(T("mcProvidersTitle"), T("mcProvidersSubtitle"), count));
    const list = el("div", "mc-provider-list");
    for (const p of providers) {
      const wrap = el("div", "mc-provider-wrap");
      if (C && typeof C.legacyRow === "function") {
        try {
          const row = C.legacyRow(p);
          const mark = el("span", "ms-vendor-mark", String(p.label || p.id || "?").trim().charAt(0).toUpperCase());
          mark.setAttribute("aria-hidden", "true");
          row.insertBefore(mark, row.firstChild);
          wrap.appendChild(row);
        } catch (_) {
          wrap.appendChild(el("div", "ms-empty", p.label || p.id));
        }
      } else {
        wrap.appendChild(el("div", "ms-empty", p.label || p.id));
      }
      list.appendChild(wrap);
    }
    if (!providers.length) list.appendChild(el("div", "mc-empty", T("modelEmpty")));
    root.appendChild(list);
    return root;
  }

  function buildFooter() {
    const root = el("div", "mc-footer");
    root.appendChild(el("div", "mc-footer-note", T("mcProvidersSubtitle")));
    root.appendChild(btn(T("mcOpenCredentials"), "mc-btn-quiet", function () {
      if (C && typeof C.openCredentials === "function") C.openCredentials();
    }));
    return root;
  }

  window.__bbModelCenter = { render: render };
})();
