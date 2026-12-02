import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  NO_SPEECH_DETECTED_MESSAGE,
  VoiceInputController,
} from "@t3tools/client-runtime/voice-input";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { use, useEffect, useState, useSyncExternalStore } from "react";

import { createStreamingDictation } from "~/dictation/streamingDictation";
import { useStableCallback } from "~/hooks/useStableCallback";
import { buildMessageContext } from "~/lib/composerContextRecords";
import { newMessageId } from "~/lib/utils";
import { localVoice } from "~/speech/localVoice";
import { replySpeaker } from "~/speech/replySpeaker";
import { threadVoice } from "~/speech/threadVoice";
import { useSpokenCaption, useVoiceMode } from "~/speech/voiceMode";
import { useDictationEnvironmentId } from "~/state/dictation";
import { useThreadShell } from "~/state/entities";
import { speechEnvironment } from "~/state/speech";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { toastManager } from "../ui/toast";
import { VoiceReplies } from "./VoiceReplies";

const VOICE_MESSAGE_CONTEXT = buildMessageContext({
  terminalContexts: [],
  reviewComments: [],
  previewAnnotations: [],
  voice: true,
})!;

const DRAFT = { ownerKey: "thread-voice", text: "", selection: { start: 0, end: 0 }, revision: 0 };

/** A conversation with no speech and no reply for this long ends. */
const VOICE_IDLE_TIMEOUT_MS = 60_000;

/**
 * Runs Ctrl's own voice conversation for the thread `threadVoice` names, whichever
 * thread is open: it listens hands-free, sends each turn to that thread, and reads
 * that thread's replies aloud. Mounted once for the chat layout.
 */
export function ThreadVoiceHost() {
  const target = useSyncExternalStore(threadVoice.subscribe, threadVoice.getTarget);
  if (target === null) return null;
  return <ThreadVoiceSession key={`${target.environmentId}:${target.threadId}`} target={target} />;
}

function ThreadVoiceSession(props: { readonly target: ScopedThreadRef }) {
  const { target } = props;
  const registry = use(RegistryContext);
  const thread = useThreadShell(target);
  const dictationEnvironmentId = useDictationEnvironmentId(target.environmentId);
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const [, setVoiceMode] = useVoiceMode();
  const [muted, setMuted] = useState(false);
  const [heard, setHeard] = useState("");
  const reply = useSpokenCaption();

  const resolveDictationEnvironment = useStableCallback(() => dictationEnvironmentId);
  const send = useStableCallback((text: string, endOfTurnAt: number | null) => {
    if (thread === null) return;
    setHeard(text);
    replySpeaker.clearCaption();
    replySpeaker.timeTurn(endOfTurnAt);
    void startThreadTurn({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          attachments: [],
          context: VOICE_MESSAGE_CONTEXT,
        },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        createdAt: new Date().toISOString(),
      },
    }).then((result) => {
      if (result._tag !== "Success")
        toastManager.add({ type: "error", title: m(msg("Couldn't send that")) });
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the microphone loop and its native recorder for the life of the conversation
  useEffect(() => {
    let stopped = false;
    let mutedNow = false;
    let transcript = "";
    let endOfTurnAt: number | null = null;
    let controller: VoiceInputController | null = null;
    // When the user last spoke or heard a reply; a long silence after it ends the conversation,
    // so a forgotten one does not keep the microphone streaming to the environment.
    let lastActivityAt = Date.now();
    const listen = () => {
      if (stopped || mutedNow || controller === null) return;
      if (controller.currentState.phase === "idle") void controller.start();
    };
    const streaming = createStreamingDictation({
      registry,
      resolveEnvironmentId: resolveDictationEnvironment,
      interrupt: (message) => void controller?.interruptRecording(message),
      finishedAtLimit: (uri) =>
        void controller?.handleRecorderStatus({
          isFinished: true,
          hasError: false,
          error: null,
          url: uri,
        }),
      rewriteTranscript: (text) => text,
      showPartial: setHeard,
      handsFree: () => true,
      voiceThreadId: () => target.threadId,
      // Barge-in: talking over a reply stops it.
      onSpeechStart: () => {
        lastActivityAt = Date.now();
        replySpeaker.stop();
      },
      playback: () => replySpeaker.isSpeaking(),
      onEndOfTurn: (at) => {
        endOfTurnAt = at;
        void controller?.stop();
      },
    });
    controller = new VoiceInputController({
      ...streaming.dependencies,
      readDraft: () => DRAFT,
      commitDraft: (text) => {
        transcript = text.trim();
      },
      onStateChange: (state) => {
        streaming.settle(state);
        if (stopped) return;
        if (state.phase === "error") {
          if (state.error !== NO_SPEECH_DETECTED_MESSAGE) {
            toastManager.add({ type: "error", title: state.error ?? m(msg("Voice stopped")) });
            threadVoice.stop();
            return;
          }
          if (replySpeaker.isSpeaking()) lastActivityAt = Date.now();
          if (Date.now() - lastActivityAt > VOICE_IDLE_TIMEOUT_MS) {
            toastManager.add({
              type: "info",
              title: m(msg("Voice ended after a minute of silence")),
            });
            threadVoice.stop();
            return;
          }
          queueMicrotask(() => controller?.cancel());
          return;
        }
        if (state.phase !== "idle") return;
        const text = transcript;
        transcript = "";
        if (text) {
          lastActivityAt = Date.now();
          send(text, endOfTurnAt);
        }
        endOfTurnAt = null;
        queueMicrotask(listen);
      },
    });
    setVoiceMode(true);
    replySpeaker.prime();
    replySpeaker.stop();
    // Loads the reply voice while the user talks, so the first reply skips its cold start.
    void runAtomCommand(
      registry,
      speechEnvironment.synthesize,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- synthesized to warm the voice, never played
      { environmentId: target.environmentId, input: { text: "Okay." } },
      { reportFailure: false },
    );
    localVoice.attach(
      target,
      {
        stop: threadVoice.stop,
        setMuted: (next) => {
          mutedNow = next;
          setMuted(next);
          if (next) controller?.cancel();
          else listen();
        },
      },
      streaming.level,
    );
    listen();
    return () => {
      stopped = true;
      controller?.cancel();
      controller?.dispose();
      localVoice.detach();
      replySpeaker.stop();
      setVoiceMode(false);
    };
  }, [registry, resolveDictationEnvironment, send, setVoiceMode, target]);

  // Runs after the effect above attached the conversation, so the first update lands too.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors mute and captions into localVoice, which every voice strip reads
  useEffect(() => {
    localVoice.update({
      phase: "active",
      muted,
      captions: [
        ...(heard ? [{ role: "user" as const, text: heard, final: false }] : []),
        ...(reply ? [{ role: "assistant" as const, text: reply, final: true }] : []),
      ],
    });
  }, [heard, muted, reply]);

  return <VoiceReplies environmentId={target.environmentId} threadId={target.threadId} />;
}
