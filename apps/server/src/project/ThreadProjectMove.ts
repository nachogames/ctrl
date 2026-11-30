import { CommandId, type ProjectId, type ThreadGroupId, type ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { threadHasUnfinishedWork } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadGroupService from "../orchestration-v2/ThreadGroupService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ProjectService from "./ProjectService.ts";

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
    /** A grouped chat leaves its group. */
    readonly moveThread: (input: {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
    }) => Effect.Effect<void, ThreadProjectMoveError>;
    readonly moveGroup: (input: {
      readonly groupId: ThreadGroupId;
      readonly projectId: ProjectId;
    }) => Effect.Effect<void, ThreadProjectMoveError>;
  }
>()("t3/project/ThreadProjectMove") {}

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const groups = yield* ThreadGroupService.ThreadGroupService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;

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

  const moveThread: ThreadProjectMove["Service"]["moveThread"] = Effect.fn(
    "ThreadProjectMove.moveThread",
  )(function* (input) {
    const thread = yield* threads
      .getThreadShell(input.threadId)
      .pipe(Effect.mapError(fail("Could not read the chat.")));
    if (thread === null || thread.deletedAt !== null) {
      return yield* new ThreadProjectMoveError({ reason: "Chat not found." });
    }
    if (thread.projectId === input.projectId) return;
    yield* requireProject(input.projectId);
    const records = yield* threads
      .getThreadRecords(thread.id, ["runs", "runtimeRequests"], { turnItemTypes: [] })
      .pipe(Effect.mapError(fail("Could not read the chat.")));
    if (threadHasUnfinishedWork(records)) {
      return yield* new ThreadProjectMoveError({
        reason: `"${thread.title}" is still working. Finish or stop it first.`,
      });
    }
    // Leaving through the group service prunes a group the chat leaves empty.
    if (thread.groupId != null) {
      yield* groups
        .moveThread({ commandId: yield* commandId("ungroup"), threadId: thread.id, groupId: null })
        .pipe(Effect.mapError(fail("Could not take the chat out of its group.")));
    }
    yield* threads
      .dispatch({
        type: "thread.project.move",
        commandId: yield* commandId("thread"),
        threadId: thread.id,
        projectId: input.projectId,
        keepGroup: false,
      })
      .pipe(Effect.mapError(fail(`Could not move "${thread.title}".`)));
    yield* scheduledTasks
      .moveThreadTasks({ threadIds: [thread.id], projectId: input.projectId })
      .pipe(Effect.mapError(fail("Moved the chat, but not its scheduled tasks.")));
  });

  const moveGroup: ThreadProjectMove["Service"]["moveGroup"] = Effect.fn(
    "ThreadProjectMove.moveGroup",
  )(function* (input) {
    yield* requireProject(input.projectId);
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

  return ThreadProjectMove.of({ moveThread, moveGroup });
});

export const layer = Layer.effect(ThreadProjectMove, make);
