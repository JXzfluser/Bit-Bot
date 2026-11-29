package com.bitbot.host.ui

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.bitbot.host.WorkspaceClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 群聊面板。手机工作区里的 5 个群不再是死行：能读资料、成员和转录，也能交一句话
 * 给桌面同一套群编排。群回合是异步的（可能跑几分钟），所以发送只负责「已接下」，
 * 正文靠轮询 /v1/room 长出来；不用手机本地伪造一个最终汇报。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RoomSheet(
  room: WorkspaceClient.Room,
  host: String?,
  context: Context,
  /** 工作区已经读到的本群任务；不在这里再发一次任务请求。 */
  tasks: List<WorkspaceClient.Task> = emptyList(),
  onOpenTask: (String) -> Unit = {},
  onDismiss: () -> Unit,
) {
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  val scope = rememberCoroutineScope()
  var detail by remember { mutableStateOf<WorkspaceClient.RoomDetail?>(null) }
  var loading by remember { mutableStateOf(true) }
  var error by remember { mutableStateOf<String?>(null) }
  var input by remember { mutableStateOf("") }
  var sending by remember { mutableStateOf(false) }
  var notice by remember { mutableStateOf<String?>(null) }
  // 只做「已交出、等桌面写入」的乐观气泡，不伪造任何最终答复；
  // 转录里一旦出现同一句，就撤掉它，正文仍以 /v1/room 为准。
  var pendingText by remember { mutableStateOf<String?>(null) }
  var reloadTick by remember { mutableIntStateOf(0) }
  val listState = rememberLazyListState()

  suspend fun load(silent: Boolean = false) {
    if (!silent) {
      loading = true
      error = null
    }
    val got = withContext(Dispatchers.IO) {
      WorkspaceClient.loadRoom(host, room.id, context)
    }
    got.onSuccess {
      detail = it
      error = null
      if (pendingText != null && it.messages.any { m -> m.role == "user" && m.text == pendingText }) {
        pendingText = null
      }
    }.onFailure {
      if (!silent) error = it.message ?: "读不到群聊记录"
    }
    if (!silent) loading = false
  }

  LaunchedEffect(room.id, reloadTick) { load() }

  LaunchedEffect(detail?.messages?.size, tasks.size, pendingText) {
    val size = detail?.messages?.size ?: 0
    val pending = if (pendingText != null) 1 else 0
    if (size + pending > 0) {
      // LazyColumn 里本群任务卡占了最前面一项；直接按消息数滚会差一格。
      val offset = if (tasks.isNotEmpty()) 1 else 0
      listState.animateScrollToItem(offset + size + pending - 1)
    }
  }

  fun send() {
    val text = input.trim()
    if (text.isEmpty() || sending) return
    input = ""
    sending = true
    pendingText = text
    notice = "已交给群里，桌面正在编排…"
    scope.launch {
      val got = withContext(Dispatchers.IO) {
        WorkspaceClient.sendRoomMessage(host, room.id, text, context)
      }
      got.onFailure {
        sending = false
        pendingText = null
        notice = "没交出去：${it.message ?: "未知错误"}"
      }
      got.onSuccess {
        // 群编排是异步的：先短轮询看转录有没有长出新内容；出现汇总就停，
        // 没出现就交给用户点刷新，不无限打请求。
        var quietTicks = 0
        for (tick in 0 until 16) {
          delay(2500)
          val before = detail?.messages?.size ?: 0
          load(silent = true)
          val after = detail?.messages?.size ?: 0
          val lastKind = detail?.messages?.lastOrNull()?.kind.orEmpty()
          if (after > before) quietTicks = 0 else quietTicks++
          if (quietTicks >= 6 || lastKind == "final_report") break
        }
        sending = false
        notice = if (detail?.messages?.lastOrNull()?.kind == "final_report") {
          "群回合已给出汇总"
        } else {
          "已交给群里，仍在跑；可点右上角刷新看最新"
        }
      }
    }
  }

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = MaterialTheme.colorScheme.surface,
    contentColor = MaterialTheme.colorScheme.onSurface,
    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
  ) {
    Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).imePadding()) {
      SheetHeader(
        title = detail?.title ?: room.title,
        subtitle = detail?.let {
          "${it.members.size} 人 · ${tasks.size} 条群任务 · ${it.messages.size} 条记录"
        } ?: "${room.memberCount} 人 · 正在读群聊记录",
        onClose = onDismiss,
      )
      Row(
        Modifier.fillMaxWidth().padding(horizontal = BitBotSpace.lg),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          detail?.members?.joinToString("、") { it.name }.orEmpty()
            .ifBlank { room.memberNames.joinToString("、") },
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        IconButton(onClick = { reloadTick++ }, enabled = !loading) {
          Icon(Icons.Filled.Refresh, contentDescription = "刷新群聊")
        }
      }

      if (loading && detail == null) {
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
          CircularProgressIndicator()
        }
      } else if (error != null && detail == null) {
        Column(
          Modifier.fillMaxWidth().weight(1f).padding(BitBotSpace.lg),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.Center,
        ) {
          Text("读不到这个群", style = MaterialTheme.typography.titleMedium)
          Spacer(Modifier.height(BitBotSpace.sm))
          Text(error.orEmpty(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
          Spacer(Modifier.height(BitBotSpace.lg))
          PrimaryPillButton(text = "重试", onClick = { reloadTick++ }, fillWidth = false)
        }
      } else {
        LazyColumn(
          state = listState,
          modifier = Modifier.fillMaxWidth().weight(1f),
          contentPadding = PaddingValues(horizontal = BitBotSpace.lg, vertical = BitBotSpace.sm),
          verticalArrangement = Arrangement.spacedBy(BitBotSpace.md),
        ) {
          if (tasks.isNotEmpty()) {
            item { GroupTasksSection(tasks, onOpenTask) }
          }
          items(detail?.messages.orEmpty(), key = { it.id.ifBlank { it.at + it.text.take(16) } }) { message ->
            RoomMessageRow(message)
          }
          pendingText?.let { text ->
            item(key = "pending-$text") { RoomPendingRow(text) }
          }
        }
      }

      if (error != null && detail != null) {
        Text(
          error.orEmpty(),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
          modifier = Modifier.padding(horizontal = BitBotSpace.lg, vertical = BitBotSpace.xs),
        )
      }
      notice?.let {
        Text(
          it,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(horizontal = BitBotSpace.lg, vertical = BitBotSpace.xs),
        )
      }
      ComposerBar(
        value = input,
        onValueChange = { input = it },
        onSend = { send() },
        enabled = !sending && detail != null,
        hint = if (sending) "群里正在跑…" else "给「${detail?.title ?: room.title}」交一句话…",
      )
    }
  }
}

