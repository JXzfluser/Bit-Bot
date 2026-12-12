package com.bitbot.host

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

/**
 * 手机端「桌面工作区」的只读客户端。
 *
 * 之前 App 连上以后只有一个默认聊天框：桌面侧栏里 37 个 Bot、5 个群、12 条任务
 * 一个都没出现在手机屏幕上。用户说的「不是共享的？」就是这件事。
 *
 * 这里只做两件事：
 *   1. GET /v1/workspace —— 桌面真实的 Bot/群/任务快照（设备签名鉴权，不走 bearer）；
 *   2. GET /v1/session + POST /v1/session/create —— 点进某个 Bot 的 DM，读已有正文，
 *      没有 DM 就让桌面真的建一条「<Bot 名> · DM」。
 *
 * 不在手机上复制 Bot 业务逻辑：数据源仍是桌面 data/desktop 下的 json 文件。
 */
object WorkspaceClient {
  data class Bot(
    val id: String,
    val name: String,
    val job: String,
    val description: String,
    val pinned: Boolean,
    val sessionId: String,
    val lastText: String,
    val lastRole: String,
    val lastAt: String,
    val messageCount: Int,
  )

  data class Room(
    val id: String,
    val title: String,
    val memberCount: Int,
    val memberNames: List<String>,
    val lastText: String,
    val lastAt: String,
    val updatedAt: String,
  )

  data class Task(
    val id: String,
    val roomId: String,
    val state: String,
    val task: String,
    val question: String,
    val updatedAt: String,
  )

  data class Snapshot(
    val botCount: Int,
    val roomCount: Int,
    val taskCount: Int,
    val sessionCount: Int,
    val bots: List<Bot>,
    val rooms: List<Room>,
    val tasks: List<Task>,
    val activeSessionId: String,
    val generatedAt: String,
  )

  data class Session(
    val id: String,
    val title: String,
    val messages: List<Message>,
  )

  data class Message(val role: String, val text: String, val at: String)

  data class RoomMember(val id: String, val name: String)

  data class RoomMessage(
    val id: String,
    val kind: String,
    val role: String,
    val author: String,
    val text: String,
    val at: String,
  )

  data class RoomDetail(
    val id: String,
    val title: String,
    val members: List<RoomMember>,
    val messages: List<RoomMessage>,
  )

  /** 读桌面工作区快照。失败必须带可读原因，不返回空列表假装「桌面是空的」。 */
  fun load(host: String?, context: Context?): Result<Snapshot> =
    runCatching {
      val obj = getJson("/v1/workspace", host, context)
      if (obj.optBoolean("ok") != true) error(obj.optString("error", "workspace_failed"))
      val bots = obj.optJSONArray("bots") ?: JSONArray()
      val rooms = obj.optJSONArray("rooms") ?: JSONArray()
      val tasks = obj.optJSONArray("tasks") ?: JSONArray()
      Snapshot(
        botCount = obj.optJSONObject("counts")?.optInt("bots") ?: bots.length(),
        roomCount = obj.optJSONObject("counts")?.optInt("rooms") ?: rooms.length(),
        taskCount = obj.optJSONObject("counts")?.optInt("tasks") ?: tasks.length(),
        sessionCount = obj.optJSONObject("counts")?.optInt("sessions") ?: 0,
        bots = (0 until bots.length()).map { i ->
          val b = bots.optJSONObject(i) ?: JSONObject()
          Bot(
            id = b.optString("id"),
            name = b.optString("name", b.optString("id")),
            job = b.optString("job"),
            description = b.optString("description"),
            pinned = b.optBoolean("pinned"),
            sessionId = b.optString("session_id"),
            lastText = b.optString("last_text"),
            lastRole = b.optString("last_role"),
            lastAt = b.optString("last_at"),
            messageCount = b.optInt("message_count"),
          )
        },
        rooms = (0 until rooms.length()).map { i ->
          val r = rooms.optJSONObject(i) ?: JSONObject()
          val names = r.optJSONArray("member_names") ?: JSONArray()
          Room(
            id = r.optString("id"),
            title = r.optString("title", "未命名群组"),
            memberCount = r.optInt("member_count"),
            memberNames = (0 until names.length()).map { names.optString(it) },
            lastText = r.optString("last_text"),
            lastAt = r.optString("last_at"),
            updatedAt = r.optString("updated_at"),
          )
        },
        tasks = (0 until tasks.length()).map { i ->
          val t = tasks.optJSONObject(i) ?: JSONObject()
          Task(
            id = t.optString("id"),
            roomId = t.optString("room_id"),
            state = t.optString("state"),
            task = t.optString("task"),
            question = t.optString("question"),
            updatedAt = t.optString("updated_at"),
          )
        },
        activeSessionId = obj.optString("active_session_id"),
        generatedAt = obj.optString("generated_at"),
      )
    }

