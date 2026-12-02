// @effect-diagnostics globalTimers:off -- Key-hold, trail and status timers run in Electron callbacks outside any Effect fiber.
import type {
  DesktopScreenCompanionCapture,
  DesktopScreenCompanionClicked,
  DesktopScreenCompanionDrawing,
  DesktopScreenCompanionEvent,
  DesktopScreenCompanionIsland,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import {
  SCREEN_COMPANION_EVENT_CHANNEL,
  SCREEN_COMPANION_OVERLAY_ACTION_CHANNEL,
  SCREEN_COMPANION_OVERLAY_COMMAND_CHANNEL,
} from "../ipc/channels.ts";
import { MAC_PERMISSION_SETTINGS_URLS } from "../permissions/MacPermission.ts";
import {
  type CompanionIsland,
  type IslandBox,
  type IslandElement,
  resolveCompanionIslandBinary,
  startCompanionIsland,
} from "./CompanionIslandProcess.ts";
import { startMacHoldShortcutProcess } from "./MacHoldShortcutProcess.ts";
import { SCREEN_COMPANION_OVERLAY_HTML } from "./overlayPage.ts";

/** A quick Control+Option tap belongs to other shortcuts; only a hold starts the companion. */
const HOLD_DELAY_MS = 180;
const TRAIL_INTERVAL_MS = 16;
/** "Thinking" stays up only this long if no drawing or clear arrives. */
const THINKING_TIMEOUT_MS = 45_000;
const REGION_POLL_MS = 50;
/** After a walkthrough click, give the app time to open its menu, dialog or page before capturing. */
const STEP_SETTLE_MS = 700;
/** Then wait for the screen to stop changing, so a page that is still loading is not what Shift sees. */
const STEP_STILL_INTERVAL_MS = 400;
const STEP_STILL_SHARE = 0.01;
const STEP_STILL_MAX_MS = 6000;
const CAPTURE_JPEG_QUALITY = 82;
/** Long edge of a capture; larger pictures cost the model upload and reading time for little gain. */
const CAPTURE_MAX_EDGE = 1280;
/** A click this close to a mark still counts as on it. */
const MARK_SLOP = 12;

export class DesktopScreenCompanion extends Context.Service<
  DesktopScreenCompanion,
  {
    /** `rendererId` is the main window's web contents, which receives the companion's events. */
    readonly setEnabled: (enabled: boolean, rendererId: number) => Effect.Effect<void>;
    readonly show: (drawing: DesktopScreenCompanionDrawing) => Effect.Effect<void>;
    readonly clear: Effect.Effect<void>;
    readonly setIsland: (state: DesktopScreenCompanionIsland) => Effect.Effect<void>;
    readonly cue: (indexes: ReadonlyArray<number>) => Effect.Effect<void>;
    readonly voice: Effect.Effect<string | null>;
    readonly speak: (key: string, text: string) => Effect.Effect<void>;
    readonly hush: Effect.Effect<void>;
  }
>()("@t3tools/desktop/screenCompanion/DesktopScreenCompanion") {}

interface CaptureGeometry {
  readonly bounds: Electron.Rectangle;
  readonly width: number;
  readonly height: number;
}

/** Where the overlay has controls, in overlay-window coordinates. */
type OverlayRegion = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

type OverlayAction =
  | { readonly type: "regions"; readonly regions: ReadonlyArray<OverlayRegion> }
  | { readonly type: "chip"; readonly text: string }
  | { readonly type: "clear" };

function readOverlayAction(value: unknown): OverlayAction | null {
  if (typeof value !== "object" || value === null) return null;
  const action = value as Record<string, unknown>;
  if (action.type === "regions" && Array.isArray(action.regions))
    return {
      type: "regions",
      regions: action.regions.slice(0, 8).flatMap((entry: unknown) => {
        if (typeof entry !== "object" || entry === null) return [];
        const { x, y, width, height } = entry as Record<string, unknown>;
        return typeof x === "number" &&
          typeof y === "number" &&
          typeof width === "number" &&
          typeof height === "number"
          ? [{ x, y, width, height }]
          : [];
      }),
    };
  if (action.type === "chip" && typeof action.text === "string" && action.text.trim() !== "")
    return { type: "chip", text: action.text.trim().slice(0, 200) };
  if (action.type === "clear") return { type: "clear" };
  return null;
}

/** True once screen recording is allowed; the first call asks macOS, later ones open its settings. */
async function ensureScreenCapturePermission(): Promise<boolean> {
  const status = () => Electron.systemPreferences.getMediaAccessStatus("screen");
  if (status() === "granted") return true;
  if (status() === "not-determined") {
    await Electron.desktopCapturer
      .getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } })
      .catch(() => undefined);
    if (status() === "granted") return true;
  }
  await Electron.shell
    .openExternal(MAC_PERMISSION_SETTINGS_URLS["screen-recording"])
    .catch(() => undefined);
  return false;
}

