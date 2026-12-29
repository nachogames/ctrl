import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as HomeService from "../../../home/HomeService.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { callerIsHome, readHomeChangeCaller } from "../../homeRouting.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { HomeToolkit, ScreenDrawToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(HomeToolkit, {
  t3_thread_watch: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      if (!(yield* callerIsHome()))
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only Shift can watch threads.",
        });
      const { scope } = yield* readHomeChangeCaller();
      const homeThreadId = scope.thread?.threadId;
      if (homeThreadId === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only Shift can watch threads.",
        });
      const home = yield* HomeService.HomeService;
      const environmentId = input.environmentId ?? scope.environmentId;
      const { threadId } = input;
      if ((input.action === "watch" || input.action === "unwatch") && threadId === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `${input.action} needs threadId.`,
        });
      const next = yield* home
        .updateWatches(homeThreadId, (current) => {
          switch (input.action) {
            case "watch_all":
              return { ...current, watchAll: true };
            case "unwatch_all":
              return { ...current, watchAll: false };
            case "watch":
              return HomeService.addWatch(current, {
                environmentId,
                threadId: threadId!,
                reason: "requested",
              });
            case "unwatch":
              return HomeService.removeWatch(current, { environmentId, threadId: threadId! });
          }
        })
        .pipe(Effect.mapError(unavailable));
      return { watchAll: next.watchAll, watches: next.watches };
    }),
  ),
});

export const layerScreenDraw = McpToolAccess.toLayer(ScreenDrawToolkit, {
  screen_draw: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      if (!(yield* callerIsHome()))
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only Shift can draw on the user's screen.",
        });
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "screen_draw");
      const localImages = (yield* loadCaller()).limits.runtimeMode === "full-access";
      const card =
        input.card === undefined
          ? undefined
          : yield* (yield* HtmlRender.HtmlRender)
              .publish({ threadId: thread.threadId, ...input.card, localImages })
              .pipe(
                Effect.map(({ attachmentId, title, height }) => ({ attachmentId, title, height })),
                Effect.mapError(
                  (error) =>
                    new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
                ),
              );
      return {
        screenDraw: {
          strokes: input.strokes ?? [],
          ...(input.note === undefined ? {} : { note: input.note }),
          ...(card === undefined ? {} : { card }),
          chips: input.chips ?? [],
          ...(input.waitForClick === true ? { waitForClick: true as const } : {}),
          script: input.script,
        },
        message:
          input.waitForClick === true
            ? "Shown and read aloud. End your turn now without repeating it; their click brings you the next screen."
            : "Shown and read aloud. End your turn now without repeating it.",
      };
    }),
  ),
});
