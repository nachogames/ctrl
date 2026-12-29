import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  effectiveDecision,
  foldPostedReviews,
  liveRoundItems,
  nextUnviewedNumber,
  offersLocalReview,
  pointKindFor,
  reviewApplyLines,
  reviewApplySummary,
  reviewerApplyLines,
  reviewHistoryRounds,
  reviewWorkspaceRounds,
  type ReviewHistoryRound,
  reviewProgress,
  reviewResolutionLabel,
  reviewRoundStatusLine,
  reviewRoundViews,
  type ReviewRoundView,
  latestReviewBy,
  reRequestReviewer,
  reviewSourceStateLabel,
  reviewSourceTitle,
  suggestedReviewVerdict,
  triageButton,
} from "@t3tools/client-runtime/state/review-sessions";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestDetail, PullRequestReviewDecision } from "@t3tools/contracts/pullRequest";
import {
  isViewerSource,
  latestViewerReview,
  reReviewReason,
  reviewRole,
  type ReviewDecision,
  type ReviewItem,
  type ReviewPendingChoice,
  type ReviewPostAs,
  type ReviewSessionSnapshot,
  type ReviewSource,
} from "@t3tools/contracts/reviewSession";
import { isOpenReviewPoint } from "@t3tools/shared/reviewPoints";
import { msg, part, plural, T, useGT, useMessages } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Linking, Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { composerPullRequests } from "../../../state/pull-requests";
import { useEnvironmentQuery } from "../../../state/query";
import { reviewSessionEnvironment } from "../../../state/reviewSessions";
import { PullRequestCardGroup } from "../PullRequestControls";
import { pullRequestTarget, type PullRequestParams } from "../usePullRequestDiff";
import { ReviewPointCard } from "./ReviewPointCard";
import { ReviewProgressCard } from "./ReviewProgressCard";
import { ReviewWritingStyleCard } from "./ReviewWritingStyleCard";
import { useReviewCommand } from "./useReviewCommand";

/**
 * The Review tab: the pull request's review session, live while the tab has been opened. The
 * server owns every decision; this renders it and sends the user's acts, as desktop does.
 */
export function PullRequestReviewContent({
  params,
  pr,
  visible,
}: {
  readonly params: PullRequestParams;
  readonly pr: PullRequestDetail | null;
  readonly visible: boolean;
}) {
  const gt = useGT();
  // The subscription starts the first time the tab shows, and stays while the screen does.
  const [opened, setOpened] = useState(visible);
  if (visible && !opened) setOpened(true);
  const environmentId = EnvironmentId.make(params.environmentId);
  const query = useEnvironmentQuery(
    opened
      ? reviewSessionEnvironment.session({
          environmentId,
          input: { repository: params.repository, number: params.number },
        })
      : null,
  );
  const snapshot = query.data?.snapshot ?? null;
  if (snapshot === null) {
    if (query.error !== null || query.data === null) {
      return (
        <Text className="py-6 text-sm text-foreground-muted">
          {query.error ?? gt`Loading the review…`}
        </Text>
      );
    }
    return <NoReview params={params} environmentId={environmentId} pr={pr} />;
  }
  const summary = params.initialSummary;
  return (
    <ReviewSession
      key={snapshot.session.id}
      params={params}
      environmentId={environmentId}
      snapshot={snapshot}
      pr={pr}
      reviewDecision={summary?.reviewDecision}
      // A deep link opens with no summary, so its approval is not known here.
      approvalUnknown={summary === undefined}
    />
  );
}

