import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import {
  mapAtomCommandResult,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";

import { resolveDiscoveredServerUrl } from "~/browser/browserTargetResolver";
import type { BrowserSettingsReadError, OpenPreviewMutation } from "~/browser/openFileInPreview";
import { recordVisitForThread } from "~/browserHistoryStore";
import { startPanelOpen, useRightPanelStore } from "~/rightPanelStore";
import { openPreviewSession } from "./openPreviewSession";
import { previewRuntimeFor } from "~/browser/previewRuntime";

export async function openDiscoveredPort<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly port: DiscoveredLocalServer;
  readonly openPreview: OpenPreviewMutation<E>;
}): Promise<AtomCommandResult<void, E | BrowserSettingsReadError>> {
  return openLocalServerUrl({
    threadRef: input.threadRef,
    url: input.port.url,
    openPreview: input.openPreview,
  });
}

/**
 * Opens a server URL from the environment in a preview tab. A loopback URL is
 * rewritten for a remote client, so it reaches the environment's machine.
 */
export async function openLocalServerUrl<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly url: string;
  readonly openPreview: OpenPreviewMutation<E>;
}): Promise<AtomCommandResult<void, E | BrowserSettingsReadError>> {
  const openPanel = startPanelOpen();
  // A server tab runs on the environment, where loopback is already right.
  const resolvedUrl =
    previewRuntimeFor(input.threadRef.environmentId) === "server"
      ? input.url
      : resolveDiscoveredServerUrl(input.threadRef.environmentId, input.url);
  const result = await openPreviewSession({
    openPreview: input.openPreview,
    threadRef: input.threadRef,
    url: resolvedUrl,
  });
  return mapAtomCommandResult(result, (snapshot) => {
    recordVisitForThread(input.threadRef, input.url);
    openPanel(() => useRightPanelStore.getState().openBrowser(input.threadRef, snapshot.tabId));
  });
}
