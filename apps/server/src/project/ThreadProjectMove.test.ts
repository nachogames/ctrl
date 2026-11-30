import { assert, it } from "@effect/vitest";
import {
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  ProjectId,
  RunId,
  ThreadGroupId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ThreadGroupService from "../orchestration-v2/ThreadGroupService.ts";
import * as ReviewSessions from "../persistence/ReviewSessions.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ProjectService from "./ProjectService.ts";
import * as ThreadProjectMove from "./ThreadProjectMove.ts";

const source = ProjectId.make("source");
const target = ProjectId.make("target");
const groupId = ThreadGroupId.make("group:move");
const chatId = ThreadId.make("chat");

const shell = (fields: Partial<OrchestrationV2ThreadShell> = {}) =>
  ({
    id: chatId,
    projectId: source,
    title: "Wrong project",
    status: "idle",
    groupId,
    deletedAt: null,
    activeRunId: null,
    ...fields,
  }) as OrchestrationV2ThreadShell;

const makeLayer = (options: {
  readonly chat: OrchestrationV2ThreadShell;
  readonly refuseMove?: boolean;
  readonly targetExists?: boolean;
  readonly liveReview?: boolean;
  /** The caller's turn ends instead of timing out. */
  readonly turnEnds?: boolean;
  /** How many move dispatches are refused before one lands. */
  readonly refusals?: { count: number };
  readonly recorded: {
    readonly dispatched: Array<OrchestrationV2ServerCommand>;
    readonly pruned: Array<ThreadGroupId>;
    readonly waited: Array<ThreadId>;
  };
}) =>
  ThreadProjectMove.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeCrypto.layer,
        Layer.mock(ProjectService.ProjectService)({
          getById: (projectId) =>
            Effect.succeed(
              projectId === target && options.targetExists !== false
                ? Option.some({ id: target, deletedAt: null } as never)
                : Option.none(),
            ),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(options.chat),
          getThreadRecords: () => Effect.succeed({ runs: [], runtimeRequests: [] } as never),
          listProjectThreadShells: () => Effect.succeed([options.chat]),
          waitForThread: (input) =>
            Effect.sync(() => {
              options.recorded.waited.push(input.threadId);
              return { threadId: input.threadId, run: null, timedOut: options.turnEnds !== true };
            }),
          dispatch: (command) =>
            options.refuseMove === true
              ? Effect.die("refused")
              : options.refusals !== undefined && options.refusals.count > 0
                ? Effect.suspend(() => {
                    options.refusals!.count -= 1;
                    return Effect.fail(new Error("still working") as never);
                  })
                : Effect.sync(() => {
                    options.recorded.dispatched.push(command);
                    return { sequence: 1, storedEvents: [] };
                  }),
        }),
        Layer.mock(ThreadGroupService.ThreadGroupService)({
          pruneIfEmpty: (id) => Effect.sync(() => void options.recorded.pruned.push(id)),
        }),
        Layer.mock(ReviewSessions.ReviewSessionRepository)({
          listLiveSessionsForThread: () =>
            Effect.succeed(options.liveReview === true ? [{} as never] : []),
          listLiveSessionsForGroup: () => Effect.succeed([]),
        }),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          moveThreadTasks: () => Effect.void,
        }),
      ),
    ),
  );

const recorder = () => ({
  dispatched: [] as Array<OrchestrationV2ServerCommand>,
  pruned: [] as Array<ThreadGroupId>,
  waited: [] as Array<ThreadId>,
});

it.effect("moves a grouped chat out of its group in the move itself, then prunes it", () => {
  const recorded = recorder();
  return Effect.gen(function* () {
    const moves = yield* ThreadProjectMove.ThreadProjectMove;
    assert.deepStrictEqual(yield* moves.moveThread({ threadId: chatId, projectId: target }), {
      deferred: false,
    });
    assert.deepStrictEqual(
      recorded.dispatched.map((command) => command.type),
      ["thread.project.move"],
    );
    assert.deepStrictEqual(recorded.pruned, [groupId]);
  }).pipe(Effect.provide(makeLayer({ chat: shell(), recorded })));
});

it.effect("a refused move leaves the chat in its group", () => {
  const recorded = recorder();
  return Effect.gen(function* () {
    const moves = yield* ThreadProjectMove.ThreadProjectMove;
    const exit = yield* moves.moveThread({ threadId: chatId, projectId: target }).pipe(Effect.exit);
    assert.isTrue(exit._tag === "Failure");
    assert.deepStrictEqual(recorded.pruned, []);
  }).pipe(Effect.provide(makeLayer({ chat: shell(), refuseMove: true, recorded })));
});

it.effect(
  "an agent moving its own chat mid-turn waits for the turn, but a bad target fails now",
  () => {
    const recorded = recorder();
    const running = shell({ status: "running", activeRunId: RunId.make("run") });
    return Effect.gen(function* () {
      const moves = yield* ThreadProjectMove.ThreadProjectMove;
      const missing = yield* moves
        .moveThread({ threadId: chatId, projectId: ProjectId.make("gone"), afterTurnOf: chatId })
        .pipe(Effect.flip);
      assert.equal(missing.reason, "That project no longer exists.");
      assert.deepStrictEqual(
        yield* moves.moveThread({ threadId: chatId, projectId: target, afterTurnOf: chatId }),
        { deferred: true },
      );
      yield* Effect.yieldNow;
      assert.deepStrictEqual(recorded.dispatched, []);
    }).pipe(Effect.provide(makeLayer({ chat: running, recorded })));
  },
);

it.effect("refuses to move a chat with an open pull request review", () => {
  const recorded = recorder();
  return Effect.gen(function* () {
    const moves = yield* ThreadProjectMove.ThreadProjectMove;
    const error = yield* moves
      .moveThread({ threadId: chatId, projectId: target })
      .pipe(Effect.flip);
    assert.include(error.reason, "open pull request review");
    assert.deepStrictEqual(recorded.dispatched, []);
  }).pipe(Effect.provide(makeLayer({ chat: shell(), liveReview: true, recorded })));
});

it.effect("a deferred move refused at turn end keeps trying until it lands", () => {
  const recorded = recorder();
  const running = shell({ status: "running", activeRunId: RunId.make("run") });
  return Effect.gen(function* () {
    const moves = yield* ThreadProjectMove.ThreadProjectMove;
    assert.deepStrictEqual(
      yield* moves.moveThread({ threadId: chatId, projectId: target, afterTurnOf: chatId }),
      { deferred: true },
    );
    yield* TestClock.adjust("10 seconds");
    assert.deepStrictEqual(recorded.dispatched, []);
    yield* TestClock.adjust("2 minutes");
    assert.deepStrictEqual(
      recorded.dispatched.map((command) => command.type),
      ["thread.project.move"],
    );
  }).pipe(
    Effect.provide(makeLayer({ chat: running, turnEnds: true, refusals: { count: 1 }, recorded })),
  );
});
