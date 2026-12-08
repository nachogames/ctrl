import {
  isActiveReviewItem,
  isMinePoint,
  isOpenReviewPoint,
  isReviewOverview,
  isViewerSource,
  reviewerAction,
  reviewerPointKind,
  sourceNeedsTriage,
} from "@t3tools/contracts";
import type {
  ReviewerAction,
  ReviewerPointKind,
  ReviewVerdict,
  ReviewDecision,
  ReviewItem,
  ReviewRound,
  ReviewRoundState,
  ReviewSessionSnapshot,
  ReviewSource,
} from "@t3tools/contracts";
import { mFallback, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

const DECISION_LABELS: Record<ReviewDecision, string> = {
  "needs-call": msg("Needs a call"),
  fix: msg("Fix"),
  decline: msg("Decline"),
};

const shortSha = (sha: string | null) => (sha === null ? "" : sha.slice(0, 7));

/** What each choice does on someone else's pull request, as the panel names it. */
export const REVIEWER_ACTION_LABELS: Record<ReviewerAction, string> = {
  post: msg("Post"),
  reply: msg("+1 on their thread"),
  comment: msg("Post my own"),
  resolve: msg("Resolve"),
  "keep-open": msg("Keep open"),
  skip: msg("Skip"),
};

export function reviewDecisionLabel(decision: ReviewDecision, resolve: M = mFallback): string {
  return resolve(DECISION_LABELS[decision]);
}

/**
 * A decision's label: on your own pull request Fix or Decline; on someone else's, the action it
 * takes on the point (`kind` non-null), such as Post, +1 on their thread or Keep open.
 */
export function pointDecisionLabel(
  item: Pick<ReviewItem, "sources" | "round" | "githubThreadIds" | "decision" | "postAs">,
  decision: ReviewDecision,
  session: { readonly round: number } | null,
  reviewer: boolean,
  resolve: M = mFallback,
): string {
  const action =
    reviewer && session !== null ? reviewerAction(item, session.round, decision) : null;
  return resolve(action === null ? DECISION_LABELS[decision] : REVIEWER_ACTION_LABELS[action]);
}

/** A point's reviewer kind on someone else's pull request, or null on your own. */
export function pointKindFor(
  item: Pick<ReviewItem, "sources" | "round" | "githubThreadIds">,
  session: { readonly round: number } | null,
  reviewer: boolean,
): ReviewerPointKind | null {
  return reviewer && session !== null ? reviewerPointKind(item, session.round) : null;
}

const VERDICT_LABELS: Record<ReviewVerdict, string> = {
  approved: msg("Approved"),
  "changes-requested": msg("Changes requested"),
  commented: msg("Commented"),
};

/** What a point's pill shows: the user's decision, else Claude's call. */
export function effectiveDecision(
  item: Pick<ReviewItem, "decision" | "suggestedDecision">,
): "fix" | "decline" | null {
  return item.decision === "needs-call" ? item.suggestedDecision : item.decision;
}

/**
 * `viewerLogin` names the person using Ctrl: their GitHub reviews read as theirs, and one Ctrl
 * posted from their local review reads as that review, posted.
 */
export function reviewSourceTitle(
  source: Pick<ReviewSource, "kind" | "author" | "posted">,
  viewerLogin: string | null = null,
  resolve: M = mFallback,
): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- product name, stays English
  if (source.kind === "copilot") return "Copilot";
  if (source.kind === "local") return resolve(msg("Your review"));
  if (isViewerSource(source, viewerLogin)) {
    return source.posted
      ? resolve(msg("Your review · posted"))
      : resolve(msg({ context: "the person using the app, as a review's author" })`You`);
  }
  return source.author ?? resolve(msg("A reviewer"));
}

/** The short state at the end of a review's row. */
export function reviewSourceStateLabel(
  source: Pick<ReviewSource, "kind" | "state" | "commentCount" | "failed">,
  resolve: M = mFallback,
): string {
  if (source.failed) return resolve(msg({ context: "review state" })`Failed`);
  const count = source.commentCount;
  switch (source.state) {
    case "pending":
      return resolve(msg({ context: "review state" })`Pending`);
    case "done":
      return source.kind === "local"
        ? resolve(
            msg`${plural({ count }, { one: part`${{ count }} finding`, other: part`${{ count }} findings` })}`,
          )
        : resolve(
            msg`${plural({ count }, { one: part`${{ count }} comment`, other: part`${{ count }} comments` })}`,
          );
    case "reviewing":
      return source.kind === "local"
        ? resolve(msg({ context: "review state" })`Running…`)
        : resolve(msg({ context: "review state" })`Reviewing…`);
    case "requested":
      return resolve(msg({ context: "review state" })`Requested`);
    case "not-run":
      return resolve(msg({ context: "review state" })`Not run`);
  }
}

