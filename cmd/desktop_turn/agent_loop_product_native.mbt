///|
#borrow(line)
extern "C" fn bitbot_ffi_trace(line : String) -> Unit = "bitbot_ffi_trace"

///|
#borrow(request)
extern "C" fn bitbot_ffi_exchange(request : String) -> String = "bitbot_ffi_exchange"

///|
struct ProductFfiHost {
  marker : Int32
  /// Product tools the kernel executed during this run. The kernel does the
  /// MoonBit-side work; the Host mirrors these effects after the turn.
  /// `Array` is a shared mutable reference, so pushes made inside `exec_tool`
  /// are visible to the caller that owns the host.
  effects : Array[DesktopEffect]
  /// 这台机器的常驻授权:到点的定时任务自己执行(K-2 策略里的
  /// `routine_auto_execute`)。**只是事实**,不是模型能改的东西。
  auto_execute : Bool
  /// KP-10：本回合随 argv 进内核的技能。内核把它们放进**每一次** llm_chat 请求，
  /// 所以模型看到的技能正文是内核这一跳交付的 —— renderer 不参与拼 prompt。
  skills : Array[DesktopSkillSeed]
  /// 已启用插件的 tools[]（--seed-tool）。schema 与 registry 用同一份。
  tools : Array[@tools.ToolSpec]
}

///|
fn ProductFfiHost::new(
  sink : Array[DesktopEffect],
  auto_execute~ : Bool = false,
  skills~ : Array[DesktopSkillSeed] = [],
  tools~ : Array[@tools.ToolSpec] = [],
) -> ProductFfiHost {
  { marker: 1, effects: sink, auto_execute, skills, tools, }
}

///|
fn ProductFfiHost::touch(self : ProductFfiHost) -> Unit {
  if self.marker < 0 {
    bitbot_ffi_trace("marker")
  }
}

///|
fn agent_stop_name(stop : @runtime.LoopStop) -> String {
  match stop {
    @runtime.Final => "Final"
    @runtime.MaxSteps => "MaxSteps"
    @runtime.Cancelled => "Cancelled"
    @runtime.TokenBudget => "TokenBudget"
    @runtime.Failed => "Failed"
    @runtime.ProviderFailed => "ProviderFailed"
  }
}

///|
fn legacy_chat_effect(args : Array[String]) -> Bool {
  for a in args {
    if a == "--legacy-chat-effect" {
      return true
    }
  }
  match @env.get_env_var("BITBOT_LEGACY_CHAT_EFFECT") {
    Some("1") => true
    _ => false
  }
}

///|
fn want_product_agent_loop(args : Array[String], text : String) -> Bool {
  if legacy_chat_effect(args) {
    return false
  }
  // 目标回合不是聊天：它必须进 AgentLoop，不能被意图分类器分到
  // 「建排程 / 记一笔」那条路上去。--agent-loop 只由调度器传。
  if args.contains("--agent-loop=1") {
    return true
  }
  let trimmed = text.trim().to_owned()
  if trimmed == "" {
    return false
  }
  classify_intent(trimmed) is Chat
}

///|
/// Serialize the plan for the Host todo_write effect (CM-0112).
fn todo_effect_command(todos : Array[@runtime.TodoItem]) -> String {
  let buf = StringBuilder()
  buf.write_string("[")
  let mut i = 0
  for t in todos {
    if i > 0 {
      buf.write_string(",")
    }
    buf.write_string("{\"id\":\"")
    buf.write_string(escape_json_string(t.id))
    buf.write_string("\",\"title\":\"")
    buf.write_string(escape_json_string(t.content))
    buf.write_string("\",\"status\":\"")
    buf.write_string(escape_json_string(t.status))
    buf.write_string("\"}")
    i = i + 1
  }
  buf.write_string("]")
  buf.to_string()
}

