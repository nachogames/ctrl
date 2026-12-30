import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/**
 * Spoken-reply atoms for every environment. Install and remove run one at a
 * time per environment; synthesize calls queue on the server's native permit.
 */
export function createSpeechEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { environmentId: string }) => environmentId,
  };
  return {
    /** Server-pushed settings, voice download progress, and readiness for one environment. */
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:speech:state",
      tag: WS_METHODS.subscribeSpeechState,
    }),
    install: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:speech:install",
      tag: WS_METHODS.speechInstall,
      scheduler,
      concurrency,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:speech:remove",
      tag: WS_METHODS.speechRemove,
      scheduler,
      concurrency,
    }),
    /** Speaks one sentence; returns base64 WAV. */
    synthesize: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:speech:synthesize",
      tag: WS_METHODS.speechSynthesize,
    }),
    /** Stores or removes a cloud voice provider's API key on the environment. */
    setCloudKey: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:speech:set-cloud-key",
      tag: WS_METHODS.speechSetCloudKey,
    }),
    /** The chosen cloud voice and its key, so this client can call the provider itself. */
    cloudVoiceAccess: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:speech:cloud-voice-access",
      tag: WS_METHODS.speechCloudVoiceAccess,
    }),
  };
}
