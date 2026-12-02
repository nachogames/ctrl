package expo.modules.ctrlvoicecall

import android.os.Bundle
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class CtrlVoiceCallModule : Module() {
  private var observer: ((String) -> Unit)? = null

  override fun definition() = ModuleDefinition {
    Name("CtrlVoiceCall")

    Events("onAction")

    OnStartObserving("onAction") {
      val listener: (String) -> Unit = { action ->
        // A JS reload can retire this module before it stops observing; never crash the call on it.
        runCatching { sendEvent("onAction", Bundle().apply { putString("action", action) }) }
      }
      VoiceCallService.onAction = listener
      observer = listener
    }

    OnStopObserving("onAction") {
      if (VoiceCallService.onAction === observer) VoiceCallService.onAction = null
      observer = null
    }

    OnDestroy {
      if (VoiceCallService.onAction === observer) VoiceCallService.onAction = null
      observer = null
    }

    Function("start") { caller: String, title: String, status: String, muted: Boolean ->
      appContext.reactContext?.let { VoiceCallService.start(it, caller, title, status, muted) }
    }

    Function("update") { status: String, muted: Boolean ->
      appContext.reactContext?.let { VoiceCallService.update(it, status, muted) }
    }

    Function("stop") {
      appContext.reactContext?.let { VoiceCallService.stop(it) }
    }
  }
}
