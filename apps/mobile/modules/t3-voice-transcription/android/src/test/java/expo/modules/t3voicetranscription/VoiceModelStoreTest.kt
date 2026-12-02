package expo.modules.t3voicetranscription

import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test

class VoiceModelStoreTest {
  private val model = "silero".toByteArray()
  private val sha256 = MessageDigest.getInstance("SHA-256").digest(model)
    .joinToString("") { "%02x".format(it) }

  @Test
  fun installsAModelThatVerifies() {
    val target = File(Files.createTempDirectory("models").toFile(), "vad.onnx")
    VoiceModelStore.install(model.inputStream(), target, sha256, model.size.toLong())
    assertArrayEquals(model, target.readBytes())
  }

  @Test
  fun rejectsAModelWithTheWrongHashOrSize() {
    val directory = Files.createTempDirectory("models").toFile()
    val target = File(directory, "vad.onnx")
    assertThrows(VoiceTranscriptionException::class.java) {
      VoiceModelStore.install("tampered".toByteArray().inputStream(), target, sha256, 8)
    }
    assertThrows(VoiceTranscriptionException::class.java) {
      VoiceModelStore.install((String(model) + "x").toByteArray().inputStream(), target, sha256, model.size.toLong())
    }
    assertFalse(target.exists())
    assertFalse(File(directory, "vad.onnx.partial").exists())
  }
}
