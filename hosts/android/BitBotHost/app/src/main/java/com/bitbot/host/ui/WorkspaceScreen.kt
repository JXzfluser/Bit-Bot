package com.bitbot.host.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.bitbot.host.WorkspaceClient

/**
 * 工作区一级页。不是弹层，不和聊天抢同一个入口。
 *
 * 顺序按主流协作 App：先告诉你「连着哪台桌面、上面有多少东西」，
 * 再给搜索，然后才是可点的 Bot / 群组 / 任务。手机屏幕小，
 * 所以每个 Bot 只保留「名字 + 身份 + 最近一句」，点进去才展开会话。
 */
@Composable
fun WorkspaceScreen(
  snapshot: WorkspaceClient.Snapshot?,
  loading: Boolean,
  error: String?,
  paired: Boolean,
  modifier: Modifier = Modifier,
  onRetry: () -> Unit,
  onOpenPairing: () -> Unit,
  onPickBot: (WorkspaceClient.Bot) -> Unit,
  onPickRoom: (WorkspaceClient.Room) -> Unit,
) {
  var query by remember { mutableStateOf("") }
  val q = query.trim()

  Column(modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface)) {
    ScreenTitle(
      title = "对话",
      subtitle = when {
        !paired -> "还没连接桌面"
        snapshot == null -> "正在读这台桌面"
        else -> "${snapshot.botCount} Bots · ${snapshot.roomCount} 群组"
      },
      trailing = {
        IconButton(onClick = onRetry, enabled = !loading) {
          if (loading) {
            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
          } else {
            Icon(Icons.Filled.Refresh, contentDescription = "刷新会话列表")
          }
        }
      },
    )

    if (!paired) {
      WorkspaceConnectState(onOpenPairing)
      return@Column
    }

    OutlinedTextField(
      value = query,
      onValueChange = { query = it },
      modifier = Modifier.fillMaxWidth().padding(horizontal = BitBotSpace.lg),
      singleLine = true,
      shape = RoundedCornerShape(14.dp),
      placeholder = { Text("搜索 Bot 或群组") },
      leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
      trailingIcon = {
        if (query.isNotBlank()) {
          IconButton(onClick = { query = "" }) {
            Icon(Icons.Filled.Close, contentDescription = "清除搜索")
          }
        }
      },
      colors = OutlinedTextFieldDefaults.colors(
        focusedContainerColor = MaterialTheme.colorScheme.surfaceVariant,
        unfocusedContainerColor = MaterialTheme.colorScheme.surfaceVariant,
        focusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
        unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
      ),
    )
    Spacer(Modifier.height(BitBotSpace.md))

    when {
      loading && snapshot == null -> Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
        CircularProgressIndicator()
      }
      error != null && snapshot == null -> WorkspaceErrorState(error, onRetry)
      snapshot != null -> Column(Modifier.weight(1f)) {
        if (error != null) WorkspaceErrorBanner(error, onRetry)
        WorkspaceList(
          snapshot = snapshot,
          query = q,
          onPickBot = onPickBot,
          onPickRoom = onPickRoom,
          modifier = Modifier.weight(1f),
        )
      }
      else -> EmptyRow("正在读桌面工作区…")
    }
  }
}

