///|
/// Product tools —— 能力层(C-1)。
///
/// 为什么有这个文件:模型本来就懂「我要组建团队,每天早上8点」,比手写正则强得多。
/// 过去每来一个新场景就往 `parity_intents.mbt` 加一条正则分支 —— 那是把**无限集合**
/// (场景)写进了代码。而内核的 70 个结构化意图是**有限集合**(能力)。
///
/// 这些工具把内核已有的能力变成模型可以直接调用的东西,职责分成三半:
///   语义这一半 → 模型(它产出结构化参数)
///   确定性这一半 → 内核(参数校验、审批门、cron 解析、状态)
///   执行这一半 → Host(FFI 副作用)
///
/// 关键约束:这些工具**不经 Host 执行**。
/// `ProductFfiHost::exec_tool` 在进 FFI 之前拦截它们,内核自己做 MoonBit 侧的事,
/// 产出的 effect 由 Host 在回合结束后镜像。这样「新场景」的代码成本是 0 ——
/// 只有「新能力」才需要加一行,而能力是有限集合。
///
/// 诚实边界:本文件只放内核能独立完成的能力(不需要 Host 侧实现即可正确执行)。
/// 需要 Host 能力的(发邮件/抓网页)与用户私有的(公众号)不在这里 ——
/// 前者要 Host 先实现,后者按 CM-2118/CM-2135 走 `skills/user/`。

///|
/// 一个产品工具的语义动作。解析发生在 `parse_product_tool_action`。
pub(all) enum ProductToolAction {
  DescribeSchedule(description~ : String)
  CreateTeammate(id~ : String, name~ : String, role~ : String)
  CreateRoutine(id~ : String, schedule~ : String, prompt~ : String)
}

///|
/// 工具执行结果:给模型看的观测文本 + 需要 Host 镜像的 effect。
pub(all) struct ProductToolResult {
  observation : String
  effects : Array[DesktopEffect]
}

///|
/// 产品工具的注册名。模型看到的名字必须与这里完全一致 ——
/// `runtime/agent_loop.mbt` 的 `resolve_spec` 按 id 精确匹配。
///
/// 归一表本身在 `core/tool_names.mbt`(唯一真源):内核在模型边界归一一次,
/// 这里只做转发,不再维护第二份 —— 两份表曾经漂移出三个后果:内核不认识
/// `createRoom`(工具变成 unknown tool)、策略按原始名匹配导致 `sendMail`
/// 绕过 `send_mail` 的审批、Host 侧路由不到 B 类工具。
pub fn product_tool_name_canonical(name : String) -> String {
  @core.canonical_tool_id(name)
}

///|
/// A 类:内核自己执行的产品工具(不经 Host)。
/// 内核做 MoonBit 侧的事,产出的 effect 由 Host 在回合结束后镜像。
pub fn is_kernel_tool(name : String) -> Bool {
  let c = product_tool_name_canonical(name)
  c == "describe_schedule" || c == "create_teammate" || c == "create_routine"
}

///|
/// B 类:需要 Host 能力的工具。内核只负责**描述与校验**,
/// 真正的执行在 Host 侧同步发生 —— 这样模型拿到的观测是**真结果**,
/// 不是"我打算做"的承诺。
pub fn is_host_tool(name : String) -> Bool {
  let c = product_tool_name_canonical(name)
  c == "web_search" ||
  c == "web_fetch" ||
  c == "send_mail" ||
  c == "create_room" ||
  c == "fs_list" ||
  c == "Search" ||
  c == "fs_write" ||
  c == "apply_patch" ||
  c == "git_init" ||
  c == "git_status" ||
  c == "git_diff" ||
  c == "run_test" ||
  c == "code_task" ||
  c == "remember" ||
  c == "wechat_mp" ||
  c == "goal"
}

