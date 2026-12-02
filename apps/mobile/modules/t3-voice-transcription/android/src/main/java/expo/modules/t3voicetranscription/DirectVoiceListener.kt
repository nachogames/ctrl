package expo.modules.t3voicetranscription

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import androidx.annotation.RequiresApi
import java.nio.FloatBuffer
import java.nio.LongBuffer
import java.util.Locale
import kotlin.math.sqrt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

internal const val VAD_WINDOW = 512
private const val SAMPLE_RATE = 16000
private const val RECENT_SAMPLES = SAMPLE_RATE * 8

/**
 * Direct voice's ears: one microphone for the whole conversation, with echo
 * cancellation so a reply playing on the speaker is not heard as the user.
 * Each 32 ms window runs Silero VAD and is reported to JS, which decides when
 * speech starts and when the turn ends. Between `beginUtterance` and
 * `endUtterance` the audio also streams into on-device speech recognition.
 */
@RequiresApi(31)
internal class DirectVoiceListener(
  private val context: Context,
  private val scope: CoroutineScope,
  private val onFrame: (probability: Float, rms: Float, atMs: Long) -> Unit,
  private val onHeard: (String) -> Unit,
  private val onStopped: (String?) -> Unit
) {
  private val ort = OrtEnvironment.getEnvironment()
  private var vad: OrtSession? = null
  private var turn: OrtSession? = null
  private var recorder: AudioRecord? = null
  private var echo: AcousticEchoCanceler? = null
  private var speech: MlKitSpeechClient? = null
  private var loop: Job? = null
  private val recent = RecentPcm(RECENT_SAMPLES)
  @Volatile private var utterance: Utterance? = null
  @Volatile private var stopping = false
  private val lock = Any()
  private val recognition = Mutex()

  fun start(vadModel: String, turnModel: String?, locale: String, mode: Int) {
    check(loop == null) { "Voice is already listening." }
    vad = ort.createSession(vadModel, OrtSession.SessionOptions())
    turn = turnModel?.let { ort.createSession(it, OrtSession.SessionOptions()) }
    speech = MlKitSpeechClient(context, Locale.forLanguageTag(locale), mode)
    val capacity = maxOf(
      SAMPLE_RATE * 2,
      AudioRecord.getMinBufferSize(
        SAMPLE_RATE,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT
      )
    )
    // The call path's source: the platform cancels the device's own playback from it.
    val audio = AudioRecord.Builder()
      .setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
      .setAudioFormat(
        AudioFormat.Builder().setSampleRate(SAMPLE_RATE)
          .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
      )
      .setBufferSizeInBytes(capacity)
      .build()
    check(audio.state == AudioRecord.STATE_INITIALIZED) { "The microphone could not prepare." }
    // A stop can arrive while this start is still loading models; whichever runs second
    // releases everything, so the microphone is never left recording with no owner.
    synchronized(lock) {
      recorder = audio
      if (stopping) {
        releaseAll()
        throw CancellationException("Voice was stopped while it was starting.")
      }
      if (AcousticEchoCanceler.isAvailable()) {
        echo = AcousticEchoCanceler.create(audio.audioSessionId)?.also { it.enabled = true }
      }
      audio.startRecording()
      check(audio.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
        "The microphone could not start."
      }
      loop = scope.launch(Dispatchers.IO) {
        val error = runCatching { listen(audio) }.exceptionOrNull()
        if (!stopping) onStopped(error?.message ?: "The microphone stopped.")
      }
    }
  }

  private fun listen(audio: AudioRecord) {
    val samples = ShortArray(VAD_WINDOW)
    val bytes = ByteArray(VAD_WINDOW * 2)
    val window = FloatArray(VAD_WINDOW)
    val state = FloatArray(2 * 64)
    val cell = FloatArray(2 * 64)
    var heard = 0L
    val session = requireNotNull(vad)
    while (!stopping) {
      var filled = 0
      while (filled < VAD_WINDOW) {
        val count = audio.read(samples, filled, VAD_WINDOW - filled, AudioRecord.READ_BLOCKING)
        check(count > 0) { "The microphone stopped supplying audio." }
        filled += count
      }
      var squares = 0.0
      for (index in 0 until VAD_WINDOW) {
        val value = samples[index] / 32768f
        window[index] = value
        squares += value * value
        bytes[2 * index] = samples[index].toInt().toByte()
        bytes[2 * index + 1] = (samples[index].toInt() shr 8).toByte()
      }
      recent.push(samples)
      utterance?.offer(bytes.copyOf())
      heard += VAD_WINDOW
      val probability = silero(session, window, state, cell)
      onFrame(probability, sqrt(squares / VAD_WINDOW).toFloat(), heard * 1000 / SAMPLE_RATE)
    }
  }

  /** Silero v4: one window plus its recurrent state in, speech probability and next state out. */
  private fun silero(
    session: OrtSession,
    window: FloatArray,
    state: FloatArray,
    cell: FloatArray
  ): Float {
    val shape = longArrayOf(2, 1, 64)
    OnnxTensor.createTensor(ort, FloatBuffer.wrap(window), longArrayOf(1, VAD_WINDOW.toLong()))
      .use { input ->
        OnnxTensor.createTensor(ort, LongBuffer.wrap(longArrayOf(SAMPLE_RATE.toLong())), longArrayOf())
          .use { rate ->
            OnnxTensor.createTensor(ort, FloatBuffer.wrap(state), shape).use { h ->
              OnnxTensor.createTensor(ort, FloatBuffer.wrap(cell), shape).use { c ->
                session.run(mapOf("input" to input, "sr" to rate, "h" to h, "c" to c)).use {
                  val output = (it.get("output").get() as OnnxTensor).floatBuffer.get(0)
                  (it.get("hn").get() as OnnxTensor).floatBuffer.get(state)
                  (it.get("cn").get() as OnnxTensor).floatBuffer.get(cell)
                  return output
                }
              }
            }
          }
      }
  }

  /** The last 8 s heard, 16-bit little-endian PCM, oldest first. */
  /** Smart Turn's verdict on the last 8 s heard, features and all computed here. */
  fun recentTurnProbability(): Float? {
    if (turn == null) return null
    return turnProbability(SmartTurnFeatures.compute(SmartTurnFeatures.fromPcm16(recent.snapshot())))
  }

  /** Smart Turn's probability that the turn is finished, from its `[1, 80, 800]` features. */
  fun turnProbability(features: FloatArray): Float? {
    val session = turn ?: return null
    OnnxTensor.createTensor(ort, FloatBuffer.wrap(features), longArrayOf(1, 80, 800)).use { input ->
      session.run(mapOf(session.inputNames.first() to input)).use {
        return (it.get(0) as OnnxTensor).floatBuffer.get(0)
      }
    }
  }

  /** Starts recognizing what is said, from `preRollMs` before now so the first word is kept. */
  fun beginUtterance(preRollMs: Int) {
    cancelUtterance()
    val client = requireNotNull(speech) { "Voice is not listening." }
    val next = Utterance(client)
    // In window-sized pieces, so the backlog is paced like live audio, only faster.
    val preRoll = recent.tail(preRollMs * SAMPLE_RATE / 1000)
    for (start in preRoll.indices step VAD_WINDOW * 2)
      next.offer(preRoll.copyOfRange(start, minOf(preRoll.size, start + VAD_WINDOW * 2)))
    utterance = next
  }

  /** Ends the utterance and returns its text. */
  suspend fun endUtterance(): String {
    val current = utterance ?: return ""
    utterance = null
    return current.finish()
  }

  fun cancelUtterance() {
    utterance?.cancel()
    utterance = null
  }

  suspend fun stop() {
    val running = synchronized(lock) {
      stopping = true
      loop.also { loop = null }
    }
    cancelUtterance()
    runCatching { recorder?.stop() }
    running?.let { withContext(NonCancellable) { it.cancel(); it.join() } }
    // A start still loading models finds `stopping` and releases what it made itself.
    synchronized(lock) { releaseAll() }
  }

  private fun releaseAll() {
    runCatching { recorder?.stop() }
    runCatching { echo?.release() }
    runCatching { recorder?.release() }
    runCatching { speech?.close() }
    runCatching { vad?.close() }
    runCatching { turn?.close() }
    echo = null
    recorder = null
    speech = null
    vad = null
    turn = null
  }

  /** One turn's audio streaming into speech recognition at real time, which STREAMING needs. */
  private inner class Utterance(client: MlKitSpeechClient) {
    private val pipe = PcmPipe.open()
    private val chunks = Channel<ByteArray>(Channel.UNLIMITED)
    // Live audio is written as it arrives. A backlog (the pre-roll, or audio queued while
    // recognition started) is written at twice real time, so recognition catches up with
    // the speaker instead of staying a pre-roll behind for the whole turn.
    private val sender = scope.launch(Dispatchers.IO) {
      try {
        for (chunk in chunks) {
          pipe.write(chunk, chunk.size)
          if (!chunks.isEmpty) delay(chunk.size * 1000L / 32000 / 2)
        }
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        // Recognition stopped reading (it ended or failed); `text` reports why, and an
        // uncaught error here would end the app.
      } finally {
        runCatching { pipe.finish() }
      }
    }
    // One recognizer serves every turn, and its stop ends whatever it is running, so a turn
    // starts recognizing only once the last one has stopped. Its audio waits in the pipe.
    private val text: Deferred<String> = scope.async(Dispatchers.IO) {
      recognition.withLock {
        client.transcribeStream(pipe) { heard -> if (utterance === this@Utterance) onHeard(heard) }
      }
    }

    fun offer(bytes: ByteArray) {
      if (bytes.isNotEmpty()) chunks.trySend(bytes)
    }

    suspend fun finish(): String {
      chunks.close()
      return try {
        withTimeout(15000) { text.await() }
      } finally {
        cancel()
      }
    }

    fun cancel() {
      chunks.close()
      sender.cancel()
      text.cancel()
      runCatching { pipe.close() }
    }
  }
}

/** The most recent PCM in a fixed ring. */
internal class RecentPcm(private val capacity: Int) {
  private val ring = ShortArray(capacity)
  private var written = 0L

  @Synchronized fun push(samples: ShortArray) {
    for (sample in samples) {
      ring[(written % capacity).toInt()] = sample
      written++
    }
  }

  /** The newest `count` samples (fewer early on) as 16-bit little-endian PCM, oldest first. */
  @Synchronized fun tail(count: Int): ByteArray {
    val length = minOf(count.toLong(), written, capacity.toLong()).toInt()
    val bytes = ByteArray(length * 2)
    val start = written - length
    for (index in 0 until length) {
      val sample = ring[((start + index) % capacity).toInt()].toInt()
      bytes[2 * index] = sample.toByte()
      bytes[2 * index + 1] = (sample shr 8).toByte()
    }
    return bytes
  }

  fun snapshot(): ByteArray = tail(capacity)
}