@Composable
private fun WorkspaceList(
  snapshot: WorkspaceClient.Snapshot,
  query: String,
  onPickBot: (WorkspaceClient.Bot) -> Unit,
  onPickRoom: (WorkspaceClient.Room) -> Unit,
  modifier: Modifier,
) {
  val bots = remember(snapshot, query) {
    if (query.isBlank()) snapshot.bots
    else snapshot.bots.filter {
      listOf(it.name, it.id, it.job, it.description, it.lastText)
        .any { f -> f.contains(query, ignoreCase = true) }
    }
  }
  val rooms = remember(snapshot, query) {
    if (query.isBlank()) snapshot.rooms
    else snapshot.rooms.filter {
      listOf(it.title, it.lastText, it.memberNames.joinToString(" ")).any { f ->
        f.contains(query, ignoreCase = true)
      }
    }
  }
  LazyColumn(
    modifier = modifier.fillMaxWidth(),
    contentPadding = PaddingValues(bottom = BitBotSpace.xxl),
    verticalArrangement = Arrangement.spacedBy(2.dp),
  ) {
    if (query.isBlank()) {
      item { DesktopSummaryCard(snapshot) }

      val pinned = bots.filter { it.pinned }
      if (pinned.isNotEmpty()) {
        item { SectionHeader("置顶", "已固定在桌面侧栏的 Bot") }
        items(pinned, key = { "pin-${it.id}" }) { BotRow(it) { onPickBot(it) } }
      }

      item { SectionHeader("全部 Bots", "点一个，切到它在桌面上的 DM") }
      if (bots.isEmpty()) {
        item { EmptyRow("桌面上还没有可显示的 Bot") }
      } else {
        items(bots, key = { "bot-${it.id}" }) { BotRow(it) { onPickBot(it) } }
      }

      if (rooms.isNotEmpty()) {
        item { SectionHeader("群组", "点一个看群资料和聊天记录") }
        items(rooms, key = { "room-${it.id}" }) { RoomRow(it) { onPickRoom(it) } }
      }

    } else {
      item {
        SectionHeader(
          "搜索结果",
          "Bot、群组、任务里匹配「${query.take(24)}」的内容",
        )
      }
      if (bots.isEmpty() && rooms.isEmpty()) {
        item { EmptyRow("没有找到「$query」，换个词或清除搜索") }
      } else {
        if (bots.isNotEmpty()) {
          items(bots, key = { "bot-${it.id}" }) { BotRow(it) { onPickBot(it) } }
        }
        if (rooms.isNotEmpty()) {
          item { SectionHeader("群组", "${rooms.size} 个匹配") }
          items(rooms, key = { "room-${it.id}" }) { RoomRow(it) { onPickRoom(it) } }
        }
      }
    }
  }
}

internal fun taskPriority(state: String): Int = when {
  state.contains("wait") || state.contains("pending") || state.contains("ask") -> 0
  state.contains("run") || state.contains("active") -> 1
  state.contains("done") || state.contains("complete") -> 3
  else -> 2
}

@Composable
private fun DesktopSummaryCard(s: WorkspaceClient.Snapshot) {
  Surface(
    color = MaterialTheme.colorScheme.primaryContainer,
    contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
    shape = RoundedCornerShape(20.dp),
    modifier = Modifier.fillMaxWidth().padding(horizontal = BitBotSpace.lg, vertical = BitBotSpace.sm),
  ) {
    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
      Column(Modifier.weight(1f)) {
        Text("桌面已共享", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(4.dp))
        Text(
          "${s.botCount} 个 Bot · ${s.roomCount} 个群组 · ${s.taskCount} 条任务 · ${s.sessionCount} 条会话",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.72f),
        )
      }
      Text(
        syncTimeLabel(s.generatedAt),
        style = MaterialTheme.typography.labelMedium,
      )
    }
  }
}

