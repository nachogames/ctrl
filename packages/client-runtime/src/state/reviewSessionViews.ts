import {
  isActiveReviewItem,
  isReviewOverview,
  isViewerSource,
} from "@t3tools/contracts/reviewSession";
import type {
  ReviewDecision,
  ReviewItem,
  ReviewPendingRequest,
  ReviewRound,
  ReviewSessionSnapshot,
  ReviewSource,
} from "@t3tools/contracts/reviewSession";
import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";
import { isOpenReviewPoint, sourceNeedsTriage } from "@t3tools/shared/reviewPoints";

import {
  reviewHistoryRounds,
  type ReviewHistoryRound,
  reviewTriageLabel,
} from "./reviewSessionPresentation.ts";

export interface ReviewRoundView {
  readonly round: ReviewRound;
  /** The round the review is on now; older rounds start collapsed. */
  readonly current: boolean;
  readonly sources: ReadonlyArray<ReviewSource>;
  readonly items: ReadonlyArray<ReviewItem>;
  readonly reviewHistory?: ReadonlyArray<ReviewHistoryRound>;
  readonly history?: ReadonlyArray<ReviewItem>;
  /** Every point of the review, so a review's triage can see what it raised in any round. */
  readonly sessionItems?: ReadonlyArray<ReviewItem>;
  /** The action the review's chat is working on, for busy states shared by every client. */
  readonly pendingRequest?: ReviewPendingRequest | null;
}

/**
 * Rounds newest first. A point is listed under the latest round that raised it; the
 * current round shows only points raised again since it opened.
 */
export function reviewRoundViews(snapshot: ReviewSessionSnapshot): ReadonlyArray<ReviewRoundView> {
  const { session } = snapshot;
  const history = reviewHistoryRounds(snapshot.sources, snapshot.items);
  return snapshot.rounds.map((round) => {
    const current = round.round === session.round && session.phase !== "done";
    return {
      round,
      current,
      sessionItems: snapshot.items,
      pendingRequest: session.pendingRequest ?? null,
      reviewHistory: history.filter((group) =>
        group.sources.some((source) => source.round === round.round),
      ),
      sources: snapshot.sources.filter((source) => source.round === round.round),
      // The current round's history also holds points still open from earlier rounds; they are
      // listed with its open points until a recheck or your decision brings them into it.
      history: current
        ? snapshot.items.filter(
            (item) =>
              (item.lastSeenRound === round.round ||
                (item.lastSeenRound < round.round && isOpenReviewPoint(item))) &&
              !isReviewOverview(item) &&
              !isActiveReviewItem(item),
          )
        : [],
      items: snapshot.items.filter(
        (item) =>
          item.lastSeenRound === round.round &&
          !isReviewOverview(item) &&
          (!current || isActiveReviewItem(item)),
      ),
    };
  });
}

/** Whose thread a point's reply goes to, or null when it has no GitHub thread. */
export function replyTarget(
  item: Pick<ReviewItem, "githubThreadIds" | "sources">,
  resolve: M = mSource,
): string | null {
  if (item.githubThreadIds.length === 0) return null;
  const human = item.sources.find((name) => name.startsWith("human:"));
  if (human !== undefined) return human.slice("human:".length);
  // oxlint-disable-next-line t3code/no-untranslated-copy -- product name, stays English
  if (item.sources.includes("copilot")) return "Copilot";
  return resolve(msg({ context: "who a reply goes to" })`the thread`);
}

/** "Run your review" is offered while the current round collects and has no local run. */
export function offersLocalReview(view: ReviewRoundView): boolean {
  return (
    view.current &&
    view.round.state === "collecting" &&
    !view.sources.some((source) => source.kind === "local" && source.state !== "not-run")
  );
}

/** Marks a draft the agent wrote after the reader opened the point. */
export function draftUpdateLabel(
  item: Pick<ReviewItem, "draftReplyRevision" | "draftReplyBy">,
  seenRevision: number,
  resolve: M = mSource,
): string | null {
  return item.draftReplyBy === "agent" && item.draftReplyRevision > seenRevision
    ? resolve(msg("Updated from chat"))
    : null;
}

const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (key) => (a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key],
      )
    );
  }
  return false;
};

/**
 * Whether a point the subscription sent again is unchanged. Every review change re-sends the
 * whole snapshot as new objects, so rows compare by value to skip re-rendering the rest.
 */
/**
 * The round's live points not written in `style`, the selected writing style: the Review tab
 * offers to rewrite them. Raw feedback triage has not explained yet has nothing to rewrite.
 */
export function pointsToRestyle(
  view: Pick<ReviewRoundView, "current" | "round" | "items">,
  style: string,
): ReadonlyArray<ReviewItem> {
  if (!view.current || view.round.state !== "collecting") return [];
  return view.items.filter(
    (item) =>
      (item.writeup?.trim() || item.solution.trim()) !== "" &&
      (item.writeupStyle ?? null) !== style,
  );
}

export function sameReviewItem(a: ReviewItem, b: ReviewItem): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as Array<keyof ReviewItem>;
  return keys.length === Object.keys(b).length && keys.every((key) => sameValue(a[key], b[key]));
}

/**
 * The round header's Triage button, from the review's state alone: busy while a triage request's
 * run is queued or running, ready for every finished review with something still open, shown
 * disabled until a review is in, and gone once nothing waits.
 */
