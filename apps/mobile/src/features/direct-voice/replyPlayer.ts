import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { spokenOpening } from "@t3tools/client-runtime/spoken-opening";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SpeechCloudVoiceAccess } from "@t3tools/contracts/speech";
import { cloudVoiceRequest } from "@t3tools/shared/cloudVoiceRequest";

import { directVoiceNative } from "../../native/directVoiceNative";
import { appAtomRegistry } from "../../state/atom-registry";
import { speechEnvironment } from "../../state/speech";
import { createLevelSmoother, replyLevelFromRms } from "./voiceLevels";

type CloudVoiceAccess = NonNullable<SpeechCloudVoiceAccess>;

interface Pending {
  readonly environmentId: EnvironmentId;
  readonly messageId: string;
  readonly text: string;
}

/**
 * Reads a thread's replies aloud as they stream in. Each sentence goes to the
 * native player once complete; it fetches them all at once and plays them in
 * order as audio arrives. Cloud voices are called from the phone with the
 * environment's key; the Mac voice is synthesized by the environment.
 */
class ReplyPlayer {
  #generation = 0;
  /** Sentences handed to the native player and not yet finished, by clip id. */
  #clips = new Map<number, Pending>();
  /** Keeps sentences in order while one waits for the environment's voice. */
  #chain: Promise<void> = Promise.resolve();
  /** Sentences queued and not yet finished playing, including any still in `#chain`. */
  #outstanding = 0;
  #speaking = false;
  #listeners = new Set<() => void>();
  /** Per message: how many opening sentences were queued, and whether it is finished. */
  #messages = new Map<string, { queued: number; done: boolean }>();
  #caption = { messageId: "", text: "" };
  #smoother = createLevelSmoother();
  #nextClip = 0;
  #warned = false;
  /**
   * Set when the user talks over a reply: the rest of that answer, including messages it
   * has not started yet (after a tool call, say), is never read. The next turn clears it.
   */
  #silenced = false;
  /** Per environment: its cloud voice and key, or null to synthesize there. Kept in memory only. */
  #access = new Map<EnvironmentId, Promise<CloudVoiceAccess | null>>();

