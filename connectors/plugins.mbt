///|
/// CM-0503: plugin / connector bundle that ships skills.
#derive(Eq, Debug)
pub(all) struct PluginSkillSpec {
  name : String
  description : String
  skill_md : String
}

///|
pub extend PluginSkillSpec with Eq::{equal, not_equal}

///|
pub extend PluginSkillSpec with Debug::{to_repr}

///|
/// GP-A3: MCP tool shipped by a plugin (enable/disable per tool, spec §2.5).
#derive(Eq, Debug)
pub(all) struct PluginToolSpec {
  name : String
  description : String
}

///|
pub extend PluginToolSpec with Eq::{equal, not_equal}

///|
pub extend PluginToolSpec with Debug::{to_repr}

///|
#derive(Eq, Debug)
pub(all) struct PluginBundle {
  id : String
  display_name : String
  skills : Array[PluginSkillSpec]
  /// MCP namespace id exposed after install (CM-0904). Empty = skills-only.
  mcp_namespace : String
  /// GP-A3: declared MCP tools (catalog surface; enabled flags live Host-side).
  mcp_tools : Array[PluginToolSpec]
}

///|
pub extend PluginBundle with Eq::{equal, not_equal}

///|
pub extend PluginBundle with Debug::{to_repr}

///|
/// Registry of installable / installed plugins (connector surface).
/// CM-0904: after InstallPlugin / add-connector, namespace is usable (Ready).
pub(all) struct PluginRegistry {
  available : Array[PluginBundle]
  installed_ids : Array[String]
  /// Namespace → status after install.
  namespace_ready : Map[String, ConnectorStatus]
}

///|
pub fn PluginRegistry::empty() -> PluginRegistry {
  { available: [], installed_ids: [], namespace_ready: Map([]), }
}