  /** 读一条桌面会话的正文；只取最后 200 条有文字的 user/assistant 行。 */
  fun loadSession(host: String?, sessionId: String, context: Context?): Result<Session> =
    runCatching {
      val obj = getJson("/v1/session?id=${java.net.URLEncoder.encode(sessionId, "UTF-8")}", host, context)
      if (obj.optBoolean("ok") != true) error(obj.optString("error", "session_failed"))
      val arr = obj.optJSONArray("messages") ?: JSONArray()
      Session(
        id = obj.optString("id"),
        title = obj.optString("title"),
        messages = (0 until arr.length()).map { i ->
          val m = arr.optJSONObject(i) ?: JSONObject()
          Message(m.optString("role"), m.optString("text"), m.optString("at"))
        },
      )
    }

  /** 往群里交一句话：桌面会异步编排，手机轮询转录看结果。 */
  fun sendRoomMessage(host: String?, roomId: String, text: String, context: Context?): Result<String> =
    runCatching {
      val body = JSONObject().put("room_id", roomId).put("text", text).toString().toByteArray(Charsets.UTF_8)
      val obj = postJson("/v1/room/send", body, host, context)
      if (obj.optBoolean("ok") != true) error(obj.optString("error", "room_send_failed"))
      obj.optString("message_id")
    }

  /** 读一个群组的转录和成员；只读，不在手机上伪造群发送。 */
  fun loadRoom(host: String?, roomId: String, context: Context?): Result<RoomDetail> =
    runCatching {
      val obj = getJson("/v1/room?id=${java.net.URLEncoder.encode(roomId, "UTF-8")}", host, context)
      if (obj.optBoolean("ok") != true) error(obj.optString("error", "room_failed"))
      val memberArr = obj.optJSONArray("members") ?: JSONArray()
      val messages = obj.optJSONArray("messages") ?: JSONArray()
      RoomDetail(
        id = obj.optString("id"),
        title = obj.optString("title", "未命名群组"),
        members = (0 until memberArr.length()).map { i ->
          val m = memberArr.optJSONObject(i) ?: JSONObject()
          RoomMember(m.optString("id"), m.optString("name", m.optString("id")))
        },
        messages = (0 until messages.length()).map { i ->
          val m = messages.optJSONObject(i) ?: JSONObject()
          RoomMessage(
            id = m.optString("id"),
            kind = m.optString("kind"),
            role = m.optString("role"),
            author = m.optString("author"),
            text = m.optString("text"),
            at = m.optString("at"),
          )
        },
      )
    }

  /** 桌面上还没有这个 Bot 的 DM：让桌面建一条，返回真实 session id。 */
  fun createSession(host: String?, botId: String, context: Context?): Result<String> =
    runCatching {
      val body = JSONObject().put("bot_id", botId).toString().toByteArray(Charsets.UTF_8)
      val obj = postJson("/v1/session/create", body, host, context)
      if (obj.optBoolean("ok") != true) error(obj.optString("error", "session_create_failed"))
      obj.optString("id").also { if (it.isBlank()) error("session_create_empty_id") }
    }

  private fun getJson(path: String, host: String?, context: Context?): JSONObject {
    val base = TurnBridge.normalizeHostUrl(host) ?: error("还没配对 Desktop")
    val conn = URL(base + path).openConnection() as HttpURLConnection
    conn.connectTimeout = 8000
    conn.readTimeout = 12000
    conn.requestMethod = "GET"
    conn.setRequestProperty("Accept", "application/json")
    TurnBridge.turnToken()?.let { conn.setRequestProperty("Authorization", "Bearer $it") }
    DeviceIdentity.applyHeaders({ k, v -> conn.setRequestProperty(k, v) }, DeviceIdentity.requestHeaders(context, ByteArray(0)))
    return readJson(conn)
  }

  private fun postJson(path: String, body: ByteArray, host: String?, context: Context?): JSONObject {
    val base = TurnBridge.normalizeHostUrl(host) ?: error("还没配对 Desktop")
    val conn = URL(base + path).openConnection() as HttpURLConnection
    conn.connectTimeout = 8000
    conn.readTimeout = 12000
    conn.requestMethod = "POST"
    conn.doOutput = true
    conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
    conn.setRequestProperty("Accept", "application/json")
    TurnBridge.turnToken()?.let { conn.setRequestProperty("Authorization", "Bearer $it") }
    DeviceIdentity.applyHeaders({ k, v -> conn.setRequestProperty(k, v) }, DeviceIdentity.requestHeaders(context, body))
    conn.outputStream.use { it.write(body) }
    return readJson(conn)
  }

  private fun readJson(conn: HttpURLConnection): JSONObject {
    val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
    val text = stream?.let { s ->
      BufferedReader(InputStreamReader(s, Charsets.UTF_8)).use { it.readText() }
    }.orEmpty()
    if (text.isBlank()) error("HTTP ${conn.responseCode}: 空回包")
    val obj = runCatching { JSONObject(text) }.getOrElse {
      error("HTTP ${conn.responseCode}: ${text.take(160)}")
    }
    if (conn.responseCode !in 200..299) {
      val code = obj.optString("error", "HTTP ${conn.responseCode}")
      val next = obj.optString("next_step")
      error(if (next.isNotBlank()) "$code：$next" else code)
    }
    return obj
  }
}
