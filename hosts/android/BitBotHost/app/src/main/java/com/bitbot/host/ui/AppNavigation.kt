package com.bitbot.host.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.MailOutline
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

/**
 * 底部三个主入口，和桌面左栏「对话 / 指挥 / 应用」对齐到手机能放下的三格：
 *   对话  = 会话列表 + 当前聊天（同一格，不再拆成两页）
 *   指挥  = 任务与拍板
 *   我的  = 设备、配对、本机设置
 * 底栏只负责切页，不承担动作。
 */
enum class AppTab(val label: String) {
  Chat("对话"),
  Workspace("对话"),
  Tasks("指挥"),
  Profile("我的"),
}

@Composable
fun AppBottomBar(
  selected: AppTab,
  onSelect: (AppTab) -> Unit,
  taskBadge: Int = 0,
) {
  Column(Modifier.fillMaxWidth()) {
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    NavigationBar(
      containerColor = MaterialTheme.colorScheme.surface,
      tonalElevation = 0.dp,
    ) {
      /* 会话列表和聊天是同一格：列表里点一个 Bot 进对话，返回回到列表。
         底栏不再为「工作区」单开一格，也不再出现「对话 + 工作区」两个入口。 */
      NavigationBarItem(
        selected = selected == AppTab.Chat || selected == AppTab.Workspace,
        onClick = { onSelect(AppTab.Workspace) },
        icon = {
          Icon(
            Icons.Filled.MailOutline,
            contentDescription = "对话",
          )
        },
        label = { Text("对话") },
      )
      NavigationBarItem(
        selected = selected == AppTab.Tasks,
        onClick = { onSelect(AppTab.Tasks) },
        icon = {
          BadgedBox(
            badge = {
              if (taskBadge > 0) {
                Badge { Text(if (taskBadge > 99) "99+" else taskBadge.toString()) }
              }
            },
          ) {
            Icon(
              Icons.Filled.List,
              contentDescription = AppTab.Tasks.label,
            )
          }
        },
        label = { Text(AppTab.Tasks.label) },
      )
      NavigationBarItem(
        selected = selected == AppTab.Profile,
        onClick = { onSelect(AppTab.Profile) },
        icon = {
          Icon(
            Icons.Filled.Person,
            contentDescription = AppTab.Profile.label,
          )
        },
        label = { Text(AppTab.Profile.label) },
      )
    }
  }
}

@Composable
fun ScreenTitle(
  title: String,
  subtitle: String? = null,
  modifier: Modifier = Modifier,
  trailing: @Composable (() -> Unit)? = null,
) {
  Row(
    modifier.fillMaxWidth().padding(horizontal = BitBotSpace.lg, vertical = BitBotSpace.md),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Column(Modifier.weight(1f)) {
      Text(title, style = MaterialTheme.typography.headlineSmall)
      if (!subtitle.isNullOrBlank()) {
        Text(
          subtitle,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
    trailing?.invoke()
  }
}
