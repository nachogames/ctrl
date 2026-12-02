import { readHtmlRenderReference, type HtmlRenderReference } from "./htmlRender.ts";

export const SCREEN_DRAW_TOOL_NAME = "screen_draw";
export const SCREEN_DRAW_MAX_CHIPS = 3;
export const SCREEN_DRAW_MAX_LABEL_LENGTH = 80;
export const SCREEN_DRAW_MAX_CHIP_LENGTH = 60;
export const SCREEN_DRAW_MAX_STROKES = 8;
export const SCREEN_DRAW_STROKE_KINDS = ["highlight", "circle", "underline", "arrow"] as const;
export const SCREEN_DRAW_MAX_NOTE_LENGTH = 600;
/** The spoken script, with SSML `<mark name="…"/>` tags where strokes are drawn. */
export const SCREEN_DRAW_MAX_SCRIPT_LENGTH = 1_200;
export const SCREEN_DRAW_MAX_MARK_LENGTH = 16;
export const SCREEN_DRAW_MAX_SKETCH_SHAPES = 16;
export const SCREEN_DRAW_SKETCH_KINDS = ["line", "arrow", "box", "circle", "text"] as const;
/** The note's sketch area, in its own coordinates. */
export const SCREEN_DRAW_SKETCH_WIDTH = 400;
export const SCREEN_DRAW_SKETCH_HEIGHT = 240;
/** Screenshot coordinates are bounded so a stray number cannot place a mark off any display. */
export const SCREEN_DRAW_MAX_COORDINATE = 20_000;

/**
 * A gesture Shift's cursor makes on the screen, from (x, y) to (x2, y2) in screenshot pixels:
 * a highlighter drag over that box, a loop around it, a line under it, or an arrow to (x2, y2).
 */
export interface ScreenDrawStroke {
  readonly kind: (typeof SCREEN_DRAW_STROKE_KINDS)[number];
  readonly x: number;
  readonly y: number;
  readonly x2: number;
  readonly y2: number;
  readonly label?: string;
  /** The `<mark name="…"/>` in the script where this stroke is drawn. */
  readonly mark?: string;
  /** Words of the spoken reply this mark goes with; it is drawn as they are said. */
  readonly say?: string;
}

/** One pen shape in the note's sketch area. `text` writes its text at (x, y). */
export interface ScreenDrawSketchShape {
  readonly kind: (typeof SCREEN_DRAW_SKETCH_KINDS)[number];
  readonly x: number;
  readonly y: number;
  readonly x2?: number;
  readonly y2?: number;
  readonly text?: string;
}

/** Shift's own notepad page, which its cursor writes and sketches on. */
export interface ScreenDrawNote {
  readonly title?: string;
  readonly text?: string;
  readonly sketch: ReadonlyArray<ScreenDrawSketchShape>;
}

/**
 * What Shift asked the screen companion to show: cursor strokes, a notepad, follow-up chips.
 * `waitForClick` means this is one step of a walkthrough: the user's next click sends Shift a
 * fresh capture so it can show the following step.
 */
export interface ScreenDrawReference {
  readonly strokes: ReadonlyArray<ScreenDrawStroke>;
  readonly note?: ScreenDrawNote;
  readonly card?: HtmlRenderReference;
  readonly chips: ReadonlyArray<string>;
  readonly waitForClick?: true;
  /** What Shift says aloud while it draws, with `<mark name="…"/>` tags. */
  readonly script?: string;
}

function readText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().slice(0, max);
  return text.length > 0 ? text : undefined;
}

function readCoordinate(value: unknown, max = SCREEN_DRAW_MAX_COORDINATE): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max
    ? Math.round(value)
    : undefined;
}

function readKind<const Kind extends string>(
  value: unknown,
  kinds: ReadonlyArray<Kind>,
): Kind | undefined {
  return kinds.find((kind) => kind === value);
}

