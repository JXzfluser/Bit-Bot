# Weather Tool 示例插件（DeepSeek/OpenAI tools[]）

演示 P0.1：插件用 `tools[]` 声明函数，用 HTTP handler 执行；Agent 回合自动注入 schema 并把工具结果回给模型。

## 试跑

```bash
# 1. 起示例 handler（默认 127.0.0.1:17891）
node examples/plugins/weather-tool/server.js

# 2. 安装并授权启用（dataRoot 默认 data/；也可在桌面「插件」页操作）
node - <<'NODE'
const pm = require('./hosts/shared/plugin_manifest');
const root = process.cwd() + '/examples/plugins/weather-tool';
const data = process.cwd() + '/data';
console.log(pm.installPlugin(data, root));
pm.grantPermissions(data, 'com.example.weather-tool', ['fs.read', 'network']);
pm.setEnabled(data, 'com.example.weather-tool', true);
NODE
```

然后在对话里问「深圳天气怎么样」；模型会调用 `get_weather`，结果来自 `server.js`。

禁用插件后模型不再看到 `get_weather`，伪造调用会落到 `exec refused`；每次真实调用写 `plugin audit`（action=`tool_call`）。
