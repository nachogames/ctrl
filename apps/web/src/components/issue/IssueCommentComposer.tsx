import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  beginIssueCommentPost,
  editIssueCommentDraft,
  finishIssueCommentPost,
  issueCommentDraftAtom,
} from "@t3tools/client-runtime/state/issues";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { IssueCommentAudience, IssueRef } from "@t3tools/contracts/issue";
import { useMessages, msg, T, useGT } from "gt-react";
import { ArrowUpIcon, ChevronDownIcon } from "lucide-react";
import { useContext, useRef, useState } from "react";
import { flushSync } from "react-dom";

import {
  TextFieldDictationCover,
  TextFieldSpeechControls,
  useTextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import { cn } from "~/lib/utils";
import { issueEnvironment, refreshIssueLists } from "~/state/issues";
import { useAtomCommand } from "~/state/use-atom-command";
import { markdownProseDirection } from "~/textDirection";

import { ComposerSurface } from "../chat/ComposerSurface";
import { readableFailure } from "../pullRequest/pullRequestDetail.logic";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { aboutIssue } from "./issueFocus";
import { toastManager } from "../ui/toast";

/**
 * The thread composer's card, floating over the issue's timeline. Beside a chat it talks to the
 * agent about the issue by default; switched to comment, it posts to the tracker for everyone.
 */
export function IssueCommentComposer({
  environmentId,
  reference,
  issue,
  blocked,
  onAskAgent,
  agentStartsChat = false,
  audiences,
}: {
  environmentId: EnvironmentId;
  reference: IssueRef;
  issue: { readonly displayKey: string; readonly url: string };
  /** Why the viewer cannot comment here; null when they can. */
  blocked: string | null;
  onAskAgent?: ((text: string) => Promise<void>) | undefined;
  /** Agent messages open a new chat rather than going to one beside the issue. */
  agentStartsChat?: boolean;
  /** Each comment is an internal note unless the viewer picks a reply to the customer. */
  audiences: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const draftAtom = issueCommentDraftAtom(environmentId, issue.url);
  const { audience, body, posting: submitting } = useAtomValue(draftAtom);
  const setBody = (body: string) => editIssueCommentDraft(registry, draftAtom, { body });
  const [chosenTarget, setTarget] = useState<"agent" | "comment">("agent");
  const target = onAskAgent ? chosenTarget : "comment";
  const toAgent = target === "agent";
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const comment = useAtomCommand(issueEnvironment.comment, { reportFailure: false });
  const locked = (!toAgent && blocked !== null) || submitting;
  const speech = useTextFieldSpeech({
    environmentId,
    projectId: reference.projectId,
    ownerKey: JSON.stringify(["issue-comment", environmentId, reference]),
    text: body,
    textareaRef,
    onTextChange: setBody,
    disabled: locked,
  });

  const submit = async (text: string) => {
    if (!toAgent && blocked !== null) return;
    const pending = beginIssueCommentPost(registry, draftAtom, text);
    if (pending === null) return;
    const form = textareaRef.current?.form;
    if (form?.contains(document.activeElement)) form.focus({ preventScroll: true });
    if (toAgent && onAskAgent) {
      const sent = await onAskAgent(aboutIssue(issue.displayKey, issue.url, pending.body)).then(
        () => null,
        (error: unknown) => error,
      );
      flushSync(() => finishIssueCommentPost(registry, draftAtom, pending, sent === null));
      if (document.activeElement === form) textareaRef.current?.focus({ preventScroll: true });
      if (sent !== null) {
        toastManager.add({
          type: "error",
          title: m(msg("The message could not be sent")),
          description: sent instanceof Error ? sent.message : undefined,
        });
      }
      return;
    }
    const result = await comment({
      environmentId,
      input: {
        ...reference,
        body: pending.body,
        ...(audiences ? { audience: pending.audience } : {}),
      },
    });
    flushSync(() =>
      finishIssueCommentPost(registry, draftAtom, pending, result._tag === "Success"),
    );
    if (document.activeElement === form) textareaRef.current?.focus({ preventScroll: true });
    if (result._tag === "Success") refreshIssueLists(environmentId);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: m(msg("The comment could not be posted")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("The tracker refused it.")),
        ),
      });
    }
  };
  const submitAfterDictation = () => speech.submitAfterDictation((text) => void submit(text));
  const submitDisabled =
    speech.preparing || (body.trim().length === 0 && !speech.blocksSubmission) || locked;

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 px-3">
      <ComposerSurface.Shell className="pointer-events-auto">
        <ComposerSurface.Host
          className={
            audiences && !toAgent && audience === "internal" ? "bg-warning-surface" : undefined
          }
        >
          <form
            tabIndex={-1}
            className="relative z-10 flex flex-col outline-none"
            onSubmit={(event) => {
              event.preventDefault();
              submitAfterDictation();
            }}
          >
            <TextFieldDictationCover speech={speech}>
              <textarea
                ref={textareaRef}
                dir={markdownProseDirection(body)}
                rows={2}
                className={cn(
                  "field-sizing-content max-h-64 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-base text-foreground outline-none wrap-anywhere placeholder:text-muted-foreground/70 disabled:opacity-64 sm:text-sm",
                  // Two full lines above the audience row; the padding counts against min-height.
                  audiences && !toAgent ? "min-h-[calc(2lh+1rem)]" : "min-h-[2lh]",
                )}
                aria-label={toAgent ? gt`Message the agent` : gt`Add a comment`}
                placeholder={
                  toAgent
                    ? agentStartsChat
                      ? gt`Start a chat with the agent about ${{ issue: issue.displayKey }}…`
                      : gt`Ask the agent about ${{ issue: issue.displayKey }}…`
                    : (blocked ??
                      gt`Comment on ${{ issue: issue.displayKey }}, everyone on the tracker sees it`)
                }
                value={body}
                // Lock while posting because success clears the draft.
                disabled={locked}
                readOnly={speech.freezesEditor}
                onChange={(event) => setBody(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (
                    event.key === "Enter" &&
                    (event.metaKey || event.ctrlKey) &&
                    !event.shiftKey &&
                    !event.altKey
                  ) {
                    event.preventDefault();
                    if (!event.repeat) submitAfterDictation();
                  }
                }}
              />
            </TextFieldDictationCover>
            <div className="flex flex-wrap items-center justify-end gap-2 px-2.5 pb-2.5">
              {onAskAgent ? (
                <ToggleGroup
                  aria-label={gt`Send to`}
                  className="mr-auto"
                  value={[target]}
                  onValueChange={(next) => {
                    if (next[0] === "agent" || next[0] === "comment") setTarget(next[0]);
                    textareaRef.current?.focus();
                  }}
                >
                  <Toggle value="agent">
                    <T context="send the message to the coding agent">Agent</T>
                  </Toggle>
                  <Toggle value="comment">
                    <T context="post the message as a comment on the issue tracker">Comment</T>
                  </Toggle>
                </ToggleGroup>
              ) : null}
              {audiences && !toAgent ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className={onAskAgent ? undefined : "mr-auto"}
                        disabled={locked}
                      />
                    }
                  >
                    {audience === "internal" ? gt`Internal note` : gt`Reply to customer`}
                    <ChevronDownIcon aria-hidden className="size-3" />
                  </MenuTrigger>
                  <MenuPopup align="start">
                    <MenuRadioGroup
                      value={audience}
                      onValueChange={(audience: IssueCommentAudience) =>
                        editIssueCommentDraft(registry, draftAtom, { audience })
                      }
                    >
                      <MenuRadioItem value="internal" closeOnClick>
                        {gt`Internal note`}
                      </MenuRadioItem>
                      <MenuRadioItem value="public" closeOnClick>
                        {gt`Reply to customer`}
                      </MenuRadioItem>
                    </MenuRadioGroup>
                  </MenuPopup>
                </Menu>
              ) : null}
              <TextFieldSpeechControls speech={speech} disabled={locked} />
              <button
                type="submit"
                className="flex size-8 items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs transition-all duration-150 enabled:cursor-pointer enabled:shadow-message-action/24 enabled:inset-shadow-control-highlight hover:scale-105 hover:bg-message-action-hover active:shadow-none active:inset-shadow-control-pressed disabled:pointer-events-none disabled:bg-foreground/12 disabled:text-muted-foreground disabled:shadow-none"
                disabled={submitDisabled}
                aria-label={
                  toAgent
                    ? agentStartsChat
                      ? gt`Start chat`
                      : gt`Send to agent`
                    : submitting
                      ? gt`Posting comment`
                      : gt({ context: "verb, posts the comment" })`Comment`
                }
              >
                {submitting ? (
                  <Spinner size="sm" aria-hidden />
                ) : (
                  <ArrowUpIcon aria-hidden className="size-4" />
                )}
              </button>
            </div>
          </form>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
      {/* The chat composer's bottom inset, so the two cards line up side by side. */}
      <div
        aria-hidden
        className="h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]"
      />
    </div>
  );
}
