import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { AudioLinesIcon, PhoneOffIcon } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { localVoice } from "../../speech/localVoice";
import { threadVoice } from "../../speech/threadVoice";
import { voiceUnavailableReason } from "../../speech/voiceMode";
import { useDictationEnvironmentId } from "../../state/dictation";
import { useThreadShell } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useSpeechState } from "../../state/speech";
import { useOneClickVoice, type OneClickVoicePhase } from "../../voice/useOneClickVoice";
import { resolveThreadVoiceAvailability } from "../../voice/voiceAvailability";
import { isVoiceTargetFor, useVoicePhaseFor, voiceMode } from "../../voice/voiceMode";
import type { VoiceStripEngine } from "../chat/VoiceModeStrip";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const NO_PROVIDERS: never[] = [];

export interface ShiftVoice {
  /** False when neither Codex voice nor Ctrl's own voice can run for Shift here. */
  readonly offered: boolean;
  readonly phase: OneClickVoicePhase;
  readonly toggle: () => void;
  /** Codex's realtime voice, or Ctrl's own Direct loop, as the Voice setting picks. */
  readonly engine: VoiceStripEngine;
}

/** Voice with Shift from its sidebar row, without opening the chat. */
export function useShiftVoice(threadRef: ScopedThreadRef): ShiftVoice {
  const thread = useThreadShell(threadRef);
  const providers = useAtomValue(
    environmentPresentations.providersByEnvironmentAtom,
    (byEnvironment) => byEnvironment.get(threadRef.environmentId) ?? NO_PROVIDERS,
  );
  const availability =
    thread === null
      ? ({ kind: "unsupported" } as const)
      : resolveThreadVoiceAvailability(thread, providers);
  const codex = useOneClickVoice(threadRef, availability);
  const codexVoicePreferred = useAtomValue(
    serverEnvironment.settingsValueAtom(threadRef.environmentId),
    (settings) => settings?.voiceFront.codexVoice ?? true,
  );
  const direct = useSyncExternalStore(localVoice.subscribe, localVoice.getState);
  const dictationReady = useDictationEnvironmentId(threadRef.environmentId) !== null;
  const { state: speech } = useSpeechState(threadRef.environmentId);
  if (codex.phase !== "idle" || (availability.kind !== "unsupported" && codexVoicePreferred))
    return {
      offered: availability.kind !== "unsupported" || codex.phase !== "idle",
      phase: codex.phase,
      toggle: codex.toggle,
      engine: voiceMode,
    };
  const phase = isVoiceTargetFor(direct, threadRef) ? direct.phase : "idle";
  return {
    offered:
      phase !== "idle" ||
      voiceUnavailableReason({ dictationReady, spokenRepliesReady: speech?.ready === true }) ===
        null,
    phase,
    toggle: () => (phase === "idle" ? threadVoice.start(threadRef) : threadVoice.stop()),
    engine: localVoice,
  };
}

/** The voice running on a sidebar thread row, if any. */
export function useThreadRowVoice(threadRef: ScopedThreadRef) {
  const codexPhase = useVoicePhaseFor(threadRef);
  const getDirectPhase = () => {
    const state = localVoice.getState();
    return isVoiceTargetFor(state, threadRef) ? state.phase : "idle";
  };
  const directPhase = useSyncExternalStore(localVoice.subscribe, getDirectPhase, getDirectPhase);
  return codexPhase !== "idle"
    ? { phase: codexPhase, engine: voiceMode as VoiceStripEngine, stop: () => voiceMode.stop() }
    : { phase: directPhase, engine: localVoice as VoiceStripEngine, stop: threadVoice.stop };
}

/** The live waveform on a sidebar row; hovering it turns it into the end-call button. */
export function VoiceEndButton(props: {
  readonly engine: VoiceStripEngine;
  readonly onEnd: () => void;
}) {
  const gt = useGT();
  const label = gt`End voice`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-destructive"
            aria-label={label}
            className="group/voice-end"
            // The row opens its thread on click and Enter; this button must not.
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              props.onEnd();
            }}
            onKeyDown={(event) => event.stopPropagation()}
          />
        }
      >
        <span className="flex group-hover/voice-end:hidden group-focus-visible/voice-end:hidden">
          <VoiceWave engine={props.engine} />
        </span>
        <PhoneOffIcon
          aria-hidden
          className="hidden group-hover/voice-end:block group-focus-visible/voice-end:block"
        />
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

const WAVE_BARS = 5;
const WAVE_IDLE_SCALE = 0.2;
// Levels arrive on a dB scale (-60 dB is 0); speech sits around 0.45 to 0.8.
const WAVE_QUIET_LEVEL = 0.35;
const WAVE_LEVEL_RANGE = 0.45;

function waveScale(level: number): number {
  return Math.max(WAVE_IDLE_SCALE, Math.min(1, (level - WAVE_QUIET_LEVEL) / WAVE_LEVEL_RANGE));
}

/** A small waveform that moves with whoever is talking, you or the voice; it scrolls newest-first. */
function VoiceWave(props: { readonly engine: VoiceStripEngine }) {
  const { engine } = props;
  const gt = useGT();
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const waveRef = useRef<HTMLSpanElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the audio level stream straight to the bars
  useEffect(() => {
    if (prefersReducedMotion) return;
    const recent = Array.from({ length: WAVE_BARS }, () => 0);
    return engine.subscribeLevels((levels) => {
      recent.pop();
      recent.unshift(Math.max(levels.microphone, levels.speaker));
      const bars = waveRef.current?.children;
      if (!bars) return;
      for (let index = 0; index < bars.length; index += 1)
        (bars[index] as HTMLElement).style.transform = `scaleY(${waveScale(recent[index] ?? 0)})`;
    });
  }, [engine, prefersReducedMotion]);
  return (
    <span
      ref={waveRef}
      role="img"
      aria-label={gt`Voice on`}
      className="flex h-3.5 flex-none items-center gap-0.5 text-info"
    >
      {Array.from({ length: WAVE_BARS }, (_, index) => (
        <span
          key={index}
          className="h-full w-0.5 origin-center rounded-full bg-current"
          style={{ transform: `scaleY(${prefersReducedMotion ? 0.5 : WAVE_IDLE_SCALE})` }}
        />
      ))}
    </span>
  );
}

/** Starts a conversation from Shift's row; while one runs, its waveform sits there instead. */
export function ShiftVoiceButton(props: { readonly voice: ShiftVoice }) {
  const { voice } = props;
  const gt = useGT();
  if (!voice.offered) return null;
  if (voice.phase !== "idle") return <VoiceEndButton engine={voice.engine} onEnd={voice.toggle} />;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Talk to Shift`}
            // The row opens Shift on click and Enter; the button must not.
            onClick={(event) => {
              event.stopPropagation();
              voice.toggle();
            }}
            onKeyDown={(event) => event.stopPropagation()}
          />
        }
      >
        <AudioLinesIcon aria-hidden />
      </TooltipTrigger>
      <TooltipPopup>{gt`Talk to Shift`}</TooltipPopup>
    </Tooltip>
  );
}
