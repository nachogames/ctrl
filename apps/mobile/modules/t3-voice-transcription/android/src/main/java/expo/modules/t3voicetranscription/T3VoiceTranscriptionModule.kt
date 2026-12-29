package expo.modules.t3voicetranscription

import android.content.res.Resources
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import expo.modules.kotlin.typedarray.Float32Array
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class T3VoiceTranscriptionModule : Module() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val lock = Any()
  private var operation: Pair<Int, Job>? = null
  private val recorders = ConcurrentHashMap<String, LiveVoiceRecorder>()
  private var direct: DirectVoiceListener? = null
  private var reply: ReplyAudio? = null

  private fun replyAudio(): ReplyAudio = synchronized(lock) {
    reply ?: ReplyAudio(
      scope,
      onClip = { id, state, status ->
        runCatching {
          sendEvent("onReplyClip", mapOf("id" to id, "state" to state, "status" to status))
        }
      },
      onIdle = { runCatching { sendEvent("onReplyIdle", mapOf<String, Any>()) } }
    ).also { reply = it }
  }

  override fun definition() = ModuleDefinition {
    Name("T3VoiceTranscription")

    defineDecodeRecording()

    AsyncFunction("checkAvailability").Coroutine<Boolean> {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        false
      } else {
        withContext(Dispatchers.IO) {
          val context = requireNotNull(appContext.reactContext)
          val locale = speechLocale(Resources.getSystem().configuration.locales[0])
          isGoogleVoiceTranscriptionSupported(locale) { candidate, mode ->
            MlKitSpeechClient(context, candidate, mode)
          }
        }
      }
    }

    AsyncFunction("prepare") { id: Int, promise: Promise ->
      runOperation(id, promise, "preparation-failed") {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
          throw VoiceTranscriptionException(
            "unavailable",
            "Voice transcription requires Android 12 or later."
          )
        }
        val context = requireNotNull(appContext.reactContext)
        val locale = speechLocale(Resources.getSystem().configuration.locales[0])
        val (selectedLocale, mode) = prepareGoogleVoiceTranscription(locale) { candidate, mode ->
          MlKitSpeechClient(context, candidate, mode)
        }
        mapOf("locale" to selectedLocale.toLanguageTag(), "mode" to mode)
      }
    }

    AsyncFunction("transcribe") {
        id: Int,
        uri: String,
        language: String,
        mode: Int,
        promise: Promise
      ->
      runOperation(id, promise, "transcription-failed") {
        val context = requireNotNull(appContext.reactContext)
        val locale = Locale.forLanguageTag(language)
        withRecordedPcm(context, uri) { pcm ->
          transcribeWithBasicFallback(context, locale, mode) { it.transcribePcm(pcm) }
        }
      }
    }

    AsyncFunction("startLive") {
        id: Int,
        uri: String,
        language: String,
        mode: Int,
        promise: Promise
      ->
      runOperation(id, promise, "transcription-failed") {
        val recorder = recorders.values.firstOrNull { it.uri == uri }
          ?: error("The voice recording is no longer available.")
        val context = requireNotNull(appContext.reactContext)
        val locale = Locale.forLanguageTag(language)
        recorder.transcribe(uri) { capture ->
          transcribeWithBasicFallback(context, locale, mode) { it.transcribeLive(capture) }
        }
      }
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      defineLiveRecorder()
      defineDirectVoice()
    }

    AsyncFunction("cancel") { id: Int, promise: Promise ->
      scope.launch {
        val job = synchronized(lock) { operation?.takeIf { it.first == id }?.second }
        job?.cancelAndJoin()
        promise.resolve(null)
      }
    }

    OnDestroy {
      recorders.values.toList().forEach { it.sharedObjectDidRelease() }
      // Its own scope: `scope` is cancelled next, which would drop the stop before it runs.
      direct?.let { listener -> CoroutineScope(Dispatchers.IO).launch { listener.stop() } }
      reply?.release()
      scope.cancel()
    }
  }

  private fun ModuleDefinitionBuilder.defineDecodeRecording() {
    AsyncFunction("decodeRecording").Coroutine { uri: String ->
      val context = requireNotNull(appContext.reactContext)
      withContext(Dispatchers.IO) {
        require(android.net.Uri.parse(uri).scheme == "file") { "Expected a local recording." }
        withRecordedPcm(context, uri) { pcm -> pcm.readBytes() }
      }
    }
  }

  @androidx.annotation.RequiresApi(31)
  private fun ModuleDefinitionBuilder.defineDirectVoice() {
    Events(
      "onDirectVoiceFrame",
      "onDirectVoiceHeard",
      "onDirectVoiceStopped",
      "onReplyClip",
      "onReplyIdle"
    )

    // A reply sentence from a voice service; `audioPath` null means the body streams raw 24 kHz PCM.
    Function("enqueueReplyFetch") {
        id: Int,
        url: String,
        headers: Map<String, String>,
        body: String,
        audioPath: List<Any>?
      ->
      replyAudio().enqueue(
        id,
        ReplySource.Fetch(
          url,
          headers,
          body,
          audioPath?.map { if (it is Double) it.toInt() else it }
        )
      )
    }

    Function("enqueueReplyWav") { id: Int, base64: String ->
      replyAudio().enqueue(id, ReplySource.Wav(android.util.Base64.decode(base64, android.util.Base64.DEFAULT)))
    }

    Function("stopReplyAudio") { -> reply?.stop() }

    Function("replyAudioLevel") { -> (reply?.level() ?: 0f).toDouble() }

    AsyncFunction("ensureVoiceModel").Coroutine {
        name: String,
        url: String,
        sha256: String,
        bytes: Double
      ->
      val context = requireNotNull(appContext.reactContext)
      withContext(Dispatchers.IO) {
        VoiceModelStore.ensure(
          java.io.File(context.filesDir, "voice-models"),
          name,
          url,
          sha256,
          bytes.toLong()
        )
      }
    }

    AsyncFunction("startDirectVoice").Coroutine {
        vadModel: String,
        turnModel: String?,
        locale: String,
        mode: Int
      ->
      val context = requireNotNull(appContext.reactContext)
      withContext(Dispatchers.IO) {
        direct?.stop()
        val listener = DirectVoiceListener(
          context,
          scope,
          onFrame = { probability, rms, atMs ->
            sendEvent(
              "onDirectVoiceFrame",
              mapOf("probability" to probability, "rms" to rms, "atMs" to atMs)
            )
          },
          onHeard = { text -> sendEvent("onDirectVoiceHeard", mapOf("text" to text)) },
          onStopped = { message -> sendEvent("onDirectVoiceStopped", mapOf("error" to message)) }
        )
        direct = listener
        try {
          listener.start(vadModel, turnModel, locale, mode)
        } catch (error: Throwable) {
          // A newer start may already own `direct`; clearing it would orphan that microphone.
          if (direct === listener) direct = null
          listener.stop()
          throw error
        }
      }
    }

    AsyncFunction("stopDirectVoice").Coroutine { ->
      val listener = direct
      direct = null
      listener?.stop()
    }

    Function("beginDirectUtterance") { preRollMs: Int -> direct?.beginUtterance(preRollMs) }

    Function("cancelDirectUtterance") { -> direct?.cancelUtterance() }

    AsyncFunction("endDirectUtterance").Coroutine { ->
      direct?.endUtterance() ?: ""
    }

    AsyncFunction("directRecentTurnProbability").Coroutine { ->
      withContext(Dispatchers.Default) { direct?.recentTurnProbability()?.toDouble() }
    }
  }

  private fun ModuleDefinitionBuilder.defineLiveRecorder() {
    Class(LiveVoiceRecorder::class) {
      Constructor {
        check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
        LiveVoiceRecorder(requireNotNull(appContext.reactContext), appContext, scope) {
          recorders.remove(it)
        }.also { recorders[it.id] = it }
      }
      Property("uri") { recorder -> recorder.uri }
      AsyncFunction("prepareToRecordAsync") Coroutine { recorder: LiveVoiceRecorder ->
        withContext(Dispatchers.IO) { recorder.prepare() }
      }
      Function("record") { recorder: LiveVoiceRecorder -> recorder.record() }
      AsyncFunction("stop") Coroutine { recorder: LiveVoiceRecorder -> recorder.stop() }
      Function("getStatus") { recorder: LiveVoiceRecorder -> recorder.status() }
      Function("getAvailableInputs") { recorder: LiveVoiceRecorder -> recorder.inputs() }
      AsyncFunction("setInput") Coroutine { recorder: LiveVoiceRecorder, uid: String ->
        recorder.setInput(uid)
      }
      Function("cancelInputSelection") { recorder: LiveVoiceRecorder ->
        recorder.cancelInputSelection()
      }
    }
  }

  private fun runOperation(
    id: Int,
    promise: Promise,
    errorCode: String,
    block: suspend () -> Any?
  ) {
    var result: Result<Any?>? = null
    val job = scope.launch(start = CoroutineStart.LAZY) {
      result = runCatching { block() }
    }
    synchronized(lock) {
      if (operation != null) {
        job.cancel()
        promise.reject("busy", "Another voice transcription is already active.", null)
        return
      }
      operation = id to job
    }
    job.invokeOnCompletion { cause ->
      synchronized(lock) { if (operation?.first == id) operation = null }
      val outcome = cause?.let { Result.failure<Any?>(it) } ?: result
        ?: Result.failure(CancellationException("Voice transcription was cancelled."))
      outcome.fold(
        onSuccess = { promise.resolve(it) },
        onFailure = { error ->
          val code = voiceTranscriptionErrorCode(error, errorCode)
          promise.reject(code, error.message, error)
        }
      )
    }
    job.start()
  }
}
