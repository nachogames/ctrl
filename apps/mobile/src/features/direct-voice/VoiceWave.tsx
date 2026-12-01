import type { VoiceSessionTarget } from "@t3tools/client-runtime/voice-mode";
import { useGT } from "gt-react-native";
import { useEffect, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";

import { useVoiceModePhase } from "../voice-mode/useVoiceMode";
import {
  codexVoiceEngine,
  directVoiceEngine,
  useDirectVoicePhase,
  type VoiceEngine,
} from "./threadVoice";

// The web row waveform's constants (ShiftVoiceButton.tsx), so both rows move alike.
const WAVE_BARS = 5;
const WAVE_IDLE_SCALE = 0.2;
const WAVE_HEIGHT = 14;

function WaveBar(props: {
  readonly scales: SharedValue<ReadonlyArray<number>>;
  readonly index: number;
}) {
  const { scales, index } = props;
  const style = useAnimatedStyle(() => ({ transform: [{ scaleY: scales.value[index] ?? 0 }] }));
  return (
    <Animated.View
      className="w-0.5 rounded-full bg-primary"
      style={[{ height: WAVE_HEIGHT }, style]}
    />
  );
}

const BAR_SLOTS = Array.from({ length: WAVE_BARS }, (_, index) => index);

/** A small waveform that moves with whoever is talking, you or the voice; it scrolls newest-first. */
function VoiceWave(props: { readonly engine: VoiceEngine }) {
  const { engine } = props;
  const reducedMotion = useReducedMotion();
  const scales = useSharedValue<ReadonlyArray<number>>(
    BAR_SLOTS.map(() => (reducedMotion ? 0.5 : WAVE_IDLE_SCALE)),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the audio level stream straight to the bars
  useEffect(() => {
    if (reducedMotion) return;
    let recent: ReadonlyArray<number> = BAR_SLOTS.map(() => WAVE_IDLE_SCALE);
    return engine.subscribeLevels((levels) => {
      const level = engine.meterLevel(Math.max(levels.microphone, levels.speaker));
      recent = [Math.max(WAVE_IDLE_SCALE, level), ...recent.slice(0, WAVE_BARS - 1)];
      scales.value = recent;
    });
  }, [engine, reducedMotion, scales]);
  return (
    <View className="flex-row items-center gap-0.5" style={{ height: WAVE_HEIGHT }}>
      {BAR_SLOTS.map((index) => (
        <WaveBar key={index} scales={scales} index={index} />
      ))}
    </View>
  );
}

/** The live waveform; tapping it ends the conversation. */
export function VoiceEndButton(props: {
  readonly engine: VoiceEngine;
  readonly onEnd: () => void;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityLabel={gt("End voice")}
      accessibilityRole="button"
      hitSlop={10}
      className="active:opacity-60"
      onPress={props.onEnd}
    >
      <VoiceWave engine={props.engine} />
    </Pressable>
  );
}

/** A thread row's time slot: the waveform while a conversation runs on the thread. */
export function ThreadRowVoiceSlot(props: {
  readonly target: VoiceSessionTarget;
  readonly children: ReactNode;
}) {
  const codexPhase = useVoiceModePhase(props.target);
  const directPhase = useDirectVoicePhase(props.target);
  if (codexPhase !== "idle")
    return <VoiceEndButton engine={codexVoiceEngine} onEnd={codexVoiceEngine.stop} />;
  if (directPhase !== "idle")
    return <VoiceEndButton engine={directVoiceEngine} onEnd={directVoiceEngine.stop} />;
  return props.children;
}
