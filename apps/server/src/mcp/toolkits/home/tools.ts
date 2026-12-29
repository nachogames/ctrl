import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { HomeWatch } from "@t3tools/contracts/home";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  HTML_RENDER_MAX_HEIGHT,
  HTML_RENDER_MAX_TITLE_LENGTH,
  HTML_RENDER_MIN_HEIGHT,
} from "@t3tools/shared/htmlRender";
import {
  SCREEN_DRAW_MAX_CHIP_LENGTH,
  SCREEN_DRAW_MAX_CHIPS,
  SCREEN_DRAW_MAX_COORDINATE,
  SCREEN_DRAW_MAX_LABEL_LENGTH,
  SCREEN_DRAW_MAX_NOTE_LENGTH,
  SCREEN_DRAW_MAX_SKETCH_SHAPES,
  SCREEN_DRAW_MAX_STROKES,
  SCREEN_DRAW_SKETCH_HEIGHT,
  SCREEN_DRAW_SKETCH_KINDS,
  SCREEN_DRAW_SKETCH_WIDTH,
  SCREEN_DRAW_STROKE_KINDS,
  SCREEN_DRAW_TOOL_NAME,
  SCREEN_DRAW_MAX_MARK_LENGTH,
  SCREEN_DRAW_MAX_SCRIPT_LENGTH,
} from "@t3tools/shared/screenDraw";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as FleetService from "../../../home/FleetService.ts";
import * as HomeService from "../../../home/HomeService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HomeService.HomeService,
    FleetService.FleetService,
  ],
};

const ThreadWatchTool = Tool.make("t3_thread_watch", {
  ...shared,
  description:
    "Shift only. Choose which threads wake Shift. watch/unwatch one thread (threadId, optional environmentId), or watch_all/unwatch_all for every thread in every environment the desktop app is connected to. Threads Shift launches are already watched. A watch ends when its thread is settled or archived. Returns what Shift now watches.",
  parameters: Schema.Struct({
    action: Schema.Literals(["watch", "unwatch", "watch_all", "unwatch_all"]),
    // Not a linked-environment target: the watch is kept here, whichever machine the thread is on.
    environmentId: Schema.optional(
      EnvironmentId.annotate({ description: "The thread's environment. Omit for this one." }),
    ),
    threadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({ watchAll: Schema.Boolean, watches: Schema.Array(HomeWatch) }),
}).annotate(Tool.Destructive, false);

const Coordinate = Schema.Number.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(SCREEN_DRAW_MAX_COORDINATE),
);

const SketchX = Schema.Number.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(SCREEN_DRAW_SKETCH_WIDTH),
);
const SketchY = Schema.Number.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(SCREEN_DRAW_SKETCH_HEIGHT),
);
const ShortLabel = Schema.String.check(Schema.isMaxLength(SCREEN_DRAW_MAX_LABEL_LENGTH));

