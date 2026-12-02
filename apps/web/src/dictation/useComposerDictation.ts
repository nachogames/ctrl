import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  VoiceInputController,
  voiceInputBlocksSubmission,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";
import { useNavigate } from "@tanstack/react-router";
import { use, useEffect, useLayoutEffect, useRef, useState } from "react";

import { toastManager } from "../components/ui/toast";
import {
  dictationEnvironment,
  useDictationEnvironmentId,
  useDictationState,
} from "../state/dictation";
import { createStreamingDictation } from "./streamingDictation";

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

type DraftSelection = { readonly start: number; readonly end: number };

type ComposerDictationInput = Parameters<typeof useComposerDictation>[0] & {
  readonly environmentId: EnvironmentId | null;
  readonly modelLoaded: boolean;
};

/** Wires a controller to the composer's latest input, read when callbacks run. */
function createComposerDictationController(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly initial: ComposerDictationInput;
  readonly setState: (state: VoiceInputState) => void;
}) {
  // The controller owns these so the hook never hands it a ref during render.
  const latest = { current: input.initial };
  const committed = { current: false };
  let controller: VoiceInputController | null = null;
  const streaming = createStreamingDictation({
    registry: input.registry,
    resolveEnvironmentId: () => latest.current.environmentId,
    interrupt: (message) => void controller?.interruptRecording(message),
    rewriteTranscript: (text) => latest.current.rewriteTranscript(text),
    showPartial: (text) => latest.current.showLiveText(text),
    handsFree: () => latest.current.handsFree?.() ?? false,
    voiceThreadId: () => latest.current.voiceThreadId?.() ?? null,
    onSpeechStart: () => latest.current.onSpeechStart?.(),
    playback: () => latest.current.playback?.() ?? false,
    onEndOfTurn: (at) => latest.current.onEndOfTurn?.(at),
    finishedAtLimit: (uri) =>
      void controller?.handleRecorderStatus({
        isFinished: true,
        hasError: false,
        error: null,
        url: uri,
      }),
  });
  const created = new VoiceInputController({
    ...streaming.dependencies,
    readDraft: () => {
      const draft = latest.current.readDraft();
      return draft && { ...draft, ownerKey: latest.current.ownerKey, revision: 0 };
    },
    commitDraft: (text, selection, inserted) => {
      committed.current = true;
      latest.current.commitDraft(text, selection, inserted);
    },
    // Render first, so the UI follows the controller even if cleanup throws.
    onStateChange: (next) => {
      input.setState(next);
      streaming.settle(next);
    },
  });
  controller = created;
  return {
    controller: created,
    level: streaming.level,
    capturedAudio: streaming.capturedAudio,
    setLatest: (next: ComposerDictationInput) => {
      latest.current = next;
    },
    /** True once after a transcript was committed. */
    takeCommitted: () => {
      const was = committed.current;
      committed.current = false;
      return was;
    },
  };
}

/**
 * Dictation for one composer. Audio streams to the environment picked by
 * `useDictationEnvironmentId`, and the transcript lands at the selection the
 * draft had when recording started. The draft is frozen while `active`, so the
 * composer should block submission and editing until it clears.
 */
