package expo.modules.t3voicetranscription

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReplyAudioTest {
  private val samples = byteArrayOf(1, 2, 3, 4, 5, 6)

  private fun chunk(id: String, body: ByteArray, declared: Int = body.size): ByteArray =
    id.toByteArray() + littleEndian(declared) + body + (if (body.size % 2 == 1) byteArrayOf(0) else byteArrayOf())

  private fun littleEndian(value: Int) =
    byteArrayOf(value.toByte(), (value shr 8).toByte(), (value shr 16).toByte(), (value shr 24).toByte())

  private fun wav(vararg chunks: ByteArray) =
    "RIFF".toByteArray() + littleEndian(0) + "WAVE".toByteArray() + chunks.reduce { a, b -> a + b }

  @Test
  fun returnsRawPcmUnchanged() {
    assertArrayEquals(samples, pcmOf(samples))
  }

  @Test
  fun takesTheDataChunkAfterOtherChunks() {
    val bytes = wav(chunk("fmt ", ByteArray(16)), chunk("LIST", byteArrayOf(9, 9, 9)), chunk("data", samples))
    assertArrayEquals(samples, pcmOf(bytes))
  }

  @Test
  fun readsToTheEndWhenAStreamedWavLeavesTheDataSizeOpen() {
    // Streaming encoders write 0 or 0xFFFFFFFF before they know the length.
    assertArrayEquals(samples, pcmOf(wav(chunk("fmt ", ByteArray(16)), chunk("data", samples, 0))))
    assertArrayEquals(samples, pcmOf(wav(chunk("fmt ", ByteArray(16)), chunk("data", samples, -1))))
  }

  private fun fmt(rate: Int) =
    chunk("fmt ", byteArrayOf(1, 0, 1, 0) + littleEndian(rate) + littleEndian(rate * 2) + byteArrayOf(2, 0, 16, 0))

  @Test
  fun readsTheSampleRateFromTheFmtChunk() {
    assertEquals(22050, wavSampleRate(wav(fmt(22050), chunk("data", samples))))
    assertNull(wavSampleRate(samples))
  }

  @Test
  fun convertsAWavAtAnotherRateToTheReplyRate() {
    // 12 kHz to 24 kHz doubles the samples, so the voice plays at its own speed.
    val pcm = replyPcmOf(wav(fmt(REPLY_RATE / 2), chunk("data", byteArrayOf(0, 0, 100, 0))))
    assertArrayEquals(byteArrayOf(0, 0, 50, 0, 100, 0, 100, 0), pcm)
    assertArrayEquals(samples, replyPcmOf(wav(fmt(REPLY_RATE), chunk("data", samples))))
  }

  @Test
  fun returnsNothingForAWavWithoutData() {
    assertArrayEquals(ByteArray(0), pcmOf(wav(chunk("fmt ", ByteArray(16)))))
  }
}
