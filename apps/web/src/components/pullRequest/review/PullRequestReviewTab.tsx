import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  effectiveDecision,
  liveRoundItems,
  nextUnviewedNumber,
  pointKindFor,
  reviewApplySummary,
  reviewerApplyLines,
  reviewHistoryRounds,
  reviewWorkspaceRounds,
  reviewProgress,
  suggestedReviewVerdict,
} from "@t3tools/client-runtime/state/review-sessions";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  PullRequestCheck,
  PullRequestRef,
  PullRequestReviewDecision,
} from "@t3tools/contracts/pullRequest";
import {
  isReviewOverview,
  latestViewerReview,
  reReviewReason,
  reviewRole,
  isViewerSource,
  type ReviewDecision,
  type ReviewItem,
  type ReviewPendingChoice,
  type ReviewPostAs,
  type ReviewSessionSnapshot,
} from "@t3tools/contracts/reviewSession";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useThreadProjection } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { reviewSessionEnvironment } from "~/state/reviewSessions";
import { EMPTY_SERVER_PROVIDERS, environmentServerConfigsAtom } from "~/state/server";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
import {
  reviewApplyLines,
  reviewPointMentionCounts,
  reviewRoundViews,
} from "./pullRequestReview.logic";
import { ReviewApplyDialog } from "./ReviewApplyDialog";
import { ReviewPointMenu, ReviewSideChatBanner, useOpenReviewSideChat } from "./ReviewPointMenu";
import { useReviewPointFocusStore } from "./reviewPointFocusStore";
import { ReviewPointRow } from "./ReviewPointRow";
import { ReviewProgressCard } from "./ReviewProgressCard";
import { ReviewCommitHistory, ReviewRoundCard } from "./ReviewRoundCard";
import { useReviewCommand } from "./useReviewCommand";

const NO_MENTIONS: ReadonlyMap<number, number> = new Map();
const NO_ITEMS: ReadonlyArray<ReviewItem> = [];
const NO_LINES: ReadonlyArray<string> = [];

/** What the pull request page knows about it beyond the review: CI, approval, current head. */
export interface PullRequestReviewStatus {
  readonly checks?: ReadonlyArray<PullRequestCheck> | undefined;
  readonly reviewDecision?: PullRequestReviewDecision | null | undefined;
  readonly headSha?: string | null | undefined;
  /** The pull request lets you request reviewers, for Re-request. */
  readonly requestReviewers?: boolean | undefined;
  /** False once the pull request is merged or closed: a finished review stays finished. */
  readonly open?: boolean | undefined;
}

/**
 * The pull request's one review, whichever chat or group it lives in. Beside a chat, that chat
 * starts one when there is none; on its own, the tab shows GitHub's history until one starts.
 */
export function PullRequestReviewTab({
  environmentId,
  threadRef,
  reference,
  fallback,
  status,
  onSubmitReview,
}: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef | null;
  reference: PullRequestRef;
  fallback: ReactNode;
  status?: PullRequestReviewStatus | undefined;
  /** Opens the review composer, which lists the pending comments and submits the verdict. */
  onSubmitReview?: (() => void) | null | undefined;
}) {
  const query = useEnvironmentQuery(
    reviewSessionEnvironment.session({
      environmentId,
      input: {
        ...(threadRef === null ? {} : { threadId: threadRef.threadId }),
        repository: reference.repository,
        number: reference.number,
      },
    }),
  );
  const snapshot = query.data?.snapshot ?? null;
  if (snapshot === null) return fallback;
  const beside = threadRef ?? scopeThreadRef(environmentId, snapshot.session.reviewThreadId);
  return (
    <GroupPullRequestReview
      key={`${snapshot.session.id}:${scopedThreadKey(beside)}`}
      environmentId={environmentId}
      threadRef={beside}
      reference={reference}
      snapshot={snapshot}
      status={status}
      onSubmitReview={onSubmitReview ?? null}
    />
  );
}

/**
 * The Review tab: where the pull request stands, then the round being worked and its history.
 * The server owns every decision and viewed mark; this only renders and sends the user's acts.
 */
