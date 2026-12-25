#!/usr/bin/env node
"use strict";

/**
 * 门禁的唯一入口（给 Bot 用的那一扇窄门）。
 *
 * 为什么不让 `run_test` 直接跑 `node scripts/xxx.js`：那等于给模型一个
 * 「先写脚本、再执行」的通道，白名单就形同虚设。这里改成**只有这张表里
 * 的检查能被点名**：名字对不上就直接拒绝，脚本路径也由表决定，模型碰不到。
 *
 *   node scripts/gate.js --list
 *   node scripts/gate.js prove_copy_contract
 */

const path = require("path");
const { spawnSync } = require("child_process");

/* 工具链口径（D-022）：用能编这棵树的 moon（≥0.1.20261207），旧版会把新语法报成
   「X does not implement trait Eq/Debug」的 172 个假错误。矩阵里的 .sh 会 source
   scripts/moon_env.sh 选版本；但 JS 门禁里 spawn 的 run_moon_turn.js 只认 MOON_BIN /
   PATH 上的 moon ⇒ 本机 PATH 若是旧版，prove_gp96_progress 会红成「源码坏了」。
   这里复用 moon_env.sh 的同一份选法，把选中的 moon 写进子进程的 MOON_BIN（调用方已指定就不动）。 */
function moonBinEnv() {
  if (process.env.MOON_BIN) return { MOON_BIN: process.env.MOON_BIN };
  try {
    const helper = path.join(__dirname, "moon_env.sh");
    if (!require("fs").existsSync(helper)) return {};
    const r = spawnSync(
      "bash",
      ["-c", 'BITBOT_MOON_QUIET=1 . "$1" >/dev/null 2>&1; bitbot_use_moon >/dev/null 2>&1 && printf "%s" "$BITBOT_MOON_BIN"', "bash", helper],
      { encoding: "utf8", timeout: 5000 },
    );
    const bin = String(r.stdout || "").trim();
    return bin ? { MOON_BIN: bin } : {};
  } catch (_) {
    return {};
  }
}