@Composable
private fun BotRow(bot: WorkspaceClient.Bot, onClick: () -> Unit) {
  Row(
    Modifier
      .fillMaxWidth()
      .clickable(onClick = onClick)
      .padding(horizontal = BitBotSpace.lg, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    BotAvatar(bot.name, 44)
    Spacer(Modifier.size(BitBotSpace.md))
    Column(Modifier.weight(1f)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
          bot.name,
          style = MaterialTheme.typography.titleSmall,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        if (bot.pinned) {
          Spacer(Modifier.size(BitBotSpace.xs))
          Text("置顶", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
        }
      }
      Text(
        bot.job.ifBlank { "桌面 Bot" },
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      if (bot.lastText.isNotBlank()) {
        Text(
          bot.lastText,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    Column(horizontalAlignment = Alignment.End) {
      Text(
        relativeTimeLabel(bot.lastAt).ifBlank {
          if (bot.sessionId.isBlank()) "新建" else "${bot.messageCount} 条"
        },
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Text("›", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
}

@Composable
private fun RoomRow(room: WorkspaceClient.Room, onClick: () -> Unit) {
  val memberLine = room.memberNames.take(4).joinToString("、") +
    if (room.memberNames.size > 4) " 等" else ""
  Row(
    Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = BitBotSpace.lg, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Box(
      Modifier.size(44.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant),
      contentAlignment = Alignment.Center,
    ) {
      Text("#", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
    }
    Spacer(Modifier.size(BitBotSpace.md))
    Column(Modifier.weight(1f)) {
      Text(room.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
      Text(
        "${room.memberCount} 人 · $memberLine",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      if (room.lastText.isNotBlank()) {
        Text(
          room.lastText,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    Column(horizontalAlignment = Alignment.End) {
      Text(
        relativeTimeLabel(room.lastAt.ifBlank { room.updatedAt }),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Text("›", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
}

@Composable
private fun SectionHeader(
  title: String,
  note: String,
) {
  Row(
    Modifier.fillMaxWidth().padding(start = BitBotSpace.lg, end = BitBotSpace.md, top = BitBotSpace.lg, bottom = BitBotSpace.xs),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Column(Modifier.weight(1f)) {
      Text(title, style = MaterialTheme.typography.titleMedium)
      Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
}

@Composable
private fun EmptyRow(text: String) {
  Text(
    text,
    style = MaterialTheme.typography.bodyMedium,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(horizontal = BitBotSpace.lg, vertical = BitBotSpace.lg),
  )
}

@Composable
private fun WorkspaceErrorBanner(error: String, onRetry: () -> Unit) {
  Surface(
    color = MaterialTheme.colorScheme.errorContainer,
    contentColor = MaterialTheme.colorScheme.onErrorContainer,
    shape = RoundedCornerShape(14.dp),
    modifier = Modifier.fillMaxWidth().padding(horizontal = BitBotSpace.lg, vertical = BitBotSpace.xs),
  ) {
    Row(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
      Text(
        "这次没刷新成功：$error",
        style = MaterialTheme.typography.bodySmall,
        modifier = Modifier.weight(1f),
      )
      Text(
        "重试",
        style = MaterialTheme.typography.labelMedium,
        modifier = Modifier.clickable(onClick = onRetry).padding(8.dp),
      )
    }
  }
}

@Composable
private fun WorkspaceConnectState(onOpenPairing: () -> Unit) {
  Column(
    Modifier.fillMaxSize().padding(BitBotSpace.xxxl),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.Center,
  ) {
    BitBotMark(size = 56.dp)
    Spacer(Modifier.height(BitBotSpace.lg))
    Text("先连上你的桌面", style = MaterialTheme.typography.headlineSmall)
    Spacer(Modifier.height(BitBotSpace.sm))
    Text(
      "手机只是一个入口，Bot、群组、任务都留在这台桌面上。",
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    Spacer(Modifier.height(BitBotSpace.xl))
    PrimaryPillButton(text = "扫码连接 Desktop", onClick = onOpenPairing, fillWidth = true)
  }
}

@Composable
private fun WorkspaceErrorState(error: String, onRetry: () -> Unit) {
  Column(
    Modifier.fillMaxSize().padding(BitBotSpace.xxxl),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.Center,
  ) {
    Text("读不到桌面工作区", style = MaterialTheme.typography.headlineSmall)
    Spacer(Modifier.height(BitBotSpace.sm))
    Text(error, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
    Spacer(Modifier.height(BitBotSpace.lg))
    PrimaryPillButton(text = "重试", onClick = onRetry, fillWidth = false)
  }
}

@Composable
fun BotAvatar(name: String, size: Int) {
  Box(
    Modifier.size(size.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      name.take(1).ifBlank { "B" },
      style = MaterialTheme.typography.titleMedium,
      color = MaterialTheme.colorScheme.onPrimaryContainer,
    )
  }
}

@Composable
fun StatusDot(state: String) {
  val color = when {
    state.contains("wait") || state.contains("pending") || state.contains("ask") -> MaterialTheme.colorScheme.error
    state.contains("run") || state.contains("active") -> MaterialTheme.colorScheme.primary
    state.contains("done") || state.contains("complete") -> MaterialTheme.colorScheme.onSurfaceVariant
    else -> MaterialTheme.colorScheme.outline
  }
  Box(Modifier.size(8.dp).clip(CircleShape).background(color))
}

fun stateLabel(state: String): String = when {
  state.isBlank() -> "任务"
  state.contains("wait") || state.contains("pending") || state.contains("ask") -> "等你拍板"
  state.contains("run") || state.contains("active") -> "进行中"
  state.contains("done") || state.contains("complete") -> "已完成"
  else -> state
}
