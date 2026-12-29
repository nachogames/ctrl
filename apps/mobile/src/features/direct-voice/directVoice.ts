import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  INITIAL_VOICE_MODE_STATE,
  type VoiceLevels,
  type VoiceModeState,
  type VoiceSessionTarget,
} from "@t3tools/client-runtime/voice-mode";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ComposerContextId,
  type OrchestrationMessageContext,
} from "@t3tools/contracts/composerContext";
import {
  TURN_COMPLETE_PROBABILITY,
  createBargeInGate,
  createTurnDetector,
  createVoiceActivity,
} from "@t3tools/shared/endOfTurn";
import {
  SILERO_VAD_MODEL,
  SMART_TURN_MODEL,
  type VoiceModelFile,
} from "@t3tools/shared/voiceModels";
import { requestRecordingPermissionsAsync } from "expo-audio";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { msg } from "gt-react-native";
import { Alert, AppState, Platform } from "react-native";

import { mNow as m } from "../../i18n/currentMessages";
import { uuidv4 } from "../../lib/uuid";
import { directVoiceNative, type DirectVoiceFrame } from "../../native/directVoiceNative";
import { appAtomRegistry } from "../../state/atom-registry";
import { speechEnvironment } from "../../state/speech";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import {
  onVoiceCallAction,
  prepareVoiceCall,
  startVoiceCall,
  stopVoiceCall,
  updateVoiceCall,
  voiceCallSupported,
} from "../voice-mode/voiceCall";
import { setVoiceAudioActive } from "../voice-mode/voiceAudio";
import { voiceMode } from "../voice-mode/voiceMode";
import { replyPlayer } from "./replyPlayer";
import { createLevelSmoother, levelFromRms } from "./voiceLevels";

/** How long a finished turn waits for recognition's final text before using the live text. */
const FINAL_TEXT_WAIT_MS = 150;
/** Audio kept from before speech was detected, so the first word reaches recognition whole. */
const PRE_ROLL_MS = 600;

/** Marks each turn as spoken, so the agent writes a reply meant to be read aloud. */
const VOICE_CONTEXT: OrchestrationMessageContext = {
  version: 1,
  records: [
    {
      version: 1,
      contextId: ComposerContextId.make("voice"),
      // oxlint-disable-next-line t3code/no-untranslated-copy -- never shown; the record is hidden in every client
      label: "Voice",
      kind: "voice",
    },
  ],
};

export interface DirectVoiceState extends VoiceModeState {
  /** Downloading the on-device speech and turn models before the first listen. */
  readonly preparing: boolean;
}

const IDLE: DirectVoiceState = { ...INITIAL_VOICE_MODE_STATE, preparing: false };

/** Direct needs the native listener; binaries built before it, and iOS for now, have none. */
export const directVoiceSupported = directVoiceNative !== null && Platform.OS === "android";

interface Session {
  readonly id: number;
  readonly target: VoiceSessionTarget;
  stop: () => void;
}

/**
 * Direct voice on the phone: a hands-free conversation with a thread's own
 * model. Listening, speech detection, end of turn, and speech-to-text all run
 * on the phone; each turn is sent to the thread, and its replies are read
 * aloud with the environment's chosen voice. One conversation app-wide.
 */
class DirectVoice {
  #state: DirectVoiceState = IDLE;
  #listeners = new Set<() => void>();
  #levelListeners = new Set<(levels: VoiceLevels) => void>();
  #session: Session | null = null;
  #nextId = 0;

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  readonly getState = (): DirectVoiceState => this.#state;

  /** Microphone and reply loudness on the web voice's dB scale, about 30 times a second. */
  readonly subscribeLevels = (listener: (levels: VoiceLevels) => void) => {
    this.#levelListeners.add(listener);
    return () => {
      this.#levelListeners.delete(listener);
      listener({ microphone: 0, speaker: 0 });
    };
  };

  isActiveFor(target: VoiceSessionTarget): boolean {
    const current = this.#state.target;
    return (
      this.#state.phase !== "idle" &&
      current !== null &&
      current.environmentId === target.environmentId &&
      current.threadId === target.threadId
    );
  }

  readonly stop = () => {
    const session = this.#session;
    this.#session = null;
    session?.stop();
    this.#set(IDLE);
  };

