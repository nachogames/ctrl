package expo.modules.t3voicetranscription

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Base64
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.sqrt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal const val REPLY_RATE = 24000
/** 50 ms of audio per write, so playback starts on the first bytes and levels stay current. */
private const val CHUNK_BYTES = REPLY_RATE / 20 * 2

/** Where a clip's audio comes from: a voice service request, or audio already in hand. */
internal sealed interface ReplySource {
  /** `audioPath` null: the body streams raw 24 kHz PCM. Otherwise base64 WAV or PCM at that JSON path. */
  data class Fetch(
    val url: String,
    val headers: Map<String, String>,
    val body: String,
    val audioPath: List<Any>?
  ) : ReplySource

  data class Wav(val bytes: ByteArray) : ReplySource
}

/**
 * Plays a reply's sentences back to back on one stream. Each clip is fetched
 * the moment it is queued, all in parallel, and played in queue order as its
 * bytes arrive, so a streaming voice is heard after its first 50 ms of audio
 * and sentences follow each other with no gap.
 */
internal class ReplyAudio(
  private val scope: CoroutineScope,
  private val onClip: (id: Int, state: String, status: Int?) -> Unit,
  private val onIdle: () -> Unit
) {
  private class Clip(val id: Int, val audio: Channel<ByteArray>) {
    @Volatile var status: Int? = null
    var fetch: Job? = null
  }

  private val lock = Any()
  private var clips = Channel<Clip>(Channel.UNLIMITED)
  /** Clips queued and not finished playing, so stopping can cancel their fetches. */
  private val pending = java.util.concurrent.ConcurrentHashMap<Int, Clip>()
  private var player: Job? = null
  private var track: AudioTrack? = null
  @Volatile private var level = 0f

  fun level(): Float = level

  fun enqueue(id: Int, source: ReplySource) {
    synchronized(lock) {
      val clip = Clip(id, Channel(Channel.UNLIMITED))
      clip.fetch = scope.launch(Dispatchers.IO) {
        try {
          clip.status = load(source, clip.audio)
        } catch (error: Throwable) {
          clip.status = -1
        } finally {
          clip.audio.close()
        }
      }
      pending[id] = clip
      clips.trySend(clip)
      if (player?.isActive != true) player = scope.launch(Dispatchers.IO) { play(clips) }
    }
  }

  /** Silences playback now and drops every queued clip. */
  fun stop() {
    synchronized(lock) {
      player?.cancel()
      player = null
      clips.close()
      clips = Channel(Channel.UNLIMITED)
      for (clip in pending.values) clip.fetch?.cancel()
      pending.clear()
      // Releasing the stream returns a write still blocked on it, so the cut is immediate
      // and a stale player can never write into the next reply's stream.
      track?.let {
        runCatching { it.pause() }
        runCatching { it.flush() }
        runCatching { it.release() }
      }
      track = null
      level = 0f
    }
  }

  fun release() = stop()

  private fun track(): AudioTrack = synchronized(lock) {
    track ?: AudioTrack.Builder()
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
      )
      .setAudioFormat(
        AudioFormat.Builder().setSampleRate(REPLY_RATE)
          .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
      )
      .setBufferSizeInBytes(
        maxOf(
          CHUNK_BYTES * 4,
          AudioTrack.getMinBufferSize(
            REPLY_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT
          )
        )
      )
      .setTransferMode(AudioTrack.MODE_STREAM)
      .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
      .build()
      .also { track = it }
  }

  private suspend fun play(queue: Channel<Clip>) {
    val output = track()
    // A stop swaps in a new stream; this player then ends without another word.
    val job = coroutineContext[Job]
    val current = { job?.isActive != false && synchronized(lock) { track === output } }
    var written = 0L
    while (current()) {
      val next = queue.tryReceive().getOrNull() ?: run {
        // Nothing queued: let what was written finish, then report idle unless more arrives.
        while (current() && output.playbackHeadPosition.toLong() and 0xffffffffL < written) {
          if (!queue.isEmpty || !current()) break
          delay(20)
        }
        if (!current()) return
        if (queue.isEmpty) {
          level = 0f
          onIdle()
        }
        queue.receiveCatching().getOrNull() ?: return
      }
      val clip = next
      var started = false
      for (chunk in clip.audio) {
        if (!current()) return
        if (!started) {
          started = true
          try {
            if (output.playState != AudioTrack.PLAYSTATE_PLAYING) output.play()
          } catch (error: IllegalStateException) {
            return
          }
          onClip(clip.id, "started", null)
        }
        level = rms(chunk)
        var offset = 0
        while (offset < chunk.size) {
          // A stop releases the stream under a blocked write, which then throws.
          val count = try {
            output.write(chunk, offset, chunk.size - offset, AudioTrack.WRITE_BLOCKING)
          } catch (error: IllegalStateException) {
            return
          }
          if (count <= 0) break
          offset += count
        }
        written += chunk.size / 2
      }
      if (!current()) return
      pending.remove(clip.id)
      val status = clip.status
      onClip(clip.id, if (status == 200) "ended" else "failed", status)
    }
  }

  /** Fetches or decodes one clip into 50 ms chunks; returns the HTTP status (200 for audio in hand). */
  private fun load(source: ReplySource, audio: Channel<ByteArray>): Int {
    when (source) {
      is ReplySource.Wav -> {
        sendPcm(replyPcmOf(source.bytes), audio)
        return 200
      }
      is ReplySource.Fetch -> {
        val connection = URL(source.url).openConnection() as HttpURLConnection
        try {
          connection.requestMethod = "POST"
          connection.doOutput = true
          connection.connectTimeout = 10000
          connection.readTimeout = 20000
          for ((name, value) in source.headers) connection.setRequestProperty(name, value)
          connection.setRequestProperty("content-type", "application/json")
          connection.outputStream.use { it.write(source.body.toByteArray()) }
          val status = connection.responseCode
          if (status != 200) return status
          connection.inputStream.use { input ->
            if (source.audioPath == null) {
              // Raw PCM as it streams; an odd byte waits for its partner.
              val buffer = ByteArray(CHUNK_BYTES)
              var filled = 0
              while (true) {
                val count = input.read(buffer, filled, CHUNK_BYTES - filled)
                if (count < 0) break
                filled += count
                if (filled == CHUNK_BYTES) {
                  audio.trySend(buffer.copyOf())
                  filled = 0
                }
              }
              if (filled > 1) audio.trySend(buffer.copyOf(filled and 1.inv()))
            } else {
              val json = JSONObject(input.readBytes().decodeToString())
              val encoded = valueAt(json, source.audioPath) as? String
                ?: throw IllegalStateException("No audio in the reply.")
              sendPcm(replyPcmOf(Base64.decode(encoded, Base64.DEFAULT)), audio)
            }
          }
          return 200
        } finally {
          connection.disconnect()
        }
      }
    }
  }

  private fun sendPcm(pcm: ByteArray, audio: Channel<ByteArray>) {
    var offset = 0
    while (offset < pcm.size) {
      val end = minOf(pcm.size, offset + CHUNK_BYTES)
      audio.trySend(pcm.copyOfRange(offset, end))
      offset = end
    }
  }
}

