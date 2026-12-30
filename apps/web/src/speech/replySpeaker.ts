import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { spokenOpening } from "@t3tools/client-runtime/spoken-opening";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { speechEnvironment } from "../state/speech";

interface Pending {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId;
  readonly messageId: string;
  readonly text: string;
}

/** A sentence that has started or will start playing, in `performance.now()` milliseconds. */
export type PlayedSentence = {
  readonly messageId: string;
  readonly text: string;
  readonly startsAt: number;
  readonly durationMs: number;
};

export function decodeBase64(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

// The microphone level's scale (pcmProcessor.worklet.ts), so both sides of a waveform match.
const LEVEL_FLOOR_DB = -60;
const LEVEL_ATTACK = 0.6;
const LEVEL_RELEASE = 0.2;
// Synthesized replies arrive normalized, far louder than a voice reaching the microphone.
const REPLY_HEADROOM_DB = 12;

class ReplySpeaker {
  #context: AudioContext | null = null;
  #output: AnalyserNode | null = null;
  #samples: Float32Array<ArrayBuffer> | null = null;
  #level = 0;
  #generation = 0;
  #queue: Pending[] = [];
  #pumping = false;
  #playheadEnd = 0;
  #sources = new Set<AudioBufferSourceNode>();
  #speaking = false;
  #listeners = new Set<() => void>();
  #playListeners = new Set<(sentence: PlayedSentence) => void>();
  /** Per message: how many opening sentences were queued, and whether it is finished. */
  #messages = new Map<string, { queued: number; done: boolean }>();
  #warnedFailure = false;
  /** The agent reply being read so far, for a caption. */
  #caption = { messageId: "", text: "" };
  /** `performance.now()` marks of the latest voice turn, for one latency line in the console. */
  #timing: { endOfSpeech: number; sent: number; firstText: number | null } | null = null;

  /** A voice turn was sent; logs how long until its reply is first heard. */
  timeTurn(endOfSpeechAt: number | null) {
    const sent = performance.now();
    this.#timing = { endOfSpeech: endOfSpeechAt ?? sent, sent, firstText: null };
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** Reports each sentence as its audio is scheduled, with when it starts and how long it lasts. */
  readonly onPlay = (listener: (sentence: PlayedSentence) => void) => {
    this.#playListeners.add(listener);
    return () => void this.#playListeners.delete(listener);
  };

  readonly isSpeaking = () => this.#speaking;

  /** How loud the reply playing now is, 0 to 1, smoothed like the microphone level. */
  readonly level = () => {
    if (!this.#speaking || this.#output === null || this.#samples === null) {
      this.#level = 0;
      return 0;
    }
    this.#output.getFloatTimeDomainData(this.#samples);
    let squares = 0;
    for (const sample of this.#samples) squares += sample * sample;
    const rms = Math.sqrt(squares / this.#samples.length);
    const db = rms > 0 ? 20 * Math.log10(rms) - REPLY_HEADROOM_DB : LEVEL_FLOOR_DB;
    const target = Math.max(0, Math.min(1, 1 - db / LEVEL_FLOOR_DB));
    this.#level += (target - this.#level) * (target > this.#level ? LEVEL_ATTACK : LEVEL_RELEASE);
    return this.#level;
  };

  /** The sentences of the latest agent reply read so far. */
  readonly spokenCaption = () => this.#caption.text;

  /** A new voice turn went out; the last reply's caption is old news. */
  clearCaption() {
    if (this.#caption.text === "") return;
    this.#caption = { messageId: "", text: "" };
    this.#notify();
  }

  #notify() {
    for (const listener of this.#listeners) listener();
  }

  #setSpeaking(speaking: boolean) {
    if (this.#speaking === speaking) return;
    this.#speaking = speaking;
    this.#notify();
  }

  /** Where replies play: through a meter on the way to the speakers. */
  #destination(context: AudioContext): AudioNode {
    if (this.#output === null) {
      this.#output = context.createAnalyser();
      this.#output.fftSize = 1024;
      this.#output.connect(context.destination);
      this.#samples = new Float32Array(this.#output.fftSize);
    }
    return this.#output;
  }

  #audio(): AudioContext {
    this.#context ??= new AudioContext();
    if (this.#context.state === "suspended") void this.#context.resume();
    return this.#context;
  }

  /** Opens audio output from a user gesture, so later playback is allowed to start. */
  prime() {
    this.#audio();
  }

  /** Messages that should never be read, such as everything already in the thread. */
  markHeard(messageIds: Iterable<string>) {
    for (const id of messageIds)
      if (!this.#messages.has(id)) this.#messages.set(id, { queued: 0, done: true });
  }

  /** True when this message was never seen by the speaker. */
  isNew(messageId: string) {
    return !this.#messages.has(messageId);
  }

  /** Queues any opening sentences of this message that are complete and not yet queued. */
  feed(input: {
    readonly registry: AtomRegistry.AtomRegistry;
    readonly environmentId: EnvironmentId;
    readonly messageId: string;
    readonly text: string;
    readonly streaming: boolean;
  }) {
    let entry = this.#messages.get(input.messageId);
    if (!entry) {
      entry = { queued: 0, done: false };
      this.#messages.set(input.messageId, entry);
      if (this.#timing && this.#timing.firstText === null)
        this.#timing.firstText = performance.now();
    }
    if (entry.done) return;
    const opening = spokenOpening(input.text, input.streaming);
    for (const text of opening.sentences.slice(entry.queued)) {
      this.#queue.push({
        registry: input.registry,
        environmentId: input.environmentId,
        messageId: input.messageId,
        text,
      });
    }
    entry.queued = Math.max(entry.queued, opening.sentences.length);
    if (opening.complete) entry.done = true;
    if (this.#queue.length > 0) {
      this.#setSpeaking(true);
      void this.#pump();
    }
  }

  /** Reads these sentences under `key`, in order, after anything already queued. */
  say(input: {
    readonly registry: AtomRegistry.AtomRegistry;
    readonly environmentId: EnvironmentId;
    readonly key: string;
    readonly sentences: ReadonlyArray<string>;
  }) {
    this.#messages.set(input.key, { queued: input.sentences.length, done: true });
    for (const text of input.sentences)
      this.#queue.push({
        registry: input.registry,
        environmentId: input.environmentId,
        messageId: input.key,
        text,
      });
    if (this.#queue.length > 0) {
      this.#setSpeaking(true);
      void this.#pump();
    }
  }

  /** Silences playback now and drops the rest of every message being read. */
  stop() {
    this.#generation++;
    this.#queue = [];
    for (const entry of this.#messages.values()) entry.done = true;
    for (const source of this.#sources) {
      source.onended = null;
      source.stop();
    }
    this.#sources.clear();
    this.#playheadEnd = 0;
    this.#setSpeaking(false);
  }

  async #pump() {
    if (this.#pumping) return;
    this.#pumping = true;
    const generation = this.#generation;
    try {
      while (this.#queue.length > 0 && generation === this.#generation) {
        const next = this.#queue.shift()!;
        const result = await runAtomCommand(
          next.registry,
          speechEnvironment.synthesize,
          { environmentId: next.environmentId, input: { text: next.text } },
          { reportFailure: false },
        );
        if (generation !== this.#generation) return;
        if (result._tag === "Failure") {
          if (!this.#warnedFailure) console.warn("[speech] Could not speak a reply.", result.cause);
          this.#warnedFailure = true;
          continue;
        }
        const context = this.#audio();
        const buffer = await context
          .decodeAudioData(decodeBase64(result.value.wav))
          .catch(() => null);
        if (generation !== this.#generation) return;
        if (buffer === null) continue;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(this.#destination(context));
        const start = Math.max(context.currentTime + 0.02, this.#playheadEnd);
        this.#playheadEnd = start + buffer.duration;
        source.onended = () => {
          this.#sources.delete(source);
          this.#settle();
        };
        this.#sources.add(source);
        source.start(start);
        const played = {
          messageId: next.messageId,
          text: next.text,
          startsAt: performance.now() + (start - context.currentTime) * 1000,
          durationMs: buffer.duration * 1000,
        };
        for (const listener of this.#playListeners) listener(played);
        if (this.#timing) {
          const { endOfSpeech, sent, firstText } = this.#timing;
          this.#timing = null;
          const heard = performance.now() + (start - context.currentTime) * 1000;
          const ms = (at: number | null) => (at === null ? "?" : `${Math.round(at - endOfSpeech)}`);
          console.info(
            `[voice] after you stopped talking: sent ${ms(sent)} ms, first reply text ${ms(firstText)} ms, first audio ${ms(heard)} ms`,
          );
        }
        this.#caption =
          this.#caption.messageId === next.messageId
            ? { messageId: next.messageId, text: `${this.#caption.text} ${next.text}` }
            : { messageId: next.messageId, text: next.text };
        this.#notify();
      }
    } finally {
      this.#pumping = false;
      // Sentences queued while a request was in flight, including after a stop, still need a pump.
      if (this.#queue.length > 0) void this.#pump();
      else this.#settle();
    }
  }

  #settle() {
    if (!this.#pumping && this.#queue.length === 0 && this.#sources.size === 0) {
      this.#setSpeaking(false);
    }
  }
}

export const replySpeaker = new ReplySpeaker();