  readonly toggleMuted = () => {
    if (this.#state.phase === "idle") return;
    this.#set({ ...this.#state, muted: !this.#state.muted });
  };

  /** Starts listening on `target`; a conversation on another thread moves here. */
  async start(target: VoiceSessionTarget): Promise<void> {
    this.stop();
    const native = directVoiceNative;
    if (native === null) return;
    // Codex voice and Direct share the microphone.
    if (voiceMode.getState().phase !== "idle") voiceMode.stop();
    const id = this.#nextId++;
    let stopped = false;
    let unsubscribe: (() => void) | null = null;
    const session: Session = {
      id,
      target,
      stop: () => {
        stopped = true;
        unsubscribe?.();
        replyPlayer.stop();
        void native.stopDirectVoice().catch(() => undefined);
      },
    };
    this.#session = session;
    const current = () => this.#session === session && !stopped;
    this.#set({ ...IDLE, phase: "connecting", target, preparing: true });
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) throw new Error(m(msg("Allow microphone access to talk.")));
      const speech = await native.prepare(1_000_000 + id);
      const vadModel = await ensureModel(SILERO_VAD_MODEL);
      // Without the turn model, turns end on a fixed pause instead.
      const turnModel = await ensureModel(SMART_TURN_MODEL).catch(() => null);
      if (!current()) return;
      await native.startDirectVoice(vadModel, turnModel, speech.locale, speech.mode);
      if (!current()) {
        void native.stopDirectVoice();
        return;
      }
      unsubscribe = this.#listen(session, turnModel !== null);
      replyPlayer.reset();
      const environmentId = EnvironmentId.make(target.environmentId);
      void replyPlayer.prepare(environmentId).then((onPhone) => {
        if (onPhone) return;
        // Loads the environment's voice while the user talks, so the first reply skips its cold start.
        void runAtomCommand(
          appAtomRegistry,
          speechEnvironment.synthesize,
          // oxlint-disable-next-line t3code/no-untranslated-copy -- synthesized to warm the voice, never played
          { environmentId, input: { text: "Okay." } },
          { reportFailure: false },
        );
      });
      this.#set({ ...this.#state, phase: "active", preparing: false });
    } catch (error) {
      if (!current()) return;
      this.#session = null;
      session.stop();
      this.#set({
        ...IDLE,
        target,
        error:
          error instanceof Error && error.message
            ? error.message
            : m(msg("Voice could not start.")),
      });
    }
  }

  /** Dismisses a finished conversation's error. */
  dismiss() {
    if (this.#state.phase === "idle") this.#set(IDLE);
  }

  #listen(session: Session, smartTurn: boolean): () => void {
    const native = directVoiceNative!;
    const activity = createVoiceActivity();
    const microphone = createLevelSmoother();
    const newTurn = () => {
      const turn = {
        started: false,
        ended: false,
        gate: createBargeInGate(),
        detector: createTurnDetector(
          smartTurn ? { check: (pause: number) => void checkTurn(turn, pause) } : undefined,
        ),
      };
      return turn;
    };
    type Turn = ReturnType<typeof newTurn>;
    let turn = newTurn();
    let wasMuted = false;
    /** The live recognition text of the current turn, a fallback when the final text is slow. */
    let heardSoFar = "";

    const finish = (ended: Turn) => {
      if (ended.ended) return;
      ended.ended = true;
      if (turn === ended) turn = newTurn();
      const final = native.endDirectUtterance().catch(() => "");
      const partial = heardSoFar;
      heardSoFar = "";
      // Recognition can take a second or more to settle its final text; the live text is
      // nearly always the same by now, so a slow final never holds the turn back.
      const text = partial
        ? Promise.race([
            final,
            new Promise<string>((resolve) =>
              setTimeout(() => resolve(partial), FINAL_TEXT_WAIT_MS),
            ),
          ])
        : final;
      // A failed or empty final falls back to the live text rather than dropping the turn.
      void text.then((settled) => {
        const heard = settled.trim() ? settled : partial;
        if (this.#session !== session || !heard.trim()) return;
        this.#heard(heard.trim());
        replyPlayer.listenToReply();
        void this.#send(session.target, heard.trim());
      });
    };

    // Smart Turn on the last 8 s, computed natively: the same features in JS took ~2 s a check.
    const checkTurn = async (asked: Turn, pause: number) => {
      const probability = await native.directRecentTurnProbability().catch(() => null);
      if (asked !== turn || probability === null) return;
      if (asked.detector.verdict(pause, probability >= TURN_COMPLETE_PROBABILITY).endOfTurn)
        finish(asked);
    };

    const onFrame = (frame: DirectVoiceFrame) => {
      const muted = this.#state.muted;
      const frameActivity = activity.accept(frame.probability);
      const levels = {
        microphone: muted ? 0 : microphone.next(levelFromRms(frame.rms)),
        speaker: replyPlayer.level(),
      };
      for (const listener of this.#levelListeners) listener(levels);
      if (muted) {
        if (!wasMuted && turn.started) native.cancelDirectUtterance();
        if (!wasMuted) {
          turn = newTurn();
          // What was heard before muting was cancelled; it must never be sent.
          heardSoFar = "";
        }
        wasMuted = true;
        return;
      }
      wasMuted = false;
      const heard = turn.gate.accept(frameActivity, replyPlayer.isSpeaking(), frame.atMs);
      if (heard && !turn.started) {
        turn.started = true;
        // Barge-in: talking over a reply silences it and stops the agent writing the rest,
        // so the next turn answers what was just said instead of queueing behind it.
        if (replyPlayer.isSpeaking()) {
          void this.#interrupt(session.target);
          replyPlayer.bargeIn();
        }
        heardSoFar = "";
        native.beginDirectUtterance(PRE_ROLL_MS);
      }
      if (turn.detector.push(heard, frame.atMs).endOfTurn) finish(turn);
    };

    const showReply = replyPlayer.subscribe(() => {
      const reply = replyPlayer.spokenCaption();
      const heard = this.#state.captions.find((caption) => caption.role === "user");
      this.#set({
        ...this.#state,
        captions: [
          ...(heard ? [heard] : []),
          ...(reply ? [{ role: "assistant" as const, text: reply, final: true }] : []),
        ],
      });
    });
    const frames = native.addListener("onDirectVoiceFrame", onFrame);
    // What on-device recognition has heard so far in this turn, shown as the user talks.
    const partials = native.addListener("onDirectVoiceHeard", ({ text }) => {
      if (this.#session !== session || !text) return;
      heardSoFar = text;
      replyPlayer.clearCaption();
      this.#set({ ...this.#state, captions: [{ role: "user", text, final: false }] });
    });
    const ended = native.addListener("onDirectVoiceStopped", ({ error }) => {
      if (this.#session !== session) return;
      this.stop();
      this.#set({
        ...IDLE,
        target: session.target,
        error: error ?? m(msg("The microphone stopped.")),
      });
    });
    return () => {
      showReply();
      frames.remove();
      partials.remove();
      ended.remove();
    };
  }

  #heard(text: string) {
    replyPlayer.clearCaption();
    this.#set({ ...this.#state, captions: [{ role: "user", text, final: true }] });
  }

  async #send(target: VoiceSessionTarget, text: string) {
    const environmentId = EnvironmentId.make(target.environmentId);
    const threadId = ThreadId.make(target.threadId);
    const thread = appAtomRegistry.get(
      environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
    );
    if (thread === null) return;
    const result = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.startTurn,
      {
        environmentId,
        input: {
          creationSource: "mobile",
          threadId,
          message: {
            messageId: MessageId.make(uuidv4()),
            role: "user",
            text,
            attachments: [],
            context: VOICE_CONTEXT,
          },
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          createdAt: new Date().toISOString(),
        },
      },
      { reportFailure: false },
    );
    if (result._tag !== "Success") console.warn("[voice] Could not send a spoken turn.");
  }

  async #interrupt(target: VoiceSessionTarget) {
    const environmentId = EnvironmentId.make(target.environmentId);
    const threadId = ThreadId.make(target.threadId);
    const thread = appAtomRegistry.get(
      environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
    );
    const run = thread?.latestRun;
    if (!run || run.completedAt !== null || run.turnEnded === true) return;
    await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.interruptTurn,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    );
  }

  #set(next: DirectVoiceState) {
    if (next === this.#state) return;
    this.#state = next;
    for (const listener of this.#listeners) listener();
  }
}

