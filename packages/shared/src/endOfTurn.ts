/** Silence after speech that ends a hands-free turn. Tune here. */
export const END_OF_TURN_SILENCE_MS = 700;

/** How long the voice activity detector waits in silence before it reports it. */
export const VAD_MIN_SILENCE_MS = 100;

/**
 * How late the detector reports silence after the voice really stops: its own
 * wait plus Silero's 32 ms windows and smoothing, measured at about 250 ms on
 * synthesized speech. The turn detector counts it toward the silence window,
 * so the turn ends about `END_OF_TURN_SILENCE_MS` after the user stopped.
 */
export const VAD_REPORT_LAG_MS = 250;

/**
 * With Smart Turn: silence after speech that asks the model whether the turn
 * is finished. The detector's report lag means the user has been quiet about
 * this long by the time silence is first reported, so the check runs at once.
 */
export const TURN_CHECK_SILENCE_MS = 250;

/**
 * With Smart Turn: later points in the same pause where the model is asked again,
 * so a thought that trails off ends the turn well before the cap.
 */
export const TURN_RECHECK_SILENCE_MS = [700, 1200, 2000, 2800] as const;

/** With Smart Turn: the longest pause the turn waits through when the model hears a mid-thought pause. */
export const TURN_MAX_SILENCE_MS = 3500;

/** Smart Turn probability at or above which the turn counts as finished. */
export const TURN_COMPLETE_PROBABILITY = 0.5;

export interface TurnState {
  /** True once speech has started. */
  readonly speaking: boolean;
  readonly endOfTurn: boolean;
}

/** Asks whether the turn heard so far is finished; it answers through `verdict`. */
export type TurnCheck = (pause: number) => void;

/**
 * Ends a hands-free turn from per-frame voice activity on the recording's own clock; once
 * ended it stays ended. With `check`, the model is asked at `checkAfterMs` and each re-check
 * point of a pause, and a "finished" verdict ends a still-quiet turn. `maxSilenceMs` caps it.
 */
export function createTurnDetector(options?: {
  readonly silenceMs?: number;
  readonly detectorLagMs?: number;
  readonly check?: TurnCheck;
  readonly checkAfterMs?: number;
  readonly maxSilenceMs?: number;
}) {
  const check = options?.check ?? null;
  const silenceMs = check
    ? (options?.maxSilenceMs ?? TURN_MAX_SILENCE_MS)
    : (options?.silenceMs ?? END_OF_TURN_SILENCE_MS);
  const checkAfterMs = options?.checkAfterMs ?? TURN_CHECK_SILENCE_MS;
  const checkPoints = [checkAfterMs, ...TURN_RECHECK_SILENCE_MS.filter((ms) => ms > checkAfterMs)];
  const lagMs = options?.detectorLagMs ?? VAD_REPORT_LAG_MS;
  let speaking = false;
  let endOfTurn = false;
  /** When the current pause began, in audio time; null while speech continues. */
  let silenceSince: number | null = null;
  /** Counts pauses, so a verdict for one the user already spoke through is ignored. */
  let pause = 0;
  /** How many of `checkPoints` this pause has asked at. */
  let checked = 0;
  const state = (): TurnState => ({ speaking, endOfTurn });
  return {
    /** Feeds whether the detector hears speech at `atMs` of audio. */
    push(detected: boolean, atMs: number): TurnState {
      if (endOfTurn) return state();
      if (detected) {
        speaking = true;
        if (silenceSince !== null) pause += 1;
        silenceSince = null;
        checked = 0;
      } else if (speaking) {
        silenceSince ??= Math.max(0, atMs - lagMs);
        const quietMs = atMs - silenceSince;
        if (quietMs >= silenceMs) endOfTurn = true;
        else if (check && checked < checkPoints.length && quietMs >= checkPoints[checked]!) {
          while (checked < checkPoints.length && quietMs >= checkPoints[checked]!) checked += 1;
          check(pause);
        }
      }
      return state();
    },
    /** The semantic model's answer for `forPause`. */
    verdict(forPause: number, finished: boolean): TurnState {
      if (finished && !endOfTurn && silenceSince !== null && forPause === pause) endOfTurn = true;
      return state();
    },
    get state(): TurnState {
      return state();
    },
  };
}

export type TurnDetector = ReturnType<typeof createTurnDetector>;