function GroupPullRequestReview({
  environmentId,
  threadRef,
  reference,
  snapshot,
  status,
  onSubmitReview,
}: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  reference: PullRequestRef;
  snapshot: ReviewSessionSnapshot;
  status?: PullRequestReviewStatus | undefined;
  onSubmitReview: (() => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const sessionId = snapshot.session.id;
  // The open point belongs to the chat beside the panel, whichever chat in the group it is: the
  // composer chip and message tags read it under that chat's key.
  const reviewThreadKey: string | null = scopedThreadKey(threadRef);
  const providers = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(environmentId)?.providers ?? EMPTY_SERVER_PROVIDERS,
  );
  const canView = useAtomValue(reviewSessionEnvironment.setViewed.permissionAtom(environmentId));
  const canDecide = useAtomValue(reviewSessionEnvironment.decide.permissionAtom(environmentId));
  const setViewed = useReviewCommand(
    reviewSessionEnvironment.setViewed,
    gt`Could not change the viewed mark`,
  );
  const decide = useReviewCommand(reviewSessionEnvironment.decide, gt`Could not save the decision`);
  const canRequest = useAtomValue(reviewSessionEnvironment.request.permissionAtom(environmentId));
  const request = useReviewCommand(reviewSessionEnvironment.request, gt`Could not apply`);
  const prepare = useReviewCommand(
    reviewSessionEnvironment.request,
    gt`Could not prepare your pending review`,
  );
  const continueReview = useReviewCommand(
    reviewSessionEnvironment.request,
    gt`Could not continue the review`,
  );
  const sideChat = useOpenReviewSideChat(environmentId);
  const [confirmingApply, setConfirmingApply] = useState(false);
  // The round an Apply was sent for. The request only moves the round to applying and queues the
  // agent's turn, so Apply stays busy until the subscription shows the round has left
  // collecting, or the server refuses.
  const [applySent, setApplySent] = useState<string | null>(null);
  const applyInFlightRef = useRef<string | null>(null);
  const openLink = useOpenLink(threadRef);
  const openNumber = useReviewPointFocusStore((state) =>
    reviewThreadKey === null ? null : (state.focus[reviewThreadKey]?.number ?? null),
  );
  // Message counts come from the history of the chat beside the panel.
  const projection = useThreadProjection(threadRef);
  const messages = projection?.projection.messages ?? null;
  const mentions = messages === null ? NO_MENTIONS : reviewPointMentionCounts(messages);
  // The current round's points, read by the row callbacks when they run so every row keeps the
  // same callbacks across subscription updates.
  const liveItems =
    snapshot.session.phase === "done" ? NO_ITEMS : liveRoundItems(snapshot, snapshot.session.round);
  // Points the panel lists, open from an earlier commit included; they open like any other.
  const listedItems =
    snapshot.session.phase === "done"
      ? NO_ITEMS
      : snapshot.items.filter(
          (item) =>
            item.lastSeenRound <= snapshot.session.round &&
            item.githubState !== "resolved" &&
            !isReviewOverview(item),
        );

  const session = snapshot.session;
  const applyKey: string | null = `${session.id}:${session.round}`;
  const currentRoundState =
    snapshot.rounds.find((round) => round.round === session.round)?.state ?? null;
  if (applySent !== null && (applySent !== applyKey || currentRoundState !== "collecting")) {
    setApplySent(null);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this chat's pull request in the focus store, outside React, so its message tags can open points here
  useEffect(() => {
    if (reviewThreadKey === null) return;
    useReviewPointFocusStore.getState().registerReviewChat(reviewThreadKey, {
      environmentId,
      projectId: reference.projectId,
      host: session.pullRequest.host,
      repository: session.pullRequest.repository,
      number: session.pullRequest.number,
      url: session.url,
    });
  }, [environmentId, reference.projectId, reviewThreadKey, session]);
  // A point is open only while this tab shows it: one that left the current round (applied,
  // moved on, gone stale) closes, and closing the panel takes the chip away too.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the focus store, which the composer chip outside this tab reads, in step with the points the subscription lists
  useEffect(() => {
    if (reviewThreadKey === null || openNumber === null) return;
    if (!listedItems.some((item) => item.number === openNumber)) {
      useReviewPointFocusStore.getState().closePoint(reviewThreadKey);
    }
  }, [listedItems, openNumber, reviewThreadKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the open point in the focus store until unmount, so closing the panel removes the composer chip
  useEffect(() => {
    if (reviewThreadKey === null) return;
    return () => useReviewPointFocusStore.getState().closePoint(reviewThreadKey);
  }, [reviewThreadKey]);

  const focusPoint = (item: ReviewItem | null) => {
    if (reviewThreadKey === null) return;
    const store = useReviewPointFocusStore.getState();
    if (item === null) store.closePoint(reviewThreadKey);
    else store.openPoint(reviewThreadKey, { number: item.number, label: item.shortName });
  };
  // A message tag asked for a point: open it if this round lists it, and drop the ask either way.
  const requestedPoint = useReviewPointFocusStore((state) =>
    reviewThreadKey === null ? undefined : state.requestedPoints[reviewThreadKey],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- answers an open request a message tag left in the focus store, outside React, once this tab lists the point
  useEffect(() => {
    if (reviewThreadKey === null || requestedPoint === undefined) return;
    const item = listedItems.find((candidate) => candidate.number === requestedPoint);
    if (item !== undefined) focusPoint(item);
    useReviewPointFocusStore.getState().takeRequestedPoint(reviewThreadKey);
  }, [focusPoint, listedItems, requestedPoint, reviewThreadKey]);
  // The row callbacks keep one identity so the memoised rows skip subscription updates.
  const onOpenChange = useStableCallback((item: ReviewItem, open: boolean) =>
    focusPoint(open ? item : null),
  );
  // Runs after the viewed mark lands, so it reads the points of the latest render.
  const moveOnFrom = useStableCallback((item: ReviewItem) => {
    if (reviewThreadKey === null) return;
    // Ticking Viewed on the open point, or with none open, moves on to the next one not
    // yet viewed. Ticking a closed row leaves another open point where it is.
    const open = useReviewPointFocusStore.getState().focus[reviewThreadKey]?.number ?? null;
    if (open !== null && open !== item.number) return;
    const items = liveItems.map((candidate) =>
      candidate.number === item.number ? { ...candidate, viewed: true } : candidate,
    );
    const next = nextUnviewedNumber(items, item.number);
    focusPoint(items.find((candidate) => candidate.number === next) ?? null);
  });
  const onViewed = useStableCallback((item: ReviewItem, viewed: boolean) => {
    void (async () => {
      const result = await setViewed({
        environmentId,
        input: { sessionId, number: item.number, viewed },
      });
      if (result._tag === "Failure" || !viewed) return;
      moveOnFrom(item);
    })();
  });
  const onDecide = useStableCallback(
    (item: ReviewItem, decision: ReviewDecision, postAs?: ReviewPostAs) => {
      void decide({
        environmentId,
        input: { sessionId, number: item.number, decision, ...(postAs ? { postAs } : {}) },
      });
    },
  );
  const onOpenLink = useStableCallback((url: string) => {
    void openLink(url).catch((error: unknown) => {
      console.error(error);
      toastManager.add({ type: "error", title: gt`Unable to open the pull request` });
    });
  });

  const reviewing = reviewRole(snapshot.session) === "reviewer";
  // GitHub keeps one pending review per person; the dialog asks whether to add to it.
  const existingPending = reviewing
    ? snapshot.sources.find(
        (source) =>
          source.state === "pending" && isViewerSource(source, snapshot.session.viewerLogin),
      )
    : undefined;
  const startApply = async (pendingReview?: ReviewPendingChoice) => {
    // One request per round: a second click (the dialog's Apply while it animates out) would
    // be refused and read as a failed apply. The ref covers a click before the next render.
    if (
      applyKey === null ||
      currentRoundState !== "collecting" ||
      applySent === applyKey ||
      applyInFlightRef.current === applyKey
    ) {
      return;
    }
    const key = applyKey;
    applyInFlightRef.current = key;
    setConfirmingApply(false);
    setApplySent(key);
    const result = await (reviewing ? prepare : request)({
      environmentId,
      input: {
        sessionId,
        targetThreadId: threadRef.threadId,
        request: { _tag: "apply", ...(pendingReview ? { pendingReview } : {}) },
      },
    });
    // Once settled, applySent (cleared when the round leaves collecting) guards the round, so
    // Apply can be sent again when a failed apply returns it to collecting.
    if (applyInFlightRef.current === key) applyInFlightRef.current = null;
    if (result._tag === "Failure") {
      setApplySent((current) => (current === key ? null : current));
      return;
    }
    // The point closes only once the apply has really started; a refusal leaves it open.
    focusPoint(null);
  };

  const views = reviewRoundViews(snapshot);
  const reviewer = reviewRole(snapshot.session) === "reviewer";
  const viewerLogin = snapshot.session.viewerLogin ?? null;
  const decidedItems = liveItems.map((item) => ({
    ...item,
    decision: effectiveDecision(item) ?? ("needs-call" as const),
  }));
  // History is every reviewed commit the workspace no longer shows.
  const { open: openRounds, earlier } = reviewWorkspaceRounds(
    reviewHistoryRounds(snapshot.sources, snapshot.items),
    views.some((view) => view.current),
  );
  const renderView = (view: (typeof views)[number]) => {
    const collecting = view.current && view.round.state === "collecting";
    return (
      <ReviewRoundCard
        // A round that stops being current collapses under the new one.
        key={`${view.round.round}:${view.current}`}
        view={view}
        sessionId={sessionId}
        targetThreadId={threadRef.threadId}
        environmentId={environmentId}
        providers={providers}
        viewerLogin={viewerLogin}
        reviewer={reviewer}
        openRounds={view.current ? openRounds : undefined}
        reference={reference}
        sessionSources={snapshot.sources}
        canRequestReviewers={status?.requestReviewers === true}
        actions={
          reviewer && view.current && view.round.state !== "collecting" ? (
            <ReviewerSubmitRow
              snapshot={snapshot}
              roundState={view.round.state}
              disabled={!canRequest}
              onOpenLink={onOpenLink}
              onSubmitReview={onSubmitReview}
              onRequest={(tag) =>
                void continueReview({
                  environmentId,
                  input: {
                    sessionId,
                    targetThreadId: threadRef.threadId,
                    request: { _tag: tag },
                  },
                })
              }
            />
          ) : null
        }
        discussed={
          view.items.filter(
            (item) => (mentions.get(item.number) ?? 0) > 0 || item.sideThreadId !== null,
          ).length
        }
        footer={
          collecting ? (
            <ApplyRow
              left={
                view.items.filter(
                  (item) =>
                    effectiveDecision(item) === null &&
                    pointKindFor(item, snapshot.session, reviewer) !== "context",
                ).length
              }
              reviewer={reviewer}
              sending={applySent === applyKey}
              disabled={!canRequest}
              onApply={() => setConfirmingApply(true)}
            />
          ) : null
        }
        renderPoint={(item) => {
          const open = view.current && openNumber === item.number;
          const sideThreadId = item.sideThreadId;
          return (
            <ReviewPointRow
              key={item.number}
              item={item}
              environmentId={environmentId}
              sessionId={sessionId}
              roundState={view.round.state}
              open={open}
              openable={view.current}
              collecting={collecting}
              canView={canView}
              canDecide={canDecide}
              talked={mentions.get(item.number) ?? 0}
              reviewerRound={reviewer ? snapshot.session.round : null}
              onOpenChange={onOpenChange}
              onViewed={onViewed}
              onDecide={onDecide}
              onOpenLink={onOpenLink}
              // Only the open row gets these, so the closed rows stay memoised.
              menu={
                open ? (
                  <ReviewPointMenu
                    environmentId={environmentId}
                    disabled={!collecting || sideChat.opening}
                    onDiscuss={() => void sideChat.open(sessionId, item.number)}
                  />
                ) : undefined
              }
              banner={
                open && sideThreadId !== null ? (
                  <ReviewSideChatBanner
                    environmentId={environmentId}
                    threadId={sideThreadId}
                    onOpen={() => void sideChat.goToThread(sideThreadId)}
                  />
                ) : undefined
              }
            />
          );
        }}
      />
    );
  };
  const current = views.filter((view) => view.current);

  const progress = reviewProgress(
    {
      role: reviewer ? "reviewer" : "author",
      viewerLogin,
      authorLogin: snapshot.session.authorLogin ?? null,
      sources: snapshot.sources,
      items: snapshot.items,
      checks: status?.checks,
      reviewDecision: status?.reviewDecision,
      headSha: status?.headSha ?? snapshot.session.headSha,
      reReview: reReviewReason(snapshot.session, snapshot.sources),
    },
    m,
  );
  return (
    <div className="flex h-full flex-col gap-2.5 overflow-y-auto p-3">
      <ReviewProgressCard progress={progress} />
      {snapshot.session.phase === "done" && status?.open !== false ? (
        <ReviewAgainRow
          environmentId={environmentId}
          reference={reference}
          reviewer={reviewer}
          targetThreadId={threadRef.threadId}
        />
      ) : null}
      {current.map(renderView)}
      {earlier.length === 0 ? null : (
        <details className="rounded-xl border border-border/70 px-3 py-2 text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            {gt`${plural(
              { count: earlier.length },
              {
                one: part`History · ${{ count: earlier.length }} resolved round`,
                other: part`History · ${{ count: earlier.length }} resolved rounds`,
              },
            )}`}
          </summary>
          <div className="flex flex-col pt-1">
            <ReviewCommitHistory
              groups={earlier}
              environmentId={environmentId}
              sessionId={sessionId}
              providers={providers}
              viewerLogin={viewerLogin}
            />
          </div>
        </details>
      )}
      <ReviewApplyDialog
        open={confirmingApply}
        onOpenChange={setConfirmingApply}

        pullRequestNumber={snapshot.session.pullRequest.number}
        reviewer={reviewer}
        lines={
          !confirmingApply
            ? NO_LINES
            : reviewer
              ? reviewerApplyLines(decidedItems, snapshot.session.round, m)
              : reviewApplyLines(
                  reviewApplySummary(decidedItems, snapshot.sources, snapshot.session.round),
                  m,
                )
        }
        onApply={(pendingReview) => void startApply(pendingReview)}
        existingPending={
          existingPending === undefined ? null : { comments: existingPending.commentCount }
        }
      />
    </div>
  );
}

/** A finished review comes back with its rounds and points; on your own pull request a new round starts. */
function ReviewAgainRow({
  environmentId,
  reference,
  reviewer,
  targetThreadId,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  reviewer: boolean;
  targetThreadId: ThreadId;
}) {
  const gt = useGT();
  const canStart = useAtomValue(
    reviewSessionEnvironment.startFromPullRequest.permissionAtom(environmentId),
  );
  const start = useReviewCommand(
    reviewSessionEnvironment.startFromPullRequest,
    gt`Could not reopen the review`,
  );
  const [starting, setStarting] = useState(false);
  const run = async () => {
    setStarting(true);
    await start({ environmentId, input: { ...reference, targetThreadId } });
    setStarting(false);
  };
  return (
    <section className="flex items-center gap-2.5 rounded-xl border border-border/70 bg-background px-3 py-2.5">
      <p className="min-w-0 flex-1 text-xs text-muted-foreground">
        {starting
          ? gt`Reopening the review…`
          : reviewer
            ? gt`This review is finished. Reopen it to keep working on your review.`
            : gt`This review is finished. Reopen it to start a new round on the latest commit.`}
      </p>
      <Button size="sm" disabled={!canStart || starting} onClick={() => void run()}>
        <T>Reopen review</T>
      </Button>
    </section>
  );
}

/** The footer of the round being collected: unresolved decisions block Apply; reading progress does not. */
function ApplyRow({
  left,
  sending,
  disabled,
  onApply,
  reviewer,
}: {
  left: number;
  sending: boolean;
  disabled: boolean;
  onApply: () => void;
  reviewer: boolean;
}) {
  const gt = useGT();
  return (
    <div className="flex items-center gap-2.5 px-1 pt-1.5">
      <span className="min-w-0 flex-1 text-xs text-muted-foreground">
        {sending
          ? gt`Starting the apply in the review chat…`
          : left > 0
            ? gt`${{ left }} need a decision.`
            : reviewer
              ? gt`Puts your approved comments, +1s and follow-ups into a pending review on GitHub. You submit it there.`
              : gt`Apply approves the displayed Fix/Decline choices, posts your review, replies and resolves.`}
      </span>
      <Button size="sm" disabled={disabled || sending || left > 0} onClick={onApply}>
        {reviewer ? gt`Prepare pending review` : gt`Apply approved findings`}
      </Button>
    </div>
  );
}

const VERDICT_TEXT = {
  approved: "Approved",
  "changes-requested": "Changes requested",
  commented: "Commented",
} as const;

/**
 * After a reviewer round is posted: where your review stands on GitHub, the verdict to pick,
 * and the way on: Re-review once you are asked again or the author pushes.
 */
function ReviewerSubmitRow({
  snapshot,
  roundState,
  disabled,
  onOpenLink,
  onSubmitReview,
  onRequest,
}: {
  snapshot: ReviewSessionSnapshot;
  roundState: "applying" | "applied";
  disabled: boolean;
  onOpenLink: (url: string) => void;
  onSubmitReview: (() => void) | null;
  onRequest: (tag: "re-review") => void;
}) {
  const { session, sources } = snapshot;
  const pending = sources.find(
    (source) => source.state === "pending" && isViewerSource(source, session.viewerLogin),
  );
  const submitted = latestViewerReview(session, sources);
  const reason = reReviewReason(session, sources);
  const items = liveRoundItems(snapshot, session.round);
  const verdict =
    suggestedReviewVerdict(items, session.round) === "approve" ? "Approve" : "Request changes";
  const author = session.authorLogin ?? "The author";
  const line =
    submitted !== null
      ? `You submitted: ${submitted.verdict == null ? "a review" : VERDICT_TEXT[submitted.verdict]}. ${
          reason === "requested"
            ? `${author} asked for your review again.`
            : reason === "head-moved"
              ? "New commits since your review."
              : submitted.verdict === "approved"
                ? `Nothing left to do. This comes back if ${author} asks again or pushes.`
                : `Waiting for ${author} to push fixes and ask again.`
        }`
      : pending !== undefined
        ? `Your pending review is ready: ${verdict} suggested.${
            pending.commitSha !== null &&
            session.headSha !== null &&
            pending.commitSha !== session.headSha
              ? " The pull request changed since you started it."
              : ""
          }`
        : roundState === "applying"
          ? `Preparing your pending review… then submit it: ${verdict} suggested.`
          : `Nothing was posted this round. Submit your verdict: ${verdict} suggested.`;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border/60 px-1 pt-2">
      <span className="min-w-0 flex-1 text-xs text-muted-foreground">{line}</span>
      <Button size="sm" variant="outline" onClick={() => onOpenLink(pending?.url ?? session.url)}>
        <T>Open on GitHub</T>
      </Button>
      {onSubmitReview !== null && submitted === null && roundState === "applied" ? (
        <Button size="sm" onClick={onSubmitReview}>
          <T>Submit review…</T>
        </Button>
      ) : null}
      <Button
        size="sm"
        variant={submitted === null ? "outline" : "default"}
        disabled={disabled || roundState !== "applied" || reason === null}
        onClick={() => onRequest("re-review")}
      >
        <T>Re-review</T>
      </Button>
    </div>
  );
}