function ensureModel(model: VoiceModelFile): Promise<string> {
  return directVoiceNative!.ensureVoiceModel(model.name, model.url, model.sha256, model.bytes);
}

export const directVoice = new DirectVoice();

function callerFor(target: VoiceSessionTarget): string {
  const environmentId = EnvironmentId.make(target.environmentId);
  const threadId = ThreadId.make(target.threadId);
  const settings = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId));
  if (settings?.home.threadId === threadId) return "Shift";
  const thread = appAtomRegistry.get(
    environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
  );
  return thread?.title || m(msg("Voice conversation"));
}

function callStatus(state: DirectVoiceState): string {
  if (state.phase !== "active")
    return m(state.preparing ? msg("Preparing voice…") : msg("Connecting…"));
  return m(state.muted ? msg("Muted") : msg("Listening"));
}

const KEEP_AWAKE_TAG = "direct-voice";
let inCall = false;
let previousStatus: string | null = null;
let keepAwake: Promise<void> | null = null;

// Runs like a phone call: an ongoing call notification keeps the microphone in the background.
directVoice.subscribe(() => {
  const state = directVoice.getState();
  if (state.phase === "idle") {
    previousStatus = null;
    if (inCall) {
      inCall = false;
      stopVoiceCall();
      setVoiceAudioActive(false).catch(() => undefined);
    }
    const activation = keepAwake;
    keepAwake = null;
    activation?.then(() => deactivateKeepAwake(KEEP_AWAKE_TAG)).catch(() => undefined);
    if (state.error) {
      directVoice.dismiss();
      Alert.alert(m(msg("Voice conversation failed")), state.error);
    }
    return;
  }
  const status = callStatus(state);
  if (state.phase === "active" && !inCall && state.target !== null) {
    inCall = true;
    setVoiceAudioActive(true).catch(() => undefined);
    startVoiceCall({ caller: callerFor(state.target), status, muted: state.muted });
    void prepareVoiceCall();
  } else if (inCall && status !== previousStatus) {
    updateVoiceCall({ status, muted: state.muted });
  }
  previousStatus = status;
  if (!voiceCallSupported && !keepAwake)
    keepAwake = activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined);
});

onVoiceCallAction((action) => {
  if (directVoice.getState().phase === "idle") return;
  if (action === "end") directVoice.stop();
  else directVoice.toggleMuted();
});

voiceMode.subscribe(() => {
  if (voiceMode.getState().phase !== "idle" && directVoice.getState().phase !== "idle")
    directVoice.stop();
});

AppState.addEventListener("change", (state) => {
  if (state === "background" && !voiceCallSupported) directVoice.stop();
});