///|
/// 产品工具的 schema。schema 与执行器是同一份契约的两面 ——
/// 模型看到的就是内核校验的(`product_tool_registry` 是唯一真源)。
pub fn product_tool_specs() -> Array[@tools.ToolSpec] {
  [
    {
      id: "describe_schedule",
      description: "把中文排程说法解析成 cron 表达式。例:「每天早上8点」→ 0 8 * * *;「每工作日9点」→ 0 9 * * 1-5;「每小时」→ 0 * * * *;「每30分钟」→ */30 * * * *。也接受已经是 cron 的字符串。不认识就如实报错,不要编。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"description\":{\"type\":\"string\"}},\"required\":[\"description\"]}",
      requires_approval: false,
    },
    {
      id: "create_teammate",
      description: "创建一个团队成员(助手),会出现在成员列表和侧栏。name 是显示名,role 是职责(如 选题 / 采集 / 写作)。id 可选,不填自动生成。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"name\":{\"type\":\"string\"},\"role\":{\"type\":\"string\"},\"id\":{\"type\":\"string\"}},\"required\":[\"name\",\"role\"]}",
      requires_approval: false,
    },
    {
      id: "create_routine",
      description: "创建一个定时任务。schedule 可以是 cron 表达式,也可以是中文说法(如「每天早上8点」);prompt 是每次触发时要执行的内容。id 可选,不填按 prompt 稳定生成。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"schedule\":{\"type\":\"string\"},\"prompt\":{\"type\":\"string\"},\"id\":{\"type\":\"string\"}},\"required\":[\"schedule\",\"prompt\"]}",
      requires_approval: false,
    },
    {
      id: "web_search",
      description: "搜索互联网,返回若干条 {title,url,snippet}。用来找热点、找资料、找官方文档。搜不到就如实说搜不到,不要编造结果。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"query\":{\"type\":\"string\"},\"topN\":{\"type\":\"integer\"}},\"required\":[\"query\"]}",
      requires_approval: false,
    },
    {
      id: "web_fetch",
      description: "抓取一个网页的正文内容。用来读一篇具体的文章或文档。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"url\":{\"type\":\"string\"}},\"required\":[\"url\"]}",
      requires_approval: false,
    },
    {
      id: "create_room",
      description: "创建一个群聊(团队)。title 是群名;members 是成员(可以是 Bot 的名字或 id)的数组,2 到 6 人。成员必须已经存在 —— 不认识的人会被如实拒绝,不会建出残缺的群。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"title\":{\"type\":\"string\"},\"members\":{\"type\":\"array\",\"items\":{\"type\":\"string\"}}},\"required\":[\"title\",\"members\"]}",
      requires_approval: false,
    },
    {
      id: "fs_list",
      description: "列出当前 Bot 工位里的文件（相对路径、字节、修改时间）。工位是隔离目录，不是整个仓库；找不到就如实返回空列表。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"max\":{\"type\":\"integer\"}}}",
      requires_approval: false,
    },
    {
      id: "Search",
      description: "在当前 Bot 工位里按正则搜索文件内容（只读）。path 是相对路径，默认整个工位；会跳过 .git/node_modules/data/build/dist 与二进制文件。每条命中带 path 与 line；要读上下文再用 Read 传 `路径#L起-止`。默认最多 30 条，超过会标 truncated。搜不到就如实说搜不到，不要换着写法反复搜同一个词。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"pattern\":{\"type\":\"string\"},\"path\":{\"type\":\"string\"},\"max_results\":{\"type\":\"integer\"},\"case_sensitive\":{\"type\":\"boolean\"}},\"required\":[\"pattern\"]}",
      requires_approval: false,
    },
    {
      id: "fs_write",
      description: "把文本写进当前 Bot 工位里的一个相对路径。父目录会自动建；写前先写临时文件再 rename，不会留半截文件。路径不能是绝对路径或包含 `../`。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\"},\"text\":{\"type\":\"string\"}},\"required\":[\"path\",\"text\"]}",
      requires_approval: false,
    },
    {
      id: "apply_patch",
      description: "把 unified diff 应用到当前 Bot 工位的文件。所有 hunk 先在内存里校验，全部匹配才落盘；上下文不匹配会如实报错且不改文件。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"patch\":{\"type\":\"string\"}},\"required\":[\"patch\"]}",
      requires_approval: false,
    },
    {
      id: "git_init",
      description: "为当前 Bot 工位初始化一个独立 git 仓库（只影响工位，不碰用户全局 config）。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{}}",
      requires_approval: false,
    },
    {
      id: "git_status",
      description: "查看当前 Bot 工位仓库的 status --short --branch。不是 git 仓库就如实报错。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{}}",
      requires_approval: false,
    },
    {
      id: "git_diff",
      description: "查看当前 Bot 工位仓库的 diff；staged=true 看已暂存 diff。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"staged\":{\"type\":\"boolean\"}}}",
      requires_approval: false,
    },
    {
      id: "run_test",
      description: "在 Bot 工位里跑测试命令，只接受 moon test / npm test / pnpm test / yarn test / pytest / go test / cargo test / node --test / make test 等测试命令，拒绝管道、重定向和命令串联。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"command\":{\"type\":\"string\"},\"timeout_ms\":{\"type\":\"integer\"}},\"required\":[\"command\"]}",
      requires_approval: false,
    },
    {
      id: "code_task",
      description: "写代码任务的可审计状态机。action=start 创建任务；action=advance 按 inspect→plan→patch→test→fix→diff_review→done 推进；action=status 查询。测试未过不能进 diff_review；没看 diff 不能 done；fix 最多 3 次。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"action\":{\"type\":\"string\"},\"task_id\":{\"type\":\"string\"},\"goal\":{\"type\":\"string\"},\"to\":{\"type\":\"string\"},\"note\":{\"type\":\"string\"},\"test_result\":{\"type\":\"object\"}},\"required\":[\"action\"]}",
      requires_approval: false,
    },
    {
      id: "wechat_mp",
      description: "公众号一线到底：action=topic_add（title/kind/evidence/note）/topic_list 收选题；new 建稿（带 topic_id 关联选题，标题+kind+form）（form=card 是图卡体：一张结构图承载全部内容，正文只写 80–420 字引导；默认 essay 长文）；draft 存稿（图卡体只写图前那几口气，不要把图的拆解再用文字复述一遍）；title 改标题（id+title，目录不动，旧审稿作废）；review 按硬规则审稿；design 转内联样式 HTML；card 按模板渲贴图。文字卡 card_kind=cover/point/end（cover 与 point 1080x1440，end 1080x1080，给 title/lead/lines 或 head/body/index/total）。用户要一张图讲清系统时用 card_kind=arch（1080x1760，不要用文字卡代替）：title、accent、lead、goal（名字|一句话）、example、lines（主流程，每行名字|一句话，最多6行）、loop（循环，最多3行）、loop_at（插在第几步之后）、head（左支撑，首行是名字）、body（右支撑，首行是名字，不写英文参数名）、outputs（两行名字|一句话）、summary。返回本地 png 路径。cover 传封面图片（file 给本地路径，拿到 media_id 才能进草稿箱）；publish 进草稿箱（成功必带回凭证 media_id）；live 群发（必须 confirm=true 且用户已明确点头）；history 拉公众号历史（已发布列表 + 30 天阅读；接口没权限时给 file 走导入）；insight 把历史与本机稿件拼成人话诊断（阅读中位数、带图与不带图的实差、待发稿缺图数）；plan 给下一篇该写什么、什么形态、依据哪几个数；track 回填 48 小时数据；report 出周报；status 看连接与凭证。返回结果里的 ok=false 就是没成，如实告诉用户缺什么，不许把干跑说成已发布。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"action\":{\"type\":\"string\",\"enum\":[\"status\",\"history\",\"insight\",\"plan\",\"topic_add\",\"topic_list\",\"new\",\"draft\",\"title\",\"review\",\"design\",\"card\",\"cover\",\"publish\",\"live\",\"track\",\"report\"]},\"id\":{\"type\":\"string\"},\"topic_id\":{\"type\":\"string\"},\"title\":{\"type\":\"string\"},\"kind\":{\"type\":\"string\"},\"evidence\":{\"type\":\"string\"},\"note\":{\"type\":\"string\"},\"form\":{\"type\":\"string\",\"enum\":[\"essay\",\"card\"]},\"markdown\":{\"type\":\"string\"},\"file\":{\"type\":\"string\"},\"card_kind\":{\"type\":\"string\"},\"theme\":{\"type\":\"string\"},\"lead\":{\"type\":\"string\"},\"lines\":{\"type\":\"string\"},\"head\":{\"type\":\"string\"},\"body\":{\"type\":\"string\"},\"goal\":{\"type\":\"string\"},\"example\":{\"type\":\"string\"},\"loop\":{\"type\":\"string\"},\"loop_at\":{\"type\":\"integer\"},\"outputs\":{\"type\":\"string\"},\"summary\":{\"type\":\"string\"},\"accent\":{\"type\":\"string\"},\"index\":{\"type\":\"integer\"},\"total\":{\"type\":\"integer\"},\"account\":{\"type\":\"string\"},\"page\":{\"type\":\"string\"},\"confirm\":{\"type\":\"boolean\"},\"read\":{\"type\":\"integer\"},\"share\":{\"type\":\"integer\"},\"comment\":{\"type\":\"integer\"},\"followers\":{\"type\":\"integer\"},\"from\":{\"type\":\"string\"},\"to\":{\"type\":\"string\"}},\"required\":[\"action\"]}",
      requires_approval: false,
    },
    {
      id: "goal",
      description: "你自己领的长期目标。action=list 看目标与下一步；action=step 推进一步：必须写 evidence（这一步真的产出了什么：稿 id、文件路径、链接、回填数字），并写 next_action；action=block 卡住时说明 blocker 里需要人做什么。没有 evidence 不许说完成；state=done 只在目标写了 success 且证据能对上时用。不要自己新建目标。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"action\":{\"type\":\"string\",\"enum\":[\"list\",\"step\",\"block\"]},\"id\":{\"type\":\"string\"},\"evidence\":{\"type\":\"string\"},\"next_action\":{\"type\":\"string\"},\"state\":{\"type\":\"string\",\"enum\":[\"open\",\"blocked\",\"done\"]},\"blocker\":{\"type\":\"string\"},\"current\":{\"type\":\"integer\"}},\"required\":[\"action\"]}",
      requires_approval: false,
    },
    {
      id: "remember",
      description: "把一条值得长期记住的事写进分层记忆（episodic=经历 / semantic=事实 / procedural=做法）。text 是你记的内容；confidence 0~1，默认 0.8。不要记密码、密钥或一次性任务状态。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"layer\":{\"type\":\"string\",\"enum\":[\"episodic\",\"semantic\",\"procedural\"]},\"text\":{\"type\":\"string\"},\"confidence\":{\"type\":\"number\"}},\"required\":[\"layer\",\"text\"]}",
      requires_approval: false,
    },
    {
      id: "send_mail",
      description: "发一封邮件(to/subject/body)。这会真的对外发送,需要用户批准才能执行。",
      builtin: None,
      input_schema_json: "{\"type\":\"object\",\"properties\":{\"to\":{\"type\":\"string\"},\"subject\":{\"type\":\"string\"},\"body\":{\"type\":\"string\"}},\"required\":[\"to\",\"subject\",\"body\"]}",
      requires_approval: true,
    },
  ]
}

