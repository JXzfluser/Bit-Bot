# 助理包 v1（Assistant Pack）

> 第 126 轮落定。目标：让用户能在不写主壳代码的前提下拥有/安装/停用「自己的助理」，
> 同时复用已有的插件清单（`hosts/shared/plugin_manifest.js`）与权限闸，不另起一套。

## 1. 是什么

一个助理包 = 一个目录，根上放 `bitbot.plugin.json`（兼容插件清单 v1），可选目录内文件：

```
my-assistant/
  bitbot.plugin.json
  skills/<name>.md      # 按需加载的工作说明
  evals/<case>.json     # 包自带的自测用例（仅声明路径，不在安装时执行）
```

安装、授权、启用、停用、卸载沿用 `plugins.manifest`（`op: install/grant/enable/disable/uninstall`）：
**安装 ≠ 启用；启用前必须逐项授权；安装只复制目录、不执行任何代码。**

## 2. `bitbot.plugin.json` 字段

在清单 v1 已有字段（`id / name / version / description / skills / agents / hooks / mcpServers / permissions`）基础上新增：

```json
{
  "id": "builtin.media-content-team",
  "name": "内容团队",
  "version": "1.0.0",
  "description": "一个人的内容团队：从找题、写稿、审校到排版放进草稿箱。",
  "skills": ["skills/content-team.md"],
  "evals": ["evals/smoke.json"],
  "permissions": ["fs.read"],
  "assistant": {
    "job": "内容主编",
    "style": "先给结论，短句，少用内部词；拿不准先问一句再动手。",
    "greeting": "今晚想写点什么？我先帮你把选题和提纲列出来。",
    "cards": ["artifact", "approval", "report"],
    "routines": [
      { "id": "weekly-topics", "title": "每周选题", "cron": "0 9 * * 1", "prompt": "挑 3 个这周能写的选题，等我选。" }
    ]
  }
}
```

约束（`parseManifest` 强校验，违反即拒绝安装）：

- `assistant` 可缺省；一旦出现，`job` 必填（≤120 字），`style` ≤600 字，`greeting` ≤300 字。
- 只允许字段 `job / style / greeting / cards / routines`，未知字段报 `unknown_assistant_field`。
- `cards` 取值限于 `artifact / approval / issue / report`，未知报 `unknown_assistant_card`。
- `routines[]` 只允许 `id / title / cron / prompt`；`id` 匹配 `^[a-z0-9][a-z0-9-]{1,39}$` 且不重复；
  `cron` 必须是 5 段（数字 `* / , -`）；`prompt` ≤800 字。
- `evals[]` 必须是包内相对路径（拒绝 `../`、绝对路径、重复项），与 `skills` 同一套路径校验。
- 助理段**不引入任何可执行字段**；需要执行能力只能走 `hooks`（须 `shell`）或 `mcpServers`（须 `mcp`）。

## 3. 权限白话对照

| 权限 | 给用户看的白话 |
|---|---|
| `fs.read` | 读你的文件 |
| `fs.write` | 改你的文件 |
| `network` | 联网 |
| `shell` | 在本机运行命令 |
| `mcp` | 连接外部服务 |
| `secrets` | 使用你保存的密钥 |

## 4. 内置包与用户包

- 内置包位于 `hosts/shared/assistant_packs/<dir>/`，只读、默认启用；`listPacks` 扫描失败不拖垮列表（坏包带 `error` 返回）。
- 第一个官方内置包：`builtin.media-content-team`（内容团队），权限仅 `fs.read`。
- 用户包安装在 `dataRoot/plugins/<id>/`，经 `plugin_manifest` 管生命周期。
- 合并视图：`assistant.packs`（runtime 方法 / Electron IPC / `window.bitbot.assistant.packs()`）返回
  `{ ok, version: 1, packs: [...], builtin_count, installed_count }`，每项含
  `id/name/version/description/builtin/enabled/permissions/permission_labels/skills/evals/assistant`。
- 桌面端在「连接应用 → 本地插件包」上方展示「内置助理包」只读列表（名称、做什么、白话权限）。
- 第 127 轮：已装的用户包行同样用白话权限 + 显示角色；启用的助理包（内置或已装）带「用它开聊」：
  新建一条以「助理名 · 月-日 时:分」命名的会话，把 `assistant.greeting` 作为开场白落进对话，
  退出旧群/指挥台上下文并回到输入框。
- 第 130 轮：启用用户包前先弹白话权限确认（逐项勾选，只授予勾选项；少勾会拦下并说明
  「要启用它，需要把列出的权限都允许」，可点「先不启用」）；助理行展示定时摘要（如「定时：晚间复盘 · 每天 21:00」）。
- 第 131 轮：已装包行标题只显示「名称 · 版本」，内部 `id` 收到悬停 `title`，不再裸露在标题里。
- 第 132 轮：安装 / 授权 / 启用 / 停用 / 卸载都会在 `dataRoot/plugins/audit.jsonl` 落一条审计（时间、动作、包名、授予权限、成功/失败），界面「最近动作」只读展示最近 8 条；v1 不做一键撤回，回退走既有停用/卸载入口。
- 第 128 轮：会话可带 `assistant: { id, name, job }`（仅三个展示字段，不带能力/权限）——
  `sessions.create(title, { assistant })` 写入、`sessions.get` 返回；打开该会话时顶部胶囊与副标题显示
  助理名与角色、输入框占位「给 <助理名> 发消息…」；切到普通会话恢复默认 Bit Bot。

## 4.1 示例：自己装一个扩展包

仓库自带一个可直接安装的示例：`docs/examples/assistant-packs/daily-review/`（「每日复盘」，角色复盘教练，权限仅 `fs.read`，含 1 条「晚间复盘」routine）。
新用户路径：桌面 → 连接应用 → 本地插件包 → 选择目录安装 → 选中该目录 → 授权并启用 → 用它开聊。

## 5. 不在 v1 里（后续轮次）

- 自然语言生成包草稿 → 自测 → 审批安装（Bot 只能提交候选）。
- 包导出/导入（zip）与分享；在线市场、签名、云同步。
- 卡片插槽注册表与主壳硬编码卡片迁移。
- 助理包内 `routines` 自动注册到定时任务（v1 只是声明，由后续安装器接管）。
