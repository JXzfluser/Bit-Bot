package com.bitbot.host

import java.net.URI
import java.net.URLDecoder

/**
 * 手机扫码能读到的三种配对载荷。
 *
 * 为什么要有这一层：二维码里可能是一段 `bitbot://` 深链、也可能是网页版
 * `https://.../m#t=...`，还可能是老的跨网串。三种东西落到手机上应该是
 * 「一条指令」，而不是三套各扫各的代码。这里只做解析与校验，不碰网络、不碰 UI，
 * 因此能在 JVM 单测里把「扫错了会怎样」全部钉住。
 */
sealed class PairLink {
  /** 桌面 App 码：固定域名/LAN 地址 + 一次性 6 位码。扫码后走 /v1/pair/redeem。 */
  data class Code(val baseUrl: String, val code: String) : PairLink()

  /** 网页版链接或令牌码：地址 + 共享 bearer。没有 6 位码，不能登记设备。 */
  data class Token(val baseUrl: String, val token: String) : PairLink()

  /** 老跨网串：relay 四栏 + 6 位码。 */
  data class Relay(val bootstrap: String, val code: String) : PairLink()

  /** 不是配对码，或字段不全。reason 直接给人看。 */
  data class Invalid(val reason: String) : PairLink()

  companion object {
    private const val APP_SCHEME = "bitbot://pair"
    private const val WEB_SCHEME = "https://"
    private const val HTTP_SCHEME = "http://"

    /**
     * 解析扫码结果。
     *
     * 接受：
     *  - `bitbot://pair?v=1&u=https%3A%2F%2Fbitbot.ai-bot.cc&c=123456`
     *  - `bitbot://pair?v=1&u=https%3A%2F%2Fbitbot.ai-bot.cc&t=<token>`
     *  - `https://bitbot.ai-bot.cc/m#t=<token>`
     *  - `bitbot-relay://v1?h=...&p=...&b=...&t=...&c=123456`
     *  - 纯 `bitbot-relay://v1?h=...&p=...&b=...&t=...`（再手输码）
     *
     * 不接受：桌面 `/pair` 只读说明页（它本来就不含凭证）、空串、别的 scheme。
     */
    fun parse(raw: String?): PairLink {
      val text = raw?.trim().orEmpty()
      if (text.isEmpty()) return Invalid("扫到的是空码")

      if (text.startsWith("bitbot-relay://", ignoreCase = true)) {
        val code = queryParam(text, "c").orEmpty()
        // 把二维码里额外带的 c= 摘掉，剩下仍然是桌面生成的那四栏跨网串。
        // 不用 substringBefore：码不一定排在最后一个参数后面。
        val rawQuery = text.substringAfter('?', "")
        val bootstrap =
          "bitbot-relay://v1?" +
            rawQuery.split('&').filter { it.isNotBlank() && !it.startsWith("c=") }.joinToString("&")
        return when (val parsed = RelayBootstrap.parse(bootstrap)) {
          is RelayBootstrap.Parsed.Ok ->
            if (code.isNotEmpty() && !DesktopPairing.isValidPairingCode(code)) {
              Invalid("跨网串里的配对码不是 6 位数字")
            } else {
              Relay(bootstrap, code)
            }
          RelayBootstrap.Parsed.NotBootstrap -> Invalid("这不是 Bit Bot 的跨网配对串")
          is RelayBootstrap.Parsed.Incomplete ->
            Invalid("跨网串还缺：" + parsed.missing.joinToString("、"))
          RelayBootstrap.Parsed.Empty -> Invalid("扫到的是空码")
        }
      }

      if (text.startsWith(APP_SCHEME, ignoreCase = true)) {
        val base = queryParam(text, "u").orEmpty()
        val code = queryParam(text, "c").orEmpty()
        val token = queryParam(text, "t").orEmpty()
        val normalized = normalizeBase(base)
          ?: return Invalid("二维码里的桌面地址不对：需要 http(s)://主机[:端口]")
        if (code.isNotEmpty()) {
          if (!DesktopPairing.isValidPairingCode(code)) {
            return Invalid("二维码里的配对码不是 6 位数字")
          }
          return Code(normalized, code)
        }
        if (token.isNotEmpty()) return Token(normalized, token)
        return Invalid("二维码里既没有配对码也没有访问口令")
      }

      if (text.startsWith(WEB_SCHEME, ignoreCase = true) || text.startsWith(HTTP_SCHEME, ignoreCase = true)) {
        val uri = runCatching { URI(text) }.getOrNull()
          ?: return Invalid("这不像一个能打开的地址")
        val base = normalizeBase("${uri.scheme}://${uri.rawAuthority}")
          ?: return Invalid("二维码里的地址不对")
        // 网页版的 token 在 fragment：`/m#t=...`。fragment 不会进服务端日志，
        // 这是网页版刻意选的形状；手机端也按同一个形状读。
        val fragmentToken = parseQuery(uri.rawFragment.orEmpty())["t"].orEmpty()
        val queryToken = parseQuery(uri.rawQuery.orEmpty())["t"].orEmpty()
        val token = fragmentToken.ifEmpty { queryToken }
        if (token.isNotEmpty()) return Token(base, token)
        if (uri.path.orEmpty().trimEnd('/').endsWith("/pair")) {
          return Invalid("这是桌面的配对说明页，不含凭证；请扫「移动端远程控制」里的 App 码")
        }
        return Invalid("这个网页链接里没有访问口令")
      }

      return Invalid("不认识的码：既不是 Bit Bot App 码，也不是网页版链接")
    }

    /** 去掉末尾斜杠；只接受 http/https 且有主机。 */
    fun normalizeBase(raw: String?): String? {
      val text = raw?.trim().orEmpty()
      if (text.isEmpty()) return null
      val uri = runCatching { URI(text) }.getOrNull() ?: return null
      val scheme = uri.scheme?.lowercase() ?: return null
      if (scheme != "http" && scheme != "https") return null
      val host = uri.host?.trim().orEmpty()
      if (host.isEmpty()) return null
      val port = if (uri.port > 0) ":${uri.port}" else ""
      return "$scheme://$host$port"
    }

    private fun queryParam(text: String, key: String): String? {
      val rawQuery = text.substringAfter('?', "").substringBefore('#')
      return parseQuery(rawQuery)[key]
    }

    private fun parseQuery(raw: String): Map<String, String> {
      if (raw.isEmpty()) return emptyMap()
      val out = LinkedHashMap<String, String>()
      raw.split('&').forEach { pair ->
        val idx = pair.indexOf('=')
        if (idx <= 0) return@forEach
        val k = pair.substring(0, idx).trim()
        val v = runCatching { URLDecoder.decode(pair.substring(idx + 1), "UTF-8") }
          .getOrElse { pair.substring(idx + 1) }
        out[k] = v
      }
      return out
    }
  }
}