///|
/// 依次尝试几个 JSON 字段名,取第一个非空字符串。模型对参数名的写法不稳定,
/// 认几个常见别名比让模型重试一轮便宜得多。
fn first_json_string(args_json : String, keys : Array[String]) -> String? {
  for k in keys {
    match @runtime.json_field_string(args_json, k) {
      Some(v) => {
        let t = v.trim().to_owned()
        if t != "" {
          return Some(t)
        }
      }
      None => ()
    }
  }
  None
}

///|
/// 由名字和参数解析出语义动作。参数不合法就 Err —— 不猜、不编。
pub fn parse_product_tool_action(
  name : String,
  args_json : String,
) -> Result[ProductToolAction, String] {
  let c = product_tool_name_canonical(name)
  if c == "describe_schedule" {
    let desc = match
      first_json_string(args_json, ["description", "schedule", "text"]) {
      Some(v) => v
      None => return Err("describe_schedule needs a description")
    }
    return Ok(DescribeSchedule(description=desc))
  }
  if c == "create_teammate" {
    let nm = match first_json_string(args_json, ["name"]) {
      Some(v) => v
      None => return Err("create_teammate needs a name")
    }
    let role = match
      first_json_string(args_json, ["role", "responsibility", "job"]) {
      Some(v) => v
      None => return Err("create_teammate needs a role")
    }
    let id = match first_json_string(args_json, ["id"]) {
      Some(v) => v
      None => product_tool_agent_id(nm, role)
    }
    return Ok(CreateTeammate(id~, name=nm, role~))
  }
  if c == "create_routine" {
    let sched = match
      first_json_string(args_json, ["schedule", "cron", "when", "trigger"]) {
      Some(v) => v
      None => return Err("create_routine needs a schedule")
    }
    let prompt = match
      first_json_string(args_json, ["prompt", "task", "content"]) {
      Some(v) => v
      None => return Err("create_routine needs a prompt")
    }
    let id = match first_json_string(args_json, ["id"]) {
      Some(v) => v
      None => cn_routine_id(prompt)
    }
    return Ok(CreateRoutine(id~, schedule=sched, prompt~))
  }
  Err("not a product tool: " + name)
}

