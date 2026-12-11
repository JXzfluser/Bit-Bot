package com.bitbot.host

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import java.time.Instant
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import com.bitbot.host.ui.ApprovalSheet
import com.bitbot.host.ui.BitBotTheme
import com.bitbot.host.ui.ChatLine
import com.bitbot.host.ui.CredentialsSheet
import com.bitbot.host.ui.HomeScreen
import com.bitbot.host.ui.HostReply
import com.bitbot.host.ui.MenuSheet
import com.bitbot.host.ui.PairingDesktop
import com.bitbot.host.ui.PairingRedeemState
import com.bitbot.host.ui.PairingScanState
import com.bitbot.host.ui.PairingSheet
import com.bitbot.host.ui.AppBottomBar
import com.bitbot.host.ui.AppTab
import com.bitbot.host.ui.ProfileScreen
import com.bitbot.host.ui.RoomSheet
import com.bitbot.host.ui.TaskCommandSheet
import com.bitbot.host.ui.TasksScreen
import com.bitbot.host.ui.stateLabel
import com.bitbot.host.ui.WorkspaceScreen
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * AI 助手式产品外壳 —— 聊天为主屏。
 *
 * 这一版做的是「版面重构 + 设计系统」，配对走 pairing-v1，
 * turn 走 ADR 0008 的 bearer，MoonBit (`cmd/desktop_turn`) → Host `llm_chat` (ADR 0005)；
 * 状态与真流程留在这个文件里，画的东西全在 ui/ 包，
 * 于是 UI 第一次可以在 JVM 上被真渲染、真断言（见 UiDesignSystemTest）。
 * 后来补的只有三类：回执呈现层交给 HostReply（见 §8.23），对话历史落到本机 filesDir
 * 并且能在菜单里清掉（见 ChatHistoryStore 与 §8.27），没发出去的半稿走同一份盘（§8.28）；
 * 而「发出去之后正在等回信」这件事本身不再属于某一屏，交给 TurnCoordinator（§8.29）——
 * 协议、store 形状与 /v1/turn 的 JSON 都没动。
 */
class MainActivity : ComponentActivity() {
  private val permissionLauncher =
    registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { /* Host only */ }

  /** 聊天历史的本机落盘（filesDir 下一个有界 JSON，见 ChatHistoryStore）。 */
  private val chatStore by lazy { ChatHistoryStore(this) }

  /** onCreate 一次性读回来的历史；不放进 Composable 里现读文件。 */
  private var startupLines: List<ChatLine> = emptyList()

  /**
   * 系统相机扫到 `bitbot://pair` 时会通过 VIEW intent 打开 App。
   * 这里只存一段待处理的原文，由配对面板消费；不在 Activity 里解析/联网，
   * 以免「打开 App 就自动做一次网络请求」这种看不见的副作用。
   */
  private val pendingPairLink = mutableStateOf<String?>(null)

  /**
   * 请求把一级页切到聊天。
   *
   * 工作区是首屏，但通知、深链 `bitbot://chat` 和测试都需要一条**不改首屏默认值**的
   * 直达聊天入口。计数器而不是布尔：连点两次也要能重新触发同一次切换。
   */
  private val chatOpenRequest = mutableStateOf(0)

  /** 切到聊天页；线程不限，Compose 会在下一帧消费。 */
  fun openChat() {
    chatOpenRequest.value += 1
  }

  /**
   * 没发出去的那半稿：真机旋转是**新建实例**，所以它必须走盘（chat-draft.txt），
   * 不能只挂在实例字段上 —— 挂字段在 Robolectric 的 recreate() 下也会「过」，那是假绿。
   */
  private var draftNow = ""

