import { useAtomValue } from "@effect/atom-react";
import { isOpenReviewPoint } from "@t3tools/shared/reviewPoints";
import {
  type ReviewHistoryRound,
  reviewFindingTitle,
  reviewPointCounts,
  reviewResolutionLabel,
  reviewRoundStatusLine,
} from "@t3tools/client-runtime/state/review-sessions";
import type { EnvironmentId, ReviewSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type { ReviewItem, ReviewSource } from "@t3tools/contracts/reviewSession";
import type { ServerProvider } from "@t3tools/contracts/server";
import { T, useGT, useMessages, Var } from "gt-react";
import { BotIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { pullRequestEnvironment } from "~/state/pullRequests";
import { reviewSessionEnvironment } from "~/state/reviewSessions";
import ChatMarkdown from "../../ChatMarkdown";
import { Button } from "../../ui/button";
import {
  foldPostedReviews,
  offersLocalReview,
  latestReviewBy,
  ranOnLabel,
  reRequestReviewer,
  type ReviewRoundView,
  triageButton,
} from "./pullRequestReview.logic";
import { ReviewWritingStyleCard } from "./ReviewRestyle";
import { ReviewLocalOfferRow, ReviewSourceRow } from "./ReviewSourceRow";
import { useReviewCommand } from "./useReviewCommand";

const SECTION_LABEL =
  "px-1 pt-1 text-2xs font-medium tracking-wider text-muted-foreground uppercase";

/** One round: the reviews that went in and the points that came out. */
export function ReviewRoundCard({
  view,
  sessionId,
  targetThreadId,
  environmentId,
  providers,
  discussed,
  renderPoint,
  footer,
  actions,
  viewerLogin = null,
  reviewer = false,
  openRounds,
  reference,
  sessionSources,
  canRequestReviewers = false,
}: {
  view: ReviewRoundView;
  /** The pull request, so a finished reviewer can be asked to look again. */
  reference: PullRequestRef;
  /** Every source of the session, to tell who is already asked. */
  sessionSources: ReadonlyArray<ReviewSource>;
  /** The pull request lets you request reviewers. */
  canRequestReviewers?: boolean;
  sessionId: ReviewSessionId;
  targetThreadId: ThreadId;
  environmentId: EnvironmentId;
  providers: ReadonlyArray<ServerProvider>;
  /** Points the user talked about, here or in their own chat. */
  discussed: number;
  renderPoint: (item: ReviewItem, view: ReviewRoundView) => ReactNode;
  /** The Apply row (Task 11). */
  footer?: ReactNode;
  /** Shown whether or not the round has points: the reviewer's submit and Re-review row. */
  actions?: ReactNode;
  /** Who uses Ctrl, so their own GitHub reviews read as theirs. */
  viewerLogin?: string | null;
  /** Reviewing someone else's pull request. */
  reviewer?: boolean;
  /** The current card's reviewed commits: the latest, and earlier ones with anything open. */
  openRounds?: ReadonlyArray<ReviewHistoryRound> | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [collapsed, setCollapsed] = useState(!view.current);
  // Only while the click's request is on its way; the server's pending request takes over.
  const [sendingTriage, setSendingTriage] = useState(false);
  const [startingLocal, setStartingLocal] = useState(false);
  const canRequest = useAtomValue(reviewSessionEnvironment.request.permissionAtom(environmentId));
  const canRunLocal = useAtomValue(
    reviewSessionEnvironment.runLocalReview.permissionAtom(environmentId),
  );
  const request = useReviewCommand(
    reviewSessionEnvironment.request,
    gt`Could not start the triage`,
  );
  const requestReviewers = useReviewCommand(
    pullRequestEnvironment.requestReviewers,
    gt`Could not ask for another review`,
  );
  const canReRequest = useAtomValue(
    pullRequestEnvironment.requestReviewers.permissionAtom(environmentId),
  );
  const [reRequesting, setReRequesting] = useState<ReadonlySet<string>>(new Set());
  // Asked here: the session shows a new request only once the reviewer answers or a round opens.
  const [reRequested, setReRequested] = useState<ReadonlyMap<string, string | null>>(new Map());
  const reRequestFor = (source: ReviewSource) => {
    const target = reRequestReviewer(source, { viewerLogin, reviewer, sources: sessionSources });
    const answered = latestReviewBy(source, sessionSources);
    if (
      target === null ||
      !canReRequest ||
      !canRequestReviewers ||
      (reRequested.has(target.id) && reRequested.get(target.id) === answered)
    )
      return undefined;
    return {
      sending: reRequesting.has(target.id),
      send: async () => {
        setReRequesting((current) => new Set(current).add(target.id));
        const result = await requestReviewers({
          environmentId,
          input: { ...reference, reviewers: [target], requested: true },
        });
        if (result._tag === "Success")
          setReRequested((current) => new Map(current).set(target.id, answered));
        setReRequesting((current) => {
          const next = new Set(current);
          next.delete(target.id);
          return next;
        });
      },
    };
  };
  const runLocal = useReviewCommand(
    reviewSessionEnvironment.runLocalReview,
    gt`Could not start your review`,
  );
  const triageButtonState = triageButton(
    view,
    view.sessionItems ?? view.items,
    view.pendingRequest,
    m,
  );
  const offerLocal = offersLocalReview(view);
  // Open points from an earlier commit wait here with the rest until a recheck brings them back.
  const recheck = view.current
    ? (view.history ?? []).filter((item) => item.stale && isOpenReviewPoint(item))
    : [];
  // Every review the card lists, earlier commits included, so each posted review folds into its run.
  const folded = foldPostedReviews(
    [
      ...view.sources,
      ...(openRounds ?? []).flatMap((group) =>
        group.sources.filter((source) => !view.sources.some((own) => own.id === source.id)),
      ),
    ],
    viewerLogin,
  );
  const showsInWorkspace = (source: ReviewSource) =>
    !folded.hidden.has(source.id) &&
    !(offerLocal && source.kind === "local" && source.state === "not-run");
  const viewed = view.items.filter((item) => item.viewed).length;

  const startTriage = async () => {
    setSendingTriage(true);
    await request({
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

  return (
    <>
      {view.current ? (
        <ReviewWritingStyleCard environmentId={environmentId} sessionId={sessionId} view={view} />
      ) : null}
      <section
        aria-label={gt`Review workspace`}
        className="flex flex-col gap-2 rounded-xl border border-border/70 bg-background p-2.5 shadow-sm"
      >
        <header className="flex items-center gap-2.5 px-1">
          <h3 className="text-sm font-semibold">
            {view.current ? gt`Review workspace` : gt`Applied work`}
          </h3>
          <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {triageButtonState?.busy
              ? gt`Triaging the reviews…`
              : reviewRoundStatusLine(
                  {
                    round: view.round,
                    sources: view.sources,
                    items: view.items,
                    allItems: view.sessionItems,
                    reviewer,
                  },
                  m,
                )}
          </p>
          {triageButtonState === null ? null : (
            <Button
              size="xs"
              disabled={!canRequest || !triageButtonState.ready || sendingTriage}
              onClick={() => void startTriage()}
            >
              <BotIcon aria-hidden="true" />
              {triageButtonState.label}
            </Button>
          )}
          {view.current ? null : (
            <Button
              size="xs"
              variant="outline"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? gt`Show` : gt`Hide`}
            </Button>
          )}
        </header>
        {collapsed ? null : (
          <>
            {view.current
              ? (openRounds ?? [])
                  .filter((group) => group.items.length > 0 || group.sources.some(showsInWorkspace))
                  .map((group) => (
                    <section
                      key={group.commitSha ?? `round-${group.number}`}
                      aria-label={gt`Review round ${{ number: group.number }}`}
                      className="flex flex-col gap-0.5 border-t border-border/60 pt-2 first:border-t-0 first:pt-0"
                    >
                      <h4 className="flex items-center gap-2 px-1 text-xs">
                        <span className="font-semibold">
                          <T>
                            Round <Var>{group.number}</Var>
                          </T>
                        </span>
                        {group.commitSha === null ? null : (
                          <span className="font-mono text-muted-foreground">
                            {group.commitSha.slice(0, 7)}
                          </span>
                        )}
                        <span className="ml-auto text-muted-foreground">
                          {reviewResolutionLabel(group.items, group.sources, m)}
                        </span>
                      </h4>
                      <ul className="flex flex-col gap-0.5">
                        {group.sources.filter(showsInWorkspace).map((source) => (
                          <ReviewSourceRow
                            key={source.id}
                            source={source}
                            environmentId={environmentId}
                            sessionId={sessionId}
                            ranOn={ranOnLabel(source.ranOn, providers)}
                            viewerLogin={viewerLogin}
                            posted={folded.postedFor.get(source.id)}
                            reRequest={reRequestFor(source)}
                            resolution={
                              source.state === "done"
                                ? reviewResolutionLabel(
                                    group.items.filter((item) =>
                                      item.sourceIds.includes(source.id),
                                    ),
                                    [source],
                                    m,
                                  )
                                : undefined
                            }
                          />
                        ))}
                      </ul>
                    </section>
                  ))
              : view.reviewHistory?.map((group) => (
                  <ReviewHistoryGroup
                    key={group.commitSha ?? `round-${group.number}`}
                    group={group}
                  >
                    <ul className="flex flex-col gap-0.5">
                      {group.sources
                        .filter(
                          (source) =>
                            source.round === view.round.round &&
                            !folded.hidden.has(source.id) &&
                            !(offerLocal && source.kind === "local" && source.state === "not-run"),
                        )
                        .map((source) => (
                          <ReviewSourceRow
                            key={source.id}
                            source={source}
                            environmentId={environmentId}
                            sessionId={sessionId}
                            ranOn={ranOnLabel(source.ranOn, providers)}
                            viewerLogin={viewerLogin}
                            posted={folded.postedFor.get(source.id)}
                            reRequest={reRequestFor(source)}
                            resolution={
                              source.state === "done"
                                ? reviewResolutionLabel(
                                    group.items.filter((item) =>
                                      item.sourceIds.includes(source.id),
                                    ),
                                    [source],
                                    m,
                                  )
                                : undefined
                            }
                          />
                        ))}
                    </ul>
                  </ReviewHistoryGroup>
                ))}
            <ul>
              {offerLocal ? (
                <ReviewLocalOfferRow
                  disabled={!canRunLocal || startingLocal}
                  onRun={() => void startLocal()}
                />
              ) : null}
            </ul>
            {view.items.length === 0 && recheck.length === 0 ? null : (
              <>
                <div className="flex items-center gap-2.5 border-t border-border/60 px-1 pt-2">
                  <p className={SECTION_LABEL}>
                    <T>Open points</T>
                  </p>
                  <span className="flex-1" />
                  <span className="text-xs text-muted-foreground">
                    {recheck.length > 0
                      ? gt`${{ count: recheck.length }} from an earlier commit · ${{ counts: reviewPointCounts({ total: view.items.length, viewed, discussed }, m) }}`
                      : reviewPointCounts({ total: view.items.length, viewed, discussed }, m)}
                  </span>
                </div>
                <ul className="flex flex-col gap-1.5">
                  {recheck.map((item) => renderPoint(item, view))}
                  {view.items.map((item) => renderPoint(item, view))}
                </ul>
                {footer}
              </>
            )}
            {actions}
          </>
        )}
      </section>
    </>
  );
}

/** Historical bodies are rendered only when opened, even in sessions with hundreds of findings. */
function ReviewHistoryItem({
  item,
  environmentId,
}: {
  item: ReviewItem;
  environmentId: EnvironmentId;
}) {
  // Open from an earlier commit: whether the new code touched it, until a recheck.
  const gt = useGT();
  const recheck = item.stale && isOpenReviewPoint(item);
  const [open, setOpen] = useState(false);
  return (
    <li>
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer text-xs">
          #{item.number} · {reviewFindingTitle(item.summary)} ·{" "}
          <span className="text-muted-foreground">
            {item.githubState === "outdated"
              ? gt`code changed`
              : recheck
                ? gt`not touched`
                : item.githubState === "resolved"
                  ? gt({ context: "review thread state" })`resolved`
                  : item.githubState === "open"
                    ? gt({ context: "review thread state" })`open`
                    : gt`not posted`}
          </span>
        </summary>
        {open ? (
          <div className="pt-2">
            {item.path ? (
              <p>
                {item.path}
                {item.line === null ? "" : `:${item.line}`}
              </p>
            ) : null}
            <ChatMarkdown
              text={item.problem}
              cwd={undefined}
              environmentId={environmentId}
              parseRawHtml
            />
            {item.conclusion ? (
              <ChatMarkdown
                text={item.conclusion}
                cwd={undefined}
                environmentId={environmentId}
                parseRawHtml
              />
            ) : null}
          </div>
        ) : null}
      </details>
    </li>
  );
}

/** Follow resolution updates until the reader explicitly chooses to expand or collapse. */
export function ReviewHistoryGroup({
  group,
  children,
}: {
  group: ReviewHistoryRound;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const fullyResolved =
    group.items.length > 0 &&
    group.items.every((item) => !isOpenReviewPoint(item)) &&
    !group.sources.some(
      (source) =>
        source.state === "reviewing" ||
        source.state === "requested" ||
        (source.kind === "local" &&
          source.state === "done" &&
          !source.failed &&
          !source.triaged &&
          source.commentCount > 0),
    );
  const gt = useGT();
  const m = useMessages();
  const open = expanded ?? !fullyResolved;
  return (
    <section
      aria-label={gt`Review round ${{ number: group.number }}`}
      className="flex flex-col gap-1 border-t border-border/60 pt-2"
    >
      <h4>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setExpanded(!open)}
          className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-start text-xs hover:bg-accent/50"
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={open ? "size-3 shrink-0 rotate-90" : "size-3 shrink-0"}
          />
          <span className="font-semibold">
            <T>
              Review round <Var>{group.number}</Var>
            </T>
            {group.commitSha === null ? null : (
              <span className="font-mono font-normal text-muted-foreground">
                {" "}
                · {group.commitSha.slice(0, 7)}
              </span>
            )}
          </span>
          <span className="ml-auto">
            {group.sources.every((source) => source.failed)
              ? gt`Failed · no review produced`
              : reviewResolutionLabel(group.items, group.sources, m)}
          </span>
        </button>
      </h4>
      {open ? children : null}
    </section>
  );
}

/** Earlier reviewed commits, newest first: who reviewed each, and what came of its points. */
export function ReviewCommitHistory({
  groups,
  environmentId,
  sessionId,
  providers,
  viewerLogin,
}: {
  groups: ReadonlyArray<ReviewHistoryRound>;
  environmentId: EnvironmentId;
  sessionId: ReviewSessionId | null;
  providers: ReadonlyArray<ServerProvider>;
  viewerLogin: string | null;
}) {
  const m = useMessages();
  return (
    <>
      {groups.toReversed().map((group) => {
        const folded = foldPostedReviews(group.sources, viewerLogin);
        return (
          <ReviewHistoryGroup key={group.commitSha ?? `round-${group.number}`} group={group}>
            <ul className="flex flex-col gap-0.5">
              {group.sources
                .filter((source) => !folded.hidden.has(source.id))
                .map((source) => (
                  <ReviewSourceRow
                    key={source.id}
                    source={source}
                    environmentId={environmentId}
                    sessionId={sessionId}
                    ranOn={ranOnLabel(source.ranOn, providers)}
                    viewerLogin={viewerLogin}
                    posted={folded.postedFor.get(source.id)}
                    resolution={
                      source.state === "done"
                        ? reviewResolutionLabel(
                            group.items.filter((item) => item.sourceIds.includes(source.id)),
                            [source],
                            m,
                          )
                        : undefined
                    }
                  />
                ))}
            </ul>
            {group.items.length === 0 ? null : (
              <ul className="flex flex-col gap-1 px-1 pb-1">
                {group.items.map((item) => (
                  <ReviewHistoryItem key={item.number} item={item} environmentId={environmentId} />
                ))}
              </ul>
            )}
          </ReviewHistoryGroup>
        );
      })}
    </>
  );
}
