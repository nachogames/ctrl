import {
  isActiveReviewItem,
  isMinePoint,
  isViewerSource,
  reReviewReason,
  reviewerPointKind,
  reviewRole,
  reviewWaitsOnUser,
} from "@t3tools/contracts/reviewSession";
import {
  CommandId,
  MessageId,
  ReviewSessionId,
  type ProjectId,
  ThreadGroupId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  ReviewSessionError,
  type ReviewAlreadyFixedIn,
  type ReviewApplyState,
  type ReviewDecision,
  type ReviewPostAs,
  type ReviewEditor,
  type ReviewItem,
  type ReviewItemSource,
  type ReviewLivePullRequest,
  type ReviewPendingRequest,
  type ReviewRound,
  type ReviewSession,
  type ReviewSessionSnapshot,
  type ReviewSessionSubscribeInput,
  type ReviewSessionSubscribeResult,
  type ReviewSource,
  type ReviewSourceComment,
  type ReviewSuggestedDecision,
  type ReviewTurnRequest,
} from "@t3tools/contracts/reviewSession";
import type { ThreadPullRequestKey } from "@t3tools/contracts/threadPullRequest";
import { parseReviewPointTag } from "@t3tools/shared/reviewPointTag";
import { isOpenReviewPoint, sourceNeedsTriage } from "@t3tools/shared/reviewPoints";
import {
  resolveReviewWritingStyle,
  type ReviewWritingStyle,
  reviewWritingStyles,
} from "@t3tools/shared/reviewWritingStyles";
import { normalizeThreadPullRequestKey } from "../sourceControl/threadPullRequests.ts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Schedule from "effect/Schedule";
import { forkParked } from "../serverActivation.ts";
import * as ThreadGroupService from "../orchestration-v2/ThreadGroupService.ts";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadGroupLaunchService from "../orchestration-v2/ThreadGroupLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ReviewSessions from "../persistence/ReviewSessions.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Settings from "../serverSettings.ts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { makeReadReviewCheckout, makeRefreshReviewCheckout } from "./reviewCheckout.ts";
import { checkDecisionQuote, decisionQuoteRefusalMessage } from "./decisionQuote.ts";
import { latestUserMessageText } from "./latestUserMessage.ts";
import * as ReviewSessionChanges from "./ReviewSessionChanges.ts";
import {
  localReviewPrompt,
  reviewRequestText,
  reviewSourceName,
  sideChatPrompt,
  sideChatTitle,
} from "./reviewPrompts.ts";
import { reviewStackNeighbours, type ReviewStackNeighbour } from "./reviewStack.ts";
import * as ReviewSyncService from "./ReviewSyncService.ts";

export interface ReviewSessionOpenInput {
  readonly key: ThreadPullRequestKey;
  readonly url: string;
  readonly projectId: ProjectId;
  readonly groupId: ThreadGroupId;
  readonly reviewThreadId: ThreadId;
  readonly headSha: string | null;
}

/** One point from triage. Its keys find it again in later imports. */
export interface ReviewImportItem {
  readonly sourceKeys: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<ReviewItemSource>;
  readonly githubThreadIds: ReadonlyArray<string>;
  readonly path: string | null;
  readonly line: number | null;
  readonly summary: string;
  readonly shortName: string;
  readonly problem: string;
  readonly impact: string;
  readonly solution: string;
  readonly skipReason: string;
  readonly excerpt: string | null;
  readonly recommendation: string | null;
  readonly suggestedDecision: ReviewSuggestedDecision | null;
  readonly alreadyFixedIn: ReviewAlreadyFixedIn | null;
  readonly draftReply: string | null;
  readonly writeup?: string | null | undefined;
}

export interface ReviewImportResult {
  readonly snapshot: ReviewSessionSnapshot;
  readonly created: ReadonlyArray<number>;
  readonly matched: ReadonlyArray<number>;
}

/** Fields the agent may rewrite. Undefined keeps a field; null clears a nullable one. */
export interface ReviewItemAnnotation {
  readonly summary?: string | undefined;
  readonly shortName?: string | undefined;
  readonly problem?: string | undefined;
  readonly impact?: string | undefined;
  readonly solution?: string | undefined;
  readonly skipReason?: string | undefined;
  readonly excerpt?: string | null | undefined;
  readonly recommendation?: string | null | undefined;
  readonly suggestedDecision?: ReviewSuggestedDecision | null | undefined;
  readonly alreadyFixedIn?: ReviewAlreadyFixedIn | null | undefined;
  readonly conclusion?: string | null | undefined;
  readonly draftReply?: string | null | undefined;
  readonly writeup?: string | null | undefined;
}

/** One problem the local review found; `slug` names the defect so later rounds match it. */
export interface ReviewLocalFinding {
  readonly path: string | null;
  readonly line: number | null;
  readonly title: string;
  readonly body: string;
  readonly slug: string;
}

/** Who decided: the agent quoting the user's latest message in `threadId`, or the user in the panel. */
export type ReviewDecisionAuthority =
  | { readonly _tag: "chat"; readonly threadId: ThreadId; readonly quote: string }
  | { readonly _tag: "panel" };

/** What a chat may do: run the review, discuss one point, or submit its independent review. */
export type ReviewChatRole = "review" | "side" | "local";

export interface ReviewSessionAccess {
  readonly session: ReviewSession;
  readonly role: ReviewChatRole;
  /** The one point a side chat may act on. */
  readonly scopedToItem: number | null;
  /** The source row a local review chat fills. */
  readonly localSourceId: string | null;
}

/** What the agent reads each turn: the list, what each review said, the point in focus, the stack. */
export interface ReviewAgentView {
  readonly snapshot: ReviewSessionSnapshot;
  readonly comments: Readonly<Record<string, ReadonlyArray<ReviewSourceComment>>>;
  readonly focusedItem: number | null;
  readonly stack: ReadonlyArray<ReviewStackNeighbour>;
}

type PointInput = { readonly sessionId: ReviewSessionId; readonly number: number };