///|
pub fn PluginRegistry::seed_demo() -> PluginRegistry {
  let reg = PluginRegistry::empty()
  reg.available.push({
    id: "plugin-slides",
    display_name: "Slides helper",
    skills: [
      {
        name: "slides-quickstart",
        description: "Create slide decks from outlines.",
        skill_md: "# slides-quickstart\n\nUse slides tools after install.\n",
      },
    ],
    mcp_namespace: "user-Slides",
    mcp_tools: [
      { name: "make_deck", description: "Render a deck from an outline.", },
      { name: "list_templates", description: "List available deck templates.", },
    ],
  })
  reg.available.push({
    id: "plugin-calendar",
    display_name: "Calendar sync",
    skills: [
      {
        name: "calendar-sync",
        description: "Sync calendar events via connector.",
        skill_md: "# calendar-sync\n\nRead calendar after connector auth.\n",
      },
    ],
    mcp_namespace: "user-Calendar",
    mcp_tools: [
      { name: "list_events", description: "List upcoming calendar events.", },
    ],
  })
  // 2026-11-29：GitHub 研发闭环。认证走本机 `gh` 登录态（不把 token 下发到
  // 渲染层）；工具名对齐 host_ffi 的 user-GitHub 面。
  reg.available.push({
    id: "plugin-github",
    display_name: "GitHub",
    skills: [
      {
        name: "github-dev-loop",
        description: "Turn a requirement into an issue, group, branch and PR.",
        skill_md: "# github-dev-loop\n\nFlow: pick repository → create issue with acceptance criteria → create a working group (需求 / 设计 / 开发 / 评审) → implement on a branch → open PR → review and merge. Quote the issue number and PR URL in every hand-off. Never claim a PR exists before `gh pr view` returns it.\n",
      },
    ],
    mcp_namespace: "user-GitHub",
    mcp_tools: [
      {
        name: "list_repositories",
        description: "List repositories for the connected GitHub account.",
      },
      {
        name: "create_issue",
        description: "Open an issue in a selected repository.",
      },
      {
        name: "get_issue",
        description: "Read one issue by repository and number.",
      },
      {
        name: "list_issues",
        description: "List issues in a selected repository.",
      },
      {
        name: "create_pull_request",
        description: "Open a pull request from a branch.",
      },
      {
        name: "get_pull_request",
        description: "Read one pull request by number.",
      },
      {
        name: "list_pull_requests",
        description: "List pull requests in a repository.",
      },
    ],
  })
  // 2026-11-07：目录里原来只有两条英文样板（Slides / Calendar）。补三条本仓库
  // 里已经有连接面的：
  //   ① X（推特）—— 工具名逐个取自 connectors/x_twitter_mcp.mbt 的 user-X 契约，
  //      不是我现编的；命名空间 user-X 就绪后才可调用。
  //   ② 邮件 / ③ 会议 —— 没有外部 MCP 进程，走本机 host 效果（写 .eml 草稿、
  //      落会议稿卡），所以 mcp_namespace 留空：装的是「怎么用」的技能，
  //      不假装有一个服务器在跑。
  reg.available.push({
    id: "plugin-x",
    display_name: "X (Twitter)",
    skills: [
      {
        name: "x-posts",
        description: "Read and post on X through the user-X namespace.",
        skill_md: "# x-posts\n\nTools: get_users_posts / get_posts_by_id / get_users_bookmarks / create_users_bookmark / get_chat_conversations / send_chat_message.\n\nReading first: fetch before writing. Posting goes out as the signed-in account, so quote the exact text before sending.\n",
      },
    ],
    mcp_namespace: "user-X",
    mcp_tools: [
      { name: "get_users_posts", description: "List a user's posts.", },
      { name: "get_posts_by_id", description: "Fetch posts by id.", },
      {
        name: "get_users_bookmarks",
        description: "List the signed-in user's bookmarks.",
      },
      { name: "create_users_bookmark", description: "Bookmark a post.", },
      {
        name: "get_chat_conversations",
        description: "List X chat conversations.",
      },
      { name: "send_chat_message", description: "Send an X chat message.", },
    ],
  })
  reg.available.push({
    id: "plugin-mail",
    display_name: "Mail",
    skills: [
      {
        name: "mail-draft",
        description: "Write an email as a local .eml draft before anything is sent.",
        skill_md: "# mail-draft\n\nDraft first, send never: this machine writes a .eml into data/mail/drafts and shows it as an artifact. Say the recipient, subject and body in one block, then let the user send it from their own client.\n",
      },
    ],
    mcp_namespace: "",
    mcp_tools: [],
  })
  reg.available.push({
    id: "plugin-meeting",
    display_name: "Meetings",
    skills: [
      {
        name: "meeting-notes",
        description: "Turn a meeting transcript into a draft card with owners and next steps.",
        skill_md: "# meeting-notes\n\nOne card per meeting: decisions, owners, dates. Nothing invented — if the transcript does not say who owns it, write 未定.\n",
      },
    ],
    mcp_namespace: "",
    mcp_tools: [],
  })
  // 2026-12-05：把**Host 已经跑通**的连接器搬进目录。
  // 缘起：host_ffi 的 connectorsStatusReport 早就在探 slack / gmail / outlook /
  // teams / dingtalk / feishu / wecom，但「连接应用」目录里一个都没有 ——
  // 用户在界面上看不到自己已经配好的东西，只能去 .env.local 里猜。
  // 这五个都没有外部 MCP 进程，所以 mcp_namespace 留空：装的是「怎么用」的技能，
  // 不假装有一个服务器在跑；凭证与开关写在技能里（.env.local + BITBOT_*_POST）。
  reg.available.push({
    id: "plugin-feishu",
    display_name: "飞书",
    skills: [
      {
        name: "feishu-brief",
        description: "Send a finished brief into a Feishu chat, after approval.",
        skill_md: "# feishu-brief\n\n入站回调已由 Host 的 cn-inbound 接住（/feishu）；发消息要在 .env.local 配 BITBOT_FEISHU_WEBHOOK 与 BITBOT_FEISHU_POST=1，然后走审批队列，不是直接发。写清「发给谁、哪条群、正文」，正文用群里已有的成稿，不要重写一份。\n",
      },
    ],
    mcp_namespace: "",
    mcp_tools: [],
  })
  reg.available.push({
    id: "plugin-dingtalk",
    display_name: "钉钉",
    skills: [
      {
        name: "dingtalk-brief",
        description: "Send a finished brief into a DingTalk group, after approval.",
        skill_md: "# dingtalk-brief\n\n入站回调由 cn-inbound 的 /dingtalk 接住；发消息要在 .env.local 配 BITBOT_DINGTALK_WEBHOOK（或 token）与 BITBOT_DINGTALK_POST=1，走审批队列。只发现成的成稿，不要现场再写一版。\n",
      },
    ],
    mcp_namespace: "",
    mcp_tools: [],
  })
  reg.available.push({
    id: "plugin-wecom",
    display_name: "企业微信",
    skills: [
      {
        name: "wecom-brief",
        description: "Send a finished brief into a WeCom chat, after approval.",
        skill_md: "# wecom-brief\n\n入站回调由 cn-inbound 的 /wecom 接住；发消息要在 .env.local 配 BITBOT_WECOM_WEBHOOK（或 token）与 BITBOT_WECOM_POST=1，走审批队列。群里已有的成稿优先，别重写。\n",
      },
    ],
    mcp_namespace: "",
    mcp_tools: [],
  })
  reg.available.push({
    id: "plugin-slack",
    display_name: "Slack",
    skills: [
      {
        name: "slack-digest",
        description: "Post a digest to a Slack channel with the connected bot token.",
        skill_md: "# slack-digest\n\n用 SLACK_BOT_TOKEN 已连接的工作区；发频道要 BITBOT_SLACK_POST=1，频道默认 SLACK_DEFAULT_CHANNEL。Digest 只贴事实与链接，长度控制在群里能一眼读完的量。\n",
      },
    ],
    mcp_namespace: "",
    mcp_tools: [],
  })
  reg.available.push({
    id: "plugin-gmail",
    display_name: "Gmail",
    skills: [
      {
        name: "gmail-send",
        description: "Queue an email to the approval list instead of sending it silently.",
        skill_md: "# gmail-send\n\n写清收件人、主题、正文，Host 排进审批队列（mail_send），批准后才真发。正文用群里已有的成稿；没有成稿就先交草稿，不要编造进度。\n",
      },
    ],
    mcp_namespace: "",
    mcp_tools: [],
  })
  reg
}