///|
/// 队友 id:同名字同职责 → 同一个 id(重复调用不会造出两个队友),
/// 且只用 ASCII(与 `cn_routine_id` 同理:id 会进文件名)。
fn product_tool_agent_id(name : String, role : String) -> String {
  let mut acc = 11
  for ch in (name + "|" + role).to_array() {
    acc = (acc * 31 + ch.to_int()) % 1000000
  }
  "asst-" + acc.to_string()
}

///|
/// 把排程说法解析成 cron。两条路:
///   1) 已经是合法 cron(含 @daily / @hourly)→ 原样用
///   2) 中文说法 → 内核确定性地算
/// 都不成立就如实报错 —— **绝不编一个时间出来**。
fn resolve_schedule_cron(schedule : String) -> Result[String, String] {
  let s = schedule.trim().to_owned()
  if s == "" {
    return Err("schedule is empty")
  }
  match @routines.validate_cron(s) {
    Ok(_) => return Ok(s)
    Err(_) => ()
  }
  match decode_cn_schedule(s) {
    Some((cron, _)) => Ok(cron)
    None =>
      Err(
        "schedule not understood: " +
        s +
        ". Use a cron expression, or a phrase like 每天早上8点 / 每工作日9点 / 每小时 / 每30分钟.",
      )
  }
}