/** The second line of a review's row. `ranOnLabel` is the provider and model a local run used. */
export function reviewSourceDetail(
  source: Pick<
    ReviewSource,
    "kind" | "state" | "commentCount" | "commitSha" | "failed" | "verdict"
  >,
  ranOnLabel: string | null,
  resolve: M = mFallback,
): string {
  const sha = shortSha(source.commitSha);
  const count = source.commentCount;
  if (source.failed) return resolve(msg`Could not review ${{ sha }}`);
  if (source.kind === "local") {
    if (source.state === "reviewing") return resolve(msg("Running in its own chat"));
    return ranOnLabel === null
      ? resolve(
          msg`Ran in its own chat · ${{ sha }} · ${plural({ count }, { one: part`${{ count }} finding`, other: part`${{ count }} findings` })}`,
        )
      : resolve(
          msg`Ran on ${{ ranOn: ranOnLabel }} · ${{ sha }} · ${plural({ count }, { one: part`${{ count }} finding`, other: part`${{ count }} findings` })}`,
        );
  }
  if (source.state === "pending") {
    return resolve(
      msg`Pending on GitHub · ${plural({ count }, { one: part`${{ count }} comment`, other: part`${{ count }} comments` })} · open the pull request to submit`,
    );
  }
  if (source.state === "done") {
    return source.verdict == null || source.verdict === "commented"
      ? resolve(
          msg`Reviewed ${{ sha }} · ${plural({ count }, { one: part`${{ count }} comment`, other: part`${{ count }} comments` })} on GitHub`,
        )
      : resolve(
          msg`Reviewed ${{ sha }} · ${plural({ count }, { one: part`${{ count }} comment`, other: part`${{ count }} comments` })} on GitHub · ${{ verdict: resolve(VERDICT_LABELS[source.verdict]) }}`,
        );
  }
  if (source.state === "not-run") return resolve(msg("Was asked, then the request was withdrawn"));
  return resolve(msg("Requested on GitHub"));
}

/** Live status of a point while its round applies, and what was done once it has. */
export function reviewApplyBadges(
  item: Pick<ReviewItem, "decision" | "applyState" | "githubThreadIds">,
  roundState: ReviewRoundState,
  resolve: M = mFallback,
): ReadonlyArray<string> {
  if (roundState === "collecting") return [];
  const fix = item.decision === "fix";
  const threads = item.githubThreadIds.length > 0;
  const fixed = () => resolve(msg({ context: "review point status" })`Fixed`);
  const replied = () => resolve(msg({ context: "review point status" })`Replied`);
  const declined = () => resolve(msg({ context: "review point status" })`Declined`);
  switch (item.applyState) {
    case "pending":
      return roundState === "applied"
        ? [
            item.decision === "decline"
              ? declined()
              : resolve(msg({ context: "review point status" })`Not applied`),
          ]
        : [resolve(msg({ context: "review point status" })`Waiting`)];
    case "working":
      return [
        fix
          ? resolve(msg({ context: "review point status" })`Fixing…`)
          : resolve(msg({ context: "review point status" })`Replying…`),
      ];
    case "fixed":
      return [fixed()];
    case "replied":
      return [...(fix ? [fixed()] : []), ...(threads ? [replied()] : fix ? [] : [declined()])];
    case "resolved":
      return [
        ...(fix ? [fixed()] : []),
        replied(),
        resolve(msg({ context: "review point status" })`Resolved`),
      ];
  }
}

const joinNames = (names: ReadonlyArray<string>, resolve: M) =>
  names.length <= 1
    ? (names[0] ?? "")
    : resolve(
        msg({
          context: "list of reviewer names",
        })`${{ first: names.slice(0, -1).join(", ") }} and ${{ last: names[names.length - 1]! }}`,
      );

