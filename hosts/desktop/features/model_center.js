/* features/model_center.js — 模型中心（Magpie 式）。
 *
 * 这一页回答的是「模型从哪来、现在走哪条路」，不是一个凭证表单：
 *   1. 本机网关状态（Magpie 管账号 / 密钥 / 协议转换）；
 *   2. 网关实际暴露的模型（/v1/models，可选中即用）；
 *   3. 当前路由与回退；
 *   4. 直连供应商备选（保留旧 .ms-card 行，e2e 契约与密钥编辑不丢）。
 *
 * 只经 window.__bbModelCenter 与 app_main.js 通信，不直接碰内部闭包。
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

  function findGateway(cat) {
    const list = (cat && cat.providers) || [];
    return list.find((p) => p && p.id === "magpie")
      || list.find((p) => p && p.gateway)
      || null;
  }

  function activePrimary(cat) {
    const a = (cat && cat.active) || {};
    if (!a.provider_id) return T("modelNone");
    const model = String(a.model || "").trim();
    return String(a.label || a.provider_id) + (model ? " · " + model : "");
  }

  function render(ctx) {
    C = ctx || C;
    const body = document.getElementById("model-body");
    if (!body) return;
    const seq = ++renderSeq;
    body.innerHTML = "";
    body.classList.add("mc-root");

    const cat = (C && C.catalog) || {};
    const gw = findGateway(cat);

    const gateway = buildGateway(cat, gw, seq);
    body.appendChild(gateway.root);
    const models = buildModels(cat, gw);
    body.appendChild(models.root);
    body.appendChild(buildRoute(cat));
    body.appendChild(buildProviders(cat));
    body.appendChild(buildFooter());

    probeGateway(gw, gateway.state, models.list, seq);
  }

  function buildGateway(cat, gw, seq) {
    const root = el("section", "mc-card mc-gateway");
    const top = el("div", "mc-gw-top");

    const mark = el("span", "mc-gw-mark", "M");
    mark.setAttribute("aria-hidden", "true");

    const id = el("div", "mc-gw-id");
    id.appendChild(el("div", "mc-eyebrow", T("mcGatewayTitle")));
    id.appendChild(el("div", "mc-gw-desc", T("mcGatewayDesc")));
    top.appendChild(mark);
    top.appendChild(id);

    const state = el("span", "mc-state", T("mcGatewayChecking"));
    state.dataset.state = "checking";
    top.appendChild(state);
    root.appendChild(top);

    const endpoint = el("div", "mc-endpoint");
    endpoint.appendChild(el("span", "mc-endpoint-label", T("mcGatewayEndpoint")));
    endpoint.appendChild(el("code", "mc-endpoint-value", (gw && gw.base_url) || "http://127.0.0.1:3425/v1"));
    root.appendChild(endpoint);

    const actions = el("div", "mc-actions");
    const recheck = function () {
      probeGateway(gw, state, document.querySelector("#model-body .mc-model-list"), seq);
    };
    actions.appendChild(btn(T("mcGatewayCheck"), "mc-btn-quiet", recheck));
    actions.appendChild(btn(T("mcGatewayRefresh"), "mc-btn-quiet", recheck));
    root.appendChild(actions);

    const details = document.createElement("details");
    details.className = "mc-details";
    const summary = el("summary", "mc-summary", T("mcGatewaySetup"));
    details.appendChild(summary);
    const form = el("div", "mc-details-body");
    const label = el("label", "mc-field");
    label.appendChild(el("span", "mc-field-label", T("mcGatewayAppId")));
    const input = document.createElement("input");
    input.type = "text";
    input.className = "bb-field mc-input mc-app-id";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.value = "magpie-bitbot";
    label.appendChild(input);
    label.appendChild(el("span", "mc-field-hint", T("mcGatewayAppIdHint")));
    form.appendChild(label);
    const save = btn(T("mcGatewaySave"), "mc-btn-quiet", async function () {
      const v = String(input.value || "").trim() || "magpie-bitbot";
      input.value = v;
      save.disabled = true;
      try {
        if (window.bitbot && window.bitbot.secrets) {
          const r = await window.bitbot.secrets.set({ BITBOT_LLM_MAGPIE_API_KEY: v });
          if (r && r.ok) {
            if (C && typeof C.status === "function") C.status("magpie", T("mcGatewaySaved"), "ok");
            if (C && typeof C.refresh === "function") await C.refresh();
          }
        }
      } catch (_) {
        /* 写不进去时不谎报成功；状态栏保持原样。 */
      } finally {
        save.disabled = false;
      }
    });
    form.appendChild(save);
    details.appendChild(form);
    root.appendChild(details);

    root.appendChild(el("div", "mc-note", T("mcGatewayWorkbuddy")));
    return { root: root, state: state };
  }

  function buildModels(cat, gw) {
    const root = el("section", "mc-card mc-models");
    root.appendChild(secHead(T("mcModelsTitle"), T("mcModelsSubtitle"), null));
    const list = el("div", "mc-model-list");
    root.appendChild(list);
    return { root: root, list: list };
  }

  function paintModels(list, gw, ids, cat) {
    if (!list) return;
    list.innerHTML = "";
    const rows = (ids || []).filter(Boolean);
    if (!rows.length) {
      list.appendChild(el("div", "mc-empty", T("mcModelsEmpty")));
      return;
    }
    const a = (cat && cat.active) || {};
    for (const id of rows) {
      const current = gw && a.provider_id === gw.id && String(a.model || "") === String(id);
      const row = el("div", "mc-model-row" + (current ? " is-current" : ""));
      const mark = el("span", "mc-model-mark", String(id).split(/[/.:]/).pop().charAt(0).toUpperCase() || "M");
      mark.setAttribute("aria-hidden", "true");
      const meta = el("div", "mc-model-meta");
      meta.appendChild(el("div", "mc-model-name", String(id).split("/").pop()));
      meta.appendChild(el("code", "mc-model-id", id));
      row.appendChild(mark);
      row.appendChild(meta);

      const tags = el("div", "mc-tags");
      tags.appendChild(pill(T("modelSourceLive"), "live"));
      if (current) tags.appendChild(pill(T("modelCurrentBadge"), "current"));
      row.appendChild(tags);

      if (current) {
        row.appendChild(pill(T("modelCurrentBadge"), "current-lg"));
      } else {
        row.appendChild(btn(T("modelSetCurrent"), "mc-btn-primary", async function () {
          if (!gw) return;
          await ensureGatewayKey();
          if (C && typeof C.status === "function") C.status(gw.id, T("modelSwitchModelOk") + "：" + id, "ok");
          if (C && typeof C.switchTo === "function") await C.switchTo(gw, id);
        }));
      }
      list.appendChild(row);
    }
  }

  async function ensureGatewayKey() {
    const input = document.querySelector("#model-body .mc-app-id");
    const v = String((input && input.value) || "").trim() || "magpie-bitbot";
    if (!window.bitbot || !window.bitbot.secrets) return;
    try {
      await window.bitbot.secrets.set({ BITBOT_LLM_MAGPIE_API_KEY: v });
    } catch (_) {
      /* 网关可匿名访问；写不进应用标识也不阻断切模型。 */
    }
  }

  async function probeGateway(gw, stateEl, listEl, seq) {
    if (!gw || !C || typeof C.loadModels !== "function") {
      if (stateEl) { stateEl.textContent = T("mcGatewayOffline"); stateEl.dataset.state = "offline"; }
      paintModels(listEl, gw, [], (C && C.catalog) || null);
      return;
    }
    if (stateEl) { stateEl.textContent = T("mcGatewayChecking"); stateEl.dataset.state = "checking"; }
    try {
      const r = await C.loadModels(gw, true);
      if (seq !== renderSeq) return;
      const ids = (r && Array.isArray(r.models) ? r.models : []);
      const online = Boolean(r && r.source === "live" && ids.length);
      if (stateEl) {
        stateEl.textContent = online ? T("mcGatewayConnected", { n: ids.length }) : T("mcGatewayOffline");
        stateEl.dataset.state = online ? "online" : "offline";
      }
      paintModels(listEl, gw, online ? ids : [], C.catalog);
    } catch (_) {
      if (seq !== renderSeq) return;
      if (stateEl) { stateEl.textContent = T("mcGatewayOffline"); stateEl.dataset.state = "offline"; }
      paintModels(listEl, gw, [], C.catalog);
    }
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
    /* Magpie 已在顶部「本机网关」单独管理；直连列表只放厂商端点，
       否则同一家出现两张卡，用户会分不清密钥该填在哪。 */
    const providers = ((cat && cat.providers) || []).filter((p) => p && p.id !== "magpie");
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