///|
/// 执行一个产品工具动作。失败一律走 `observation` 里的错误文本,
/// 且**不产生 effect** —— 失败不能留下半个状态。
pub fn exec_product_tool_action(
  action : ProductToolAction,
  auto_execute~ : Bool = false,
) -> ProductToolResult {
  match action {
    DescribeSchedule(description~) =>
      match resolve_schedule_cron(description) {
        Ok(cron) =>
          ProductToolResult::{
            observation: "{\"cron\":\"" + escape_json_string(cron) + "\"}",
            effects: [],
          }
        Err(e) =>
          ProductToolResult::{
            observation: "schedule_error: " + e,
            effects: [],
          }
      }
    CreateTeammate(id~, name~, role~) => {
      let dir = @teammates.TeammateDirectory::new()
      match dir.create_agent(id~, name~, role~) {
        Err(e) =>
          ProductToolResult::{
            observation: "teammate_error: " + e,
            effects: [],
          }
        Ok(agent) => {
          let effect : DesktopEffect = {
            kind: "teammate_create",
            command: agent.id + "|" + agent.name + "|" + agent.boundary.role,
            needs_host_ffi: true,
          }
          ProductToolResult::{
            observation: "teammate created " +
            agent.name +
            " (" +
            agent.id +
            ") role=" +
            agent.boundary.role,
            effects: [effect],
          }
        }
      }
    }
    CreateRoutine(id~, schedule~, prompt~) =>
      match resolve_schedule_cron(schedule) {
        Err(e) =>
          ProductToolResult::{
            observation: "routine_error: " + e,
            effects: [],
          }
        Ok(cron) => {
          let store = @routines.RoutineStore::empty()
          let spec : @routines.RoutineSpec = {
            id,
            name: id,
            prompt,
            trigger: @routines.Cron(expr=cron),
            timing: @routines.Exact,
            enabled: true,
            early_minutes: 0,
            late_minutes: 0,
          }
          match store.create(spec) {
            Err(e) =>
              ProductToolResult::{
                observation: "routine_error: " + e,
                effects: [],
              }
            Ok(_) => {
              let effect : DesktopEffect = {
                kind: "routine_schedule",
                command: id + "|" + cron + "|" + prompt,
                needs_host_ffi: true,
              }
              // 如实告诉用户这台机器到底会不会自己跑。
              // `auto_execute` 来自 Host 给的策略(用户在这台机器上的常驻授权),
              // **模型自己没有任何路径能把它打开** —— 它只是读到这个事实。
              let tail = if auto_execute {
                "；这台机器开了自动执行，到点会自己跑。"
              } else {
                "；到点会备好草稿等你批准（这台机器没开自动执行）。"
              }
              ProductToolResult::{
                observation: "routine " +
                id +
                " scheduled (" +
                cron +
                ")" +
                tail,
                effects: [effect],
              }
            }
          }
        }
      }
  }
}

