import { useAtomValue } from "@effect/atom-react";
import type {
  VoiceLevels,
  VoiceModePhase,
  VoiceModeState,
  VoiceSessionTarget,
} from "@t3tools/client-runtime/voice-mode";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useCallback, useSyncExternalStore } from "react";

import { serverEnvironment } from "../../state/server";
import { useSpeechState } from "../../state/speech";
import { voiceMeterLevel } from "../voice-mode/voiceModePresentation";
import { voiceMode } from "../voice-mode/voiceMode";
import { directVoice, directVoiceSupported } from "./directVoice";

/** What the voice strip and row waveforms read: Codex voice or Direct. */
export interface VoiceEngine {
  readonly getState: () => VoiceModeState & { readonly preparing?: boolean };
  readonly subscribe: (listener: () => void) => () => void;
  readonly subscribeLevels: (listener: (levels: VoiceLevels) => void) => () => void;
  readonly toggleMuted: () => void;
  readonly stop: () => void;
  /** A level as meter height, 0 to 1. */
  readonly meterLevel: (level: number) => number;
}

export const codexVoiceEngine: VoiceEngine = {
  getState: voiceMode.getState,
  subscribe: (listener) => voiceMode.subscribe(() => listener()),
  subscribeLevels: voiceMode.subscribeLevels,
  toggleMuted: () => voiceMode.toggleMuted(),
  stop: () => voiceMode.stop(),
  meterLevel: voiceMeterLevel,
};

// Direct's levels are on the web voice's dB scale (-60 dB is 0); speech sits around 0.45 to 0.8.
const QUIET_LEVEL = 0.35;
const LEVEL_RANGE = 0.45;

/** The web row waveform's mapping, so a phone row moves like a desktop row. */
export function directMeterLevel(level: number): number {
  return Math.max(0, Math.min(1, (level - QUIET_LEVEL) / LEVEL_RANGE));
}

export const directVoiceEngine: VoiceEngine = {
  getState: directVoice.getState,
  subscribe: directVoice.subscribe,
  subscribeLevels: directVoice.subscribeLevels,
  toggleMuted: directVoice.toggleMuted,
  stop: directVoice.stop,
  meterLevel: directMeterLevel,
};

/** This thread's Direct phase; a primitive, so captions do not re-render the caller. */
export function useDirectVoicePhase(target: VoiceSessionTarget): VoiceModePhase {
  const { environmentId, threadId } = target;
  const getSnapshot = useCallback(
    () =>
      directVoice.isActiveFor({ environmentId, threadId }) ? directVoice.getState().phase : "idle",
    [environmentId, threadId],
  );
  return useSyncExternalStore(directVoice.subscribe, getSnapshot);
}

/** Direct needs the native listener and the environment's reply voice. */
export function useDirectVoiceOffered(environmentId: EnvironmentId): boolean {
  const speech = useSpeechState(directVoiceSupported ? environmentId : null);
  return directVoiceSupported && speech?.ready === true;
}

/** Shift talks through Codex's realtime voice unless the Voice setting picks Direct. */
export function useShiftPrefersCodexVoice(environmentId: EnvironmentId): boolean {
  return useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) => settings?.voiceFront.codexVoice ?? true,
  );
}

/** Starts Direct on `target`, or ends it when it already runs there. */
export function toggleDirectVoice(target: VoiceSessionTarget) {
  if (directVoice.isActiveFor(target)) directVoice.stop();
  else void directVoice.start(target);
}

export interface ThreadVoiceChoice {
  readonly offered: boolean;
  readonly phase: VoiceModePhase;
  readonly toggle: () => void;
  readonly engine: VoiceEngine;
}

/**
 * Which voice a thread's waveform button runs. Regular threads talk through
 * Direct, or Codex's realtime voice where Direct is not offered; Shift through
 * Codex voice when the Voice setting prefers it. A live conversation keeps its engine.
 */
export function chooseThreadVoice(input: {
  readonly isShift: boolean;
  readonly prefersCodex: boolean;
  readonly codex: Omit<ThreadVoiceChoice, "engine">;
  readonly direct: Omit<ThreadVoiceChoice, "engine">;
}): ThreadVoiceChoice {
  const codex = { ...input.codex, engine: codexVoiceEngine };
  const direct = { ...input.direct, engine: directVoiceEngine };
  if (codex.phase !== "idle") return { ...codex, offered: true };
  if (direct.phase !== "idle") return { ...direct, offered: true };
  if (!codex.offered) return direct;
  // Codex voice also covers a Codex thread where Direct is not offered, such as on iOS.
  return (input.isShift && input.prefersCodex) || !direct.offered ? codex : direct;
}