/** No review yet: starts one the way desktop's Run your review does; the live feed then shows it. */
function NoReview({
  params,
  environmentId,
  pr,
}: {
  readonly params: PullRequestParams;
  readonly environmentId: EnvironmentId;
  readonly pr: PullRequestDetail | null;
}) {
  const gt = useGT();
  const canStart = useAtomValue(
    reviewSessionEnvironment.startFromPullRequest.permissionAtom(environmentId),
  );
  const start = useReviewCommand(
    reviewSessionEnvironment.startFromPullRequest,
    "Could not start your review",
  );
  const [starting, setStarting] = useState(false);
  const run = async () => {
    setStarting(true);
    await start(pullRequestTarget(params));
    setStarting(false);
  };
  return (
    <View className="gap-3 py-6">
      <Text className="text-sm text-foreground-muted">
        {starting
          ? gt`Preparing the review chat and isolated checkout…`
          : gt`This pull request has no review yet. Run your review creates a review chat and starts an independent review.`}
      </Text>
      <Button
        tone="primary"
        fullWidth
        icon="play"
        label={gt`Run your review`}
        loading={starting}
        disabled={!canStart || pr?.state !== "open"}
        onPress={() => void run()}
      />
    </View>
  );
}

/** A finished review comes back with its rounds and points; on your own pull request a new round starts. */
function ReopenReview({
  params,
  environmentId,
  pr,
  reviewer,
}: {
  readonly params: PullRequestParams;
  readonly environmentId: EnvironmentId;
  readonly pr: PullRequestDetail | null;
  readonly reviewer: boolean;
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
    await start(pullRequestTarget(params));
    setStarting(false);
  };
  const open = pr === null || pr.state === "open";
  return (
    <View className="gap-3">
      <Text className="text-sm text-foreground-muted">
        {!open
          ? gt`This review is finished. Its rounds are below.`
          : reviewer
            ? gt`This review is finished. Reopen it to keep working on your review.`
            : gt`This review is finished. Reopen it to start a new round on the latest commit.`}
      </Text>
      {open ? (
        <Button
          tone="secondary"
          fullWidth
          icon="arrow.clockwise"
          label={gt`Reopen review`}
          loading={starting}
          disabled={!canStart}
          onPress={() => void run()}
        />
      ) : null}
    </View>
  );
}

