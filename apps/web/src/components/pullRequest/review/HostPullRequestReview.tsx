import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  reviewHistoryRounds,
  reviewProgress,
  reviewResolutionLabel,
} from "@t3tools/client-runtime/state/review-sessions";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  PullRequestDetailView,
  PullRequestRef,
  PullRequestReviewDecision,
} from "@t3tools/contracts/pullRequest";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";
import { useEnvironmentQuery } from "~/state/query";
import { reviewSessionEnvironment } from "~/state/reviewSessions";
import { Button } from "../../ui/button";
import { ReviewProgressCard } from "./ReviewProgressCard";
import { ReviewHistoryGroup } from "./ReviewRoundCard";
import { ReviewLocalOfferRow, ReviewSourceRow } from "./ReviewSourceRow";
import { useReviewCommand } from "./useReviewCommand";

/** Uses the same GitHub normalization and round rows as chat reviews, without creating a chat. */
export function HostPullRequestReview({
  detail,
  reviewDecision,
  reference,
  environmentId,
  active,
  targetThreadId,
  onStarted,
}: {
  detail: PullRequestDetailView;
  reviewDecision?: PullRequestReviewDecision | null | undefined;
  reference: PullRequestRef;
  environmentId: EnvironmentId;
  active: boolean;
  /** The chat beside the panel; the review starts in its group when its checkout holds the PR. */
  targetThreadId: ThreadId | null;
  onStarted: (thread: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(
    reviewSessionEnvironment.host({ environmentId, input: reference }),
  );
  const canStart = useAtomValue(
    reviewSessionEnvironment.startFromPullRequest.permissionAtom(environmentId),
  );
  const start = useReviewCommand(
    reviewSessionEnvironment.startFromPullRequest,
    gt`Could not start your review`,
  );
  const [starting, setStarting] = useState(false);
  const refresh = query.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds a polling interval that refreshes the host reviews while the tab is active
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => refresh(), 30_000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);
  const run = async () => {
    if (starting) return;
    setStarting(true);
    const result = await start({
      environmentId,
      input: targetThreadId === null ? reference : { ...reference, targetThreadId },
    });
    setStarting(false);
    if (result._tag === "Success") onStarted(scopeThreadRef(environmentId, result.value.threadId));
  };
  const data = query.data;
  const viewerLogin = data?.viewerLogin ?? null;
  const authorLogin = detail.author?.login ?? null;
  const progress =
    data === null
      ? null
      : reviewProgress(
          {
            role:
              viewerLogin !== null &&
              authorLogin !== null &&
              viewerLogin.toLowerCase() !== authorLogin.toLowerCase()
                ? "reviewer"
                : "author",
            viewerLogin,
            authorLogin,
            sources: data.sources,
            items: data.items,
            checks: detail.checks,
            reviewDecision,
            headSha: detail.headSha,
          },
          m,
        );
  return (
    <div className="flex h-full flex-col gap-2.5 overflow-auto p-3">
      {progress === null ? null : <ReviewProgressCard progress={progress} />}
      <section
        aria-label={gt`Review workspace`}
        className="flex flex-col gap-2 rounded-xl border border-border/70 bg-background p-2.5 shadow-sm"
      >
        <h3 className="px-1 text-sm font-semibold">
          <T>Review workspace</T>
        </h3>
        {data === null ? (
          <div className="px-1 text-sm text-muted-foreground">
            {query.error ? (
              <>
                <p>
                  <T>Could not load reviews.</T>
                </p>
                <Button size="sm" variant="outline" onClick={query.refresh}>
                  <T>Retry</T>
                </Button>
              </>
            ) : (
              gt`Loading reviews…`
            )}
          </div>
        ) : (
          <>
            {reviewHistoryRounds(data.sources, data.items).map((group) => (
              <ReviewHistoryGroup key={group.commitSha ?? `round-${group.number}`} group={group}>
                <ul>
                  {group.sources.map((source) => (
                    <ReviewSourceRow
                      key={source.id}
                      source={source}
                      environmentId={environmentId}
                      sessionId={null}
                      ranOn={null}
                      comments={data.comments[source.id] ?? []}
                      viewerLogin={data.viewerLogin ?? null}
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
              </ReviewHistoryGroup>
            ))}
            {data.sources.length === 0 ? (
              <p className="px-1 text-sm text-muted-foreground">
                <T>No reviews requested yet.</T>
              </p>
            ) : null}
          </>
        )}
        <ul>
          <ReviewLocalOfferRow
            disabled={!canStart || starting || detail.state !== "open"}
            onRun={() => void run()}
          />
        </ul>
        <p className="px-1 text-xs text-muted-foreground">
          {starting
            ? gt`Preparing the review chat and isolated checkout…`
            : gt`Run your review creates a review chat and starts an independent review.`}
        </p>
      </section>
    </div>
  );
}