const GATES = {
  prove_copy_contract: "prove_copy_contract.js",
  prove_room_relay: "prove_room_relay.js",
  prove_decision_loop: "prove_decision_loop.js",
  prove_artifact_final_report: "prove_artifact_final_report.js",
  prove_stage_artifact_contract: "prove_stage_artifact_contract.js",
  prove_room_delivery: "prove_room_delivery.js",
  prove_room_worktree: "prove_room_worktree.js",
  prove_code_tools: "prove_code_tools.js",
  prove_provider_hints: "prove_provider_hints.js",
  prove_feed_ingest: "prove_feed_ingest.js",
  prove_prompt_materials: "prove_prompt_materials.js",
  prove_acceptance_truth: "prove_acceptance_truth.js",
  prove_feishu_feed: "prove_feishu_feed.js",
  prove_feishu_sheet: "prove_feishu_sheet.js",
  prove_wechat_feed: "prove_wechat_feed.js",
  prove_mobile_console: "prove_mobile_console.js",
  prove_mobile_console_pairing: "prove_mobile_console_pairing.js",
  prove_message_view: "prove_message_view.js",
  prove_chat_body_layout: "prove_chat_body_layout.js",
  prove_app_distribution: "prove_app_distribution.js",
  prove_device_keys: "prove_device_keys.js",
  prove_cn_device_roster: "prove_cn_device_roster.js",
  prove_contract_layer: "prove_contract_layer.mjs",
  prove_readiness_ledger: "prove_readiness_ledger.mjs",
  prove_gate_ratchet: "prove_gate_ratchet.js",
  prove_task_view_http: "prove_task_view_http.mjs",
  prove_runtime_server: "prove_runtime_server.js",
  prove_runtime_parity: "prove_runtime_parity.js",
  prove_llm_router: "prove_llm_router.js",
  prove_cockpit: "prove_cockpit.js",
  /* 第 260 轮：热点事件热榜纯模块 + hot 数据源 + 内容视图 AI 热点卡（口径对齐 AIHOT）。 */
  prove_hot_events: "prove_hot_events.js",
  /* 第 261 轮：热点采集适配（sources.json → RSS/JSON 源 → events.json）+ 卡片抓取条 + IPC/CLI。 */
  prove_hot_collect: "prove_hot_collect.js",
  /* 第 262 轮：热榜条目 → 选题池（source:"hot"）：insight 候选/写回/幂等 + IPC/CLI/卡片按钮接线。 */
  prove_hot_topics: "prove_hot_topics.js",
  /* 第 263 轮：内容视图「今日 AI 热点摘要」确定性摘要块（hot_events.digestHot + 卡片摘要块，不调模型）。 */
  prove_hot_digest: "prove_hot_digest.js",
  prove_view_coord: "prove_view_coord.js",
  prove_llm_local_sources: "prove_llm_local_sources.js",
  /* 第 264 轮：本地模型「不支持工具调用」降级链 —— wire 撞 400 原文 → 记 model_caps.json →
     同跳去掉 tools 重试；Ollama /api/show capabilities → 模型中心标「不支持工具调用」。 */
  prove_local_tool_fallback: "prove_local_tool_fallback.js",
  /* 第 265 轮：本地模型清单同步 —— probeLocal 对比接入清单与 /api/tags 出 stale；
     IPC op:"sync" 刷新 provider models + 写回 local_links.json（保留 label/env_key）。 */
  prove_local_model_sync: "prove_local_model_sync.js",
  /* 第 227 轮：标准协议出口（127.0.0.1 回环 OpenAI 兼容网关）+ 多账号会话保持；
     真回环端到端（stub 上游）+ 账号冷却切换 + 接线静态契约。 */
  prove_llm_gateway: "prove_llm_gateway.js",
  prove_local_agents: "prove_local_agents.js",
  prove_local_agent_bot: "prove_local_agent_bot.js",
  prove_space_sync_layout: "prove_space_sync_layout.js",
  prove_cloud_control: "prove_cloud_control.js",
  /* 第 234 轮（ADR 0018 P2）：GitHub 私有仓数据面同步客户端 —— 本机 git 两设备回环 + 合序/护栏/冲突/connectGithub。 */
  prove_space_sync_client: "prove_space_sync_client.js",
  /* 第 235 轮：设置 → 数据仓库 + 侧栏同步状态条（DOM 桩真跑 features/space_sync.js + 三语/样式契约）。 */
  prove_space_sync_ui: "prove_space_sync_ui.js",
  /* 第 237 轮：控制面客户端 + 桌面控制面 IPC 通道（join/invite/bindRepo，注入假控制客户端冒烟）。 */
  prove_space_control_client: "prove_space_control_client.js",
  /* 第 241 轮（ADR 0018 P2）：对话数据 ⇄ GitHub 共享空间 —— 纯映射 + 两会话存储回环 + 双设备真 IPC 同步。 */
  prove_space_conversation_sync: "prove_space_conversation_sync.js",
  /* 第 242 轮（ADR 0018 P2）：手机只读代理（本地 GitHub 桩 + 真控制面 + /m 自包含手机页）。 */
  prove_space_mobile_read: "prove_space_mobile_read.js",
  /* 第 243 轮（ADR 0018 P2）：git 通道网络失败时 GitHub REST 直推兜底（纯模块 + IPC 降级集成）。 */
  prove_space_api_push: "prove_space_api_push.js",
  prove_local_agent_runner: "prove_local_agent_runner.js",
  /* 本地 Agent Phase 1 切片 B2/C：Claude Code / Codex adapter、外援 Bot 创建、群聊成员分支。 */
  prove_local_agent_room: "prove_local_agent_room.js",
  /* 本地 Agent Phase 1 切片 D：外援 Bot 跟随项目模型的回环网关桥（临时 key + 隔离配置）。 */
  prove_local_agent_model_bridge: "prove_local_agent_model_bridge.js",
  /* 本地 Agent Phase 1 切片 G：外援 Bot 单聊回合（身份/历史 prompt、共享执行核心、失败归一、文件产物）。 */
  prove_local_agent_chat: "prove_local_agent_chat.js",
  /* 本地 Agent Phase 1 切片 H：外援工作过程面板（run_view 归一 + 真实 git diff + 单聊串接）。 */
  prove_local_agent_run_view: "prove_local_agent_run_view.js",
  /* 本地 Agent Phase 1 切片 K：被权限挡住时可见 + 一次性提权重试（含 runner spec 覆盖）。 */
  prove_local_agent_permission: "prove_local_agent_permission.js",
  prove_local_agent_cancel: "prove_local_agent_cancel.js",
  prove_local_agent_live: "prove_local_agent_live.js",
  /* 第 341 轮：「每步都问」的事前审批通道（Claude control_request/response，fake claude 契约）。 */
  prove_local_agent_approval: "prove_local_agent_approval.js",
  /* 第 342 轮：LOOP 引擎（定义校验 + 顺序/回退/gate 暂停续批/从节点重跑 + 两个内置模板 + CLI）。 */
  prove_loop_engine: "prove_loop_engine.js",
  /* 第 343 轮：wechat-content LOOP 的真实执行者（接现有 wechat_pipeline，模型注入 modelTurn）。 */
  prove_loop_wechat: "prove_loop_wechat.js",
  /* 第 344 轮：需求对象（requirements）+ run 落盘（run_store）+ 「今天需要你决定什么」（decisions）。 */
  prove_loop_requirements: "prove_loop_requirements.js",
  /* 第 345 轮：LOOP 收件箱 / 人审审批（服务 + IPC 域 + preload + 运行时方法）。 */
  prove_loop_inbox: "prove_loop_inbox.js",
  /* 第 346 轮：LOOP 库 —— 把跑成功的 run 固化成版本化 LOOP（可换 id/标题、能再跑、CLI + IPC + 运行时方法）。 */
  prove_loop_library: "prove_loop_library.js",
  /* 第 347 轮：角色 = 外援 Bot —— agent 节点声明 engine/permission/modelSource，由本机 CLI Agent（Claude/Codex/…）当执行器。 */
  prove_loop_ext_bot: "prove_loop_ext_bot.js",
  /* 第 348 轮：条件路由 + sub_loop —— 按上一步结果分岔、一条流程把另一条当一步真跑（深度/循环/嵌套审批都如实挡）。 */
  prove_loop_routing: "prove_loop_routing.js",
  /* 第 349 轮：收件箱面板补「起一条流程」「固化为流程」（list 带回 loops / promotable，UI 走已有 start / promote IPC）。 */
  prove_loop_panel: "prove_loop_panel.js",
  /* 第 350 轮：嵌套审批 —— 子流程停在人工审批时冒泡到收件箱，批完自动把上层从 sub_loop 那步接回来。 */
  prove_loop_nested: "prove_loop_nested.js",
  /* 第 351 轮（345b）：手机点批准 —— 入站服务 /v1/loop/inbox(+answer) 只认设备签名，手机 /m 页能看能批。 */
  prove_mobile_loop_approval: "prove_mobile_loop_approval.js",
  /* 第 352 轮：起流程接真模型回合 —— 桌面 IPC 给要模型的流程注入 modelTurn（走本机模型网关），wechat-content 能起能批。 */
  prove_loop_model_turn: "prove_loop_model_turn.js",

  // 第 353 轮：起流程能带输入（选选题）、固化能改 id / 标题
  prove_loop_start_input: "prove_loop_start_input.js",
  /* 本地 Agent Phase 1 切片 L：看完 diff 能退 —— 撤销单文件改动（先备份、只动工作区内）。 */
  prove_local_agent_revert: "prove_local_agent_revert.js",
  prove_pairing_code: "prove_pairing_code.mjs",
  prove_mobile_approval_client: "prove_mobile_approval_client.js",
  prove_room_run_card: "prove_room_run_card.js",
  prove_mobile_task_client: "prove_mobile_task_client.js",
  prove_shell_portability: "prove_shell_portability.js",
  prove_session_identity: "prove_session_identity.js",
  prove_deploy_assets: "prove_deploy_assets.js",
  prove_public_site: "prove_public_site.js",
  prove_agency_activation: "prove_agency_activation.js",
  prove_agency_qa_verdict: "prove_agency_qa_verdict.js",
  prove_arch_deepen: "prove_arch_deepen.js",
  prove_chat_type_surface: "prove_chat_type_surface.js",
  prove_composer_multiline: "prove_composer_multiline.js",
  prove_content_workbench: "prove_content_workbench.js",
  /* 第 87 轮补进 gate：它 113 条断言、常年 2 条红（82 轮门面闸接进 statusBoard 后
     fixture 没跟上），却不在 gate 里，于是一直没人发现。红着的门禁不进 gate，
     等于没有这条门禁。 */
  prove_wechat_pipeline: "prove_wechat_pipeline.js",
  prove_wechat_remote_sync: "prove_wechat_remote_sync.js",
  prove_felt_loop: "prove_felt_loop.js",
  prove_publish_handoff_ops: "prove_publish_handoff_ops.js",
  prove_self_drive_seed: "prove_self_drive_seed.js",
  prove_sidebar_summary: "prove_sidebar_summary.js",
  prove_sim_user_wait: "prove_sim_user_wait.js",
  prove_wx_card_cli: "prove_wx_card_cli.js",
  prove_wx_card_spec: "prove_wx_card_spec.js",
  prove_tracked_tree: "prove_tracked_tree.js",
  prove_card_audit: "prove_card_audit.js",
  prove_publish_readiness: "prove_publish_readiness.js",
  prove_wx_insight: "prove_wx_insight.js",
  prove_wx_import: "prove_wx_import.js",
  /* 第 301 轮：工作台「运营数据」快照 + 导入后台导出表 + 写稿上下文同口径。 */
  prove_wechat_ops: "prove_wechat_ops.js",
  prove_wx_draft_audit: "prove_wx_draft_audit.js",
  prove_digest: "prove_digest.js",
  prove_topic_dedup: "prove_topic_dedup.js",
  prove_team_roles: "prove_team_roles.js",
  /* 打包清单（第 44 轮）：产品发给用户的那台机器只有 pack-box.sh 的允许清单，
     少拷一个文件在开发机上看不出来。这道门真按清单摆一份包再 require 一遍，
     并检查「包里读得到六张角色卡」。 */
  prove_box_pack_list: "prove_box_pack_list.js",
  prove_desktop_pack_includes: "prove_desktop_pack_includes.js",
  prove_moon_env: "prove_moon_env.js",
  prove_wechat_tool_payload: "prove_wechat_tool_payload.js",
  /* 进度行（GP-96/97/98）以前没挂进来：脚本存在、没人跑，还因为 HOME 里的老
     toolchain 必红。修掉 PATH 优先级与 stub 泄漏后，它可以稳定跑（33/0），
     现在把它纳入 --all，进度 UI 才算真的被门守着。 */
  prove_gp96_progress: "prove_gp96_progress.js",
  /* 需求入口（第 52 轮）：issue 通道自己也要被门守着 —— 计划评论不能是空话，
     关单不能靠嘴。全部走 mock gh，不碰真仓库。40 条断言。 */
  prove_issue_loop: "prove_issue_loop.js",
  /* 需求台（第 53 轮）：页面上看到的阶段/角色必须来自真 label，四个动作必须真走到
     issue_loop，热加载必须真热。22 条，mock gh + 临时端口。 */
  prove_issue_desk: "prove_issue_desk.js",
  prove_issue_card_behavior: "prove_issue_card_behavior.js",
  prove_model_center_tabs: "prove_model_center_tabs.js",
  prove_workbuddy_agent: "prove_workbuddy_agent.js",
  prove_workbuddy_oauth: "prove_workbuddy_oauth.js",
  prove_workbuddy_dialog_models: "prove_workbuddy_dialog_models.js",
  prove_llm_agent_routes: "prove_llm_agent_routes.js",
  prove_runtime_async_issue: "prove_runtime_async_issue.js",
  prove_assistant_pack: "prove_assistant_pack.js",
  /* 思考 / 推理热插拔（第 160 轮）：provider 声明 → active.json → env 三层优先级与
     payload 形状（enable_thinking / reasoning_effort / reasoning / thinking / payload）。
     新加的门必须进这张表或 CI，否则 prove_gate_ratchet GR1 当场红（上一轮漏登记被它抓到）。 */
  prove_llm_thinking: "prove_llm_thinking.js",
  prove_llm_sampling: "prove_llm_sampling.js",
  prove_llm_adapters: "prove_llm_adapters.js",
  /* Freefall 电脑操控内核集成（第 165 轮）：macOS AX/Quartz 后端 + 安全闸 +
     dry-run 宿主契约 + MCP 握手 + 单测；红线是不注入、不假装、不碰骨架基线。 */
  prove_freefall_computer_use: "prove_freefall_computer_use.mjs",
  /* Bot 会话归属（第 271 轮）：assistant.id 唯一归属口径 + 侧栏「这个 Bot 的对话」，
     点「公号主理人」进去就是它名下真聊过的会话。 */
  prove_bot_session_scope: "prove_bot_session_scope.js",
  /* 公众号固定出口（第 271 轮）：阿里云控制面 /v1/wx/proxy 中转 + 桌面端自动 relay。 */
  prove_wx_fixed_egress: "prove_wx_fixed_egress.js",
  /* 对话输入/输出排版（第 272 轮）：用户原样文本 + 文章卡去气泡 + BotArk 正文块级排版。 */
  prove_chat_prose_layout: "prove_chat_prose_layout.js",
};

