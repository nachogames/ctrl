import { CommandId, ThreadGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import {
  ReviewSessionError,
  type ReviewHostInput,
  type ReviewHostResult,
  type ReviewRequestInput,
  type ReviewRunLocalInput,
  type ReviewSession,
  type ReviewSessionSnapshot,
  type ReviewStartInput,
  type ReviewThreadResult,
} from "@t3tools/contracts/reviewSession";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { makeReadReviewCheckout, reviewChatIdPrefix } from "./reviewCheckout.ts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Groups from "../orchestration-v2/ThreadGroupService.ts";
import * as Projects from "../project/ProjectService.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as Settings from "../serverSettings.ts";
import * as Reviews from "./ReviewSessionService.ts";
import {
  threadPullRequestKeysEqual,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";
import { itemGithubState, planReviewSync, rawReviewItems } from "./reviewSync.ts";

const isReviewSessionError = Schema.is(ReviewSessionError);

/** Whether this round already has your own review running or done. */
const hasLocalReview = (snapshot: ReviewSessionSnapshot) =>
  snapshot.sources.some(
    (source) =>
      source.kind === "local" &&
      source.round === snapshot.session.round &&
      source.threadId !== null &&
      (source.state === "reviewing" || source.state === "done"),
  );

export class ReviewHostService extends Context.Service<
  ReviewHostService,
  {
    readonly read: (input: ReviewHostInput) => Effect.Effect<ReviewHostResult, ReviewSessionError>;
    /** Starts the review in the pull request's home: see `homeChat`. */
    readonly start: (
      input: ReviewStartInput,
    ) => Effect.Effect<ReviewThreadResult, ReviewSessionError>;
    /**
     * A review action from the panel. It runs in the open chat, which takes the review over first;
     * a review whose chats are all gone gets its own Review chat first.
     */
    readonly request: (input: ReviewRequestInput) => Effect.Effect<void, ReviewSessionError>;
    /** "Run your review" from the panel; its chat goes in the open chat's group, which takes the review over. */
    readonly runLocalReview: (
      input: ReviewRunLocalInput,
    ) => Effect.Effect<ReviewThreadResult, ReviewSessionError>;
  }
>()("t3/reviewSessions/ReviewHostService") {}

const make = Effect.gen(function* () {
  const pullRequests = yield* PullRequestService.PullRequestService;
  const threads = yield* Threads.ThreadManagementService;
  const groups = yield* Groups.ThreadGroupService;
  const projects = yield* Projects.ProjectService;
  const git = yield* GitWorkflow.GitWorkflowService;
  const settings = yield* Settings.ServerSettingsService;
  const reviews = yield* Reviews.ReviewSessionService;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);
  const readCheckout = yield* makeReadReviewCheckout;
  /**
   * Whether a chat's checkout is on the PR's branch, even one push behind; unknown counts as yes.
   * Moving a behind checkout would not help: runLocalReview refreshes the Review chat or says to pull.
   */
  const onHead = (
    session: Pick<ReviewSession, "projectId" | "pullRequest" | "url">,
    chat: OrchestrationV2ThreadShell,
  ) =>
    readCheckout(session, chat.worktreePath).pipe(
      Effect.map((checkout) => checkout.onHead || checkout.behind),
      Effect.orElseSucceed(() => true),
    );
  const failure = (cause: unknown) =>
    isReviewSessionError(cause)
      ? cause
      : new ReviewSessionError({
          message: "Could not open the pull request review.",
          cause,
        });

  const read: ReviewHostService["Service"]["read"] = Effect.fn("ReviewHostService.read")(function* (
    input,
  ) {
    const data = yield* pullRequests.reviewRound(input);
    if (data === null) return { viewerLogin: null, sources: [], items: [], comments: {} };
    const plan = planReviewSync({
      sessionRound: 1,
      roundState: "collecting",
      existing: [],
      read: data,
      now: DateTime.formatIso(yield* DateTime.now),
    });
    return {
      viewerLogin: data.viewerLogin,
      sources: plan.upserts.map(({ source }) => source),
      items: rawReviewItems({ round: 1, nextNumber: 1 }, [], plan.upserts, {
        viewerLogin: data.viewerLogin,
      }).map((item) => ({
        ...item,
        githubState: itemGithubState(item.githubThreadIds, plan.threads),
      })),
      comments: Object.fromEntries(
        plan.upserts.map(({ source, comments }) => [source.id, comments ?? []]),
      ),
    };
  }, Effect.mapError(failure));

  const groupOf = Effect.fn("ReviewHostService.groupOf")(function* (
    thread: OrchestrationV2ThreadShell,
  ) {
    if (thread.groupId != null) return thread.groupId;
    const groupId = ThreadGroupId.make(`review-group:${thread.id}`);
    yield* groups.create({
      commandId: CommandId.make(`review-group:${yield* random.uuidV4()}`),
      groupId,
      projectId: thread.projectId,
      threadIds: [thread.id],
      title: thread.title,
    });
    return groupId;
  });

  const liveChat = (chat: OrchestrationV2ThreadShell) =>
    chat.deletedAt === null &&
    chat.archivedAt === null &&
    chat.lineage.relationshipToParent !== "subagent";

  /**
   * Where a pull request's review lives: the chat the user acts from, else a chat that already
   * links the PR, chats in a group first and Review chats last. A chat qualifies when its group
   * reviews no other PR and its checkout holds the PR's branch, so the review never reads other
   * code. Null when none does; only then does the PR get its own Review chat and group.
   */
  const homeChat = Effect.fn("ReviewHostService.homeChat")(function* (
    review: Pick<ReviewSession, "projectId" | "pullRequest" | "url">,
    targetThreadId: ThreadId | undefined,
  ) {
    const chats = (yield* threads.listProjectThreadShells(review.projectId)).filter(liveChat);
    const links = (chat: OrchestrationV2ThreadShell) =>
      visibleThreadPullRequests(chat.pullRequests ?? []).some((link) =>
        threadPullRequestKeysEqual(link, review.pullRequest),
      );
    const rank = (chat: OrchestrationV2ThreadShell) =>
      (chat.id.startsWith(reviewChatIdPrefix) ? 2 : 0) + (chat.groupId == null ? 1 : 0);
    const candidates = [
      ...chats.filter((chat) => chat.id === targetThreadId),
      ...chats
        .filter((chat) => chat.id !== targetThreadId && links(chat))
        .toSorted((left, right) => rank(left) - rank(right)),
    ];
    for (const chat of candidates) {
      if (
        chat.groupId != null &&
        (yield* reviews.reviewsOtherPullRequest({
          pullRequest: review.pullRequest,
          groupId: chat.groupId,
        }))
      )
        continue;
      if (yield* onHead(review, chat)) return chat;
    }
    return null;
  });

  const openPullRequest = Effect.fn("ReviewHostService.openPullRequest")(function* (
    input: ReviewHostInput,
  ) {
    const detail = yield* pullRequests.summary(input);
    if (detail.state !== "open")
      return yield* new ReviewSessionError({
        message: "Only open pull requests can start a review.",
        cause: null,
      });
    const key = {
      host: new URL(detail.url).host.toLowerCase(),
      repository: detail.repository.toLowerCase(),
      number: detail.number,
    };
    return { detail, key };
  });

  /**
   * The pull request's own "Review #N" chat, in its own group and checkout: for a PR no chat can
   * be the home of (see `homeChat`).
   */
  const ensureReviewChat = Effect.fn("ReviewHostService.ensureReviewChat")(function* (
    input: ReviewHostInput,
  ) {
    const { detail, key } = yield* openPullRequest(input);
    // Stable identity makes retries reuse a prepared review chat, even after a server restart.
    const stableId = ThreadId.make(
      `${reviewChatIdPrefix}${input.projectId}:${key.host}:${key.repository}:${key.number}`,
    );
    const existing = yield* threads.getThreadShell(stableId);
    let thread =
      existing !== null && existing.deletedAt === null && existing.archivedAt === null
        ? existing
        : null;
    if (thread === null) {
      const found = yield* projects.getById(input.projectId);
      if (Option.isNone(found))
        return yield* new ReviewSessionError({
          message: "The registered project is no longer available.",
          cause: null,
        });
      const project = found.value;
      const resolved = resolveProjectSettings(
        yield* settings.getSettings,
        project.id,
        project,
      ).settings;
      const snapshot = yield* threads.getShellSnapshot();
      const previous = snapshot.threads.find(
        (candidate) =>
          candidate.projectId === project.id &&
          candidate.lineage.relationshipToParent !== "subagent",
      );
      // An archived or deleted review chat keeps its id; the new one needs another.
      const id =
        existing === null ? stableId : ThreadId.make(`${stableId}:${yield* random.uuidV4()}`);
      const modelSelection = resolved.defaultModelSelection ??
        previous?.modelSelection ?? {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_MODEL,
        };
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`review-create:${id}`),
        threadId: id,
        projectId: project.id,
        title: `Review #${detail.number}: ${detail.title}`,
        modelSelection,
        runtimeMode: resolved.defaultRuntimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      });
      const prepared = yield* git.preparePullRequestThread({
        cwd: project.workspaceRoot,
        reference: detail.url,
        mode: "worktree",
        threadId: id,
      });
      if (!prepared.isOnPullRequestHead || prepared.worktreePath === null)
        return yield* new ReviewSessionError({
          message:
            "The review checkout is not on the current PR head. Update its checkout before reviewing.",
          cause: null,
        });
      // Bind synchronously: ThreadLaunch's background preparation may otherwise race
      // group creation and start the independent reviewer in the project root.
      yield* threads.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`review-checkout:${yield* random.uuidV4()}`),
        threadId: id,
        expectedEmpty: true,
        worktreePath: prepared.worktreePath,
        branch: prepared.branch,
      });
      const created = yield* threads.getThreadShell(id);
      if (created === null)
        return yield* new ReviewSessionError({
          message: "The review chat could not be found.",
          cause: null,
        });
      thread = created;
      yield* threads.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make(`review-link:${yield* random.uuidV4()}`),
        threadId: id,
        ...key,
        url: detail.url,
        source: "manual",
      });
    }
    return { thread, groupId: yield* groupOf(thread), detail, key };
  });

  const start: ReviewHostService["Service"]["start"] = (input) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          const { detail, key } = yield* openPullRequest(input);
          // A review already running its own review stays where it is, even in a group it was
          // moved to; Run your review then just opens it.
          const live = yield* reviews.findSessionForPullRequest(key);
          if (live !== null && (yield* reviews.hasLiveReviewChat(live.id))) {
            if (hasLocalReview(yield* reviews.read(live.id)))
              return { threadId: live.reviewThreadId };
          }
          const home = yield* homeChat(
            { projectId: input.projectId, pullRequest: key, url: detail.url },
            input.targetThreadId,
          );
          const { thread, groupId } =
            home === null
              ? yield* ensureReviewChat(input)
              : { thread: home, groupId: yield* groupOf(home) };
          const { snapshot: opened } = yield* reviews.open({
            key,
            url: detail.url,
            projectId: thread.projectId,
            groupId,
            reviewThreadId: thread.id,
            // A reopened review's next round starts on the head the user sees, not the one it ended on.
            headSha: detail.headSha ?? null,
          });
          if (!hasLocalReview(opened))
            yield* reviews.runLocalReview({ sessionId: opened.session.id });
          return { threadId: opened.session.reviewThreadId };
        }),
      )
      .pipe(Effect.mapError(failure));

  /**
   * The chat beside the panel that a review action runs in: any live chat of the review's project
   * whose group is not already reviewing another pull request. It takes the review over first, so
   * the action never lands in a chat the user is not looking at.
   */
  const besideChat = Effect.fn("ReviewHostService.besideChat")(function* (
    threadId: ThreadId | undefined,
    session: ReviewSession,
  ) {
    if (threadId === undefined || session.phase === "done") return null;
    const shell = yield* threads.getThreadShell(threadId);
    if (
      shell === null ||
      shell.deletedAt !== null ||
      shell.archivedAt !== null ||
      shell.projectId !== session.projectId ||
      shell.lineage.relationshipToParent === "subagent"
    )
      return null;
    if (
      shell.groupId != null &&
      (yield* reviews.reviewsOtherPullRequest({
        pullRequest: session.pullRequest,
        groupId: shell.groupId,
      }))
    )
      return null;
    return shell;
  });

  /** Whether the review's own chat can keep it: live, in a group that reviews only this PR. */
  const ownChatFits = Effect.fn("ReviewHostService.ownChatFits")(function* (
    session: ReviewSession,
  ) {
    return (
      (yield* reviews.hasLiveReviewChat(session.id)) &&
      !(yield* reviews.reviewsOtherPullRequest({
        pullRequest: session.pullRequest,
        groupId: session.groupId,
      }))
    );
  });

  const takeOver = Effect.fn("ReviewHostService.takeOver")(function* (
    session: ReviewSession,
    chat: OrchestrationV2ThreadShell,
  ) {
    yield* reviews.moveToChat({
      sessionId: session.id,
      threadId: chat.id,
      groupId: yield* groupOf(chat),
    });
  });

  /** Moves the review to its pull request's home, else into its own Review chat and group. */
  const moveToReviewChat = Effect.fn("ReviewHostService.moveToReviewChat")(function* (
    session: ReviewSession,
  ) {
    const home = yield* homeChat(session, undefined);
    if (home !== null) return yield* takeOver(session, home);
    const { thread, groupId } = yield* ensureReviewChat({
      projectId: session.projectId,
      host: session.pullRequest.host,
      repository: session.pullRequest.repository,
      number: session.pullRequest.number,
    });
    yield* reviews.open({
      key: session.pullRequest,
      url: session.url,
      projectId: thread.projectId,
      groupId,
      reviewThreadId: thread.id,
      headSha: null,
    });
  });

  const request: ReviewHostService["Service"]["request"] = (input) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          const { session } = yield* reviews.read(input.sessionId);
          const beside =
            input.request._tag === "rewrite-reply" || input.request._tag === "finish"
              ? null
              : yield* besideChat(input.targetThreadId, session);
          if (beside !== null) {
            yield* takeOver(session, beside);
            return;
          }
          if (!(yield* ownChatFits(session))) yield* moveToReviewChat(session);
        }),
      )
      .pipe(
        Effect.flatMap(() => reviews.requestTurn(input)),
        Effect.mapError(failure),
      );

  const runLocalReview: ReviewHostService["Service"]["runLocalReview"] = (input) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          const { session } = yield* reviews.read(input.sessionId);
          // The review runs in its group's checkout: a chat on another branch, like the main
          // checkout, must not take it over, or the review would read the wrong code.
          const beside = yield* besideChat(input.targetThreadId, session);
          if (beside !== null && (yield* onHead(session, beside))) {
            yield* takeOver(session, beside);
            return;
          }
          if (!(yield* ownChatFits(session))) {
            yield* moveToReviewChat(session);
            return;
          }
          const own = yield* threads.getThreadShell(session.reviewThreadId);
          if (own !== null && !(yield* onHead(session, own))) yield* moveToReviewChat(session);
        }),
      )
      .pipe(
        Effect.flatMap(() => reviews.runLocalReview({ sessionId: input.sessionId })),
        Effect.mapError(failure),
      );

  return ReviewHostService.of({ read, start, request, runLocalReview });
});
export const layer = Layer.effect(ReviewHostService, make);
