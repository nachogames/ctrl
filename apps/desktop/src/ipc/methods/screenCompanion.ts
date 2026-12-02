import { DesktopScreenCompanionDrawing, DesktopScreenCompanionIsland } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopScreenCompanion from "../../screenCompanion/DesktopScreenCompanion.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

class ScreenCompanionUnauthorizedSenderError extends Schema.TaggedError<ScreenCompanionUnauthorizedSenderError>()(
  "ScreenCompanionUnauthorizedSenderError",
  {},
) {
  override get message(): string {
    return "Screen companion request was rejected.";
  }
}

/** Only the main window drives the companion; it is also the one that receives its events. */
const ensureMainSender = Effect.fn("desktop.ipc.screenCompanion.ensureMainSender")(function* (
  event: DesktopIpc.DesktopIpcInvokeEvent | undefined,
) {
  const main = yield* (yield* ElectronWindow.ElectronWindow).main;
  if (event === undefined || Option.isNone(main) || main.value.webContents.id !== event.sender.id)
    return yield* new ScreenCompanionUnauthorizedSenderError();
  return event.sender.id;
});

export const setScreenCompanionEnabled = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_SCREEN_COMPANION_ENABLED_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.screenCompanion.setEnabled")(function* (enabled, event) {
    const senderId = yield* ensureMainSender(event);
    yield* (yield* DesktopScreenCompanion.DesktopScreenCompanion).setEnabled(enabled, senderId);
  }),
});

export const showScreenCompanionDrawing = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SHOW_SCREEN_COMPANION_DRAWING_CHANNEL,
  payload: DesktopScreenCompanionDrawing,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.screenCompanion.show")(function* (drawing, event) {
    yield* ensureMainSender(event);
    yield* (yield* DesktopScreenCompanion.DesktopScreenCompanion).show(drawing);
  }),
});

export const clearScreenCompanion = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CLEAR_SCREEN_COMPANION_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.screenCompanion.clear")(function* (_, event) {
    yield* ensureMainSender(event);
    yield* (yield* DesktopScreenCompanion.DesktopScreenCompanion).clear;
  }),
});

export const setScreenCompanionIsland = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_SCREEN_COMPANION_ISLAND_CHANNEL,
  payload: DesktopScreenCompanionIsland,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.screenCompanion.setIsland")(function* (state, event) {
    yield* ensureMainSender(event);
    yield* (yield* DesktopScreenCompanion.DesktopScreenCompanion).setIsland(state);
  }),
});

export const cueScreenCompanionStrokes = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CUE_SCREEN_COMPANION_STROKES_CHANNEL,
  payload: Schema.Array(Schema.Int),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.screenCompanion.cue")(function* (indexes, event) {
    yield* ensureMainSender(event);
    yield* (yield* DesktopScreenCompanion.DesktopScreenCompanion).cue(indexes);
  }),
});

export const getScreenCompanionVoice = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_SCREEN_COMPANION_VOICE_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.screenCompanion.voice")(function* (_, event) {
    yield* ensureMainSender(event);
    return yield* (yield* DesktopScreenCompanion.DesktopScreenCompanion).voice;
  }),
});

export const speakScreenCompanion = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SPEAK_SCREEN_COMPANION_CHANNEL,
  payload: Schema.Struct({ key: Schema.String, text: Schema.String }),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.screenCompanion.speak")(function* (input, event) {
    yield* ensureMainSender(event);
    yield* (yield* DesktopScreenCompanion.DesktopScreenCompanion).speak(input.key, input.text);
  }),
});

export const hushScreenCompanion = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.HUSH_SCREEN_COMPANION_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.screenCompanion.hush")(function* (_, event) {
    yield* ensureMainSender(event);
    yield* (yield* DesktopScreenCompanion.DesktopScreenCompanion).hush;
  }),
});