/** A WAV's samples at the reply stream's rate; raw PCM is already at that rate. */
internal fun replyPcmOf(bytes: ByteArray): ByteArray {
  val rate = wavSampleRate(bytes) ?: return pcmOf(bytes)
  return resample(pcmOf(bytes), rate, REPLY_RATE)
}

/** The sample rate in a WAV's `fmt ` chunk, or null when the bytes are not a WAV. */
internal fun wavSampleRate(bytes: ByteArray): Int? {
  if (bytes.size < 12 || bytes.decodeToString(0, 4) != "RIFF") return null
  var offset = 12
  while (offset + 8 <= bytes.size) {
    val size = littleEndianInt(bytes, offset + 4)
    if (bytes.decodeToString(offset, offset + 4) == "fmt " && offset + 16 <= bytes.size) {
      return littleEndianInt(bytes, offset + 12).takeIf { it > 0 }
    }
    if (size < 0) return null
    offset += 8 + size + (size and 1)
  }
  return null
}

/** Linear resampling of mono 16-bit little-endian PCM. */
internal fun resample(pcm: ByteArray, from: Int, to: Int): ByteArray {
  val count = pcm.size / 2
  if (from == to || count == 0) return pcm
  val sample = { index: Int -> ((pcm[2 * index].toInt() and 0xff) or (pcm[2 * index + 1].toInt() shl 8)) }
  val outCount = (count.toLong() * to / from).toInt()
  val out = ByteArray(outCount * 2)
  for (index in 0 until outCount) {
    val position = index.toDouble() * from / to
    val left = position.toInt().coerceAtMost(count - 1)
    val right = (left + 1).coerceAtMost(count - 1)
    val value = (sample(left) + (sample(right) - sample(left)) * (position - left)).toInt()
    out[2 * index] = value.toByte()
    out[2 * index + 1] = (value shr 8).toByte()
  }
  return out
}

private fun littleEndianInt(bytes: ByteArray, offset: Int): Int =
  (bytes[offset].toInt() and 0xff) or
    ((bytes[offset + 1].toInt() and 0xff) shl 8) or
    ((bytes[offset + 2].toInt() and 0xff) shl 16) or
    ((bytes[offset + 3].toInt() and 0xff) shl 24)

/** The samples of a WAV file, or the bytes themselves when they are raw PCM. */
internal fun pcmOf(bytes: ByteArray): ByteArray {
  if (bytes.size < 12 || bytes.decodeToString(0, 4) != "RIFF") return bytes
  var offset = 12
  while (offset + 8 <= bytes.size) {
    val id = bytes.decodeToString(offset, offset + 4)
    val size = littleEndianInt(bytes, offset + 4)
    if (id == "data") {
      val end = if (size <= 0) bytes.size else minOf(bytes.size, offset + 8 + size)
      return bytes.copyOfRange(offset + 8, end)
    }
    offset += 8 + size + (size and 1)
  }
  return ByteArray(0)
}

private fun valueAt(json: Any?, path: List<Any>): Any? {
  var value = json
  for (key in path) {
    value = when {
      value is JSONObject && key is String -> value.opt(key)
      value is JSONArray && key is Number -> value.opt(key.toInt())
      else -> return null
    }
  }
  return value
}

/** RMS of 16-bit little-endian PCM, 0 to 1. */
private fun rms(chunk: ByteArray): Float {
  val samples = chunk.size / 2
  if (samples == 0) return 0f
  var squares = 0.0
  for (index in 0 until samples) {
    val sample = ((chunk[2 * index].toInt() and 0xff) or (chunk[2 * index + 1].toInt() shl 8)) / 32768.0
    squares += sample * sample
  }
  return sqrt(squares / samples).toFloat()
}