const sentenceName = (source: Pick<ReviewSource, "kind" | "author" | "posted">, resolve: M) =>
  source.kind === "local"
    ? resolve(msg({ context: "in a sentence" })`your review`)
    : reviewSourceTitle(source, null, resolve);

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The line beside a round's title. */
export function reviewRoundStatusLine(
  input: {
    readonly round: ReviewRound;
    readonly sources: ReadonlyArray<ReviewSource>;
    readonly items: ReadonlyArray<Pick<ReviewItem, "number" | "applyState">>;
    /** Every point of the review, so a review whose points are all settled is not "ready". */
    readonly allItems?:
      | ReadonlyArray<Pick<ReviewItem, "sourceIds" | "githubState" | "decision" | "applyState">>
      | undefined;
    /** Reviewing someone else's pull request: an applied round is a pending review, not a push. */
    readonly reviewer?: boolean;
  },
  resolve: M = mFallback,
): string {
  const { round, items } = input;
  const sources = input.sources.filter((source) => source.round === round.round);
  const name = (source: ReviewSource) => sentenceName(source, resolve);
  if (round.state === "applied" && input.reviewer === true) {
    const posted = items.filter((item) => item.applyState === "replied").length;
    const resolved = items.filter((item) => item.applyState === "resolved").length;
    return resolve(
      msg`Posted to your pending review · ${plural({ posted }, { one: part`${{ posted }} comment`, other: part`${{ posted }} comments` })} · ${{ resolved }} resolved`,
    );
  }
  if (round.state === "applied") {
    const replies = items.filter(
      (item) => item.applyState === "replied" || item.applyState === "resolved",
    ).length;
    const resolved = items.filter((item) => item.applyState === "resolved").length;
    return resolve(
      msg`Applied · pushed ${{ sha: shortSha(round.appliedSha) }} · ${plural({ replies }, { one: part`${{ replies }} reply`, other: part`${{ replies }} replies` })} · ${{ resolved }} resolved`,
    );
  }
  if (round.state === "applying") {
    const working = items.find((item) => item.applyState === "working");
    if (input.reviewer === true) {
      return working === undefined
        ? resolve(msg("Preparing your pending review…"))
        : resolve(msg`Preparing your pending review: working on #${{ number: working.number }}…`);
    }
    return working === undefined
      ? resolve(msg("Applying…"))
      : resolve(msg`Applying: working on #${{ number: working.number }}…`);
  }
  const ready = sources.filter((source) =>
    input.allItems === undefined
      ? source.state === "done" && !source.triaged
      : sourceNeedsTriage(source, input.allItems),
  );
  const waiting = sources.filter(
    (source) => source.state === "reviewing" || source.state === "requested",
  );
  if (ready.length > 0) {
    const readyNames = [...new Set(ready.map(name))];
    const count = readyNames.length;
    const who = capitalized(joinNames(readyNames, resolve));
    const inLine = resolve(
      msg`${plural({ count }, { one: part`${{ who }} is in.`, other: part`${{ who }} are in.` })}`,
    );
    return waiting.length > 0
      ? resolve(msg`${{ inLine }} Waiting for ${{ names: joinNames(waiting.map(name), resolve) }}…`)
      : resolve(msg`${{ inLine }} Ready to triage.`);
  }
  const triaged = sources.filter((source) => source.triaged);
  if (triaged.length > 0) {
    return resolve(msg`Triaged ${{ names: joinNames(triaged.map(name), resolve) }}`);
  }
  return waiting.length > 0 || sources.length === 0
    ? resolve(msg("Waiting for reviews"))
    : resolve(msg("No reviews yet"));
}

/** The Triage button covers every finished, untriaged review of the round. */
export function reviewTriageLabel(untriaged: number, resolve: M = mFallback): string | null {
  if (untriaged === 0) return null;
  if (untriaged === 1) return resolve(msg({ context: "verb, button" })`Triage`);
  if (untriaged === 2) return resolve(msg("Triage both"));
  return resolve(msg`Triage all ${{ count: untriaged }}`);
}

export function reviewPointCounts(
  input: {
    readonly total: number;
    readonly viewed: number;
    readonly discussed: number;
  },
  resolve: M = mFallback,
): string {
  const { total, viewed, discussed } = input;
  return resolve(
    msg`${plural({ total }, { one: part`${{ total }} point`, other: part`${{ total }} points` })} · ${{ viewed }} viewed · ${{ discussed }} discussed`,
  );
}