///|
pub impl @runtime.AgentLoopHost for ProductFfiHost with fn llm_chat(
  self,
  messages,
) {
  self.touch()
  bitbot_ffi_trace("op=llm_chat")
  parse_product_llm_reply(
    bitbot_ffi_exchange(
      encode_product_messages(
        messages,
        product_tool_schema_json(extra_tools=self.tools),
        product_skills_json(self.skills),
      ),
    ),
  )
}

///|

///|
/// K-2/C-3: ask the Host for the tool policy for this turn.
/// Host 不认识 `load_policy` 时回 `unknown op` → 默认策略 → 行为不变。
fn load_tool_policy() -> @runtime.ToolPolicy {
  bitbot_ffi_trace("op=load_policy")
  let raw = bitbot_ffi_exchange(encode_context_request("load_policy", "", ""))
  let text = parse_context_reply(raw)
  if text == "" {
    return @runtime.ToolPolicy::default()
  }
  @runtime.ToolPolicy::parse(text)
}

///|
/// 跨回合上下文:向 Host 要一份编码后的上下文。
///
/// Host 不认识 `load_context` 时回 `unknown op` → 输出空串 → 当作没有历史继续。
/// 这条路径必须**永不失败**:上下文没了只是少记点事,不能把回合搞崩。
fn load_agent_context(
  slot : String,
  session_id : String,
) -> @runtime.AgentContext {
  // Every FFI op the kernel asks for must be traced: the Host records the op
  // list it was asked for, and the gate compares it with the kernel's own
  // trace element by element. An untraced op makes the two disagree.
  bitbot_ffi_trace("op=load_context")
  let raw = bitbot_ffi_exchange(
    encode_context_request("load_context", slot, ""),
  )
  let text = parse_context_reply(raw)
  if text == "" {
    return @runtime.AgentContext::new(session_id~)
  }
  agent_context_aligned(@runtime.AgentContext::decode(text), session_id)
}

///|
/// 跨回合上下文:把更新后的上下文交回 Host 落盘。
fn save_agent_context(slot : String, ctx : @runtime.AgentContext) -> Unit {
  bitbot_ffi_trace("op=save_context")
  let _ = bitbot_ffi_exchange(
    encode_context_request("save_context", slot, ctx.encode()),
  )
}

///|
pub impl @runtime.AgentLoopHost for ProductFfiHost with fn exec_tool(
  self,
  name,
  args,
) {
  self.touch()
  // Product tools are executed BY THE KERNEL, not by the Host. The Host FFI
  // only knows Read/Shell and would answer "exec refused: <name>" for anything
  // else — so intercept before the FFI round-trip. The kernel does the
  // MoonBit-side work, the effect is mirrored by the Host after the turn.
  //
  // B-class tools (web_search / web_fetch / send_mail) are NOT intercepted:
  // they need Host capabilities, and the Host must run them SYNCHRONOUSLY so
  // the model observes the real result instead of a promise.
  if is_kernel_tool(name) {
    let result = match parse_product_tool_action(name, args) {
      Ok(action) =>
        exec_product_tool_action(action, auto_execute=self.auto_execute)
      Err(e) =>
        ProductToolResult::{
          observation: "invalid_arguments: " + e,
          effects: [],
        }
    }
    for e in result.effects {
      self.effects.push(e)
    }
    return encode_product_tool_output(result.observation)
  }
  bitbot_ffi_trace("op=exec_tool")
  parse_product_output(
    bitbot_ffi_exchange(encode_product_tool("exec_tool", name, args)),
  )
}

///|
pub impl @runtime.AgentLoopHost for ProductFfiHost with fn request_approval(
  self,
  name,
  args,
) {
  self.touch()
  bitbot_ffi_trace("op=request_approval")
  parse_product_verdict(
    bitbot_ffi_exchange(encode_product_tool("request_approval", name, args)),
  )
}

///|
pub impl @runtime.AgentLoopHost for ProductFfiHost with fn deliver(self, text) {
  self.touch()
  bitbot_ffi_trace("op=deliver")
  let _ = bitbot_ffi_exchange(encode_product_deliver(text))
}