function main() {
  const name = String(process.argv[2] || "").trim();
  if (!name || name === "--list") {
    console.log("可用门禁：\n  " + Object.keys(GATES).join("\n  "));
    return 0;
  }
  if (name === "--all") {
    /* 一条命令跑完所有登记的门禁：逐条串行、各自超时、最后给汇总。
       以前只能一条条点名 —— 28 条门禁等于没人愿意全跑，等于半绿。 */
    const started = Date.now();
    const rows = [];
    for (const [key, file] of Object.entries(GATES)) {
      const t0 = Date.now();
      const r = spawnSync(process.execPath, [path.join(__dirname, file)], {
        encoding: "utf8",
        timeout: 300000,
        maxBuffer: 32 * 1024 * 1024,
        /* 门禁必须跑在干净环境里：谁在 shell 里 export 过 BITBOT_RUNTIME_PORT /
           BITBOT_DATA_ROOT（比如正跑着桌面 app 的运行时），那些「自起一个 runtime」
           的门禁就会撞在同一个端口/数据根上假红（60 轮实测 61/64）。
           这里统一剥掉 BITBOT_ 前缀：门禁判的是代码，不是我这台机器的运行态。 */
        env: (() => {
          const out = {};
          for (const [k, v] of Object.entries(process.env)) if (!/^BITBOT_/.test(k)) out[k] = v;
          Object.assign(out, moonBinEnv());
          return out;
        })(),
      });
      const ms = Date.now() - t0;
      const crash = r.error ? String(r.error.message || r.error) : "";
      const tail = String(r.stdout || "")
        .trim()
        .split("\n")
        .filter(Boolean)
        .slice(-1)[0] || "";
      const okRun = !r.error && Number(r.status) === 0;
      rows.push({ key, okRun, ms, summary: crash || tail });
      console.log((okRun ? "  ✓ " : "  ✗ ") + key.padEnd(34) + String(ms + "ms").padStart(8) + "  " + (crash || tail).slice(0, 120));
    }
    const failed = rows.filter((r) => !r.okRun);
    console.log(
      "\n" + (failed.length ? "FAIL " : "OK ") + (rows.length - failed.length) + "/" + rows.length +
        " 条门禁通过  " + ((Date.now() - started) / 1000).toFixed(1) + "s",
    );
    if (failed.length) {
      console.error("未通过：" + failed.map((r) => r.key).join(", "));
      return 1;
    }
    return 0;
  }

  const file = GATES[name];
  if (!file) {
    console.error("没有这个门禁：" + name + "（用 --list 看可选）");
    return 2;
  }
  const script = path.join(__dirname, file);
  const r = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    timeout: 300000,
    env: Object.assign({}, process.env, moonBinEnv()),
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  return Number(r.status || 0);
}

process.exit(main());
