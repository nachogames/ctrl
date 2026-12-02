package expo.modules.t3voicetranscription

import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/** Direct voice's ONNX models: downloaded once into app storage, verified by size and sha256. */
internal object VoiceModelStore {
  private val verified = mutableSetOf<String>()

  /** The model's local path, downloading it first when it is missing or does not verify. */
  @Synchronized fun ensure(directory: File, name: String, url: String, sha256: String, bytes: Long): String {
    val target = File(directory, name)
    if (target.path in verified) return target.path
    if (target.length() == bytes && target.inputStream().use { digest(it) } == sha256) {
      verified += target.path
      return target.path
    }
    directory.mkdirs()
    val connection = URL(url).openConnection() as HttpURLConnection
    connection.connectTimeout = 15000
    connection.readTimeout = 30000
    try {
      if (connection.responseCode !in 200..299) {
        throw VoiceTranscriptionException(
          "download-failed",
          "Could not download the voice model (HTTP ${connection.responseCode})."
        )
      }
      connection.inputStream.use { install(it, target, sha256, bytes) }
    } finally {
      connection.disconnect()
    }
    verified += target.path
    return target.path
  }

  /** Writes `source` to `target` only when it has exactly `bytes` bytes hashing to `sha256`. */
  fun install(source: InputStream, target: File, sha256: String, bytes: Long) {
    val partial = File(target.parentFile, "${target.name}.partial")
    val hash = MessageDigest.getInstance("SHA-256")
    var length = 0L
    try {
      partial.outputStream().use { output ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
          val count = source.read(buffer)
          if (count < 0) break
          length += count
          if (length > bytes) break
          hash.update(buffer, 0, count)
          output.write(buffer, 0, count)
        }
      }
      val actual = hash.digest().joinToString("") { "%02x".format(it) }
      if (length != bytes || actual != sha256) {
        throw VoiceTranscriptionException(
          "download-failed",
          "The downloaded voice model did not verify."
        )
      }
      check(partial.renameTo(target)) { "Could not save the voice model." }
    } finally {
      partial.delete()
    }
  }

  private fun digest(input: InputStream): String {
    val hash = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    while (true) {
      val count = input.read(buffer)
      if (count < 0) break
      hash.update(buffer, 0, count)
    }
    return hash.digest().joinToString("") { "%02x".format(it) }
  }
}