const ScreenDrawTool = Tool.make(SCREEN_DRAW_TOOL_NAME, {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HtmlRender.HtmlRender,
  ],
  description: `Shift only. Draw on the user's screen after a message that came with a screen capture. script: your whole spoken answer, two or three short sentences, with an SSML <mark name="1"/> tag right before the words each stroke goes with; it is read aloud and each stroke is drawn the moment the voice reaches its mark, so after this call end your turn without repeating it. strokes: marks on the screen, with (x, y) and (x2, y2) as capture pixels: "underline" draws a level line from (x, y) to (x2, y2) under words or a line of text, with y and y2 both the bottom of the text, the usual mark for text; "circle" outlines the box between them with a rounded rectangle, the usual mark for buttons, icons and fields; "arrow" points from (x, y) to (x2, y2); "highlight" shades the box between them, only when the user asks for highlighting. mark: the name of the stroke's <mark/> in the script. Give a stroke a short label when you mean more than one thing. note: your notepad, where your cursor writes text by hand and draws a sketch in a ${SCREEN_DRAW_SKETCH_WIDTH}×${SCREEN_DRAW_SKETCH_HEIGHT} area: boxes and circles fill (x, y) to (x2, y2), lines and arrows go from (x, y) to (x2, y2), and text is written at (x, y). Prefer a note with a sketch for quick diagrams. card: a small floating notepad with a short title and a self-contained HTML body, such as a diagram, a few steps or a comparison. The card is 420 CSS pixels wide on a cream paper background, so use dark ink colors and no page background. chips: short follow-up questions the user can tap; each one is sent to you as their next message. waitForClick: when you walk the user through steps in an app, show only the current step, circle what to click, and set this; after they click, you get a new capture of the screen with where they clicked, and you show the next step the same way. Leave it off on the last step. Each call replaces what the previous call drew.`,
  parameters: Schema.Struct({
    script: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(SCREEN_DRAW_MAX_SCRIPT_LENGTH),
    ).annotate({
      description:
        'Your whole spoken answer, with <mark name="1"/> right before the words each stroke goes with, such as: First <mark name="1"/>open Settings, then <mark name="2"/>turn on Sync.',
    }),
    strokes: Schema.optional(
      Schema.Array(
        Schema.Struct({
          kind: Schema.Literals(SCREEN_DRAW_STROKE_KINDS),
          x: Coordinate,
          y: Coordinate,
          x2: Coordinate,
          y2: Coordinate,
          label: Schema.optional(ShortLabel),
          mark: Schema.String.check(
            Schema.isMinLength(1),
            Schema.isMaxLength(SCREEN_DRAW_MAX_MARK_LENGTH),
          ).annotate({ description: "The name of this stroke's <mark/> in the script." }),
        }),
      ).check(Schema.isMaxLength(SCREEN_DRAW_MAX_STROKES)),
    ),
    note: Schema.optional(
      Schema.Struct({
        title: Schema.optional(ShortLabel),
        text: Schema.optional(
          Schema.String.check(Schema.isMaxLength(SCREEN_DRAW_MAX_NOTE_LENGTH)).annotate({
            description: "A few short lines, written out as if typed.",
          }),
        ),
        sketch: Schema.optional(
          Schema.Array(
            Schema.Struct({
              kind: Schema.Literals(SCREEN_DRAW_SKETCH_KINDS),
              x: SketchX,
              y: SketchY,
              x2: Schema.optional(SketchX),
              y2: Schema.optional(SketchY),
              text: Schema.optional(ShortLabel),
            }),
          ).check(Schema.isMaxLength(SCREEN_DRAW_MAX_SKETCH_SHAPES)),
        ),
      }),
    ),
    card: Schema.optional(
      Schema.Struct({
        title: Schema.String.check(
          Schema.isMinLength(1),
          Schema.isMaxLength(HTML_RENDER_MAX_TITLE_LENGTH),
        ),
        html: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256_000)),
        height: Schema.Int.check(
          Schema.isGreaterThanOrEqualTo(HTML_RENDER_MIN_HEIGHT),
          Schema.isLessThanOrEqualTo(HTML_RENDER_MAX_HEIGHT),
        ).annotate({ description: "Body height in CSS pixels." }),
      }),
    ),
    chips: Schema.optional(
      Schema.Array(Schema.String.check(Schema.isMaxLength(SCREEN_DRAW_MAX_CHIP_LENGTH))).check(
        Schema.isMaxLength(SCREEN_DRAW_MAX_CHIPS),
      ),
    ),
    waitForClick: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    screenDraw: Schema.Struct({
      strokes: Schema.Array(Schema.Unknown),
      note: Schema.optional(Schema.Unknown),
      card: Schema.optional(
        Schema.Struct({ attachmentId: Schema.String, title: Schema.String, height: Schema.Number }),
      ),
      chips: Schema.Array(Schema.String),
      waitForClick: Schema.optional(Schema.Literal(true)),
      script: Schema.optional(Schema.String),
    }),
    message: Schema.String,
  }),
})
  .annotate(Tool.Title, "Draw on screen")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const HomeToolkit = Toolkit.make(ThreadWatchTool);

/** Registered with the HTML toolkit, which provides the renderer its card is published through. */
export const ScreenDrawToolkit = Toolkit.make(ScreenDrawTool);