export class ReviewSessionService extends Context.Service<
  ReviewSessionService,
  {
    readonly discoverLinked: () => Effect.Effect<void, ReviewSessionError>;
    /** The live review of this pull request in this group, created when there is none. */
    readonly open: (
      input: ReviewSessionOpenInput,
    ) => Effect.Effect<
      { readonly snapshot: ReviewSessionSnapshot; readonly created: boolean },
      ReviewSessionError
    >;
    readonly read: (
      sessionId: ReviewSessionId,
    ) => Effect.Effect<ReviewSessionSnapshot, ReviewSessionError>;
    /** The pull request's live review, whichever group holds it. */
    readonly findSessionForPullRequest: (
      key: ThreadPullRequestKey,
    ) => Effect.Effect<ReviewSession | null, ReviewSessionError>;
    /** Every pull request with a live review, and whether its round waits on the user. */
    readonly listLive: () => Effect.Effect<
      ReadonlyArray<ReviewLivePullRequest>,
      ReviewSessionError
    >;
    /** Whether the chat runs a local review or discusses one point. */
    readonly isAssignedChat: (threadId: ThreadId) => Effect.Effect<boolean, ReviewSessionError>;
    /**
     * A chat's run ended: clears the review action it was working on, and sends back an apply
     * that stopped before finishing.
     */
    readonly settleRun: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<void, ReviewSessionError>;
    /** At start: drops requests whose chat is gone and frees applies that no run is finishing. */
    readonly reconcileRequests: () => Effect.Effect<void, ReviewSessionError>;
    /** Whether `groupId` already holds a live review of a pull request other than `pullRequest`. */
    readonly reviewsOtherPullRequest: (input: {
      readonly pullRequest: ThreadPullRequestKey;
      readonly groupId: ThreadGroupId;
    }) => Effect.Effect<boolean, ReviewSessionError>;
    /** Whether the review's own chat can still take a turn. */
    readonly hasLiveReviewChat: (
      sessionId: ReviewSessionId,
    ) => Effect.Effect<boolean, ReviewSessionError>;
    /** The pull request's review, whichever group holds it: now, then after every change to it. */
    readonly subscribe: (
      input: ReviewSessionSubscribeInput,
    ) => Stream.Stream<ReviewSessionSubscribeResult, ReviewSessionError>;
    readonly readSourceComments: (input: {
      readonly sessionId: ReviewSessionId;
      readonly sourceId: string;
    }) => Effect.Effect<ReadonlyArray<ReviewSourceComment>, ReviewSessionError>;
    /** The review a chat acts on, and in which role. */
    readonly resolveForThread: (input: {
      readonly sessionId?: ReviewSessionId | undefined;
      readonly threadId: ThreadId;
      readonly groupId: ThreadGroupId | null;
    }) => Effect.Effect<ReviewSessionAccess, ReviewSessionError>;
    readonly agentView: (input: {
      readonly sessionId: ReviewSessionId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<ReviewAgentView, ReviewSessionError>;
    /** Adds new points and merges known ones by key; marks the covered reviews triaged. */
    readonly importItems: (input: {
      readonly sessionId: ReviewSessionId;
      readonly sourceIds: ReadonlyArray<string>;
      readonly items: ReadonlyArray<ReviewImportItem>;
    }) => Effect.Effect<ReviewImportResult, ReviewSessionError>;
    readonly annotate: (
      input: PointInput & { readonly annotation: ReviewItemAnnotation },
    ) => Effect.Effect<ReviewItem, ReviewSessionError>;
    /** A changed decision resets the point to `pending` and unviewed. */
    readonly decide: (
      input: PointInput & {
        readonly decision: ReviewDecision;
        readonly reason?: string | undefined;
        /** A point someone else already raised: +1 on their thread, or your own comment. */
        readonly postAs?: ReviewPostAs | undefined;
        readonly authority: ReviewDecisionAuthority;
      },
    ) => Effect.Effect<ReviewItem, ReviewSessionError>;
    /** The panel's Viewed box. Viewing a point that needs a call adopts Claude's suggestion. */
    readonly setViewed: (
      input: PointInput & { readonly viewed: boolean },
    ) => Effect.Effect<ReviewItem, ReviewSessionError>;
    /** The user's own edit of a reply draft. */
    readonly editReply: (
      input: PointInput & { readonly draftReply: string },
    ) => Effect.Effect<ReviewItem, ReviewSessionError>;
    /** The first result of a round's apply moves the round to `applying`; needs every point decided. */
    readonly recordApply: (
      input: PointInput & {
        readonly applyState: ReviewApplyState;
        /** The chat recording it; an apply it starts ends with that chat's run. */
        readonly threadId?: ThreadId | undefined;
        readonly githubThreadIds?: ReadonlyArray<string> | undefined;
        readonly conclusion?: string | undefined;
        readonly draftReply?: string | undefined;
      },
    ) => Effect.Effect<ReviewItem, ReviewSessionError>;
    /** Closes the round on the pushed `headSha` and opens the next, or finishes the review. */
    readonly advanceRound: (input: {
      readonly sessionId: ReviewSessionId;
      readonly headSha: string;
      readonly finish: boolean;
    }) => Effect.Effect<ReviewSessionSnapshot, ReviewSessionError>;
    /**
     * The side chat about one point: the existing one while it lives, else a new chat in the
     * review's group seeded with only that point. The server sends the seed as the review
     * chat's agent, so it never counts as the user's words.
     */
    readonly openSideChat: (
      input: PointInput,
    ) => Effect.Effect<{ readonly threadId: ThreadId }, ReviewSessionError>;
    /** Your independent review of the round, in its own chat on the review chat's model. */
    readonly runLocalReview: (input: {
      readonly sessionId: ReviewSessionId;
    }) => Effect.Effect<{ readonly threadId: ThreadId }, ReviewSessionError>;
    /** The local review chat hands in its findings; its source becomes `done`. */
    readonly submitLocalFindings: (input: {
      readonly sessionId: ReviewSessionId;
      /** The chat's own run; null hands in as a new run. */
      readonly sourceId: string | null;
      /** The chat handing in. */
      readonly threadId: ThreadId;
      readonly headSha: string;
      readonly findings: ReadonlyArray<ReviewLocalFinding>;
    }) => Effect.Effect<ReviewSource, ReviewSessionError>;
    /**
     * Hands the review to a chat, in that chat's group, keeping its rounds, points and decisions.
     * Any chat of the project can hold it, a reviewer or point chat included.
     */
    readonly moveToChat: (input: {
      readonly sessionId: ReviewSessionId;
      readonly threadId: ThreadId;
      readonly groupId: ThreadGroupId;
    }) => Effect.Effect<void, ReviewSessionError>;
    /** A Review tab button: a turn in the review chat, sent as the system. */
    readonly requestTurn: (input: {
      readonly sessionId: ReviewSessionId;
      readonly targetThreadId?: ThreadId | undefined;
      readonly request: ReviewTurnRequest;
    }) => Effect.Effect<void, ReviewSessionError>;
  }
>()("t3/reviewSessions/ReviewSessionService") {}

const fail = (message: string, sessionId?: ReviewSessionId) =>
  new ReviewSessionError({ message, ...(sessionId === undefined ? {} : { sessionId }) });

const isReviewSessionError = Schema.is(ReviewSessionError);

/** Storage failures keep their cause for logs but tell the agent only that saving failed. */
const keepReviewErrors =
  (sessionId?: ReviewSessionId) =>
  (error: unknown): ReviewSessionError =>
    isReviewSessionError(error)
      ? error
      : new ReviewSessionError({
          message: "The review list could not be read or saved.",
          ...(sessionId === undefined ? {} : { sessionId }),
          cause: error,
        });

const union = <A>(left: ReadonlyArray<A>, right: ReadonlyArray<A>): ReadonlyArray<A> => [
  ...new Set([...left, ...right]),
];

const now = Effect.map(DateTime.now, DateTime.formatIso);

/** A reply write: a new revision whenever the text changes, so the panel can mark it. */
const nextDraft = (item: ReviewItem, draftReply: string | null, by: ReviewEditor) =>
  draftReply === item.draftReply
    ? {}
    : { draftReply, draftReplyRevision: item.draftReplyRevision + 1, draftReplyBy: by };

const hasText = (text: string | null) => text !== null && text.trim() !== "";

/** A point raised again needs a new reply: triage's new draft, or none until one is written. */
const replyForNewRound = (item: ReviewItem, draftReply: string | null) =>
  hasText(draftReply)
    ? nextDraft(item, draftReply, "agent")
    : item.draftReply === null
      ? {}
      : { draftReply: null, draftReplyRevision: item.draftReplyRevision + 1, draftReplyBy: null };

/** The points the panel lists under the current round. */
const liveItems = (session: ReviewSession, items: ReadonlyArray<ReviewItem>) =>
  items.filter((item) => item.lastSeenRound === session.round && isActiveReviewItem(item));

const isReviewer = (session: ReviewSession) => reviewRole(session) === "reviewer";

/**
 * The live points the user decides: every one on their own pull request; on someone else's,
 * only the ones they raised. The rest is context.
 */
const decidableItems = (session: ReviewSession, items: ReadonlyArray<ReviewItem>) =>
  liveItems(session, items).filter((item) => !isReviewer(session) || isMinePoint(item));

/** `#N` of each live point the user has not yet decided. */
const undecidedPoints = (session: ReviewSession, items: ReadonlyArray<ReviewItem>) =>
  decidableItems(session, items)
    .filter((item) => item.decision === "needs-call")
    .map((item) => `#${item.number}`);

/**
 * On someone else's pull request, what each of your points still owes before its round closes:
 * Post, +1 and Resolve must be in the pending review or resolved; a Keep open with a follow-up
 * drafted must be in the pending review. A Skip owes nothing, even with a leftover draft.
 */
const reviewerUnapplied = (session: ReviewSession, items: ReadonlyArray<ReviewItem>) =>
  decidableItems(session, items)
    .filter((item) =>
      item.decision === "fix"
        ? item.applyState !== "replied" && item.applyState !== "resolved"
        : item.decision === "decline" &&
          reviewerPointKind(item, session.round) === "follow-up" &&
          hasText(item.draftReply) &&
          item.applyState !== "replied",
    )
    .map((item) => `#${item.number}`);

const isOpen = (applyState: ReviewApplyState) =>
  applyState === "pending" || applyState === "working";

/** "Copilot", "Copilot and your review", "Copilot, @dan and your review". */
const namesOf = (names: ReadonlyArray<string>) => {
  const unique = [...new Set(names)];
  return unique.length <= 1
    ? (unique[0] ?? "")
    : `${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}`;
};

/** The messageId of an apply a chat started itself: it ends when that chat goes idle. */
const CHAT_RUN = "chat-run";

const ENDED_RUN = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const repo = yield* ReviewSessions.ReviewSessionRepository;
  const changes = yield* ReviewSessionChanges.ReviewSessionChanges;
  const sync = yield* ReviewSyncService.ReviewSyncService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const groups = yield* ThreadGroupService.ThreadGroupService;
  const discoveryLock = yield* Semaphore.make(1);
  const random = yield* SecureRandom.SecureRandom;
  const writeLock = yield* Semaphore.make(1);
  const launches = yield* ThreadGroupLaunchService.ThreadGroupLaunchService;
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const settings = yield* Settings.ServerSettingsService;
  const readCheckout = yield* makeReadReviewCheckout;
  const refreshCheckout = yield* makeRefreshReviewCheckout;
  /** The style a writeup saved now is in: the review chat writes in the selected one. */
  const selectedStyle = settings.getSettings.pipe(
    Effect.map((current) => resolveReviewWritingStyle(current.reviewWritingStyle).id),
    Effect.orElseSucceed(() => null),
  );
  // Two quick clicks must not start two chats.
  const launchLock = yield* Semaphore.make(1);

  /** Read-modify-write under one lock and one transaction; subscribers hear of it after commit. */
  const write = <A, E, R>(sessionId: ReviewSessionId, effect: Effect.Effect<A, E, R>) =>
    writeLock
      .withPermits(1)(sql.withTransaction(effect))
      .pipe(Effect.tap(() => changes.publish(sessionId)));

  // Best-effort: GitHub being down must not block opening or advancing a review.
  const syncQuietly = (sessionId: ReviewSessionId) =>
    sync.syncSession(sessionId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("review sync failed", { sessionId, cause: error.cause }),
      ),
      Effect.asVoid,
    );

  /** A chat that still exists and is not archived; a deleted or archived chat is gone. */
  const liveThread = (threadId: ThreadId) =>
    threads
      .getThreadShell(threadId)
      .pipe(
        Effect.map((shell) =>
          shell !== null && shell.deletedAt === null && shell.archivedAt === null ? shell : null,
        ),
      );

  const loadSession = (sessionId: ReviewSessionId) =>
    repo.getSession(sessionId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(fail(`Review ${sessionId} was not found.`, sessionId)),
          onSome: Effect.succeed,
        }),
      ),
    );

  const loadItem = (sessionId: ReviewSessionId, number: number) =>
    repo.getItem(sessionId, number).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(fail(`#${number} is not in this review.`, sessionId)),
          onSome: Effect.succeed,
        }),
      ),
    );

  const loadRound = (session: ReviewSession) =>
    repo.listRounds(session.id).pipe(
      Effect.flatMap((rounds) => {
        const round = rounds.find((candidate) => candidate.round === session.round);
        return round === undefined
          ? Effect.fail(fail(`Round ${session.round} is missing.`, session.id))
          : Effect.succeed(round);
      }),
    );

  const requireLive = (session: ReviewSession) =>
    session.phase === "done"
      ? Effect.fail(
          fail("This review is finished. Open a new one with review_session_open.", session.id),
        )
      : Effect.void;

  const requireCollecting = (session: ReviewSession, round: ReviewRound) =>
    round.state === "collecting"
      ? Effect.void
      : Effect.fail(
          fail(
            round.state === "applying"
              ? `Round ${round.round} is being applied. New points and changes go into the next round.`
              : `Round ${round.round} is applied.`,
            session.id,
          ),
        );

  const requireCurrent = (session: ReviewSession, item: ReviewItem) =>
    item.lastSeenRound === session.round && !item.stale
      ? Effect.void
      : Effect.fail(
          fail(
            `#${item.number} belongs to round ${item.lastSeenRound}, not the current round.`,
            session.id,
          ),
        );

  const applyGate = (session: ReviewSession, items: ReadonlyArray<ReviewItem>) => {
    const waiting = undecidedPoints(session, items);
    return waiting.length === 0
      ? Effect.void
      : Effect.fail(
          fail(
            isReviewer(session)
              ? `Choose what to do with ${waiting.join(", ")} before preparing your pending review.`
              : `Choose Fix or Decline for ${waiting.join(", ")} before applying.`,
            session.id,
          ),
        );
  };

  const snapshotOf = (session: ReviewSession) =>
    Effect.all([
      repo.listRounds(session.id),
      repo.listSources(session.id),
      repo.listItems(session.id),
    ]).pipe(
      Effect.map(([rounds, sources, items]): ReviewSessionSnapshot => ({
        session,
        rounds,
        sources,
        items,
      })),
    );

  /**
   * Loads a live session and one of its points of the current, still-collecting round. With
   * `allowStale`, a point from an earlier commit too: deciding it yourself is its recheck.
   */
  const loadEditable = Effect.fn("ReviewSessionService.loadEditable")(function* (
    input: PointInput,
    options?: { readonly allowStale?: boolean },
  ) {
    const session = yield* loadSession(input.sessionId);
    yield* requireLive(session);
    yield* requireCollecting(session, yield* loadRound(session));
    const found = yield* loadItem(session.id, input.number);
    // An open point from an earlier round joins this one when you act on it.
    const item =
      options?.allowStale === true &&
      isOpenReviewPoint(found) &&
      found.lastSeenRound < session.round
        ? // Last round's fix or reply does not answer this round, as for a point raised again,
          // and its posted reply is not posted twice.
          {
            ...found,
            ...replyForNewRound(found, null),
            lastSeenRound: session.round,
            applyState: "pending" as const,
          }
        : found;
    yield* requireCurrent(session, options?.allowStale === true ? { ...item, stale: false } : item);
    return { session, item };
  });

  /**
   * Opening a finished review brings it back with its rounds and points instead of starting over
   * at round 1. A round that was applied makes way for the next one; otherwise the review returns
   * to the round it ended on. A merged or closed pull request is finished again by the sync.
   */
  const reopenFinished = Effect.fn("ReviewSessionService.reopenFinished")(function* (
    key: ReviewSession["pullRequest"],
    projectId: ReviewSession["projectId"],
    headSha: string | null,
  ) {
    const latest = yield* repo.findLatestSessionForPullRequest(key);
    if (
      Option.isNone(latest) ||
      latest.value.phase !== "done" ||
      latest.value.projectId !== projectId ||
      latest.value.pullRequest.host !== key.host
    )
      return Option.none<ReviewSession>();
    const session = latest.value;
    const at = yield* now;
    const round = yield* loadRound(session);
    const nextHead = headSha ?? session.headSha;
    if (round.state !== "applied" || nextHead === null) {
      const reopened: ReviewSession = { ...session, phase: "self-review", updatedAt: at };
      yield* repo.updateSession(reopened);
      return Option.some(reopened);
    }
    return Option.some(yield* openNextRound({ ...session, phase: "self-review" }, nextHead, at));
  });

  const open: ReviewSessionService["Service"]["open"] = Effect.fn("ReviewSessionService.open")(
    function* (input) {
      // Stored and looked up in one case, so `Owner/Repo` and `owner/repo` are one review.
      const key = normalizeThreadPullRequestKey(input.key);
      const result = yield* writeLock.withPermits(1)(
        sql.withTransaction(
          Effect.gen(function* () {
            const live = yield* repo.findLiveSession({
              key,
              projectId: input.projectId,
              groupId: input.groupId,
            });
            const existing = Option.isSome(live)
              ? live
              : yield* reopenFinished(key, input.projectId, input.headSha);
            if (Option.isSome(existing)) {
              const session = existing.value;
              // A pull request has one review per project. Opened from another group, it moves to the chat
              // that opened it; so does a review whose chat was deleted or archived. Either way
              // it keeps its rounds, points and side chats. It never moves off a chat mid-turn,
              // whose review calls would then fail.
              const sameChat = session.reviewThreadId === input.reviewThreadId;
              const current = sameChat ? null : yield* liveThread(session.reviewThreadId);
              if (session.groupId === input.groupId && (sameChat || current !== null)) {
                return { session, created: false };
              }
              if (current !== null && current.activeRunId !== null) {
                return yield* fail(
                  `This pull request's review is running in "${current.title}". Open it here once that chat finishes its turn.`,
                  session.id,
                );
              }
              const at = yield* now;
              yield* repo.setSessionReviewThread({
                sessionId: session.id,
                reviewThreadId: input.reviewThreadId,
                groupId: input.groupId,
                updatedAt: at,
              });
              return {
                session: {
                  ...session,
                  reviewThreadId: input.reviewThreadId,
                  groupId: input.groupId,
                  updatedAt: at,
                },
                created: false,
              };
            }
            const at = yield* now;
            const session: ReviewSession = {
              id: ReviewSessionId.make(`review:${yield* random.uuidV4()}`),
              projectId: input.projectId,
              pullRequest: key,
              url: input.url,
              groupId: input.groupId,
              reviewThreadId: input.reviewThreadId,
              phase: "self-review",
              round: 1,
              headSha: input.headSha,
              nextNumber: 1,
              createdAt: at,
              updatedAt: at,
            };
            yield* repo.insertSession(session);
            yield* repo.upsertRound(session.id, {
              round: 1,
              headSha: input.headSha,
              state: "collecting",
              appliedSha: null,
              createdAt: at,
              updatedAt: at,
            });
            return { session, created: true };
          }),
        ),
      );
      yield* changes.publish(result.session.id);
      yield* syncQuietly(result.session.id);
      return { snapshot: yield* read(result.session.id), created: result.created };
    },
    Effect.mapError(keepReviewErrors()),
  );

  const read: ReviewSessionService["Service"]["read"] = (sessionId) =>
    loadSession(sessionId).pipe(
      Effect.flatMap(snapshotOf),
      Effect.mapError(keepReviewErrors(sessionId)),
    );

  // Discovery never launches an agent. A group is allocated only for a PR-bearing chat.
  const ensureDiscovered = (input: ReviewSessionSubscribeInput & { readonly threadId: ThreadId }) =>
    discoveryLock.withPermits(1)(
      Effect.gen(function* () {
        const shell = yield* liveThread(input.threadId);
        if (shell === null || shell.lineage.relationshipToParent === "subagent") return;
        if (!/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(input.repository)) return;
        const existing = yield* repo.findLatestSessionForPullRequest({
          repository: input.repository.toLowerCase(),
          number: input.number,
        });
        if (Option.isSome(existing)) return;
        const groupId = shell.groupId ?? ThreadGroupId.make(`review-group:${shell.id}`);
        if (shell.groupId == null)
          yield* groups.create({
            commandId: CommandId.make(`review-group:${shell.id}:${yield* random.uuidV4()}`),
            groupId,
            projectId: shell.projectId,
            threadIds: [shell.id],
            title: shell.title,
          });
        yield* open({
          key: { host: "github.com", repository: input.repository, number: input.number },
          url: `https://github.com/${input.repository}/pull/${input.number}`,
          projectId: shell.projectId,
          groupId,
          reviewThreadId: shell.id,
          headSha: null,
        });
      }).pipe(Effect.mapError(keepReviewErrors())),
    );

  const discoverLinked: ReviewSessionService["Service"]["discoverLinked"] = Effect.fn(
    "ReviewSessionService.discoverLinked",
  )(function* () {
    const rows = yield* sql<{ thread_id: string; repository: string; number: number }>`
      SELECT t.thread_id, json_extract(link.value, '$.repository') AS repository,
        json_extract(link.value, '$.number') AS number
      FROM orchestration_v2_projection_threads t JOIN json_each(t.payload_json, '$.pullRequests') link
      WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
        AND json_extract(link.value, '$.host') = 'github.com'
        AND json_extract(link.value, '$.source') != 'stack-dismissed'
      UNION
      SELECT t.thread_id, json_extract(t.payload_json, '$.linkedPullRequest.repository'),
        json_extract(t.payload_json, '$.linkedPullRequest.number')
      FROM orchestration_v2_projection_threads t
      WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
        AND json_type(t.payload_json, '$.pullRequests') IS NULL
        AND json_type(t.payload_json, '$.linkedPullRequest') = 'object'
    `;
    for (const row of rows)
      yield* ensureDiscovered({
        threadId: ThreadId.make(row.thread_id),
        repository: row.repository,
        number: row.number,
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("review discovery failed", { cause: error.cause }),
        ),
      );
  }, Effect.mapError(keepReviewErrors()));

  const subscribe: ReviewSessionService["Service"]["subscribe"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before the first read so a change landing between the two is not lost.
        const feed = yield* changes.subscribe;
        const threadId = input.threadId;
        if (threadId !== undefined) yield* ensureDiscovered({ ...input, threadId });
        // A pull request has one review, whichever group's chat shows the tab.
        const lookup: Effect.Effect<ReviewSessionSubscribeResult, ReviewSessionError> = repo
          .findLatestSessionForPullRequest({ repository: input.repository, number: input.number })
          .pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.succeed<ReviewSessionSubscribeResult>({ snapshot: null }),
                onSome: (session) =>
                  snapshotOf(session).pipe(Effect.map((snapshot) => ({ snapshot }))),
              }),
            ),
            Effect.mapError(keepReviewErrors()),
          );
        const first = yield* lookup;
        // Re-read for this review, and for any review while none is shown or it is done (a new
        // one for the same pull request may start).
        let shown = first.snapshot?.session ?? null;
        // Opening the tab reads GitHub now rather than at the next sweep; what it changes
        // arrives through the feed.
        const refresh =
          shown === null ? Stream.empty : Stream.fromEffectDrain(syncQuietly(shown.id));
        return Stream.concat(
          Stream.make(first),
          Stream.concat(refresh, feed).pipe(
            Stream.filter(
              (sessionId) => shown === null || shown.phase === "done" || sessionId === shown.id,
            ),
            Stream.mapEffect(() => lookup),
            Stream.tap((result) =>
              Effect.sync(() => {
                shown = result.snapshot?.session ?? null;
              }),
            ),
          ),
        );
      }),
    );

  const readSourceComments: ReviewSessionService["Service"]["readSourceComments"] = (input) =>
    repo
      .listSourceComments(input.sessionId, input.sourceId)
      .pipe(Effect.mapError(keepReviewErrors(input.sessionId)));

  const resolveForThread: ReviewSessionService["Service"]["resolveForThread"] = Effect.fn(
    "ReviewSessionService.resolveForThread",
  )(function* (input) {
    const local = yield* repo.findLocalSourceByThread(input.threadId);
    // The chat holding a review is its review chat, even one that also ran your own review or
    // discusses a point; a reviewer chat keeps handing in its findings.
    const own = yield* repo.listLiveSessionsForThread(input.threadId);
    const held =
      input.sessionId !== undefined
        ? own.find((session) => session.id === input.sessionId)
        : own.length === 1
          ? own[0]
          : undefined;
    if (held !== undefined) {
      return {
        session: held,
        role: "review" as const,
        scopedToItem: null,
        localSourceId:
          Option.isSome(local) && local.value.sessionId === held.id ? local.value.sourceId : null,
      };
    }
    if (Option.isSome(local)) {
      if (input.sessionId !== undefined && input.sessionId !== local.value.sessionId)
        return yield* fail("This local review chat is scoped to its assigned review.");
      return {
        session: yield* loadSession(local.value.sessionId),
        role: "local" as const,
        scopedToItem: null,
        localSourceId: local.value.sourceId,
      };
    }
    const side = yield* repo.findSideChatItem(input.threadId);
    if (Option.isSome(side)) {
      if (input.sessionId !== undefined && input.sessionId !== side.value.sessionId)
        return yield* fail("This side chat is scoped to its assigned review.");
      return {
        session: yield* loadSession(side.value.sessionId),
        role: "side" as const,
        scopedToItem: side.value.number,
        localSourceId: null,
      };
    }
    const asReview = (session: ReviewSession): ReviewSessionAccess => ({
      session,
      role: "review",
      scopedToItem: null,
      localSourceId: null,
    });
    const inGroup =
      input.groupId === null ? [] : yield* repo.listLiveSessionsForGroup(input.groupId);
    const candidates = [
      ...new Map([...own, ...inGroup].map((session) => [session.id, session])).values(),
    ];
    if (input.sessionId !== undefined) {
      const selected = candidates.find((session) => session.id === input.sessionId);
      if (selected) return asReview(selected);
      return yield* fail(
        "That review is not live in this chat's group. Open the PR with review_session_open first.",
      );
    }
    if (candidates.length === 1) return asReview(candidates[0]!);
    if (candidates.length > 1) {
      return yield* fail(
        `This group has several reviews. Pass sessionId on each review tool call; review_session_open with the PR URL returns it. Available reviews: ${candidates.map((session) => `${session.url} (sessionId: ${session.id})`).join(", ")}`,
      );
    }
    return yield* fail("No review is open for this chat. Start one with review_session_open.");
  }, Effect.mapError(keepReviewErrors()));

  const findSessionForPullRequest: ReviewSessionService["Service"]["findSessionForPullRequest"] = (
    key,
  ) =>
    repo.findLatestSessionForPullRequest({ repository: key.repository, number: key.number }).pipe(
      Effect.map((found) =>
        Option.isSome(found) && found.value.phase !== "done" ? found.value : null,
      ),
      Effect.mapError(keepReviewErrors()),
    );

  const listLive: ReviewSessionService["Service"]["listLive"] = Effect.fn(
    "ReviewSessionService.listLive",
  )(function* () {
    const sessions = yield* repo.listLiveSessions();
    return yield* Effect.forEach(sessions, (session) =>
      snapshotOf(session).pipe(
        Effect.map((snapshot) => ({
          repository: session.pullRequest.repository,
          number: session.pullRequest.number,
          waiting: reviewWaitsOnUser(snapshot),
        })),
      ),
    );
  }, Effect.mapError(keepReviewErrors()));

  const isAssignedChat: ReviewSessionService["Service"]["isAssignedChat"] = Effect.fn(
    "ReviewSessionService.isAssignedChat",
  )(function* (threadId) {
    if (Option.isSome(yield* repo.findLocalSourceByThread(threadId))) return true;
    return Option.isSome(yield* repo.findSideChatItem(threadId));
  }, Effect.mapError(keepReviewErrors()));

  const reviewsOtherPullRequest: ReviewSessionService["Service"]["reviewsOtherPullRequest"] =
    Effect.fn("ReviewSessionService.reviewsOtherPullRequest")(function* (input) {
      const pr = normalizeThreadPullRequestKey(input.pullRequest);
      return (yield* repo.listLiveSessionsForGroup(input.groupId)).some(
        (other) =>
          !(
            other.pullRequest.host === pr.host &&
            other.pullRequest.repository === pr.repository &&
            other.pullRequest.number === pr.number
          ),
      );
    }, Effect.mapError(keepReviewErrors()));

  const hasLiveReviewChat: ReviewSessionService["Service"]["hasLiveReviewChat"] = (sessionId) =>
    loadSession(sessionId).pipe(
      Effect.flatMap((session) => liveThread(session.reviewThreadId)),
      Effect.map((shell) => shell !== null),
      Effect.mapError(keepReviewErrors(sessionId)),
    );

  const agentView: ReviewSessionService["Service"]["agentView"] = Effect.fn(
    "ReviewSessionService.agentView",
  )(
    function* (input) {
      const session = yield* loadSession(input.sessionId);
      const snapshot = yield* snapshotOf(session);
      const comments = Object.fromEntries(
        yield* Effect.forEach(snapshot.sources, (source) =>
          repo
            .listSourceComments(session.id, source.id)
            .pipe(Effect.map((list) => [source.id, list] as const)),
        ),
      );
      const message = yield* latestUserMessageText(input.threadId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      const shells = yield* threads
        .listProjectThreadShells(session.projectId)
        .pipe(Effect.orElseSucceed(() => []));
      return {
        snapshot,
        comments,
        focusedItem: message === null ? null : (parseReviewPointTag(message)?.number ?? null),
        stack: reviewStackNeighbours(
          shells.flatMap((shell) => shell.pullRequests ?? []),
          session.pullRequest,
        ),
      };
    },
    (effect, input) => effect.pipe(Effect.mapError(keepReviewErrors(input.sessionId))),
  );

  const importItems: ReviewSessionService["Service"]["importItems"] = (input) =>
    write(
      input.sessionId,
      Effect.gen(function* () {
        const session = yield* loadSession(input.sessionId);
        yield* requireLive(session);
        yield* requireCollecting(session, yield* loadRound(session));
        const sources = yield* repo.listSources(session.id);
        const unknown = input.sourceIds.filter(
          (id) =>
            !sources.some(
              (source) =>
                source.id === id &&
                source.state === "done" &&
                // An earlier round's review stays in its round; Triage offers it again for points
                // still open from that commit.
                (source.round === session.round ||
                  (source.round < session.round && !source.triaged)),
            ),
        );
        if (unknown.length > 0) {
          return yield* fail(
            `Not a finished review of round ${session.round}: ${unknown.join(", ")}. Read the list again with review_session_read.`,
            session.id,
          );
        }
        yield* repo.markSourcesTriaged(session.id, input.sourceIds);
        const at = yield* now;
        const style = yield* selectedStyle;
        let nextNumber = session.nextNumber;
        const created: Array<number> = [];
        const matched: Array<number> = [];
        for (const incoming of input.items) {
          const found = yield* repo.findItemNumberByKeys(session.id, incoming.sourceKeys);
          const existing = Option.isSome(found)
            ? yield* repo.getItem(session.id, found.value)
            : Option.none<ReviewItem>();
          if (Option.isSome(existing)) {
            const item = existing.value;
            const raisedAgain = item.lastSeenRound < session.round;
            // On someone else's pull request a point raised again asks a new question (resolve
            // your thread, or +1 again), so last round's answer does not carry over.
            const askAgain = raisedAgain && isReviewer(session);
            yield* repo.upsertItem(session.id, {
              ...item,
              // AI may enrich raw GitHub feedback, but never replaces a user's decision/reply.
              ...(item.impact === "" && item.solution === "" && item.skipReason === ""
                ? {
                    summary: incoming.summary,
                    shortName: incoming.shortName,
                    problem: incoming.problem,
                    impact: incoming.impact,
                    solution: incoming.solution,
                    skipReason: incoming.skipReason,
                    excerpt: incoming.excerpt,
                    recommendation: incoming.recommendation,
                    suggestedDecision: incoming.suggestedDecision,
                    alreadyFixedIn: incoming.alreadyFixedIn,
                    ...(item.draftReply === null && incoming.draftReply !== null
                      ? {
                          draftReply: incoming.draftReply,
                          draftReplyBy: "agent" as const,
                          draftReplyRevision: item.draftReplyRevision + 1,
                        }
                      : {}),
                  }
                : {}),
              // A point written before writing styles gets one; an existing writeup changes only
              // through review_items_annotate.
              ...(!hasText(item.writeup ?? null) && hasText(incoming.writeup ?? null)
                ? { writeup: incoming.writeup ?? null, writeupStyle: style }
                : {}),
              sourceKeys: union(item.sourceKeys, incoming.sourceKeys),
              sources: union(item.sources, incoming.sources),
              githubThreadIds: union(item.githubThreadIds, incoming.githubThreadIds),
              path: item.path ?? incoming.path,
              line: item.line ?? incoming.line,
              lastSeenRound: session.round,
              stale: false,
              // Raised again in a new round: the user looks at it again; the decision stays.
              viewed: raisedAgain ? false : item.viewed,
              // Last round's fix or reply does not answer this round's raising of it, and
              // its posted reply is not posted twice.
              applyState: raisedAgain ? "pending" : item.applyState,
              ...(raisedAgain ? replyForNewRound(item, incoming.draftReply) : {}),
              ...(askAgain
                ? {
                    decision: "needs-call" as const,
                    decidedBy: null,
                    reason: null,
                    suggestedDecision: incoming.suggestedDecision,
                    recommendation: incoming.recommendation,
                  }
                : {}),
              updatedAt: at,
            });
            if (!created.includes(item.number) && !matched.includes(item.number)) {
              matched.push(item.number);
            }
            continue;
          }
          const number = nextNumber;
          nextNumber += 1;
          yield* repo.upsertItem(session.id, {
            number,
            round: session.round,
            lastSeenRound: session.round,
            sourceKeys: [...incoming.sourceKeys],
            sources: [...incoming.sources],
            sourceIds: [],
            githubThreadIds: [...incoming.githubThreadIds],
            githubState: null,
            path: incoming.path,
            line: incoming.line,
            summary: incoming.summary,
            shortName: incoming.shortName,
            problem: incoming.problem,
            impact: incoming.impact,
            solution: incoming.solution,
            skipReason: incoming.skipReason,
            excerpt: incoming.excerpt,
            recommendation: incoming.recommendation,
            suggestedDecision: incoming.suggestedDecision,
            alreadyFixedIn: incoming.alreadyFixedIn,
            decision: "needs-call",
            decidedBy: null,
            reason: null,
            conclusion: null,
            draftReply: incoming.draftReply,
            draftReplyRevision: incoming.draftReply === null ? 0 : 1,
            draftReplyBy: incoming.draftReply === null ? null : "agent",
            applyState: "pending",
            stale: false,
            viewed: false,
            sideThreadId: null,
            ...(hasText(incoming.writeup ?? null)
              ? { writeup: incoming.writeup ?? null, writeupStyle: style }
              : { writeup: null, writeupStyle: null }),
            updatedAt: at,
          });
          created.push(number);
        }
        const updated: ReviewSession = { ...session, nextNumber, updatedAt: at };
        yield* repo.updateSession(updated);
        return { snapshot: yield* snapshotOf(updated), created, matched };
      }),
    ).pipe(Effect.mapError(keepReviewErrors(input.sessionId)));

  const annotate: ReviewSessionService["Service"]["annotate"] = (input) =>
    write(
      input.sessionId,
      Effect.gen(function* () {
        const session = yield* loadSession(input.sessionId);
        yield* requireLive(session);
        const item = yield* loadItem(session.id, input.number);
        const patch = input.annotation;
        const suggestedDecision =
          patch.suggestedDecision === undefined ? item.suggestedDecision : patch.suggestedDecision;
        const next: ReviewItem = {
          ...item,
          summary: patch.summary ?? item.summary,
          shortName: patch.shortName ?? item.shortName,
          problem: patch.problem ?? item.problem,
          impact: patch.impact ?? item.impact,
          solution: patch.solution ?? item.solution,
          skipReason: patch.skipReason ?? item.skipReason,
          excerpt: patch.excerpt === undefined ? item.excerpt : patch.excerpt,
          recommendation:
            patch.recommendation === undefined ? item.recommendation : patch.recommendation,
          alreadyFixedIn:
            patch.alreadyFixedIn === undefined ? item.alreadyFixedIn : patch.alreadyFixedIn,
          conclusion: patch.conclusion === undefined ? item.conclusion : patch.conclusion,
          ...(patch.writeup === undefined
            ? {}
            : {
                writeup: patch.writeup,
                writeupStyle: patch.writeup === null ? null : yield* selectedStyle,
              }),
          suggestedDecision,
          // A new suggestion is something the user has not seen yet.
          viewed: suggestedDecision === item.suggestedDecision ? item.viewed : false,
          ...(patch.draftReply === undefined ? {} : nextDraft(item, patch.draftReply, "agent")),
          updatedAt: yield* now,
        };
        yield* repo.upsertItem(session.id, next);
        return next;
      }),
    ).pipe(Effect.mapError(keepReviewErrors(input.sessionId)));

  const decide: ReviewSessionService["Service"]["decide"] = Effect.fn(
    "ReviewSessionService.decide",
  )(
    function* (input) {
      if (input.authority._tag === "chat") {
        const message = yield* latestUserMessageText(input.authority.threadId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        );
        const sideChat = yield* repo.findSideChatItem(input.authority.threadId);
        const refusal = checkDecisionQuote({
          latestUserMessage: message,
          quote: input.authority.quote,
          number: input.number,
          chatPoint:
            Option.isSome(sideChat) && sideChat.value.sessionId === input.sessionId
              ? sideChat.value.number
              : null,
        });
        if (refusal !== null) {
          return yield* fail(decisionQuoteRefusalMessage(refusal, input.number), input.sessionId);
        }
      }
      return yield* write(
        input.sessionId,
        Effect.gen(function* () {
          const { session, item } = yield* loadEditable(input, { allowStale: true });
          const postAs = input.postAs ?? item.postAs ?? null;
          const changed = input.decision !== item.decision || postAs !== (item.postAs ?? null);
          const next: ReviewItem = {
            ...item,
            decision: input.decision,
            postAs,
            decidedBy: input.decision === "needs-call" ? null : input.authority._tag,
            reason: input.reason ?? (changed ? null : item.reason),
            applyState: changed ? "pending" : item.applyState,
            viewed: changed ? false : item.viewed,
            // A decision on a point from an earlier commit is its recheck.
            stale: item.stale && input.decision === "needs-call",
            updatedAt: yield* now,
          };
          yield* repo.upsertItem(session.id, next);
          return next;
        }),
      );
    },
    (effect, input) => effect.pipe(Effect.mapError(keepReviewErrors(input.sessionId))),
  );

  const setViewed: ReviewSessionService["Service"]["setViewed"] = (input) =>
    write(
      input.sessionId,
      Effect.gen(function* () {
        const { session, item } = yield* loadEditable(input, { allowStale: true });
        const at = yield* now;
        let next: ReviewItem = { ...item, viewed: input.viewed, updatedAt: at };
        if (input.viewed && item.decision === "needs-call") {
          if (item.suggestedDecision === null) {
            return yield* fail(`Pick Fix or Decline for #${item.number} first.`, session.id);
          }
          next = {
            ...next,
            decision: item.suggestedDecision,
            decidedBy: "panel",
            applyState: "pending",
          };
        }
        // Viewing a point from an earlier commit and keeping its call is its recheck.
        if (input.viewed && next.decision !== "needs-call") {
          next = { ...next, stale: false };
        }
        yield* repo.upsertItem(session.id, next);
        return next;
      }),
    ).pipe(Effect.mapError(keepReviewErrors(input.sessionId)));

  const editReply: ReviewSessionService["Service"]["editReply"] = (input) =>
    write(
      input.sessionId,
      Effect.gen(function* () {
        const { session, item } = yield* loadEditable(input);
        const next: ReviewItem = {
          ...item,
          ...nextDraft(item, input.draftReply, "panel"),
          updatedAt: yield* now,
        };
        yield* repo.upsertItem(session.id, next);
        return next;
      }),
    ).pipe(Effect.mapError(keepReviewErrors(input.sessionId)));

  const recordApply: ReviewSessionService["Service"]["recordApply"] = (input) =>
    write(
      input.sessionId,
      Effect.gen(function* () {
        const session = yield* loadSession(input.sessionId);
        yield* requireLive(session);
        const round = yield* loadRound(session);
        if (round.state === "applied") {
          return yield* fail(`Round ${round.round} is already applied.`, session.id);
        }
        const item = yield* loadItem(session.id, input.number);
        yield* requireCurrent(session, item);
        const at = yield* now;
        if (round.state === "collecting") {
          yield* applyGate(session, yield* repo.listItems(session.id));
          yield* repo.upsertRound(session.id, { ...round, state: "applying", updatedAt: at });
          // An apply a chat starts itself ends with that chat's run.
          if ((session.pendingRequest ?? null) === null && input.threadId !== undefined)
            yield* repo.setPendingRequest(session.id, {
              tag: "apply",
              threadId: input.threadId,
              messageId: CHAT_RUN,
              requestedAt: at,
            });
        }
        const next: ReviewItem = {
          ...item,
          applyState: input.applyState,
          githubThreadIds: union(item.githubThreadIds, input.githubThreadIds ?? []),
          conclusion: input.conclusion ?? item.conclusion,
          ...(input.draftReply === undefined ? {} : nextDraft(item, input.draftReply, "agent")),
          updatedAt: at,
        };
        yield* repo.upsertItem(session.id, next);
        return next;
      }),
    ).pipe(Effect.mapError(keepReviewErrors(input.sessionId)));

  /**
   * A review cannot finish over a review of its round that is in but not triaged, or still
   * running: nothing could triage it once the review is done. A local run whose chat is gone
   * never hands in findings, so it does not hold the review.
   */
  const requireReviewsSettled = Effect.fn("ReviewSessionService.requireReviewsSettled")(function* (
    session: ReviewSession,
  ) {
    const untriaged: Array<string> = [];
    const running: Array<string> = [];
    const items = yield* repo.listItems(session.id);
    for (const source of yield* repo.listSources(session.id)) {
      if (source.round !== session.round) continue;
      if (sourceNeedsTriage(source, items)) untriaged.push(reviewSourceName(source));
      if (source.state !== "requested" && source.state !== "reviewing") continue;
      if (source.kind === "local") {
        if (source.threadId === null || (yield* liveThread(source.threadId)) === null) continue;
      }
      running.push(reviewSourceName(source));
    }
    const clauses = [
      ...(untriaged.length === 0
        ? []
        : [`${namesOf(untriaged)} ${untriaged.length === 1 ? "is" : "are"} done but not triaged`]),
      ...(running.length === 0
        ? []
        : [`${namesOf(running)} ${running.length === 1 ? "is" : "are"} still reviewing`]),
    ];
    if (clauses.length === 0) return;
    return yield* fail(
      `The review cannot finish yet: ${clauses.join("; ")}. Triage what is in and wait for what is running (or withdraw that review request on GitHub), then finish.`,
      session.id,
    );
  });

  /** Opens the round after `session.round` on `headSha`; the current round is already closed. */
  const openNextRound = Effect.fn("ReviewSessionService.openNextRound")(function* (
    session: ReviewSession,
    headSha: string,
    at: string,
  ) {
    const updated: ReviewSession = {
      ...session,
      round: session.round + 1,
      headSha,
      updatedAt: at,
    };
    yield* repo.updateSession(updated);
    yield* repo.upsertRound(session.id, {
      round: updated.round,
      headSha,
      state: "collecting",
      appliedSha: null,
      createdAt: at,
      updatedAt: at,
    });
    // Points stay stale until a new round's import raises them again.
    yield* repo.markItemsStale(session.id);
    // A review that finished but was never triaged goes to the next round's triage. Your own
    // submitted review stays with the round it answered; an unsubmitted pending one is the
    // review the new round builds on (GitHub keeps one per person).
    for (const source of yield* repo.listSources(session.id)) {
      if (source.round !== session.round) continue;
      const yours = isViewerSource(source, session.viewerLogin);
      if (
        (source.state === "done" && !source.triaged && !yours) ||
        (source.state === "pending" && yours)
      ) {
        yield* repo.moveSourceToRound(session.id, source.id, updated.round);
      }
    }
    return updated;
  });

  /**
   * Someone else's pull request moves in two steps. Posting the pending review closes the round
   * and the review stays on it while you submit on GitHub. Re-review opens the next round once
   * you submitted and were asked again (or the head moved). Finishing needs no settled reviews:
   * the others' reviews are context, not yours to triage.
   */
  const advanceAsReviewer = Effect.fn("ReviewSessionService.advanceAsReviewer")(function* (
    session: ReviewSession,
    round: ReviewRound,
    items: ReadonlyArray<ReviewItem>,
    input: { readonly headSha: string; readonly finish: boolean },
  ) {
    const at = yield* now;
    if (input.finish) {
      if (round.state !== "applied") {
        yield* repo.upsertRound(session.id, {
          ...round,
          state: "applied",
          appliedSha: session.headSha ?? (input.headSha === "" ? null : input.headSha),
          updatedAt: at,
        });
      }
      const done: ReviewSession = { ...session, phase: "done", updatedAt: at };
      yield* repo.updateSession(done);
      return done;
    }
    if (round.state === "applied") {
      const sources = yield* repo.listSources(session.id);
      if (reReviewReason(session, sources) === null) {
        return yield* fail(
          sources.some(
            (source) =>
              source.round === session.round &&
              source.state === "pending" &&
              source.author?.toLowerCase() === session.viewerLogin?.toLowerCase(),
          )
            ? "Submit your pending review on GitHub first. Re-review starts after you have."
            : "Nothing to re-review yet: wait until the author asks for your review again or pushes new commits.",
          session.id,
        );
      }
      const head = session.headSha ?? (input.headSha === "" ? null : input.headSha);
      if (head === null) {
        return yield* fail(
          "The pull request's head is not known yet. Try again in a moment.",
          session.id,
        );
      }
      return yield* openNextRound(session, head, at);
    }
    if (round.state === "collecting") {
      const unseen = undecidedPoints(session, items);
      if (unseen.length > 0) {
        return yield* fail(
          `${unseen.join(", ")} ${unseen.length === 1 ? "needs" : "need"} a decision before the round moves on.`,
          session.id,
        );
      }
    }
    const unapplied = reviewerUnapplied(session, items);
    if (unapplied.length > 0) {
      return yield* fail(
        `${unapplied.join(", ")}: not in your pending review yet. Add it, then record it with review_items_record_apply.`,
        session.id,
      );
    }
    yield* repo.upsertRound(session.id, {
      ...round,
      state: "applied",
      appliedSha: input.headSha,
      updatedAt: at,
    });
    const updated: ReviewSession = { ...session, updatedAt: at };
    yield* repo.updateSession(updated);
    return updated;
  });

  const advanceRound: ReviewSessionService["Service"]["advanceRound"] = Effect.fn(
    "ReviewSessionService.advanceRound",
  )(
    function* (input) {
      const next = yield* write(
        input.sessionId,
        Effect.gen(function* () {
          const session = yield* loadSession(input.sessionId);
          yield* requireLive(session);
          const round = yield* loadRound(session);
          const items = yield* repo.listItems(session.id);
          if (isReviewer(session)) return yield* advanceAsReviewer(session, round, items, input);
          if (round.state === "collecting") {
            const unseen = undecidedPoints(session, items);
            if (unseen.length > 0) {
              return yield* fail(
                `${unseen.join(", ")} ${unseen.length === 1 ? "needs" : "need"} a decision before the round moves on.`,
                session.id,
              );
            }
          }
          const live = liveItems(session, items);
          const unapplied = live
            .filter((item) => item.decision === "fix" && isOpen(item.applyState))
            .map((item) => `#${item.number}`);
          if (unapplied.length > 0) {
            return yield* fail(
              `Apply ${unapplied.join(", ")} first: decided fix and not yet pushed.`,
              session.id,
            );
          }
          // Every GitHub thread gets its drafted reply before the round closes; `fixed` is
          // not enough while a drafted reply waits on the thread.
          const unreplied = live
            .filter(
              (item) =>
                item.githubThreadIds.length > 0 &&
                hasText(item.draftReply) &&
                item.applyState !== "replied" &&
                item.applyState !== "resolved",
            )
            .map((item) => `#${item.number}`);
          if (unreplied.length > 0) {
            return yield* fail(
              `${unreplied.join(", ")}: reply not posted yet. Post it, then record it with review_items_record_apply.`,
              session.id,
            );
          }
          if (input.finish) yield* requireReviewsSettled(session);
          const at = yield* now;
          yield* repo.upsertRound(session.id, {
            ...round,
            state: "applied",
            appliedSha: input.headSha,
            updatedAt: at,
          });
          if (input.finish) {
            const done: ReviewSession = {
              ...session,
              phase: "done",
              headSha: input.headSha,
              updatedAt: at,
            };
            yield* repo.updateSession(done);
            return done;
          }
          return yield* openNextRound(session, input.headSha, at);
        }),
      );
      // Files the re-requested Copilot and any review held back while the round applied.
      if (!input.finish) yield* syncQuietly(next.id);
      return yield* snapshotOf(next);
    },
    (effect, input) => effect.pipe(Effect.mapError(keepReviewErrors(input.sessionId))),
  );

  const reviewChatOf = (session: ReviewSession) =>
    liveThread(session.reviewThreadId).pipe(
      Effect.filterOrFail(
        (shell): shell is OrchestrationV2ThreadShell => shell !== null,
        () =>
          fail(
            "The review chat is gone. Ask for the review in another chat of this group (review_session_open) and it continues there.",
            session.id,
          ),
      ),
    );

  /**
   * A new chat in the review's group on the review chat's model and modes. The server sends
   * the seed after recording its review association, so tools are available immediately.
   */
  const launch = Effect.fn("ReviewSessionService.launch")(function* (
    session: ReviewSession,
    reviewChat: OrchestrationV2ThreadShell,
    title: string,
  ) {
    const launched = yield* launches
      .newThread({
        commandId: CommandId.make(`review-chat:${yield* random.uuidV4()}`),
        groupId: session.groupId,
        title,
        modelSelection: reviewChat.modelSelection,
        runtimeMode: reviewChat.runtimeMode,
        interactionMode: reviewChat.interactionMode,
        senderThreadId: session.reviewThreadId,
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError((error) => fail(`Could not start the chat: ${error.message}`, session.id)),
      );
    // The chat carries its pull request, so it shows the PR and routes to its review.
    yield* threads
      .dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make(`review-chat-link:${yield* random.uuidV4()}`),
        threadId: launched.threadId,
        ...session.pullRequest,
        url: session.url,
        source: "manual",
      })
      .pipe(Effect.catch((cause) => Effect.logWarning("review chat PR link failed", { cause })));
    return launched;
  });

  // Record the review association before dispatching the seed: the first turn can call tools.
  const seedChat = Effect.fn("ReviewSessionService.seedChat")(function* (
    session: ReviewSession,
    threadId: ThreadId,
    text: string,
  ) {
    const id = yield* random.uuidV4();
    yield* threads.sendToThread({
      projectId: session.projectId,
      threadId,
      commandId: CommandId.make(`review-seed:${id}`),
      messageId: MessageId.make(`message:review-seed:${id}`),
      text,
      attachments: [],
      mode: "queue",
      senderThreadId: session.reviewThreadId,
      createdBy: "agent",
      creationSource: "server",
    });
  });

  const openSideChat: ReviewSessionService["Service"]["openSideChat"] = (input) =>
    launchLock
      .withPermits(1)(
        Effect.gen(function* () {
          const session = yield* loadSession(input.sessionId);
          yield* requireLive(session);
          const item = yield* loadItem(session.id, input.number);
          if (item.sideThreadId !== null && (yield* liveThread(item.sideThreadId)) !== null) {
            return { threadId: item.sideThreadId };
          }
          const launched = yield* launch(
            session,
            yield* reviewChatOf(session),
            sideChatTitle(item),
          );
          yield* write(
            session.id,
            Effect.gen(function* () {
              yield* repo.setItemSideThread({
                sessionId: session.id,
                number: item.number,
                threadId: launched.threadId,
                updatedAt: yield* now,
              });
            }),
          );
          yield* seedChat(session, launched.threadId, sideChatPrompt(session, item)).pipe(
            Effect.tapError(() =>
              write(
                session.id,
                Effect.gen(function* () {
                  yield* repo.setItemSideThread({
                    sessionId: session.id,
                    number: item.number,
                    threadId: null,
                    updatedAt: yield* now,
                  });
                }),
              ),
            ),
          );
          return { threadId: launched.threadId };
        }),
      )
      .pipe(Effect.mapError(keepReviewErrors(input.sessionId)));

  /**
   * A local review runs in its group's checkout, so that checkout must hold the pull request's
   * head; otherwise it would review whatever branch happens to be there.
   */
  const requireHeadCheckout = Effect.fn("ReviewSessionService.requireHeadCheckout")(function* (
    session: ReviewSession,
    reviewChat: OrchestrationV2ThreadShell,
  ) {
    const read = (worktreePath: string | null) =>
      readCheckout(session, worktreePath).pipe(
        Effect.mapError(() =>
          fail(
            `Could not read ${session.url} to find its branch, so the local review did not start. Try again.`,
            session.id,
          ),
        ),
      );
    let checkout = yield* read(reviewChat.worktreePath);
    if (checkout.behind) {
      // A push since the Review chat's worktree was prepared: prepare it again, which moves it
      // to the new head in place. Not for other states: preparing could pick another folder.
      const prepared = yield* refreshCheckout(session, reviewChat.id);
      checkout = yield* read(prepared ?? reviewChat.worktreePath);
    }
    if (checkout.onHead) return;
    if (checkout.behind) {
      return yield* fail(
        `This review's checkout${checkout.cwd === null ? "" : ` (${checkout.cwd})`} is on ${checkout.branch}, but it does not have the pull request's latest commit. Nothing was started. Pull ${checkout.headBranch} there, then try again.`,
        session.id,
      );
    }
    return yield* fail(
      `The local review must run on the pull request's branch ${checkout.headBranch}, but this review's checkout${checkout.cwd === null ? "" : ` (${checkout.cwd})`} is on ${checkout.branch ?? "no branch"}. Nothing was started. Run the review from the pull request's own Review chat, or check ${checkout.headBranch} out in a worktree and move this chat there, then try again.`,
      session.id,
    );
  });

  const runLocalReview: ReviewSessionService["Service"]["runLocalReview"] = (input) =>
    launchLock
      .withPermits(1)(
        Effect.gen(function* () {
          const session = yield* loadSession(input.sessionId);
          yield* requireLive(session);
          yield* requireCollecting(session, yield* loadRound(session));
          const running = (yield* repo.listSources(session.id)).filter(
            (source) =>
              source.kind === "local" &&
              source.round === session.round &&
              source.state === "reviewing",
          );
          const abandoned: Array<string> = [];
          for (const source of running) {
            if (source.threadId !== null && (yield* liveThread(source.threadId)) !== null) {
              return { threadId: source.threadId };
            }
            abandoned.push(source.id);
          }
          const reviewChat = yield* reviewChatOf(session);
          yield* requireHeadCheckout(session, reviewChat);
          const instance = yield* providers.getInstance(reviewChat.modelSelection.instanceId);
          const { template, rules } = yield* settings.getSettings.pipe(
            Effect.map((current) => ({
              template: current.localReviewPrompt,
              rules: resolveProjectSettings(current, session.projectId).settings.reviewInstructions,
            })),
            Effect.catch((cause) =>
              Effect.logWarning("local review settings unavailable", { cause }).pipe(
                Effect.as({ template: "", rules: "" }),
              ),
            ),
          );
          const launched = yield* launch(
            session,
            reviewChat,
            `Your review · round ${session.round}`,
          );
          const sourceId = `local:${yield* random.uuidV4()}`;
          yield* write(
            session.id,
            Effect.gen(function* () {
              // A run whose chat was deleted can never hand in findings; it must not
              // show as still reviewing next to the new one.
              for (const id of abandoned) yield* repo.deleteSource(session.id, id);
              yield* repo.upsertSource(
                session.id,
                {
                  id: sourceId,
                  round: session.round,
                  kind: "local",
                  state: "reviewing",
                  author: null,
                  isBot: false,
                  commitSha: null,
                  commentCount: 0,
                  triaged: false,
                  threadId: launched.threadId,
                  ranOn: {
                    instanceId: reviewChat.modelSelection.instanceId,
                    model: reviewChat.modelSelection.model,
                  },
                  url: null,
                  updatedAt: yield* now,
                },
                [],
              );
            }),
          );
          yield* seedChat(
            session,
            launched.threadId,
            localReviewPrompt({
              session,
              driverKind: instance?.driverKind ?? null,
              template,
              rules,
            }),
          ).pipe(Effect.tapError(() => write(session.id, repo.deleteSource(session.id, sourceId))));
          return { threadId: launched.threadId };
        }),
      )
      .pipe(Effect.mapError(keepReviewErrors(input.sessionId)));

  /** A local run for findings a chat hands in without one, on that chat's model. */
  const newLocalRun = Effect.fn("ReviewSessionService.newLocalRun")(function* (
    session: ReviewSession,
    threadId: ThreadId,
  ) {
    const chat = yield* liveThread(threadId);
    return {
      id: `local:${yield* random.uuidV4()}`,
      round: session.round,
      kind: "local",
      state: "reviewing",
      author: null,
      isBot: false,
      commitSha: null,
      commentCount: 0,
      triaged: false,
      threadId,
      ranOn:
        chat === null
          ? null
          : { instanceId: chat.modelSelection.instanceId, model: chat.modelSelection.model },
      url: null,
      updatedAt: yield* now,
    } satisfies ReviewSource;
  });

  const submitLocalFindings: ReviewSessionService["Service"]["submitLocalFindings"] = (input) =>
    write(
      input.sessionId,
      Effect.gen(function* () {
        const session = yield* loadSession(input.sessionId);
        yield* requireLive(session);
        const sources = yield* repo.listSources(session.id);
        // A chat with no run of its own hands in as a new run; another chat's running review
        // stays its own, independent.
        const source: ReviewSource | undefined =
          input.sourceId !== null
            ? sources.find(
                (candidate) => candidate.id === input.sourceId && candidate.kind === "local",
              )
            : yield* newLocalRun(session, input.threadId);
        if (source === undefined) {
          return yield* fail("This chat is not running a review of this pull request.", session.id);
        }
        if (source.state === "done") {
          return yield* fail(
            "These findings are already in. Start a new run from the Review tab for another look.",
            session.id,
          );
        }
        const comments = input.findings.map((finding): ReviewSourceComment => ({
          key: `local:${finding.path ?? ""}:${finding.slug}`,
          threadId: null,
          path: finding.path,
          line: finding.line,
          body: `${finding.title}\n\n${finding.body}`,
          url: null,
          diffHunk: null,
        }));
        // A run can outlast its round. Its findings go to the current round's triage;
        // `commitSha` says which code they were about.
        const done: ReviewSource = {
          ...source,
          round: session.round,
          state: "done",
          commitSha: input.headSha,
          commentCount: comments.length,
          updatedAt: yield* now,
        };
        yield* repo.upsertSource(session.id, done, comments);
        if (source.round !== session.round) {
          yield* repo.moveSourceToRound(session.id, source.id, session.round);
        }
        return done;
      }),
    ).pipe(Effect.mapError(keepReviewErrors(input.sessionId)));

  const moveToChat: ReviewSessionService["Service"]["moveToChat"] = Effect.fn(
    "ReviewSessionService.moveToChat",
  )(
    function* (input) {
      const moved = yield* writeLock.withPermits(1)(
        sql.withTransaction(
          Effect.gen(function* () {
            const session = yield* loadSession(input.sessionId);
            yield* requireLive(session);
            if (session.reviewThreadId === input.threadId && session.groupId === input.groupId)
              return false;
            // Never off a chat mid-turn: its review calls would then fail.
            const current = yield* liveThread(session.reviewThreadId);
            if (current !== null && current.id !== input.threadId && current.activeRunId !== null) {
              return yield* fail(
                `This pull request's review is running in "${current.title}". Move it once that chat finishes its turn.`,
                session.id,
              );
            }
            yield* repo.setSessionReviewThread({
              sessionId: session.id,
              reviewThreadId: input.threadId,
              groupId: input.groupId,
              updatedAt: yield* now,
            });
            return true;
          }),
        ),
      );
      if (moved) yield* changes.publish(input.sessionId);
    },
    (effect, input) => effect.pipe(Effect.mapError(keepReviewErrors(input.sessionId))),
  );

  /** An apply that stopped before finishing: the round collects again and nothing is mid-fix. */
  const releaseApply = Effect.fn("ReviewSessionService.releaseApply")(function* (
    session: ReviewSession,
    round: ReviewRound,
  ) {
    const at = yield* now;
    for (const item of yield* repo.listItems(session.id)) {
      if (item.applyState === "working")
        yield* repo.upsertItem(session.id, { ...item, applyState: "pending", updatedAt: at });
    }
    yield* repo.upsertRound(session.id, { ...round, state: "collecting", updatedAt: at });
  });

  /**
   * Whether the chat has finished a request: nothing is running or queued in it, and the request's
   * message got a run (so a run that ended before the request was sent never counts). A steered,
   * restarted or removed request leaves its run behind too.
   */
  const requestFinished = Effect.fn("ReviewSessionService.requestFinished")(function* (
    pending: ReviewPendingRequest,
  ) {
    const records = yield* threads
      .getThreadRecords(pending.threadId, ["runs"])
      .pipe(Effect.orElseSucceed(() => null));
    // A chat whose records are gone cannot finish it.
    if (records === null) return true;
    const idle = records.runs.every((run) => ENDED_RUN.has(run.status));
    const ran =
      pending.messageId === CHAT_RUN ||
      records.runs.some((run) => run.userMessageId === pending.messageId);
    return idle && ran;
  });

  /** Clears a finished request; an apply that stopped before finishing collects again. */
  const settleSession = Effect.fn("ReviewSessionService.settleSession")(function* (
    sessionId: ReviewSessionId,
  ) {
    const session = yield* loadSession(sessionId);
    const pending = session.pendingRequest ?? null;
    if (pending === null) return;
    const chat = yield* liveThread(pending.threadId);
    if (chat !== null && !(yield* requestFinished(pending))) return;
    yield* repo.setPendingRequest(session.id, null);
    const round = yield* loadRound(session);
    if (pending.tag === "apply" && round.state === "applying") yield* releaseApply(session, round);
  });

  const settleRun: ReviewSessionService["Service"]["settleRun"] = Effect.fn(
    "ReviewSessionService.settleRun",
  )(function* (input) {
    for (const live of yield* repo.listLiveSessions()) {
      if (live.pendingRequest?.threadId === input.threadId)
        yield* write(live.id, settleSession(live.id));
    }
  }, Effect.mapError(keepReviewErrors()));

  const reconcileRequests: ReviewSessionService["Service"]["reconcileRequests"] = Effect.fn(
    "ReviewSessionService.reconcileRequests",
  )(function* () {
    for (const live of yield* repo.listLiveSessions()) {
      yield* write(
        live.id,
        Effect.gen(function* () {
          yield* settleSession(live.id);
          // An apply from before requests were recorded: free it once its chat is idle.
          const session = yield* loadSession(live.id);
          if ((session.pendingRequest ?? null) !== null) return;
          const round = yield* loadRound(session);
          if (round.state !== "applying") return;
          const chat = yield* liveThread(session.reviewThreadId);
          if (chat === null || chat.activeRunId === null) yield* releaseApply(session, round);
        }),
      );
    }
  }, Effect.mapError(keepReviewErrors()));

  const requestTurn: ReviewSessionService["Service"]["requestTurn"] = Effect.fn(
    "ReviewSessionService.requestTurn",
  )(
    function* (input) {
      const request = input.request;
      if (request._tag === "finish") {
        const current = yield* loadSession(input.sessionId);
        if (!isReviewer(current)) {
          return yield* fail(
            "Finish is for reviewing someone else's pull request; your own finishes when a round finds nothing new.",
            current.id,
          );
        }
        yield* advanceRound({
          sessionId: current.id,
          headSha: current.headSha ?? "",
          finish: true,
        });
        return;
      }
      const session = yield* loadSession(input.sessionId);
      yield* requireLive(session);
      if (request._tag === "re-review") {
        if (!isReviewer(session)) {
          return yield* fail("Re-review is for reviewing someone else's pull request.", session.id);
        }
        // Only a posted round moves on; closing one is the apply's job, not Re-review's.
        if ((yield* loadRound(session)).state !== "applied") {
          return yield* fail(
            "Finish this round first: post your pending review, then submit it on GitHub.",
            session.id,
          );
        }
      } else {
        yield* requireCollecting(session, yield* loadRound(session));
      }
      // The action runs in the chat beside the panel when that is one of this review's ordinary
      // chats; from a review-only chat, a point chat, or another group it goes to the review chat.
      let targetThreadId = session.reviewThreadId;
      const beside =
        request._tag === "rewrite-reply" ||
        request._tag === "restyle" ||
        input.targetThreadId === undefined
          ? null
          : yield* liveThread(input.targetThreadId);
      const access =
        beside === null ||
        beside.projectId !== session.projectId ||
        beside.groupId !== session.groupId
          ? null
          : yield* resolveForThread({
              threadId: beside.id,
              groupId: beside.groupId,
              sessionId: session.id,
            }).pipe(Effect.orElseSucceed(() => null));
      if (beside !== null && access?.role === "review") targetThreadId = beside.id;
      else yield* reviewChatOf(session);
      let item: ReviewItem | null = null;
      let untriaged: ReadonlyArray<ReviewSource> = [];
      if (request._tag === "triage") {
        // A push or merge can make already-triaged findings stale without producing a new review.
        // Offer their original sources again, retaining decisions and reply drafts. Points still
        // open from an earlier round come along; their sources stay in the round they reviewed,
        // so a GitHub review never answers a later round's request.
        untriaged = yield* write(
          session.id,
          Effect.gen(function* () {
            const current = yield* loadSession(session.id);
            yield* requireCollecting(current, yield* loadRound(current));
            const items = yield* repo.listItems(session.id);
            const staleSourceIds = new Set(
              items
                .filter(
                  (point) =>
                    point.lastSeenRound <= current.round && point.stale && isOpenReviewPoint(point),
                )
                .flatMap((point) => point.sourceIds),
            );
            const ready = (yield* repo.listSources(session.id)).filter(
              (source) =>
                source.state === "done" &&
                !source.failed &&
                (staleSourceIds.has(source.id) ||
                  (source.round === current.round && sourceNeedsTriage(source, items))),
            );
            const retriage = ready.filter((source) => source.triaged).map((source) => source.id);
            if (retriage.length > 0) yield* repo.resetSourcesTriage(session.id, retriage);
            return ready.map((source) => ({ ...source, triaged: false }));
          }),
        );
        if (untriaged.length === 0) {
          return yield* fail("No finished review is waiting for triage in this round.", session.id);
        }
      }
      if (request._tag === "rewrite-reply") {
        item = yield* loadItem(session.id, request.number);
        yield* requireCurrent(session, item);
      }
      let style: ReviewWritingStyle | null = null;
      if (request._tag === "restyle") {
        const styles = yield* settings.getSettings.pipe(
          Effect.map((current) => current.reviewWritingStyle),
          Effect.mapError(
            (cause) =>
              new ReviewSessionError({
                message: "Your writing styles could not be read.",
                sessionId: session.id,
                cause,
              }),
          ),
        );
        style = reviewWritingStyles(styles).find((entry) => entry.id === request.style) ?? null;
        if (style === null) {
          return yield* fail(`There is no writing style named "${request.style}".`, session.id);
        }
      }
      const id = yield* random.uuidV4();
      const pending: ReviewPendingRequest = {
        tag: request._tag,
        threadId: targetThreadId,
        messageId: `message:review-request:${id}`,
        requestedAt: yield* now,
      };
      if (request._tag === "apply") {
        // The panel shows "Waiting" on every point from the moment the user confirms.
        // Checked again under the lock: a point may have changed since the reads above.
        yield* write(
          session.id,
          Effect.gen(function* () {
            const current = yield* loadSession(session.id);
            yield* requireLive(current);
            const round = yield* loadRound(current);
            yield* requireCollecting(current, round);
            const items = yield* repo.listItems(current.id);
            // Confirming the panel's Apply approves its displayed recommendations. Reading
            // progress is independent, and an explicit user decision always wins.
            const approved = items.map((item) =>
              item.lastSeenRound === current.round &&
              isActiveReviewItem(item) &&
              item.decision === "needs-call" &&
              item.suggestedDecision !== null
                ? { ...item, decision: item.suggestedDecision, decidedBy: "panel" as const }
                : item,
            );
            yield* applyGate(current, approved);
            const at = yield* now;
            for (let index = 0; index < items.length; index++) {
              const item = approved[index]!;
              if (item !== items[index]) {
                yield* repo.upsertItem(current.id, {
                  ...item,
                  applyState: "pending",
                  updatedAt: at,
                });
              }
            }
            yield* repo.upsertRound(current.id, {
              ...round,
              state: "applying",
              updatedAt: yield* now,
            });
            // In the same write, so an unrelated run ending now never reads this as stalled.
            yield* repo.setPendingRequest(current.id, pending);
          }),
        );
      }
      // Re-review opens the next round before the agent starts on it, so the panel shows the
      // new round at once and a refusal reaches the user without a turn.
      const turnSession =
        request._tag === "re-review"
          ? (yield* advanceRound({
              sessionId: session.id,
              headSha: session.headSha ?? "",
              finish: false,
            })).session
          : session;
      // After Re-review opened its round, so a refusal leaves nothing pending.
      if (request._tag !== "apply")
        yield* write(session.id, repo.setPendingRequest(session.id, pending));
      // The agent never got the request: nothing is pending, and an apply goes back to collecting.
      const moveBack = write(
        session.id,
        Effect.gen(function* () {
          yield* repo.setPendingRequest(session.id, null);
          const current = yield* loadSession(session.id);
          const round = yield* loadRound(current);
          if (current.round === session.round && round.state === "applying") {
            yield* releaseApply(current, round);
          }
        }),
      );
      yield* threads
        .sendToThread({
          projectId: session.projectId,
          commandId: CommandId.make(`review-request:${id}`),
          threadId: targetThreadId,
          messageId: MessageId.make(pending.messageId),
          text: reviewRequestText({
            session: turnSession,
            request,
            item,
            sources: untriaged,
            style,
          }),
          attachments: [],
          mode: "queue",
          // Sent as the system so the quote guard never reads it as the user's words.
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ReviewSessionError({
                message: "The review chat could not be reached.",
                sessionId: session.id,
                cause,
              }),
          ),
          Effect.tapError(() => moveBack),
        );
    },
    (effect, input) => effect.pipe(Effect.mapError(keepReviewErrors(input.sessionId))),
  );

  return ReviewSessionService.of({
    discoverLinked,
    open,
    read,
    subscribe,
    readSourceComments,
    resolveForThread,
    findSessionForPullRequest,
    listLive,
    isAssignedChat,
    hasLiveReviewChat,
    reviewsOtherPullRequest,
    settleRun,
    reconcileRequests,
    agentView,
    importItems,
    annotate,
    decide,
    setViewed,
    editReply,
    recordApply,
    advanceRound,
    openSideChat,
    runLocalReview,
    submitLocalFindings,
    moveToChat,
    requestTurn,
  });
});

export const layer = Layer.effect(ReviewSessionService, make);

/** Discover links after restart and as chats acquire PRs, without starting provider turns. */
export const layerStart = Layer.effectDiscard(
  Effect.gen(function* () {
    const reviews = yield* ReviewSessionService;
    const engine = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(
      reviews.reconcileRequests().pipe(
        Effect.catchCause((cause) => Effect.logWarning("review request reconcile failed", cause)),
        Effect.andThen(
          Stream.runForEach(engine.streamDomainEvents, (event) =>
            event.type === "run.updated" && ENDED_RUN.has(event.payload.status)
              ? reviews
                  .settleRun({ threadId: event.threadId })
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("settling a review request failed", cause),
                    ),
                  )
              : Effect.void,
          ),
        ),
        Effect.catchCause((cause) => Effect.logWarning("review run event stream failed", cause)),
      ),
    );
    yield* forkParked(
      reviews.discoverLinked().pipe(
        Effect.catchCause((cause) => Effect.logWarning("review discovery sweep failed", cause)),
        Effect.repeat(Schedule.spaced("30 seconds")),
        Effect.asVoid,
      ),
    );
  }),
);
