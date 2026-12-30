import { useAtomValue } from "@effect/atom-react";
import type { AppIcon } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { mobilePreferencesAtom } from "./preferences";
import { resolveAppIconPreference } from "../lib/appIconPreference";

export function useAppIconDesign(): AppIcon {
  const result = useAtomValue(mobilePreferencesAtom);
  return resolveAppIconPreference(AsyncResult.isSuccess(result) ? result.value.appIcon : undefined);
}
