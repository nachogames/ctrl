package expo.modules.t3voicetranscription

import org.junit.Assert.assertArrayEquals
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

  @Test
  fun returnsNothingForAWavWithoutData() {
    assertArrayEquals(ByteArray(0), pcmOf(wav(chunk("fmt ", ByteArray(16)))))
  }
}