function readStroke(entry: unknown): ScreenDrawStroke[] {
  if (typeof entry !== "object" || entry === null) return [];
  const { kind, x, y, x2, y2, label, mark, say } = entry as Record<string, unknown>;
  const strokeKind = readKind(kind, SCREEN_DRAW_STROKE_KINDS);
  const points = [x, y, x2, y2].map((value) => readCoordinate(value));
  const [x1, y1, xEnd, yEnd] = points;
  if (
    strokeKind === undefined ||
    x1 === undefined ||
    y1 === undefined ||
    xEnd === undefined ||
    yEnd === undefined
  )
    return [];
  const text = readText(label, SCREEN_DRAW_MAX_LABEL_LENGTH);
  const cue = readText(say, SCREEN_DRAW_MAX_LABEL_LENGTH);
  const markName = readText(mark, SCREEN_DRAW_MAX_MARK_LENGTH);
  return [
    {
      kind: strokeKind,
      x: x1,
      y: y1,
      x2: xEnd,
      y2: yEnd,
      ...(text === undefined ? {} : { label: text }),
      ...(markName === undefined ? {} : { mark: markName }),
      ...(cue === undefined ? {} : { say: cue }),
    },
  ];
}

function readSketchShape(entry: unknown): ScreenDrawSketchShape[] {
  if (typeof entry !== "object" || entry === null) return [];
  const { kind, x, y, x2, y2, text } = entry as Record<string, unknown>;
  const shapeKind = readKind(kind, SCREEN_DRAW_SKETCH_KINDS);
  const left = readCoordinate(x, SCREEN_DRAW_SKETCH_WIDTH);
  const top = readCoordinate(y, SCREEN_DRAW_SKETCH_HEIGHT);
  if (shapeKind === undefined || left === undefined || top === undefined) return [];
  if (shapeKind === "text") {
    const words = readText(text, SCREEN_DRAW_MAX_LABEL_LENGTH);
    return words === undefined ? [] : [{ kind: shapeKind, x: left, y: top, text: words }];
  }
  const right = readCoordinate(x2, SCREEN_DRAW_SKETCH_WIDTH);
  const bottom = readCoordinate(y2, SCREEN_DRAW_SKETCH_HEIGHT);
  if (right === undefined || bottom === undefined) return [];
  return [{ kind: shapeKind, x: left, y: top, x2: right, y2: bottom }];
}

function readNote(value: unknown): ScreenDrawNote | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { title, text, sketch } = value as Record<string, unknown>;
  const noteTitle = readText(title, SCREEN_DRAW_MAX_LABEL_LENGTH);
  const noteText = readText(text, SCREEN_DRAW_MAX_NOTE_LENGTH);
  const shapes = (Array.isArray(sketch) ? sketch : [])
    .slice(0, SCREEN_DRAW_MAX_SKETCH_SHAPES)
    .flatMap(readSketchShape);
  if (noteText === undefined && shapes.length === 0) return undefined;
  return {
    ...(noteTitle === undefined ? {} : { title: noteTitle }),
    ...(noteText === undefined ? {} : { text: noteText }),
    sketch: shapes,
  };
}

export function readScreenDrawReference(value: unknown): ScreenDrawReference | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { strokes, note, card, chips, waitForClick, script } = value as Record<string, unknown>;
  const scriptText = readText(script, SCREEN_DRAW_MAX_SCRIPT_LENGTH);
  const readChips = (Array.isArray(chips) ? chips : [])
    .slice(0, SCREEN_DRAW_MAX_CHIPS)
    .flatMap((chip) => {
      const text = readText(chip, SCREEN_DRAW_MAX_CHIP_LENGTH);
      return text === undefined ? [] : [text];
    });
  const readStrokes = (Array.isArray(strokes) ? strokes : [])
    .slice(0, SCREEN_DRAW_MAX_STROKES)
    .flatMap(readStroke);
  const readCard = readHtmlRenderReference(card);
  const noteValue = readNote(note);
  if (
    readStrokes.length === 0 &&
    noteValue === undefined &&
    readCard === undefined &&
    readChips.length === 0 &&
    waitForClick !== true &&
    scriptText === undefined
  )
    return undefined;
  return {
    strokes: readStrokes,
    ...(noteValue === undefined ? {} : { note: noteValue }),
    ...(readCard === undefined ? {} : { card: readCard }),
    chips: readChips,
    ...(waitForClick === true ? { waitForClick } : {}),
    ...(scriptText === undefined ? {} : { script: scriptText }),
  };
}