///|
/// Install plugin by id; returns its skill specs for the skills catalog.
/// CM-0904: also marks mcp_namespace Ready / usable.
pub fn PluginRegistry::install(
  self : PluginRegistry,
  plugin_id : String,
) -> Result[Array[PluginSkillSpec], String] {
  for b in self.available {
    if b.id == plugin_id {
      let mut already = false
      for id in self.installed_ids {
        if id == plugin_id {
          already = true
          break
        }
      }
      if !already {
        self.installed_ids.push(plugin_id)
      }
      if b.mcp_namespace.length() > 0 {
        self.namespace_ready.set(b.mcp_namespace, Ready)
      }
      let out : Array[PluginSkillSpec] = []
      for s in b.skills {
        out.push(s)
      }
      return Ok(out)
    }
  }
  Err("unknown plugin: " + plugin_id)
}

///|
/// CM-0904 alias: add-connector installs and readies the namespace.
pub fn PluginRegistry::add_connector(
  self : PluginRegistry,
  plugin_id : String,
) -> Result[Array[PluginSkillSpec], String] {
  self.install(plugin_id)
}

///|
pub fn PluginRegistry::is_installed(
  self : PluginRegistry,
  plugin_id : String,
) -> Bool {
  for id in self.installed_ids {
    if id == plugin_id {
      return true
    }
  }
  false
}

