import type { PeerLinkVoiceSetup } from "@t3tools/contracts/peerLink";

/**
 * Last write wins, per part: the voice choice is one part and each provider's key is another, so
 * removing one key on one machine never touches another key. A part's `updatedAt` is when a user
 * last changed it on some machine; a missing part counts as never changed. Ties keep both as they
 * are, so a part both sides hold from before sharing stays put until someone changes it.
 */
export const mergeVoiceSetup = (
  local: PeerLinkVoiceSetup,
  incoming: PeerLinkVoiceSetup,
): {
  /** The incoming parts newer than this side's, to save here. */
  readonly apply: PeerLinkVoiceSetup;
  /** This side's parts newer than the incoming ones, to send back. */
  readonly reply: PeerLinkVoiceSetup;
} => {
  const localAt = local.settings?.updatedAt ?? 0;
  const incomingAt = incoming.settings?.updatedAt ?? 0;
  const localKeys = new Map(local.keys.map((item) => [item.provider, item]));
  const incomingKeys = new Map(incoming.keys.map((item) => [item.provider, item]));
  return {
    apply: {
      ...(incoming.settings !== undefined && incomingAt > localAt
        ? { settings: incoming.settings }
        : {}),
      keys: incoming.keys.filter(
        (item) => item.updatedAt > (localKeys.get(item.provider)?.updatedAt ?? 0),
      ),
    },
    reply: {
      ...(local.settings !== undefined && localAt > incomingAt ? { settings: local.settings } : {}),
      keys: local.keys.filter(
        (item) => item.updatedAt > (incomingKeys.get(item.provider)?.updatedAt ?? 0),
      ),
    },
  };
};