async function captureDisplay(
  display: Electron.Display,
): Promise<DesktopScreenCompanionCapture | null> {
  const scale = Math.min(1, CAPTURE_MAX_EDGE / Math.max(display.size.width, display.size.height));
  const sources = await Electron.desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.round(display.size.width * scale),
      height: Math.round(display.size.height * scale),
    },
  });
  const source =
    sources.find((candidate) => candidate.display_id === String(display.id)) ?? sources[0];
  if (!source || source.thumbnail.isEmpty()) return null;
  const { width, height } = source.thumbnail.getSize();
  const jpeg = source.thumbnail.toJPEG(CAPTURE_JPEG_QUALITY);
  return {
    dataUrl: `data:image/jpeg;base64,${jpeg.toString("base64")}`,
    sizeBytes: jpeg.length,
    width,
    height,
  };
}

/** A tiny grayscale-ish fingerprint of the display, cheap enough to take a few times a second. */
async function sampleDisplay(display: Electron.Display): Promise<Buffer | null> {
  const sources = await Electron.desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: 160, height: 100 },
  });
  const source =
    sources.find((candidate) => candidate.display_id === String(display.id)) ?? sources[0];
  return source && !source.thumbnail.isEmpty() ? source.thumbnail.toBitmap() : null;
}

/** Share of pixels that visibly changed; a blinking caret or spinner stays under the still threshold. */
function changedShare(before: Buffer, after: Buffer): number {
  if (before.length !== after.length) return 1;
  let changed = 0;
  for (let index = 0; index < before.length; index += 4) {
    const delta =
      Math.abs(before[index]! - after[index]!) +
      Math.abs(before[index + 1]! - after[index + 1]!) +
      Math.abs(before[index + 2]! - after[index + 2]!);
    if (delta > 36) changed++;
  }
  return changed / (before.length / 4);
}

type Stroke = DesktopScreenCompanionDrawing["strokes"][number];

/** The area a stroke marks, in display points, or null for marks that only point. */
function markedBox(stroke: Stroke): IslandBox | null {
  const left = Math.min(stroke.x, stroke.x2);
  const right = Math.max(stroke.x, stroke.x2);
  switch (stroke.kind) {
    case "highlight":
    case "circle": {
      const top = Math.min(stroke.y, stroke.y2);
      return { x: left, y: top, width: right - left, height: Math.max(stroke.y, stroke.y2) - top };
    }
    case "underline": {
      // A tall span is the box around the words; a flat one is a line just under them.
      const top = Math.min(stroke.y, stroke.y2);
      const bottom = Math.max(stroke.y, stroke.y2);
      return bottom - top > 12
        ? { x: left, y: top, width: right - left, height: bottom - top }
        : { x: left, y: top - 26, width: right - left, height: 28 };
    }
    case "arrow":
      return null;
  }
}

/** Models often give an underline the corners of the text's box; it is drawn level along the bottom. */
function flatUnderline(stroke: Stroke): Stroke {
  if (stroke.kind !== "underline" || stroke.y === stroke.y2) return stroke;
  const y = Math.max(stroke.y, stroke.y2);
  return {
    ...stroke,
    x: Math.min(stroke.x, stroke.x2),
    x2: Math.max(stroke.x, stroke.x2),
    y,
    y2: y,
  };
}