export function useComposerDictation(input: {
  /** Identifies the text being dictated into; a change cancels a running dictation. */
  readonly ownerKey: string;
  readonly draftEnvironmentId: EnvironmentId | null;
  readonly readDraft: () => { readonly text: string; readonly selection: DraftSelection } | null;
  /** `inserted` is where the transcript landed in `text`. */
  readonly commitDraft: (text: string, selection: DraftSelection, inserted: DraftSelection) => void;
  /** Applied to the transcript before insertion; read when the transcript arrives. */
  readonly rewriteTranscript: (text: string) => string;
  /** Runs once the editor is unfrozen after a transcript was inserted. */
  readonly onCommitted: () => void;
  /**
   * Shows what has been heard so far where the transcript will land, while the
   * user speaks; "" clears it. Called only when the text changes.
   */
  readonly showLiveText: (text: string) => void;
  /** Read as each dictation starts: let the environment end the turn when the user stops. */
  readonly handsFree?: () => boolean;
  /** Hands-free: the thread this turn talks to, so a live voice front can hear it as it is spoken. */
  readonly voiceThreadId?: () => ThreadId | null;
  /** Hands-free: the user started speaking. */
  readonly onSpeechStart?: () => void;
  /** Hands-free: a spoken reply is playing, so speech must be clearer to count as the user's. */
  readonly playback?: () => boolean;
  /** Hands-free: the user stopped long enough that the turn is over, at `performance.now()` `at`. */
  readonly onEndOfTurn?: (at: number) => void;
  /** Errors not worth a toast, such as a hands-free turn with no words in it. */
  readonly quietError?: (error: string) => boolean;
}) {
  const registry = use(RegistryContext);
  const navigate = useNavigate();
  const environmentId = useDictationEnvironmentId(input.draftEnvironmentId);
  const { state: environmentState } = useDictationState(environmentId);
  const modelLoaded = environmentState?.loadedModel != null;
  const latest = useRef({ ...input, environmentId, modelLoaded });
  const [state, setState] = useState(IDLE_STATE);
  const [{ controller, level, capturedAudio, setLatest, takeCommitted }] = useState(() =>
    createComposerDictationController({
      registry,
      initial: { ...input, environmentId, modelLoaded },
      setState,
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed inputs to the hook's ref and the dictation controller, read from its callbacks
  useLayoutEffect(() => {
    latest.current = { ...input, environmentId, modelLoaded };
    setLatest(latest.current);
  });

  const ownerKey = useRef(input.ownerKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the dictation controller its owner changed so it drops the old recording
  useEffect(() => {
    if (ownerKey.current === input.ownerKey) return;
    ownerKey.current = input.ownerKey;
    controller.ownerChanged();
  }, [controller, input.ownerKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- disposes the dictation controller and its microphone on unmount
  useEffect(() => () => controller.dispose(), [controller]);

  // The editor is enabled again by the time this parent effect runs.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- calls onCommitted after the commit renders, once the editor is enabled again
  useEffect(() => {
    if (state.phase !== "idle" || !takeCommitted()) return;
    latest.current.onCommitted();
  }, [state.phase, takeCommitted]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows the error toast and resets the dictation controller
  useEffect(() => {
    if (state.phase !== "error" || state.error === null) return;
    if (!latest.current.quietError?.(state.error))
      toastManager.add({ type: "error", title: state.error });
    controller.cancel();
  }, [controller, state]);

  // The React Compiler keeps this stable across renders, so callers can run it from an
  // effect keyed only on focus.
  const warm = () => {
    const { environmentId: target, modelLoaded: loaded } = latest.current;
    if (target === null || loaded) return;
    void runAtomCommand(
      registry,
      dictationEnvironment.warm,
      { environmentId: target, input: {} },
      { reportFailure: false },
    );
  };

  const openSettings = () =>
    void navigate({
      to: "/settings/integrations",
      hash: "dictation",
      search: { machine: latest.current.draftEnvironmentId ?? undefined },
      state: { settingsTargetHighlight: true },
    });

  return {
    state,
    environmentId,
    /** Microphone level for recording visuals; subscribe instead of rendering it. */
    level,
    /** True while dictation can still change the draft. */
    active: voiceInputBlocksSubmission(state),
    /** The controller's phase right now, ahead of the next render. */
    readPhase: () => controller.currentState.phase,
    /** True once this dictation has captured audio, which starts before recording does. */
    capturedAudio,
    /** Starts recording, or opens Dictation settings when no environment can transcribe. */
    start: () => {
      if (latest.current.environmentId === null) {
        openSettings();
        return;
      }
      void controller.start();
    },
    /**
     * Starts loading the speech model if it is not loaded yet, so a dictation
     * that follows soon does not wait for it. Call when the composer gains focus.
     */
    warm,
    /** Stops recording and inserts the transcript; while preparing, as soon as recording starts. */
    stop: () => void controller.stop(),
    cancel: () => controller.cancel(),
  };
}

export type ComposerDictation = ReturnType<typeof useComposerDictation>;