function ReviewSession({
  params,
  environmentId,
  snapshot,
  pr,
  reviewDecision,
  approvalUnknown,
}: {
  readonly params: PullRequestParams;
  readonly environmentId: EnvironmentId;
  readonly snapshot: ReviewSessionSnapshot;
  readonly pr: PullRequestDetail | null;
  readonly reviewDecision: PullRequestReviewDecision | null | undefined;
  readonly approvalUnknown: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const { session } = snapshot;
  const sessionId = session.id;
  // Mobile has no chat beside the tab: the review's own chat takes every turn.
  const targetThreadId = session.reviewThreadId;
  const canView = useAtomValue(reviewSessionEnvironment.setViewed.permissionAtom(environmentId));
  const canDecide = useAtomValue(reviewSessionEnvironment.decide.permissionAtom(environmentId));
  const canRequest = useAtomValue(reviewSessionEnvironment.request.permissionAtom(environmentId));
  const canRunLocal = useAtomValue(
    reviewSessionEnvironment.runLocalReview.permissionAtom(environmentId),
  );
  const setViewed = useReviewCommand(
    reviewSessionEnvironment.setViewed,
    "Could not change the viewed mark",
  );
  const decide = useReviewCommand(reviewSessionEnvironment.decide, "Could not save the decision");
  const apply = useReviewCommand(reviewSessionEnvironment.request, "Could not apply");
  const triage = useReviewCommand(reviewSessionEnvironment.request, "Could not start the triage");
  const continueReview = useReviewCommand(
    reviewSessionEnvironment.request,
    "Could not continue the review",
  );
  const runLocal = useReviewCommand(
    reviewSessionEnvironment.runLocalReview,
    "Could not start your review",
  );
  const [openNumber, setOpenNumber] = useState<number | null>(null);
  // Only while the press's request is on its way; the server's pending request takes over.
  const [sendingTriage, setSendingTriage] = useState(false);
  const [startingLocal, setStartingLocal] = useState(false);
  // The round an Apply was sent for. The request only queues the agent's turn, so Apply stays
  // busy until the subscription shows the round has left collecting, or the server refuses.
  const [applySent, setApplySent] = useState<string | null>(null);
  const applyInFlight = useRef(false);

  const reviewer = reviewRole(session) === "reviewer";
  const viewerLogin = session.viewerLogin ?? null;
  const roundKey = `${sessionId}:${session.round}`;
  const currentRoundState =
    snapshot.rounds.find((round) => round.round === session.round)?.state ?? null;
  if (applySent !== null && (applySent !== roundKey || currentRoundState !== "collecting")) {
    setApplySent(null);
  }
  const liveItems = session.phase === "done" ? [] : liveRoundItems(snapshot, session.round);

  const views = reviewRoundViews(snapshot);
  const current = views.find((view) => view.current);
  const { open: openRounds, earlier } = reviewWorkspaceRounds(
    reviewHistoryRounds(snapshot.sources, snapshot.items),
    current !== undefined,
  );

  const progress = reviewProgress(
    {
      role: reviewer ? "reviewer" : "author",
      viewerLogin,
      authorLogin: session.authorLogin ?? null,
      sources: snapshot.sources,
      items: snapshot.items,
      checks: pr?.checks,
      reviewDecision,
      approvalUnknown,
      headSha: pr?.headSha ?? session.headSha,
      reReview: reReviewReason(session, snapshot.sources),
    },
    resolve,
  );

  const onToggle = (item: ReviewItem) =>
    setOpenNumber((open) => (open === item.number ? null : item.number));
  const onDecide = (item: ReviewItem, decision: ReviewDecision, postAs?: ReviewPostAs) =>
    void decide({
      environmentId,
      input: { sessionId, number: item.number, decision, ...(postAs ? { postAs } : {}) },
    });
  const onViewed = (item: ReviewItem, viewed: boolean) =>
    void (async () => {
      const result = await setViewed({
        environmentId,
        input: { sessionId, number: item.number, viewed },
      });
      if (result._tag === "Failure" || !viewed) return;
      // Viewing the open point moves on to the next one not yet viewed.
      const items = liveItems.map((candidate) =>
        candidate.number === item.number ? { ...candidate, viewed: true } : candidate,
      );
      setOpenNumber((open) =>
        open === item.number ? nextUnviewedNumber(items, item.number) : open,
      );
    })();
  const onOpenFile = (item: ReviewItem) => {
    if (item.path === null) return;
    navigation.dispatch(
      StackActions.push("PullRequestFile", {
        ...params,
        path: item.path,
        ...(item.line === null
          ? {}
          : { focus: { side: "new" as const, start: item.line, end: item.line } }),
      }),
    );
  };

  const startTriage = async () => {
    if (sendingTriage) return;
    setSendingTriage(true);
    await triage({
      environmentId,
      input: { sessionId, targetThreadId, request: { _tag: "triage" } },
    });
    setSendingTriage(false);
  };
  const startLocal = async () => {
    setStartingLocal(true);
    await runLocal({ environmentId, input: { sessionId, targetThreadId } });
    setStartingLocal(false);
  };
  const startApply = async (pendingReview?: ReviewPendingChoice) => {
    // One request per round: a second press would be refused and read as a failed apply.
    if (currentRoundState !== "collecting" || applySent === roundKey || applyInFlight.current) {
      return;
    }
    const key = roundKey;
    applyInFlight.current = true;
    setApplySent(key);
    const result = await apply({
      environmentId,
      input: {
        sessionId,
        targetThreadId,
        request: { _tag: "apply", ...(pendingReview ? { pendingReview } : {}) },
      },
    });
    applyInFlight.current = false;
    if (result._tag === "Failure") setApplySent((sent) => (sent === key ? null : sent));
  };
  const confirmApply = () => {
    const decided = liveItems.map((item) => ({
      ...item,
      decision: effectiveDecision(item) ?? ("needs-call" as const),
    }));
    const lines = reviewer
      ? reviewerApplyLines(decided, session.round, resolve)
      : reviewApplyLines(reviewApplySummary(decided, snapshot.sources, session.round), resolve);
    // GitHub keeps one pending review per person; ask whether to add to it.
    const existingPending = reviewer
      ? snapshot.sources.find(
          (source) => source.state === "pending" && isViewerSource(source, viewerLogin),
        )
      : undefined;
    const message = [
      lines.map((line) => `• ${line}`).join("\n"),
      existingPending === undefined
        ? null
        : gt`You already have a pending review on GitHub with ${plural({ count: existingPending.commentCount }, { one: part`${{ count: existingPending.commentCount }} comment`, other: part`${{ count: existingPending.commentCount }} comments` })}. Add these to it, or start fresh, which deletes that draft first.`,
      reviewer
        ? gt`It runs in the review chat on your computer. You read and submit the review on GitHub.`
        : gt`It runs in the review chat on your computer. If a check fails, nothing is pushed and the agent says so there.`,
    ]
      .filter((part) => part !== null)
      .join("\n\n");
    const title = reviewer
      ? gt`Prepare your pending review on PR #${{ number: session.pullRequest.number }}?`
      : gt`Apply approved findings to PR #${{ number: session.pullRequest.number }}?`;
    Dialog.alert(
      title,
      message,
      existingPending === undefined
        ? [
            { text: gt`Cancel`, style: "cancel" },
            {
              text: reviewer ? gt`Prepare review` : gt({ context: "verb, button" })`Apply`,
              onPress: () => void startApply(),
            },
          ]
        : [
            { text: gt`Cancel`, style: "cancel" },
            { text: gt`Start fresh`, onPress: () => void startApply("replace") },
            { text: gt`Add to pending`, onPress: () => void startApply("add") },
          ],
    );
  };

  return (
    <View className="w-full max-w-[760px] gap-4 self-center">
      <ReviewProgressCard progress={progress} />
      <ReviewWritingStyleCard environmentId={environmentId} sessionId={sessionId} view={current} />
      {current === undefined ? (
        <ReopenReview params={params} environmentId={environmentId} pr={pr} reviewer={reviewer} />
      ) : (
        <RoundSection
          view={current}
          openRounds={openRounds}
          reviewer={reviewer}
          viewerLogin={viewerLogin}
          triage={triageButton(current, snapshot.items, session.pendingRequest, resolve)}
          canRequest={canRequest}
          onTriage={() => void startTriage()}
          offerLocal={offersLocalReview(current)}
          localDisabled={!canRunLocal || startingLocal}
          onRunLocal={() => void startLocal()}
          params={params}
          environmentId={environmentId}
          sessionSources={snapshot.sources}
          canRequestReviewers={pr?.viewerPermissions.requestReviewers === true}
        >
          {[
            ...(current.history ?? []).filter((item) => item.stale && isOpenReviewPoint(item)),
            ...current.items,
          ].map((item) => (
            <ReviewPointCard
              key={item.number}
              item={item}
              roundState={current.round.state}
              open={openNumber === item.number}
              collecting={current.round.state === "collecting"}
              canView={canView}
              canDecide={canDecide}
              reviewerRound={reviewer ? session.round : null}
              onToggle={onToggle}
              onViewed={onViewed}
              onDecide={onDecide}
              onOpenFile={onOpenFile}
            />
          ))}
          {current.round.state === "collecting" && current.items.length > 0 ? (
            <ApplyRow
              left={
                current.items.filter(
                  (item) =>
                    effectiveDecision(item) === null &&
                    pointKindFor(item, session, reviewer) !== "context",
                ).length
              }
              reviewer={reviewer}
              sending={applySent === roundKey || session.pendingRequest?.tag === "apply"}
              disabled={!canRequest}
              onApply={confirmApply}
            />
          ) : null}
          {reviewer && current.round.state !== "collecting" ? (
            <ReviewerNextRound
              snapshot={snapshot}
              roundState={current.round.state}
              disabled={!canRequest}
              onReReview={() =>
                void continueReview({
                  environmentId,
                  input: { sessionId, targetThreadId, request: { _tag: "re-review" } },
                })
              }
            />
          ) : null}
        </RoundSection>
      )}
      {earlier.length === 0 ? null : <ReviewHistory groups={earlier} viewerLogin={viewerLogin} />}
    </View>
  );
}

function RoundSection(props: {
  readonly view: ReviewRoundView;
  readonly openRounds: ReadonlyArray<ReviewHistoryRound>;
  readonly reviewer: boolean;
  readonly viewerLogin: string | null;
  readonly triage: ReturnType<typeof triageButton>;
  readonly canRequest: boolean;
  readonly onTriage: () => void;
  readonly offerLocal: boolean;
  readonly localDisabled: boolean;
  readonly onRunLocal: () => void;
  readonly params: PullRequestParams;
  readonly environmentId: EnvironmentId;
  /** Every source of the session, to tell who is already asked. */
  readonly sessionSources: ReadonlyArray<ReviewSource>;
  /** The pull request lets you request reviewers. */
  readonly canRequestReviewers: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { view } = props;
  const canReRequest = useAtomValue(
    composerPullRequests.requestReviewers.permissionAtom(props.environmentId),
  );
  const requestReviewers = useReviewCommand(
    composerPullRequests.requestReviewers,
    gt`Could not ask for another review`,
  );
  const [reRequesting, setReRequesting] = useState<ReadonlySet<string>>(new Set());
  // Asked here: the session shows a new request only once the reviewer answers or a round opens.
  const [reRequested, setReRequested] = useState<ReadonlyMap<string, string | null>>(new Map());
  const reRequest = async (id: string, answered: string | null) => {
    setReRequesting((current) => new Set(current).add(id));
    const target = pullRequestTarget(props.params);
    const result = await requestReviewers({
      ...target,
      input: { ...target.input, reviewers: [{ id, kind: "user" }], requested: true },
    });
    if (result._tag === "Success") setReRequested((current) => new Map(current).set(id, answered));
    setReRequesting((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  };
  const sources = [
    ...view.sources,
    ...props.openRounds.flatMap((group) =>
      group.sources.filter((source) => !view.sources.some((own) => own.id === source.id)),
    ),
  ];
  const folded = foldPostedReviews(sources, props.viewerLogin);
  const shownSources = sources.filter(
    (source) =>
      !folded.hidden.has(source.id) &&
      !(props.offerLocal && source.kind === "local" && source.state === "not-run"),
  );
  const viewed = view.items.filter((item) => item.viewed).length;
  return (
    <View className="gap-3">
      <View className="gap-1">
        <View className="flex-row items-center gap-2">
          <Text className="min-w-0 flex-1 text-base font-t3-semibold">
            {gt`Round ${{ round: view.round.round }}`}
            {view.round.headSha === null ? null : (
              <Text className="font-mono text-xs text-foreground-muted">
                {"  "}
                {view.round.headSha.slice(0, 7)}
              </Text>
            )}
          </Text>
          {props.triage === null ? null : (
            <Button
              size="compact"
              tone="primary"
              icon="robot"
              label={props.triage.label}
              loading={props.triage.busy}
              disabled={!props.canRequest || !props.triage.ready}
              onPress={props.onTriage}
            />
          )}
        </View>
        <Text className="text-xs text-foreground-muted">
          {props.triage?.busy
            ? gt`Triaging the reviews…`
            : reviewRoundStatusLine(
                {
                  round: view.round,
                  sources: view.sources,
                  items: view.items,
                  allItems: view.sessionItems,
                  reviewer: props.reviewer,
                },
                resolve,
              )}
        </Text>
      </View>
      {shownSources.length === 0 && !props.offerLocal ? null : (
        <PullRequestCardGroup>
          {shownSources.map((source, index) => {
            const found =
              canReRequest && props.canRequestReviewers
                ? reRequestReviewer(source, {
                    viewerLogin: props.viewerLogin,
                    reviewer: props.reviewer,
                    sources: props.sessionSources,
                  })
                : null;
            const answered = latestReviewBy(source, props.sessionSources);
            const target =
              found !== null && reRequested.has(found.id) && reRequested.get(found.id) === answered
                ? null
                : found;
            return (
              <View
                key={source.id}
                className={`min-h-11 flex-row items-center gap-3 px-4 py-2 ${index < shownSources.length - 1 || props.offerLocal ? "border-b border-border-subtle" : ""}`}
              >
                <Text className="min-w-0 flex-1 text-sm font-t3-medium" numberOfLines={1}>
                  {reviewSourceTitle(source, props.viewerLogin, resolve)}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {reviewSourceStateLabel(source, resolve)}
                </Text>
                {target === null ? null : (
                  <Button
                    size="compact"
                    icon="arrow.clockwise"
                    label={gt`Re-request`}
                    accessibilityLabel={gt`Ask ${{ name: source.kind === "copilot" ? "Copilot" : (source.author ?? "") }} to review again`}
                    loading={reRequesting.has(target.id)}
                    onPress={() => void reRequest(target.id, answered)}
                  />
                )}
              </View>
            );
          })}
          {props.offerLocal ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: props.localDisabled }}
              disabled={props.localDisabled}
              onPress={props.onRunLocal}
              className="min-h-11 flex-row items-center gap-3 px-4 py-2 active:opacity-70"
            >
              <SymbolView name="play" size={16} tintColorClassName="accent-icon-muted" />
              <Text className="min-w-0 flex-1 text-sm font-t3-medium">
                <T>Run your review</T>
              </Text>
              <Text className="text-xs text-foreground-muted">
                <T>On your computer</T>
              </Text>
            </Pressable>
          ) : null}
        </PullRequestCardGroup>
      )}
      {view.items.length === 0 ? null : (
        <Text className="text-xs text-foreground-muted">
          {gt`${plural({ count: view.items.length }, { one: part`${{ count: view.items.length }} finding`, other: part`${{ count: view.items.length }} findings` })} · ${{ viewed }} viewed`}
        </Text>
      )}
      <View className="gap-2">{props.children}</View>
    </View>
  );
}

/** Unresolved decisions block Apply; reading progress does not. */
function ApplyRow(props: {
  readonly left: number;
  readonly reviewer: boolean;
  readonly sending: boolean;
  readonly disabled: boolean;
  readonly onApply: () => void;
}) {
  const gt = useGT();
  return (
    <View className="gap-2 pt-2">
      <Text className="text-xs text-foreground-muted">
        {props.sending
          ? gt`Starting the apply in the review chat…`
          : props.left > 0
            ? gt`${plural({ count: props.left }, { one: part`${{ count: props.left }} needs a decision.`, other: part`${{ count: props.left }} need a decision.` })}`
            : props.reviewer
              ? gt`Puts your approved comments, +1s and follow-ups into a pending review on GitHub. You submit it there.`
              : gt`Fixes what you chose, posts your review, replies and resolves, from the review chat on your computer.`}
      </Text>
      <Button
        tone="primary"
        fullWidth
        icon="play"
        label={props.reviewer ? gt`Prepare pending review` : gt`Apply round`}
        loading={props.sending}
        disabled={props.disabled || props.left > 0}
        onPress={props.onApply}
      />
    </View>
  );
}

const VERDICT_TEXT = {
  approved: msg("Approved"),
  "changes-requested": msg("Changes requested"),
  commented: msg("Commented"),
};

/** After a reviewer round is posted: where your review stands, and Re-review for the next round. */
function ReviewerNextRound(props: {
  readonly snapshot: ReviewSessionSnapshot;
  readonly roundState: "applying" | "applied";
  readonly disabled: boolean;
  readonly onReReview: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { session, sources } = props.snapshot;
  const pending = sources.find(
    (source) => source.state === "pending" && isViewerSource(source, session.viewerLogin),
  );
  const submitted = latestViewerReview(session, sources);
  const reason = reReviewReason(session, sources);
  const verdict =
    suggestedReviewVerdict(liveRoundItems(props.snapshot, session.round), session.round) ===
    "approve"
      ? gt({ context: "verb, a review verdict" })`Approve`
      : gt`Request changes`;
  const author = session.authorLogin ?? gt`The author`;
  const submittedVerdict =
    submitted === null
      ? null
      : submitted.verdict == null
        ? gt`a review`
        : resolve(VERDICT_TEXT[submitted.verdict]);
  const submittedNext =
    submitted === null
      ? null
      : reason === "requested"
        ? gt`${{ author }} asked for your review again.`
        : reason === "head-moved"
          ? gt`New commits since your review.`
          : submitted.verdict === "approved"
            ? gt`Nothing left to do. This comes back if ${{ author }} asks again or pushes.`
            : gt`Waiting for ${{ author }} to push fixes and ask again.`;
  const line =
    submitted !== null
      ? gt`You submitted: ${{ submittedVerdict }}. ${{ next: submittedNext }}`
      : pending !== undefined
        ? gt`Your pending review is on GitHub. Read it there and submit: ${{ verdict }} suggested.`
        : props.roundState === "applying"
          ? gt`Preparing your pending review… then submit it on GitHub: ${{ verdict }} suggested.`
          : gt`Nothing was posted this round. Submit your verdict on GitHub: ${{ verdict }} suggested.`;
  return (
    <View className="gap-2 pt-2">
      <Text className="text-xs text-foreground-muted">{line}</Text>
      <View className="flex-row gap-2">
        <Button
          size="compact"
          icon="arrow.up.right"
          label={gt`Open on GitHub`}
          onPress={() => void Linking.openURL(pending?.url ?? session.url)}
        />
        <Button
          size="compact"
          tone="primary"
          icon="arrow.clockwise"
          label={gt`Next round`}
          accessibilityHint={gt`Re-review the new code`}
          disabled={props.disabled || props.roundState !== "applied" || reason === null}
          onPress={props.onReReview}
        />
      </View>
    </View>
  );
}

/** Earlier reviewed commits, newest first: who reviewed each, and what came of its points. */
function ReviewHistory(props: {
  readonly groups: ReadonlyArray<ReviewHistoryRound>;
  readonly viewerLogin: string | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [open, setOpen] = useState(false);
  return (
    <PullRequestCardGroup>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        className="min-h-11 flex-row items-center gap-3 px-4 py-2.5 active:opacity-70"
      >
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={13}
          tintColorClassName="accent-icon-muted"
        />
        <Text className="min-w-0 flex-1 text-sm font-t3-medium">
          {gt`History · ${plural({ count: props.groups.length }, { one: part`${{ count: props.groups.length }} round`, other: part`${{ count: props.groups.length }} rounds` })}`}
        </Text>
      </Pressable>
      {open
        ? [...props.groups].reverse().map((group) => (
            <View
              key={group.commitSha ?? `round-${group.number}`}
              className="gap-1 border-t border-border-subtle px-4 py-2.5"
            >
              <View className="flex-row items-center gap-2">
                <Text className="text-xs font-t3-semibold">
                  {gt`Round ${{ round: group.number }}`}
                </Text>
                {group.commitSha === null ? null : (
                  <Text className="font-mono text-2xs text-foreground-muted">
                    {group.commitSha.slice(0, 7)}
                  </Text>
                )}
                <Text className="min-w-0 flex-1 text-right text-2xs text-foreground-muted">
                  {group.sources.every((source) => source.failed)
                    ? gt`Failed · no review produced`
                    : reviewResolutionLabel(group.items, group.sources, resolve)}
                </Text>
              </View>
              <Text className="text-2xs text-foreground-muted" numberOfLines={2}>
                {group.sources
                  .map((source) => reviewSourceTitle(source, props.viewerLogin, resolve))
                  .join(", ")}
              </Text>
            </View>
          ))
        : null}
    </PullRequestCardGroup>
  );
}
