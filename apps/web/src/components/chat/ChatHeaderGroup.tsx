import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadGroup } from "@t3tools/client-runtime/state/models";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import {
  ChevronDownIcon,
  GitBranchIcon,
  LayersIcon,
  MessageSquarePlusIcon,
  SendIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";

import { canHandOffThread, useThreadGroupActions } from "~/hooks/useThreadGroupActions";
import { cn } from "~/lib/utils";
import { type GroupPanelSection, useRightPanelStore } from "~/rightPanelStore";
import { environmentThreadShells } from "~/state/threads";

import { useGroupPullRequestStatus } from "../group/useGroupPullRequestStatus";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { PullRequestCheckStatusIcon } from "../pullRequest/pullRequestPresentation";
import { THREAD_HANDOFF_BUSY_HINT } from "../threadActionMenu.logic";
import { Badge } from "../ui/badge";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { groupChatCountLabel } from "./ChatHeaderGroup.logic";

/**
 * The group's unarchived chats in group order, plus `keepThreadId` even when
 * archived (the open chat stays listed and checked). Reads only the group
 * project's shells, so unrelated threads do not re-render the header.
 */
function useGroupMembers(group: EnvironmentThreadGroup, keepThreadId: ThreadId | null = null) {
  const projectRefs = [{ environmentId: group.environmentId, projectId: group.projectId }];
  const shells = useAtomValue(environmentThreadShells.threadShellsForProjectRefsAtom(projectRefs));
  const byId = new Map(
    shells
      .filter((shell) => shell.environmentId === group.environmentId)
      .map((shell) => [shell.id, shell] as const),
  );
  return group.threadIds.flatMap((threadId) => {
    const member = byId.get(threadId);
    return member !== undefined && (member.archivedAt === null || member.id === keepThreadId)
      ? [member]
      : [];
  });
}

function openGroupSurface(
  group: EnvironmentThreadGroup,
  threadId: ThreadId,
  section: GroupPanelSection | null,
) {
  useRightPanelStore
    .getState()
    .openGroup(scopeThreadRef(group.environmentId, threadId), { section });
}

/**
 * The `[stack] Group ▾ /` breadcrumb segment between the project and the chat
 * title. Its menu switches between the group's chats and opens the Group surface.
 */
export function ChatHeaderGroupItem(props: {
  group: EnvironmentThreadGroup;
  activeThreadId: ThreadId;
  onOpenThread: (threadId: ThreadId) => void;
}) {
  const { group } = props;
  const gt = useGT();
  return (
    <>
      <WorkspaceBreadcrumbItem>
        <Menu>
          <MenuTrigger
            aria-label={gt`Group: ${{ title: group.title }}`}
            render={
              <button
                type="button"
                className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:text-foreground"
              />
            }
          >
            <LayersIcon aria-hidden className="size-3.5 shrink-0" />
            <WorkspaceBreadcrumbText className="max-w-40">{group.title}</WorkspaceBreadcrumbText>
            <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
          </MenuTrigger>
          <MenuPopup align="start">
            <ChatHeaderGroupMenuItems {...props} />
          </MenuPopup>
        </Menu>
      </WorkspaceBreadcrumbItem>
      <WorkspaceBreadcrumbSeparator>
        <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
      </WorkspaceBreadcrumbSeparator>
    </>
  );
}

// Mounted only while the menu is open, so chat titles are read on demand.
function ChatHeaderGroupMenuItems(props: {
  group: EnvironmentThreadGroup;
  activeThreadId: ThreadId;
  onOpenThread: (threadId: ThreadId) => void;
}) {
  const { group, activeThreadId, onOpenThread } = props;
  const members = useGroupMembers(group, activeThreadId);
  const { newChatInGroup, handOffThread } = useThreadGroupActions();
  const activeThread = members.find((member) => member.id === activeThreadId);
  return (
    <>
      <MenuRadioGroup
        value={activeThreadId}
        onValueChange={(next) => {
          const member = members.find((candidate) => candidate.id === next);
          if (member !== undefined && member.id !== activeThreadId) onOpenThread(member.id);
        }}
      >
        {members.map((member) => (
          <MenuRadioItem key={member.id} value={member.id} closeOnClick>
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{member.title}</span>
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      <MenuSeparator />
      <MenuItem onClick={() => void newChatInGroup(group)}>
        <MessageSquarePlusIcon aria-hidden />
        <T>New chat in group</T>
      </MenuItem>
      {activeThread !== undefined ? (
        canHandOffThread(activeThread) ? (
          <MenuItem onClick={() => void handOffThread(activeThread)}>
            <SendIcon aria-hidden />
            <T>Hand off to new chat</T>
          </MenuItem>
        ) : (
          // A disabled item takes no pointer events, so the wrapper carries the tooltip.
          <Tooltip>
            <TooltipTrigger render={<div />}>
              <MenuItem disabled>
                <SendIcon aria-hidden />
                <T>Hand off to new chat</T>
              </MenuItem>
            </TooltipTrigger>
            <TooltipPopup>{THREAD_HANDOFF_BUSY_HINT}</TooltipPopup>
          </Tooltip>
        )
      ) : null}
      <MenuItem onClick={() => openGroupSurface(group, activeThreadId, null)}>
        <LayersIcon aria-hidden />
        <T>Open group panel</T>
      </MenuItem>
    </>
  );
}

/**
 * Branch, pull request and chat-count chips after the breadcrumb; each opens
 * the Group surface at its section. ChatHeader measures this item and, while
 * `visible` is false, keeps it laid out out of flow and invisible so its
 * natural width stays measurable.
 */
export function ChatHeaderGroupChips(props: {
  group: EnvironmentThreadGroup;
  activeThreadId: ThreadId;
  visible: boolean;
}) {
  const { group, activeThreadId, visible } = props;
  const gt = useGT();
  const members = useGroupMembers(group);
  const open = (section: GroupPanelSection) => openGroupSurface(group, activeThreadId, section);
  return (
    <li
      data-header-group-chips
      aria-hidden={visible ? undefined : true}
      className={cn(
        "flex w-max shrink-0 items-center gap-1.5",
        !visible && "pointer-events-none invisible absolute",
      )}
    >
      {group.branch !== null ? (
        <Badge
          variant="outline"
          render={
            <button
              type="button"
              aria-label={gt`Branch ${{ branch: group.branch }}, open group workspace`}
              onClick={() => open("workspace")}
            />
          }
        >
          <GitBranchIcon aria-hidden />
          <span className="min-w-0 max-w-40 truncate">{group.branch}</span>
        </Badge>
      ) : null}
      {group.pullRequest !== null ? (
        <GroupPullRequestChip
          group={group}
          link={group.pullRequest}
          onOpen={() => open("workspace")}
        />
      ) : null}
      <Badge
        variant="outline"
        render={
          <button
            type="button"
            aria-label={gt`${{ chats: groupChatCountLabel(members.length) }}, open group chats`}
            onClick={() => open("chats")}
          />
        }
      >
        {groupChatCountLabel(members.length)}
      </Badge>
    </li>
  );
}

function GroupPullRequestChip(props: {
  group: EnvironmentThreadGroup;
  link: ThreadPullRequestLink;
  onOpen: () => void;
}) {
  const { presentation, checksState, checkStatus } = useGroupPullRequestStatus(
    props.group,
    props.link,
  );
  const Icon = presentation?.Icon ?? PullRequestGlyph.pullRequest;
  const gt = useGT();
  const number = String(props.link.number);
  return (
    <Badge
      variant="outline"
      render={
        <button
          type="button"
          aria-label={
            checksState === "none"
              ? gt`Pull request #${{ number }}, open group workspace`
              : gt`Pull request #${{ number }}, checks ${{ checksState }}, open group workspace`
          }
          onClick={props.onOpen}
        />
      }
    >
      <Icon aria-hidden className={presentation?.toneClassName} />
      <span className="tabular-nums">#{props.link.number}</span>
      {checkStatus !== null ? <PullRequestCheckStatusIcon status={checkStatus} /> : null}
    </Badge>
  );
}
