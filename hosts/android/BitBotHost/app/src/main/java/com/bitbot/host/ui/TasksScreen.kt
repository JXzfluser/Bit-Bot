package com.bitbot.host.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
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
 * 任务一级页：手机不再是「只能看聊天」，而是能看到桌面正在跑什么、
 * 哪一条停下来等人拍板。点任务卡不在这里重造编排，直接进桌面同一套
 * 指挥面板（插话 / 改向 / 刹停 / 换人）。
 */
@Composable
fun TasksScreen(
  snapshot: WorkspaceClient.Snapshot?,
  loading: Boolean,
  error: String?,
  modifier: Modifier = Modifier,
  onRetry: () -> Unit,
  onOpenTaskCommand: (String?) -> Unit,
  onOpenApprovals: () -> Unit,
) {
  var filter by remember { mutableStateOf("全部") }
  val tasks = remember(snapshot) {
    snapshot?.tasks.orEmpty().sortedWith(
      compareBy<WorkspaceClient.Task> { taskPriority(it.state) }.thenByDescending { it.updatedAt },
    )
  }
  val filtered = when (filter) {
    "等你拍板" -> tasks.filter { stateLabel(it.state) == "等你拍板" }
    "进行中" -> tasks.filter { stateLabel(it.state) == "进行中" }
    "已完成" -> tasks.filter { stateLabel(it.state) == "已完成" }
    else -> tasks
  }

  Column(modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface)) {
    ScreenTitle(
      title = "任务",
      subtitle = when {
        snapshot == null -> "正在读桌面任务"
        else -> "${tasks.size} 条任务 · 点一条进指挥台"
      },
      trailing = {
        Text(
          "指挥台",
          style = MaterialTheme.typography.labelLarge,
          color = MaterialTheme.colorScheme.primary,
          modifier = Modifier.clickable { onOpenTaskCommand(null) }.padding(12.dp),
        )
      },
    )

    if (loading && snapshot == null) {
      Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
        CircularProgressIndicator()
      }
      return@Column
    }
    if (snapshot == null) {
      Text(
        error ?: "读不到桌面任务",
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.padding(BitBotSpace.lg),
      )
      PrimaryPillButton(text = "重试", onClick = onRetry, fillWidth = false)
      return@Column
    }

    ApprovalBanner(onOpenApprovals)
    Row(
      Modifier
        .fillMaxWidth()
        .horizontalScroll(rememberScrollState())
        .padding(horizontal = BitBotSpace.lg, vertical = BitBotSpace.sm),
      horizontalArrangement = Arrangement.spacedBy(BitBotSpace.sm),
    ) {
      listOf("全部", "等你拍板", "进行中", "已完成").forEach { label ->
        FilterPill(label = label, selected = filter == label, onClick = { filter = label })
      }
    }

    if (filtered.isEmpty()) {
      Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text("这一类还没有任务", style = MaterialTheme.typography.titleMedium)
        Text(
          "桌面上的任务会实时出现在这里，不会用占位卡凑数。",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    } else {
      LazyColumn(
        Modifier.weight(1f),
        contentPadding = PaddingValues(horizontal = BitBotSpace.lg, vertical = BitBotSpace.xs),
        verticalArrangement = Arrangement.spacedBy(BitBotSpace.sm),
      ) {
        items(filtered, key = { it.id }) { task ->
          TaskCard(task, onClick = { onOpenTaskCommand(task.id) })
        }
      }
    }
  }
}

@Composable
private fun ApprovalBanner(onClick: () -> Unit) {
  Surface(
    color = MaterialTheme.colorScheme.surfaceVariant,
    shape = RoundedCornerShape(16.dp),
    modifier = Modifier.fillMaxWidth().padding(horizontal = BitBotSpace.lg).clickable(onClick = onClick),
  ) {
    Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
      Column(Modifier.weight(1f)) {
        Text("权限审批", style = MaterialTheme.typography.titleSmall)
        Text(
          "桌面中途要用的敏感操作会停在这里；没有待批时打开也不会造假状态",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      Text("打开", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
    }
  }
}

@Composable
private fun TaskCard(task: WorkspaceClient.Task, onClick: () -> Unit) {
  Surface(
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    shape = RoundedCornerShape(16.dp),
    modifier = Modifier.fillMaxWidth().clickable(onClick = onClick),
  ) {
    Row(Modifier.padding(14.dp), verticalAlignment = Alignment.Top) {
      StatusDot(task.state)
      Spacer(Modifier.size(BitBotSpace.sm))
      Column(Modifier.weight(1f)) {
        Text(
          task.task.ifBlank { task.id },
          style = MaterialTheme.typography.titleSmall,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.height(4.dp))
        Text(
          stateLabel(task.state),
          style = MaterialTheme.typography.labelMedium,
          color = if (stateLabel(task.state) == "等你拍板") MaterialTheme.colorScheme.error
          else MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (task.question.isNotBlank()) {
          Spacer(Modifier.height(4.dp))
          Text(
            task.question,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      Text("›", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
}

@Composable
private fun FilterPill(label: String, selected: Boolean, onClick: () -> Unit) {
  Surface(
    color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
    contentColor = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
    shape = RoundedCornerShape(999.dp),
    modifier = Modifier.clip(RoundedCornerShape(999.dp)).clickable(onClick = onClick),
  ) {
    Text(label, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp))
  }
}