/**
 * Silero probability a frame needs to count as the user talking over a reply
 * that is playing. Echo the browser's canceller lets through is quieter and
 * less speech-like than a voice at the microphone, so it rarely reaches this.
 */
export const BARGE_IN_VAD_THRESHOLD = 0.8;

/**
 * How long confident speech must last, in audio time, before it interrupts a
 * playing reply. On top of Silero's own 250 ms minimum, so a cough or a burst
 * of echo while the canceller adapts does not cut the reply off.
 */
const BARGE_IN_MIN_SPEECH_MS = 200;

/** One frame from the voice activity detector. */
export interface VoiceActivityFrame {
  /** Speech at the normal threshold. */
  readonly detected: boolean;
  /** Speech at `BARGE_IN_VAD_THRESHOLD`. */
  readonly confident: boolean;
}

/**
 * Decides which frames count as user speech while a spoken reply may echo into
 * the mic. During playback only a confident run of `BARGE_IN_MIN_SPEECH_MS`
 * counts; after one has, or with no playback, every detected frame counts.
 */
export function createBargeInGate(options?: { readonly minSpeechMs?: number }) {
  const minSpeechMs = options?.minSpeechMs ?? BARGE_IN_MIN_SPEECH_MS;
  let open = false;
  /** Audio time of the first frame in the current run of confident speech. */
  let runSince: number | null = null;
  return {
    /** Whether this frame, heard at `atMs` of audio, is the user speaking. */
    accept(frame: VoiceActivityFrame, playback: boolean, atMs: number): boolean {
      if (open || !playback) {
        runSince = null;
        return frame.detected;
      }
      if (!frame.confident) {
        runSince = null;
        return false;
      }
      runSince ??= atMs;
      if (atMs - runSince < minSpeechMs) return false;
      open = true;
      return true;
    },
  };
}

export type BargeInGate = ReturnType<typeof createBargeInGate>;

/** Speech must last this long before the voice activity detector reports it. */
export const VAD_MIN_SPEECH_MS = 250;

/** Silero's window: 512 samples, 32 ms at 16 kHz. */
const VAD_WINDOW_SAMPLES = 512;

/**
 * Turns Silero's per-window speech probability into "speech is heard", the
 * way sherpa-onnx's detector (the server's) does: speech starts after
 * `minSpeechMs` above `threshold`, holds while it stays above `threshold - 0.15`,
 * and ends after `minSilenceMs` below `threshold`.
 */
export function createSpeechGate(options: {
  readonly threshold: number;
  readonly minSpeechMs?: number;
  readonly minSilenceMs?: number;
  readonly sampleRate?: number;
}) {
  const { threshold } = options;
  const perMs = (options.sampleRate ?? 16_000) / 1000;
  const minSpeech = (options.minSpeechMs ?? VAD_MIN_SPEECH_MS) * perMs;
  const minSilence = (options.minSilenceMs ?? VAD_MIN_SILENCE_MS) * perMs;
  let current = 0;
  let tempStart = 0;
  let tempEnd = 0;
  let triggered = false;
  return {
    /** The next window's probability; true while speech is heard. */
    accept(probability: number, windowSamples = VAD_WINDOW_SAMPLES): boolean {
      current += windowSamples;
      const above = probability > threshold;
      if (above && tempEnd !== 0) tempEnd = 0;
      if (!triggered) {
        if (!above) {
          tempStart = 0;
          tempEnd = 0;
          return false;
        }
        if (tempStart === 0) {
          tempStart = current;
          return false;
        }
        if (current - tempStart < minSpeech) return false;
        triggered = true;
        return true;
      }
      if (probability > threshold - 0.15) return true;
      if (tempEnd === 0) tempEnd = current;
      if (current - tempEnd < minSilence) return true;
      tempStart = 0;
      tempEnd = 0;
      triggered = false;
      return false;
    },
  };
}

/** The two detectors the server runs, from one probability stream: normal and barge-in confident. */
export function createVoiceActivity(options?: { readonly sampleRate?: number }) {
  const normal = createSpeechGate({ threshold: 0.5, ...options });
  const confident = createSpeechGate({ threshold: BARGE_IN_VAD_THRESHOLD, ...options });
  return {
    accept(probability: number, windowSamples = VAD_WINDOW_SAMPLES): VoiceActivityFrame {
      return {
        detected: normal.accept(probability, windowSamples),
        confident: confident.accept(probability, windowSamples),
      };
    },
  };
}