@Composable
private fun RoomPendingRow(text: String) {
  val scheme = MaterialTheme.colorScheme
  Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
    Column(horizontalAlignment = Alignment.End, modifier = Modifier.fillMaxWidth(0.86f)) {
      Text(
        "你 · 发送中…",
        style = MaterialTheme.typography.labelSmall,
        color = scheme.onSurfaceVariant,
      )
      Text(
        text,
        style = MaterialTheme.typography.bodyLarge,
        color = scheme.onPrimary,
        modifier =
          Modifier
            .padding(top = 2.dp)
            .clip(RoundedCornerShape(BitBotRadius.bubble))
            .background(scheme.primary.copy(alpha = 0.55f))
            .padding(horizontal = BitBotSpace.md, vertical = BitBotSpace.sm + 2.dp),
      )
    }
  }
}

@Composable
private fun GroupTasksSection(tasks: List<WorkspaceClient.Task>, onOpenTask: (String) -> Unit) {
  val scheme = MaterialTheme.colorScheme
  Column(Modifier.fillMaxWidth()) {
    Text("本群任务 · ${tasks.size}", style = MaterialTheme.typography.titleSmall)
    Spacer(Modifier.height(BitBotSpace.xs))
    tasks.take(4).forEach { task ->
      Row(
        Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(12.dp))
          .background(scheme.surfaceContainerLow)
          .clickable { onOpenTask(task.id) }
          .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          stateLabel(task.state),
          style = MaterialTheme.typography.labelMedium,
          color = if (taskPriority(task.state) == 0) scheme.error else scheme.onSurfaceVariant,
        )
        Spacer(Modifier.size(BitBotSpace.sm))
        Text(
          task.task.ifBlank { task.id },
          style = MaterialTheme.typography.bodyMedium,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        Text("›", style = MaterialTheme.typography.titleMedium, color = scheme.onSurfaceVariant)
      }
      Spacer(Modifier.height(4.dp))
    }
  }
}

