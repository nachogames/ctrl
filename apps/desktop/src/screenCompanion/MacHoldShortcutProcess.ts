// oxlint-disable effecttsgo/node-builtin-import -- This macOS platform boundary spawns the native modifier-key poller with Node.

import * as NodeChildProcess from "node:child_process";

// Device-independent flags: either Control key plus either Option key, without Command or Shift,
// so Control+Option+Command window-manager chords never start the companion.
const CONTROL = 0x40000;
const OPTION = 0x80000;
const SHIFT = 0x20000;
const COMMAND = 0x100000;

// CoreGraphics registers osascript as a foreground app; go background-only first to avoid a Dock tile.
const POLLER_SCRIPT = `
ObjC.import("AppKit");
$.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyProhibited);
ObjC.import("CoreGraphics");
ObjC.import("unistd");
function run() {
  let held = false;
  let button = false;
  console.log("ready");
  while ($.getppid() !== 1) {
    const flags = $.CGEventSourceFlagsState(0);
    const pressed = (flags & ${CONTROL | OPTION | SHIFT | COMMAND}) === ${CONTROL | OPTION};
    if (pressed !== held) console.log(pressed ? "down" : "up");
    held = pressed;
    // Either source alone has missed presses on some setups, so a click counts if either sees it.
    const buttonDown = $.CGEventSourceButtonState(0, 0) || ($.NSEvent.pressedMouseButtons & 1) !== 0;
    if (!button && buttonDown) console.log("press");
    if (button && !buttonDown) console.log("click");
    button = buttonDown;
    delay(0.03);
  }
  return "orphaned";
}`;

/**
 * Reports Control+Option being pressed and released, and left clicks starting and finishing, anywhere on macOS.
 * Reading the global key and button state needs no Accessibility permission. Resolves to a stop function.
 */
export function startMacHoldShortcutProcess(input: {
  readonly onDown: () => void;
  readonly onUp: () => void;
  readonly onPress: () => void;
  readonly onClick: () => void;
  readonly onFailure: (error: Error) => void;
}): Promise<() => void> {
  const poller = NodeChildProcess.spawn(
    "/usr/bin/osascript",
    ["-l", "JavaScript", "-e", POLLER_SCRIPT],
    {
      stdio: ["ignore", "ignore", "pipe"],
    },
  );

  return new Promise((resolve, reject) => {
    let settled = false;
    let stopped = false;
    let buffered = "";
    const stop = () => {
      if (stopped) return;
      stopped = true;
      poller.kill();
    };
    const fail = (error: Error) => {
      if (stopped) return;
      stop();
      if (settled) input.onFailure(error);
      else {
        settled = true;
        reject(error);
      }
    };

    poller.stderr.on("data", (chunk: Buffer) => {
      buffered += chunk.toString();
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        const message = line.trim();
        if (message === "ready" && !settled) {
          settled = true;
          resolve(stop);
          continue;
        }
        if (!settled || stopped) continue;
        try {
          if (message === "down") input.onDown();
          else if (message === "up") input.onUp();
          else if (message === "press") input.onPress();
          else if (message === "click") input.onClick();
        } catch {}
      }
    });
    poller.once("error", fail);
    poller.once("exit", (code) =>
      fail(new Error(`Screen companion key helper exited with code ${code}`)),
    );
  });
}