///|
pub extend ProductFfiHost with @runtime.AgentLoopHost::{
  llm_chat,
  exec_tool,
  request_approval,
  deliver,
}

///|
fn run_agent_loop_chat(
  text : String,
  turn_id : String,
  ctx : DesktopTurnContext,
  skills~ : Array[DesktopSkillSeed] = [],
  tools~ : Array[@tools.ToolSpec] = [],
) -> DesktopTurnResult {
  // CM-1106 / GP-101（§8.3）：粘贴密钥不是一次回合。旧 chat 分支的这道内核
  // 兜底必须同样挡在 AgentLoop 入口前，否则 CLI/API 调用方能把明文塞进历史。
  match @ui_protocol.paste_token_into_chat(text) {
    Err(reason) =>
      return fail_turn(
        @ui_protocol.redact_secrets(text),
        turn_id,
        Chat,
        reason,
        ctx,
        assistant="拒绝在对话中粘贴密钥（CM-1106）。请使用 Host 的安全密钥输入框；对话与模型只会看到 " +
          @ui_protocol.redact_secrets(text) +
          "。",
      )
    Ok(_) => ()
  }
  let opened = @runtime.open_turn(turn_id~, text~)
  bitbot_ffi_trace("entry=AgentLoop::run")
  // The effect sink is owned here, not by the host: the host is handed to
  // `run` by value, the sink stays reachable so the caller can read what the
  // kernel produced. `Array` is a shared mutable reference, so both see the
  // same buffer.
  let tool_effects : Array[DesktopEffect] = []
  // K-2:策略由 Host 提供。`routine_auto_execute` 是这台机器的常驻授权 ——
  // 模型据此**如实**告诉用户到点会不会自己跑。
  let tool_policy = load_tool_policy()
  let host = ProductFfiHost::new(
    tool_effects,
    auto_execute=tool_policy.routine_auto_execute,
    skills~,
    tools~,
  )
  // K-1/K-3: the agent's context has to survive the process, otherwise every
  // turn starts blind and the user never sees "it remembers me". The kernel
  // asks the Host for the encoded context, runs with it, and hands the
  // updated one back.
  let ctx_slot = agent_context_slot(ctx.bot_id, ctx.session_id)
  let agent_ctx = load_agent_context(ctx_slot, opened.session_id.value)
  let run = @runtime.AgentLoop::new(product_tool_registry(extra_tools=tools)).run_with(
    opened,
    host,
    agent_ctx,
    tool_policy~,
  )
  save_agent_context(ctx_slot, run.context)
  let ok = run.stop is @runtime.Final || run.stop is @runtime.MaxSteps
  let err = if run.stop is @runtime.Cancelled {
    Some("cancelled")
  } else if run.stop is @runtime.TokenBudget {
    Some("token budget exhausted")
  } else if run.stop is @runtime.Failed {
    Some("tool loop failed")
  } else if run.stop is @runtime.ProviderFailed {
    Some("provider failed")
  } else {
    None
  }
  // CM-0112: a plan the model wrote becomes one durable Host todo_write
  // effect. The kernel never claims an item is done on its own.
  //
  // C-1: product tools the kernel executed during the run become effects too
  // (teammate_create / routine_schedule). todo_write stays FIRST, so the
  // effect order for every run that used no product tool is unchanged — the
  // Host's ordering contract does not move.
  let effects : Array[DesktopEffect] = []
  if run.todos.length() > 0 {
    effects.push({
      kind: "todo_write",
      command: todo_effect_command(run.todos),
      needs_host_ffi: true,
    })
  }
  for e in tool_effects {
    effects.push(e)
  }
  // GP-93：产品可见的链接统一走同一套 linkify，AgentLoop 的交付也不例外。
  let delivered = @ui_protocol.linkify_bare_http_urls(run.delivered)
  {
    v: DESKTOP_TURN_JSON_V,
    ok,
    turn_id: run.turn_id,
    intent: "chat",
    messages: [{ role: "user", text, }, { role: "assistant", text: delivered, }],
    modules: @bitbot.registered_modules(),
    machines: [],
    memory: [],
    effects,
    needs_host_ffi: false,
    host_continued: false,
    channel_delivery: "",
    session_id: ctx.session_id,
    machine_id: ctx.machine_id,
    machine_kind: ctx.machine_kind,
    channel: ctx.channel,
    reply_to: ctx.reply_to,
    plan: "open_turn AgentLoop::run",
    error: err,
    agent_loop: true,
    agent_entry: "open_turn",
    agent_stop: agent_stop_name(run.stop),
    agent_steps: run.steps,
    agent_llm: run.llm_count,
    agent_exec: run.exec_count,
    agent_approval: run.approval_count,
    // K-6: 把内核记下的工具序列带出回合结果,Host 才能落盘成可回放的记录。
    agent_traces: tool_trace_rows(run.traces),
  }
}