/** After a point is viewed, the next unviewed one opens: later numbers first, then from the top. */
export function nextUnviewedNumber(
  items: ReadonlyArray<Pick<ReviewItem, "number" | "viewed">>,
  after: number,
): number | null {
  const unviewed = items.filter((item) => !item.viewed).map((item) => item.number);
  return unviewed.find((number) => number > after) ?? unviewed[0] ?? null;
}

/** The current round's points, as the panel lists them. */
export function liveRoundItems(
  snapshot: Pick<ReviewSessionSnapshot, "items">,
  round: number,
): ReadonlyArray<ReviewItem> {
  return snapshot.items.filter((item) => item.lastSeenRound === round && isActiveReviewItem(item));
}

/** What the Apply confirmation lists. Human threads get a reply but are never resolved. */
export function reviewApplySummary(
  items: ReadonlyArray<Pick<ReviewItem, "number" | "decision" | "githubThreadIds" | "sources">>,
  sources: ReadonlyArray<Pick<ReviewSource, "kind" | "round" | "commentCount">>,
  round: number,
): { fixes: ReadonlyArray<number>; replies: number; resolves: number; findings: number } {
  const threaded = items.filter((item) => item.githubThreadIds.length > 0);
  return {
    fixes: items.filter((item) => item.decision === "fix").map((item) => item.number),
    replies: threaded.length,
    resolves: threaded.filter((item) => !item.sources.some((name) => name.startsWith("human:")))
      .length,
    findings: sources
      .filter((source) => source.kind === "local" && source.round === round)
      .reduce((sum, source) => sum + source.commentCount, 0),
  };
}