export function triageButton(
  view: ReviewRoundView,
  items: ReadonlyArray<ReviewItem>,
  pendingRequest: ReviewPendingRequest | null | undefined,
  resolve: M = mSource,
): { readonly label: string; readonly busy: boolean; readonly ready: boolean } | null {
  if (!view.current || view.round.state !== "collecting") return null;
  if (pendingRequest?.tag === "triage") {
    return { label: resolve(msg("Triaging…")), busy: true, ready: false };
  }
  const untriaged = view.sources.filter((source) => sourceNeedsTriage(source, items));
  const recheck = (view.history ?? []).filter(
    (item) => item.stale && isOpenReviewPoint(item),
  ).length;
  if (recheck > 0) {
    return {
      label: resolve(msg`Recheck ${{ recheck }} against the new code`),
      busy: false,
      ready: true,
    };
  }
  const label = reviewTriageLabel(untriaged.length, resolve);
  if (label !== null) return { label, busy: false, ready: true };
  return view.sources.some((source) => source.state === "done")
    ? null
    : { label: resolve(msg({ context: "verb, button" })`Triage`), busy: false, ready: false };
}

/** A rewrite the user asked for is pending until the draft is written again. */
export function rewritePending(requestedAtRevision: number | null, revision: number): boolean {
  return requestedAtRevision !== null && revision === requestedAtRevision;
}

/**
 * What a click on the Fix/Decline toggle decides. The toggle shows Claude's call pressed while the
 * point needs a call, so clicking that pressed value makes it the user's decision; clicking the
 * user's own pressed decision hands the point back to Claude's call. Null sends nothing.
 */
export function toggledDecision(
  item: Pick<ReviewItem, "decision" | "suggestedDecision">,
  next: ReadonlyArray<string>,
): ReviewDecision | null {
  const value = next[0];
  if (value === "fix" || value === "decline") return value;
  if (item.decision !== "needs-call") return "needs-call";
  return item.suggestedDecision;
}

/** The Apply confirmation's list. Every line is something apply does, or a promise it keeps. */
export function reviewApplyLines(
  summary: {
    readonly fixes: ReadonlyArray<number>;
    readonly replies: number;
    readonly resolves: number;
    readonly findings: number;
  },
  resolve: M = mSource,
): ReadonlyArray<string> {
  const { replies, resolves, findings } = summary;
  const lines: Array<string> = [];
  if (summary.fixes.length > 0) {
    const numbers = summary.fixes.map((number) => `#${number}`).join(" ");
    lines.push(
      resolve(msg`Fix ${{ numbers }}, run the checks, then commit and push. Never a force push.`),
    );
  }
  if (replies > 0) {
    lines.push(
      resolve(
        msg`Reply to ${plural({ replies }, { one: part`${{ replies }} thread`, other: part`${{ replies }} threads` })} with the drafts you approved.`,
      ),
    );
  }
  lines.push(
    findings > 0
      ? resolve(
          msg`Post your review as a record: its ${{ findings }} findings and what was decided for each.`,
        )
      : resolve(msg("Post your review as a record of what was decided.")),
  );
  if (resolves > 0) {
    lines.push(
      resolve(
        msg`Resolve ${plural({ resolves }, { one: part`${{ resolves }} thread`, other: part`${{ resolves }} threads` })} (yours, Copilot's and Claude's). Human threads only get a reply.`,
      ),
    );
  }
  return lines;
}

/**
 * Your GitHub review that Ctrl posted from your local review is that same review, posted: each
 * round lists the local row once, notes it was posted, and hides the GitHub copy. A review you
 * wrote straight on GitHub stays its own row.
 */
export function foldPostedReviews(
  sources: ReadonlyArray<ReviewSource>,
  viewerLogin: string | null,
): { readonly hidden: ReadonlySet<string>; readonly postedFor: ReadonlyMap<string, ReviewSource> } {
  const hidden = new Set<string>();
  const postedFor = new Map<string, ReviewSource>();
  const time = (source: ReviewSource) => source.submittedAt ?? source.updatedAt;
  for (const round of new Set(sources.map((source) => source.round))) {
    const local = sources.findLast(
      (source) => source.round === round && source.kind === "local" && source.state !== "not-run",
    );
    if (local === undefined) continue;
    const posted = sources.filter(
      (source) =>
        source.round === round && source.posted === true && isViewerSource(source, viewerLogin),
    );
    if (posted.length === 0) continue;
    for (const source of posted) hidden.add(source.id);
    postedFor.set(
      local.id,
      posted.reduce((latest, source) => (time(source) > time(latest) ? source : latest)),
    );
  }
  return { hidden, postedFor };
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/**
 * GitHub's comment hunk runs from the top of the diff hunk down to the commented line, which on
 * a new file is the whole file. Keep the last `keep` lines, ending at the comment, and rewrite
 * the header so their line numbers stay right.
 */
export function trimReviewExcerpt(excerpt: string, keep = 8): string {
  const lines = excerpt.replace(/\n+$/, "").split("\n");
  const header = HUNK_HEADER.exec(lines[0] ?? "");
  if (header === null) return lines.slice(-keep).join("\n");
  const body = lines.slice(1);
  if (body.length <= keep) return excerpt;
  const counts = (part: ReadonlyArray<string>) => ({
    old: part.filter((line) => !line.startsWith("+") && !line.startsWith("\\")).length,
    new: part.filter((line) => !line.startsWith("-") && !line.startsWith("\\")).length,
  });
  const skipped = counts(body.slice(0, -keep));
  const kept = body.slice(-keep);
  const shown = counts(kept);
  const oldStart = Number(header[1]) + skipped.old;
  const newStart = Number(header[2]) + skipped.new;
  return [`@@ -${oldStart},${shown.old} +${newStart},${shown.new} @@${header[3]}`, ...kept].join(
    "\n",
  );
}
