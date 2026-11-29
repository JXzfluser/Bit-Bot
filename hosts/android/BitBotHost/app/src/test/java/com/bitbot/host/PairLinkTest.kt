package com.bitbot.host

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PairLinkTest {
  @Test
  fun appCodeOnPublicDomain() {
    val p = PairLink.parse("bitbot://pair?v=1&u=https%3A%2F%2Fbitbot.ai-bot.cc&c=123456")
    assertTrue(p is PairLink.Code)
    p as PairLink.Code
    assertEquals("https://bitbot.ai-bot.cc", p.baseUrl)
    assertEquals("123456", p.code)
  }

  @Test
  fun appCodeKeepsExplicitPort() {
    val p = PairLink.parse("bitbot://pair?u=http%3A%2F%2F192.168.1.9%3A18765&c=654321")
    p as PairLink.Code
    assertEquals("http://192.168.1.9:18765", p.baseUrl)
  }

  @Test
  fun webLinkReadsTokenFromFragment() {
    val p = PairLink.parse("https://bitbot.ai-bot.cc/m#t=abcdef")
    p as PairLink.Token
    assertEquals("https://bitbot.ai-bot.cc", p.baseUrl)
    assertEquals("abcdef", p.token)
  }

  @Test
  fun appTokenLink() {
    val p = PairLink.parse("bitbot://pair?u=https%3A%2F%2Fbitbot.ai-bot.cc&t=abcdef")
    p as PairLink.Token
    assertEquals("https://bitbot.ai-bot.cc", p.baseUrl)
    assertEquals("abcdef", p.token)
  }

  @Test
  fun relayWithCode() {
    val p = PairLink.parse("bitbot-relay://v1?h=relay.example.com&p=9000&b=box-1&t=secret&c=123456")
    p as PairLink.Relay
    assertEquals("123456", p.code)
    assertTrue(p.bootstrap.contains("h=relay.example.com"))
    assertTrue(p.bootstrap.contains("c=123456").not())
  }

  @Test
  fun pairPageIsNotACredential() {
    val p = PairLink.parse("https://bitbot.ai-bot.cc/pair")
    assertTrue(p is PairLink.Invalid)
    assertTrue((p as PairLink.Invalid).reason.contains("说明页"))
  }

  @Test
  fun rejectsBadCode() {
    val p = PairLink.parse("bitbot://pair?u=https%3A%2F%2Fbitbot.ai-bot.cc&c=12")
    assertTrue(p is PairLink.Invalid)
  }

  @Test
  fun rejectsBadScheme() {
    val p = PairLink.parse("https://bitbot.ai-bot.cc/health")
    assertTrue(p is PairLink.Invalid)
  }
}
