import {
  CommandId,
  ThreadGroupId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type {
  OrchestrationThreadGroupShell,
  ThreadGroupLink,
  ThreadGroupManualResource,
  ThreadGroupUpdatePayload,
} from "@t3tools/contracts/threadGroup";
import { groupLinkLabel } from "@t3tools/shared/threadGroups";
import { resolveNewestCurrentPullRequestLink } from "../../../sourceControl/threadPullRequests.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import type { OrchestratorV2Error } from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadGroupLaunch from "../../../orchestration-v2/ThreadGroupLaunchService.ts";
import * as ThreadGroup from "../../../orchestration-v2/ThreadGroupService.ts";
import * as ThreadGroupStore from "../../../orchestration-v2/ThreadGroupStore.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ReviewSessions from "../../../persistence/ReviewSessions.ts";
import * as ThreadWorkspace from "../../../project/ThreadWorkspaceService.ts";
import * as GroupResourceScanner from "../../../threadGroups/GroupResourceScanner.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import { stableCommandId } from "../../OrchestratorMcpService.ts";
import {
  assertTargetWithinLimits,
  type Caller,
  dispatchFailure,
  newCommandId,
  readCaller,
  unavailable,
} from "../../threadAccess.ts";
import { GroupToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const isOrchestratorError = (cause: unknown): cause is OrchestratorV2Error =>
  typeof cause === "object" &&
  cause !== null &&
  "_tag" in cause &&
  (cause._tag === "OrchestratorDispatchError" || cause._tag === "OrchestratorCommandRejectedError");

/** Errors the agent can act on keep their message; storage and launch internals do not leak. */
function groupFailure(error: ThreadGroupLaunch.ThreadGroupLaunchServiceError) {
  switch (error._tag) {
    case "ThreadGroupThreadNotFoundError":
      return new OrchestratorMcpFailure({ code: "thread_not_found", message: error.message });
    case "ThreadGroupWorkspaceMismatchError":
      return invalid(
        `${error.message} Pass adoptGroupWorkspace: true to switch it to the group's worktree and branch.`,
      );
    case "ThreadGroupOperationError":
      return isOrchestratorError(error.cause) ? dispatchFailure(error.cause) : unavailable();
    case "ThreadLaunchError":
      return new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: typeof error.cause === "string" ? error.cause : error.message,
      });
    case "ThreadGroupLaunchOperationError":
      return unavailable();
    default:
      return invalid(error.message);
  }
}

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

/**
 * Runs `move` now, or, when it includes the asking agent's chat mid-turn, once that turn ends:
 * a move refuses a working chat. `check` runs first either way, so a deferred move is refused now
 * for every reason except the caller's own turn. Returns whether the move was deferred.
 */
const moveOrDefer = Effect.fn("mcp.group.moveOrDefer")(function* (
  callerId: ThreadId | undefined,
  includesCaller: (caller: OrchestrationV2ThreadShell) => boolean,
  check: (caller: OrchestrationV2ThreadShell | null) => Effect.Effect<void, OrchestratorMcpFailure>,
  move: Effect.Effect<unknown, ThreadWorkspace.ThreadWorkspaceError>,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell =
    callerId === undefined
      ? null
      : yield* threads.getThreadShell(callerId).pipe(Effect.mapError(() => unavailable()));
  const caller =
    shell !== null && shell.activeRunId !== null && includesCaller(shell) ? shell : null;
  yield* check(caller);
  if (caller === null || caller.activeRunId === null) {
    yield* move.pipe(Effect.mapError((error) => invalid(error.message)));
    return false;
  }
  // A follow-up the user queued, or background work, can still hold the chat when the turn
  // ends; the move keeps trying until it lands, unless the chat was moved elsewhere meanwhile.
  const askedFrom = caller.projectId;
  const moveWhileStillAsked = Effect.gen(function* () {
    const now = yield* threads.getThreadShell(caller.id);
    if (now === null || now.projectId !== askedFrom) return;
    yield* move;
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced(DEFERRED_MOVE_RETRY), times: DEFERRED_MOVE_ATTEMPTS }),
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
      Effect.forkDetach,
    );
  return true;
});

