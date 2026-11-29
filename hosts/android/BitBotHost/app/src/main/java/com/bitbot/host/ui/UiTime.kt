package com.bitbot.host.ui

import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val clock = DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault())
private val shortDate = DateTimeFormatter.ofPattern("MM-dd HH:mm").withZone(ZoneId.systemDefault())

/** 列表右侧的时间：只给相对时间，避免每一行都摆一串 ISO。 */
fun relativeTimeLabel(raw: String): String {
  val at = runCatching { Instant.parse(raw) }.getOrNull() ?: return ""
  val minutes = Duration.between(at, Instant.now()).toMinutes()
  return when {
    minutes <= 0 -> "刚刚"
    minutes < 60 -> "${minutes} 分钟前"
    minutes < 24 * 60 -> "${minutes / 60} 小时前"
    minutes < 7 * 24 * 60 -> "${minutes / (24 * 60)} 天前"
    else -> shortDate.format(at)
  }
}

/** 摘要卡的同步说明：不写「实时」，因为这就是一次读文件的投影，不是推送。 */
fun syncTimeLabel(raw: String): String {
  val at = runCatching { Instant.parse(raw) }.getOrNull() ?: return "刚同步"
  val minutes = Duration.between(at, Instant.now()).toMinutes()
  return when {
    minutes <= 0 -> "刚同步"
    minutes < 60 -> "${minutes} 分钟前同步"
    else -> clock.format(at) + " 同步"
  }
}

fun roomMessageTime(raw: String): String =
  runCatching { Instant.parse(raw) }.getOrNull()?.let { clock.format(it) }.orEmpty()

private val day = DateTimeFormatter.ofPattern("M月d日").withZone(ZoneId.systemDefault())

/** 聊天记录跨天时才插日期；同一天返回空，避免每条消息都挂日期。 */
fun chatDayLabel(raw: String): String {
  val at = runCatching { Instant.parse(raw) }.getOrNull() ?: return ""
  val now = Instant.now()
  val zone = ZoneId.systemDefault()
  return if (at.atZone(zone).toLocalDate() == now.atZone(zone).toLocalDate()) "今天" else day.format(at)
}