  constructor() {
    directVoiceNative?.addListener("onReplyClip", ({ id, state, status }) => {
      const clip = this.#clips.get(id);
      if (clip === undefined) return;
      if (state === "started") {
        this.#started(clip);
        return;
      }
      this.#clips.delete(id);
      this.#outstanding = Math.max(0, this.#outstanding - 1);
      if (state === "failed") {
        if (!this.#warned) console.warn(`[voice] The voice service failed (${status}).`);
        this.#warned = true;
        // The key may have changed on another computer; later sentences use the new one.
        if (status === 401 || status === 403) void this.prepare(clip.environmentId);
      }
    });
    directVoiceNative?.addListener("onReplyIdle", () => {
      if (this.#outstanding === 0) this.#setSpeaking(false);
    });
  }

  /** A spoken turn was sent: its reply is read, even after the user talked over the last one. */
  listenToReply() {
    this.#silenced = false;
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  readonly isSpeaking = () => this.#speaking;

  /** How loud the reply playing now is, 0 to 1. */
  readonly level = () => {
    if (!this.#speaking || directVoiceNative === null) {
      this.#smoother.reset();
      return 0;
    }
    return this.#smoother.next(replyLevelFromRms(directVoiceNative.replyAudioLevel()));
  };

  readonly spokenCaption = () => this.#caption.text;

  clearCaption() {
    if (this.#caption.text === "") return;
    this.#caption = { messageId: "", text: "" };
    this.#notify();
  }

  /** Messages that should never be read, such as everything already in the thread. */
  markHeard(messageIds: Iterable<string>) {
    for (const id of messageIds)
      if (!this.#messages.has(id)) this.#messages.set(id, { queued: 0, done: true });
  }

  isNew(messageId: string) {
    return !this.#messages.has(messageId);
  }

  /** Queues any opening sentences of this message that are complete and not yet queued. */
  feed(input: {
    readonly environmentId: EnvironmentId;
    readonly messageId: string;
    readonly text: string;
    readonly streaming: boolean;
  }) {
    let entry = this.#messages.get(input.messageId);
    if (!entry) {
      entry = { queued: 0, done: this.#silenced };
      this.#messages.set(input.messageId, entry);
    }
    if (entry.done) return;
    const opening = spokenOpening(input.text, input.streaming);
    for (const text of opening.sentences.slice(entry.queued))
      this.#enqueue({ environmentId: input.environmentId, messageId: input.messageId, text });
    entry.queued = Math.max(entry.queued, opening.sentences.length);
    if (opening.complete) entry.done = true;
  }

  /** The user talked over the reply: silences it and the rest of its answer. */
  bargeIn() {
    this.#silenced = true;
    this.stop();
  }

  /** Silences playback now and drops the rest of every message being read. */
  stop() {
    this.#generation++;
    for (const entry of this.#messages.values()) entry.done = true;
    this.#clips.clear();
    this.#outstanding = 0;
    this.#chain = Promise.resolve();
    directVoiceNative?.stopReplyAudio();
    this.#setSpeaking(false);
  }

  /**
   * Fetches the environment's cloud voice and key again, so a voice or key
   * changed on any computer is used from the next conversation on. Resolves to
   * whether replies will be synthesized on the phone.
   */
  prepare(environmentId: EnvironmentId): Promise<boolean> {
    const access = runAtomCommand(
      appAtomRegistry,
      speechEnvironment.cloudVoiceAccess,
      { environmentId, input: {} },
      { reportFailure: false },
    ).then((result) => (result._tag === "Success" ? result.value : null));
    this.#access.set(environmentId, access);
    return access.then((value) => value !== null);
  }

  /** Forgets every message, for a new conversation. */
  reset() {
    this.stop();
    this.#silenced = false;
    this.#messages.clear();
    this.#caption = { messageId: "", text: "" };
    this.#notify();
  }

  #enqueue(next: Pending) {
    const native = directVoiceNative;
    if (native === null) return;
    const generation = this.#generation;
    this.#outstanding++;
    this.#setSpeaking(true);
    this.#chain = this.#chain.then(async () => {
      const access = await (this.#access.get(next.environmentId) ?? null);
      if (generation !== this.#generation) return;
      const id = this.#nextClip++;
      if (access !== null) {
        const request = cloudVoiceRequest(access.provider, access.key, access.voice, next.text);
        this.#clips.set(id, next);
        native.enqueueReplyFetch(
          id,
          request.url,
          request.headers,
          request.body,
          request.audio.kind === "pcm" ? null : request.audio.path,
        );
        return;
      }
      const result = await runAtomCommand(
        appAtomRegistry,
        speechEnvironment.synthesize,
        { environmentId: next.environmentId, input: { text: next.text } },
        { reportFailure: false },
      );
      if (generation !== this.#generation) return;
      if (result._tag === "Failure") {
        if (!this.#warned) console.warn("[voice] Could not speak a reply.", result.cause);
        this.#warned = true;
        this.#outstanding = Math.max(0, this.#outstanding - 1);
        if (this.#outstanding === 0) this.#setSpeaking(false);
        return;
      }
      this.#clips.set(id, next);
      native.enqueueReplyWav(id, result.value.wav);
    });
  }

  #started(clip: Pending) {
    this.#caption =
      this.#caption.messageId === clip.messageId
        ? { messageId: clip.messageId, text: `${this.#caption.text} ${clip.text}` }
        : { messageId: clip.messageId, text: clip.text };
    this.#notify();
  }

  #setSpeaking(speaking: boolean) {
    if (this.#speaking === speaking) return;
    this.#speaking = speaking;
    this.#notify();
  }

  #notify() {
    for (const listener of this.#listeners) listener();
  }
}

export const replyPlayer = new ReplyPlayer();
