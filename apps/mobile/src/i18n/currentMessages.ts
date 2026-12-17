import { getMessages, mSource, onLocaleChange, type M } from "gt-react-native";

let current: M = mSource;
let loading = false;

function load() {
  loading = true;
  getMessages().then(
    (resolve) => {
      current = resolve;
    },
    // Before initializeGT runs there is no locale yet; the next call tries again.
    () => {
      loading = false;
    },
  );
}

onLocaleChange(load);

/**
 * Resolves a `msg()` synchronously in the last loaded language (English until it loads), for
 * native call and alert text produced outside React. Prefer `useMessages()` or `getMessages()`.
 */
export const mNow = ((message, values) => {
  if (!loading) load();
  return current(message, values);
}) as M;
