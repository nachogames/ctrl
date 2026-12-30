import { createSpeechEnvironmentAtoms } from "@t3tools/client-runtime/state/speech";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SpeechState } from "@t3tools/contracts/speech";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

/** Spoken replies, synthesized by the environment with the voice chosen in its settings. */
export const speechEnvironment = createSpeechEnvironmentAtoms(connectionAtomRuntime);

/** The environment's spoken-reply settings and readiness; null until loaded or on older servers. */
export function useSpeechState(environmentId: EnvironmentId | null): SpeechState | null {
  return useEnvironmentQuery(
    environmentId === null ? null : speechEnvironment.state({ environmentId, input: {} }),
  ).data;
}
