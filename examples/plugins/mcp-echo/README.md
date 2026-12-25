# MCP Echo 示例插件（tools[] → stdio MCP server）

演示 P0：`tools[]` 里的 `handler.type="mcp"` 映射到插件声明的 `mcpServers` 中的工具。

```bash
node - <<'NODE'
const pm = require('./hosts/shared/plugin_manifest');
const root = process.cwd() + '/examples/plugins/mcp-echo';
const data = process.cwd() + '/data';
console.log(pm.installPlugin(data, root));
pm.grantPermissions(data, 'com.example.mcp-echo', ['mcp']);
pm.setEnabled(data, 'com.example.mcp-echo', true);
NODE
```

在对话里说「用 echo_text 回显：你好」即可。每次调用会按需起 `node server.js` 子进程，完成 `initialize → tools/call` 后退出并写 `tool_call` 审计；超时 5 秒，禁用或未授权时模型看不到 `echo_text`。