/** Fits a stroke to the control it marks; `frame` is in the same display points. */
function fitStroke(stroke: Stroke, frame: IslandBox): Stroke {
  const pad = stroke.kind === "circle" ? 6 : 3;
  if (stroke.kind === "underline") {
    const y = Math.round(frame.y + frame.height + 3);
    return { ...stroke, x: Math.round(frame.x), x2: Math.round(frame.x + frame.width), y, y2: y };
  }
  return {
    ...stroke,
    x: Math.round(frame.x - pad),
    y: Math.round(frame.y - pad),
    x2: Math.round(frame.x + frame.width + pad),
    y2: Math.round(frame.y + frame.height + pad),
  };
}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const preloadPath = environment.path.join(environment.dirname, "screen-companion-preload.cjs");
  const supported = environment.platform === "darwin";

  let rendererId: number | null = null;
  let stopPoller: (() => void) | null = null;
  let starting = false;
  let overlay: Electron.BrowserWindow | null = null;
  /** Commands sent before the overlay page loads, delivered in order once it has. */
  let pending: unknown[] | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let trailTimer: ReturnType<typeof setInterval> | null = null;
  let thinkingTimer: ReturnType<typeof setTimeout> | null = null;
  let holding = false;
  let holdDisplay: Electron.Display | null = null;
  let lastCapture: CaptureGeometry | null = null;
  /** Set while a walkthrough step is on screen: the user's next click advances it. */
  let awaitingClick = false;
  let stepTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped by every clear; a step that started before it is not sent. */
  let stepGeneration = 0;
  /** What the walkthrough step marked, in global screen points. */
  let marks: ReadonlyArray<IslandBox> = [];
  /** The control under the pointer when the walkthrough click began, read before the app reacts. */
  let pressed: Promise<IslandElement | null> | null = null;
  let island: CompanionIsland | null = null;
  let islandStarting = false;

  const dispatch = (event: DesktopScreenCompanionEvent) => {
    if (rendererId === null) return;
    const contents = Electron.webContents.fromId(rendererId);
    if (contents && !contents.isDestroyed()) contents.send(SCREEN_COMPANION_EVENT_CHANNEL, event);
  };

  const command = (value: unknown) => {
    if (!overlay || overlay.isDestroyed()) return;
    if (pending) pending.push(value);
    else overlay.webContents.send(SCREEN_COMPANION_OVERLAY_COMMAND_CHANNEL, value);
  };

  const setThinking = (on: boolean) => {
    if (thinkingTimer) clearTimeout(thinkingTimer);
    thinkingTimer = null;
    command({ type: "status", text: on ? "Thinking" : "" });
    if (on) thinkingTimer = setTimeout(() => setThinking(false), THINKING_TIMEOUT_MS);
  };

  let regions: ReadonlyArray<OverlayRegion> = [];
  let regionTimer: ReturnType<typeof setInterval> | null = null;
  let takingMouse = false;
  const takeMouse = (take: boolean) => {
    if (take === takingMouse || !overlay || overlay.isDestroyed()) return;
    takingMouse = take;
    overlay.setIgnoreMouseEvents(!take);
  };
  /** Polls the pointer only while the overlay shows controls, and takes the mouse over them. */
  const watchRegions = (next: ReadonlyArray<OverlayRegion>) => {
    regions = next;
    if (regions.length === 0) {
      if (regionTimer) clearInterval(regionTimer);
      regionTimer = null;
      takeMouse(false);
      return;
    }
    regionTimer ??= setInterval(() => {
      if (!overlay || overlay.isDestroyed() || !overlay.isVisible()) return takeMouse(false);
      const point = Electron.screen.getCursorScreenPoint();
      const bounds = overlay.getBounds();
      const x = point.x - bounds.x;
      const y = point.y - bounds.y;
      takeMouse(
        regions.some(
          (region) =>
            x >= region.x &&
            x <= region.x + region.width &&
            y >= region.y &&
            y <= region.y + region.height,
        ),
      );
    }, REGION_POLL_MS);
  };

  const onOverlayAction = (event: Electron.IpcMainEvent, value: unknown) => {
    if (!overlay || overlay.isDestroyed() || event.sender.id !== overlay.webContents.id) return;
    const action = readOverlayAction(value);
    if (!action) return;
    switch (action.type) {
      case "regions":
        watchRegions(action.regions);
        return;
      case "chip":
        command({ type: "clear" });
        setThinking(true);
        dispatch({ type: "chip", text: action.text });
        return;
      case "clear":
        clearOverlay();
        dispatch({ type: "cleared" });
        return;
    }
  };
  Electron.ipcMain.on(SCREEN_COMPANION_OVERLAY_ACTION_CHANNEL, onOverlayAction);

  /** The overlay is created once and moved to whichever display the user holds the keys over. */
  const showOverlay = (display: Electron.Display) => {
    if (!overlay || overlay.isDestroyed()) {
      overlay = new Electron.BrowserWindow({
        ...display.bounds,
        show: false,
        frame: false,
        transparent: true,
        hasShadow: false,
        resizable: false,
        movable: false,
        focusable: false,
        skipTaskbar: true,
        enableLargerThanScreen: true,
        type: "panel",
        webPreferences: {
          preload: preloadPath,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
        },
      });
      overlay.setAlwaysOnTop(true, "screen-saver");
      // Without skipTransformProcessType, macOS turns the whole app into an accessory and hides its Dock icon.
      overlay.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
      overlay.setIgnoreMouseEvents(true);
      takingMouse = false;
      pending = [];
      const created = overlay;
      created.webContents.once("did-finish-load", () => {
        const queued = pending ?? [];
        pending = null;
        for (const value of queued)
          created.webContents.send(SCREEN_COMPANION_OVERLAY_COMMAND_CHANNEL, value);
      });
      void overlay.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(SCREEN_COMPANION_OVERLAY_HTML)}`,
      );
    } else {
      overlay.setBounds(display.bounds);
    }
    if (!overlay.isVisible()) overlay.showInactive();
  };

  const clearOverlay = () => {
    awaitingClick = false;
    marks = [];
    pressed = null;
    // A walkthrough click still settling is dropped too, so Stop or Clear ends the walkthrough.
    if (stepTimer) clearTimeout(stepTimer);
    stepTimer = null;
    stepGeneration++;
    setThinking(false);
    command({ type: "clear" });
    watchRegions([]);
    if (overlay && !overlay.isDestroyed()) overlay.hide();
  };

  const stopTrail = () => {
    if (trailTimer) clearInterval(trailTimer);
    trailTimer = null;
  };

  const beginHold = () => {
    holdTimer = null;
    holding = true;
    awaitingClick = false;
    const cursor = Electron.screen.getCursorScreenPoint();
    const display = Electron.screen.getDisplayNearestPoint(cursor);
    holdDisplay = display;
    island?.prepare(cursor.x, cursor.y);
    showOverlay(display);
    command({ type: "trail-start" });
    dispatch({ type: "hold-start" });
    let last = { x: Number.NaN, y: Number.NaN };
    trailTimer = setInterval(() => {
      const point = Electron.screen.getCursorScreenPoint();
      if (point.x === last.x && point.y === last.y) return;
      last = point;
      command({
        type: "trail-point",
        x: point.x - display.bounds.x,
        y: point.y - display.bounds.y,
      });
    }, TRAIL_INTERVAL_MS);
  };

  const endHold = () => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
      return;
    }
    if (!holding) return;
    holding = false;
    stopTrail();
    const display = holdDisplay;
    holdDisplay = null;
    if (!display) return;
    setThinking(true);
    // The trail is still on screen, so the capture shows what the user pointed at.
    void ensureScreenCapturePermission()
      .then((allowed) => {
        if (allowed) return captureDisplay(display);
        command({ type: "status", text: "Allow Screen Recording for Ctrl in System Settings" });
        return null;
      })
      .catch(() => null)
      .then((capture) => {
        if (capture) lastCapture = { bounds: display.bounds, ...capture };
        dispatch({ type: "hold-end", capture });
      });
  };

  const onPress = () => {
    if (!awaitingClick || holding || holdTimer || takingMouse || stepTimer || !island) return;
    const point = Electron.screen.getCursorScreenPoint();
    pressed = island.describe(point.x, point.y);
  };

  const onClick = () => {
    // Clicks on Shift's own notepad or buttons are not a step in the app being explained.
    if (!awaitingClick || holding || holdTimer || takingMouse || stepTimer) return;
    awaitingClick = false;
    const point = Electron.screen.getCursorScreenPoint();
    const target = pressed ?? Promise.resolve(null);
    pressed = null;
    const onMark =
      marks.length === 0
        ? null
        : marks.some(
            (mark) =>
              point.x >= mark.x - MARK_SLOP &&
              point.x <= mark.x + mark.width + MARK_SLOP &&
              point.y >= mark.y - MARK_SLOP &&
              point.y <= mark.y + mark.height + MARK_SLOP,
          );
    const display = Electron.screen.getDisplayNearestPoint(point);
    command({ type: "clear" });
    setThinking(true);
    const generation = stepGeneration;
    stepTimer = setTimeout(() => {
      void waitForStillScreen(display)
        .then(() => ensureScreenCapturePermission())
        .then((allowed) => (allowed ? captureDisplay(display) : null))
        .catch(() => null)
        .then(async (capture) => {
          const element = await target;
          if (generation !== stepGeneration) return;
          stepTimer = null;
          // Holding the keys during the wait starts a new question instead.
          if (holding) return;
          if (capture) lastCapture = { bounds: display.bounds, ...capture };
          const scaleX = capture ? capture.width / display.bounds.width : 1;
          const scaleY = capture ? capture.height / display.bounds.height : 1;
          dispatch({
            type: "step",
            capture,
            x: Math.round((point.x - display.bounds.x) * scaleX),
            y: Math.round((point.y - display.bounds.y) * scaleY),
            clicked: describeClick(element, onMark),
          });
        });
    }, STEP_SETTLE_MS);
  };

  const waitForStillScreen = async (display: Electron.Display) => {
    let previous = await sampleDisplay(display);
    for (
      let waited = 0;
      previous && !holding && waited < STEP_STILL_MAX_MS;
      waited += STEP_STILL_INTERVAL_MS
    ) {
      await new Promise((resolve) => setTimeout(resolve, STEP_STILL_INTERVAL_MS));
      const next = await sampleDisplay(display);
      if (!next || changedShare(previous, next) < STEP_STILL_SHARE) return;
      previous = next;
    }
  };

  /** The island and Accessibility lookups are extras: without the helper, the companion still works. */
  const startIsland = async () => {
    if (island || islandStarting) return;
    islandStarting = true;
    try {
      const binary = await resolveCompanionIslandBinary({
        isPackaged: environment.isPackaged,
        resourcesPath: environment.resourcesPath,
        rootDir: environment.rootDir,
      }).catch(() => null);
      // The companion may have been turned off during the build.
      const enabled = () => stopPoller !== null;
      if (!binary || !enabled()) return;
      const started = await startCompanionIsland({
        binary,
        onStop: () => {
          clearOverlay();
          dispatch({ type: "stop" });
        },
        onClear: () => {
          clearOverlay();
          dispatch({ type: "cleared" });
        },
        onSpeech: (speech) => dispatch({ type: "speech", ...speech }),
        onExit: () => {
          island = null;
        },
      });
      if (enabled()) island = started;
      else started?.stop();
    } finally {
      islandStarting = false;
    }
  };

  const enable = async () => {
    if (stopPoller || starting) return;
    starting = true;
    try {
      stopPoller = await startMacHoldShortcutProcess({
        onDown: () => {
          if (!holding && !holdTimer) holdTimer = setTimeout(beginHold, HOLD_DELAY_MS);
        },
        onUp: endHold,
        onPress,
        onClick,
        onFailure: () => {
          stopPoller = null;
          endHold();
        },
      });
    } catch {
      stopPoller = null;
    } finally {
      starting = false;
    }
    if (stopPoller) void startIsland();
  };

  const disable = () => {
    stopPoller?.();
    stopPoller = null;
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = null;
    holding = false;
    if (stepTimer) clearTimeout(stepTimer);
    stepTimer = null;
    stopTrail();
    clearOverlay();
    island?.stop();
    island = null;
  };

  /** Fits each mark to the real control under it, when Accessibility finds one of a similar size. */
  const snapStrokes = async (
    drawn: ReadonlyArray<Stroke>,
    bounds: Electron.Rectangle,
  ): Promise<Stroke[]> => {
    const strokes = drawn.map(flatUnderline);
    const boxes = drawn.map(markedBox);
    const queries = boxes.flatMap((box) =>
      box === null ? [] : [{ ...box, x: box.x + bounds.x, y: box.y + bounds.y }],
    );
    if (!island || queries.length === 0) return [...strokes];
    const found = await island.snap(queries);
    let next = 0;
    return strokes.map((stroke, index) => {
      if (boxes[index] === null) return stroke;
      const frame = found[next++];
      return frame
        ? fitStroke(stroke, { ...frame, x: frame.x - bounds.x, y: frame.y - bounds.y })
        : stroke;
    });
  };

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      disable();
      Electron.ipcMain.removeListener(SCREEN_COMPANION_OVERLAY_ACTION_CHANNEL, onOverlayAction);
      if (overlay && !overlay.isDestroyed()) overlay.destroy();
      overlay = null;
    }),
  );

  return DesktopScreenCompanion.of({
    setEnabled: Effect.fn("DesktopScreenCompanion.setEnabled")(function* (enabled, id) {
      if (!supported) return;
      rendererId = enabled ? id : null;
      if (enabled) yield* Effect.promise(enable);
      else disable();
    }),
    show: Effect.fn("DesktopScreenCompanion.show")(function* (drawing) {
      const capture = lastCapture;
      if (!capture) return;
      const { bounds } = capture;
      const scaleX = bounds.width / capture.width;
      const scaleY = bounds.height / capture.height;
      const scaled = drawing.strokes.map((stroke) => ({
        ...stroke,
        x: Math.round(stroke.x * scaleX),
        y: Math.round(stroke.y * scaleY),
        x2: Math.round(stroke.x2 * scaleX),
        y2: Math.round(stroke.y2 * scaleY),
      }));
      const strokes = yield* Effect.promise(() => snapStrokes(scaled, bounds));
      yield* Effect.sync(() => {
        showOverlay(Electron.screen.getDisplayMatching(bounds));
        setThinking(false);
        awaitingClick = drawing.waitForClick === true;
        marks = awaitingClick
          ? strokes.flatMap((stroke) => {
              const box = markedBox(stroke) ?? {
                x: stroke.x2 - 20,
                y: stroke.y2 - 20,
                width: 40,
                height: 40,
              };
              return [{ ...box, x: box.x + bounds.x, y: box.y + bounds.y }];
            })
          : [];
        command({ type: "draw", drawing: { ...drawing, strokes } });
      });
    }),
    clear: Effect.sync(clearOverlay),
    setIsland: Effect.fn("DesktopScreenCompanion.setIsland")(function* (state) {
      yield* Effect.sync(() => island?.show(state));
    }),
    voice: Effect.promise(() => island?.voice() ?? Promise.resolve(null)),
    speak: Effect.fn("DesktopScreenCompanion.speak")(function* (key, text) {
      yield* Effect.sync(() => {
        // Without the helper nothing can speak; ending at once lets the web fall back.
        if (island) island.speak(key, text);
        else dispatch({ type: "speech", key, phase: "end" });
      });
    }),
    hush: Effect.sync(() => island?.hush()),
    cue: Effect.fn("DesktopScreenCompanion.cue")(function* (indexes) {
      yield* Effect.sync(() => command({ type: "cue", indexes: indexes.slice(0, 16) }));
    }),
  });
});

function describeClick(
  element: IslandElement | null,
  onMark: boolean | null,
): DesktopScreenCompanionClicked | null {
  if (element === null && onMark === null) return null;
  return { role: element?.role ?? "element", label: element?.label ?? "", onMark };
}

export const layer = Layer.effect(DesktopScreenCompanion, make);
