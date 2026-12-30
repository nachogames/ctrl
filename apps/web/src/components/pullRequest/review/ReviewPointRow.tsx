import {
  reviewFindingTitle,
  effectiveDecision,
  REVIEWER_ACTION_LABELS,
  reviewApplyBadges,
  reviewDecisionLabel,
  reviewerApplyBadges,
} from "@t3tools/client-runtime/state/review-sessions";
import type { EnvironmentId, ReviewSessionId } from "@t3tools/contracts/baseSchemas";
import {
  reviewerAction,
  reviewerPointKind,
  type ReviewPostAs,
  type ReviewDecision,
  type ReviewItem,
  type ReviewRoundState,
} from "@t3tools/contracts/reviewSession";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { BotIcon, ChevronRightIcon, LayersIcon, MessageSquareIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

import ChatMarkdown from "../../ChatMarkdown";
import { ReviewPointExcerpt } from "./ReviewPointExcerpt";
import { cn } from "~/lib/utils";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { sameReviewItem, toggledDecision } from "./pullRequestReview.logic";
import { ReviewItemSourceIcons } from "./ReviewSourceRow";
import { ReviewReplyDraft } from "./ReviewReplyDraft";

const applyBadgeVariant = (label: string) =>
  label === "Fixed" || label === "Replied" || label === "Resolved"
    ? "success"
    : label.endsWith("…")
      ? "info"
      : "secondary";

interface ReviewPointRowProps {
  item: ReviewItem;
  environmentId: EnvironmentId;
  sessionId: ReviewSessionId;
  roundState: ReviewRoundState;
  open: boolean;
  /** Only the current round's points open; older rounds stay one read-only line. */
  openable: boolean;
  /** The round still collects, so the point can be viewed, decided and replied to. */
  collecting: boolean;
  canView: boolean;
  canDecide: boolean;
  /** Messages the user sent about it. */
  talked: number;
  /** The current round when reviewing someone else's pull request; null on your own. */
  reviewerRound?: number | null;
  // The callbacks take the point so the tab can pass the same function to every row.
  onOpenChange: (item: ReviewItem, open: boolean) => void;
  onViewed: (item: ReviewItem, viewed: boolean) => void;
  onDecide: (item: ReviewItem, decision: ReviewDecision, postAs?: ReviewPostAs) => void;
  onOpenLink: (url: string) => void;
  /**
   * The ⋯ menu and the side-chat banner (Task 11). Read only while the point is open: pass them
   * for the open point alone so the closed rows stay memoised.
   */
  menu?: ReactNode;
  banner?: ReactNode;
}

/** Every review change re-sends the snapshot, so a row re-renders only when its own point did. */
const sameRowProps = (previous: ReviewPointRowProps, next: ReviewPointRowProps) =>
  (Object.keys(next) as Array<keyof ReviewPointRowProps>).every((key) =>
    key === "item" ? sameReviewItem(previous.item, next.item) : Object.is(previous[key], next[key]),
  ) && Object.keys(previous).length === Object.keys(next).length;

/** One numbered point: a collapsed row, and when open everything needed to decide it. */
export const ReviewPointRow = memo(function ReviewPointRow({
  item,
  environmentId,
  sessionId,
  roundState,
  open,
  openable,
  collecting,
  canView,
  canDecide,
  talked,
  reviewerRound = null,
  onOpenChange,
  onViewed,
  onDecide,
  onOpenLink,
  menu,
  banner,
}: ReviewPointRowProps) {
  const gt = useGT();
  const m = useMessages();
  const decision = effectiveDecision(item);
  const kind = reviewerRound === null ? null : reviewerPointKind(item, reviewerRound);
  // On someone else's pull request a choice is named by what it does to the point.
  const label = (choice: ReviewDecision) => {
    const action = reviewerRound === null ? null : reviewerAction(item, reviewerRound, choice);
    return action === null ? reviewDecisionLabel(choice, m) : m(REVIEWER_ACTION_LABELS[action]);
  };
  const action = reviewerRound === null ? null : reviewerAction(item, reviewerRound);
  // English labels pick the tone; the same call with the resolver gives the text.
  const applyBadges =
    reviewerRound === null
      ? reviewApplyBadges(item, roundState)
      : reviewerApplyBadges(item, action, roundState);
  const applyBadgeLabels =
    reviewerRound === null
      ? reviewApplyBadges(item, roundState, m)
      : reviewerApplyBadges(item, action, roundState, m);
  const fixedIn = item.alreadyFixedIn;
  const dim = item.viewed && !open;
  return (
    <li className={cn("rounded-xl border", open ? "border-border bg-card" : "border-border/50")}>
      <div
        className={cn(
          "flex items-center gap-2 py-1.5 ps-1 pe-2",
          // Offset the Review tab's p-3 scroll padding so content cannot peek above the header.
          open && "sticky -top-3 z-10 border-b border-border/60 bg-card shadow-sm",
        )}
      >
        <button
          type="button"
          aria-expanded={openable ? open : undefined}
          disabled={!openable}
          onClick={() => onOpenChange(item, !open)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-1 text-start not-disabled:hover:bg-accent/50 disabled:cursor-default"
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-3 shrink-0 text-muted-foreground",
              open && "rotate-90",
              !openable && "opacity-0",
            )}
          />
          <span className="w-6 shrink-0 font-mono text-xs text-muted-foreground">
            #{item.number}
          </span>
          <ReviewItemSourceIcons sources={item.sources} />
          <span className={cn("min-w-0 flex-1 truncate text-sm", dim && "text-muted-foreground")}>
            {reviewFindingTitle(item.summary)}
          </span>
          {talked > 0 ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    className="flex items-center gap-1 text-2xs text-muted-foreground"
                    aria-label={gt`${plural(
                      { talked },
                      {
                        one: part`${{ talked }} message about this point`,
                        other: part`${{ talked }} messages about this point`,
                      },
                    )}`}
                  />
                }
              >
                <MessageSquareIcon aria-hidden="true" className="size-3" />
                {talked}
              </TooltipTrigger>
              <TooltipPopup side="top">
                <T>Your messages about this point</T>
              </TooltipPopup>
            </Tooltip>
          ) : null}
          {item.stale ? (
            <span className="shrink-0 text-2xs text-muted-foreground">
              {item.githubState === "outdated"
                ? gt`earlier commit · code changed`
                : gt`earlier commit · not touched`}
            </span>
          ) : null}
          {decision === null ? null : (
            <Badge variant={decision === "fix" ? "info" : "secondary"}>{label(decision)}</Badge>
          )}
        </button>
        {roundState === "collecting" ? (
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground select-none has-disabled:cursor-default">
            <Checkbox
              aria-label={gt`Mark #${{ number: item.number }} as viewed`}
              checked={item.viewed}
              // Viewing a point accepts Claude's call; with no call yet there is nothing to accept.
              disabled={!collecting || !canView || decision === null}
              onCheckedChange={(next) => onViewed(item, next === true)}
            />
            <T>Viewed</T>
          </label>
        ) : (
          <span className="flex shrink-0 gap-1">
            {applyBadges.map((badge, index) => (
              <Badge key={badge} variant={applyBadgeVariant(badge)}>
                {applyBadgeLabels[index] ?? badge}
              </Badge>
            ))}
          </span>
        )}
      </div>
      {open ? (
        <div className="flex flex-col gap-3 px-3.5 pb-3.5">
          {banner}
          {fixedIn === null ? null : (
            <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/40 px-2.5 py-1.5 text-xs">
              <LayersIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                <T>
                  Already fixed in #<Var>{fixedIn.number}</Var>, in the same stack.
                </T>
              </span>
              <Button size="xs" variant="ghost" onClick={() => onOpenLink(fixedIn.url)}>
                <T context="verb, opens the pull request">Open</T>
              </Button>
            </div>
          )}
          <div className="flex items-start gap-2 text-sm">
            <BotIcon aria-hidden="true" className="mt-1 size-3 shrink-0 text-muted-foreground" />
            <p className="min-w-0 flex-1">
              <span className="font-semibold">
                {item.suggestedDecision === null
                  ? gt`No call yet.`
                  : gt`My call: ${{ decision: label(item.suggestedDecision) }}.`}
              </span>
              {item.recommendation === null ? null : <> {item.recommendation}</>}
            </p>
            {menu}
          </div>
          <ReviewPointExcerpt path={item.path} line={item.line} excerpt={item.excerpt} />
          <div className="flex flex-col gap-4 text-sm leading-relaxed">
            {item.writeup?.trim() ? (
              <ChatMarkdown
                text={item.writeup}
                cwd={undefined}
                environmentId={environmentId}
                parseRawHtml
              />
            ) : (
              <>
                <ChatMarkdown
                  text={gt`**Problem:** ${{ problem: [item.problem, item.impact].filter(Boolean).join(" ") }}`}
                  cwd={undefined}
                  environmentId={environmentId}
                  parseRawHtml
                />
                <ChatMarkdown
                  text={gt`**Solution:** ${{ solution: item.solution }}`}
                  cwd={undefined}
                  environmentId={environmentId}
                  parseRawHtml
                />
              </>
            )}
            {decision === "decline" && item.skipReason ? (
              <ChatMarkdown
                text={
                  kind === null
                    ? gt`**Reason to decline:** ${{ reason: item.skipReason }}`
                    : kind === "follow-up"
                      ? gt`**Still needs:** ${{ reason: item.skipReason }}`
                      : gt`**Why skip:** ${{ reason: item.skipReason }}`
                }
                cwd={undefined}
                environmentId={environmentId}
                parseRawHtml
              />
            ) : null}
          </div>
          {kind === "context" ? (
            <p className="text-xs text-muted-foreground">
              <T>Raised by someone else, not by your review. Nothing for you to decide.</T>
            </p>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                <T>Decision</T>
              </span>
              {kind === "overlap" ? (
                <ToggleGroup
                  aria-label={gt`What to do with #${{ number: item.number }}`}
                  value={
                    decision === null
                      ? []
                      : [decision === "decline" ? "decline" : (item.postAs ?? "reply")]
                  }
                  disabled={!collecting || !canDecide}
                  onValueChange={(next) => {
                    const choice = next[0];
                    if (choice === "reply" || choice === "comment") onDecide(item, "fix", choice);
                    else if (choice === "decline") onDecide(item, "decline");
                    else {
                      const value = toggledDecision(item, next);
                      if (value !== null) onDecide(item, value);
                    }
                  }}
                >
                  <Toggle value="reply">{m(REVIEWER_ACTION_LABELS.reply)}</Toggle>
                  <Toggle value="comment">{m(REVIEWER_ACTION_LABELS.comment)}</Toggle>
                  <Toggle value="decline">{m(REVIEWER_ACTION_LABELS.skip)}</Toggle>
                </ToggleGroup>
              ) : (
                <ToggleGroup
                  aria-label={gt`Decision for #${{ number: item.number }}`}
                  value={decision === null ? [] : [decision]}
                  disabled={!collecting || !canDecide}
                  onValueChange={(next) => {
                    const value = toggledDecision(item, next);
                    if (value !== null) onDecide(item, value);
                  }}
                >
                  <Toggle value="fix">{label("fix")}</Toggle>
                  <Toggle value="decline">{label("decline")}</Toggle>
                </ToggleGroup>
              )}
            </div>
          )}
          <ReviewReplyDraft
            item={item}
            environmentId={environmentId}
            sessionId={sessionId}
            collecting={collecting}
          />
        </div>
      ) : null}
    </li>
  );
}, sameRowProps);
