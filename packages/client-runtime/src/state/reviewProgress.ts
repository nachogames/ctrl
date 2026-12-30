import { isMinePoint, isReviewOverview, isViewerSource } from "@t3tools/contracts/reviewSession";
import { isOpenReviewPoint, sourceNeedsTriage } from "@t3tools/shared/reviewPoints";
import type { PullRequestCheck, PullRequestReviewDecision } from "@t3tools/contracts/pullRequest";
import type { ReviewItem, ReviewRole, ReviewSource } from "@t3tools/contracts/reviewSession";
import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import { reviewHistoryRounds } from "./reviewSessionPresentation.ts";

export type ReviewGateTone = "done" | "waiting" | "blocked" | "neutral";

export interface ReviewGate {
  readonly label: string;
  readonly value: string;
  readonly tone: ReviewGateTone;
}

/** One reviewed commit: how many issues it raised first, and how many of those are still open. */
export interface ReviewProgressRound {
  readonly number: number;
  readonly commitSha: string | null;
  readonly found: number;
  readonly open: number;
}

export interface ReviewProgress {
  readonly goal: "approve" | "merge";
  readonly headline: string;
  readonly detail: string;
  readonly gates: ReadonlyArray<ReviewGate>;
  readonly rounds: ReadonlyArray<ReviewProgressRound>;
  /** Whether the issues found per round are shrinking, steady, or growing again. */
  readonly trend: string | null;
}

export interface ReviewProgressInput {
  readonly role: ReviewRole;
  readonly viewerLogin: string | null;
  readonly authorLogin: string | null;
  readonly sources: ReadonlyArray<ReviewSource>;
  readonly items: ReadonlyArray<ReviewItem>;
  /** Present once the pull request detail has loaded. */
  readonly checks?: ReadonlyArray<PullRequestCheck> | undefined;
  readonly reviewDecision?: PullRequestReviewDecision | null | undefined;
  readonly headSha?: string | null | undefined;
  /** The approval could not be read (a link opened with no summary); never shown as missing. */
  readonly approvalUnknown?: boolean | undefined;
  /** Why Re-review is offered on someone else's pull request, when it is. */
  readonly reReview?: "requested" | "head-moved" | null | undefined;
}

const SOURCE_NAMES: Record<string, string> = {
  copilot: "Copilot",
  ci: "CI",
  you: msg("you"),
  "local-review": msg("your self-review"),
};

const isOpen = isOpenReviewPoint;
const time = (source: ReviewSource) => source.submittedAt ?? source.updatedAt;

function checksGate(
  checks: ReadonlyArray<PullRequestCheck> | undefined,
  resolve: M,
): ReviewGate | null {
  if (checks === undefined) return null;
  const counted = checks.filter(
    (check) => check.status !== "skipped" && check.status !== "neutral",
  );
  if (counted.length === 0) {
    return { label: "CI", value: resolve(msg("No checks")), tone: "neutral" };
  }
  const failing = counted.filter(
    (check) =>
      check.status === "failure" ||
      check.status === "cancelled" ||
      check.status === "action-required",
  ).length;
  if (failing > 0) {
    return { label: "CI", value: resolve(msg`${{ failing }} failing`), tone: "blocked" };
  }
  if (counted.some((check) => check.status === "pending")) {
    return { label: "CI", value: resolve(msg({ context: "CI status" })`Running`), tone: "waiting" };
  }
  return { label: "CI", value: resolve(msg({ context: "CI status" })`Passing`), tone: "done" };
}

function trendOf(rounds: ReadonlyArray<ReviewProgressRound>, resolve: M): string | null {
  if (rounds.length < 2) return null;
  const first = rounds[0]!.found;
  const firstRound = rounds[0]!.number;
  const last = rounds.at(-1)!;
  const earlier = rounds.slice(0, -1);
  const peak = Math.max(...earlier.map((round) => round.found));
  if (last.found === 0) return resolve(msg`Round ${{ round: last.number }} found nothing new.`);
  if (last.found > peak && rounds.length > 2) {
    return resolve(msg`Round ${{ round: last.number }} found more than any round before it.`);
  }
  if (first > 0 && last.found < first) {
    return resolve(
      msg`Settling down: ${{ first }} in round ${{ firstRound }}, ${{ found: last.found }} in round ${{ round: last.number }}.`,
    );
  }
  return null;
}

/**
 * How close a pull request is to its goal: approval when reviewing someone else's, merging when
 * it is yours. Every number comes from GitHub's threads and reviews, never from Ctrl decisions.
 */
