import { VoiceInputController, type VoiceInputState } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";

import { createStreamingDictation } from "../dictation/streamingDictation";

const DRAFT = {
  ownerKey: "screen-companion",
  text: "",
  selection: { start: 0, end: 0 },
  revision: 0,
};

/**
 * One push-to-talk recording for the screen companion: `finish` stops it and
 * resolves to what was said, or "" when nothing was heard or it failed.
 */
export function startCompanionDictation(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId;
  /** Live words while the user is still talking; the final transcript can differ. */
  readonly onPartial: (text: string) => void;
}) {
  let transcript = "";
  let settle: ((text: string) => void) | null = null;
  const done = new Promise<string>((resolve) => {
    settle = resolve;
  });
  let controller: VoiceInputController | null = null;
  const streaming = createStreamingDictation({
    registry: input.registry,
    resolveEnvironmentId: () => input.environmentId,
    interrupt: (message) => void controller?.interruptRecording(message),
    finishedAtLimit: (uri) =>
      void controller?.handleRecorderStatus({
        isFinished: true,
        hasError: false,
        error: null,
        url: uri,
      }),
    rewriteTranscript: (text) => text,
    showPartial: input.onPartial,
    handsFree: () => false,
    voiceThreadId: () => null,
    onSpeechStart: () => {},
    playback: () => false,
    onEndOfTurn: () => {},
  });
  let started = false;
  controller = new VoiceInputController({
    ...streaming.dependencies,
    readDraft: () => DRAFT,
    commitDraft: (text) => {
      transcript = text.trim();
    },
    onStateChange: (state: VoiceInputState) => {
      streaming.settle(state);
      if (state.phase !== "idle" && state.phase !== "error") {
        started = true;
        return;
      }
      if (started || state.phase === "error") settle?.(state.phase === "error" ? "" : transcript);
    },
  });
  void controller.start();
  return {
    finish: (): Promise<string> => {
      void controller?.stop();
      return done.finally(() => controller?.dispose());
    },
    cancel: () => {
      controller?.cancel();
      controller?.dispose();
      settle?.("");
    },
  };
}
