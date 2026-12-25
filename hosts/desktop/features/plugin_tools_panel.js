/* plugin_tools_panel.js — 本地插件包的工具列表与按工具开关。
 * 只负责渲染 DOM；保存/过滤在 Host plugin_manifest（disabled_tools）与 runtime。
 * 由 app_main 的 renderLocalPlugins 调用：window.__bitbotPluginTools.render(plugin, {t, onChanged, onError})。
 */
(function () {
  "use strict";

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function render(plugin, opts) {
    if (!plugin || !Array.isArray(plugin.tools) || !plugin.tools.length) return null;
    const o = opts || {};
    const t = typeof o.t === "function" ? o.t : (k) => k;
    const root = el("div", "ca-plugin-tools");
    const head = el("div", "ca-plugin-tools-head");
    head.append(
      el("span", "ca-plugin-tools-label", t("caToolsTitle")),
      el("span", "ca-plugin-tools-count", String(plugin.tools.length)),
    );
    root.appendChild(head);

    for (const tool of plugin.tools) {
      if (!tool || !tool.name) continue;
      const executable = tool.executable === true;
      const pluginOn = plugin.enabled === true;
      const on = executable && tool.enabled !== false;
      const row = el("div", "ca-plugin-tool");
      row.dataset.tool = tool.name;

      const main = el("div", "ca-plugin-tool-main");
      main.append(
        el("div", "ca-plugin-tool-name", tool.name),
        el("div", "ca-plugin-tool-desc", tool.description || ""),
      );

      const kind = el("span", "ca-plugin-tool-kind", executable ? (tool.transport === "mcp" ? "MCP" : "HTTP") : t("caToolUnexecutable"));
      if (!executable) kind.classList.add("muted");

      const sw = document.createElement("button");
      sw.type = "button";
      sw.className = "ca-plugin-switch" + (on ? " on" : "");
      sw.setAttribute("role", "switch");
      sw.setAttribute("aria-checked", on ? "true" : "false");
      const disabledReason = !executable ? t("caToolUnexecutable") : !pluginOn ? t("caToolNeedPlugin") : "";
      sw.disabled = Boolean(disabledReason);
      const label = disabledReason || t("caToolToggleAria", { t: tool.name });
      sw.title = label;
      sw.setAttribute("aria-label", label);
      sw.appendChild(el("span", "ca-plugin-switch-knob"));

      let busy = false;
      sw.addEventListener("click", async () => {
        if (busy || disabledReason) return;
        busy = true;
        sw.disabled = true;
        row.classList.add("busy");
        try {
          const api = window.bitbot && window.bitbot.plugins && window.bitbot.plugins.manifest;
          const r = api && api.setTool
            ? await api.setTool({ id: plugin.id, tool: tool.name, enabled: !on })
            : { ok: false };
          if (r && r.ok) {
            tool.enabled = !on;
            if (typeof o.onChanged === "function") o.onChanged();
            return;
          }
          row.classList.remove("busy");
          sw.disabled = false;
          if (typeof o.onError === "function") o.onError(t("caToolToggleFailed"));
        } catch (_) {
          row.classList.remove("busy");
          sw.disabled = false;
          if (typeof o.onError === "function") o.onError(t("caToolToggleFailed"));
        }
      });

      row.append(main, kind, sw);
      root.appendChild(row);
    }
    return root;
  }

  window.__bitbotPluginTools = { render };
})();
