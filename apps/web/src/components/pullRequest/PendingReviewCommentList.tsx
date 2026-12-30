import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef, PullRequestReviewPosition } from "@t3tools/contracts/pullRequest";
import { isViewerSource, type ReviewSourceComment } from "@t3tools/contracts/reviewSession";
import { ExternalLinkIcon, XIcon } from "lucide-react";
import { part, plural, useGT } from "gt-react";

import { useOpenLink } from "~/browser/useOpenLink";
import { useEnvironmentQuery } from "~/state/query";
import { reviewSessionEnvironment } from "~/state/reviewSessions";

import { Button } from "../ui/button";
import type { PendingReviewComment } from "./pullRequestReviewStore";

const NO_COMMENTS: ReadonlyArray<ReviewSourceComment> = [];

export interface HostPendingReview {
  readonly url: string | null;
  readonly comments: ReadonlyArray<ReviewSourceComment>;
}

/** The viewer's pending review on the host (GitHub keeps one per person), read while `active`. */
export function useHostPendingReview(
  environmentId: EnvironmentId,
  reference: PullRequestRef,
  active: boolean,
): { readonly review: HostPendingReview | null; readonly refresh: () => void } {
  const query = useEnvironmentQuery(
    active ? reviewSessionEnvironment.host({ environmentId, input: reference }) : null,
  );
  const data = query.data;
  const source =
    data?.sources.find(
      (candidate) =>
        candidate.state === "pending" && isViewerSource(candidate, data.viewerLogin ?? null),
    ) ?? null;
  return {
    review:
      source === null
        ? null
        : { url: source.url, comments: data?.comments[source.id] ?? NO_COMMENTS },
    refresh: query.refresh,
  };
}

function draftLine(position: PullRequestReviewPosition): number {
  switch (position.kind) {
    case "added":
      return position.newLine;
    case "deleted":
      return position.oldLine;
    case "context":
      return position.side === "left" ? position.oldLine : position.newLine;
  }
}

function location(path: string | null, line: number | null): string | null {
  if (path === null) return null;
  return line === null ? path : `${path}:${line}`;
}

/** Every comment the review will carry: drafts kept here and the host's pending review. */
export function PendingReviewCommentList({
  drafts,
  host,
  disabled,
  onRemoveDraft,
}: {
  drafts: ReadonlyArray<PendingReviewComment>;
  host: HostPendingReview | null;
  disabled: boolean;
  onRemoveDraft: (id: string) => void;
}) {
  const gt = useGT();
  const openLink = useOpenLink(null);
  const hostComments = host?.comments ?? NO_COMMENTS;
  const total = drafts.length + hostComments.length;
  if (total === 0 && host === null) return null;
  return (
    <section className="mb-2 rounded-md border border-border/70 bg-muted/30">
      <header className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground">
        <span>
          {gt`${plural({ count: total }, { one: part`${{ count: total }} pending comment`, other: part`${{ count: total }} pending comments` })}`}
        </span>
        {host?.url ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              if (host.url !== null) openLink(host.url);
            }}
          >
            <ExternalLinkIcon className="size-3" />
            {gt`Open on GitHub`}
          </Button>
        ) : null}
      </header>
      {total > 0 ? (
        <ul className="max-h-48 divide-y divide-border/60 overflow-y-auto border-t border-border/60">
          {hostComments.map((comment) => (
            <PendingRow
              key={`host:${comment.key}`}
              where={location(comment.path, comment.line)}
              body={comment.body}
              badge={gt`On GitHub`}
            />
          ))}
          {drafts.map((comment) => (
            <PendingRow
              key={`draft:${comment.id}`}
              where={location(comment.path, draftLine(comment.position))}
              body={comment.body}
              badge={null}
              onRemove={disabled ? undefined : () => onRemoveDraft(comment.id)}
              removeLabel={gt`Remove pending comment`}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function PendingRow({
  where,
  body,
  badge,
  onRemove,
  removeLabel,
}: {
  where: string | null;
  body: string;
  badge: string | null;
  onRemove?: (() => void) | undefined;
  removeLabel?: string;
}) {
  // Review markers are HTML comments; they would only clutter the preview.
  const text = body.replace(/<!--[\s\S]*?-->/g, "").trim();
  return (
    <li className="flex items-start gap-2 px-2 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {where !== null ? (
            <span className="truncate font-mono text-2xs text-muted-foreground">{where}</span>
          ) : null}
          {badge !== null ? (
            <span className="shrink-0 rounded-sm bg-muted px-1 text-3xs text-muted-foreground">
              {badge}
            </span>
          ) : null}
        </div>
        <p className="line-clamp-2 text-xs whitespace-pre-wrap text-foreground">{text}</p>
      </div>
      {onRemove !== undefined ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={onRemove}
        >
          <XIcon className="size-3" />
        </Button>
      ) : null}
    </li>
  );
}