  /* 2026-11-29：手机端不再内置「能力 / 100 条桌面快捷指令」清单。
     那是开发期的调试面板，不是日常入口；普通用户只需要对话、指挥、设备设置。
     Host 能力仍在桌面大脑和连接应用里，手机不为它维护第二套词表。 */

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // 系统相机扫 bitbot://pair 直接拉起 App：先把原文存起来，配对面板会消费。
    // `bitbot://chat` 不是配对链接：只切到聊天页，不弹配对面板。
    val launchLink = intent?.dataString?.takeIf { it.startsWith("bitbot://") }
    if (launchLink == CHAT_DEEP_LINK) openChat() else pendingPairLink.value = launchLink
    TurnBridge.bind(this)
    // 回合本身活在进程级的那一层（转屏取消 composition 不该取消已经在路上的这一回合）。
    TurnCoordinator.bind(this)
    // 转屏 / 进程被杀重开之前打过的那句话得回到屏幕上。读不出就是没有历史，
    // 不抛也不猜（ChatHistoryStore 的失败语义）。
    startupLines = runCatching { chatStore.load() }.getOrDefault(emptyList())
    // 没发出去的那半稿同理从盘上读回来（不是从实例字段）。
    draftNow = runCatching { chatStore.loadDraft() }.getOrDefault("")
    // R-A3-6c：连接统计从盘上读回来。读不出就当 0（不抛、不猜）——
    // 「这次安装以来一共试过几次」要比「本次打开 app 试过几次」有用得多。
    runCatching { ConnectionStats.load() }
    // A1-4: SSE 文案的语言取系统配置。上一版 EventStreamMessages.currentLocale
    // 是个从没被赋值过的 var，于是繁体/英文分支全是死代码，非简体用户读到简体字。
    run {
      val cfg = resources.configuration.locales[0]
      EventStreamMessages.currentLocale =
        EventStreamMessages.localeFrom(cfg.language, cfg.country, cfg.script)
    }
    // 交出去之前不许丢：每次离开前台存一次（旋转、切后台、被系统回收前都会走到这里）。
    // 不在每次按键时写盘 —— 那是在主线程上按字符次数放大 IO。
    lifecycle.addObserver(
      LifecycleEventObserver { _, event ->
        if (event == Lifecycle.Event.ON_PAUSE) chatStore.saveDraft(draftNow)
        // A1-4: 真的看不见时（ON_STOP）才关长连接；ON_PAUSE 太早 —— 权限弹窗、
        // 分屏、下拉通知栏都会走 PAUSE，那种时候把进度关掉等于自己把功能弄没。
        // 回合结束时 finally 也会关，这里管的是「用户中途切走、这一轮还在路上」。
        if (event == Lifecycle.Event.ON_STOP) TurnCoordinator.stopEventStreamSubscription()
        // 回来时若这一轮还没结束，从上次游标接着订：不接着做用户会以为卡住了，
        // 从头再订则会把看过的帧重播一遍。
        if (event == Lifecycle.Event.ON_START) TurnCoordinator.resumeEventStreamSubscription()
        // A3-17：每次回到前台重新探一次活 —— 「已配对」是历史，用户要看的是现在。
        // 只加一个计数器，真正的探活在组合里跑（那里才有 IO 调度器可用）。
        if (event == Lifecycle.Event.ON_START) {
          linkEpoch++
          resumeEpoch++
        }
      }
    )
    setContent { BitBotTheme { HomeShell() } }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    val link = intent.dataString?.takeIf { it.startsWith("bitbot://") } ?: return
    if (link == CHAT_DEEP_LINK) openChat() else pendingPairLink.value = link
  }

  private companion object {
    const val CHAT_DEEP_LINK = "bitbot://chat"
  }

  /** 配对状态：只在真的保存/配对成功后刷新，不在 Composable 里现读全局。 */
  private fun pairedNow(): Boolean = TurnBridge.hostUrl() != null && TurnBridge.turnToken() != null

  /** 手机上的审批客户端:地址取配对里的那台机器,身份取本机的设备密钥。 */
  private fun approvalClientNow(): ApprovalClient? {
    val host = TurnBridge.hostUrl() ?: return null
    // loadOrCreate 在坏文件上会返回 null（不覆盖、不假装 healed）—— 那时手机上不建审批客户端。
    if (DeviceIdentity.loadOrCreate(this)?.deviceId.isNullOrEmpty()) return null
    return ApprovalClient(this, host)
  }

  /**
   * 手机上的**指挥**客户端（P1 批 5）：插话 / 改向 / 刹停 / 换人 + 看任务清单。
   *
   * 与审批客户端同一套前提：地址取配对里的那台机器，身份取本机的设备密钥 ——
   * 这四条路由**只认设备签名**，没有身份就发不出去（那时如实说"还没配对"）。
   */
  private fun taskCommandClientNow(): TaskCommandClient? {
    val host = TurnBridge.hostUrl() ?: return null
    if (DeviceIdentity.loadOrCreate(this)?.deviceId.isNullOrEmpty()) return null
    return TaskCommandClient(this, host)
  }

  /**
   * A3-17：每次回到前台 +1，组合里据此重新探活。
   *
   * 为什么不做定时轮询：手机上的「在线」只在对用户可见时才有意义，
   * 后台每 30 秒打一次桌面纯属耗电。用户切回来那一刻探一次，既准又省。
   */
  private var linkEpoch by mutableStateOf(0)
  /** 每次回到前台 +1：工作区与已打开会话据此重读，切回来不会看到过期数字。 */
  private var resumeEpoch by mutableStateOf(0)

  /** 状态点旁边那串字：只显示主机部分，端口在凭证里看。 */
  private fun hostLabelNow(): String? =
    TurnBridge.hostUrl()?.let { url ->
      Regex("https?://([^/]+)").find(url)?.groupValues?.get(1) ?: url
    }

  @Composable
  private fun HomeShell() {
    var input by remember { mutableStateOf(draftNow) }
    // 上一次留下的对话要回到这一屏：remember 只活过一次组合，转屏就没了，
    // 所以初始值来自 onCreate 读回来的文件（见 ChatHistoryStore）。
    val lines = remember { mutableStateListOf<ChatLine>().also { it.addAll(startupLines) } }
    // 「正在等回信」与「这句真的发到哪儿了」都存在进程级那一层：转屏取消了这一屏，
    // 不该把这两件事一起取消（旧代码里它们是 remember 的，recreate 之后回不来）。
    val busy = TurnCoordinator.busy
    val delivery = TurnCoordinator.delivery
    // A1-4: 实时进度行与回退提示（从 TurnCoordinator 读取）
    val progressLines = TurnCoordinator.progressLines
    val fallbackMessage = TurnCoordinator.fallbackMessage
    var paired by remember { mutableStateOf(pairedNow()) }
    var hostLabel by remember { mutableStateOf(hostLabelNow()) }
    var showMenu by remember { mutableStateOf(false) }
    // 手机上也能**批**(B-6):之前手机只能看审批卡,点不动。
    var showApprovals by remember { mutableStateOf(false) }
    // 手机上也能**指挥**(P1 批 5):插话 / 改向 / 刹停 / 换人。
    var showTaskCommand by remember { mutableStateOf(false) }
    var taskCommandFocus by rememberSaveable { mutableStateOf<String?>(null) }
    var showCredentials by remember { mutableStateOf(false) }
    var showPairing by remember { mutableStateOf(false) }
    // 一级页：对话 / 工作区 / 任务 / 我的。默认落在工作区 —— 先看见桌面有什么，
    // 再决定和谁说；不再一打开就是一个没有上下文的空聊天框。
    // 第一屏永远是工作区：没配对时这里就是「先连上你的桌面」，
    // 配对后同一位置立刻变成 37 个 Bot —— 不再先给一个没有上下文的空聊天框。
    var tab by rememberSaveable { mutableStateOf(AppTab.Workspace) }
    // 外部请求（深链 / 通知 / 测试夹具）切聊天：只改这一次，不动首屏默认值。
    val chatRequest = chatOpenRequest.value
    LaunchedEffect(chatRequest) {
      if (chatRequest > 0) tab = AppTab.Chat
    }
    var workspaceEpoch by remember { mutableStateOf(0) }
    var workspaceSnapshot by remember { mutableStateOf<WorkspaceClient.Snapshot?>(null) }
    var workspaceLoading by remember { mutableStateOf(pairedNow()) }
    var workspaceError by remember { mutableStateOf<String?>(null) }
    var activeBotId by rememberSaveable { mutableStateOf<String?>(null) }
    var activeBotName by rememberSaveable { mutableStateOf<String?>(null) }
    var activeSessionId by rememberSaveable { mutableStateOf<String?>(null) }
    var roomSheet by remember { mutableStateOf<WorkspaceClient.Room?>(null) }
    // 选中桌面 Bot 后，聊天屏显示的是那条桌面会话的正文，而不是手机本地
    // 那份 `mobile-android` 历史。新回合仍落回桌面同一条 session。
    val desktopLines = remember { mutableStateListOf<ChatLine>() }
    var usingDesktopSession by rememberSaveable { mutableStateOf(false) }
    var desktopLoading by remember { mutableStateOf(false) }
    var sessionEpoch by remember { mutableIntStateOf(0) }
    val workspaceScope = rememberCoroutineScope()

    // 工作区快照是「工作区 / 任务」共用的同一份；不在两个页面各拉一次，
    // 否则切页时数字会短暂对不上。
    val resumeTick = this@MainActivity.resumeEpoch
    LaunchedEffect(workspaceEpoch, paired, resumeTick) {
      if (!paired) {
        workspaceSnapshot = null
        workspaceError = null
        workspaceLoading = false
        return@LaunchedEffect
      }
      workspaceLoading = true
      workspaceError = null
      val got = withContext(Dispatchers.IO) {
        WorkspaceClient.load(TurnBridge.hostUrl(), this@MainActivity)
      }
      // load 内部用 runCatching，会把协程取消也包成 Result.failure；
      // 这里必须再看一眼自己是否已被新 key 取消，否则旧请求会把错误横幅
      // 盖到新一次加载上。
      currentCoroutineContext().ensureActive()
      got.onSuccess { workspaceSnapshot = it }
        .onFailure { workspaceError = it.message ?: "读不到桌面工作区" }
      workspaceLoading = false
    }

    LaunchedEffect(resumeTick) {
      if (paired && usingDesktopSession && !activeSessionId.isNullOrBlank()) sessionEpoch++
    }

    fun refreshWorkspace() {
      workspaceEpoch++
    }

    fun openBot(bot: WorkspaceClient.Bot) {
      activeBotId = bot.id
      activeBotName = bot.name
      usingDesktopSession = true
      desktopLines.clear()
      tab = AppTab.Chat
      sessionEpoch++
      if (bot.sessionId.isBlank()) {
        // 桌面上还没有这个 Bot 的 DM：先让桌面真的建一条。建好后 activeSessionId
        // 变化会触发下面的加载；失败时只落一条可读错误，不切回去伪造一个本地会话。
        activeSessionId = null
        desktopLoading = true
        workspaceScope.launch {
          val made = withContext(Dispatchers.IO) {
            WorkspaceClient.createSession(TurnBridge.hostUrl(), bot.id, this@MainActivity)
          }
          // 建会话期间用户可能又点了另一个 Bot：只有当前选中的还是它才落回，
          // 否则 A 的返回会把 B 的会话强行换掉。
          if (activeBotId == bot.id && usingDesktopSession) {
            made.onSuccess { id ->
              activeSessionId = id
              sessionEpoch++
            }.onFailure { e ->
              desktopLines.add(
                ChatLine("assistant", "没能在这台桌面上建「${bot.name}」的 DM：${e.message}"),
              )
              desktopLoading = false
            }
          }
        }
        return
      }
      activeSessionId = bot.sessionId
      desktopLoading = true
    }

    // 选中的桌面会话：读正文、失败如实说。key 里放 sessionEpoch，
    // 让「同一个 Bot 再点一次 / 从后台回来 / 从别的页签切回对话」都能重读，
    // 而普通重组不会重复打请求。切 Bot 时旧协程会被取消，不会把 A 的正文
    // 追加到 B 的会话里。
    LaunchedEffect(activeSessionId, usingDesktopSession, sessionEpoch) {
      if (!usingDesktopSession || activeSessionId.isNullOrBlank()) return@LaunchedEffect
      val sid = activeSessionId.orEmpty()
      val name = activeBotName.orEmpty()
      desktopLoading = true
      desktopLines.clear()
      val got = withContext(Dispatchers.IO) {
        WorkspaceClient.loadSession(TurnBridge.hostUrl(), sid, this@MainActivity)
      }
      // 切 Bot 时旧 effect 会被取消；runCatching 会把取消包成 failure，
      // 若不在这里停住，A 的「读不到」会追加到 B 的正文里。
      currentCoroutineContext().ensureActive()
      got.onSuccess { session ->
        desktopLines.addAll(
          session.messages
            .filter { it.role == "user" || it.role == "assistant" }
            .map { ChatLine(it.role, it.text, at = it.at) },
        )
      }.onFailure { e ->
        desktopLines.add(
          ChatLine("assistant", "读不到「${name.ifBlank { sid }}」的桌面会话：${e.message}"),
        )
      }
      desktopLoading = false
    }

    var hostDraft by remember { mutableStateOf(TurnBridge.hostUrl().orEmpty()) }
    var tokenDraft by remember { mutableStateOf(TurnBridge.turnToken().orEmpty()) }
    // 系统相机扫码 / 深链进来：直接把配对面板提到前面，由面板消费那段原文。
    val pendingPair = pendingPairLink.value
    LaunchedEffect(pendingPair) {
      if (!pendingPair.isNullOrBlank()) showPairing = true
    }

    fun refreshPairing() {
      paired = pairedNow()
      hostLabel = hostLabelNow()
    }

    /**
     * 屏幕上的对话是文件的一个视图：回合每落一批（revision 变了）就重读一次，
     * 而不是由某一屏自己攒一份 —— 攒的那份会随 composition 死掉，而落盘的那份不会。
     * 读放在 IO 线程，不在组合里现读文件。
     */
    val revision = TurnCoordinator.revision
    LaunchedEffect(revision) {
      val snapshot =
        withContext(Dispatchers.IO) { runCatching { chatStore.load() }.getOrDefault(emptyList()) }
      lines.clear()
      lines.addAll(snapshot)
    }

    /**
     * 桌面中途要问的权限：转屏的时候人不一定在屏幕上，旧代码那一句 launch 会连着
     * composition 一起被取消，等于静默吞掉这次请求。攒到进程级那一层，新组合起来再问。
     */
    val permissionGeneration = TurnCoordinator.permissionGeneration
    LaunchedEffect(permissionGeneration) {
      val need = TurnCoordinator.takePendingPermissions()
      if (need.isNotEmpty()) permissionLauncher.launch(need.toTypedArray())
    }

    /**
     * A3-17：探活。
     *
     * 三个触发点，都是「结论可能已经变了」的时刻：
     *  ① 回到前台（`linkEpoch`）—— 换了 Wi-Fi、关了 VPN、桌面被关掉，都在这个时刻生效；
     *  ② 配对状态变化 —— 刚配对完必须立刻验证一次，否则用户看到的是未经验证的「已配对」；
     *  ③ 回合结束（`revision`）—— 一次真实往返比任何探针都可靠，成功/401 都已记进 LinkStatus。
     *
     * `linkVersion` **不是**这个 LaunchedEffect 的 key —— 它是探完之后用来触发重组的。
     * 把自己当 key 会变成「探活 → 重组 → 再探活」的死循环，而且每次循环都发一次网络请求。
     */
    var linkVersion by remember { mutableStateOf(0) }
    LaunchedEffect(linkEpoch, paired, revision) {
      if (paired) {
        withContext(Dispatchers.IO) { runCatching { LinkProbe.probe(TurnBridge.hostUrl()) } }
      } else {
        LinkStatus.reset()
      }
      linkVersion++
    }
    val linkLabel = remember(linkVersion, paired) { LinkStatus.label(paired) }
    val dotTone = remember(linkVersion, paired) { LinkStatus.tone(paired) }
    // R-A3-6c：统计行只在凭证面板里出现。statsVersion 是「清零」后重读的那根线 ——
    // 不加它，按了清零屏幕上的数字还是旧的（统计藏在 object 里，Compose 看不见）。
    var statsVersion by remember { mutableStateOf(0) }
    val statsLine = remember(statsVersion) { ConnectionStats.describe() }

    /** 「清空对话」：屏幕与盘一起清，只清一个的话转个身旧话又回来了。 */
    fun clearChat() {
      TurnCoordinator.clearAll()
      // 选中的是桌面会话时，屏幕上的正文来自 desktopLines；只清本地文件
      // 不会让当前这屏有任何变化，用户会以为按钮坏了。
      if (usingDesktopSession) desktopLines.clear()
    }

    fun openCredentials() {
      hostDraft = TurnBridge.hostUrl().orEmpty()
      tokenDraft = TurnBridge.turnToken().orEmpty()
      showMenu = false
      showCredentials = true
    }

    fun runProductTurn(text: String) {
      val trimmed = text.trim()
      if (trimmed.isEmpty()) return
      // 桌面会话还没建好（或建失败）时，绝不把这句话落到 mobile-android：
      // 那会变成「手机发出去了，桌面另一条会话说没收到」。
      if (usingDesktopSession && activeSessionId.isNullOrBlank()) return
      input = ""
      // 交出去了就不再是草稿：立刻清盘（等 ON_PAUSE 再清的话，中途被系统回收会把
      // 已发送的这句又摆回输入框，用户会再按一次发送）。
      draftNow = ""
      chatStore.saveDraft("")
      // 回合交出去之后就不再属于这一屏了：谁在不在屏幕上，都不该决定这封回信回不回得来。
      // 但要记住「这句是发给哪条桌面会话的」——用户中途切到另一个 Bot 时，
      // 后一个 Bot 的界面绝不能收前一个 Bot 的回信。
      val turnSessionId = activeSessionId
      val turnUsesDesktop = usingDesktopSession
      val stillOnTurnSession = { turnUsesDesktop && usingDesktopSession && activeSessionId == turnSessionId }
      if (stillOnTurnSession()) desktopLines.add(ChatLine("user", trimmed, at = Instant.now().toString()))
      TurnCoordinator.submitTurn(
        machineKind = "android",
        text = trimmed,
        sessionId = turnSessionId,
        botId = activeBotId,
      ) { body ->
        val cards = DevicePermissionHost.cardsFromTurnJson(this@MainActivity, body)
        TurnCoordinator.askPermissions(cards.mapNotNull { it.androidPermission }.distinct())
        TurnCoordinator.recordDelivery(SendToUserSurface.extract(body))
        // 内核回的是给机器看的事实（围栏 JSON、绝对路径、变量名）。手机上默认读人话，
        // 原文留一处展开 —— 呈现层做翻译，不改 /v1/turn 的形状。
        val shown = HostReply.display(body)
        val assistant =
          if (shown.text.isNotBlank()) shown.text
          else "! " + (
            TurnBridge.failureText(body)
              ?: "桌面大脑没有返回可见回复（HTTP 正常，但 assistant 文本为空）"
          )
        if (stillOnTurnSession()) {
          desktopLines.add(ChatLine("assistant", assistant, shown.raw, Instant.now().toString()))
        } else {
          TurnCoordinator.appendLine(ChatLine("assistant", assistant, shown.raw))
        }
      }
    }

    // 旧版这条带的条件多一个 attachments.isEmpty 的边角：有实体文件却没标签时整排证据就没了。
    // 这里保持「有证据就必须看得见」，没标签时退回显示文件路径本身。
    val deliveryLabels =
      if (delivery.labels.isNotEmpty()) delivery.labels
      else delivery.attachments.map { it.path }

    Column(Modifier.fillMaxSize()) {
      Box(Modifier.weight(1f)) {
        when (tab) {
          AppTab.Chat -> HomeScreen(
            lines = if (usingDesktopSession) desktopLines.toList() else lines.toList(),
            busy = busy || desktopLoading,
            input = input,
            onInputChange = {
              input = it
              draftNow = it
            },
            onSend = { runProductTurn(input) },
            onSendSuggestion = { runProductTurn(it) },
            deliveryLabels = deliveryLabels,
            paired = paired,
            hostLabel = hostLabel,
            onOpenPairing = { showMenu = false; showPairing = true },
            onOpenCredentials = { openCredentials() },
            onOpenMenu = { showMenu = true },
            onOpenWorkspace = { tab = AppTab.Workspace },
            workspaceLabel = activeBotName,
            onBackToWorkspace = { tab = AppTab.Workspace },
            progressLines = progressLines,
            fallbackMessage = fallbackMessage,
            transportLabel = TransportStatus.labelOrNull(EventStreamMessages.currentLocale),
            linkLabel = linkLabel,
            dotTone = dotTone,
            loadingHistory = desktopLoading,
            sendEnabled = !usingDesktopSession || activeSessionId != null,
          )

          AppTab.Workspace -> WorkspaceScreen(
            snapshot = workspaceSnapshot,
            loading = workspaceLoading,
            error = workspaceError,
            paired = paired,
            onRetry = { refreshWorkspace() },
            onOpenPairing = { showPairing = true },
            onPickBot = { openBot(it) },
            onPickRoom = { roomSheet = it },
          )

          AppTab.Tasks -> TasksScreen(
            snapshot = workspaceSnapshot,
            loading = workspaceLoading,
            error = workspaceError,
            onRetry = { refreshWorkspace() },
            onOpenTaskCommand = { taskSig ->
              taskCommandFocus = taskSig
              showTaskCommand = true
            },
            onOpenApprovals = { showApprovals = true },
          )

          AppTab.Profile -> ProfileScreen(
            paired = paired,
            hostLabel = hostLabel,
            linkLabel = linkLabel,
            transportLabel = TransportStatus.labelOrNull(EventStreamMessages.currentLocale),
            onOpenPairing = { showPairing = true },
            onOpenCredentials = { openCredentials() },
            onOpenApprovals = { showApprovals = true },
            onClearChat = { clearChat() },
            onRetryConnection = {
              linkEpoch++
              refreshWorkspace()
            },
          )
        }
      }
      AppBottomBar(
        selected = tab,
        taskBadge = workspaceSnapshot?.tasks?.count { stateLabel(it.state) == "等你拍板" } ?: 0,
        onSelect = { next ->
          /* 底栏「对话」同时代表会话列表和聊天：如果桌面上有选中的 Bot，
             从别的页切回来就回到那条对话，而不是把人扔回列表再点一次。
             想回列表时，聊天顶栏的返回键或系统返回键会带到列表页。 */
          if (next == AppTab.Workspace) {
            tab = if (activeBotId != null && usingDesktopSession) AppTab.Chat else AppTab.Workspace
            if (tab == AppTab.Chat) sessionEpoch++
            refreshWorkspace()
          } else {
            tab = next
            if (next == AppTab.Tasks) refreshWorkspace()
          }
        },
      )
    }

    BackHandler(
      enabled = tab != AppTab.Workspace &&
        !showMenu && !showPairing && !showCredentials &&
        !showApprovals && !showTaskCommand && roomSheet == null,
    ) {
      tab = AppTab.Workspace
    }

    if (showMenu) {
      MenuSheet(
        paired = paired,
        hostLabel = hostLabel,
        onCredentials = { openCredentials() },
        onApprovals = { showMenu = false; showApprovals = true },
        onPairing = { showMenu = false; showPairing = true },
        onClearChat = { showMenu = false; clearChat() },
        onWorkspace = { showMenu = false; tab = AppTab.Workspace },
        onTaskCommand = { showMenu = false; tab = AppTab.Tasks; showTaskCommand = true },
        onDismiss = { showMenu = false },
      )
    }

    if (showCredentials) {
      CredentialsSheet(
        hostDraft = hostDraft,
        onHostChange = { hostDraft = it },
        tokenDraft = tokenDraft,
        onTokenChange = { tokenDraft = it },
        endpointPreview = TurnBridge.turnEndpoint(hostDraft),
        // 归一后的结果当场显示出来：用户敲「192.168.1.10:18765」也要看得见真正会打的端点。
        // 只缺一栏时要说清缺的是哪一栏 —— 「填了地址忘填令牌」和「没配对」是两个不同动作。
        missingHint =
          TurnBridge.pairingMissingHint(
            hostSet = hostDraft.isNotBlank(),
            tokenSet = tokenDraft.isNotBlank(),
          ),
        onSave = {
          TurnBridge.setHostUrl(hostDraft)
          TurnBridge.setTurnToken(tokenDraft)
          hostDraft = TurnBridge.hostUrl().orEmpty()
          refreshPairing()
          showCredentials = false
        },
        onOpenPairing = { showCredentials = false; showPairing = true },
        // R-A3-6c：真实样本数摆出来。分母为 0 时它自己说「还没有连接样本」，
        // 不会假装 100%（只记成功的那种统计是自我安慰，不是统计）。
        statsLine = statsLine,
        onResetStats = {
          ConnectionStats.reset()
          statsVersion++
        },
        onDismiss = { showCredentials = false },
      )
    }

    if (showApprovals) {
      ApprovalSheet(
        client = approvalClientNow(),
        onDismiss = { showApprovals = false },
      )
    }

    if (showTaskCommand) {
      TaskCommandSheet(
        client = taskCommandClientNow(),
        // 回合结束(turn_ended)时 +1 ⇒ 这一屏据此刷新一次任务清单。
        epoch = TurnCoordinator.taskEpoch,
        focusTaskSig = taskCommandFocus,
        onDismiss = { showTaskCommand = false; taskCommandFocus = null },
      )
    }

    if (showPairing) {
      PairingController(
        onPaired = {
          showPairing = false
          refreshPairing()
          // 刚配对完，直接落在工作区：不让人面对空聊天框猜「是不是没共享」。
          tab = AppTab.Workspace
          workspaceEpoch++
        },
        onOpenCredentials = { openCredentials() },
        onDismiss = { showPairing = false },
        pendingScan = pendingPair,
        onScanConsumed = { pendingPairLink.value = null },
      )
    }

    roomSheet?.let { room ->
      RoomSheet(
        room = room,
        host = TurnBridge.hostUrl(),
        context = this@MainActivity,
        tasks = workspaceSnapshot?.tasks?.filter { it.roomId == room.id }.orEmpty(),
        onOpenTask = { taskSig ->
          roomSheet = null
          taskCommandFocus = taskSig
          tab = AppTab.Tasks
          showTaskCommand = true
        },
        onDismiss = { roomSheet = null },
      )
    }
  }

  /**
   * 配对流程的「真」那半边：扫描、选台、redeem 全在这里；
   * 长什么样交给 ui/Sheets.kt 的 PairingSheet（那边可以直接灌状态做单测）。
   */
  @Composable
  private fun PairingController(
    onPaired: () -> Unit,
    onOpenCredentials: () -> Unit,
    onDismiss: () -> Unit,
    pendingScan: String? = null,
    onScanConsumed: () -> Unit = {},
  ) {
    var scanState by remember { mutableStateOf<PairingScanState>(PairingScanState.Idle) }
    val found = remember { mutableStateListOf<DesktopPairing.DiscoveredDesktop>() }
    var selected by remember { mutableStateOf<DesktopPairing.DiscoveredDesktop?>(null) }
    var codeInput by remember { mutableStateOf("") }
    var redeemState by remember { mutableStateOf<PairingRedeemState>(PairingRedeemState.Idle) }
    var portInput by remember { mutableStateOf(TurnBridge.desktopPort().toString()) }
    // A3-18：跨网配对的输入与状态，和局域网那条路分开存 —— 两条路可以同时准备好，
    // 用户点哪个就走哪个，不必先把另一个清空。
    var bootstrapInput by remember { mutableStateOf("") }
    var bootstrapState by remember { mutableStateOf<PairingRedeemState>(PairingRedeemState.Idle) }
    var qrNotice by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    fun startScan() {
      scope.launch {
        scanState = PairingScanState.Scanning
        found.clear()
        selected = null
        codeInput = ""
        redeemState = PairingRedeemState.Idle

        // 修复前红（行为级，见 PairingDiscoveryTest / 报告 §8.16）：
        //   旧代码写死 localIp 为某个 192.168.x.x 的 placeholder，
        //   真机连 10.x 或别的网段时扫的是完全无关的段，用户永远看到「没找到 Desktop」。
        // 现在：从 ConnectivityManager 拿真本机 IPv4，拿不到就如实说，不猜默认值。
        // 兜异常是因为这一步会被框架打回（缺 ACCESS_NETWORK_STATE 时 ConnectivityService
        // 直接抛 SecurityException）—— 那样点「扫描」就是崩，用户连下面的手动填地址都够不着。
        val localIp = runCatching { getLocalWifiIp(this@MainActivity) }.getOrNull()
        if (localIp == null) {
          scanState =
            PairingScanState.Error(
              "读不到手机自己的局域网地址：确认手机连着 Wi-Fi（不是仅移动数据）。" +
                "也可以用下方「高级」手动填写桌面地址。"
            )
          return@launch
        }

        val result =
          withContext(Dispatchers.IO) {
            val userPort = portInput.toIntOrNull()
            val candidatePorts = buildList {
              if (userPort != null && userPort in 1..65535) add(userPort)
              if (!contains(18765)) add(18765)
            }
            if (userPort != null && userPort in 1..65535) {
              TurnBridge.setDesktopPort(userPort)
            }
            runCatching { DesktopPairing.scanForDesktops(localIp, ports = candidatePorts) }
          }

        result.fold(
          onSuccess = { desktops ->
            found.addAll(desktops)
            scanState = PairingScanState.Done(desktops.size)
          },
          onFailure = { error ->
            scanState = PairingScanState.Error(error.message ?: "扫描失败")
          }
        )
      }
    }

    fun redeem() {
      val desktop = selected ?: return
      if (!DesktopPairing.isValidPairingCode(codeInput)) {
        redeemState = PairingRedeemState.Error(DesktopPairing.RedeemFailure.BadRequest.userMessage)
        return
      }
      scope.launch {
        redeemState = PairingRedeemState.Redeeming
        val deviceName = android.os.Build.MODEL ?: "Android Device"
        val result =
          withContext(Dispatchers.IO) {
            DesktopPairing.completePairing(desktop, codeInput, deviceName)
          }
        result.fold(
          onSuccess = { ok ->
            val warning = ok.scopeWarning
            // A2-3：这台手机以后到底能不能以「设备」的身份发消息，只有桌面的回执知道。
            // 这句话不许咽在代码里 —— 配对成功但没登记上，下一步就是一路 401。
            val trust = ok.deviceTrustNotice
            val head = if (warning != null) "配对成功，但注意：$warning" else "配对成功！现在可以开始对话了"
            redeemState =
              PairingRedeemState.Success(
                if (trust != null) "$head\n$trust" else head,
                warning,
              )
            delay(1200)
            onPaired()
          },
          onFailure = { error ->
            redeemState =
              PairingRedeemState.Error(
                if (error is DesktopPairing.RedeemFailure) error.userMessage
                else error.message ?: "配对失败"
              )
          }
        )
      }
    }

    /**
     * A3-18：经中转配对。
     *
     * 与局域网那条路唯一的区别是「兑换怎么送过去」——一个走 TCP 直连，
     * 一个走 relay 隧道。成功之后落 prefs 的逻辑是同一个函数
     * （`DesktopPairing.persistPairing`），所以不存在「跨网配完了却没存中转参数」。
     */
    fun redeemViaRelay() {
      val parsed = RelayBootstrap.parse(bootstrapInput)
      if (parsed !is RelayBootstrap.Parsed.Ok) {
        bootstrapState =
          PairingRedeemState.Error(
            when (parsed) {
              is RelayBootstrap.Parsed.Incomplete -> "配对串还缺：" + parsed.missing.joinToString("、")
              RelayBootstrap.Parsed.NotBootstrap -> "这不像跨网配对串：要以 bitbot-relay://v1? 开头"
              else -> "先把桌面生成的跨网配对串粘进来"
            }
          )
        return
      }
      if (!DesktopPairing.isValidPairingCode(codeInput)) {
        bootstrapState = PairingRedeemState.Error(DesktopPairing.RedeemFailure.BadRequest.userMessage)
        return
      }
      scope.launch {
        bootstrapState = PairingRedeemState.Redeeming
        val deviceName = android.os.Build.MODEL ?: "Android Device"
        val result =
          withContext(Dispatchers.IO) {
            DesktopPairing.completePairingViaRelay(parsed.config, codeInput, deviceName)
          }
        result.fold(
          onSuccess = { ok ->
            val warning = ok.scopeWarning
            val trust = ok.deviceTrustNotice
            val head = if (warning != null) "跨网配对成功，但注意：$warning" else "跨网配对成功！现在不连 Wi-Fi 也能用"
            bootstrapState =
              PairingRedeemState.Success(if (trust != null) "$head\n$trust" else head, warning)
            delay(1200)
            onPaired()
          },
          onFailure = { error ->
            bootstrapState =
              PairingRedeemState.Error(
                if (error is DesktopPairing.RedeemFailure) error.userMessage
                else error.message ?: "跨网配对失败"
              )
          }
        )
      }
    }

    /**
     * 扫码回来的一条载荷。
     *
     * 三种走法对应三种真凭据：
     *  - App 码：地址 + 6 位码 → 走 `/v1/pair/redeem`，顺带登记这台手机的公钥；
     *  - 网页链接：只有共享 bearer，能说话但登记不了设备（桌面启用设备签名时会 401）；
     *  - 跨网串：填入既有输入框，有码就立刻兑换。
     *
     * 不在这里「猜」任何字段：解析失败就把 PairLink 的原话显示出来。
     */
    fun pairFromScan(text: String) {
      when (val payload = PairLink.parse(text)) {
        is PairLink.Code -> {
          qrNotice = "扫码成功，正在和 ${payload.baseUrl} 配对…"
          scope.launch {
            val deviceName = android.os.Build.MODEL ?: "Android Device"
            val result =
              withContext(Dispatchers.IO) {
                DesktopPairing.completePairingAtBase(payload.baseUrl, payload.code, deviceName)
              }
            result.fold(
              onSuccess = { ok ->
                val warning = ok.scopeWarning
                val trust = ok.deviceTrustNotice
                qrNotice =
                  if (warning != null) "扫码配对成功，但注意：$warning" else "扫码配对成功，已连上桌面"
                if (trust != null) qrNotice = (qrNotice ?: "") + "\n" + trust
                delay(900)
                onPaired()
              },
              onFailure = { error ->
                qrNotice =
                  if (error is DesktopPairing.RedeemFailure) error.userMessage
                  else "扫码配对失败：${error.message ?: "未知原因"}"
              },
            )
          }
        }

        is PairLink.Token -> {
          TurnBridge.setHostUrl(payload.baseUrl)
          TurnBridge.setTurnToken(payload.token)
          qrNotice = "已保存网页版地址和口令。要登记成设备，请再扫桌面 App 码。"
          onPaired()
        }

        is PairLink.Relay -> {
          bootstrapInput = payload.bootstrap
          codeInput = payload.code
          if (payload.code.isNotEmpty()) {
            qrNotice = "扫到跨网配对串，正在经中转配对…"
            redeemViaRelay()
          } else {
            qrNotice = "跨网配对串已填入，还差桌面上的 6 位码"
          }
        }

        is PairLink.Invalid -> qrNotice = payload.reason
      }
    }

    val qrLauncher =
      rememberLauncherForActivityResult(ScanContract()) { result ->
        val contents = result.contents
        if (contents.isNullOrBlank()) {
          if (qrNotice == null) qrNotice = "没扫到码"
        } else {
          pairFromScan(contents)
        }
      }

    // 从系统相机 / 深链进来的是同一段原文；只消费一次，消费完清掉，
    // 否则用户每次打开配对面板都会重放同一次兑换（配对码是一次性的，第二次必红）。
    LaunchedEffect(pendingScan) {
      if (!pendingScan.isNullOrBlank()) {
        pairFromScan(pendingScan)
        onScanConsumed()
      }
    }

    PairingSheet(
      scanState = scanState,
      discovered = found.map { PairingDesktop(it.name, it.ip, it.port, it.codeActive) },
      selected = selected?.let { PairingDesktop(it.name, it.ip, it.port, it.codeActive) },
      onSelect = { d ->
        selected = found.firstOrNull { it.name == d.name && it.ip == d.ip && it.port == d.port }
        codeInput = ""
        redeemState = PairingRedeemState.Idle
      },
      codeInput = codeInput,
      onCodeChange = { codeInput = it },
      portInput = portInput,
      onPortChange = { portInput = it },
      redeemState = redeemState,
      onScan = { startScan() },
      onScanQr = {
        qrNotice = null
        qrLauncher.launch(
          ScanOptions()
            .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setPrompt("扫 Bit Bot 桌面二维码")
            .setBeepEnabled(false)
            .setOrientationLocked(false),
        )
      },
      qrNotice = qrNotice,
      onRedeem = { redeem() },
      onOpenCredentials = onOpenCredentials,
      onDismiss = onDismiss,
      bootstrapInput = bootstrapInput,
      onBootstrapChange = {
        bootstrapInput = it
        if (bootstrapState is PairingRedeemState.Error) bootstrapState = PairingRedeemState.Idle
      },
      bootstrapState = bootstrapState,
      onRedeemViaRelay = { redeemViaRelay() },
    )
  }
}

/**
 * 取手机自己的 site-local IPv4：Wi-Fi 优先，其次 ethernet/cellular 的 link addresses。
 * 拿不到返回 null —— 调用方不许猜一个默认地址。
 *
 * 修复前红 / 修复后绿见 MainActivity.PairingController 里的注释与 PairingDiscoveryTest。
 */
private fun getLocalWifiIp(context: Context): String? {
  val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    ?: return null

  val activeNetwork: Network = cm.activeNetwork ?: return null
  val capabilities = cm.getNetworkCapabilities(activeNetwork) ?: return null

  val isWifi = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
  val isEthernet = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
  val isCellular = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)

  if (!isWifi && !isEthernet && !isCellular) return null

  val linkProperties = cm.getLinkProperties(activeNetwork) ?: return null

  for (linkAddress in linkProperties.linkAddresses) {
    val addr = linkAddress.address
    if (addr is java.net.Inet4Address && addr.isSiteLocalAddress) {
      return addr.hostAddress
    }
  }

  for (linkAddress in linkProperties.linkAddresses) {
    val addr = linkAddress.address
    if (addr is java.net.Inet4Address && !addr.isLoopbackAddress) {
      return addr.hostAddress
    }
  }

  return null
}