/** Compact labels omit Markdown delimiters; the expanded body retains its formatting. */
export const reviewFindingTitle = (summary: string): string =>
  summary
    .replace(/^#{1,6}\s+/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1");

export interface ReviewHistoryRound {
  readonly number: number;
  /** The commit this round's reviews looked at; null while nothing on it has finished. */
  readonly commitSha: string | null;
  readonly sources: ReadonlyArray<ReviewSource>;
  readonly items: ReadonlyArray<ReviewItem>;
}

/**
 * One round per reviewed commit, in the order the commits were first reviewed, whether the
 * review came from GitHub or ran in Ctrl. A commit takes the number of the earliest review round
 * that reviewed it. A failed run joins the next finished review; a review still requested or
 * running joins the latest commit when it belongs to that round, or waits under its own round.
 */
export function reviewHistoryRounds(
  sources: ReadonlyArray<ReviewSource>,
  items: ReadonlyArray<ReviewItem>,
): ReadonlyArray<ReviewHistoryRound> {
  const time = (source: ReviewSource) => source.submittedAt ?? source.updatedAt;
  const ordered = [...sources].sort(
    (a, b) => time(a).localeCompare(time(b)) || a.id.localeCompare(b.id),
  );
  const groups: Array<{ commitSha: string | null; number: number; sources: ReviewSource[] }> = [];
  let waiting: ReviewSource[] = [];
  for (const source of ordered) {
    if (source.state !== "done" || source.failed || source.commitSha === null) {
      waiting.push(source);
      continue;
    }
    let group = groups.find((candidate) => candidate.commitSha === source.commitSha);
    if (group === undefined) {
      group = { commitSha: source.commitSha, number: source.round, sources: [] };
      groups.push(group);
    }
    group.number = Math.min(group.number, source.round);
    group.sources.push(...waiting, source);
    waiting = [];
  }
  const last = groups.at(-1);
  const lastRound =
    last === undefined ? 0 : Math.max(...last.sources.map((source) => source.round));
  last?.sources.push(...waiting.filter((source) => source.round <= lastRound));
  const ahead = waiting.filter((source) => source.round > lastRound);
  if (ahead.length > 0) {
    groups.push({
      commitSha: null,
      number: Math.min(...ahead.map((source) => source.round)),
      sources: ahead,
    });
  }
  return groups.map((group) => {
    const ids = new Set(group.sources.map((source) => source.id));
    return {
      number: group.number,
      commitSha: group.commitSha,
      sources: group.sources,
      items: items.filter(
        (item) => !isReviewOverview(item) && item.sourceIds.some((id) => ids.has(id)),
      ),
    };
  });
}

/** What is left of a round's points: GitHub resolution, or Ctrl's apply for unposted ones. */
export function reviewResolutionLabel(
  items: ReadonlyArray<ReviewItem>,
  sources: ReadonlyArray<ReviewSource> = [],
  resolve: M = mFallback,
): string {
  // Local submissions contain raw findings before triage creates normalized points.
  const awaitingTriage = sources
    .filter((source) => source.kind === "local" && sourceNeedsTriage(source, items))
    .reduce((count, source) => count + source.commentCount, 0);
  if (awaitingTriage > 0) {
    const pending = resolve(
      msg`${plural({ awaitingTriage }, { one: part`${{ awaitingTriage }} finding awaiting triage`, other: part`${{ awaitingTriage }} findings awaiting triage` })}`,
    );
    return items.length === 0
      ? pending
      : `${reviewResolutionLabel(items, [], resolve)} · ${pending}`;
  }
  if (items.length === 0) return resolve(msg("No findings"));
  // A point with no GitHub thread is done once fixed or declined, not only when resolved.
  const resolved = items.filter((item) => !isOpenReviewPoint(item)).length;
  return resolved === items.length
    ? resolve(msg`All resolved · ${{ resolved }}/${{ total: items.length }}`)
    : resolve(msg`${{ open: items.length - resolved }} open · ${{ resolved }} resolved`);
}

/**
 * What to submit on GitHub after a reviewer round: request changes when anything was posted or
 * kept open, approve when every follow-up resolved and nothing new was posted.
 */
export function suggestedReviewVerdict(
  items: ReadonlyArray<
    Pick<ReviewItem, "decision" | "sources" | "round" | "githubThreadIds" | "postAs">
  >,
  sessionRound: number,
): "request-changes" | "approve" {
  const open = items.some((item) => {
    if (!isMinePoint(item)) return false;
    const action = reviewerAction(item, sessionRound);
    return action !== null && action !== "skip" && action !== "resolve";
  });
  return open ? "request-changes" : "approve";
}

/** The reviewer confirmation: what goes into the pending review, and what never happens. */
export function reviewerApplyLines(
  items: ReadonlyArray<
    Pick<ReviewItem, "decision" | "sources" | "round" | "githubThreadIds" | "postAs">
  >,
  sessionRound: number,
  resolve: M = mFallback,
): ReadonlyArray<string> {
  const count: Record<ReviewerAction, number> = {
    post: 0,
    reply: 0,
    comment: 0,
    resolve: 0,
    "keep-open": 0,
    skip: 0,
  };
  for (const item of items) {
    const action = reviewerAction(item, sessionRound);
    if (action !== null) count[action] += 1;
  }
  const comments = count.post + count.comment;
  const replies = count.reply;
  const followUps = count["keep-open"];
  const resolves = count.resolve;
  const lines: Array<string> = [];
  if (comments > 0) {
    lines.push(
      resolve(
        msg`Post ${plural({ comments }, { one: part`${{ comments }} new comment`, other: part`${{ comments }} new comments` })}.`,
      ),
    );
  }
  if (replies > 0) {
    lines.push(
      resolve(
        msg`Reply +1 on ${plural({ replies }, { one: part`${{ replies }} thread`, other: part`${{ replies }} threads` })} someone else already raised.`,
      ),
    );
  }
  if (followUps > 0) {
    lines.push(
      resolve(
        msg`Follow up on ${plural({ followUps }, { one: part`${{ followUps }} thread`, other: part`${{ followUps }} threads` })} of yours that still need work.`,
      ),
    );
  }
  if (resolves > 0) {
    lines.push(
      resolve(
        msg`Resolve ${plural({ resolves }, { one: part`${{ resolves }} thread`, other: part`${{ resolves }} threads` })} of yours that are fixed.`,
      ),
    );
  }
  lines.push(
    resolve(
      msg(
        "Everything goes into your pending review on GitHub. Nothing is submitted, and no code is changed.",
      ),
    ),
  );
  return lines;
}

/** Badges on a reviewer point while its pending review is prepared, and once it is. */
export function reviewerApplyBadges(
  item: Pick<ReviewItem, "applyState">,
  action: ReviewerAction | null,
  roundState: ReviewRoundState,
  resolve: M = mFallback,
): ReadonlyArray<string> {
  if (roundState === "collecting" || action === null) return [];
  switch (item.applyState) {
    case "pending":
      if (action === "skip") return [resolve(msg({ context: "review point status" })`Skipped`)];
      return roundState === "applied"
        ? [resolve(msg({ context: "review point status" })`Not posted`)]
        : [resolve(msg({ context: "review point status" })`Waiting`)];
    case "working":
      return [
        action === "resolve"
          ? resolve(msg({ context: "review point status" })`Resolving…`)
          : resolve(msg({ context: "review point status" })`Posting…`),
      ];
    case "fixed":
    case "replied":
      return [
        action === "reply"
          ? resolve(msg({ context: "review point status" })`+1 posted`)
          : action === "keep-open"
            ? resolve(msg({ context: "review point status" })`Followed up`)
            : resolve(msg({ context: "review point status" })`Posted`),
      ];
    case "resolved":
      return [resolve(msg({ context: "review point status" })`Resolved`)];
  }
}

/** The note on your local review's row once Ctrl posted it to GitHub. */
export function postedReviewNote(
  posted: Pick<ReviewSource, "state" | "verdict">,
  resolve: M = mFallback,
): string {
  if (posted.state === "pending") return resolve(msg("Pending on GitHub"));
  return posted.verdict == null || posted.verdict === "commented"
    ? resolve(msg("Posted to GitHub"))
    : resolve(msg`Posted to GitHub · ${{ verdict: resolve(VERDICT_LABELS[posted.verdict]) }}`);
}

/** GitHub takes Copilot's request under its app login, not the name it reviews as. */
const COPILOT_REVIEWER = "copilot-pull-request-reviewer[bot]";

/**
 * Who a finished GitHub review can be asked to look again, on your own pull request.
 * Null while they are already asked, or for your own and local reviews.
 */
export function reRequestReviewer(
  source: ReviewSource,
  input: {
    readonly viewerLogin: string | null;
    readonly reviewer: boolean;
    /** Every source of the session: a request still open anywhere means they are asked. */
    readonly sources: ReadonlyArray<ReviewSource>;
  },
): { readonly id: string; readonly kind: "user" } | null {
  if (input.reviewer || source.state !== "done" || source.author === null) return null;
  // GitHub takes only Copilot among apps as a requested reviewer.
  if (source.kind === "local" || (source.isBot && source.kind !== "copilot")) return null;
  const login = source.author.toLowerCase();
  if (input.viewerLogin !== null && login === input.viewerLogin.toLowerCase()) return null;
  const asked = input.sources.some(
    (other) =>
      other.kind === source.kind &&
      (other.state === "requested" || other.state === "reviewing") &&
      (source.kind === "copilot" || other.author?.toLowerCase() === login),
  );
  if (asked) return null;
  return { id: source.kind === "copilot" ? COPILOT_REVIEWER : source.author, kind: "user" };
}

/**
 * The newest finished review by the same reviewer: a re-request stays answered-for until it
 * changes, since GitHub's open request is not stored for a reviewer who already reviewed.
 */
export function latestReviewBy(
  source: ReviewSource,
  sources: ReadonlyArray<ReviewSource>,
): string | null {
  const login = source.author?.toLowerCase() ?? null;
  return (
    sources
      .filter(
        (other) =>
          other.kind === source.kind &&
          other.state === "done" &&
          (source.kind === "copilot" || other.author?.toLowerCase() === login),
      )
      .map((other) => ({ id: other.id, at: other.submittedAt ?? other.updatedAt }))
      .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
      .at(-1)?.id ?? null
  );
}

/**
 * Splits the reviewed commits between the workspace and History. The workspace keeps the latest
 * reviewed commit, the next round's reviews still waiting, and every earlier commit with anything
 * open or a review waiting for triage. A finished review has no workspace.
 */
export function reviewWorkspaceRounds(
  commits: ReadonlyArray<ReviewHistoryRound>,
  live: boolean,
): {
  readonly open: ReadonlyArray<ReviewHistoryRound>;
  readonly earlier: ReadonlyArray<ReviewHistoryRound>;
} {
  if (!live) return { open: [], earlier: commits };
  const latest = commits.findLast((group) => group.commitSha !== null);
  const settled = (group: ReviewHistoryRound) =>
    group.items.every((item) => !isOpenReviewPoint(item)) &&
    group.sources.every(
      (source) =>
        source.state !== "reviewing" &&
        source.state !== "requested" &&
        source.state !== "pending" &&
        !(source.kind === "local" && sourceNeedsTriage(source, group.items)),
    );
  const open = commits.filter(
    (group) => group === latest || group.commitSha === null || !settled(group),
  );
  return { open, earlier: commits.filter((group) => !open.includes(group)) };
}
