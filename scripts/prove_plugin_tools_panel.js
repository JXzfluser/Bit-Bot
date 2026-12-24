// prove_plugin_tools_panel.js — 本地插件面板工具列表/开关的渲染与交互门禁（无浏览器 DOM 桩）。
const fs = require("fs");
const path = require("path");
const vm = require("vm");

let pass = 0, fail = 0;
function check(ok, name, detail) {
  if (ok) { pass++; console.log("ok", name); }
  else { fail++; console.log("FAIL", name, detail || ""); }
}

function makeNode(tag) {
  const n = {
    tagName: String(tag).toUpperCase(), className: "", textContent: "", dataset: {}, children: [],
    attrs: {}, listeners: {}, disabled: false, title: "",
    classList: { add(c) { if (!n.className.split(/\s+/).includes(c)) n.className = (n.className + " " + c).trim(); }, remove(c) { n.className = n.className.split(/\s+/).filter((x) => x !== c).join(" "); } },
    appendChild(c) { n.children.push(c); return c; },
    append(...cs) { for (const c of cs) n.children.push(c); },
    setAttribute(k, v) { n.attrs[k] = String(v); },
    addEventListener(ev, fn) { n.listeners[ev] = fn; },
  };
  return n;
}
const window = {};
const document = { createElement: (t) => makeNode(t) };
const sandbox = { window, document, console };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../hosts/desktop/features/plugin_tools_panel.js"), "utf8"), sandbox);
const panel = window.__bitbotPluginTools;
check(panel && typeof panel.render === "function", "P1 模块注册 window.__bitbotPluginTools.render", typeof panel);

const calls = [];
let changed = 0, errorMsg = "";
window.bitbot = { plugins: { manifest: { setTool: async (p) => { calls.push(p); return { ok: true }; } } } };
const t = (k, vars) => (vars ? k.replace("{t}", vars.t) : k);
const plugin = { id: "com.example.webtool", enabled: true, tools: [
  { name: "get_weather", description: "查天气", executable: true, transport: "http", enabled: true },
  { name: "no_exec", description: "无执行器", executable: false, transport: "", enabled: false },
] };
const root = panel.render(plugin, { t, onChanged: () => { changed++; }, onError: (m) => { errorMsg = m; } });
const rows = root.children.filter((c) => c.className === "ca-plugin-tool");
check(rows.length === 2, "P2 每个工具渲染一行", rows.length);
const sw1 = rows[0].children[2];
check(sw1.className.includes("on") && sw1.attrs["aria-checked"] === "true" && sw1.disabled === false, "P3 已启用工具开关为开且可点", JSON.stringify(sw1.attrs));
const sw2 = rows[1].children[2];
check(sw2.disabled === true && sw2.className.includes("on") === false, "P4 未绑定执行器工具开关禁用", JSON.stringify({ d: sw2.disabled, c: sw2.className }));
sw1.listeners.click();
setTimeout(async () => {
  check(calls.length === 1 && calls[0].id === "com.example.webtool" && calls[0].tool === "get_weather" && calls[0].enabled === false, "P5 点击开关调用 manifest.setTool 关闭工具", JSON.stringify(calls));
  check(changed === 1 && plugin.tools[0].enabled === false, "P6 保存成功后刷新并回写本地状态", JSON.stringify({ changed, en: plugin.tools[0].enabled }));
  window.bitbot.plugins.manifest.setTool = async () => { throw new Error("ipc failed"); };
  const root2 = panel.render({ id: "p2", enabled: true, tools: [{ name: "x", executable: true, transport: "mcp", enabled: true }] }, { t, onError: (m) => { errorMsg = m; } });
  root2.children[1].children[2].listeners.click();
  setTimeout(() => {
    check(errorMsg === "caToolToggleFailed", "P7 保存失败回吐错误文案", errorMsg);
    console.log("prove_plugin_tools_panel pass=" + pass + " fail=" + fail);
    process.exit(fail ? 1 : 0);
  }, 20);
}, 20);