///|
/// 走一遍 FFI 的响应格式。内核自己执行工具时也要走这个壳,
/// 这样上层看到的观测文本和 Host 工具完全同构。
pub fn encode_product_tool_output(output : String) -> String {
  "{\"output\":\"" + escape_json_string(output) + "\"}"
}

///|
/// The tool registry the agent loop dispatches against. This lives in a
/// shared (non-target-restricted) file on purpose: the native target owns the
/// live loop, but the wasm target owns the tests, and both must see the SAME
/// tool catalog — otherwise the tests would be asserting on a different
/// registry than the product ships.

///|
pub fn product_tool_registry(
  extra_tools~ : Array[@tools.ToolSpec] = [],
) -> @runtime.ToolRegistry {
  let reg = @runtime.ToolRegistry::empty()
  // The schema below is the SINGLE source of truth: it is what the model
  // sees (serialized into the llm_chat FFI request) AND what the kernel
  // validates arguments against. The Host used to keep a second, hard-coded
  // copy — adding a tool meant editing two places, and forgetting one made
  // the model unable to call a tool the kernel could happily run.
  reg.register({
    id: "Read",
    description: "Read a file",
    builtin: Some(@tools.Read),
    input_schema_json: "{\"type\":\"object\",\"properties\":{\"path\":{\"type\":\"string\"}},\"required\":[\"path\"]}",
    requires_approval: false,
  })
  reg.register({
    id: "Shell",
    description: "Run a shell command",
    builtin: Some(@tools.Shell),
    input_schema_json: "{\"type\":\"object\",\"properties\":{\"command\":{\"type\":\"string\"}},\"required\":[\"command\"]}",
    requires_approval: false,
  })
  // CM-0112: the model drives its own plan. The kernel keeps the checklist
  // and shows it back on the next model call; the Host persists it.
  reg.register({
    id: "TodoWrite",
    description: "Write the task checklist",
    builtin: None,
    input_schema_json: "{\"type\":\"object\",\"properties\":{\"todos\":{\"type\":\"array\",\"items\":{\"type\":\"object\",\"properties\":{\"id\":{\"type\":\"string\"},\"content\":{\"type\":\"string\"},\"status\":{\"type\":\"string\"}}}}},\"required\":[\"todos\"]}",
    requires_approval: false,
  })
  // C-1 product tools: capabilities the kernel owns end to end. The model
  // calls them by name; the kernel parses the arguments, does the MoonBit-side
  // work and emits the effect. A NEW SCENARIO COSTS NO CODE — only a new
  // capability does, and capabilities are a finite set.
  for spec in product_tool_specs() {
    reg.register(spec)
  }
  // 已启用插件的 tools[]（Host 通过 --seed-tool 每回合传入）。执行回到 Host；
  // 这里注册是为了让内核能校验参数、在 agent loop 里解析并交给 Host。
  for spec in extra_tools {
    reg.register(spec)
  }
  reg
}

///|
/// The tool catalog as the model sees it, serialized from the SAME registry
/// the loop dispatches against. Sent to the Host with every llm_chat request
/// so the provider payload cannot drift from what the kernel can execute.
pub fn product_tool_schema_json(
  extra_tools~ : Array[@tools.ToolSpec] = [],
) -> String {
  let reg = product_tool_registry(extra_tools~)
  let buf = StringBuilder()
  buf.write_string("[")
  let mut i = 0
  for sp in reg.specs {
    if i > 0 {
      buf.write_string(",")
    }
    buf.write_string("{\"type\":\"function\",\"function\":{\"name\":\"")
    buf.write_string(escape_json_string(sp.id))
    buf.write_string("\",\"description\":\"")
    buf.write_string(escape_json_string(sp.description))
    buf.write_string("\",\"parameters\":")
    // input_schema_json is already a JSON document; embed it as-is.
    buf.write_string(sp.input_schema_json)
    buf.write_string("}}")
    i = i + 1
  }
  buf.write_string("]")
  buf.to_string()
}
