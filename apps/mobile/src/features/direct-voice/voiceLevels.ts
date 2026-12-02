// The web voice's level scale (pcmProcessor.worklet.ts), so every waveform reads the same.
const LEVEL_FLOOR_DB = -60;
const LEVEL_ATTACK = 0.6;
const LEVEL_RELEASE = 0.2;
// Synthesized replies arrive normalized, far louder than a voice reaching the microphone.
const REPLY_HEADROOM_DB = 12;

/** 0 at -60 dBFS (a quiet room), 1 at full scale. */
export function levelFromRms(rms: number, headroomDb = 0): number {
  const db = rms > 0 ? 20 * Math.log10(rms) - headroomDb : LEVEL_FLOOR_DB;
  return Math.max(0, Math.min(1, 1 - db / LEVEL_FLOOR_DB));
}

/** Rises quickly with speech and falls back gently, so the level does not flicker between words. */
export function createLevelSmoother() {
  let level = 0;
  return {
    next(target: number): number {
      level += (target - level) * (target > level ? LEVEL_ATTACK : LEVEL_RELEASE);
      return level;
    },
    reset() {
      level = 0;
    },
  };
}

/** A reply's level from the RMS of the audio playing now, less the reply headroom. */
export function replyLevelFromRms(rms: number): number {
  return levelFromRms(rms, REPLY_HEADROOM_DB);
}
