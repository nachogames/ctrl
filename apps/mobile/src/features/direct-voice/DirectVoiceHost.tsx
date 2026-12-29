import type { VoiceSessionTarget } from "@t3tools/client-runtime/voice-mode";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { useThreadVisibleTurnItems } from "../../state/use-thread-detail";
import { directVoice } from "./directVoice";
import { replyPlayer } from "./replyPlayer";

/** A message first seen this recently, without streaming, still counts as a new reply. */
const FRESH_REPLY_MS = 60_000;

const getTarget = () => {
  const state = directVoice.getState();
  return state.phase === "active" ? state.target : null;
};

/**
 * Reads the Direct conversation's thread replies aloud, wherever the user is in
 * the app. Mounted once at the root; renders nothing.
 */
export function DirectVoiceHost() {
  const target = useSyncExternalStore(directVoice.subscribe, getTarget);
  if (target === null) return null;
  return <DirectVoiceReplies key={`${target.environmentId}:${target.threadId}`} target={target} />;
}

function DirectVoiceReplies(props: { readonly target: VoiceSessionTarget }) {
  const environmentId = EnvironmentId.make(props.target.environmentId);
  const threadId = ThreadId.make(props.target.threadId);
  const items = useThreadVisibleTurnItems({ environmentId, threadId });
  const started = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds newly arrived replies into the reply player's audio queue
  useEffect(() => {
    const assistant = items.flatMap(({ item }) =>
      item.type === "assistant_message"
        ? [
            {
              id: item.messageId,
              text: item.text,
              streaming: item.streaming,
              updatedAtMs: DateTime.toEpochMillis(item.updatedAt),
            },
          ]
        : [],
    );
    // Everything already in the thread when the conversation starts counts as heard.
    if (!started.current) {
      started.current = true;
      replyPlayer.markHeard(assistant.map((message) => message.id));
      return;
    }
    // Only the newest few can be arriving; older history that loads late is not a reply.
    for (const message of assistant.slice(-3)) {
      if (
        replyPlayer.isNew(message.id) &&
        !message.streaming &&
        Date.now() - message.updatedAtMs > FRESH_REPLY_MS
      ) {
        replyPlayer.markHeard([message.id]);
        continue;
      }
      replyPlayer.feed({
        environmentId,
        messageId: message.id,
        text: message.text,
        streaming: message.streaming,
      });
    }
  }, [environmentId, items]);

  return null;
}