@Composable
private fun RoomMessageRow(message: WorkspaceClient.RoomMessage) {
  val scheme = MaterialTheme.colorScheme
  when {
    message.role == "user" -> Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
      Column(horizontalAlignment = Alignment.End, modifier = Modifier.fillMaxWidth(0.86f)) {
        Text(
          "你 · ${roomMessageTime(message.at)}",
          style = MaterialTheme.typography.labelSmall,
          color = scheme.onSurfaceVariant,
        )
        Text(
          message.text,
          style = MaterialTheme.typography.bodyLarge,
          color = scheme.onPrimary,
          modifier =
            Modifier
              .padding(top = 2.dp)
              .clip(RoundedCornerShape(BitBotRadius.bubble))
              .background(scheme.primary)
              .padding(horizontal = BitBotSpace.md, vertical = BitBotSpace.sm + 2.dp),
        )
      }
    }

    message.kind == "final_report" -> Surface(
      color = scheme.primaryContainer,
      contentColor = scheme.onPrimaryContainer,
      shape = RoundedCornerShape(16.dp),
      modifier = Modifier.fillMaxWidth(),
    ) {
      Column(Modifier.padding(14.dp)) {
        Text("团队汇总 · ${roomMessageTime(message.at)}", style = MaterialTheme.typography.labelMedium)
        Spacer(Modifier.height(4.dp))
        Text(message.text, style = MaterialTheme.typography.bodyLarge)
      }
    }

    message.kind == "confirm_request" -> Surface(
      color = scheme.errorContainer,
      contentColor = scheme.onErrorContainer,
      shape = RoundedCornerShape(16.dp),
      modifier = Modifier.fillMaxWidth(),
    ) {
      Column(Modifier.padding(14.dp)) {
        Text("等你拍板 · ${roomMessageTime(message.at)}", style = MaterialTheme.typography.labelMedium)
        Spacer(Modifier.height(4.dp))
        Text(message.text, style = MaterialTheme.typography.bodyLarge)
      }
    }

    message.role == "assistant" -> Row(Modifier.fillMaxWidth().padding(end = BitBotSpace.xl)) {
      BotAvatar(message.author.ifBlank { "B" }, 32)
      Spacer(Modifier.size(BitBotSpace.sm))
      Column(Modifier.weight(1f)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
          Text(
            message.author.ifBlank { "Bot" },
            style = MaterialTheme.typography.labelMedium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Text(
            " · ${roomMessageTime(message.at)}",
            style = MaterialTheme.typography.labelSmall,
            color = scheme.onSurfaceVariant,
          )
        }
        Text(
          message.text,
          style = MaterialTheme.typography.bodyLarge,
          color = if (message.kind == "bot_reply_error") scheme.error else scheme.onSurface,
        )
      }
    }

    else -> Text(
      message.text,
      style = MaterialTheme.typography.bodySmall,
      color = scheme.onSurfaceVariant,
      modifier = Modifier.fillMaxWidth().padding(horizontal = BitBotSpace.xl),
    )
  }
}