const refuseMoveCheck = Effect.fn("mcp.group.refuseMoveCheck")(function* (input: {
  readonly projects: Project.ProjectService["Service"];
  readonly projectId: ProjectId;
  readonly liveReviews: Effect.Effect<ReadonlyArray<unknown>, OrchestratorMcpFailure>;
  readonly what: "This chat" | "This group";
}) {
  const project = yield* input.projects
    .getById(input.projectId)
    .pipe(Effect.mapError(() => unavailable()));
  if (Option.isNone(project) || project.value.archivedAt != null) {
    return yield* invalid("The destination project is unavailable.");
  }
  if ((yield* input.liveReviews).length > 0) {
    return yield* invalid(
      `${input.what} has an open pull request review. Finish the review first, then move it.`,
    );
  }
});

/** Fresh per call, or derived from `clientRequestId` so a retry replays. */
const commandIdFor = (operation: string, clientRequestId: string | undefined) =>
  clientRequestId === undefined
    ? newCommandId()
    : McpInvocationContext.McpInvocationContext.pipe(
        Effect.map((scope) =>
          stableCommandId({ scope, requestKey: clientRequestId, operation: `group-${operation}` }),
        ),
      );

/** A random id, or one derived from the command so a retried create replays. */
const newGroupId = (commandId: CommandId, clientRequestId: string | undefined) =>
  clientRequestId === undefined
    ? SecureRandom.SecureRandom.pipe(
        Effect.flatMap((random) => random.uuidV4()),
        Effect.map((uuid) => ThreadGroupId.make(`group:${uuid}`)),
      )
    : Effect.succeed(ThreadGroupId.make(`group:${commandId}`));

/** The group passed, else the one the calling chat is in. */
const resolveGroupId = (context: Caller, groupId: ThreadGroupId | undefined) => {
  if (groupId !== undefined) return Effect.succeed(groupId);
  if (context.caller === undefined)
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "target_required",
        message: "Pass groupId: this MCP client is not running inside a T3 thread.",
      }),
    );
  return context.caller.groupId == null
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "target_required",
          message:
            "Your chat is not in a group. Pass groupId, or group your chat with t3_group_create.",
        }),
      )
    : Effect.succeed(context.caller.groupId);
};

const readGroup = Effect.fn("mcp.group.readGroup")(function* (groupId: ThreadGroupId) {
  const store = yield* ThreadGroupStore.ThreadGroupStoreV2;
  const shell = yield* store.getShell(groupId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(shell)) return yield* invalid(`Thread group ${groupId} was not found.`);
  return shell.value;
});

const isSubagent = (thread: OrchestrationV2ThreadShell) =>
  thread.lineage.relationshipToParent === "subagent";

/**
 * The chats a create groups: the listed ones, then the calling chat unless it is listed, left
 * out, or a subagent (which cannot join a group), so the first listed chat still supplies the
 * workspace. Defaults to the calling chat alone; undefined with neither a list nor a caller.
 */
const groupCreateThreadIds = (
  threadIds: ReadonlyArray<ThreadId> | undefined,
  caller: OrchestrationV2ThreadShell | undefined,
  includeCaller: boolean,
): ReadonlyArray<ThreadId> | undefined => {
  if (threadIds === undefined) return caller === undefined ? undefined : [caller.id];
  if (!includeCaller || caller === undefined || isSubagent(caller) || threadIds.includes(caller.id))
    return threadIds;
  return [...threadIds, caller.id];
};

/** The group's chats, archived ones included, oldest first. */
const readMembers = Effect.fn("mcp.group.readMembers")(function* (
  context: Caller,
  group: OrchestrationThreadGroupShell,
) {
  const active = yield* context.threads.listProjectThreadShells(group.projectId);
  const archive = yield* context.threads.getShellSnapshot({ location: "archive" });
  const byId = new Map<ThreadId, OrchestrationV2ThreadShell>();
  for (const thread of [...active, ...archive.archivedThreads]) {
    if (
      thread.groupId === group.id &&
      thread.projectId === group.projectId &&
      thread.deletedAt === null &&
      !isSubagent(thread) &&
      !byId.has(thread.id)
    ) {
      byId.set(thread.id, thread);
    }
  }
  return [...byId.values()].toSorted(
    (left, right) =>
      DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
  );
}, Effect.mapError(unavailable));

/**
 * Settles or unsettles every live chat of the group that is not already so.
 * A chat running in broader modes than the caller is left as it is, the same
 * rule t3_thread_organize applies to one chat; the orchestrator re-checks it
 * under the chat's lock through the DispatchModeLimit `writesThreads` provides.
 */
