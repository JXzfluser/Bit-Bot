package com.bitbot.host.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.TextButton
import androidx.compose.material3.Icon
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp

/**
 * 「我的」不是一坨设置项，而是三块：
 *   1. 你和哪台桌面连着（状态、地址、配对）；
 *   2. 权限与工具（审批、能力、凭证）；
 *   3. 出问题时能做的动作（重连、清空本地对话）。
 * 主流 App 都把这个页面当「账号 / 设备 / 设置」入口，而不是把动作藏进右上角。
 */
@Composable
fun ProfileScreen(
  paired: Boolean,
  hostLabel: String?,
  linkLabel: String?,
  transportLabel: String?,
  modifier: Modifier = Modifier,
  onOpenPairing: () -> Unit,
  onOpenCredentials: () -> Unit,
  onOpenApprovals: () -> Unit,
  onClearChat: () -> Unit,
  onRetryConnection: () -> Unit,
) {
  var confirmClear by remember { mutableStateOf(false) }
  Column(
    modifier.fillMaxSize().background(MaterialTheme.colorScheme.surface).verticalScroll(rememberScrollState()),
  ) {
    ScreenTitle(title = "我的", subtitle = "这台手机和桌面的连接、权限与本机设置")
    ConnectionCard(
      paired = paired,
      hostLabel = hostLabel,
      linkLabel = linkLabel,
      transportLabel = transportLabel,
      onOpenPairing = onOpenPairing,
    )

    SectionLabel("桌面")
    Surface(
      color = MaterialTheme.colorScheme.surfaceContainerLow,
      shape = RoundedCornerShape(18.dp),
      modifier = Modifier.fillMaxWidth().padding(horizontal = BitBotSpace.lg),
    ) {
      Column {
        ProfileRow(Icons.Filled.Settings, "配对与设备", if (paired) hostLabel ?: "已配对" else "还没连接", onOpenPairing)
        Divider()
        ProfileRow(Icons.Filled.Lock, "凭证", "地址与访问口令", onOpenCredentials)
        Divider()
        ProfileRow(Icons.Filled.CheckCircle, "审批", "桌面要用的敏感操作", onOpenApprovals)
        if (paired) {
          Divider()
          ProfileRow(Icons.Filled.Refresh, "重新检测连接", "重新探活桌面 · 不改配对", onRetryConnection)
        }
      }
    }

    SectionLabel("本机")
    Surface(
      color = MaterialTheme.colorScheme.surfaceContainerLow,
      shape = RoundedCornerShape(18.dp),
      modifier = Modifier.fillMaxWidth().padding(horizontal = BitBotSpace.lg),
    ) {
      Column {
        ProfileRow(
          Icons.Filled.Delete,
          "清空本机对话",
          "只清手机这一份，不动桌面会话",
          onClick = { confirmClear = true },
          danger = true,
        )
      }
    }

    Spacer(Modifier.height(BitBotSpace.xl))
    Text(
      "Bit Bot · Android\n手机是入口，桌面是唯一的大脑。",
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = BitBotSpace.lg),
    )
    Spacer(Modifier.height(BitBotSpace.xxl))
  }

  if (confirmClear) {
    AlertDialog(
      onDismissRequest = { confirmClear = false },
      title = { Text("清空本机对话？") },
      text = { Text("只清这台手机上的本地记录，桌面上的会话和 Bot 不会动。") },
      confirmButton = {
        TextButton(
          onClick = {
            confirmClear = false
            onClearChat()
          },
        ) { Text("清空") }
      },
      dismissButton = {
        TextButton(onClick = { confirmClear = false }) { Text("取消") }
      },
    )
  }
}

@Composable
private fun ConnectionCard(
  paired: Boolean,
  hostLabel: String?,
  linkLabel: String?,
  transportLabel: String?,
  onOpenPairing: () -> Unit,
) {
  Surface(
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    shape = RoundedCornerShape(22.dp),
    modifier = Modifier.fillMaxWidth().padding(horizontal = BitBotSpace.lg).clickable(onClick = onOpenPairing),
  ) {
    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
      BitBotMark(size = 44.dp)
      Spacer(Modifier.size(BitBotSpace.md))
      Column(Modifier.weight(1f)) {
        Text(
          if (paired) hostLabel ?: "已连接的桌面" else "还没连接桌面",
          style = MaterialTheme.typography.titleMedium,
        )
        Text(
          linkLabel ?: if (paired) "已配对" else "点这里扫码连接",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (!transportLabel.isNullOrBlank()) {
          Text(
            transportLabel,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
      Text(
        if (paired) "管理" else "连接",
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.primary,
      )
    }
  }
}

@Composable
private fun SectionLabel(text: String) {
  Text(
    text,
    style = MaterialTheme.typography.labelLarge,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(start = BitBotSpace.lg, top = BitBotSpace.xl, bottom = BitBotSpace.sm),
  )
}

@Composable
private fun ProfileRow(
  icon: ImageVector,
  title: String,
  detail: String,
  onClick: () -> Unit,
  danger: Boolean = false,
) {
  Row(
    Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 13.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Box(
      Modifier.size(34.dp).background(
        if (danger) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.primaryContainer,
        CircleShape,
      ),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        icon,
        contentDescription = null,
        tint = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
        modifier = Modifier.size(18.dp),
      )
    }
    Spacer(Modifier.size(BitBotSpace.sm))
    Column(Modifier.weight(1f)) {
      Text(
        title,
        style = MaterialTheme.typography.titleSmall,
        color = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
      )
      Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    Text("›", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
  }
}

@Composable
private fun Divider() {
  HorizontalDivider(
    modifier = Modifier.padding(start = 62.dp),
    color = MaterialTheme.colorScheme.outlineVariant,
  )
}
