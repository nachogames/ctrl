import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentThreadGroup } from "@t3tools/client-runtime/state/models";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroupHandoff } from "@t3tools/contracts/threadGroup";
import { T, useMessages } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";

import { Button } from "../ui/button";
import { handoffNeedsCollapse, parseHandoffSummary } from "./GroupHandoffSection.logic";
import { splitInlineCode } from "./GroupPanel.logic";

function InlineCode(props: { text: string }) {
  return splitInlineCode(props.text).map((segment) =>
    segment.code ? (
      <code key={segment.start} className="font-mono">
        {segment.text}
      </code>
    ) : (
      <span key={segment.start}>{segment.text}</span>
    ),
  );
}

/** The group's last handoff: three lines until expanded, then its headings as labels. */
export function GroupHandoffSection(props: {
  handoff: ThreadGroupHandoff;
  group: EnvironmentThreadGroup;
  onOpen: (threadId: ThreadId) => void;
}) {
  const { handoff } = props;
  const messages = useMessages();
  const [expanded, setExpanded] = useState(false);
  const collapsible = handoffNeedsCollapse(handoff.summary);
  const blocks = parseHandoffSummary(handoff.summary);
  const source = useThreadShell(scopeThreadRef(props.group.environmentId, handoff.fromThreadId));
  const sourceTitle = source !== null && source.deletedAt === null ? source.title : null;

  return (
    <div className="px-1.5">
      {collapsible && !expanded ? (
        <p className="line-clamp-3 whitespace-pre-wrap text-foreground text-sm leading-relaxed">
          <InlineCode text={handoff.summary} />
        </p>
      ) : (
        <div className="text-foreground">
          {blocks.map((block) => {
            switch (block.kind) {
              case "heading":
                return (
                  <p
                    key={block.key}
                    className={cn(
                      "mt-2 font-semibold text-xs first:mt-0",
                      block.warning ? "text-warning-foreground" : "text-foreground",
                    )}
                  >
                    {messages(block.label)}
                  </p>
                );
              case "text":
                return (
                  <p key={block.key} className="whitespace-pre-wrap text-sm">
                    <InlineCode text={block.text} />
                  </p>
                );
              case "list":
                return (
                  <ul key={block.key} className="list-disc ps-5 text-sm">
                    {block.items.map((item, index) => (
                      // Bullets can repeat, so the position keeps keys unique.
                      // oxlint-disable-next-line react/no-array-index-key -- the list never reorders.
                      <li key={`${block.key}-${index}`}>
                        <InlineCode text={item} />
                      </li>
                    ))}
                  </ul>
                );
            }
          })}
        </div>
      )}
      {collapsible ? (
        <Button
          size="xs"
          variant="ghost-muted"
          className="-ms-2 mt-1"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? <T>Show less</T> : <T>Show more</T>}
        </Button>
      ) : null}
      <p className="mt-2 text-muted-foreground text-xs">
        {sourceTitle !== null ? (
          <>
            from{" "}
            <button
              type="button"
              className="cursor-pointer text-foreground underline-offset-2 hover:underline"
              onClick={() => props.onOpen(handoff.fromThreadId)}
            >
              {sourceTitle}
            </button>
            {" · "}
          </>
        ) : null}
        {formatRelativeTimeLabel(handoff.at, messages)}
      </p>
    </div>
  );
}