const setMembersSettled = Effect.fn("mcp.group.setMembersSettled")(function* (
  context: Caller,
  group: OrchestrationThreadGroupShell,
  commandId: CommandId,
  settled: boolean,
) {
  const active = yield* context.threads
    .listProjectThreadShells(group.projectId)
    .pipe(Effect.mapError(unavailable));
  const pending = active.filter(
    (thread) =>
      thread.groupId === group.id &&
      thread.deletedAt === null &&
      thread.archivedAt === null &&
      !isSubagent(thread) &&
      (thread.settledOverride === "settled") !== settled,
  );
  const unchanged: Array<{ threadId: ThreadId; reason: string }> = [];
  yield* Effect.forEach(
    pending,
    (thread) =>
      assertTargetWithinLimits(context.limits, thread).pipe(
        Effect.andThen(() =>
          settled
            ? context.threads.closeThread({
                action: "settle",
                threadId: thread.id,
                commandId: CommandId.make(`${commandId}:settle:${thread.id}`),
                byOwnAgent: context.caller?.id === thread.id,
              })
            : context.threads.dispatch({
                type: "thread.unsettle",
                commandId: CommandId.make(`${commandId}:unsettle:${thread.id}`),
                threadId: thread.id,
                reason: "user",
              }),
        ),
        Effect.asVoid,
        Effect.catch((error) =>
          Effect.sync(() => {
            unchanged.push({
              threadId: thread.id,
              reason:
                error._tag === "OrchestratorMcpFailure"
                  ? error.message
                  : dispatchFailure(error).message,
            });
          }),
        ),
      ),
    { concurrency: 1, discard: true },
  );
  return unchanged;
});

/** A new group of just the calling chat, for an update that needs one. */
const createSoloGroup = Effect.fn("mcp.group.createSoloGroup")(function* (
  caller: OrchestrationV2ThreadShell,
  input: {
    readonly title?: string | undefined;
    readonly goal?: string | null | undefined;
    readonly clientRequestId?: string | undefined;
  },
) {
  const commandId = yield* commandIdFor("update-create", input.clientRequestId);
  const groupId = yield* newGroupId(commandId, input.clientRequestId);
  const service = yield* ThreadGroup.ThreadGroupService;
  return yield* service
    .create({
      commandId,
      groupId,
      projectId: caller.projectId,
      threadIds: [caller.id],
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.goal == null ? {} : { goal: input.goal }),
    })
    .pipe(Effect.mapError(groupFailure));
});

const readTitle = (context: Caller, threadId: ThreadId) =>
  context.threads.getThreadShell(threadId).pipe(
    Effect.map((shell) => shell?.title ?? ""),
    Effect.orElseSucceed(() => ""),
  );

const settleNote = (outcome: ThreadGroupLaunch.ThreadGroupHandoffResult["sourceSettle"]) => {
  switch (outcome) {
    case "settled":
      return "This chat is now settled.";
    case "settles-when-turn-ends":
      return "This chat settles when your turn ends.";
    case "skipped":
      return "Auto-settle is off for this chat, so it stays active.";
    case "failed":
      return "Settling this chat failed, so it stays active.";
  }
};