///|
/// K-6:内核的工具 trace → 回合结果里的行。
fn tool_trace_rows(
  traces : Array[@runtime.AgentToolTrace],
) -> Array[DesktopToolTraceRow] {
  let out : Array[DesktopToolTraceRow] = []
  for tr in traces {
    out.push({
      tool_name: tr.tool_name,
      args_json: tr.args_json,
      result_snippet: tr.result_snippet,
      duration_ms: tr.duration_ms,
      exit_code: tr.exit_code,
      error: tr.error,
      timestamp: tr.timestamp,
    })
  }
  out
}

///|
fn dispatch_desktop_main(args : Array[String]) -> DesktopTurnResult {
  let ctx = parse_turn_context(args)
  if args_want_host_continue(args) {
    let (turn_id, prior, results) = parse_host_continue_args(args)
    return continue_after_host_ffi(
      turn_id~,
      prior_user_text=prior,
      results,
      ctx~,
    )
  }
  let seeds = parse_memory_seeds(args)
  let skill_seeds = parse_skill_seeds(args)
  let tool_seeds = parse_tool_seeds(args)
  let text = user_text_from_args_skipping_flags(args)
  let turn_id = parse_turn_id_flag(args, default="desktop-1")
  if want_product_agent_loop(args, text) {
    run_agent_loop_chat(
      text,
      turn_id,
      ctx,
      skills=skill_seeds,
      tools=tool_seeds,
    )
  } else {
    run_desktop_turn(text, turn_id~, memory_seeds=seeds, ctx~)
  }
}

///|
extern "C" fn bitbot_ffi_serve_read() -> String = "bitbot_ffi_serve_read"

///|
extern "C" fn bitbot_ffi_stdin_eof() -> Int32 = "bitbot_ffi_stdin_eof"

///|
extern "C" fn bitbot_ffi_flush_stdout() -> Unit = "bitbot_ffi_flush_stdout"

///|
/// T1-07 —— 常驻内核主循环：一条请求行进来，一条响应行出去，直到 Host 关掉 stdin。
///
/// 这一条循环取代的是「每个回合 spawn 一次内核」：群聊里 3 个 Bot 一轮就要起 3 个
/// 进程（外加回合内回灌的第 4 个），而内核本身没有跨回合的可变状态 —— 回合上下文
/// 全部由 argv 带进来，所以复用进程不会把上一回合的记忆漏给下一回合。
///
/// 退出只有一种：stdin 关闭（EOF）。没有「shutdown 命令」—— Host 关掉管道就是
/// 唯一的关停动作，内核不必再维护第二种生命周期。
fn run_desktop_serve() -> Unit {
  bitbot_ffi_trace("serve=ready")
  while true {
    let line = bitbot_ffi_serve_read()
    if line == "" {
      if bitbot_ffi_stdin_eof() == 1 {
        return
      }
      continue
    }
    println(serve_handle_request(line))
    bitbot_ffi_flush_stdout()
  }
}