///|
/// CM-0904: namespace status after install (Ready ⇒ usable).
pub fn PluginRegistry::namespace_status(
  self : PluginRegistry,
  namespace_ : String,
) -> ConnectorStatus {
  match self.namespace_ready.get(namespace_) {
    Some(s) => s
    None => Unavailable
  }
}

///|
pub fn PluginRegistry::namespace_usable(
  self : PluginRegistry,
  namespace_ : String,
) -> Bool {
  self.namespace_status(namespace_).is_usable()
}

///|
pub fn PluginRegistry::mcp_namespace_for(
  self : PluginRegistry,
  plugin_id : String,
) -> String? {
  for b in self.available {
    if b.id == plugin_id {
      if b.mcp_namespace.length() > 0 {
        return Some(b.mcp_namespace)
      }
      return None
    }
  }
  None
}

///|
/// CM-2107: UninstallPlugin — remove install + clear namespace readiness.
pub fn PluginRegistry::uninstall(
  self : PluginRegistry,
  plugin_id : String,
) -> Result[String, String] {
  let mut found = false
  let mut ns = ""
  for b in self.available {
    if b.id == plugin_id {
      found = true
      ns = b.mcp_namespace
      break
    }
  }
  if !found {
    return Err("unknown plugin: " + plugin_id)
  }
  if !self.is_installed(plugin_id) {
    return Err("plugin not installed: " + plugin_id)
  }
  // Rebuild installed_ids without plugin_id.
  let kept : Array[String] = []
  for id in self.installed_ids {
    if id != plugin_id {
      kept.push(id)
    }
  }
  // Clear and repush (Array has no clear in all targets — rebuild field).
  while self.installed_ids.length() > 0 {
    let _ = self.installed_ids.pop()
  }
  for id in kept {
    self.installed_ids.push(id)
  }
  if ns.length() > 0 {
    self.namespace_ready.remove(ns)
  }
  Ok(ns)
}

///|
/// Namespaces currently Ready after install (for GetDynamicTools visibility).
pub fn PluginRegistry::ready_namespaces(self : PluginRegistry) -> Array[String] {
  let out : Array[String] = []
  for b in self.available {
    if b.mcp_namespace.length() > 0 && self.namespace_usable(b.mcp_namespace) {
      out.push(b.mcp_namespace)
    }
  }
  out
}

///|
/// CM-2108: GetPlugin metadata — id + skills list.
#derive(Eq, Debug)
pub(all) struct PluginMetadata {
  id : String
  display_name : String
  skills : Array[PluginSkillSpec]
  mcp_namespace : String
  mcp_tools : Array[PluginToolSpec]
}

///|
pub extend PluginMetadata with Eq::{equal, not_equal}

///|
pub extend PluginMetadata with Debug::{to_repr}

///|
/// CM-2108: GetPlugin — returns plugin id and skills list.
pub fn PluginRegistry::get_plugin(
  self : PluginRegistry,
  plugin_id : String,
) -> Result[PluginMetadata, String] {
  for b in self.available {
    if b.id == plugin_id {
      let skills : Array[PluginSkillSpec] = []
      for s in b.skills {
        skills.push(s)
      }
      let tools : Array[PluginToolSpec] = []
      for t in b.mcp_tools {
        tools.push(t)
      }
      return Ok({
        id: b.id,
        display_name: b.display_name,
        skills,
        mcp_namespace: b.mcp_namespace,
        mcp_tools: tools,
      })
    }
  }
  Err("unknown plugin: " + plugin_id)
}

///|
pub fn PluginMetadata::skill_names(self : PluginMetadata) -> Array[String] {
  let out : Array[String] = []
  for s in self.skills {
    out.push(s.name)
  }
  out
}

///|
/// GP-A3: declared MCP tool names (for panel + toggle honesty checks).
pub fn PluginMetadata::tool_names(self : PluginMetadata) -> Array[String] {
  let out : Array[String] = []
  for t in self.mcp_tools {
    out.push(t.name)
  }
  out
}