export const layer = McpToolAccess.toLayer(GroupToolkit, {
  t3_group_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const context = yield* readCaller();
      // A chat outside any group is a group of one.
      if (input.groupId === undefined && context.caller != null && context.caller.groupId == null)
        return { group: null, threadIds: [context.caller.id] };
      const group = yield* readGroup(yield* resolveGroupId(context, input.groupId));
      const members = yield* readMembers(context, group);
      const scanner = yield* GroupResourceScanner.GroupResourceScanner;
      // Best effort: when the scan fails, the registered resources still show.
      const resources = yield* scanner.scan({ groupId: group.id }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("group resource scan failed; returning registered resources", {
            groupId: group.id,
            cause: error,
          }).pipe(
            Effect.as(
              GroupResourceScanner.mergeGroupResources({
                servers: [],
                containers: [],
                manual: group.manualResources,
              }),
            ),
          ),
        ),
      );
      return {
        // A group usually forms before its pull request exists; show the newest one a chat linked since.
        group: {
          ...group,
          pullRequest: group.pullRequest ?? resolveNewestCurrentPullRequestLink(members),
        },
        chats: members.map((thread) => ({
          threadId: thread.id,
          title: thread.title,
          status: thread.status,
          isCaller: context.caller?.id === thread.id,
          handedOffFrom: thread.handedOffFrom ?? null,
          handedOffTo: thread.handedOffTo ?? null,
          archived: thread.archivedAt !== null,
        })),
        running: { resources },
      };
    }),
  ),
  t3_group_create: McpToolAccess.writesThreads(
    (input) => input.threadIds ?? [],
    (input) =>
      Effect.gen(function* () {
        const context = yield* readCaller();
        const threadIds = groupCreateThreadIds(
          input.threadIds,
          context.caller,
          input.includeCaller ?? true,
        );
        const firstId = threadIds?.[0];
        if (threadIds === undefined || firstId === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "target_required",
            message: "Pass threadIds: this MCP client is not running inside a T3 thread.",
          });
        const first = yield* context.threads
          .getThreadShell(firstId)
          .pipe(Effect.mapError(unavailable));
        if (first === null || first.deletedAt !== null)
          return yield* new OrchestratorMcpFailure({
            code: "thread_not_found",
            message: `Thread ${firstId} was not found.`,
          });
        const commandId = yield* commandIdFor("create", input.clientRequestId);
        const groupId = yield* newGroupId(commandId, input.clientRequestId);
        const service = yield* ThreadGroup.ThreadGroupService;
        const group = yield* service
          .create({
            commandId,
            groupId,
            projectId: first.projectId,
            threadIds,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.goal === undefined ? {} : { goal: input.goal }),
            ...(input.adoptGroupWorkspace === undefined
              ? {}
              : { adoptGroupWorkspace: input.adoptGroupWorkspace }),
          })
          .pipe(Effect.mapError(groupFailure));
        return { group };
      }),
  ),
  // No thread is named up front; members are checked as they are settled.
  t3_group_update: McpToolAccess.writesThreads(
    () => [],
    (input) =>
      Effect.gen(function* () {
        const context = yield* readCaller();
        const adds = yield* Effect.forEach(input.links?.add ?? [], (entry) => {
          const label = groupLinkLabel(entry.url);
          return label === null
            ? Effect.fail(invalid(`${entry.url} is not an http(s) URL.`))
            : Effect.succeed({ url: entry.url, label: entry.label ?? label });
        });
        const remove = new Set(input.links?.remove ?? []);
        if (input.links !== undefined && adds.length === 0 && remove.size === 0)
          return yield* invalid("Pass links.add or links.remove.");
        // A goal or a ticket on a chat outside any group creates its group first.
        const created =
          input.groupId === undefined &&
          context.caller != null &&
          context.caller.groupId == null &&
          (typeof input.goal === "string" || adds.length > 0)
            ? yield* createSoloGroup(context.caller, input)
            : undefined;
        const groupId = created?.id ?? (yield* resolveGroupId(context, input.groupId));
        const now = DateTime.formatIso(yield* DateTime.now);
        const patch: ThreadGroupUpdatePayload = {
          // The create already set the title and goal of a new group.
          ...(input.title === undefined || created !== undefined ? {} : { title: input.title }),
          ...(input.goal === undefined || created !== undefined ? {} : { goal: input.goal }),
          ...(input.pinned === undefined ? {} : { pinnedAt: input.pinned ? now : null }),
          ...(input.settled === undefined ? {} : { settledAt: input.settled ? now : null }),
        };
        let group: OrchestrationThreadGroupShell | undefined;
        if (input.links !== undefined) {
          const ids = yield* Effect.forEach(adds, () =>
            SecureRandom.SecureRandom.pipe(Effect.flatMap((random) => random.uuidV4())),
          );
          const service = yield* ThreadGroup.ThreadGroupService;
          group = yield* service
            .updateLinks(
              groupId,
              yield* commandIdFor("update-links", input.clientRequestId),
              (current) => {
                const kept = current.filter(
                  (link) => !remove.has(link.id) && !remove.has(link.url),
                );
                const linked = new Set(kept.map((link) => link.url));
                const added: Array<ThreadGroupLink> = [];
                adds.forEach((entry, index) => {
                  if (linked.has(entry.url)) return;
                  linked.add(entry.url);
                  added.push({ id: `link:${ids[index]}`, ...entry });
                });
                // A retried add or a remove of nothing changes nothing.
                return Effect.succeed(
                  added.length === 0 && kept.length === current.length ? null : [...kept, ...added],
                );
              },
            )
            .pipe(Effect.mapError(groupFailure));
        }
        if (Object.keys(patch).length === 0) {
          const changed = group ?? created;
          if (changed !== undefined) return { group: changed };
          return yield* invalid("Pass at least one of title, goal, pinned, settled, or links.");
        }
        const commandId = yield* commandIdFor("update", input.clientRequestId);
        const service = yield* ThreadGroup.ThreadGroupService;
        const updated = yield* service
          .update({ commandId, groupId, patch })
          .pipe(Effect.mapError(groupFailure));
        const unchanged =
          input.settled === undefined
            ? []
            : yield* setMembersSettled(context, updated, commandId, input.settled);
        return {
          group: updated,
          ...(unchanged.length === 0 ? {} : { unchangedChats: unchanged }),
        };
      }),
  ),
  t3_group_new_thread: McpToolAccess.startsThreads(
    (input) => input,
    (input, { runtimeMode, interactionMode }) =>
      Effect.gen(function* () {
        const context = yield* readCaller();
        const group = yield* readGroup(yield* resolveGroupId(context, input.groupId));
        const modelSelection =
          input.modelSelection ??
          context.caller?.modelSelection ??
          (yield* Project.ProjectService.pipe(
            Effect.flatMap((projects) => projects.getById(group.projectId)),
            Effect.mapError(unavailable),
            Effect.map(Option.getOrUndefined),
          ))?.defaultModelSelection ??
          undefined;
        if (modelSelection === undefined)
          return yield* invalid(
            "Pass modelSelection: the project has no default model. orchestrator_capabilities lists providers and models.",
          );
        const launches = yield* ThreadGroupLaunch.ThreadGroupLaunchService;
        const result = yield* launches
          .newThread({
            commandId: yield* commandIdFor("new-thread", input.clientRequestId),
            groupId: group.id,
            prompt: input.prompt,
            ...(input.title === undefined ? {} : { title: input.title }),
            modelSelection,
            runtimeMode,
            interactionMode,
            ...(context.caller === undefined ? {} : { senderThreadId: context.caller.id }),
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(Effect.mapError(groupFailure));
        return {
          group: result.group,
          threadId: result.threadId,
          title: yield* readTitle(context, result.threadId),
        };
      }),
    // Groups belong to this environment; a linked caller works through its own link.
    { refused: "start chats in this environment's groups" },
  ),
  t3_group_handoff: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* readCaller();
      // actsAsCaller has checked for a live calling thread.
      if (context.caller === undefined) return yield* unavailable();
      const launches = yield* ThreadGroupLaunch.ThreadGroupLaunchService;
      const result = yield* launches
        .handoff({
          commandId: yield* commandIdFor("handoff", input.clientRequestId),
          sourceThreadId: context.caller.id,
          summary: input.summary,
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.mapError(groupFailure));
      const title = yield* readTitle(context, result.threadId);
      return {
        group: result.group,
        threadId: result.threadId,
        title,
        createdGroup: result.createdGroup,
        sourceSettle: result.sourceSettle,
        note: `This chat is handed off to "${title}" in ${result.group.title}. Stop working here; the new chat continues from your summary. ${settleNote(result.sourceSettle)}`,
      };
    }),
  ),
  t3_group_move_thread: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const context = yield* readCaller();
        const threadId = input.threadId ?? context.caller?.id;
        if (threadId === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "target_required",
            message: "Pass threadId: this MCP client is not running inside a T3 thread.",
          });
        const service = yield* ThreadGroup.ThreadGroupService;
        const group = yield* service
          .moveThread({
            commandId: yield* commandIdFor("move-thread", input.clientRequestId),
            threadId,
            groupId: input.groupId,
            ...(input.adoptGroupWorkspace === undefined
              ? {}
              : { adoptGroupWorkspace: input.adoptGroupWorkspace }),
          })
          .pipe(Effect.mapError(groupFailure));
        return { group, threadId };
      }),
  ),
  t3_group_move_project: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const workspaces = yield* ThreadWorkspace.ThreadWorkspaceService;
        const reviews = yield* ReviewSessions.ReviewSessionRepository;
        const projects = yield* Project.ProjectService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const liveReviews = (
          sessions: Effect.Effect<
            ReadonlyArray<unknown>,
            ReviewSessions.ReviewSessionRepositoryError
          >,
        ) => sessions.pipe(Effect.mapError(() => unavailable()));
        const context = yield* readCaller();
        const callerId = context.caller?.id;
        const { projectId } = input;
        if (input.groupId !== undefined) {
          if (input.threadId !== undefined)
            return yield* invalid("Pass threadId or groupId, not both.");
          const groupId = input.groupId;
          // A group belongs to this environment; a linked caller moves only chats its link started.
          yield* assertNotLinked(context, "move this environment's groups to another project");
          const deferred = yield* moveOrDefer(
            callerId,
            (caller) => caller.groupId === groupId,
            (caller) =>
              Effect.gen(function* () {
                yield* refuseMoveCheck({
                  projects,
                  projectId,
                  liveReviews: liveReviews(reviews.listLiveSessionsForGroup(groupId)),
                  what: "This group",
                });
                if (caller === null) return;
                // Every other chat of the group must be idle now; only the caller's turn may wait.
                const others = yield* threads
                  .listProjectThreadShells(caller.projectId)
                  .pipe(Effect.mapError(() => unavailable()));
                const busy = others.find(
                  (thread) =>
                    thread.groupId === groupId && thread.id !== caller.id && isBusy(thread),
                );
                if (busy !== undefined) {
                  return yield* invalid(
                    `"${busy.title}" in this group is still working. Finish or stop it first.`,
                  );
                }
              }),
            workspaces.moveGroup({ groupId, projectId }),
          );
          return { projectId, movesWhenTurnEnds: deferred };
        }
        const threadId = input.threadId ?? callerId;
        if (threadId === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "target_required",
            message: "Pass threadId or groupId: this MCP client is not running inside a T3 thread.",
          });
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError(() => unavailable()));
        if (shell?.projectId === projectId) return { projectId, movesWhenTurnEnds: false };
        // Checked now: a deferred move that the service refuses later would only reach the logs.
        if (
          shell?.lineage.relationshipToParent === "subagent" ||
          (shell?.handoff !== undefined && shell.handoff.state !== "failed")
        ) {
          return yield* invalid("This chat can't change project.");
        }
        const deferred = yield* moveOrDefer(
          callerId,
          (caller) => caller.id === threadId,
          () =>
            refuseMoveCheck({
              projects,
              projectId,
              liveReviews: liveReviews(reviews.listLiveSessionsForThread(threadId)),
              what: "This chat",
            }),
          workspaces.moveWorkspace({ threadId, target: { type: "project", projectId } }),
        );
        return { projectId, movesWhenTurnEnds: deferred };
      }),
  ),
  t3_group_resource: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const context = yield* readCaller();
      const groupId = yield* resolveGroupId(context, input.groupId);
      const commandId = yield* commandIdFor("resource", input.clientRequestId);
      let removed: boolean | undefined;
      let change: (
        current: ReadonlyArray<ThreadGroupManualResource>,
      ) => Effect.Effect<ReadonlyArray<ThreadGroupManualResource> | null, OrchestratorMcpFailure>;
      if (input.action === "add") {
        if (input.name === undefined) return yield* invalid('action "add" needs a name.');
        const resource: ThreadGroupManualResource = {
          id:
            input.id ??
            `res:${yield* SecureRandom.SecureRandom.pipe(
              Effect.flatMap((random) => random.uuidV4()),
            )}`,
          name: input.name,
          url: input.url ?? null,
          kind: input.kind ?? "other",
        };
        change = (current) => {
          const existing = current.find((entry) => entry.id === resource.id);
          if (existing === undefined) return Effect.succeed([...current, resource]);
          // A retry of the same add changes nothing.
          return existing.name === resource.name &&
            existing.url === resource.url &&
            existing.kind === resource.kind
            ? Effect.succeed(null)
            : Effect.fail(
                invalid(
                  `The group already has a resource with id ${resource.id}. Remove it first or pick another id.`,
                ),
              );
        };
      } else {
        const id = input.id;
        if (id === undefined) return yield* invalid('action "remove" needs the resource id.');
        // A missing id is already removed, so a retried remove succeeds.
        change = (current) => {
          removed = current.some((entry) => entry.id === id);
          return Effect.succeed(removed ? current.filter((entry) => entry.id !== id) : null);
        };
      }
      const service = yield* ThreadGroup.ThreadGroupService;
      const group = yield* service
        .updateManualResources(groupId, commandId, change)
        .pipe(
          Effect.mapError((error) =>
            error._tag === "OrchestratorMcpFailure" ? error : groupFailure(error),
          ),
        );
      return {
        group,
        resources: group.manualResources,
        ...(removed === undefined ? {} : { removed }),
      };
    }),
  ),
});
