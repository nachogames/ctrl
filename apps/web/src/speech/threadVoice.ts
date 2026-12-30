import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { voiceMode as codexVoice } from "../voice/voiceMode";

/**
 * The thread Ctrl's own voice conversation talks to, one per window. It stays on
 * that thread while the user opens others; starting it on another thread moves it.
 * `ThreadVoiceHost` runs the conversation for whatever thread this names.
 */
let target: ScopedThreadRef | null = null;
const listeners = new Set<() => void>();

const set = (next: ScopedThreadRef | null) => {
  if (target === next) return;
  target = next;
  for (const listener of listeners) listener();
};

export const threadVoice = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  getTarget: () => target,
  start: (next: ScopedThreadRef) => {
    if (codexVoice.getState().phase !== "idle") codexVoice.stop();
    set({ environmentId: next.environmentId, threadId: next.threadId });
  },
  stop: () => set(null),
};

// Codex voice and this one share the microphone: Codex voice starting anywhere ends this.
codexVoice.subscribe(() => {
  const state = codexVoice.getState();
  if (state.phase !== "idle") set(null);
});

export function isThreadVoiceOn(current: ScopedThreadRef | null, thread: ScopedThreadRef): boolean {
  return (
    current !== null &&
    current.environmentId === thread.environmentId &&
    current.threadId === thread.threadId
  );
}