export function reviewProgress(input: ReviewProgressInput, resolve: M = mSource): ReviewProgress {
  // A finding skipped before it reached GitHub was never raised, so it is not counted.
  const items = input.items.filter(
    (item) =>
      !isReviewOverview(item) && !(item.githubState === null && item.decision === "decline"),
  );
  const history = reviewHistoryRounds(input.sources, items);
  // Two commits can share a review round, so a point is counted under the commit, not the number.
  const firstRound = new Map<number, number>();
  for (const [index, round] of history.entries())
    for (const item of round.items)
      if (!firstRound.has(item.number)) firstRound.set(item.number, index);
  const rounds = history.flatMap((round, index) => {
    if (round.commitSha === null) return [];
    const found = items.filter((item) => firstRound.get(item.number) === index);
    return [
      {
        number: round.number,
        commitSha: round.commitSha,
        found: found.length,
        open: found.filter(isOpen).length,
      },
    ];
  });
  const ci = checksGate(input.checks, resolve);
  const author = input.authorLogin ?? resolve(msg("The author"));
  const running = input.sources.some(
    (source) => source.kind === "local" && source.state === "reviewing",
  );
  const untriaged = input.sources
    .filter((source) => source.kind === "local" && sourceNeedsTriage(source, input.items))
    .reduce((count, source) => count + source.commentCount, 0);

  if (input.role === "reviewer") {
    const mine = items.filter(isMinePoint);
    const mineOpen = mine.filter(isOpen);
    const changed = mineOpen.filter((item) => item.githubState === "outdated").length;
    const others = items.filter((item) => !isMinePoint(item));
    const othersOpen = others.filter(isOpen).length;
    const lastReview = [...input.sources]
      .filter(
        (source) =>
          source.state === "done" &&
          (source.kind === "local" || isViewerSource(source, input.viewerLogin)),
      )
      .sort((a, b) => time(a).localeCompare(time(b)))
      .at(-1);
    const newCode =
      lastReview?.commitSha != null &&
      input.headSha != null &&
      lastReview.commitSha !== input.headSha;
    const approved = input.sources.some(
      (source) =>
        source.verdict === "approved" &&
        isViewerSource(source, input.viewerLogin) &&
        source.commitSha === input.headSha,
    );
    const pending = input.sources.some(
      (source) => source.state === "pending" && isViewerSource(source, input.viewerLogin),
    );
    const openCount = mineOpen.length;
    const [headline, detail] = running
      ? [
          resolve(msg("Your review is running")),
          resolve(msg("Its findings come here for triage when it finishes.")),
        ]
      : untriaged > 0
        ? [
            resolve(
              msg`Triage ${plural({ untriaged }, { one: part`${{ untriaged }} finding`, other: part`${{ untriaged }} findings` })} from your review`,
            ),
            resolve(msg("Decide what to post before anything reaches GitHub.")),
          ]
        : pending
          ? [
              resolve(msg("Submit your pending review on GitHub")),
              resolve(msg("It stays invisible to the author until you submit it.")),
            ]
          : approved
            ? [
                resolve(msg("You approved")),
                resolve(
                  msg`Nothing left to do. This comes back if ${{ author }} asks again or pushes.`,
                ),
              ]
            : openCount > 0
              ? [
                  resolve(
                    msg`${plural({ openCount }, { one: part`${{ openCount }} issue`, other: part`${{ openCount }} issues` })} left before you can approve`,
                  ),
                  input.reReview === "requested"
                    ? changed > 0
                      ? resolve(
                          msg`${{ author }} asked you to look again, and changed the code under ${{ changed }} of them.`,
                        )
                      : resolve(msg`${{ author }} asked you to look again.`)
                    : newCode
                      ? changed > 0
                        ? resolve(msg`New commits since your review touch ${{ changed }} of them.`)
                        : resolve(msg("New commits since your review."))
                      : resolve(msg`Waiting for ${{ author }} to push fixes.`),
                ]
              : mine.length > 0
                ? [
                    resolve(msg("Everything you raised is resolved")),
                    newCode
                      ? resolve(msg("New commits since your review: check them, then approve."))
                      : resolve(msg("Approve on GitHub when you are happy with it.")),
                  ]
                : [
                    resolve(msg("Nothing raised yet")),
                    resolve(msg("Run your review to get an independent first look.")),
                  ];
    return {
      goal: "approve",
      headline,
      detail,
      gates: [
        {
          label: resolve(msg("Your issues")),
          value:
            mine.length === 0
              ? resolve(msg("None yet"))
              : resolve(
                  msg`${{ resolved: mine.length - mineOpen.length }} of ${{ total: mine.length }} resolved`,
                ),
          tone: mine.length === 0 ? "neutral" : mineOpen.length === 0 ? "done" : "waiting",
        },
        {
          label: resolve(msg("Others' issues")),
          value:
            others.length === 0
              ? resolve(msg({ context: "no issues" })`None`)
              : othersOpen === 0
                ? resolve(msg("All resolved"))
                : resolve(msg`${{ othersOpen }} open`),
          tone: othersOpen === 0 ? "done" : "waiting",
        },
        ...(ci === null ? [] : [ci]),
        {
          label: resolve(msg("Since your review")),
          value:
            lastReview === undefined
              ? resolve(msg("Not reviewed yet"))
              : newCode
                ? resolve(msg("New commits"))
                : resolve(msg("No new code")),
          tone: newCode ? "waiting" : "neutral",
        },
      ],
      rounds,
      trend: trendOf(rounds, resolve),
    };
  }

  const open = items.filter(isOpen);
  const openBy = [
    ...new Set(
      open.flatMap((item) =>
        item.sources.map((source) =>
          source.startsWith("human:")
            ? source.slice("human:".length)
            : resolve(SOURCE_NAMES[source] ?? source),
        ),
      ),
    ),
  ];
  const approvalKnown = input.approvalUnknown !== true;
  const needsApproval = approvalKnown && input.reviewDecision !== "approved";
  // The head the latest finished review looked at, against the pull request's head now.
  const reviewedSha = rounds.at(-1)?.commitSha ?? null;
  const since: ReadonlyArray<ReviewGate> =
    reviewedSha === null || input.headSha == null
      ? []
      : reviewedSha === input.headSha
        ? [
            {
              label: resolve(msg("Since review")),
              value: resolve(msg("No new code")),
              tone: "neutral",
            },
          ]
        : [
            {
              label: resolve(msg("Since review")),
              value: resolve(msg("New commits")),
              tone: "waiting",
            },
          ];
  const failing = ci?.tone === "blocked";
  const openCount = open.length;
  const roundCount = rounds.length;
  const names = openBy.join(", ");
  const [headline, detail] = running
    ? [
        resolve(msg("Your self-review is running")),
        resolve(msg("Its findings come here for triage when it finishes.")),
      ]
    : untriaged > 0
      ? [
          resolve(
            msg`Triage ${plural({ untriaged }, { one: part`${{ untriaged }} finding`, other: part`${{ untriaged }} findings` })} from your self-review`,
          ),
          resolve(msg("Decide what to fix before anything reaches GitHub.")),
        ]
      : openCount > 0
        ? [
            resolve(
              msg`${plural({ openCount }, { one: part`${{ openCount }} comment`, other: part`${{ openCount }} comments` })} to answer`,
            ),
            needsApproval
              ? resolve(msg`From ${{ names }}. Then it needs an approval.`)
              : resolve(msg`From ${{ names }}.`),
          ]
        : failing
          ? [resolve(msg("Fix the failing checks")), resolve(msg("Every comment is resolved."))]
          : needsApproval
            ? [resolve(msg("Waiting for an approval")), resolve(msg("Every comment is resolved."))]
            : approvalKnown
              ? [resolve(msg("Ready to merge")), resolve(msg("Approved, every comment resolved."))]
              : [
                  resolve(msg("Every comment is resolved")),
                  resolve(msg("Check its approval before merging.")),
                ];
  return {
    goal: "merge",
    headline,
    detail,
    gates: [
      {
        label: resolve(msg("Open comments")),
        value:
          openCount === 0
            ? resolve(msg({ context: "no issues" })`None`)
            : resolve(msg`${{ openCount }} open`),
        tone: open.length === 0 ? "done" : "waiting",
      },
      {
        label: resolve(msg("Approval")),
        value: !approvalKnown
          ? resolve(msg({ context: "approval state" })`Unknown`)
          : input.reviewDecision === "approved"
            ? resolve(msg("Approved"))
            : input.reviewDecision === "changes-requested"
              ? resolve(msg("Changes requested"))
              : resolve(msg({ context: "approval state" })`Not yet`),
        tone: !approvalKnown
          ? "neutral"
          : input.reviewDecision === "approved"
            ? "done"
            : input.reviewDecision === "changes-requested"
              ? "blocked"
              : "waiting",
      },
      ...(ci === null ? [] : [ci]),
      ...since,
      {
        label: resolve(msg("Resolved so far")),
        value: resolve(
          msg`${{ resolved: items.length - openCount }} across ${plural({ roundCount }, { one: part`${{ roundCount }} round`, other: part`${{ roundCount }} rounds` })}`,
        ),
        tone: "neutral",
      },
    ],
    rounds,
    trend: trendOf(rounds, resolve),
  };
}
