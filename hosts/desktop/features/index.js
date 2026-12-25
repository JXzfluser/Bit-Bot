/* features/index.js — 渲染层功能模块入口（原生 ESM，第 152 轮）。
 *
 * 约定：这里只做「按顺序 import 功能模块」这一件事。新增一个界面功能时：
 *   1. 在本目录新建 <feature>.js（建议自包含 IIFE/具名函数，只经 window.__bitbot* 与外部通信）；
 *   2. 在这里按加载顺序 import 它。
 * 不再往 index.html 里塞内联 <script>，也不再动 app_main.js 的加载顺序。
 * 模块是 deferred 执行（DOM 解析完才跑），所以模块求值阶段只能做「挂事件/建样式」这类事，
 * 真正取数据放在事件回调或 boot 之后。 */
/* 图标注册表最先注册（window.__arkIcon），后面各 feature 在模块求值期即可取图标。 */
import "./botark_icons.js";
import "./issue_desk_view.js";
import "./issue_card_ui.js";
import "./recovery_bar.js";
import "./content_studio.js";
import "./command_palette.js";
import "./botark_sidebar.js";
import "./botark_info_panel.js";
import "./botark_room_inspector.js";
import "./botark_article_card.js";
import "./botark_error_copy.js";
import "./local_agent_run.js";
import "./botark_chat_row.js";
import "./chat_user_text.js";
import "./botark_shell_nav.js";
import "./botark_composer.js";
import "./botark_inputs.js";
import "./botark_dialogs.js";
import "./botark_studio.js";
import "./botark_newmenu.js";
import "./botark_issue_desk.js";
import "./model_center.js";
import "./cockpit.js";
import "./main_view_coord.js";
import "./botark_chat_media.js";
import "./botark_image_lightbox.js";
import "./space_sync.js";
import "./session_recent.js";
import "./platform_chrome.js";
import "./plugin_tools_panel.js";
import "./loop_inbox.js";
