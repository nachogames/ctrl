import {
  CommandId,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ThreadGroupId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { threadHasUnfinishedWork } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadGroupService from "../orchestration-v2/ThreadGroupService.ts";
import * as ReviewSessions from "../persistence/ReviewSessions.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ProjectService from "./ProjectService.ts";

const TURN_END_WAIT_MS = 24 * 60 * 60 * 1_000;
const DEFERRED_MOVE_RETRY = Duration.minutes(1);
const DEFERRED_MOVE_ATTEMPTS = 24 * 60;

// Same set as ThreadGroupService's and the client's threadRuntimeIsActive.
const isBusy = (thread: OrchestrationV2ThreadShell) =>
  thread.status === "preparing" ||
  thread.status === "queued" ||
  thread.status === "starting" ||
  thread.status === "running" ||
  thread.status === "waiting";

export class ThreadProjectMoveError extends Schema.TaggedError<ThreadProjectMoveError>()(
  "ThreadProjectMoveError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

/**
 * Moves a chat, or a whole group, to another project on the same machine. The chats then work in
 * the target project's folder; a worktree they had stays on disk and the provider session resumes
 * there on the next turn.
 */
export class ThreadProjectMove extends Context.Service<
  ThreadProjectMove,
  {
    /**
     * A grouped chat leaves its group. `afterTurnOf` is the asking agent's chat: when the move
     * includes it mid-turn, the move waits for that turn to end and reports `deferred`.
     */
    readonly moveThread: (input: {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly afterTurnOf?: ThreadId;
    }) => Effect.Effect<{ readonly deferred: boolean }, ThreadProjectMoveError>;
    readonly moveGroup: (input: {
      readonly groupId: ThreadGroupId;
      readonly projectId: ProjectId;
      readonly afterTurnOf?: ThreadId;
    }) => Effect.Effect<{ readonly deferred: boolean }, ThreadProjectMoveError>;
  }
>()("t3/project/ThreadProjectMove") {}

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const groups = yield* ThreadGroupService.ThreadGroupService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const reviewSessions = yield* ReviewSessions.ReviewSessionRepository;
  const random = yield* SecureRandom.SecureRandom;
  const layerScope = yield* Effect.scope;

  const fail = (reason: string) => (cause: unknown) =>
    new ThreadProjectMoveError({ reason, cause });
  const commandId = (kind: string) =>
    random.uuidV4().pipe(Effect.map((id) => CommandId.make(`project-move:${kind}:${id}`)));

  const requireProject = Effect.fn("ThreadProjectMove.requireProject")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(fail("Could not read the target project.")));
    if (Option.isNone(project) || project.value.deletedAt !== null) {
      return yield* new ThreadProjectMoveError({ reason: "That project no longer exists." });
    }
    return project.value;
  });

  /**
   * Runs `move` now, or, when it includes the asking agent's chat mid-turn, once that turn ends.
   * `check` runs first either way, so a deferred move is refused now for every reason except
   * the caller's own turn. Returns whether the move was deferred.
   */
  const moveOrDefer = Effect.fn("ThreadProjectMove.moveOrDefer")(function* (
    callerId: ThreadId | undefined,
    includesCaller: (caller: OrchestrationV2ThreadShell) => boolean,
    check: (
      caller: OrchestrationV2ThreadShell | null,
    ) => Effect.Effect<void, ThreadProjectMoveError>,
    move: Effect.Effect<void, ThreadProjectMoveError>,
  ) {
    const shell =
      callerId === undefined
        ? null
        : yield* threads
            .getThreadShell(callerId)
            .pipe(Effect.mapError(fail("Could not read your chat.")));
    const caller =
      shell !== null && shell.activeRunId !== null && includesCaller(shell) ? shell : null;
    yield* check(caller);
    if (caller === null || caller.activeRunId === null) {
      yield* move;
      return false;
    }
    // A follow-up the user queued, or background work, can still hold the chat when the turn
    // ends; the move keeps trying until it lands, unless the chat was moved elsewhere meanwhile.
    const askedFrom = caller.projectId;
    const moveWhileStillAsked = Effect.gen(function* () {
      const now = yield* threads
        .getThreadShell(caller.id)
        .pipe(Effect.mapError(fail("Could not read your chat.")));
      if (now === null || now.projectId !== askedFrom) return;
      yield* move;
    }).pipe(
      Effect.retry({
        schedule: Schedule.spaced(DEFERRED_MOVE_RETRY),
        times: DEFERRED_MOVE_ATTEMPTS,
      }),
    );
    yield* threads
      .waitForThread({
        projectId: caller.projectId,
        threadId: caller.id,
        runId: caller.activeRunId,
        timeoutMs: TURN_END_WAIT_MS,
      })
      .pipe(
        Effect.flatMap(({ timedOut }) => (timedOut ? Effect.void : moveWhileStillAsked)),
        Effect.ignoreCause({ log: true }),
        Effect.forkIn(layerScope),
      );
    return true;
  });

  // A review belongs to its project; moving its chats away would strand it.
  const refuseLiveReview = (
    sessions: Effect.Effect<ReadonlyArray<unknown>, unknown>,
    what: "This chat" | "This group",
  ) =>
    sessions.pipe(
      Effect.mapError(fail("Could not check for an open pull request review.")),
      Effect.flatMap((live) =>
        live.length === 0
          ? Effect.void
          : Effect.fail(
              new ThreadProjectMoveError({
                reason: `${what} has an open pull request review. Finish the review first, then move it.`,
              }),
            ),
      ),
    );

  const readThread = Effect.fn("ThreadProjectMove.readThread")(function* (threadId: ThreadId) {
    const thread = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError(fail("Could not read the chat.")));
    if (thread === null || thread.deletedAt !== null) {
      return yield* new ThreadProjectMoveError({ reason: "Chat not found." });
    }
    return thread;
  });

  const refuseUnfinished = Effect.fn("ThreadProjectMove.refuseUnfinished")(function* (
    thread: OrchestrationV2ThreadShell,
  ) {
    const records = yield* threads
      .getThreadRecords(thread.id, ["runs", "runtimeRequests"], { turnItemTypes: [] })
      .pipe(Effect.mapError(fail("Could not read the chat.")));
    if (threadHasUnfinishedWork(records)) {
      return yield* new ThreadProjectMoveError({
        reason: `"${thread.title}" is still working. Finish or stop it first.`,
      });
    }
  });

  const moveThreadNow = Effect.fn("ThreadProjectMove.moveThreadNow")(function* (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
  }) {
    const thread = yield* readThread(input.threadId);
    if (thread.projectId === input.projectId) return;
    yield* requireProject(input.projectId);
    yield* refuseUnfinished(thread);
    yield* refuseLiveReview(reviewSessions.listLiveSessionsForThread(thread.id), "This chat");
    // The move leaves the group in its own event, so a refused move keeps the chat grouped.
    yield* threads
      .dispatch({
        type: "thread.project.move",
        commandId: yield* commandId("thread"),
        threadId: thread.id,
        projectId: input.projectId,
        keepGroup: false,
      })
      .pipe(Effect.mapError(fail(`Could not move "${thread.title}".`)));
    if (thread.groupId != null) {
      yield* groups.pruneIfEmpty(thread.groupId).pipe(Effect.ignoreCause({ log: true }));
    }
    yield* scheduledTasks
      .moveThreadTasks({ threadIds: [thread.id], projectId: input.projectId })
      .pipe(Effect.mapError(fail("Moved the chat, but not its scheduled tasks.")));
  });

  const moveThread: ThreadProjectMove["Service"]["moveThread"] = Effect.fn(
    "ThreadProjectMove.moveThread",
  )(function* (input) {
    const deferred = yield* moveOrDefer(
      input.afterTurnOf,
      (caller) => caller.id === input.threadId,
      (caller) =>
        Effect.gen(function* () {
          const thread = yield* readThread(input.threadId);
          if (thread.projectId === input.projectId) return;
          yield* requireProject(input.projectId);
          yield* refuseLiveReview(reviewSessions.listLiveSessionsForThread(thread.id), "This chat");
          if (caller === null) yield* refuseUnfinished(thread);
        }),
      moveThreadNow(input),
    );
    return { deferred };
  });

  const moveGroupNow = Effect.fn("ThreadProjectMove.moveGroupNow")(function* (input: {
    readonly groupId: ThreadGroupId;
    readonly projectId: ProjectId;
  }) {
    yield* requireProject(input.projectId);
    yield* refuseLiveReview(reviewSessions.listLiveSessionsForGroup(input.groupId), "This group");
    const moved = yield* groups
      .moveToProject({
        commandId: yield* commandId("group"),
        groupId: input.groupId,
        projectId: input.projectId,
      })
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "ThreadGroupThreadBusyError"
            ? new ThreadProjectMoveError({
                reason: "A chat in this group is still working. Finish or stop it first.",
                cause,
              })
            : new ThreadProjectMoveError({ reason: "Could not move the group.", cause }),
        ),
      );
    yield* scheduledTasks
      .moveThreadTasks({ threadIds: moved, projectId: input.projectId })
      .pipe(Effect.mapError(fail("Moved the group, but not its scheduled tasks.")));
  });

  const moveGroup: ThreadProjectMove["Service"]["moveGroup"] = Effect.fn(
    "ThreadProjectMove.moveGroup",
  )(function* (input) {
    const deferred = yield* moveOrDefer(
      input.afterTurnOf,
      (caller) => caller.groupId === input.groupId,
      (caller) =>
        Effect.gen(function* () {
          yield* requireProject(input.projectId);
          yield* refuseLiveReview(
            reviewSessions.listLiveSessionsForGroup(input.groupId),
            "This group",
          );
          if (caller === null) return;
          // Every other chat of the group must be idle now; only the caller's turn may wait.
          const others = yield* threads
            .listProjectThreadShells(caller.projectId)
            .pipe(Effect.mapError(fail("Could not read the group's chats.")));
          const busy = others.find(
            (thread) =>
              thread.groupId === input.groupId && thread.id !== caller.id && isBusy(thread),
          );
          if (busy !== undefined) {
            return yield* new ThreadProjectMoveError({
              reason: `"${busy.title}" in this group is still working. Finish or stop it first.`,
            });
          }
        }),
      moveGroupNow(input),
    );
    return { deferred };
  });

  return ThreadProjectMove.of({ moveThread, moveGroup });
});

export const layer = Layer.effect(ThreadProjectMove, make);
