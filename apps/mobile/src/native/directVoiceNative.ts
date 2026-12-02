import { requireOptionalNativeModule } from "expo";

/** One 32 ms microphone window: Silero's speech probability and the window's RMS (0 to 1). */
export interface DirectVoiceFrame {
  readonly probability: number;
  readonly rms: number;
  /** Audio time since listening started. */
  readonly atMs: number;
}

interface Subscription {
  remove(): void;
}

/** Direct voice's native half: the microphone, Silero VAD, Smart Turn, and on-device speech. */
interface DirectVoiceModule {
  prepare(id: number): Promise<{ readonly locale: string; readonly mode: number }>;
  ensureVoiceModel(name: string, url: string, sha256: string, bytes: number): Promise<string>;
  startDirectVoice(
    vadModel: string,
    turnModel: string | null,
    locale: string,
    mode: number,
  ): Promise<void>;
  stopDirectVoice(): Promise<void>;
  beginDirectUtterance(preRollMs: number): void;
  cancelDirectUtterance(): void;
  endDirectUtterance(): Promise<string>;
  /** Smart Turn's probability that the turn is finished, from the last 8 s heard. */
  directRecentTurnProbability(): Promise<number | null>;
  /**
   * Queues one reply sentence from a voice service; it plays after the ones before it, as
   * its audio arrives. `audioPath` null: the body streams raw 24 kHz PCM; otherwise the
   * reply is JSON with base64 WAV or PCM at that path.
   */
  enqueueReplyFetch(
    id: number,
    url: string,
    headers: Record<string, string>,
    body: string,
    audioPath: ReadonlyArray<string | number> | null,
  ): void;
  /** Queues one reply sentence already synthesized, as base64 WAV. */
  enqueueReplyWav(id: number, base64: string): void;
  /** Silences the reply and drops every queued sentence. */
  stopReplyAudio(): void;
  /** RMS of the reply audio playing now, 0 to 1. */
  replyAudioLevel(): number;
  addListener(
    event: "onReplyClip",
    listener: (event: {
      readonly id: number;
      readonly state: "started" | "ended" | "failed";
      /** The voice service's HTTP status; -1 when it could not be reached. */
      readonly status: number | null;
    }) => void,
  ): Subscription;
  addListener(event: "onReplyIdle", listener: () => void): Subscription;
  addListener(
    event: "onDirectVoiceFrame",
    listener: (frame: DirectVoiceFrame) => void,
  ): Subscription;
  addListener(
    event: "onDirectVoiceHeard",
    listener: (event: { readonly text: string }) => void,
  ): Subscription;
  addListener(
    event: "onDirectVoiceStopped",
    listener: (event: { readonly error: string | null }) => void,
  ): Subscription;
}

const native = requireOptionalNativeModule<Partial<DirectVoiceModule>>("T3VoiceTranscription");

/** Null on binaries built before Direct voice, and on platforms without it yet. */
export const directVoiceNative: DirectVoiceModule | null =
  native?.startDirectVoice !== undefined ? (native as DirectVoiceModule) : null;
